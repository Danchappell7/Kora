/* An email made somewhere else: its file read as it was written, nothing cut short without a word, and what can't be sent said in words. */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_THEME, type Brand, type Content, type Problem } from "../../../../supabase/functions/_shared/campaigns/types";
import { makeTestCrm } from "../../data/testkit";
import { user } from "../email/testUser";
import { HTML_MOST, isPage, looksLikeHtml, readPage, tooLong } from "./DesignerHtml";
import { HtmlMode } from "./HtmlMode";
import { asItCame, withFrom } from "./mailFile";
afterEach(() => { cleanup(); vi.useRealTimers(); });

const brand = { id: 1, name: "Northwind Studio", logoUrl: null, theme: DEFAULT_THEME, company: "Northwind Studio Ltd", companyNo: "", registeredOffice: "", postalAddress: "1 Example Street", privacyUrl: null } as unknown as Brand;
const bytes = (s: string, name: string) => { const b = { "utf-8": () => new TextEncoder().encode(s), latin: () => Uint8Array.from(s, (c) => ({ "€": 0x80, "’": 0x92 })[c] ?? c.charCodeAt(0)) }[name]!(); return b; };
const file = (b: Uint8Array, name = "autumn.html", type = "text/html") => { const f = new File([b as BlobPart], name, { type }); f.arrayBuffer = async () => b.slice().buffer as ArrayBuffer; return f; };

describe("a file of code", () => {
  it("keeps its £, its accents and its curly quotes, however old it is", async () => {
    expect(await readPage(file(bytes("<p>£5 café ’</p>", "utf-8")))).toEqual({ html: "<p>£5 café ’</p>" });
    // one that says which letters it was written in, and one that doesn't
    expect(await readPage(file(bytes(`<meta http-equiv="Content-Type" content="text/html; charset=iso-8859-1"><p>£5 café</p>`, "latin")))).toMatchObject({ html: expect.stringContaining("<p>£5 café</p>") });
    expect(await readPage(file(bytes("<p>£5 café €9 ’</p>", "latin")))).toEqual({ html: "<p>£5 café €9 ’</p>" });
    // and one that says something nobody knows
    expect(await readPage(file(bytes(`<meta charset="x-nobody"><p>£5</p>`, "latin")))).toMatchObject({ html: expect.stringContaining("£5") });
  });
  it("isn't cut short, or taken for something it isn't: it says why it can't be used", async () => {
    expect(await readPage(file(new Uint8Array(HTML_MOST + 1).fill(97)))).toEqual({ trouble: "That’s 1,000,001 letters of code, and 1,000,000 is the most. Pictures belong on the web, not inside the code." });
    expect(await readPage(file(bytes("x", "utf-8"), "prices.pdf", "application/pdf"))).toEqual({ trouble: "“prices.pdf” isn’t an HTML file. Its name should end in .html." });
    expect(await readPage(file(bytes("  \n", "utf-8")))).toEqual({ trouble: "There’s nothing in “autumn.html”." });
    const lost = file(bytes("x", "utf-8")); lost.arrayBuffer = async () => { throw new Error("NotReadableError"); };
    expect(await readPage(lost)).toEqual({ trouble: "Kanbo couldn’t read that file. Try it again, or paste what’s in it." });
    expect(isPage(file(bytes("", "utf-8"), "a.HTM", ""))).toBe(true); expect(tooLong("<p>fine</p>")).toBeNull();
  });
  it("tells a page of code from words with a < in them", () => {
    for (const s of ["<!DOCTYPE html PUBLIC \"-//W3C\">", "  <html lang=en>", "<!-- made by a tool --><table>", "<body>", "<center>Hi"]) expect(looksLikeHtml(s), s).toBe(true);
    for (const s of ["Come at <6pm", "a < b and html", "<3 from all of us", "", "Hello <html> people"]) expect(looksLikeHtml(s), s).toBe(false);
  });
});

