/* What an email is made of: nothing is lost or doubled however it's moved about, and a block from outside brings nothing with it. */
import { describe, expect, it } from "vitest";
import { blockHtml } from "../../../../supabase/functions/_shared/campaigns/email";
import type { Block, Cell, ColumnsBlock, Design, ImageBlock } from "../../../../supabase/functions/_shared/campaigns/types";
import { allOf, blockAt, blocksIn, change, changedBlock, copyOf, EMPTY, fresh, insert, isBlank, KINDS, lookOf, move, readBlock, remove, spotOf, step, ways, type Spot } from "./blocks";

const text = (id: string, html = `<p>${id}</p>`): Cell => ({ id, type: "text", html });
const cols = (id: string, left: Cell[], right: Cell[]): ColumnsBlock => ({ id, type: "columns", split: "half", left, right });
const mail = (): Design => ({ v: 1, blocks: [text("a"), text("b"), cols("c", [text("l1"), text("l2")], [text("r1")]), text("d")] });
const shape = (d: Design) => d.blocks.map((b) => (b.type === "columns" ? `${b.id}[${b.left.map((x) => x.id)}|${b.right.map((x) => x.id)}]` : b.id)).join(" ");
const L = { id: "c", side: "left" } as const, R = { id: "c", side: "right" } as const;

describe("moving blocks about", () => {
  it("goes past the one above or below, in the column it's in, and stops at the ends", () => {
    expect(shape(step(mail(), "a", 1))).toBe("b a c[l1,l2|r1] d");
    expect(shape(step(mail(), "d", -1))).toBe("a b d c[l1,l2|r1]");
    expect(shape(step(mail(), "l2", -1))).toBe("a b c[l2,l1|r1] d");
    for (const [id, by] of [["a", -1], ["d", 1], ["l2", 1], ["r1", -1]] as const) { const d = mail(); expect(step(d, id, by)).toBe(d); }
  });
  it("goes into a column, across to the other and out again", () => {
    expect(shape(move(mail(), "a", { list: L, at: 1 }))).toBe("b c[l1,a,l2|r1] d");
    expect(shape(move(mail(), "l1", { list: R, at: 0 }))).toBe("a b c[l2|l1,r1] d");
    expect(shape(move(mail(), "r1", { list: null, at: 0 }))).toBe("r1 a b c[l1,l2|] d");
  });
  it("drops two columns into a column never, and what isn't a move is no step to undo", () => {
    const d: Design = { v: 1, blocks: [...mail().blocks, cols("e", [text("x")], [])] };
    expect(move(d, "e", { list: L, at: 0 })).toBe(d);
    for (const at of [1, 2]) expect(move(d, "b", { list: null, at })).toBe(d);
    // pasted beside a block that's in a column, they come apart rather than vanish
    expect(shape(insert(mail(), { list: R, at: 1 }, cols("e", [text("x")], [text("y")])))).toBe("a b c[l1,l2|r1,x,y] d");
  });
  it("says every way there is", () => {
    const d = mail(), went = (id: string) => ways(d, id).map((w) => `${w.label}: ${shape(move(d, id, w.to))}`);
    expect(went("l1")).toEqual(["To the right column: a b c[l2|l1,r1] d", "Out, above the columns: a b l1 c[l2|r1] d", "Out, below the columns: a b c[l2|r1] l1 d"]);
    expect(went("b")).toEqual(["Into the left column below: a c[b,l1,l2|r1] d", "Into the right column below: a c[l1,l2|b,r1] d"]);
    expect(went("d")).toEqual(["Into the left column above: a b c[l1,l2,d|r1]", "Into the right column above: a b c[l1,l2|r1,d]"]);
    expect(went("a")).toEqual([]);
    expect(went("c")).toEqual([]);
  });
  it("loses nothing, doubles nothing and nests nothing, whatever anybody does 4,000 times over", () => {
    let seed = 7, d = mail();
    const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
    for (let i = 0; i < 4000; i++) {
      const all = allOf(d), b = all[rnd(all.length)], had = all.map((x) => x.id).sort(), c = d.blocks.filter((x) => x.type === "columns"), into = c.length && rnd(2) ? { id: c[rnd(c.length)].id, side: rnd(2) ? "left" : "right" } as const : null;
      const spot: Spot = { list: into, at: rnd(blocksIn(d, into).length + 1) }, what = rnd(10);
      const next = what < 6 ? move(d, b.id, spot) : what < 9 ? step(d, b.id, rnd(2) ? 1 : -1) : insert(d, spot, fresh(KINDS[rnd(KINDS.length)].type));
      const ids = allOf(next).map((x) => x.id);
      expect(new Set(ids).size).toBe(ids.length);
      // (a columns block with nothing in it goes into a column as nothing)
      if (what < 9) expect([...ids].sort()).toEqual(had);
      for (const x of next.blocks) if (x.type === "columns") expect([...x.left, ...x.right].some((y) => (y as Block).type === "columns")).toBe(false);
      d = next.blocks.length > 30 ? mail() : next;
    }
  });
});

