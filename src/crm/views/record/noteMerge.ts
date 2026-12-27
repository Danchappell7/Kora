/* ============================================================
   KANBO CRM: two people in one note. `base` is the note this copy was
   last in step with, `mine` what's here now, `theirs` what's kept now.
   What only one of them changed is taken as it is (lib/presence, as a
   project doc's saves are). Where both changed the same line, both
   people's words stay: in the one line when they wrote in different
   parts of it, else theirs where it was and mine in a line of its own
   under it, so each carries on in a line nobody else is in. Pure.

   A record's name must read the same in all three (noteBody's `unnamed`).
   ============================================================ */
import type { DocBlock, DocSpan } from "../../../data/types";
import { concatSpans, isListType, newBlockId, normaliseSpans, sliceSpans, spansText } from "../../../lib/docBlocks";
import { blockSig, hashText, mergeDocVersions } from "../../../lib/presence";
import { pictureOf } from "./noteBody";

export interface Words { title: string; blocks: DocBlock[] }
export interface Merged extends Words {
  /** where words of mine went when theirs kept the place: from this line (or "title") to that new one, without its first `cut` characters */
  moved: Map<string, { to: string; cut: number }>;
  /** lines that now hold what both of us wrote, in different parts of them */
  shared: string[];
}
export interface MergeOptions {
  /** I sent exactly this, though the answer never came: it's mine, only older */
  sent?(id: string, b: DocBlock): boolean;
  sentTitle?(t: string): boolean;
  /** the id for the line made for my words from this one (the same each time it's asked) */
  newId?(from: string): string;
}

