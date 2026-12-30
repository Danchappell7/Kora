/* Beside an email that was made somewhere else: which design it is and how to change it, and what's left before it can go out. What's typed is kept, and nothing moves under the cursor. */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CanvaState, Problem } from "../../../../supabase/functions/_shared/campaigns/types";
import { CrmError } from "../../data/backend";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { user } from "../email/testUser";
import { CanvaPart, ToFinish } from "./CanvaPart";
import { asItCame, carryOver, codeOf, type From } from "./mailFile";
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const MAIL = '<p>Mugs, half price</p><a href="#">Read more</a><a href="https://acme.example/times">See the times</a><p>Supper on Thursday</p><a href="">Read more</a><a href="#">Book a place</a>'
  + '<img src="https://pictures.example/mugs.png"><img src="https://pictures.example/supper.png" alt="Image"><img src="https://pictures.example/logo.png" alt="Acme">';
/** The list over an email that keeps what's put in, as the designer does. `was`: the versions it came in after, the last one first. */
function open(first: string, canva = false, was: string[] = []) {
  const came = was.length ? carryOver(was.reduceRight((html, now) => (html ? carryOver(html, asItCame(now)) : asItCame(now)), ""), asItCame(first)) : first, notes = came.slice(0, came.length - codeOf(came).length);
  const steps: string[] = [], held = { html: came, set: (_: string) => {} };
  const All = () => { const [html, set] = useState(came); held.html = html; held.set = set; return <><ToFinish html={html} canva={canva} onHtml={(h, what) => { steps.push(what); set(h); }} /><button>Elsewhere</button></>; };
  // (drawn twice, as while it's being built: what only one of the two knows is lost)
  render(<StrictMode><All /></StrictMode>, { wrapper: makeTestCrm().Wrapper });
  return { steps, now: () => codeOf(held.html), /** an undo, or a newer one */ change: (h: string) => act(() => held.set(notes + h)) };
}
const box = (name: string | RegExp) => screen.getByRole("textbox", { name });
const names = () => screen.queryAllByRole("textbox").map((x) => (x as HTMLInputElement).labels![0].textContent);
const left = () => within(screen.getByRole("region", { name: "To finish" })).getByRole("status").textContent;
const type = (el: HTMLElement, value: string) => { act(() => el.focus()); fireEvent.change(el, { target: { value } }); };
const enter = (el: HTMLElement) => fireEvent.keyDown(el, { key: "Enter" });
const done = (el: HTMLElement) => el.closest("li")!.hasAttribute("data-done");