describe("a change to one block", () => {
  it("leaves every other as the same object, so only that one is drawn again", () => {
    const d = mail(), next = change(d, "l2", (b) => ({ ...b, html: "<p>new</p>" }) as Block), was = d.blocks[2] as ColumnsBlock, now = next.blocks[2] as ColumnsBlock;
    expect([next.blocks[0], next.blocks[1], next.blocks[3], now.left[0], now.right]).toEqual([d.blocks[0], d.blocks[1], d.blocks[3], was.left[0], was.right]);
    for (const i of [0, 1, 3]) expect(next.blocks[i]).toBe(d.blocks[i]);
    expect(now.left[0]).toBe(was.left[0]);
    expect(now.right).toBe(was.right);
    expect(change(d, "nobody", (b) => b)).toBe(d);
  });
  it("is found again after an undo: the one inside the columns, not the columns", () => {
    const d = mail(), next = change(d, "r1", (b) => ({ ...b, html: "<p>new</p>" }) as Block);
    expect(changedBlock(next, d)).toBe("r1");
    expect(changedBlock(remove(d, "b"), d)).toBe("b");
    expect(changedBlock(d, d)).toBeNull();
    // the same email, read back after it was saved: nobody changed anything, so nothing jumps
    expect(changedBlock(d, JSON.parse(JSON.stringify(d)))).toBeNull();
  });
  it("a copy shares no name with the first, nor do the blocks in its columns", () => {
    const c = mail().blocks[2], two = copyOf(c), ids = [...allOf({ v: 1, blocks: [c, two] })].map((b) => b.id);
    expect(new Set(ids).size).toBe(8);
    expect(blockAt(insert(mail(), { list: null, at: 3 }, two), two.id)).toBe(two);
    expect(spotOf(mail(), "r1")).toEqual({ list: R, at: 0 });
  });
});

