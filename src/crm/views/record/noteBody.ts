/* ============================================================
   KANBO CRM: what a note's words can hold besides words. A record
   (stored as a span with href "/crm/o/<object>/<id>") and a picture (a
   paragraph of one span with href "crm-file:<file id>"). Kanbo's own docs
   know neither, and read both as plain text.

   While it's being written each is carried as a mention, because the shared
   model already treats those as one unbreakable piece: "crm:/crm/o/…" and
   "crm-file:…". `toEditor` and `toStored` go between the two.
   ============================================================ */
import type { Id } from "../../../../supabase/functions/_shared/crm/types";
import type { DocBlock, DocSpan } from "../../../data/types";
import { mentionsIn } from "../../../lib/docBlocks";
import { parseDocBody } from "../../../lib/docs";
import { A_RECORD } from "../../data/noteText";

const UUID = "[0-9a-z][0-9a-z-]{0,63}";
const RECORD = new RegExp(`^/crm/o/([a-z0-9][a-z0-9_-]{0,63})/(${UUID})$`, "i");
const FILE = new RegExp(`^crm-file:(${UUID})$`, "i");
const ownHref = (h: unknown): h is string => typeof h === "string" && (RECORD.test(h) || FILE.test(h));

/** What a record's piece is called while writing. */
export const recordMention = (slug: string, id: Id): string => `crm:/crm/o/${slug}/${id}`;
export function recordOf(mention: string | undefined): { slug: string; id: Id } | null {
  const m = mention?.startsWith("crm:") ? RECORD.exec(mention.slice(4)) : null;
  return m ? { slug: m[1], id: m[2] } : null;
}
/** The file a paragraph shows as a picture, or null when it's an ordinary line. */
export function pictureOf(b: DocBlock | undefined): { id: Id; name: string } | null {
  const only = b?.type === "p" && b.spans?.length === 1 ? b.spans[0] : null, m = only?.mention ? FILE.exec(only.mention) : null;
  return m && only ? { id: m[1], name: only.text } : null;
}
export const pictureBlock = (id: string, fileId: Id, name: string): DocBlock => ({ id, type: "p", spans: [{ text: name || "Picture", mention: `crm-file:${fileId}` }] });

/** A note's stored body, checked and made ready to write in. Safe to run twice. */
export function toEditor(raw: unknown): DocBlock[] {
  if (!Array.isArray(raw)) return [];
  const carried = raw.map((b: unknown) => {
    const spans = (b as { spans?: unknown } | null)?.spans;
    if (!Array.isArray(spans) || !spans.some((s) => ownHref((s as { href?: unknown } | null)?.href))) return b;
    return { ...(b as object), spans: spans.map((s: unknown) => {
      const { text, href } = (s ?? {}) as { text?: unknown; href?: unknown };
      if (!ownHref(href)) return s;
      return { text, mention: RECORD.test(href) ? `crm:${href}` : href };
    }) };
  });
  return parseDocBody(carried);
}

const reword = (blocks: readonly DocBlock[], say: (id: Id, was: string) => string): DocBlock[] => blocks.map((b) => {
  const spans = b.spans?.map((s) => { const r = recordOf(s.mention), text = r ? say(r.id, s.text) : s.text; return text === s.text ? s : { ...s, text }; });
  return spans?.some((s, i) => s !== b.spans![i]) ? { ...b, spans } : b;
});
/** The words with no record named: what's kept, and what two copies of a note are compared by. */
export const unnamed = (blocks: readonly DocBlock[]): DocBlock[] => reword(blocks, () => A_RECORD);
/** The words as this reader sees them: each record by its name, where they know it. */
export const named = (blocks: readonly DocBlock[], nameOf: (id: Id) => string | undefined): DocBlock[] => reword(blocks, (id, was) => nameOf(id) ?? was);
/** Back to how it's kept. */
export const toStored = (blocks: readonly DocBlock[]): DocBlock[] => unnamed(blocks).map((b) => (b.spans?.some((s) => s.mention?.startsWith("crm")) ? {
  ...b, spans: b.spans.map((s): DocSpan => (s.mention?.startsWith("crm") ? { text: s.text, href: s.mention.startsWith("crm:") ? s.mention.slice(4) : s.mention } : s)),
} : b));
/** The teammates mentioned (records and pictures aren't people to tell). */
export const peopleIn = (blocks: readonly DocBlock[]): Id[] => mentionsIn(blocks).filter((m) => !m.startsWith("crm"));
/** The records mentioned. */
export const recordsIn = (blocks: readonly DocBlock[]): Id[] => mentionsIn(blocks).flatMap((m) => { const r = recordOf(m); return r ? [r.id] : []; });

/* ---------------- pictures ---------------- */
export const PICTURE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const MAX_PICTURE = 10 * 1024 * 1024;
/** Why this file can't be put in a note, or null when it can. */
export function pictureProblem(f: Pick<File, "name" | "type" | "size">): string | null {
  if (!PICTURE_TYPES.includes(f.type)) return `${f.name || "That file"} isn't a picture we can show. Use a PNG, JPG, GIF or WebP.`;
  if (f.size > MAX_PICTURE) return `${f.name || "That picture"} is over 10 MB. Make it smaller first.`;
  return f.size ? null : `${f.name || "That picture"} is empty.`;
}
/** The pictures among pasted or dropped files. */
export const picturesAmong = (l: FileList | File[] | null | undefined): File[] => [...(l ?? [])].filter((f) => f.type.startsWith("image/"));
