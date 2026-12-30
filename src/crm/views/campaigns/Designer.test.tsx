/* The designer: what's in the middle is what's sent, every change can be taken back, nothing is lost, and all of it can be done without a mouse. */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as email from "../../../../supabase/functions/_shared/campaigns/email";
import { DEFAULT_THEME, type Block, type Brand, type CampaignSetup, type ColumnsBlock, type Content, type Design, type HeadingBlock, type ImageBlock, type Problem, type TextBlock } from "../../../../supabase/functions/_shared/campaigns/types";
import { installPointerEvent } from "../../../components/phone/testPointer";
import { makeTestCrm } from "../../data/testkit";
import { user, wordsIn } from "../email/testUser";
import { allOf, lookOf } from "./blocks";
import { Designer, type DesignerProps } from "./Designer";
import { cursorBack, cursorIn } from "./DesignerCanvas";
import { STARTERS } from "./starters";

vi.mock("../../../../supabase/functions/_shared/campaigns/email", async (real) => { const m = await real<typeof email>(); return { ...m, blockHtml: vi.fn(m.blockHtml) }; });
beforeAll(installPointerEvent);
const phoneScreen = (on: boolean) => { window.matchMedia = ((q: string) => ({ matches: on && /max-width/.test(q), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => true, onchange: null })) as never; };
beforeEach(() => { phoneScreen(false); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const brand = { id: 1, name: "Northwind Studio", fromName: "Ada", logoUrl: null, theme: { ...DEFAULT_THEME, accent: "#0f766e" }, company: "Northwind Studio Ltd", companyNo: "", registeredOffice: "", postalAddress: "1 Example Street", privacyUrl: null } as unknown as Brand;
const setup = { fields: [{ key: "class", label: "Usual class", type: "text" }] } as unknown as CampaignSetup;
const sample = (): Design => ({ v: 1, blocks: [
  { id: "h", type: "heading", text: "Autumn timetable", size: "l" }, { id: "t", type: "text", html: "<p>Hello {{first_name|there}}, it’s here.</p>" }, { id: "i", type: "image", url: "https://pictures.example/a.jpg", alt: "The studio", w: 1200, h: 800 },
  { id: "c", type: "columns", split: "half", left: [{ id: "l1", type: "text", html: "<p>Mornings</p>" }, { id: "l2", type: "divider" }], right: [{ id: "r1", type: "text", html: "<p>Evenings</p>" }] },
  { id: "b", type: "button", label: "Book now", url: "https://northwind.example/book" },
] });
const holding = (design: Design | null, html: string | null = null): Content => ({ subject: "S", preview: "P", design, html });

interface Page { now(): Content; blocks(): Block[]; steps: [string, string | undefined][]; undone: number[]; put(c: Content): void }
/** A page that keeps the email and its steps, as the editor does. */
function open(first: Content, o: Partial<DesignerProps> = {}): Page & ReturnType<typeof render> & { t: ReturnType<typeof makeTestCrm> } {
  const steps: Page["steps"] = [], undone: number[] = [], held = { now: first, set: (_c: Content) => {} }, past: Content[] = [], next: Content[] = [];
  const All = () => {
    const [content, set] = useState(first); held.now = content; held.set = set;
    return <Designer content={content} brand={brand} setup={setup} {...o}
      onChange={(to, what, tag) => { if (!tag || steps[steps.length - 1]?.[1] !== tag) past.push(held.now); next.length = 0; steps.push([what, tag]); held.now = to; set(to); }}
      undo={() => { undone.push(-1); const p = past.pop(); if (p) { next.push(held.now); set(p); } }} redo={() => { undone.push(1); const p = next.pop(); if (p) { past.push(held.now); set(p); } }} />;
  };
  const t = makeTestCrm(), r = render(<All />, { wrapper: t.Wrapper });
  return { ...r, t, steps, undone, now: () => held.now, blocks: () => held.now.design!.blocks, put: (c) => act(() => held.set(c)) };
}
const at = (id: string) => document.querySelector<HTMLElement>(`[data-id="${id}"]`)!;
const box = () => document.querySelector<HTMLElement>('.kcm-d-write [contenteditable="true"]');
const press = (id: string, on: Element = at(id)) => { fireEvent.pointerDown(on, { button: 0, pointerId: 1, pointerType: "mouse", clientX: 5, clientY: 5 }); fireEvent.pointerUp(on, { pointerId: 1 }); fireEvent.click(on); };
const pick = (id: string) => { press(id); if (box()) key("Escape"); };
const key = (k: string, o: object = {}) => fireEvent.keyDown(document.activeElement ?? document.body, { key: k, ...o });
const order = (p: Page) => p.blocks().map((b) => (b.type === "columns" ? `${b.id}[${b.left.map((x) => x.id)}|${b.right.map((x) => x.id)}]` : b.id)).join(" ");
const cut = (o: { text?: string; html?: string; files?: File[]; block?: string } = {}) => { const all: Record<string, string> = { "text/plain": o.text ?? "", "text/html": o.html ?? "", ...(o.block ? { "application/x-kanbo-block": o.block } : {}) }; return { clipboardData: { getData: (t: string) => all[t] ?? "", setData: (t: string, v: string) => { all[t] = v; }, files: o.files ?? [], types: [...Object.keys(all).filter((k) => all[k]), ...(o.files?.length ? ["Files"] : [])], items: [] }, all }; };
const photo = (name = "a.jpg") => new File([new Uint8Array(4)], name, { type: "image/jpeg" });

describe("what's in the middle is what's sent", () => {
  /** a block's own cell: how it's dressed, and everything in it (a field as the word that stands in for it, and a link without where it goes: in the designer there's nothing to follow) */
  const cell = (el: Element | null | undefined) => {
    if (!el) return null;
    const td = el.cloneNode(true) as Element;
    td.querySelectorAll(".f").forEach((f) => f.replaceWith(/, or “(.*)”$/.exec(f.textContent!)?.[1] ?? f.textContent!)); td.querySelectorAll("a").forEach((a) => a.removeAttribute("href"));
    return [td.getAttribute("style"), td.getAttribute("align"), td.getAttribute("bgcolor"), td.innerHTML];
  };
  const both = (c: Content) => {
    const sent = new DOMParser().parseFromString(email.previewEmail({ content: c, look: lookOf(brand), fields: setup.fields }, null).html, "text/html");
    return allOf(c.design!).filter((b) => b.type !== "columns").map((b) => [b, cell(at(b.id).querySelector(".kcm-d-drawn")?.shadowRoot?.querySelector("td")), cell(sent.querySelector(`[data-block="${b.id}"]`))] as const);
  };
  for (const s of [...STARTERS.map((x) => ({ name: x.name, content: x.content(brand) })), { name: "one of everything", content: holding(sample()) }]) it(`${s.name}: every block, letter for letter`, () => {
    open(s.content);
    const all = both(s.content);
    expect(all.length).toBeGreaterThan(0);
    for (const [b, shown, sent] of all) { expect(sent, `${b.type} ${b.id}`).toBeTruthy(); expect(shown, `${b.type} ${b.id}`).toEqual(sent); }
  });
  it("a field shows by its name, with what stands in for it", () => {
    open(holding(sample()));
    expect(at("t").querySelector(".kcm-d-drawn")!.shadowRoot!.textContent).toContain("Hello First name, or “there”, it’s here.");
  });
  it("and under it what Kanbo adds to every email, which can't be changed here", () => {
    open(holding(sample()));
    const foot = screen.getByRole("note", { name: /The end of every email/ });
    expect(foot.querySelector(".kcm-d-drawn")!.shadowRoot!.textContent).toMatch(/Northwind Studio Ltd.*1 Example Street/s);
  });
  it("nothing in it can run or take you away: pasted words, a clever name, a link", () => {
    const bad = `<p onclick="steal()">Hi <img src=x onerror="steal()"><a href="javascript:steal()">x</a></p><script>steal()</script><style>*{display:none}</style>`;
    open(holding({ v: 1, blocks: [{ id: "t", type: "text", html: bad }, { id: "h", type: "heading", text: `<img src=x onerror="steal()">`, size: "m" }, { id: "b", type: "button", label: "Go", url: "javascript:steal()" }] }));
    for (const id of ["t", "h", "b"]) {
      const host = at(id).querySelector(".kcm-d-drawn")!, all = [...host.shadowRoot!.querySelectorAll("*")];
      expect(host).toHaveAttribute("inert");
      for (const el of all) { expect(el.tagName).not.toMatch(/^(?:SCRIPT|IMG|IFRAME)$/); for (const a of el.attributes) { expect(a.name).not.toMatch(/^on/); expect(a.value).not.toMatch(/javascript:/i); } }
    }
  });
});

describe("writing", () => {
  it("one press on a block and its words are being written, where they stand", () => {
    const p = open(holding(sample()));
    press("h");
    expect(box()).toHaveFocus(); expect(wordsIn(box()!)).toBe("Autumn timetable");
    user.write(box()!, "A new timetable");
    expect((p.blocks()[0] as HeadingBlock).text).toBe("A new timetable"); expect(p.steps).toEqual([["writing", "words-h"]]);
    expect(screen.getByRole("complementary", { name: "The chosen block" })).toHaveTextContent("Heading");
    // straight on to another
    press("t"); expect(wordsIn(box()!)).toBe("Hello {{first_name|there}}, it’s here.");
    press("b"); expect(wordsIn(box()!)).toBe("Book now");
  });
  it("a line begun with Shift+Enter is a line in the email too (the box keeps it as a bare character)", () => {
    const p = open(holding(sample())); press("t");
    user.write(box()!, "", "<p>Monday\nTuesday</p>"); expect((p.blocks()[1] as TextBlock).html).toBe("<p>Monday<br>Tuesday</p>");
    press("h"); user.write(box()!, "", "Autumn\ntimetable"); expect((p.blocks()[0] as HeadingBlock).text).toBe("Autumn\ntimetable");
    press("b"); user.write(box()!, "", "Book\nnow"); expect(p.blocks()[4]).toMatchObject({ label: "Book now" });
  });
  it("Enter in a heading goes on to a new block of words; in a button it's done; in words it's a paragraph", () => {
    const p = open(holding(sample()));
    press("h"); key("Enter"); expect(p.blocks()[1]).toMatchObject({ type: "text", html: "" }); expect(box()).toHaveFocus(); expect(p.steps[p.steps.length - 1][0]).toBe("adding some text");
    // nothing was written in it, so Backspace takes it away again
    key("Backspace"); expect(order(p)).toBe("h t i c[l1,l2|r1] b");
    press("b"); key("Enter"); expect(box()).toBeNull(); expect(at("b")).toHaveFocus();
    press("t"); expect(key("Enter")).toBe(true); expect(p.blocks()).toHaveLength(5);
    // and Backspace in words that are there is only a letter
    expect(key("Backspace")).toBe(true); expect(p.blocks()).toHaveLength(5);
  });
  it("⌘Z is the email's own, never the CRM's behind it, and the cursor stays in the words", () => {
    const outside = vi.fn(); window.addEventListener("keydown", outside);
    const p = open(holding(sample()));
    press("h"); user.write(box()!, "A new timetable"); outside.mockClear();
    key("z", { metaKey: true });
    expect(p.undone).toEqual([-1]); expect(wordsIn(box()!)).toBe("Autumn timetable"); expect(box()).toHaveFocus();
    key("z", { metaKey: true, shiftKey: true }); expect(wordsIn(box()!)).toBe("A new timetable");
    key("z", { ctrlKey: true }); key("y", { ctrlKey: true }); expect(p.undone).toEqual([-1, 1, -1, 1]);
    expect(outside).not.toHaveBeenCalled();
    window.removeEventListener("keydown", outside);
  });
  it("the cursor comes back to what an undo changed, and never lands inside a name's chip", () => {
    const el = document.createElement("div"); el.contentEditable = "true"; el.tabIndex = 0; document.body.append(el);
    const words = (html: string) => { el.innerHTML = html; }, chip = `<span data-token="{{first_name}}" contenteditable="false">First name</span>`;
    words("Hello there"); cursorBack(el, { words: "Hello big there", at: 9 }); expect(cursorIn(el).at).toBe(5);
    words(`Hi ${chip}, come`); cursorBack(el, { words: "Hi First name, come", at: 6 });
    const s = window.getSelection()!; expect(el.contains(s.focusNode)).toBe(true); expect((s.focusNode as Element).closest?.("[data-token]") ?? s.focusNode!.parentElement!.closest("[data-token]")).toBeNull();
    el.remove();
  });
  it("in sixty blocks, a letter draws nothing but itself again", () => {
    const many: Design = { v: 1, blocks: Array.from({ length: 60 }, (_, n): Block => (n % 6 === 5 ? { id: `c${n}`, type: "columns", split: "half", left: [{ id: `l${n}`, type: "text", html: "<p>Left</p>" }], right: [{ id: `r${n}`, type: "text", html: "<p>Right</p>" }] } : { id: `t${n}`, type: "text", html: `<p>Paragraph ${n}</p>` })) };
    const p = open(holding(many)), draw = vi.mocked(email.blockHtml);
    press("t30"); draw.mockClear();
    for (const w of ["P", "Pl", "Plain", "Plain words"]) user.write(box()!, w);
    expect((p.blocks()[30] as TextBlock).html).toContain("Plain words");
    // (not even itself: what's being written in is a box, not a drawing)
    expect(draw).not.toHaveBeenCalled();
    // and on to the next one: the one that was written in is drawn, and no more
    press("t31"); expect(new Set(draw.mock.calls.map(([b]) => b.id).filter((id) => /^[tlr]\d+$/.test(id)))).toEqual(new Set(["t30"]));
  });
});

describe("without a mouse", () => {
  it("⌥↑ and ⌥↓ move a block, ⌥→ takes it across the columns, and it says where it is", () => {
    const p = open(holding(sample()));
    pick("t"); key("ArrowUp", { altKey: true }); expect(order(p)).toBe("t h i c[l1,l2|r1] b"); expect(at("t")).toHaveFocus();
    expect(document.querySelector('[aria-live="polite"].sr-only')).toHaveTextContent("Text, now 1 of 5");
    key("ArrowUp", { altKey: true }); key("ArrowDown", { altKey: true }); expect(order(p)).toBe("h t i c[l1,l2|r1] b"); expect(new Set(p.steps.map((s) => s.join()))).toEqual(new Set(["moving a block,move-t"]));
    pick("l1"); key("ArrowRight", { altKey: true }); expect(order(p)).toBe("h t i c[l2|l1,r1] b"); expect(at("l1")).toHaveFocus();
    key("ArrowLeft", { altKey: true }); expect(order(p)).toBe("h t i c[l1,l2|r1] b");
  });
  it("⌥↑ moves the block that's being written in too, and the writing goes on", () => {
    const p = open(holding(sample())); press("t"); key("ArrowUp", { altKey: true });
    expect(order(p)).toBe("t h i c[l1,l2|r1] b"); expect(wordsIn(box()!)).toContain("Hello");
  });
  it("⌘D makes another, chosen, with a name of its own", () => {
    const p = open(holding(sample())); pick("c"); key("d", { metaKey: true });
    const [a, b] = p.blocks().filter((x) => x.type === "columns") as ColumnsBlock[];
    expect(p.blocks()).toHaveLength(6); expect(new Set(allOf(p.now().design!).map((x) => x.id)).size).toBe(12); expect(b.left[0]).toMatchObject({ type: "text", html: (a.left[0] as TextBlock).html });
    expect(at(b.id)).toHaveFocus(); expect(p.steps).toEqual([["duplicating two columns", undefined]]);
  });
  it("Delete takes it off, the next one is chosen, and one press brings it back where it was", async () => {
    const p = open(holding(sample())); pick("t"); key("Delete");
    expect(order(p)).toBe("h i c[l1,l2|r1] b"); expect(at("i")).toHaveFocus();
    const undo = await screen.findByRole("button", { name: "Undo" });
    key("Backspace"); expect(order(p)).toBe("h c[l1,l2|r1] b");
    await user.click(screen.getAllByRole("button", { name: "Undo" }).pop() ?? undo);
    expect(order(p)).toBe("h i c[l1,l2|r1] b");
  });
  it("the chosen block's own buttons do the same: up, another, delete", async () => {
    const p = open(holding(sample())), its = (name: string) => within(screen.getByRole("group", { name: "Move, copy or delete this text" })).getByRole("button", { name }); pick("t");
    await user.click(its("Move up")); expect(order(p)).toBe("t h i c[l1,l2|r1] b"); expect(its("Move up")).toBeDisabled();
    await user.click(its("Duplicate")); expect(p.blocks().map((b) => b.type)).toEqual(["text", "text", "heading", "image", "columns", "button"]);
    await user.click(its("Delete")); expect(order(p)).toBe("t h i c[l1,l2|r1] b");
  });
  it("Escape goes up a level at a time: the words, the block, its columns, the email", () => {
    open(holding(sample())); press("r1"); expect(box()).toHaveFocus();
    key("Escape"); expect(box()).toBeNull(); expect(at("r1")).toHaveFocus(); expect(at("r1")).toHaveAttribute("aria-pressed", "true");
    key("Escape"); expect(at("c")).toHaveFocus();
    key("Escape"); expect(document.querySelector("[data-on]")).toBeNull(); expect(screen.getByRole("complementary", { name: "Beside the email" })).toBeVisible();
  });
  it("↑ and ↓ go from block to block, Enter writes, and Tab finds just one of them", () => {
    open(holding(sample()));
    expect([...document.querySelectorAll('.kcm-d-block[tabindex="0"]')]).toEqual([at("h")]);
    act(() => at("h").focus()); key("Enter"); key("ArrowDown"); expect(at("t")).toHaveFocus();
    key("ArrowDown"); key("ArrowDown"); key("ArrowDown"); expect(at("l1")).toHaveFocus();
    key("Enter"); expect(box()).toHaveFocus(); expect(wordsIn(box()!)).toBe("Mornings");
    expect([...document.querySelectorAll('.kcm-d-block[tabindex="0"]')]).toEqual([at("l1")]);
  });
  it("a block says what it is, and what's wrong with it", () => {
    const problems: Problem[] = [{ level: "warn", part: "design", message: "Say what this picture shows.", blockId: "i" }, { level: "stop", part: "design", message: "This picture hasn’t arrived.", blockId: "i" }];
    open(holding(sample()), { problems });
    expect(at("h")).toHaveAccessibleName("Heading: Autumn timetable");
    expect(at("i")).toHaveAccessibleName("Picture: The studio. This picture hasn’t arrived."); expect(at("i").closest(".kcm-d-item")).toHaveAttribute("data-problem", "stop");
    expect(at("h").closest(".kcm-d-item")).not.toHaveAttribute("data-problem");
    pick("i"); const side = screen.getByRole("complementary", { name: "The chosen block" });
    expect(side).toHaveTextContent("Say what this picture shows."); expect(side).toHaveTextContent("This picture hasn’t arrived.");
  });
  it("opens on the block a check is about, in or out of the columns; one about something else lets go of it, for the checklist to be there", () => {
    const c = holding(sample()), page = (on: string) => <Designer content={c} brand={brand} setup={setup} onChange={() => {}} aside={<p>The checklist</p>} focusBlock={on} />, r = render(page("r1"), { wrapper: makeTestCrm().Wrapper });
    expect(at("r1")).toHaveFocus(); expect(at("r1")).toHaveAttribute("aria-pressed", "true"); expect(screen.queryByText("The checklist")).toBeNull();
    r.rerender(page("")); expect(at("r1")).toHaveAttribute("aria-pressed", "false"); expect(screen.getByText("The checklist")).toBeInTheDocument();
  });
});

describe("adding", () => {
  it("“+” between two blocks: every kind there is, put exactly there, and the words are ready to write", async () => {
    const p = open(holding(sample()));
    await user.click(screen.getAllByRole("button", { name: "Add a block here" })[1]);
    const all = within(screen.getByRole("dialog", { name: "Add a block" })).getAllByRole("button");
    expect(all.map((b) => b.textContent)).toEqual(["Heading", "Text", "Picture", "Button", "Two columns", "Line", "Space", "Logo", "Social links", "Choose from Canva"]);
    await user.click(all[0]);
    expect(p.blocks().map((b) => b.type)).toEqual(["heading", "heading", "text", "image", "columns", "button"]); expect(p.steps).toEqual([["adding a heading", undefined]]);
    expect(box()).toHaveFocus();
  });
  it("in a column there are no two columns more; Escape puts the cursor back on the “+”", async () => {
    const p = open(holding({ v: 1, blocks: [{ id: "c", type: "columns", split: "half", left: [], right: [] }] }));
    const add = screen.getByRole("button", { name: "Add a block to the right column" }); await user.click(add);
    const pop = screen.getByRole("dialog", { name: "Add a block" }); expect(within(pop).queryByRole("button", { name: "Two columns" })).toBeNull();
    fireEvent.keyDown(pop, { key: "Escape" }); await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add a block" })).toBeNull()); expect(add).toHaveFocus();
    await user.click(add); await user.click(within(screen.getByRole("dialog", { name: "Add a block" })).getByRole("button", { name: "Line" }));
    expect((p.blocks()[0] as ColumnsBlock).right).toEqual([{ id: expect.any(String), type: "divider" }]);
  });
  it("an empty email asks for its first block", async () => {
    const p = open(holding({ v: 1, blocks: [] })); expect(screen.getByRole("heading", { name: "Start with a block" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Text" })); expect(p.blocks()).toMatchObject([{ type: "text" }]); expect(box()).toHaveFocus();
  });
});

describe("the clipboard", () => {
  it("a block copied and pasted is another of the same; cut, it moves", () => {
    const p = open(holding(sample())); pick("b");
    const c = cut(); fireEvent.copy(at("b"), c); expect(c.all["text/plain"]).toBe("Book now"); expect(p.blocks()).toHaveLength(5);
    pick("h"); fireEvent.paste(at("h"), c); expect(p.blocks()[1]).toMatchObject({ type: "button", label: "Book now" }); expect(p.blocks()[1].id).not.toBe("b");
    pick("i"); const c2 = cut(); fireEvent.cut(at("i"), c2); expect(p.blocks().some((b) => b.id === "i")).toBe(false);
    pick("b"); fireEvent.paste(at("b"), c2); expect(p.blocks()[p.blocks().length - 1]).toMatchObject({ type: "image", alt: "The studio" });
  });
  it("words become a block of them; a page of code becomes the email, and Undo has the blocks again", async () => {
    const p = open(holding(sample())); pick("h");
    fireEvent.paste(at("h"), cut({ text: "One\n\nTwo & <three>" })); expect((p.blocks()[1] as TextBlock).html).toMatch(/One.*Two &amp; &lt;three&gt;/s);
    const was = p.now(); fireEvent.paste(at("h"), cut({ text: "<!doctype html><html><body>Hi</body></html>" }));
    expect(p.now()).toMatchObject({ design: null, html: "<!doctype html><html><body>Hi</body></html>" }); expect(p.steps[p.steps.length - 1][0]).toBe("pasting HTML");
    await user.click(await screen.findByRole("button", { name: "Undo" })); expect(p.now()).toEqual(was);
  });
  it("a picture goes in after the chosen block and is sent up; while words are being written, words win", async () => {
    const p = open(holding(sample())), up = vi.spyOn(p.t.backend, "mktUploadPicture"); pick("h");
    fireEvent.paste(at("h"), cut({ files: [photo()] })); expect(p.blocks().map((b) => b.type)).toEqual(["heading", "image", "text", "image", "columns", "button"]);
    expect(p.steps).toEqual([["adding a picture", expect.stringMatching(/^picture-/)]]);
    press("t"); const n = p.steps.length; fireEvent.paste(box()!, cut({ text: "words", files: [photo()] })); expect(p.steps.slice(n).filter(([w]) => w === "adding a picture")).toEqual([]);
    // (jsdom can't open a picture: it says so there, where the picture would be)
    expect(up).not.toHaveBeenCalled();
  });
  it("what comes in with a pasted block can't run", () => {
    const p = open(holding(sample())); pick("h");
    fireEvent.paste(at("h"), cut({ text: "x", block: JSON.stringify({ type: "text", html: `<p>Hi</p><img src=x onerror=steal()><script>steal()</script>` }) }));
    expect((p.blocks()[1] as TextBlock).html).toBe("<p>Hi</p>");
  });
});

describe("files let go on it", () => {
  const over = (el: Element, files: File[]) => { const o = { dataTransfer: { types: ["Files"], files, dropEffect: "" } }; return [fireEvent.dragOver(el, o), fireEvent.drop(el, o)]; };
  it("pictures go in where they land, one after the other; nothing else does, and the browser never opens it", () => {
    const p = open(holding(sample())), stage = document.querySelector(".kcm-d-stage")!;
    expect(over(stage, [photo("a.jpg"), photo("b.jpg")])).toEqual([false, false]); expect(p.blocks().filter((b) => b.type === "image")).toHaveLength(3);
    const n = p.steps.length; expect(over(stage, [new File(["x"], "prices.pdf", { type: "application/pdf" })])).toEqual([false, false]);
    expect(screen.getByText("Only pictures can go in an email. Put anything else on your website and link to it.")).toBeInTheDocument(); expect(p.steps).toHaveLength(n);
    expect(over(document.querySelector(".kcm-d-top")!, [photo()])).toEqual([false, false]); expect(p.steps).toHaveLength(n);
  });
  it("on an empty picture it fills that one", () => {
    const p = open(holding({ v: 1, blocks: [{ id: "i", type: "image", url: "", alt: "" }] })); over(at("i"), [photo()]); expect(p.blocks().map((b) => b.id)).toEqual(["i"]);
  });
});

describe("dragged by its grip", () => {
  /** every block 100 high, one under the other, and the two columns side by side */
  const sizes = () => {
    const rect = (l: number, t: number, w: number, h: number) => ({ left: l, top: t, right: l + w, bottom: t + h, width: w, height: h, x: l, y: t, toJSON() {} }) as DOMRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const list = this.dataset.list, item = this.dataset.item, top = [...document.querySelectorAll<HTMLElement>('[data-list="top"] > [data-item]')], n = top.findIndex((x) => x === this || x.contains(this));
      if (item && n >= 0 && top[n] === this) return rect(0, n * 100, 600, 100);
      if (list && list !== "top") return rect(list.endsWith("left") ? 0 : 300, n * 100, 300, 100);
      if (item) { const kin = [...this.parentElement!.children].filter((x) => (x as HTMLElement).dataset.item), i = kin.indexOf(this); return rect(this.parentElement!.dataset.list!.endsWith("left") ? 0 : 300, n * 100 + 20 + i * 30, 300, 30); }
      return rect(0, 0, 600, 600);
    });
  };
  const grip = (id: string) => at(id).parentElement!.querySelector(":scope > .kcm-d-grip")!;
  /** (it's followed once a frame) */
  const frame = () => act(async () => { await new Promise((r) => { requestAnimationFrame(() => requestAnimationFrame(r)); }); });
  const drag = async (id: string, x: number, y: number, end: "up" | "escape" = "up") => {
    fireEvent.pointerDown(grip(id), { button: 0, pointerId: 1, pointerType: "mouse", clientX: 5, clientY: 5 }); fireEvent.pointerMove(window, { pointerId: 1, clientX: 40, clientY: 40 }); fireEvent.pointerMove(window, { pointerId: 1, clientX: x, clientY: y }); await frame();
    const line = document.querySelector("[data-drop]") !== null;
    if (end === "up") fireEvent.pointerUp(window, { pointerId: 1, clientX: x, clientY: y }); else { fireEvent.keyDown(window, { key: "Escape" }); fireEvent.pointerUp(window, { pointerId: 1 }); }
    return line;
  };
  it("goes where the line shows, into a column or out of one", async () => {
    sizes(); const p = open(holding(sample()));
    expect(await drag("b", 300, 10)).toBe(true); expect(order(p)).toBe("b h t i c[l1,l2|r1]"); expect(p.steps).toEqual([["moving a block", "move-b"]]);
    await drag("h", 400, 425); expect(order(p)).toBe("b t i c[l1,l2|h,r1]");
    await drag("h", 300, 590); expect(order(p)).toBe("b t i c[l1,l2|r1] h");
  });
  it("two columns don't go into a column, Escape puts it back, and a press isn't a drag", async () => {
    sizes(); const p = open(holding({ v: 1, blocks: [...sample().blocks.slice(0, 4), { id: "c2", type: "columns", split: "half", left: [], right: [] }] }));
    await drag("c2", 100, 340); expect(order(p)).toBe("h t i c2[|] c[l1,l2|r1]");
    const n = p.steps.length; await drag("h", 300, 390, "escape"); expect(p.steps).toHaveLength(n);
    fireEvent.pointerDown(grip("h"), { button: 0, pointerId: 1, pointerType: "mouse", clientX: 5, clientY: 5 }); fireEvent.pointerUp(window, { pointerId: 1, clientX: 6, clientY: 6 }); expect(p.steps).toHaveLength(n); expect(at("h")).toHaveAttribute("aria-pressed", "true");
  });
});

describe("HTML from somewhere else", () => {
  it("one press there, one press back, and the blocks are as they were", async () => {
    const p = open(holding(sample())), was = p.now();
    await user.click(screen.getByRole("button", { name: "Paste HTML instead" }));
    const code = screen.getByRole("textbox", { name: "The email’s HTML" }); expect(code).toHaveFocus(); expect(p.now()).toMatchObject({ design: null, html: "" });
    fireEvent.change(code, { target: { value: "<p>Mine</p>" } }); fireEvent.change(code, { target: { value: "<p>Mine too</p>" } });
    expect(p.steps).toEqual([["switching to HTML", undefined], ["changing the HTML", "html"], ["changing the HTML", "html"]]);
    await user.click(screen.getByRole("button", { name: "Use blocks instead" })); expect(p.now()).toEqual(was);
    // and the code isn't lost by it either
    await user.click(screen.getAllByRole("button", { name: "Undo" }).pop()!); expect(p.now()).toMatchObject({ design: null, html: "<p>Mine too</p>" });
  });
  it("⌘Z goes back through it: the letters, then to the blocks", () => {
    const p = open(holding(sample())), was = p.now(); fireEvent.click(screen.getByRole("button", { name: "Paste HTML instead" }));
    fireEvent.change(screen.getByRole("textbox", { name: "The email’s HTML" }), { target: { value: "<p>Mine</p>" } });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "The email’s HTML" }), { key: "z", metaKey: true }); expect(p.now().html).toBe("");
    fireEvent.keyDown(screen.getByRole("textbox", { name: "The email’s HTML" }), { key: "z", metaKey: true }); expect(p.now()).toEqual(was); expect(at("h")).toBeInTheDocument();
  });
});

