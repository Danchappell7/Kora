/* The panel beside the email: colours that can be read, links that go somewhere, and a way back from every choice. */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkContent } from "../../../../supabase/functions/_shared/campaigns/checks";
import { blockHtml } from "../../../../supabase/functions/_shared/campaigns/email";
import { addressOf, contrast } from "../../../../supabase/functions/_shared/campaigns/render";
import { DEFAULT_THEME, type Block, type Brand, type ButtonBlock, type CanvaPlace, type ColumnsBlock, type HeadingBlock, type ImageBlock, type Problem, type SocialBlock } from "../../../../supabase/functions/_shared/campaigns/types";
import { makeTestCrm } from "../../data/testkit";
import { user } from "../email/testUser";
import { BlockPanel, ofPicture } from "./BlockPanel";
import { lookOf } from "./blocks";
import { apart, ColourField, inkOn, legible, mixed, toHex } from "./ColourField";
import { connected } from "./testCanva";
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const theme = { ...DEFAULT_THEME, accent: "#0f766e", ink: "#1c2b29", paper: "#ffffff" }, brand = { id: 1, name: "Northwind Studio", logoUrl: null, theme, company: "", companyNo: "", registeredOffice: "", postalAddress: "", privacyUrl: null } as unknown as Brand;
const none = { up: undefined, start() {}, again() {}, drop() {} };
/** The panel over one block that keeps what's changed, and the steps it named. */
function open<T extends Block>(first: T, behind = "#ffffff", b = brand, problems: Problem[] = [], onCanva?: (latest?: CanvaPlace) => void) {
  const steps: [string, string | undefined][] = [], held = { b: first };
  const All = () => { const [block, set] = useState<Block>(first); held.b = block as T; return <BlockPanel block={block} look={lookOf(b)} behind={behind} room={{ top: 16, bottom: 12 }} problems={problems} uploads={none} onCanva={onCanva} onChange={(to, what, tag) => { steps.push([what, tag]); set(to); }} />; };
  const t = makeTestCrm(); if (onCanva) connected(t);
  render(<All />, { wrapper: t.Wrapper });
  return { steps, now: () => held.b };
}
const typeIn = (label: string, words: string) => { const el = screen.getByLabelText(label); act(() => el.focus()); fireEvent.change(el, { target: { value: words } }); return el; };

describe("the sums behind the colours", () => {
  it("reads a colour however it's written, as every mail app can show it", () => {
    expect(["2F5BD3", " #abc ", "rgb(1, 2, 3)", "#2f5bd3ff"].map(toHex)).toEqual(["#2f5bd3", "#aabbcc", "#010203", "#2f5bd3"]);
    for (const s of ["", "blue-ish", "#12", "url(x)", "expression(1)"]) expect(toHex(s)).toBeNull();
  });
  it("whatever two colours come together, there's a shade of the first that can be read on the second", () => {
    let seed = 3; const any = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return `#${(seed % 0xffffff).toString(16).padStart(6, "0")}`; };
    for (let i = 0; i < 600; i++) {
      const words = any(), behind = any(), now = legible(words, behind);
      expect(now).toMatch(/^#[0-9a-f]{6}$/); expect(apart(now, behind), `${words} on ${behind}`).toBeGreaterThanOrEqual(4.5);
      if (apart(words, behind) >= 4.5) expect(now).toBe(words);
      expect(apart(inkOn(behind, words), behind)).toBeGreaterThanOrEqual(4.5);
    }
    expect(mixed("#000000", "#ffffff", 0.5)).toBe("#808080");
  });
});