/** The view, over an email that stays as it is unless `again` changes it. */
const open = (html: string, o: { readOnly?: boolean; narrow?: boolean; toDo?: boolean; problems?: Problem[] } = {}) => {
  const onHtml = vi.fn(), onBack = vi.fn(), onBring = vi.fn(), content: Content = { subject: "", preview: "", design: null, html };
  const All = ({ html, toDo = false }: { html: string; toDo?: boolean }) => { const [coding, onCoding] = useState(false); return <HtmlMode content={{ ...content, html }} brand={brand} fields={[]} {...{ onHtml, onBack, onBring, coding, onCoding }} device="desktop" onDevice={() => {}} narrow={false} {...o} toDo={toDo} />; };
  const { rerender } = render(<All html={html} toDo={o.toDo} />, { wrapper: makeTestCrm().Wrapper });
  return { onHtml, onBack, onBring, again: (h: string, toDo?: boolean) => rerender(<All html={h} toDo={toDo} />) };
};
const code = () => screen.getByRole("textbox", { name: "The email’s HTML" });

const BOXED: Problem = { level: "stop", part: "design", message: "The link “Book” doesn’t go anywhere yet.", box: true }, LEAVES: Problem = { level: "stop", part: "design", message: "The link “Leave” isn’t our way to unsubscribe." }, PICTURES: Problem = { level: "warn", part: "design", message: "It’s nearly all pictures." };

