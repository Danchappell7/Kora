/* Beside an email that was made somewhere else: which design it is and how to change it, and what's left before it can go out. What's typed is kept, and nothing moves under the cursor. */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CanvaState } from "../../../../supabase/functions/_shared/campaigns/types";
import { CrmError } from "../../data/backend";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { user } from "../email/testUser";
import { CanvaPart, ToFinish } from "./CanvaPart";
import type { From } from "./mailFile";
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const MAIL = '<p>Mugs, half price</p><a href="#">Read more</a><a href="https://acme.example/times">See the times</a><p>Supper on Thursday</p><a href="">Read more</a><a href="#">Book a place</a>'
  + '<img src="https://pictures.example/mugs.png"><img src="https://pictures.example/supper.png" alt="Image"><img src="https://pictures.example/logo.png" alt="Acme">';
/** The list over an email that keeps what's put in, as the designer does. */
function open(first: string, canva = false) {
  const steps: string[] = [], held = { html: first, set: (_: string) => {} };
  const All = () => { const [html, set] = useState(first); held.html = html; held.set = set; return <><ToFinish html={html} canva={canva} onHtml={(h, what) => { steps.push(what); set(h); }} /><button>Elsewhere</button></>; };
  render(<All />, { wrapper: makeTestCrm().Wrapper });
  return { steps, now: () => held.html, /** an undo, or a newer one */ change: (h: string) => act(() => held.set(h)) };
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
    const p = open(FULL); await user.click(line()!); type(boxes()[0], "our website"); elsewhere(); expect(had().getByRole("alert")).toHaveTextContent("That isn’t an address. It should look like yourname.com/page."); expect(boxes()[0]).toHaveValue("our website"); expect(p.now()).toBe(FULL);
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
    const to = `https://acme.example/${"evening-".repeat(20)}classes`, p = open(`<a href="${to}">Book</a>`); await user.click(line()!); expect(says(boxes()[0])).toBe(to.replace("https://", "")); type(boxes()[0], "acme.example/x"); elsewhere(); expect(document.querySelector(".kcm-cv-to")).toBeNull(); p.change(`<a href="${to}">Book</a>`); expect(boxes()[0]).toHaveValue(to);
  });
  it("says that what's in the design itself comes back with the next version, when there can be one", async () => {
    const all = (whole: boolean, canva: boolean) => { render(<ToFinish html={FULL} onHtml={() => {}} whole={whole} canva={canva} />, { wrapper: makeTestCrm().Wrapper }); fireEvent.click(line()!); const x = screen.queryByText(/^What’s in the design itself comes back/)?.textContent; cleanup(); return x; };
    expect(all(true, true)).toMatch(/change it in Canva too\.$/); expect(all(true, false)).toMatch(/change it where it was made too\.$/); expect(all(false, false)).toBeUndefined();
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
    const p = beside(CANVA, { state: ON }); expect(screen.getByText("Its words are changed in Canva. Then bring it in again: what you filled in here comes along.")).toBeInTheDocument(); expect(screen.getByText("Your address and the unsubscribe link are added at the bottom, so Canva’s footer can go.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show the code" })); await user.click(screen.getByRole("button", { name: "Use blocks instead" })); expect(p.onCode).toHaveBeenCalledTimes(1); expect(p.onBlocks).toHaveBeenCalledTimes(1); cleanup();
    beside(FILE, { state: ON }); expect(screen.getByText("Its words are changed where it was made. Then press “Bring in a new file”: what you filled in here comes along.")).toBeInTheDocument(); await act(async () => {});
  });
  it("only to look at: which design it is, and nothing to press or fill in", async () => { beside(CANVA, { state: ON, readOnly: true }); await act(async () => {}); expect(screen.getByRole("heading", { name: "January news" })).toBeInTheDocument(); expect(screen.queryByRole("button")).toBeNull(); expect(screen.queryByRole("textbox")).toBeNull(); expect(screen.queryByRole("link")).toBeNull(); });
  it("has nothing left of what was typed for another design", async () => { const t = makeTestCrm(); const { rerender } = render(<CanvaPart from={FILE} html={MAIL} onHtml={() => {}} onBring={() => {}} onCode={() => {}} onBlocks={() => {}} />, { wrapper: t.Wrapper }); type(box("Where “Book a place” goes"), "acme.exam"); rerender(<CanvaPart from={CANVA} html='<a href="#">Book a place</a>' onHtml={() => {}} onBring={() => {}} onCode={() => {}} onBlocks={() => {}} />); await waitFor(() => expect(box("Where “Book a place” goes")).toHaveValue("")); });
});