describe("choosing a colour", () => {
  const field = (value?: string) => { const onChange = vi.fn(); render(<ColourField label="Colour" value={value} theme={theme} brandName="Northwind Studio" auto={{ hex: "#1c2b29", words: "Automatic" }} onChange={onChange} />); return onChange; };
  it("offers the brand's own first, then the rest, and says which one it is", async () => {
    const onChange = field("#0f766e");
    await user.click(screen.getByRole("button", { name: "Colour: Main colour" }));
    const groups = within(await screen.findByRole("dialog", { name: "Colour" })).getAllByRole("group").map((g) => g.getAttribute("aria-label"));
    expect(groups).toEqual(["Northwind Studio", "Others"]);
    expect(within(screen.getByRole("group", { name: "Northwind Studio" })).getByRole("button", { name: "Main colour" })).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: "Blue" })); expect(onChange).toHaveBeenLastCalledWith("#1d4ed8");
    await user.click(screen.getByRole("button", { name: "Automatic" })); expect(onChange).toHaveBeenLastCalledWith(undefined);
  });
  it("any other can be typed; half a colour never gets into the email", async () => {
    const onChange = field();
    await user.click(screen.getByRole("button", { name: "Colour: Automatic" }));
    const box = await screen.findByRole("textbox", { name: "The colour’s number" });
    act(() => box.focus());
    for (const half of ["2", "2F5", "2F5BD", "not a colour"]) fireEvent.change(box, { target: { value: half } });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.change(box, { target: { value: "2F5BD3" } }); expect(onChange.mock.calls).toEqual([["#2f5bd3"]]);
  });
  it("goes round by the arrows, one stop for Tab", async () => {
    field();
    await user.click(screen.getByRole("button", { name: "Colour: Automatic" }));
    const first = await screen.findByRole("button", { name: "Main colour" });
    expect([...first.parentElement!.querySelectorAll('[tabindex="0"]')]).toEqual([first]);
    act(() => first.focus()); fireEvent.keyDown(first, { key: "ArrowRight" });
    expect(screen.getByRole("button", { name: "Words" })).toHaveFocus();
  });
});

