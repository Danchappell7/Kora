/* An email made somewhere else: its file read as it was written, nothing cut short without a word, and what can't be sent said in words. */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_THEME, type Brand, type Content } from "../../../../supabase/functions/_shared/campaigns/types";
import { user } from "../email/testUser";
import { HTML_MOST, HtmlMode, isPage, looksLikeHtml, readPage, tooLong } from "./DesignerHtml";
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

describe("the code beside what people get", () => {
  const open = (html: string, o: { readOnly?: boolean; narrow?: boolean } = {}) => {
    const onHtml = vi.fn(), onBack = vi.fn(), content: Content = { subject: "", preview: "", design: null, html };
    const { rerender } = render(<HtmlMode content={content} brand={brand} fields={[]} onHtml={onHtml} onBack={onBack} device="desktop" onDevice={() => {}} narrow={false} {...o} />);
    return { onHtml, onBack, again: (h: string) => rerender(<HtmlMode content={{ ...content, html: h }} brand={brand} fields={[]} onHtml={onHtml} onBack={onBack} device="desktop" onDevice={() => {}} narrow={false} {...o} />) };
  };
  const shown = () => new DOMParser().parseFromString(document.querySelector("iframe")!.getAttribute("srcdoc")!, "text/html");
  const code = () => screen.getByRole("textbox", { name: "The email’s HTML" });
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
  it("a file dropped on it is the email; one that isn't code is refused there", async () => {
    const p = open("<p>One</p>"), side = screen.getByRole("region", { name: "The code" }), drop = (f: File) => fireEvent.drop(side, { dataTransfer: { types: ["Files"], files: [f] } });
    drop(file(bytes("x", "utf-8"), "prices.pdf", "application/pdf")); expect(await screen.findByRole("alert")).toHaveTextContent("isn’t an HTML file"); expect(p.onHtml).not.toHaveBeenCalled();
    drop(file(bytes("<p>From a file</p>", "utf-8"))); await waitFor(() => expect(p.onHtml.mock.calls).toEqual([["<p>From a file</p>", "putting in a file"]])); expect(screen.queryByRole("alert")).toBeNull();
  });
  it("only to look at, it can't be written in; on a phone it's one side or the other", async () => {
    open("<p>One</p>", { readOnly: true }); expect(code()).toHaveAttribute("readonly"); expect(screen.queryByRole("button", { name: "Use blocks instead" })).toBeNull(); cleanup();
    open("<p>One</p>", { narrow: true }); expect(document.querySelector(".kcm-d-look")).not.toBeVisible();
    await user.click(screen.getByRole("button", { name: "What people get" })); expect(document.querySelector(".kcm-d-look")).toBeVisible(); expect(document.querySelector(".kcm-d-code")).not.toBeVisible();
    expect(document.querySelector(".kcm-d-preview")).toHaveAttribute("data-device", "phone");
    await act(async () => {});
  });
});