describe("a block from the clipboard, which anybody can have put there", () => {
  const look = lookOf(null), drawn = (b: Block | null) => blockHtml(b!, look);
  it("isn't one unless it looks like one", () => {
    for (const x of [null, undefined, 1, "text", [], {}, { type: "script" }, { type: "constructor" }, { type: "__proto__" }]) expect(readBlock(x)).toBeNull();
  });
  it("brings only what a block may have, in the sizes one may have, and a name of its own", () => {
    const b = readBlock({ id: "a", type: "heading", text: "Hi", size: "huge", align: "justify", color: "red;background:url(https://bad.example)", fill: "#FFEEDD", top: 9999, bottom: -4, onclick: "x", __proto__: { admin: true } });
    expect(b).toEqual({ id: expect.any(String), type: "heading", text: "Hi", size: "m", fill: "#FFEEDD", top: 80, bottom: 0 });
    expect(b!.id).not.toBe("a");
    expect(readBlock({ type: "image", url: "javascript:alert(1)", alt: 4, width: 900 })).toEqual({ id: expect.any(String), type: "image", url: "", alt: "", width: 100 });
    expect(readBlock({ type: "social", links: [{ kind: "instagram", url: "instagram.com/a" }, { kind: "evil", url: "x" }, null] })).toMatchObject({ links: [{ kind: "instagram", url: "instagram.com/a" }] });
    expect((readBlock({ type: "columns", split: "odd", left: [{ type: "columns", left: [], right: [] }, { type: "divider" }], right: "no" }) as ColumnsBlock)).toMatchObject({ split: "half", left: [{ type: "divider" }], right: [] });
    expect((readBlock({ type: "columns", left: Array.from({ length: 5000 }, () => ({ type: "divider" })) }) as ColumnsBlock).left).toHaveLength(40);
  });
  it("a tall picture brings the rest of it, and one from Canva still knows its design", () => {
    const P = "https://pictures.example/", more = [{ url: `${P}2.png`, w: 1200, h: 1600 }, { url: `${P}3.png`, w: 1200, h: 400 }], canva = { id: "DAFexample-_01", page: 2, at: "2026-12-29T10:00:00Z", title: "January news" };
    const b = { type: "image", url: `${P}1.png`, alt: "January", w: 1200, h: 1696, more, canva };
    expect(readBlock(b)).toEqual({ ...b, id: expect.any(String) }); expect((drawn(readBlock(b)).match(/<img /g) ?? [])).toHaveLength(3);
    // nothing but pictures, in sizes there are, and not without end
    const odd = readBlock({ ...b, more: [null, "x", { url: "javascript:alert(1)", w: 1, h: 1 }, { url: `${P}4.png` }, { url: `${P}5.png`, w: 1e9, h: 5, onload: "x" }] });
    expect(odd).toMatchObject({ more: [{ url: `${P}5.png`, w: 10_000, h: 5 }] }); expect(Object.keys((odd as ImageBlock).more![0])).toEqual(["url", "w", "h"]);
    expect((readBlock({ ...b, more: Array.from({ length: 5000 }, () => more[0]) }) as ImageBlock).more).toHaveLength(100);
    for (const none of ["x", {}, [], [null]]) expect(readBlock({ ...b, more: none })).not.toHaveProperty("more");
    for (const none of [null, "x", {}, { ...canva, id: "../x" }, { ...canva, id: 7 }, { ...canva, page: 0 }, { ...canva, page: 1.5 }, { ...canva, at: "yesterday" }, { ...canva, at: "2026-13-45T10:00:00Z" }]) expect(readBlock({ ...b, canva: none }), JSON.stringify(none)).not.toHaveProperty("canva");
    expect(readBlock({ ...b, canva: { ...canva, title: "x".repeat(5000), token: "secret" } })).toMatchObject({ canva: { ...canva, title: "x".repeat(200) } }); expect(JSON.stringify(readBlock({ ...b, canva: { ...canva, token: "secret" } }))).not.toContain("secret");
    // no picture, no rest of it
    expect(readBlock({ ...b, url: "javascript:alert(1)" })).toEqual({ id: expect.any(String), type: "image", url: "", alt: "January", w: 1200, h: 1696 });
  });
  it("has nothing in its words or links that could run", () => {
    const b = readBlock({ type: "text", html: `<p onclick="x()">Hello <script>steal()</script><img src=x onerror=alert(1)><a href="javascript:alert(1)">press</a><iframe src="https://bad.example"></iframe></p>` });
    expect((b as { html: string }).html).toBe("<p>Hello press</p>");
    const button = drawn(readBlock({ type: "button", label: "<img src=x onerror=alert(1)>", url: "javascript:alert(1)" }));
    expect(button).not.toMatch(/<img|javascript:/i);
    expect(button).toContain("&lt;img");
  });
});

it("starts every kind of block off as something the page can draw, or say what it's waiting for", () => {
  expect(KINDS.map((k) => k.type).sort()).toEqual(["button", "columns", "divider", "heading", "image", "logo", "social", "space", "text"]);
  for (const k of KINDS) { const b = fresh(k.type), html = blockHtml(b, lookOf(null)); expect(isBlank(b) || k.type === "columns" || html.length > 40, k.type).toBe(true); }
  expect(EMPTY.blocks).toEqual([]);
});