describe("words nobody could read", () => {
  it("are pointed out, and put right in one press: what's sent can be read", async () => {
    const p = open<HeadingBlock>({ id: "h", type: "heading", text: "Hello", size: "s", color: "#f3e8ff" });
    expect(screen.getByText(/These words are hard to read on this colour/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Make them readable" }));
    expect(contrast(p.now().color!, "#ffffff")).toBeGreaterThanOrEqual(4.5);
    expect(screen.queryByText(/hard to read/)).toBeNull(); expect(p.steps.map(([w]) => w)).toEqual(["changing a colour"]);
  });
  it("on the block's own colour, or on the column's it stands in", () => {
    open<HeadingBlock>({ id: "h", type: "heading", text: "Hello", size: "s", color: "#ffffff" }, "#0f766e");
    expect(screen.queryByText(/hard to read/)).toBeNull(); cleanup();
    open<HeadingBlock>({ id: "h", type: "heading", text: "Hello", size: "s", color: "#ffffff", fill: "#fef3c7" }, "#0f766e");
    expect(screen.getByText(/hard to read/)).toBeVisible();
  });
  it("a button's words too, on the button", async () => {
    const p = open<ButtonBlock>({ id: "b", type: "button", label: "Book", url: "https://northwind.example", ink: "#0d9488" });
    await user.click(screen.getByRole("button", { name: "Make them readable" }));
    const ink = /color:(#[0-9a-f]{6})[^"]*"[^>]*>Book/i.exec(blockHtml(p.now(), lookOf(brand)))![1];
    expect(contrast(ink, "#0f766e")).toBeGreaterThanOrEqual(4.5);
  });
});

describe("where it goes", () => {
  it("is tidied when they've finished, and never while they type", () => {
    const p = open<ButtonBlock>({ id: "b", type: "button", label: "Book", url: "" });
    // half an address isn't a mistake yet
    const el = typeIn("Where it goes", "northwind");
    expect(el).not.toHaveAttribute("aria-invalid"); expect(screen.queryByRole("alert")).toBeNull(); expect(p.now().url).toBe("northwind");
    typeIn("Where it goes", "northwind.example/times"); fireEvent.blur(el);
    expect(p.now().url).toBe("https://northwind.example/times");
    expect(screen.getByRole("link", { name: "Try the link: https://northwind.example/times" })).toHaveAttribute("rel", "noopener noreferrer");
    // (every letter is the same step back)
    expect(new Set(p.steps.map(([, tag]) => tag))).toEqual(new Set(["b-url"]));
  });
  it("what wouldn't be sent is said, and isn't opened from here", () => {
    for (const [bad, why] of [["javascript:alert(1)", "That isn’t an address."], ["book now", "That isn’t an address."], ["https://northwind.example/{{first_name}}", "A link is the same for everybody"], ["timetable.pdf", "That isn’t an address."]]) {
      const p = open<ButtonBlock>({ id: "b", type: "button", label: "Book", url: "" }), el = typeIn("Where it goes", bad);
      fireEvent.blur(el);
      expect(screen.getByRole("alert")).toHaveTextContent(why); expect(el).toHaveAttribute("aria-invalid", "true"); expect(screen.queryByRole("link")).toBeNull();
      // and the email agrees: there's no such link in it
      expect(addressOf(p.now().url)).toBeNull(); expect(blockHtml(p.now(), lookOf(brand))).not.toContain("javascript:"); cleanup();
    }
  });
  it("an email address and a phone number are somewhere to go too", () => {
    const p = open<ButtonBlock>({ id: "b", type: "button", label: "Book", url: "" });
    fireEvent.blur(typeIn("Where it goes", "ada@acme.example")); expect(p.now().url).toBe("mailto:ada@acme.example");
    fireEvent.blur(typeIn("Where it goes", "tel:020 7946 0000")); expect(p.now().url).toBe("tel:02079460000");
  });
});

describe("the rest of a block", () => {
  it("that a picture has no words is said once: by the check, or by the field when the check is about something else", () => {
    const at = (url: string) => { const b: ImageBlock = { id: "i", type: "image", url, alt: "" }; open(b, "#ffffff", brand, checkContent({ content: { subject: "Hello", preview: "", design: { v: 1, blocks: [b] }, html: null }, look: lookOf(brand), fields: [] }).filter((p) => p.blockId === "i")); };
    at("https://pictures.example/a.jpg"); expect(screen.getByText(/, so say what it shows\.$/)).toBeInTheDocument(); expect(screen.queryByText(/^Say what it shows/)).toBeNull();
    cleanup(); at("https://pictures.example/a.webp"); expect(screen.getByText(/is a WebP/)).toBeInTheDocument(); expect(screen.getByText(/^Say what it shows/)).toBeInTheDocument();
  });
  it("a picture's size, and its side only when there's room at the side", async () => {
    const p = open<ImageBlock>({ id: "i", type: "image", url: "https://pictures.example/a.jpg", alt: "The studio" });
    expect(screen.queryByRole("group", { name: "Alignment" })).toBeNull();
    fireEvent.change(screen.getByRole("slider", { name: "Width" }), { target: { value: "60" } });
    await user.click(screen.getByRole("button", { name: "Right" })); expect(p.now()).toMatchObject({ width: 60, align: "right" });
    // the number is the way back
    await user.click(screen.getByRole("button", { name: "Width: 60. Back to 100" })); expect(p.now().width).toBeUndefined();
  });
  it("a picture can be chosen from Canva, and one that was says which design it is, with the way there and to its latest", async () => {
    const onCanva = vi.fn(), at: CanvaPlace = { id: "DAFexample04", page: 1, at: "2026-12-20T09:00:00.000Z", title: "Open weekend poster" }, poster: ImageBlock = { id: "i", type: "image", url: "https://pictures.example/a.png", alt: "The poster", canva: at };
    open(poster, undefined, undefined, undefined, onCanva); expect(screen.getByText("“Open weekend poster” in Canva")).toBeInTheDocument(); expect(screen.getByRole("link", { name: /^Edit in Canva/ })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Choose from Canva" })); await user.click(await screen.findByRole("button", { name: "Bring in the latest" })); expect(onCanva.mock.calls).toEqual([[], [at]]); cleanup();
    open({ ...poster, canva: { ...at, page: 3 } }, undefined, undefined, undefined, onCanva); expect(screen.getByText("“Open weekend poster”, page 3, in Canva")).toBeInTheDocument(); cleanup();
    // another picture in its place isn't that design any more, and neither is none. A file of theirs never was one
    for (const other of [{ url: "https://pictures.example/b.png", w: 600, h: 400 }, null]) expect({ ...poster, more: [{ url: "https://pictures.example/a2.png", w: 1200, h: 90 }], ...ofPicture(other) }).toMatchObject({ canva: undefined, more: undefined, alt: "The poster" });
    open({ ...poster, canva: undefined }, undefined, undefined, undefined, onCanva); expect(screen.queryByText(/in Canva$/)).toBeNull(); expect(screen.getByRole("button", { name: "Choose from Canva" })).toBeInTheDocument();
  });
  it("two columns change places, words, widths and all", async () => {
    const p = open<ColumnsBlock>({ id: "c", type: "columns", split: "left", left: [{ id: "l", type: "divider" }], right: [{ id: "r", type: "divider" }] });
    await user.click(screen.getByRole("button", { name: "Swap them over" }));
    expect(p.now()).toMatchObject({ split: "right", left: [{ id: "r" }], right: [{ id: "l" }] });
  });
  it("a social link put in the wrong line goes in the right one, once it's all there", async () => {
    const p = open<SocialBlock>({ id: "s", type: "social", links: [] });
    await user.click(screen.getByRole("button", { name: "Facebook" }));
    const el = screen.getByRole("textbox", { name: "Facebook" }); expect(el).toHaveFocus();
    fireEvent.change(el, { target: { value: "tiktok.com/@northwind" } }); expect(p.now().links).toEqual([{ kind: "facebook", url: "tiktok.com/@northwind" }]);
    fireEvent.blur(el); expect(p.now().links).toEqual([{ kind: "tiktok", url: "https://tiktok.com/@northwind" }]);
    await user.click(screen.getByRole("button", { name: "Take off TikTok" })); expect(p.now().links).toEqual([]);
  });
  it("one that's left empty, or only looked at, stays the one it is", async () => {
    const p = open<SocialBlock>({ id: "s", type: "social", links: [{ kind: "x", url: "" }, { kind: "instagram", url: "https://instagram.com/northwind" }] });
    for (const name of ["X", "Instagram"]) { const el = screen.getByRole("textbox", { name }); act(() => el.focus()); act(() => el.blur()); } expect(p.steps).toEqual([]);
    // nor does it become a second one of a kind that's there
    const x = typeIn("X", "instagram.com/other"); act(() => x.blur()); expect(p.now().links.map((l) => l.kind)).toEqual(["x", "instagram"]);
  });
  it("it changes its name after the press that left it: what was pressed is still there, and hears of it", async () => {
    const wake = () => act(async () => { await new Promise((ok) => { setTimeout(ok, 0); }); }), p = open<SocialBlock>({ id: "s", type: "social", links: [{ kind: "facebook", url: "" }] }), add = screen.getByRole("button", { name: "TikTok" });
    typeIn("Facebook", "youtube.com/@northwind"); fireEvent.mouseDown(add); act(() => add.focus()); expect(p.now().links[0].kind).toBe("facebook"); fireEvent.mouseUp(add); fireEvent.click(add); await wake();
    expect(p.now().links).toEqual([{ kind: "youtube", url: "https://youtube.com/@northwind" }, { kind: "tiktok", url: "" }]); cleanup();
    // and not when that press was for the same kind, or to take it off
    const q = open<SocialBlock>({ id: "s", type: "social", links: [{ kind: "facebook", url: "" }] }), same = screen.getByRole("button", { name: "YouTube" });
    typeIn("Facebook", "youtube.com/@northwind"); fireEvent.mouseDown(same); act(() => same.focus()); fireEvent.mouseUp(same); fireEvent.click(same); await wake(); expect(q.now().links.map((l) => l.kind)).toEqual(["facebook", "youtube"]); cleanup();
    const r = open<SocialBlock>({ id: "s", type: "social", links: [{ kind: "facebook", url: "" }, { kind: "x", url: "https://x.com/northwind" }] }), off = screen.getByRole("button", { name: "Take off Facebook" });
    typeIn("Facebook", "youtube.com/@northwind"); fireEvent.mouseDown(off); act(() => off.focus()); fireEvent.mouseUp(off); fireEvent.click(off); await wake(); expect(r.now().links).toEqual([{ kind: "x", url: "https://x.com/northwind" }]);
  });
  it("space above and below: what the email has until somebody says, and back again", async () => {
    const p = open<HeadingBlock>({ id: "h", type: "heading", text: "Hello", size: "m" }), above = screen.getByRole("slider", { name: "Space above" });
    expect(above).toHaveValue("16"); fireEvent.change(above, { target: { value: "40" } }); expect(p.now().top).toBe(40);
    await user.click(screen.getByRole("button", { name: "Space above: 40. Back to 16" })); expect(p.now().top).toBeUndefined();
  });
});