describe("the code beside what people get", () => {
  const shown = () => new DOMParser().parseFromString(document.querySelector("iframe")!.getAttribute("srcdoc")!, "text/html");
  it("says in words what's taken out, never touches the code itself, and shows it without", () => {
    const html = `<p>Hi</p><script>steal()</script><form action="https://bad.example"><input></form>`;
    open(html);
    expect(code()).toHaveValue(html);
    const note = screen.getByText("Taken out before it’s sent").closest(".kcm-d-out")!; expect(note.querySelectorAll("li").length).toBeGreaterThanOrEqual(2); expect(note.parentElement).toHaveAttribute("role", "status");
    expect(shown().querySelector("script, form, input")).toBeNull(); expect(shown().body.textContent).toContain("Hi");
  });
  it("another tool's tag for a name is ours, and it says which", () => {
    open("<p>Hello *|FNAME|*</p>");
    const list = document.querySelector(".kcm-d-names")!; expect(list).toHaveTextContent("*|FNAME|* is now First name"); expect(shown().body.textContent).not.toContain("*|");
  });
  it("nothing's taken out of a plain one, so nothing's said", () => { open("<p>Hi</p>"); expect(screen.queryByText("Taken out before it’s sent")).toBeNull(); });
  it("follows the writing a moment behind, so a big one doesn't hold up the keys", async () => {
    const p = open("<p>One</p>"); fireEvent.change(code(), { target: { value: "<p>Two</p>" } });
    expect(p.onHtml.mock.calls).toEqual([["<p>Two</p>", "changing the HTML", "html"]]);
    p.again("<p>Two</p>"); expect(shown().body.textContent).toContain("One"); await waitFor(() => expect(shown().body.textContent).toContain("Two"));
  });
  it("more than there's room for changes nothing, and says so", () => {
    const p = open("<p>One</p>"); fireEvent.change(code(), { target: { value: "x".repeat(HTML_MOST + 1) } });
    expect(p.onHtml).not.toHaveBeenCalled(); expect(screen.getByRole("alert")).toHaveTextContent("1,000,000 is the most. Pictures belong on the web, not inside the code. Nothing was changed."); expect(code()).toHaveValue("<p>One</p>");
  });
  it("a file, whatever it is, or several at once, and a design are for the sheet to bring in", async () => {
    const p = open("<p>One</p>"), pick = document.querySelector<HTMLInputElement>(".kcm-d-code input[type=file]")!, files = [file(bytes("<p>Hi</p>", "utf-8"), "email.html"), file(bytes("x", "utf-8"), "a.png", "image/png")]; expect(pick.multiple).toBe(true); expect(pick.accept).toMatch(/^\.zip,.*\.html/);
    const press = vi.spyOn(pick, "click"); await user.click(screen.getByRole("button", { name: "Open a file" })); expect(press).toHaveBeenCalledTimes(1); Object.defineProperty(pick, "files", { value: files }); fireEvent.change(pick); expect(p.onBring.mock.calls).toEqual([[{ files: files.map((f) => ({ file: f, path: f.name })) }]]);
    await user.click(screen.getByRole("button", { name: "Choose from Canva" })); expect(p.onBring).toHaveBeenLastCalledWith(); expect(p.onHtml).not.toHaveBeenCalled();
  });
  it("what's left to finish is over it, with how many: it opens on a press, and stays in its place when it's done", async () => {
    const p = open('<a href="#">Book</a><img src="https://pictures.example/a.png">'), bar = screen.getByRole("button", { name: "To finish 2" }); expect(bar).toHaveAttribute("aria-expanded", "false"); expect(screen.queryByRole("region", { name: "To finish" })).toBeNull(); await user.click(bar);
    const at = screen.getByRole("textbox", { name: "Where “Book” goes" }); act(() => at.focus()); fireEvent.change(at, { target: { value: "acme.example/book" } }); act(() => at.blur()); expect(p.onHtml).toHaveBeenLastCalledWith('<a href="https://acme.example/book">Book</a><img src="https://pictures.example/a.png">', "filling in a link");
    p.again('<a href="https://acme.example/book">Book</a><img src="https://pictures.example/a.png" alt="A class">'); await waitFor(() => expect(screen.getByRole("button", { name: "To finish" })).toHaveAttribute("aria-expanded", "true")); cleanup();
    // nothing to finish, or only to look at: there's no such thing
    open("<p>One</p>"); expect(screen.queryByRole("button", { name: /^To finish/ })).toBeNull(); cleanup(); open('<a href="#">Book</a>', { readOnly: true }); expect(screen.queryByRole("button", { name: /^To finish/ })).toBeNull(); await act(async () => {});
  });
  it("“Show me”, pressed at something that isn't right yet, opens what's left to finish, with the keys in the first box that's empty", async () => {
    open('<p>Hi</p><a href="#">Book</a><img src="https://pictures.example/a.png">', { toDo: true }); expect(await screen.findByRole("textbox", { name: "Where “Book” goes" })).toHaveFocus();
  });
  it("led there when there's nothing to finish, nobody is taken out of the code later on", async () => {
    const p = open("<p>One</p>", { toDo: true }); act(() => code().focus()); p.again('<p>One</p><a href="#">Book</a>', true);
    expect(await screen.findByRole("textbox", { name: "Where “Book” goes" })).toBeInTheDocument(); expect(code()).toHaveFocus();
  });
  it("what no box can put right is for the checklist beside it to say; on a phone, where that's another page, it's said here", async () => {
    const problems = [BOXED, LEAVES, PICTURES]; open('<a href="#">Book</a>', { problems }); expect(screen.getByRole("button", { name: "To finish 1" })).toBeInTheDocument(); expect(screen.queryByText(LEAVES.message)).toBeNull(); cleanup();
    open('<a href="#">Book</a>', { problems, narrow: true, toDo: true }); expect(await screen.findByText(LEAVES.message)).toBeInTheDocument(); expect(screen.getByText(PICTURES.message)).toBeInTheDocument(); expect(screen.queryByText(BOXED.message)).toBeNull(); expect(screen.getByRole("button", { name: "To finish 2" })).toBeInTheDocument(); expect(screen.getByRole("heading", { name: "To finish" })).toHaveFocus(); cleanup();
    // (also when that's all there is to say)
    open("<p>Come in</p>", { problems: [PICTURES], narrow: true, toDo: true }); expect(await screen.findByText(PICTURES.message)).toBeInTheDocument(); expect(screen.getByRole("heading", { name: "To finish" })).toHaveFocus();
  });
  it("what Canva gives to copy still has its pictures there: it says so, and how to bring it in instead", async () => {
    const p = open('<p>Hi</p><img src="https://export-download.canva.com/x/a.png" alt="A class">'); expect(screen.getByRole("alert")).toHaveTextContent(/still at Canva/); p.again("<p>Hi</p>"); await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });
  it("only to look at, it can't be written in; on a phone it's one side or the other", async () => {
    open("<p>One</p>", { readOnly: true }); expect(code()).toHaveAttribute("readonly"); expect(screen.queryByRole("button", { name: "Use blocks instead" })).toBeNull(); cleanup();
    open("<p>One</p>", { narrow: true }); expect(document.querySelector(".kcm-d-look")).not.toBeVisible();
    await user.click(screen.getByRole("button", { name: "What people get" })); expect(document.querySelector(".kcm-d-look")).toBeVisible(); expect(document.querySelector(".kcm-d-code")).not.toBeVisible();
    expect(document.querySelector(".kcm-d-preview")).toHaveAttribute("data-device", "phone");
    await act(async () => {});
  });
});