describe("what's left to do", () => {
  it("is every button that goes nowhere and every picture without words, and nothing that's fine as it is", () => {
    open(MAIL); expect(names()).toEqual(["Where “Read more” goes", "Where “Read more” goes", "Where “Book a place” goes", "Picture 1. What this picture shows", "Picture 2. What this picture shows"]); expect(left()).toBe("5 left");
    // two with the same words are told apart by what's before them, a picture by looking at it
    expect(screen.getAllByRole("textbox").slice(0, 3).map((x) => x.getAttribute("aria-describedby") && document.getElementById(x.getAttribute("aria-describedby")!)!.textContent)).toEqual(["The one after “Mugs, half price”.", "The one after “Supper on Thursday”.", null]);
    expect([...document.querySelectorAll("li img")].map((x) => x.getAttribute("src"))).toEqual(["https://pictures.example/mugs.png", "https://pictures.example/supper.png"]);
  });
  it("an address is in the email once they leave the field, with its https. It's ticked, the list stays as it was, and there's one less", async () => {
    const p = open(MAIL), at = box("Where “Book a place” goes"); type(at, "acme.example/book"); expect(p.now()).toBe(MAIL);
    act(() => box(/^Picture 1/).focus()); expect(p.now()).toContain('<a href="https://acme.example/book">Book a place</a>'); expect(p.steps).toEqual(["filling in a link"]); expect(at).toHaveValue("https://acme.example/book"); expect(done(at)).toBe(true); expect(names()).toHaveLength(5); expect(left()).toBe("4 left");
  });
  it("Enter keeps it and goes on to the next one, and after the last to what it says then", () => {
    const p = open(MAIL), all = screen.getAllByRole("textbox"); ["acme.example/mugs", "acme.example/supper", "acme.example/book", "Four mugs on a shelf", "A long table with candles"].forEach((words, i) => { if (i) expect(all[i]).toHaveFocus(); type(all[i], words); enter(all[i]); });
    expect(screen.getByRole("heading", { name: "To finish" })).toHaveFocus(); expect(left()).toBe("Nothing left to finish.");
    expect(p.now()).toContain('<a href="https://acme.example/mugs">Read more</a>'); expect(p.now()).toContain('<a href="https://acme.example/supper">Read more</a>'); expect(p.now()).toMatch(/<img [^>]*mugs\.png"[^>]*alt="Four mugs on a shelf"|<img [^>]*alt="Four mugs on a shelf"[^>]*mugs\.png"/); expect(p.steps).toEqual([...Array<string>(3).fill("filling in a link"), ...Array<string>(2).fill("describing a picture")]);
  });
  it("one in the middle: Enter goes to what's still empty, not to what's done", () => {
    open(MAIL); const [a, b, c, d] = screen.getAllByRole("textbox"); type(b, "acme.example/supper"); enter(b); expect(c).toHaveFocus(); type(a, "acme.example/mugs"); enter(a); expect(c).toHaveFocus(); type(c, "acme.example/book"); enter(c); expect(d).toHaveFocus();
  });
  it("what isn't an address stays in its box and says so, and the email stays as it was", () => {
    const p = open(MAIL), at = box("Where “Book a place” goes"); type(at, "our website"); enter(at); expect(at).toHaveFocus(); act(() => screen.getByRole("button", { name: "Elsewhere" }).focus());
    expect(within(at.closest("li")!).getByRole("alert")).toHaveTextContent("That isn’t an address. It should look like yourname.com/page."); expect(at).toHaveValue("our website"); expect(p.now()).toBe(MAIL); expect(left()).toBe("5 left");
  });
  it("passing by an empty one changes nothing. One that's emptied again is to do again", () => {
    const p = open(MAIL); for (const x of screen.getAllByRole("textbox")) act(() => x.focus()); expect(p.steps).toEqual([]);
    const at = box("Where “Book a place” goes"); type(at, "acme.example/book"); act(() => box(/^Picture 1/).focus()); expect(left()).toBe("4 left"); type(at, ""); act(() => box(/^Picture 1/).focus()); expect(left()).toBe("5 left"); expect(done(at)).toBe(false); expect(p.now()).not.toContain("acme.example/book");
    // a picture has its words back: that it needs none is only said with the button
    const pic = box(/^Picture 1/); type(pic, "Four mugs"); enter(pic); type(pic, ""); act(() => at.focus()); expect(pic).toHaveValue("Four mugs"); expect(pic.closest("li")).toHaveTextContent("The old words are back. If it needs none, press “It’s only there to look nice”."); expect(done(pic)).toBe(true); expect(p.now()).toContain('alt="Four mugs"'); expect(left()).toBe("4 left");
  });
  it("one that's done and then changed to what isn't an address isn't done: it stays, it's counted, and it says why", () => {
    const p = open('<a href="#">Yoga</a><a href="#">Spin</a>'), at = box("Where “Yoga” goes"), other = box("Where “Spin” goes"), elsewhere = () => act(() => screen.getByRole("button", { name: "Elsewhere" }).focus()); type(at, "acme.example/monday"); enter(at); expect(done(at)).toBe(true); expect(at.closest("li")).not.toHaveAttribute("data-draft");
    // (an undo in the box is the box's own, as long as it holds something else)
    type(at, "https://acme.example/mondays"); expect(at.closest("li")).toHaveAttribute("data-draft"); type(at, "acme,example/friday"); act(() => other.focus()); expect(done(at)).toBe(false); expect(left()).toBe("2 left"); type(other, "acme.example/spin"); elsewhere();
    expect(names()).toEqual(["Where “Yoga” goes"]); expect(box("Where “Yoga” goes")).toHaveValue("acme,example/friday"); expect(screen.getByRole("alert")).toHaveTextContent("That isn’t an address."); expect(left()).toBe("1 left"); expect(p.now()).toContain("acme.example/monday");
    type(box("Where “Yoga” goes"), "acme.example/friday"); elsewhere(); expect(left()).toBe("Nothing left to finish."); expect(names()).toEqual([]); expect(p.now()).toBe('<a href="https://acme.example/friday">Yoga</a><a href="https://acme.example/spin">Spin</a>');
  });
  it("what's done goes once they've left the list, by the keys and with the pointer", () => {
    open(MAIL); const at = box("Where “Book a place” goes"), list = at.closest("ul")!; fireEvent.pointerEnter(list); type(at, "acme.example/book"); act(() => screen.getByRole("button", { name: "Elsewhere" }).focus());
    expect(names()).toHaveLength(5); fireEvent.pointerLeave(list); expect(names()).toEqual(["Where “Read more” goes", "Where “Read more” goes", "Picture 1. What this picture shows", "Picture 2. What this picture shows"]);
  });
  it("a picture that's only there to look nice needs no words", async () => {
    const p = open('<img src="https://pictures.example/line.png">'); expect(names()).toEqual(["What this picture shows"]); await user.click(screen.getByRole("button", { name: "It’s only there to look nice" })); expect(p.now()).toMatch(/alt=""/); expect(left()).toBe("Nothing left to finish.");
  });
  it("after an undo it's the list of what's there then, and what was half typed isn't in it", () => {
    const p = open(MAIL), at = box("Where “Book a place” goes"); type(at, "acme.example/book"); act(() => box(/^Picture 1/).focus()); type(box(/^Picture 1/), "Four m"); p.change(MAIL); expect(left()).toBe("5 left"); expect(screen.getAllByRole("textbox").map((x) => (x as HTMLInputElement).value)).toEqual(["", "", "", "", ""]);
  });
  it("a picture that isn't there any more doesn't leave a hole", () => { open(MAIL); const [img] = document.querySelectorAll("li img"); fireEvent.error(img); expect(document.querySelectorAll("li img")).toHaveLength(1); expect(box(/^Picture 1/)).toBeInTheDocument(); });
  it("Canva's example address is named, with what to do about it: there when it was made there, else here", () => {
    const html = "<p>Acme</p><p>123 Anywhere St., Any City, ST 12345</p>"; open(html, true); expect(left()).toBe("1 left"); expect(screen.getByText(/^Still in it: “.*123 Anywhere St\..*”\. That’s Canva’s example\. Change it or take it out in Canva, then bring it in again\.$/)).toBeInTheDocument(); expect(screen.getByText(/^Made from a template\? Its made-up name may still be in there/)).toBeInTheDocument(); cleanup();
    open(html); expect(screen.getByText(/Change it or take it out: your own address is at the bottom of every email\.$/)).toBeInTheDocument(); expect(screen.queryByText(/^Made from a template/)).toBeNull();
  });
  it("nothing to do, or nothing there: it says so, and has no list", () => { for (const html of ["<p>Hi</p>", "", "<"]) { open(html); expect(left()).toBe("Nothing left to finish."); expect(screen.queryByRole("list")).toBeNull(); cleanup(); } });
});