describe("only to look at", () => {
  it("nothing to press, nothing to write, nothing to lose", () => {
    const p = open(holding(sample()), { readOnly: true });
    expect(document.querySelectorAll(".kcm-d-block, .kcm-d-grip, .kcm-d-gap, .kcm-d-side, [contenteditable]")).toHaveLength(0);
    expect(screen.queryByRole("button", { name: /Add|Paste/ })).toBeNull();
    const stage = document.querySelector<HTMLElement>(".kcm-d-stage")!; act(() => stage.focus());
    for (const k of ["Delete", "Backspace", "Enter"]) key(k); key("d", { metaKey: true }); key("z", { metaKey: true }); fireEvent.paste(stage, cut({ text: "words" })); fireEvent.drop(stage, { dataTransfer: { types: ["Files"], files: [photo()] } });
    expect(p.steps).toEqual([]); expect(p.undone).toEqual([]); expect(document.querySelectorAll("[data-item]")).toHaveLength(8);
  });
});

describe("what somebody else did meanwhile", () => {
  it("shows what an undo changed; the same email read back from the server moves nothing", () => {
    const p = open(holding(sample())), was = p.now(); press("h"); user.write(box()!, "A new timetable");
    p.put(JSON.parse(JSON.stringify(p.now())) as Content); expect(box()).toHaveFocus(); expect(wordsIn(box()!)).toBe("A new timetable");
    p.put({ ...was, design: { v: 1, blocks: was.design!.blocks.map((b) => (b.id === "c" ? { ...b, right: [{ id: "r1", type: "text", html: "<p>Later</p>" }] } as Block : b)) } });
    expect(at("h")).not.toHaveAttribute("data-on"); expect(document.querySelector("[data-on]")).toHaveAttribute("data-item", "h");
  });
});

