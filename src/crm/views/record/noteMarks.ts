/* ============================================================
   KANBO CRM: formatting as it's typed in a line. **bold**, *italic* or
   _italic_ and `code` become just that the moment the closing mark is
   typed. Pure, so it can be tested.
   ============================================================ */
import type { DocMark, DocSpan } from "../../../data/types";
import { concatSpans, sliceSpans, spansText, toggleMark } from "../../../lib/docBlocks";

const WORD = /[\p{L}\p{N}]/u;
/** The words between the marks start and end with something to see, and hold no mark of the same kind. */
const MARKS: { closed: RegExp; delim: string; mark: DocMark; /** never in the middle of a word: snake_case, 2*3*4 */ alone?: boolean }[] = [
  { closed: /`([^`\s](?:[^`]*[^`\s])?)`$/, delim: "`", mark: "code" },
  { closed: /\*\*([^*\s](?:(?:(?!\*\*).)*[^*\s])?)\*\*$/, delim: "**", mark: "b" },
  { closed: /\*([^*\s](?:[^*]*[^*\s])?)\*$/, delim: "*", mark: "i", alone: true },
  { closed: /_([^_\s](?:[^_]*[^_\s])?)_$/, delim: "_", mark: "i", alone: true },
];

/** `at` is the caret, just after what was typed. What the line becomes, and where the caret goes; null when nothing closes there. */
export function closedMark(spans: readonly DocSpan[] | undefined, at: number): { spans: DocSpan[]; at: number } | null {
  const all = spansText(spans), text = all.slice(0, at);
  for (const { closed, delim, mark, alone } of MARKS) {
    const m = closed.exec(text);
    if (!m) continue;
    const from = m.index, before = text[from - 1] ?? "", inside = sliceSpans(spans, from, at);
    // the second star of "**" isn't an opening one, and "**bold*" waits for its last
    if (delim !== "`" && before === delim[0] && mark === "i") return null;
    if (alone && (WORD.test(before) || (delim === "_" && WORD.test(all[at] ?? "")))) return null;
    // not across somebody's or something's name, nor out of code that's there already
    if (inside.some((s) => s.mention || s.marks?.includes("code"))) return null;
    const n = delim.length, words = sliceSpans(spans, from + n, at - n), length = spansText(words).length;
    const marked = words.every((s) => s.marks?.includes(mark)) ? words : toggleMark(words, 0, length, mark);
    return { spans: concatSpans(sliceSpans(spans, 0, from), marked, sliceSpans(spans, at)), at: from + length };
  }
  return null;
}

/** What was typed right after such a word doesn't take its formatting: `from` to `to` as plain as the line. */
export const plainFrom = (spans: readonly DocSpan[] | undefined, from: number, to: number): DocSpan[] =>
  concatSpans(sliceSpans(spans, 0, from), sliceSpans(spans, from, to).map((s) => (s.mention ? s : { text: s.text, ...(s.href ? { href: s.href } : {}) })), sliceSpans(spans, to));