describe("one that came in whole", () => {
  const made = (html = '<p>Come in</p><a href="#">Book</a>') => withFrom(html, { by: "canva", id: "DAFexample01", page: 1, at: "2026-12-20T09:00:00.000Z", title: "January news" });
  it("is the email, with what's left beside it. The code is there for whoever asks for it, and goes again", async () => {
    open(made()); const beside = await screen.findByRole("region", { name: "The design" }); expect(within(beside).getByRole("heading", { name: "January news" })).toBeInTheDocument(); expect(within(beside).getByRole("textbox", { name: "Where “Book” goes" })).toBeInTheDocument(); expect(within(beside).getByRole("heading", { name: "To finish" })).not.toHaveFocus(); expect(screen.queryByRole("region", { name: "The code" })).toBeNull(); expect(screen.queryByText(/kanbo-from|HTML/)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Show the code" })); expect(code()).toHaveValue(made()); expect(screen.queryByRole("region", { name: "The design" })).toBeNull(); expect(screen.getByText("What you change in the code doesn’t come along when it’s brought in again. If anything in it has changed by then, Kanbo asks again where its buttons go, with the old addresses one press away.")).toBeInTheDocument();
    // its ways on are beside the email, not twice
    expect(screen.queryByRole("button", { name: /^(?:Open a file|Choose from Canva|Use blocks instead)$/ })).toBeNull(); await user.click(screen.getByRole("button", { name: "Hide the code" })); expect(await screen.findByRole("region", { name: "The design" })).toBeInTheDocument();
  });
  it("what's kept with it isn't in the code they see, and stays with it whatever they change there", async () => {
    const html = asItCame(made()), p = open(html); expect(html).not.toBe(made()); await user.click(await screen.findByRole("button", { name: "Show the code" })); expect(code()).toHaveValue(made()); fireEvent.change(code(), { target: { value: made().replace("Come in", "Come over") } }); expect(p.onHtml).toHaveBeenLastCalledWith(html.replace("Come in", "Come over"), "changing the HTML", "html");
    fireEvent.change(code(), { target: { value: "<p>Mine</p>" } }); expect(p.onHtml).toHaveBeenLastCalledWith("<p>Mine</p>", "changing the HTML", "html");
  });
  it("what's half typed is still there after a look at the code, or on a phone at the email. Not in another email", async () => {
    const at = () => screen.findByRole("textbox", { name: "Where “Book” goes" }), p = open(made()); fireEvent.change(await at(), { target: { value: "northwind studio/book" } }); await user.click(screen.getByRole("button", { name: "Show the code" })); await user.click(screen.getByRole("button", { name: "To finish 1" })); expect(await at()).toHaveValue("northwind studio/book"); await user.click(screen.getByRole("button", { name: "Hide the code" })); expect(await at()).toHaveValue("northwind studio/book"); expect(screen.getByRole("alert")).toHaveTextContent("That isn’t an address.");
    await user.click(screen.getByRole("button", { name: "Show the code" })); p.again(made('<p>Come in</p><a href="#">Join</a><a href="#">Book</a>')); await user.click(screen.getByRole("button", { name: "Hide the code" })); expect(await at()).toHaveValue(""); cleanup();
    open(made(), { narrow: true }); await user.click(await screen.findByRole("button", { name: "To finish (1)" })); fireEvent.change(await at(), { target: { value: "northwind studio/book" } }); await user.click(screen.getByRole("button", { name: "The email" })); expect(screen.queryByRole("region", { name: "The design" })).toBeNull(); await user.click(screen.getByRole("button", { name: "To finish (1)" })); expect(await at()).toHaveValue("northwind studio/book");
  });
  it("never says there's nothing left while something else in it is in the way of sending", async () => {
    open(made("<p>Come in</p>"), { problems: [LEAVES, PICTURES] }); const list = await screen.findByRole("region", { name: "To finish" }); expect(list).toHaveTextContent(LEAVES.message); expect(within(list).getByRole("status")).toHaveTextContent("1 left"); expect(screen.queryByText("Nothing left to finish.")).toBeNull();
    // (only worth a look: the checklist beside it says that) (at Canva still: that's the one thing to say)
    expect(screen.queryByText(PICTURES.message)).toBeNull(); cleanup();
    open(made("<p>Come in</p>"), { problems: [PICTURES] }); expect(await screen.findByText("Nothing left to finish.")).toBeInTheDocument(); cleanup();
    open(made('<p>Come in</p><img src="https://media.canva.com/a.png" alt="A class">'), { problems: [LEAVES] }); await user.click(screen.getByRole("button", { name: "Show the code" })); expect(screen.getByRole("alert")).toHaveTextContent(/still at Canva/); expect(screen.queryByText(LEAVES.message)).toBeNull();
  });
  it("what's taken out of it is said in its own words", async () => {
    open(made('<p>Hi</p><a href="{{ unsubscribe }}">Unsubscribe</a>')); expect(await screen.findByText(/^Canva’s unsubscribe link/)).toBeInTheDocument(); expect(screen.queryByText(/old platform/)).toBeNull(); cleanup();
    open('<p>Hi</p><a href="{{ unsubscribe }}">Unsubscribe</a>'); expect(await screen.findByText(/^The old platform’s unsubscribe link/)).toBeInTheDocument();
  });
  it("on a phone it's the email first, and what's to finish a press away, with how many", async () => {
    open(made(), { narrow: true }); expect(await screen.findByRole("button", { name: "The email" })).toHaveAttribute("aria-pressed", "true"); expect(screen.queryByRole("region", { name: "The design" })).toBeNull(); expect(document.querySelector(".kcm-d-look")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "To finish (1)" })); expect(screen.getByRole("region", { name: "The design" })).toBeInTheDocument(); expect(document.querySelector(".kcm-d-look")).not.toBeVisible(); cleanup();
    open(made(), { narrow: true, toDo: true }); expect(await screen.findByRole("textbox", { name: "Where “Book” goes" })).toBeInTheDocument(); expect(screen.getByRole("heading", { name: "To finish" })).toHaveFocus(); cleanup();
    // only to look at: there's nothing to choose between
    open(made(), { narrow: true, readOnly: true }); await act(async () => {}); expect(screen.queryByRole("button", { name: /^To finish/ })).toBeNull(); expect(document.querySelector(".kcm-d-look")).toBeVisible();
  });
});