describe("on a phone", () => {
  beforeEach(() => { phoneScreen(true); });
  it("a list of the blocks; pressing one opens its sheet, words and all; what's changed there can be undone there", async () => {
    const p = open(holding(sample()), { problems: [{ level: "stop", part: "design", message: "Give it an address.", blockId: "b" }] });
    const list = screen.getByRole("list", { name: "Blocks in this email" }); expect(within(list).getByRole("button", { name: /^Button/ })).toHaveTextContent("Give it an address.");
    await user.click(within(list).getByRole("button", { name: "Heading Autumn timetable" }));
    const sheet = await screen.findByRole("dialog", { name: "Heading" }), words = sheet.querySelector<HTMLElement>('[contenteditable="true"]')!;
    user.write(words, "New words"); expect((p.blocks()[0] as HeadingBlock).text).toBe("New words"); expect(p.steps).toEqual([["writing", "words-h"]]);
    fireEvent.keyDown(words, { key: "z", metaKey: true }); expect((p.blocks()[0] as HeadingBlock).text).toBe("Autumn timetable");
    await user.click(within(sheet).getByRole("button", { name: "Done" })); await waitFor(() => expect(screen.queryByRole("dialog", { name: "Heading" })).toBeNull());
  });
  it("moving one in the list only moves it, and so does taking that back: nothing opens by itself", () => {
    const p = open(holding(sample())), grip = screen.getByRole("button", { name: /^Move Text: Hello First name/ });
    act(() => grip.focus()); fireEvent.keyDown(grip, { key: "ArrowUp" }); expect(order(p)).toBe("t h i c[l1,l2|r1] b"); expect(p.steps).toEqual([["moving a block", "move-t"]]);
    expect(screen.queryByRole("dialog")).toBeNull();
    p.put(holding(sample())); expect(order(p)).toBe("h t i c[l1,l2|r1] b"); expect(screen.queryByRole("dialog")).toBeNull();
    const was = sample(); (was.blocks[0] as HeadingBlock).text = "Summer timetable"; p.put(holding(was)); expect(screen.getByRole("button", { name: "Heading Summer timetable" })).toBeInTheDocument(); expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("a block in a column is moved and deleted from its menu, and one is added to either side", async () => {
    const p = open(holding(sample()));
    await user.click(within(screen.getByRole("group", { name: "Left column" })).getByRole("button", { name: "Text Mornings" }));
    await user.click(await screen.findByRole("button", { name: "More for this text" })); await user.click(await screen.findByRole("menuitem", { name: /^To the right column/ })); expect(order(p)).toBe("h t i c[l2|l1,r1] b");
    await user.click(screen.getByRole("button", { name: "More for this text" })); await user.click(await screen.findByRole("menuitem", { name: /^Delete/ })); expect(order(p)).toBe("h t i c[l2|r1] b");
    await user.click(screen.getByRole("button", { name: "Add a block to the left column" })); await user.click(within(await screen.findByRole("dialog", { name: "Add a block" })).getByRole("button", { name: "Space" }));
    expect((p.blocks()[3] as ColumnsBlock).left.map((b) => b.type)).toEqual(["divider", "space"]);
  });
  it("only to look at: the email itself, not a list of what could be changed", () => {
    open(holding(sample()), { readOnly: true }); expect(screen.queryByRole("list", { name: "Blocks in this email" })).toBeNull(); expect(document.querySelector('[data-item="h"] .kcm-d-drawn')!.shadowRoot!.textContent).toContain("Autumn timetable");
  });
});

it("a picture that arrives after its block was deleted, or after an undo, brings nothing back", async () => {
  const p = open(holding({ v: 1, blocks: [{ id: "i", type: "image", url: "", alt: "" }, { id: "h", type: "heading", text: "Hi", size: "m" }] })); let there: (u: string) => void = () => {};
  vi.spyOn(p.t.backend, "mktUploadPicture").mockImplementation(() => new Promise((ok) => { there = ok; }));
  vi.stubGlobal("Image", class { onload?: () => void; naturalWidth = 600; naturalHeight = 400; set src(_v: string) { queueMicrotask(() => this.onload?.()); } });
  const gif = new File([new Uint8Array(4)], "a.gif", { type: "image/gif" });
  fireEvent.drop(at("i"), { dataTransfer: { types: ["Files"], files: [gif] } }); await waitFor(() => expect(p.t.backend.mktUploadPicture).toHaveBeenCalled());
  pick("i"); act(() => at("i").focus()); key("Delete"); expect(order(p)).toBe("h"); await act(async () => there("https://pictures.example/a.gif"));
  expect(order(p)).toBe("h"); expect(allOf(p.now().design!).some((b) => (b as ImageBlock).url)).toBe(false);
  vi.unstubAllGlobals();
});
