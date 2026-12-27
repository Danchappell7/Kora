/* ============================================================
   KANBO CRM — a note's body from plain text. Notes brought in by an
   import, or written by a workflow or the API, may have only their
   words: opened without this they'd look empty, and saving would
   wipe them.

   And the records a note names. What's kept says which ones, never what
   they're called (somebody who reads the note may not be allowed to
   know): "a record", there and in its plain words. The names go in as
   it's read, for whoever is reading. In the database, crm_note_says().
   ============================================================ */
import type { DocBlock } from "../../data/types";
import { blockPlainText } from "../../lib/docBlocks";

export interface TextBlock { id: string; type: string; spans: { text: string }[]; checked?: boolean }
const MOST = 5_000;

/** A line, a block. Headings, bullets and boxes to tick are read as people type them. */
export function textBlocks(text: string): TextBlock[] {
  let lines = text.split(/\r?\n/);
  if (lines.length > MOST) lines = [...lines.slice(0, MOST - 1), lines.slice(MOST - 1).join("\n")]; // never drop any of it
  return lines.map((line, i) => ({ line, i })).filter(({ line }) => line.trim()).map(({ line, i }): TextBlock => {
    const id = `t${i.toString(36).padStart(10, "0")}`;
    if (line.startsWith("## ")) return { id, type: "h2", spans: [{ text: line.slice(3) }] };
    if (line.startsWith("- [ ] ")) return { id, type: "todo", checked: false, spans: [{ text: line.slice(6) }] };
    if (line.startsWith("- ")) return { id, type: "bullet", spans: [{ text: line.slice(2) }] };
    return { id, type: "p", spans: [{ text: line }] };
  });
}
/** The note, with a body to open: what it says, when that's all there is. */
export const withBody = <T extends { body: unknown; text: string }>(n: T): T => ((Array.isArray(n.body) && n.body.length) || !n.text?.trim() ? n : { ...n, body: textBlocks(n.text) });

/** What stands for a record in what's kept. */
export const A_RECORD = "a record";
const LINK = /^\/crm\/o\/[a-z0-9][a-z0-9_-]{0,63}\/([0-9a-z][0-9a-z-]{0,63})$/i;
const linked = (s: unknown): string | undefined => { const h = (s as { href?: unknown } | null)?.href; return typeof h === "string" ? LINK.exec(h)?.[1] : undefined; };
const spansOf = (b: unknown): unknown[] => { const s = (b as { spans?: unknown } | null)?.spans; return Array.isArray(s) ? s : []; };
/** The records it names, by id. */
export const recordsNamed = (body: unknown): string[] => [...new Set((Array.isArray(body) ? body : []).flatMap((b) => spansOf(b).flatMap((s) => linked(s) ?? [])))];
/** The note with each record in it called by its name, where `nameOf` (this reader) knows it. */
export function withNames<T extends { body: unknown; text: string }>(n: T, nameOf: (id: string) => string | undefined): T {
  if (!recordsNamed(n.body).length) return n;
  const body = (n.body as object[]).map((b) => (spansOf(b).some(linked) ? { ...b, spans: spansOf(b).map((s) => { const id = linked(s); return id ? { ...(s as object), text: nameOf(id) ?? A_RECORD } : s; }) } : b));
  return { ...n, body, text: body.map((b) => blockPlainText(b as DocBlock)).filter(Boolean).join("\n") };
}