const same = (a: DocBlock | undefined, b: DocBlock | undefined) => !!a && !!b && (a === b || blockSig(a) === blockSig(b));
const isSolid = (b: DocBlock) => b.type === "divider" || !!pictureOf(b);
const eq = (a: unknown, b: unknown) => (a || null) === (b || null);
const sig = (s: DocSpan[] | undefined) => JSON.stringify(normaliseSpans(s));
/** The words, for comparing: as long as the text, but each mention a run of its own (two of them can read alike, and none is ever cut in two). */
const said = (spans: DocSpan[] | undefined) => (spans ?? []).map((s) => (s.mention ? String.fromCharCode(0xe000 + (parseInt(hashText(s.mention).slice(-4), 36) % 6000)).repeat(s.text.length) : s.text)).join("");
/** The one stretch that differs: `a` from..to became `b` from..end. */
function change(a: string, b: string) {
  let p = 0, q = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  while (q < a.length - p && q < b.length - p && a[a.length - 1 - q] === b[b.length - 1 - q]) q++;
  return { from: p, to: a.length - q, end: b.length - q };
}
/** Is `b` only `a`, with something more in one place? */
const adds = (a: string, b: string) => { const c = change(a, b); return c.from === c.to; };
/** Both changes in the one line, when there's a space or more between them (two hands in one word would make a third). */
function weave(was: string, m: DocSpan[] | undefined, t: DocSpan[] | undefined): DocSpan[] | null {
  const a = change(was, said(m)), z = change(was, said(t));
  const [one, two, x, y] = a.to <= z.from ? [m, t, a, z] : [t, m, z, a];
  const gap = x.to <= y.from ? was.slice(x.to, y.from).search(/\s/) : -1;
  return gap < 0 ? null : concatSpans(sliceSpans(one, 0, x.end + gap), sliceSpans(two, x.to + gap));
}
const FINISHED = /[.!?…]["'”’)\]]*\s*$/;

/** One line both of us changed (`was`: before either did; none when both of us made it). */
function settle(was: DocBlock | undefined, m: DocBlock, t: DocBlock): { block: DocBlock; mine?: DocBlock; cut?: number; shared?: boolean } {
  const wb = said(was?.spans), wm = said(m.spans), wt = said(t.spans);
  if (isSolid(m) || isSolid(t)) return { block: t, ...(m.type !== "divider" && wm.trim() ? { mine: m } : {}) };
  // how it looks: as whoever changed that wants it, theirs if we both did
  const pick = <K extends "type" | "checked" | "icon" | "indent" | "taskId">(k: K) => (was && eq(t[k], was[k]) ? m[k] : t[k]);
  const look = (spans: DocSpan[] | undefined): DocBlock => {
    const type = pick("type"), b: DocBlock = { id: m.id, type, spans: spans ?? [] }, icon = pick("icon"), indent = pick("indent"), taskId = pick("taskId");
    if (type === "todo") b.checked = !!pick("checked");
    if (type === "callout" && icon) b.icon = icon;
    if (isListType(type) && indent) b.indent = indent;
    if (taskId) b.taskId = taskId;
    return b;
  };
  /** one of us wrote, the other only made words bold or a link: the new words, looking as both of us left them */
  const dress = (words: DocSpan[] | undefined, looks: DocSpan[] | undefined) => {
    const c = change(wb, said(words)), around = (x: DocSpan[] | undefined) => concatSpans(sliceSpans(x, 0, c.from), sliceSpans(words, c.from, c.end), sliceSpans(x, c.to));
    return sig(around(was?.spans)) === sig(words) ? around(looks) : words;
  };
  if (wt === wb) return { block: look(dress(m.spans, t.spans)) };
  if (wm === wb) return { block: look(dress(t.spans, m.spans)) };
  if (!wt.trim() || adds(wt, wm)) return { block: look(m.spans) };              // they cleared it, or all their words are in mine already
  if (!wm.trim() || adds(wm, wt)) return { block: look(t.spans) };
  const both = weave(wb, m.spans, t.spans);
  if (both) return { block: look(both), shared: true };
  const mine = change(wb, wm);
  if (mine.end === mine.from) return { block: look(t.spans) };                  // I only took some out
  // a sentence of mine after one that was already there goes without that one: the line above still has it
  const on = wm.startsWith(wb) && FINISHED.test(spansText(was?.spans)) ? wb.length : 0, cut = on && on + /^\s*/.exec(wm.slice(on))![0].length;
  const spans = sliceSpans(m.spans, cut), { taskId: _task, ...rest } = m;
  return { block: look(t.spans), ...(spansText(spans).trim() ? { mine: { ...rest, spans }, cut } : {}) };
}

export function mergeNote(base: Words, mine: Words, theirs: Words, o: MergeOptions = {}): Merged {
  const was = new Map(base.blocks.map((b) => [b.id, b])), now = new Map(theirs.blocks.map((b) => [b.id, b])), left = new Set(was.keys());
  const id = (from: string) => o.newId?.(from) ?? newBlockId();
  const moved: Merged["moved"] = new Map(), shared: string[] = [], here: DocBlock[] = [];
  /** lines looked at on both sides: from here on, theirs is what they were */
  const settled = new Map<string, DocBlock>();
  for (const m of mine.blocks) {
    const b = was.get(m.id), t = now.get(m.id);
    left.delete(m.id);
    if (!t || same(m, t) || same(m, b) || same(t, b)) { here.push(m); continue; }
    settled.set(m.id, t);
    if (o.sent?.(m.id, t)) { here.push(m); continue; }
    const r = settle(b, m, t);
    here.push(r.block);
    if (r.shared) shared.push(m.id);
    if (r.mine) { const to = id(m.id); here.push({ ...r.mine, id: to }); moved.set(m.id, { to, cut: r.cut ?? 0 }); }
  }
  // (a line I took out goes, if what's there is only what I'd sent myself; one they've written in since stays)
  for (const gone of left) { const t = now.get(gone); if (t && o.sent?.(gone, t)) settled.set(gone, t); }
  let blocks = mergeDocVersions({ title: "", blocks: base.blocks.map((b) => settled.get(b.id) ?? b) }, { title: "", blocks: here }, { title: "", blocks: theirs.blocks }).blocks;

  const tb = base.title.trim(), tm = mine.title.trim(), tt = theirs.title.trim();
  const keep = tm === tt || (tm !== tb && (tt === tb || !tt || tm.startsWith(tt) || !!o.sentTitle?.(theirs.title)));
  if (!keep && tm !== tb && tm && !tt.startsWith(tm)) {
    // we both gave it a name: theirs is the title, mine the first line
    const to = id("title");
    blocks = [{ id: to, type: "p", spans: [{ text: tm }] }, ...blocks];
    moved.set("title", { to, cut: mine.title.length - mine.title.trimStart().length });
  }
  return { title: keep ? mine.title : theirs.title, blocks, moved, shared };
}
