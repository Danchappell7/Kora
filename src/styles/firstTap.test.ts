// @vitest-environment node
// Safari on an iPhone and an iPad plays a tap as a mouse would: it hovers first. When that brings something to press out of hiding, it stops
// there, and the tap opens nothing: somebody has to press everything twice. So where nothing can hover, nothing to press may wait for it. Each
// rule here that shows something on :hover is either kept to screens that can hover, or has its answer for a finger: always there, or never.
import { describe, expect, it } from "vitest";

const nodeFs = "node:fs";
const { readdirSync, readFileSync, statSync } = (await import(/* @vite-ignore */ nodeFs)) as {
  readdirSync: (p: string) => string[]; readFileSync: (p: string, enc: string) => string; statSync: (p: string) => { isDirectory(): boolean };
};
const { cwd } = (globalThis as unknown as { process: { cwd(): string } }).process;
const SRC = `${cwd()}/src`;

interface Rule { file: string; media: string; selectors: string[]; body: string }
const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => { const p = `${dir}/${n}`; return statSync(p).isDirectory() ? files(p) : /\.(css|tsx)$/.test(n) && !/\.test\./.test(n) ? [p] : []; });
/** "a, :is(b, c) d" → ["a", ":is(b, c) d"] */
function parts(list: string, at: string): string[] {
  const out: string[] = []; let depth = 0, cur = "";
  for (const c of list) { if (c === "(" || c === "[") depth++; if (c === ")" || c === "]") depth--; if (!depth && at.includes(c)) { out.push(cur); cur = ""; } else cur += c; }
  return [...out, cur].map((s) => s.trim()).filter(Boolean);
}
function rulesOf(file: string, css: string): Rule[] {
  const src = css.replace(/\/\*[\s\S]*?\*\//g, ""), out: Rule[] = [], open: { head: string; from: number }[] = []; let start = 0;
  for (let i = 0; i < src.length; i++) {
    if (src[i] === "{") { open.push({ head: src.slice(start, i).trim(), from: i + 1 }); start = i + 1; }
    else if (src[i] === "}") { const r = open.pop(), body = r ? src.slice(r.from, i) : "";
      if (r && !body.includes("{") && !r.head.startsWith("@")) out.push({ file, media: open.map((o) => o.head).join(" "), selectors: parts(r.head.replace(/\s+/g, " "), ","), body: body.trim() });
      start = i + 1; }
  }
  return out;
}
const all = files(SRC).flatMap((p) => { const text = readFileSync(p, "utf8"), file = p.slice(SRC.length + 1);
  return p.endsWith(".css") ? rulesOf(file, text) : [...text.matchAll(/`([^`]*:hover[^`]*)`/g)].flatMap((m) => rulesOf(file, m[1])); });

const SHOWS = /(^|;)\s*(opacity:\s*(1|0?\.\d+)|visibility:\s*visible|display:\s*(?!none)[a-z-]+)/, HIDES = /(^|;)\s*(opacity:\s*0(?![.\d])|visibility:\s*hidden|display:\s*none)/;
/** What a selector is about, without the state it's in: ".a:hover > .b[data-on]" → ".b" */
const about = (selector: string) => (parts(selector, " >+~").pop() ?? "").replace(/:(is|where|not|has)\([^)]*\)/g, "").replace(/(^|[^:]):[a-z-]+(\([^)]*\))?/g, "$1").replace(/\[(aria|data)-[^\]]*\]/g, "");
const noHover = (media: string) => /hover:\s*none|pointer:\s*coarse/.test(media), canHover = (media: string) => /hover:\s*hover/.test(media);
// (hidden at rest wherever it's drawn: what only a narrow window leaves out, hovering doesn't bring back)
const hidden = new Set(all.filter((r) => HIDES.test(r.body) && !noHover(r.media) && !canHover(r.media) && !r.media.includes("max-width")).flatMap((r) => r.selectors.filter((s) => !s.includes(":hover")).map(about)));
/** How much a selector weighs: of two that weigh the same, the later one wins. */
const weight = (selector: string) => (selector.replace(/:(is|not|has)\(/g, " ").match(/[.#[:]/g) ?? []).length;
/** The answer for a finger counts only where it beats what hides it: weighing more, in a sheet of its own, or further down. */
const answers = (what: string) => all.some((r, i) => noHover(r.media) && (SHOWS.test(r.body) || HIDES.test(r.body)) && r.selectors.some((s) => about(s) === what
  && !all.some((h, j) => h.file === r.file && j > i && HIDES.test(h.body) && !h.media && h.selectors.some((x) => !x.includes(":hover") && about(x) === what && weight(x) >= weight(s)))));

/** Nothing to press in them, or not drawn at all where nothing can hover. */
const FINE: Record<string, string> = {
  ".kgsi-state": "the shade over Google's button",
  ".ktd-chev": "the arrow inside a button",
  ".kpj-rowacts": "the projects' table: a touch screen gets the cards (ProjectsView.tsx, touch)",
  ".kpj-gcard-acts": "a touch screen gets ⋯ instead (ProjectsView.tsx, touch)",
  ".kct-cardacts": "not drawn on a touch screen (BoardCard.tsx, touch)",
  ".kcm-d-grip": "a handle to drag by, nothing to press",
};

describe("the first tap", () => {
  const reveals = all.filter((r) => !canHover(r.media) && !noHover(r.media) && SHOWS.test(r.body))
    .flatMap((r) => r.selectors.filter((s) => s.includes(":hover") && !s.includes("::")).map((s) => ({ file: r.file, selector: s, what: about(s) }))).filter((r) => hidden.has(r.what));

  it("finds what hovering brings out (or this test looks at nothing)", () => {
    expect(reveals.length).toBeGreaterThan(40);
    for (const s of [".ktv-row:hover .ktv-sel", ".kct-row:hover .kct-peek", ".ktd-c:hover .ktd-c-tools"]) expect(reveals.map((r) => r.selector), s).toContain(s);
  });
  it("is never spent on that: whatever hovering brings out is there for a finger from the start, or not at all", () => {
    expect(reveals.filter((r) => !answers(r.what) && !FINE[r.what]).map((r) => `${r.file}: ${r.selector}`)).toEqual([]);
  });
  it("what's said to be fine still exists", () => { for (const what of Object.keys(FINE)) expect(hidden, what).toContain(what); });

  const at = (file: string, selector: string) => all.filter((r) => r.file === file && r.selectors.some((s) => s === selector));
  it("isn't told of keys either: what a message says about undoing with them is only where there are some", () => {
    const key = at("styles/kanbo.css", ".ktoast .kkbd"), said = at("styles/kanbo.css", ".ktoast .ktoast-keys"); expect(said.map((r) => [r.media, r.body])).toEqual([["@media (hover: none), (pointer: coarse)", "display: none;"]]); expect(said[0].media).toBe(key[0].media);
  });
  it("opens an undated line of the Inbox, a card on a board, a search's find, and a task on a CRM record", () => {
    const row = at("components/views/InboxView.tsx", '.kinbox-row:hover .kinbox-due[data-empty="true"]'); expect(row).toHaveLength(1); expect(row[0].media).toBe("@media (hover: hover)");
    expect(all.filter((r) => r.file === "components/views/InboxView.tsx" && !r.media && r.selectors.some((s) => /:hover/.test(s) && /kinbox-due/.test(s)))).toEqual([]);
    const box = at("styles/touch.css", "html :is(.ktv-board, .ktv-search-results) .ktv-sel"); expect(box).toHaveLength(1); expect(box[0].body).toBe("opacity: 1;"); expect(box[0].media).toContain("(pointer: coarse)");
    const pick = at("crm/views/record/record.css", ".kcr-task-pick").filter((r) => r.media === "@media (pointer: coarse)"); expect(pick.map((r) => r.body)).toEqual(["opacity: 1;"]);
  });
});