describe("what's been filled in already", () => {
  const FULL = '<p>Mugs, half price</p><a href="https://acme.example/mugs">Read more</a><p>Supper on Thursday</p><a href="mailto:ada@acme.example">Read more</a><a href="{{unsubscribe}}">Leave</a><a href="#">Book a place</a><img src="https://pictures.example/mugs.png" alt="Four mugs"><img src="https://pictures.example/line.png" alt="">';
  const line = () => screen.queryByRole("button", { name: /^Already filled in/ }), had = () => within(screen.getByRole("list", { name: "Already filled in" })), boxes = () => had().getAllByRole("textbox") as HTMLInputElement[], elsewhere = () => act(() => screen.getByRole("button", { name: "Elsewhere" }).focus());
  const says = (el: HTMLElement) => document.getElementById(el.getAttribute("aria-describedby")!)!.textContent;
  it("is a press away, whoever filled it in: where each link goes, and what each picture shows or that it's only there to look nice", async () => {
    open(FULL); expect(line()).toHaveTextContent("Already filled in4"); expect(line()).toHaveAttribute("aria-expanded", "false"); expect(names()).toEqual(["Where “Book a place” goes"]); await user.click(line()!);
    expect(boxes().map((x) => [x.labels![0].textContent, x.value])).toEqual([["Where “Read more” goes", "https://acme.example/mugs"], ["Where “Read more” goes", "mailto:ada@acme.example"], ["Picture 1. What this picture shows", "Four mugs"], ["Picture 2. What this picture shows", ""]]); expect(says(boxes()[1])).toBe("The one after “Supper on Thursday”.");
    expect(had().getAllByRole("button", { name: "It’s only there to look nice" }).map((x) => x.getAttribute("aria-pressed"))).toEqual([null, "true"]); expect(left()).toBe("1 left"); await user.click(line()!); expect(names()).toHaveLength(1);
  });
  it("there's no such line when there's nothing in it", () => { open('<p>Hi</p><a href="#">Book a place</a><a href="{{unsubscribe}}">Leave</a>'); expect(line()).toBeNull(); });
  it("a wrong address is put right in Outlook's button as well, and Enter leaves the cursor there", async () => {
    const p = open('<!--[if mso]><v:roundrect href="https://acme.example/wrnog"><center>Book</center></v:roundrect><![endif]--><a href="https://acme.example/wrnog">Book</a>'); await user.click(line()!); const [at] = boxes(); type(at, "acme.example/right"); expect(p.now()).toContain("wrnog"); enter(at);
    expect(p.now()).not.toContain("wrnog"); expect(p.now().match(/https:\/\/acme\.example\/right/g)).toHaveLength(2); expect(at).toHaveFocus(); expect(at).toHaveValue("https://acme.example/right"); expect(p.steps).toEqual(["changing a link"]);
  });
  it("one that isn't an address is refused in the same words, and the old one stays in the email", async () => {
    const p = open(FULL); await user.click(line()!); type(boxes()[0], "our website"); act(() => boxes()[1].focus()); expect(had().getByRole("alert")).toHaveTextContent("That isn’t an address. It should look like yourname.com/page."); expect(boxes()[0]).toHaveValue("our website"); expect(left()).toBe("2 left"); expect(p.now()).toBe(FULL);
    // it isn't done, so once they've left it's with what's to do, and counted. Put right there, or emptied, it's as good as before
    elsewhere(); expect(boxes()).toHaveLength(3); const at = screen.getAllByRole("textbox", { name: "Where “Read more” goes" })[0]; expect(at).toHaveValue("our website"); expect(at.closest("ul")).not.toHaveAccessibleName(); expect(done(at)).toBe(false); expect(at.closest("li")!.querySelector("[role=alert]")).toHaveTextContent("That isn’t an address."); expect(left()).toBe("2 left");
    type(at, ""); act(() => boxes()[0].focus()); expect(at).toHaveValue("https://acme.example/mugs"); expect(at.closest("li")).toHaveTextContent("It has to go somewhere, so the old address is back."); expect(done(at)).toBe(true); expect(left()).toBe("1 left"); type(at, "acme.example/cups"); elsewhere(); expect(p.now()).toBe(FULL.replace("/mugs\"", "/cups\"")); expect(p.steps).toEqual(["changing a link"]); expect(boxes()).toHaveLength(4); expect(left()).toBe("1 left");
  });
  it("left empty, an address or a picture's words are as they were, and that's said. Only passing by changes nothing", async () => {
    const p = open(FULL); await user.click(line()!); type(boxes()[0], ""); act(() => boxes()[1].focus()); expect(boxes()[0]).toHaveValue("https://acme.example/mugs"); expect(had().getByRole("alert")).toHaveTextContent("It has to go somewhere, so the old address is back."); type(boxes()[0], "a"); expect(had().queryByRole("alert")).toBeNull(); type(boxes()[0], "https://acme.example/mugs");
    type(boxes()[2], " "); act(() => boxes()[3].focus()); expect(boxes()[2]).toHaveValue("Four mugs"); expect(had().getByRole("alert")).toHaveTextContent("The old words are back. If it needs none, press “It’s only there to look nice”."); elsewhere(); expect(p.now()).toBe(FULL); expect(p.steps).toEqual([]);
  });
  it("a picture marked as only there to look nice by mistake gets its words after all, and the other way round, with the keys where they were", async () => {
    const p = open(FULL); await user.click(line()!); type(boxes()[3], "A thin line"); elsewhere(); expect(p.now()).toMatch(/line\.png" alt="A thin line"/); expect(p.steps).toEqual(["describing a picture"]);
    const none = had().getAllByRole("button", { name: "It’s only there to look nice" })[0]; await user.click(none); expect(p.now()).toMatch(/mugs\.png" alt=""/); expect(none).toHaveFocus(); expect(none).toHaveAttribute("aria-pressed", "true"); expect(boxes()).toHaveLength(4); await user.click(none); expect(p.steps).toHaveLength(2);
    // what's said of an emptied box comes under that button, which is on its way to being pressed
    type(boxes()[3], ""); act(() => boxes()[0].focus()); expect(had().getByRole("alert").previousElementSibling).toHaveTextContent("It’s only there to look nice");
  });
  it("nothing moves while they're in either list, also when what's typed has to be done again. Then each is where it belongs", async () => {
    open(FULL); await user.click(line()!); const at = boxes()[0]; type(at, "https://www.example.com/page"); enter(at); expect(names()).toHaveLength(5); expect(at).toHaveFocus(); expect(at).toHaveValue("https://www.example.com/page"); expect(left()).toBe("2 left"); elsewhere(); fireEvent.pointerLeave(document.querySelector(".kcm-cv-lists")!); expect(boxes()).toHaveLength(3); expect(names()).toHaveLength(5);
    const book = box("Where “Book a place” goes"); type(book, "acme.example/book"); act(() => boxes()[0].focus()); expect(book.closest("li")).toHaveAttribute("data-done"); expect(boxes()).toHaveLength(3); elsewhere(); expect(boxes().map((x) => x.value)).toContain("https://acme.example/book");
  });
  it("all of an address that's longer than its box is under it, and an undo shows what's there then", async () => {
    const to = `https://acme.example/${"evening-".repeat(20)}classes`, p = open(`<a href="${to}">Book</a>`); await user.click(line()!); expect(says(boxes()[0])).toBe(to.replace("https://", "")); type(boxes()[0], ""); expect(says(boxes()[0])).toBe(to.replace("https://", "")); type(boxes()[0], "acme.example/x"); expect(document.querySelector(".kcm-cv-to")).toBeNull(); elsewhere(); expect(document.querySelector(".kcm-cv-to")).toBeNull(); p.change(`<a href="${to}">Book</a>`); expect(boxes()[0]).toHaveValue(to);
  });
  it("says that what's in the design itself comes back with the next version, when there can be one", async () => {
    const all = (whole: boolean, canva: boolean) => { render(<ToFinish html={FULL} onHtml={() => {}} whole={whole} canva={canva} />, { wrapper: makeTestCrm().Wrapper }); fireEvent.click(line()!); const x = screen.queryByText(/^What’s in the design itself comes back/)?.textContent; cleanup(); return x; };
    expect(all(true, true)).toMatch(/change it in Canva too\.$/); expect(all(true, false)).toMatch(/change it where it was made too\.$/); expect(all(false, false)).toBeUndefined();
  });
});

describe("a press on something further down", () => {
  /** As the browser does it: the box is left as the button goes down, and the click only comes when it's let go of. */
  const down = (el: HTMLElement) => { fireEvent.mouseDown(el); act(() => el.focus()); }, up = async (el: HTMLElement) => { fireEvent.mouseUp(el); fireEvent.click(el); await act(async () => { await new Promise((r) => { setTimeout(r, 0); }); }); };
  const elsewhere = () => screen.getByRole("button", { name: "Elsewhere" }), FULL = '<a href="https://acme.example/mugs">Read more</a><a href="#">Book a place</a><a href="#">Prices</a>';
  it("isn't lost: why an address isn't one is only said once it's been let go of", async () => {
    open(FULL); const line = screen.getByRole("button", { name: /^Already filled in/ }); type(box("Where “Prices” goes"), "our prices"); down(line); expect(screen.queryByRole("alert")).toBeNull(); await up(line); expect(line).toHaveAttribute("aria-expanded", "true"); expect(screen.getByRole("alert")).toHaveTextContent("That isn’t an address.");
    // back in the box by then: they're still typing
    const at = box("Where “Prices” goes"); type(at, "our price"); expect(screen.queryByRole("alert")).toBeNull(); fireEvent.mouseDown(line); act(() => line.focus()); act(() => at.focus()); await up(line); expect(screen.queryByRole("alert")).toBeNull();
  });
  it("what's done goes, and “Nothing left to finish.” comes, once it's been let go of", async () => {
    const p = open(FULL); type(box("Where “Book a place” goes"), "acme.example/book"); down(elsewhere()); expect(p.now()).toContain("acme.example/book"); expect(names()).toHaveLength(2); await up(elsewhere()); expect(names()).toEqual(["Where “Prices” goes"]);
    type(box("Where “Prices” goes"), "acme.example/prices"); down(elsewhere()); const said = within(screen.getByRole("region", { name: "To finish" })).getByRole("status"); expect(said).toHaveTextContent("Nothing left to finish."); expect(said).toHaveClass("sr-only"); await up(elsewhere()); expect(said).toHaveClass("kcm-cv-ok"); expect(names()).toEqual([]);
  });
  it("nor is one in the list below, when the old address comes back", async () => {
    open(FULL); await user.click(screen.getByRole("button", { name: /^Already filled in/ })); type(box("Where “Read more” goes"), ""); down(elsewhere()); expect(screen.queryByRole("alert")).toBeNull(); await up(elsewhere()); expect(screen.getByRole("alert")).toHaveTextContent("It has to go somewhere, so the old address is back.");
  });
  it("what the checks say above the list waits for it too, and “Nothing left to finish.” doesn't come when there's something left by then", async () => {
    const stop: Problem[] = [{ level: "stop", part: "design", message: "“Prices” goes to bit.ly/abc." }], held = { set: (_: Problem[]) => {} }, All = () => { const [rest, set] = useState<Problem[]>([]); held.set = set; return <><ToFinish html="<p>Hi</p>" onHtml={() => {}} rest={rest} /><button>Elsewhere</button></>; };
    render(<StrictMode><All /></StrictMode>, { wrapper: makeTestCrm().Wrapper }); expect(left()).toBe("Nothing left to finish."); down(elsewhere()); act(() => held.set(stop)); expect(screen.queryByText(stop[0].message)).toBeNull(); await up(elsewhere()); expect(screen.getByText(stop[0].message)).toBeInTheDocument(); expect(left()).toBe("1 left"); act(() => held.set([])); expect(screen.queryByText(stop[0].message)).toBeNull(); expect(left()).toBe("Nothing left to finish."); cleanup();
    const two = '<a href="#">Yoga</a><a href="#">Spin</a>', p = open(two), one = two.replace("#", "https://acme.example/yoga"); type(box("Where “Yoga” goes"), "acme.example/yoga"); enter(box("Where “Yoga” goes")); type(box("Where “Spin” goes"), "acme.example/spin"); down(elsewhere()); expect(p.now()).toContain("acme.example/spin"); p.change(one); await up(elsewhere());
    const said = within(screen.getByRole("region", { name: "To finish" })).getByRole("status"); expect(said).toHaveTextContent("1 left"); expect(said).toHaveClass("sr-only"); type(box("Where “Spin” goes"), "acme.example/spin"); down(elsewhere()); expect(said).toHaveClass("sr-only"); await up(elsewhere()); expect(said).toHaveClass("kcm-cv-ok");
  });
  it("let go of outside the window, or dragged away, it's over as well", async () => {
    for (const over of [() => fireEvent(window, new Event("blur")), () => fireEvent.dragEnd(document.body), () => fireEvent.keyDown(document.body, { key: "Escape" })]) { open(FULL); type(box("Where “Prices” goes"), "our prices"); down(elsewhere()); expect(screen.queryByRole("alert")).toBeNull(); over(); await act(async () => { await new Promise((r) => { setTimeout(r, 0); }); }); expect(screen.getByRole("alert")).toBeInTheDocument(); cleanup(); }
  });
});

describe("buttons with the same words", () => {
  const card = (n: number, words = "") => `<img src="https://pictures.example/${n}.png" alt="Class ${n}">${words}<a href="#">Book now</a>`;
  it("are told apart by the picture before each, and by its words when there are any; who can't see it hears what it shows, and how far down they are", () => {
    open([1, 2, 3, 4, 5].map((n) => card(n)).join("") + card(6, "<p>For beginners</p>")); const rows = screen.getAllByRole("textbox", { name: "Where “Book now” goes" }); expect(rows).toHaveLength(6);
    expect(rows.map((x) => x.closest("li")!.querySelector("img")!.getAttribute("src"))).toEqual([1, 2, 3, 4, 5, 6].map((n) => `https://pictures.example/${n}.png`));
    const says = (x: HTMLElement) => document.getElementById(x.getAttribute("aria-describedby")!)!.textContent; expect(says(rows[1])).toBe("The one after this picture. The picture shows “Class 2”. Number 2 of 6 with these words."); expect(says(rows[5])).toBe("The one after “For beginners”. The picture shows “Class 6”. Number 6 of 6 with these words.");
    // filled in, it's in the other list, and still the same one of the six
    type(rows[0], "acme.example/one"); act(() => screen.getByRole("button", { name: "Elsewhere" }).focus()); const now = screen.getAllByRole("textbox", { name: "Where “Book now” goes" }); expect(now).toHaveLength(5); expect(says(now[0])).toMatch(/Number 2 of 6 with these words\.$/);
  });
});

describe("where they went before", () => {
  const card = (t: string, to = "#", says = "Book now") => `<h2>${t}</h2><a href="${to}">${says}</a>`, T = "https://acme.example/times", again = () => screen.queryAllByRole("button", { name: /^Use / }).map((x) => x.textContent), li = (el: HTMLElement) => el.closest("li")!;
  it("is one press away under the box: it's in the email and ticked, and the keys stay there without opening the box", async () => {
    const p = open(card("Yoga") + card("Pilates") + card("Prices", "", "See the prices"), false, [card("Yoga", `${T}/yoga`) + card("Barre", `${T}/barre/`) + card("Old", "mailto:ada@acme.example", "Write to us")]);
    expect(again()).toEqual(["Use acme.example/times/yoga again", "Use acme.example/times/barre again", "Use acme.example/times/barre again", "Use acme.example/times/yoga again"]);
    const first = screen.getAllByRole("button", { name: "Use acme.example/times/barre again" })[0], row = li(first); await user.click(first);
    expect(p.now()).toBe(card("Yoga", `${T}/barre/`) + card("Pilates") + card("Prices", "", "See the prices")); expect(p.steps).toEqual(["filling in a link"]); expect(row).toHaveAttribute("data-done"); expect(within(row).getByRole("textbox")).toHaveValue(`${T}/barre/`); expect(document.activeElement).toBe(row); expect(left()).toBe("2 left");
    // nothing's offered where it's done, nor for other words. They went to several pages, so it isn't said that the others go there too
    expect(again()).toEqual(["Use acme.example/times/barre again", "Use acme.example/times/yoga again"]); await user.click(screen.getByRole("button", { name: "Use acme.example/times/yoga again" })); expect(p.now()).toContain(card("Pilates", `${T}/yoga`)); expect(again()).toEqual([]);
    // taken out of the box again, they're offered again there and then, before it's left
    type(within(row).getByRole("textbox"), ""); expect(again()).toEqual(["Use acme.example/times/yoga again", "Use acme.example/times/barre again"]); expect(row).not.toHaveAttribute("data-done"); act(() => screen.getAllByRole("textbox")[1].focus()); expect(again()).toHaveLength(2); expect(row).not.toHaveAttribute("data-done"); expect(left()).toBe("2 left");
  });
  it("when they all went to one page, the first one that has it again has it for the others in one press, and that's one step", async () => {
    const now = card("Yoga", T) + card("Barre") + card("More", "#", "Read more") + card("Boxing") + card("Pilates"), p = open(now, false, [card("Yoga", T) + card("Spin", T) + card("More", `${T}/more`, "Read more")]);
    expect(again()).toEqual(["Use acme.example/times again", "Use acme.example/times/more again", "Use acme.example/times again", "Use acme.example/times again"]); const second = screen.getAllByRole("button", { name: "Use acme.example/times again" })[1], row = li(second); await user.click(second);
    expect(again()).toEqual(["Use acme.example/times again", "Use acme.example/times/more again", "Use it for the other 2 empty “Book now” buttons too", "Use acme.example/times again"]); const all = within(row).getByRole("button", { name: /^Use it for/ }); await user.click(all);
    expect(p.now()).toBe(card("Yoga", T) + card("Barre", T) + card("More", "#", "Read more") + card("Boxing", T) + card("Pilates", T)); expect(p.steps).toEqual(["filling in a link", "filling in links"]); expect(document.activeElement).toBe(row); expect(left()).toBe("1 left"); expect(screen.getAllByRole("textbox").map((x) => (x as HTMLInputElement).value)).toEqual([T, "", T, T]); expect(again()).toEqual(["Use acme.example/times/more again"]);
    // an undo has them all back
    p.change(now); expect(left()).toBe("4 left"); expect(again()).toHaveLength(4);
  });
  it("on the first time too: what's typed in one is there for the others like it, not for those that have something in them", async () => {
    const p = open(card("Yoga") + card("Barre") + card("Prices", "#", "See the prices") + card("Boxing")), boxes = screen.getAllByRole("textbox"), offer = () => again()[0]; expect(offer()).toBeUndefined();
    type(boxes[0], "acme"); expect(offer()).toBeUndefined(); type(boxes[0], "acme.example/times"); expect(again()).toEqual(["Use it for the other 2 empty “Book now” buttons too"]); type(boxes[3], "acme.example/box"); expect(again()).toEqual(["Use it for the other empty “Book now” button too"]); expect(within(li(boxes[0])).getByRole("button")).toBeInTheDocument();
    // (nothing moves when there are none left: the line stays, empty)
    type(boxes[1], "acme.example/barre"); expect(again()).toEqual([]); expect(li(boxes[0]).querySelector(".kcm-cv-again")).toHaveTextContent(/^\s*$/); type(boxes[1], ""); await user.click(within(li(boxes[0])).getByRole("button", { name: /^Use it for/ }));
    expect(p.now()).toBe(card("Yoga", T) + card("Barre", T) + card("Prices", "#", "See the prices") + card("Boxing", "https://acme.example/box")); expect(p.steps).toEqual(Array(3).fill("filling in a link"));
    // emptied again, another one that's filled in has it
    type(boxes[0], ""); type(boxes[1], ""); type(boxes[1], "acme.example/barre"); expect(within(li(boxes[1])).getByRole("button", { name: "Use it for the other empty “Book now” button too" })).toBeInTheDocument();
    // left and come back to: what's filled in by now is nobody's to pass on
    act(() => screen.getByRole("button", { name: "Elsewhere" }).focus()); await user.click(screen.getByRole("button", { name: /^Already filled in/ })); expect(again()).toEqual([]); expect(document.querySelectorAll(".kcm-cv-had .kcm-cv-again")).toHaveLength(0); cleanup();
    // straight from the box it's typed in: that's one step, and the others are the next
    const q = open(card("Yoga") + card("Barre") + card("Boxing")); type(screen.getAllByRole("textbox")[0], "acme.example/times"); await user.click(screen.getByRole("button", { name: /^Use it for/ })); expect(q.steps).toEqual(["filling in a link", "filling in links"]); expect(q.now()).toBe(card("Yoga", T) + card("Barre", T) + card("Boxing", T));
  });
  it("those that look as they did have theirs back in one press. Which ones is said beside each, and the question with the button that answers it", async () => {
    const day = (d: string, to = "") => `<p>${d}</p><p>7 pm</p><a href="${to || "#"}">Book now</a>`, week = (t: string, to = "") => `<h2>${t}</h2>` + ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"].map((d) => day(d, to && `${to}/${d}`)).join(""), now = week("February") + day("Sunday"), p = open(now, false, [week("January", T)]), boxes = () => screen.getAllByRole("textbox"), marked = () => boxes().map((x) => /It looks the same as before\.$/.test(document.getElementById(x.getAttribute("aria-describedby")!)!.textContent!));
    expect(screen.getByText("3 of these links look the same as before. Do they still go to the same pages?")).toBeInTheDocument(); expect(marked()).toEqual([false, true, true, true, false, false]); expect(boxes()[1]).toHaveAccessibleDescription("The one after “Tuesday 7 pm”. It looks the same as before."); type(boxes()[1], "acme.exam"); expect(marked()).toEqual([false, false, true, true, false, false]);
    expect(screen.getByText(/^2 of these links look the same as before/)).toBeInTheDocument(); type(boxes()[1], ""); const all = screen.getByRole("button", { name: "Yes, use their old addresses" }), place = all.parentElement!; expect(all).toHaveAccessibleDescription("3 of these links look the same as before. Do they still go to the same pages?"); await user.click(all);
    expect(p.now()).toBe(["Tuesday", "Wednesday", "Thursday"].reduce((x, d) => x.replace(day(d), day(d, `${T}/${d}`)), now)); expect(p.steps).toEqual(["filling in links"]); expect(document.activeElement).toBe(place); expect(place).toHaveTextContent("Filled in"); expect(within(place).queryByRole("button")).toBeNull(); expect(marked()).not.toContain(true); expect(left()).toBe("3 left");
    p.change(now); expect(screen.getByRole("button", { name: "Yes, use their old addresses" })).toBeInTheDocument(); type(boxes()[1], "acme.example/a"); type(boxes()[2], "acme.example/b"); expect(screen.getByText("One of these links looks the same as before. Does it still go to the same page?")).toBeInTheDocument(); expect(screen.getByRole("button", { name: "Yes, use its old address" })).toBeInTheDocument(); cleanup();
    // one by itself has its own under the box, and that's enough
    const three = (t: string, to = "") => `<h2>${t}</h2>${["Monday", "Tuesday", "Friday"].map((d) => day(d, to)).join("")}`; open(three("February") + day("Sunday"), false, [three("January", T)]); expect(screen.queryByText(/^One of these/)).toBeNull(); expect(marked()).toEqual([false, true, false, false]); expect(again()).toEqual(Array(4).fill("Use acme.example/times again"));
  });
  it("after an undo, what's half typed in another box is still there. In another email it's nobody's", async () => {
    const two = card("Yoga") + card("Pilates") + card("Barre"), p = open(two, false, [card("Yoga", `${T}/yoga`) + card("Spin", `${T}/spin`)]), boxes = () => screen.getAllByRole("textbox").map((x) => (x as HTMLInputElement).value);
    type(screen.getAllByRole("textbox")[0], "northwind"); await user.click(within(li(screen.getAllByRole("textbox")[2])).getByRole("button", { name: /yoga again$/ })); expect(boxes()).toEqual(["northwind", "", `${T}/yoga`]); p.change(two); expect(boxes()).toEqual(["northwind", "", ""]); expect(left()).toBe("3 left");
    p.change(card("Dance") + card("Pilates") + card("Barre")); expect(boxes()).toEqual(["", "", ""]);
  });
  it("one press is one press: the second half of a double click does nothing, and what's half typed in another box is a step of its own before it", async () => {
    const pic = '<img src="https://pictures.example/mugs.png">', p = open(card("Yoga") + card("Pilates") + pic, false, [card("Yoga", `${T}/yoga`) + card("Barre", `${T}/barre`)]);
    // (by then something else is under it)
    fireEvent.click(screen.getAllByRole("button", { name: /yoga again$/ })[0], { detail: 1 }); fireEvent.click(screen.getAllByRole("button", { name: /yoga again$/ })[0], { detail: 2 }); fireEvent.click(screen.getByRole("button", { name: "It’s only there to look nice" }), { detail: 2 }); expect(p.now()).toBe(card("Yoga", `${T}/yoga`) + card("Pilates") + pic); expect(p.steps).toEqual(["filling in a link"]);
    type(box("What this picture shows"), "Four mugs"); await user.click(screen.getByRole("button", { name: /barre again$/ })); expect(p.steps).toEqual(["filling in a link", "describing a picture", "filling in a link"]); expect(p.now()).toContain(`${T}/barre`); expect(p.now()).toContain("Four mugs");
  });
  it("one that's a picture says so, and what was half typed in the box gives way", async () => {
    const pic = (to: string, alt = "") => `<a href="${to}"><img src="https://pictures.example/book.png" alt="${alt}"></a>`, three = (to: string) => `<p>Hi</p>${pic(to)}<p>You</p>${pic("")}<p>There</p>${pic("")}`, p = open(three("#"), false, [pic(T)]), first = screen.getAllByRole("button", { name: "Use acme.example/times again" })[0], row = li(first);
    type(within(row).getByRole("textbox"), "acme.exam ple"); await user.click(first); expect(p.steps).toEqual(["filling in a link"]); expect(p.now()).toBe(three(T)); expect(screen.getAllByRole("textbox")[0]).toHaveValue(T);
    expect(within(row).getByRole("button")).toHaveTextContent("Use it for the other 2 like it too"); type(screen.getAllByRole("textbox")[1], "acme.example/x"); expect(within(row).getByRole("button")).toHaveTextContent("Use it for the other one like it too");
  });
  it("a long address is told without what follows its “?”, or by its start and its end. By all of it when another one would read the same, and once it's in all of it is under the box", async () => {
    const long = (end: string) => `https://acme.example/${"a".repeat(80)}/${end}${"b".repeat(80)}`, said = (to: string) => to.slice(8), cut = (to: string) => `${said(to).slice(0, 30)}…${to.slice(-30)}`, news = "?utm_source=news&utm_medium=email&utm_campaign=january";
    open(card("Yoga"), false, [card("Spin", `${T}/spin${news}`) + card("Barre", `${T}/barre${news}`) + card("Old", `${T}?page=2`)]); expect(again()).toEqual(["Use acme.example/times?page=2 again", "Use acme.example/times/spin?… again", "Use acme.example/times/barre?… again"]); cleanup();
    open(card("Yoga"), false, [card("Spin", `${T}${news}1`) + card("Barre", `${T}${news}2`)]); expect(again()).toEqual([`Use acme.example/times${news}2 again`, `Use acme.example/times${news}1 again`]); cleanup();
    open(card("Yoga"), false, [card("Spin", long("1")) + card("Barre", `${T}/barre`)]); expect(again()).toEqual(["Use acme.example/times/barre again", `Use ${cut(long("1"))} again`]); expect(screen.getAllByRole("button", { name: /again$/ })[1]).toHaveAttribute("title", long("1")); cleanup();
    open(card("Yoga"), false, [card("Spin", long("1")) + card("Barre", long("2"))]); expect(cut(long("1"))).toBe(cut(long("2"))); expect(again()).toEqual([`Use ${said(long("2"))} again`, `Use ${said(long("1"))} again`]);
    await user.click(screen.getAllByRole("button", { name: /again$/ })[0]); const full = document.querySelector("li[data-done] .kcm-cv-to")!; expect(full).toHaveTextContent(said(long("2"))); expect(full).toHaveAttribute("data-long"); cleanup();
    // (one that fits where there's more room isn't said twice there)
    open(card("Yoga")); type(screen.getByRole("textbox"), `${T}/a-class-on-monday-at-seven`); expect(document.querySelector(".kcm-cv-to")).not.toHaveAttribute("data-long");
  });
  it("isn't there without an earlier version, or when that has none", () => { for (const was of [undefined, [], [card("Pilates")], ["<"]]) { open(card("Yoga"), false, was); expect(again()).toEqual([]); cleanup(); } });
});

describe("the design it was made as", () => {
  const CANVA: From = { by: "canva", id: "DAFexample01", page: 2, at: "2026-12-20T09:00:00.000Z", title: "January news" }, FILE: From = { by: "file", title: "January news" };
  function beside(from: From, { state, live, before, readOnly }: { state?: CanvaState; live?: boolean; before?(t: TestCrm): void; readOnly?: boolean } = {}) {
    const t = makeTestCrm(), did = { onHtml: vi.fn(), onBring: vi.fn(), onCode: vi.fn(), onBlocks: vi.fn() };
    if (live) Object.defineProperty(t.backend, "kind", { value: "supabase" });
    if (state) vi.spyOn(t.backend, "mktCanva").mockResolvedValue(state);
    before?.(t); render(<CanvaPart from={from} html={MAIL} readOnly={readOnly} {...did} />, { wrapper: t.Wrapper });
    return { t, ...did, ways: async () => { await act(async () => { await new Promise((r) => { setTimeout(r, 0); }); }); return [...document.querySelectorAll(".kcm-cv-in a, .kcm-cv-in button")].map((x) => x.textContent); } };
  }
  const ON: CanvaState = { ready: true, connected: true, name: "Ada" }, OFF: CanvaState = { ready: true, connected: false, name: null }, NOT: CanvaState = { ready: false, connected: false, name: null };
  const back = () => act(async () => { window.dispatchEvent(new Event("focus")); await new Promise((r) => { setTimeout(r, 0); }); });

  it("says which, and how old this version is, or that it came in from a file", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-30T12:00:00Z"), toFake: ["Date"] }); beside(CANVA, { state: ON }); const part = screen.getByRole("region", { name: "The design" }); expect(within(part).getByRole("heading", { name: "January news" })).toBeInTheDocument(); expect(part).toHaveTextContent(/Made in Canva\. This version is from .+\./); cleanup(); vi.useRealTimers();
    beside(FILE, { state: ON }); expect(screen.getByText("It came in from a file.")).toBeInTheDocument(); cleanup(); beside({ ...FILE, id: "DAFexample01", title: "" }, { state: ON }); expect(screen.getByRole("heading", { name: "Your design" })).toBeInTheDocument(); expect(screen.getByText("Made in Canva. It came in from a file.")).toBeInTheDocument(); await act(async () => {});
  });
  it("Edit in Canva opens the design itself, in a tab of its own, for whoever may see it there", async () => {
    for (const from of [CANVA, { ...FILE, id: "DAFexample01" }]) { const p = beside(from, { live: true, state: NOT }); await p.ways(); const a = screen.getByRole("link", { name: "Edit in Canva (opens in a new tab)" }); expect(a).toHaveAttribute("href", "https://www.canva.com/design/DAFexample01/edit"); expect(a).toHaveAttribute("target", "_blank"); expect(a).toHaveAttribute("rel", "noopener noreferrer"); cleanup(); }
    const p = beside(CANVA); await p.ways(); expect(screen.getByRole("link", { name: /^Edit in Canva/ })).toHaveAttribute("href", "/crm-demo/canva.html");
  });
  it("the ways on: the latest when it's connected, connecting when it was and isn't, and a new file whenever the latest can't come by itself", async () => {
    const ways = async (from: From, state: CanvaState) => { const got = await beside(from, { live: true, state }).ways(); cleanup(); return got.map((x) => x!.replace(" (opens in a new tab)", "")); };
    expect(await ways(CANVA, ON)).toEqual(["Edit in Canva", "Bring in the latest"]); expect(await ways(CANVA, OFF)).toEqual(["Edit in Canva", "Connect to Canva", "Bring in a new file"]); expect(await ways(CANVA, NOT)).toEqual(["Edit in Canva", "Bring in a new file"]);
    // one that came as a file isn't asked to connect anything
    expect(await ways({ ...FILE, id: "DAFexample01" }, ON)).toEqual(["Edit in Canva", "Bring in the latest"]); expect(await ways({ ...FILE, id: "DAFexample01" }, OFF)).toEqual(["Edit in Canva", "Bring in a new file"]); expect(await ways(FILE, ON)).toEqual(["Bring in a new file"]);
  });
  it("the latest is of the same page, or it isn't known which: a file doesn't say. A new file is a new file", async () => {
    const a = beside(CANVA, { state: ON }); await user.click(await screen.findByRole("button", { name: "Bring in the latest" })); expect(a.onBring).toHaveBeenLastCalledWith({ latest: { id: "DAFexample01", page: 2, title: "January news" } }); cleanup();
    const b = beside({ ...FILE, id: "DAFexample01" }, { state: ON }); await user.click(await screen.findByRole("button", { name: "Bring in the latest" })); expect(b.onBring).toHaveBeenLastCalledWith({ latest: { id: "DAFexample01", page: null, title: "January news" } }); cleanup();
    const c = beside(FILE, { state: ON }); await user.click(await screen.findByRole("button", { name: "Bring in a new file" })); expect(c.onBring).toHaveBeenLastCalledWith({ byFile: true });
  });
  it("when it's been changed there since, it says so once they're back, and brings nothing in by itself", async () => {
    let at = CANVA.at; const p = beside(CANVA, { state: ON, before: (t) => { vi.spyOn(t.backend, "mktCanvaDesign").mockImplementation(async (id) => ({ id, title: "January news", kind: "email", pages: 2, look: null, changedAt: at })); } }); await p.ways(); expect(screen.queryByText(/has changed in Canva/)).toBeNull();
    at = "2026-12-29T09:00:00.000Z"; vi.spyOn(Date, "now").mockReturnValue(Date.now() + 5_000); await back(); expect(await screen.findByText("This has changed in Canva. Bring in the latest?")).toBeInTheDocument(); expect(screen.getByRole("button", { name: "Bring in the latest" })).toHaveAttribute("data-variant", "primary"); expect(p.onBring).not.toHaveBeenCalled();
  });
  it("it can't be found out whether it was: not a word, and the ways on are all there", async () => { const p = beside(CANVA, { state: ON, before: (t) => { vi.spyOn(t.backend, "mktCanvaDesign").mockRejectedValue(new CrmError("CRM_NOT_FOUND", "That design isn’t in Canva any more.")); } }); expect(await p.ways()).toHaveLength(2); expect(screen.queryByRole("alert")).toBeNull(); expect(screen.queryByText(/isn’t in Canva any more/)).toBeNull(); });
  it("connecting it from here opens the tab, says what's going on, and carries on when they're back", async () => {
    const tab = { close: vi.fn(), closed: false, opener: {}, location: { href: "" } }; vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window); let state = OFF;
    beside(CANVA, { live: true, before: (t) => { vi.spyOn(t.backend, "mktCanva").mockImplementation(async () => state); vi.spyOn(t.backend, "mktCanvaStart").mockResolvedValue("https://www.canva.com/api/oauth/authorize?state=abc"); vi.spyOn(t.backend, "mktCanvaDesign").mockResolvedValue({ id: "DAFexample01", title: "January news", kind: "email", pages: 2, look: null, changedAt: CANVA.at }); } });
    expect(await screen.findByText("Connect your Canva to bring in what’s changed there.")).toBeInTheDocument(); await user.click(screen.getByRole("button", { name: "Connect to Canva" })); expect(tab.location.href).toContain("https://www.canva.com/"); expect(screen.getByText("Canva is open in another tab. Connect it there and this page carries on by itself.")).toBeInTheDocument(); expect(screen.getByRole("button", { name: "Open Canva again" })).toBeInTheDocument();
    state = ON; await back(); expect(await screen.findByRole("button", { name: "Bring in the latest" })).toHaveFocus(); expect(screen.queryByText(/open in another tab/)).toBeNull();
  });
  it("says where its words are changed and what's added at the bottom, and the code and blocks are there for whoever asks", async () => {
    const p = beside(CANVA, { state: ON }); expect(screen.getByText("Its words are changed in Canva. Then bring it in again. If anything in it has changed, Kanbo asks again where its buttons go, with the old addresses one press away. An address you put on a button in Canva comes along by itself.")).toBeInTheDocument(); expect(screen.getByText("Your address and the unsubscribe link are added at the bottom, so Canva’s footer can go.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show the code" })); await user.click(screen.getByRole("button", { name: "Use blocks instead" })); expect(p.onCode).toHaveBeenCalledTimes(1); expect(p.onBlocks).toHaveBeenCalledTimes(1); cleanup();
    beside(FILE, { state: ON }); expect(screen.getByText("Its words are changed where it was made. Then press “Bring in a new file”. If anything in it has changed, Kanbo asks again where its buttons go, with the old addresses one press away.")).toBeInTheDocument(); await act(async () => {});
  });
  it("only to look at: which design it is, and nothing to press or fill in", async () => { beside(CANVA, { state: ON, readOnly: true }); await act(async () => {}); expect(screen.getByRole("heading", { name: "January news" })).toBeInTheDocument(); expect(screen.queryByRole("button")).toBeNull(); expect(screen.queryByRole("textbox")).toBeNull(); expect(screen.queryByRole("link")).toBeNull(); });
  it("has nothing left of what was typed for another design", async () => { const t = makeTestCrm(); const { rerender } = render(<CanvaPart from={FILE} html={MAIL} onHtml={() => {}} onBring={() => {}} onCode={() => {}} onBlocks={() => {}} />, { wrapper: t.Wrapper }); type(box("Where “Book a place” goes"), "acme.exam"); rerender(<CanvaPart from={CANVA} html='<a href="#">Book a place</a>' onHtml={() => {}} onBring={() => {}} onCode={() => {}} onBlocks={() => {}} />); await waitFor(() => expect(box("Where “Book a place” goes")).toHaveValue("")); });
});
