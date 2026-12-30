/* ============================================================
   KANBO CRM — the email addresses in what somebody typed or pasted,
   however it was written ("Ann <ann.o'neill@acme.example>", a column,
   a sentence). It's how people are taken off an email list by hand, so
   a piece read as some other address stops the wrong person.
   ============================================================ */
import { parseEmail } from "../../../supabase/functions/_shared/crm/values";

/** What email itself is written in. A name in other letters is a real address too, but not one a campaign can be sent to. */
// eslint-disable-next-line no-control-regex
const PLAIN = /^[\x00-\x7f]+$/, LETTERS = /^[\p{L}\p{M}\p{N}\x00-\x7f]+$/u;

/** `good`: the addresses, as they're kept. `bad`: every other piece with an @ in it, with the word it was cut off from, to be shown and put right.
 *  (An apostrophe is part of an address: cut there, O'Neill's would be somebody else's.) `plain`: only the ones a campaign can go to are good. */
export function addressesIn(text: string, plain = false): { good: string[]; bad: string[] } {
  const all = text.replace(/[‘’]/g, "'").split(/[\s,;:<>()[\]{}|"“”]+/), good = new Set<string>(), bad = new Set<string>(), word = (x = "") => (x.includes("@") ? "" : x);
  all.forEach((x, i) => {
    if (!x.includes("@")) return;
    const a = parseEmail(x.replace(/[.!?…]+$/, ""));
    if (a && (plain ? PLAIN : LETTERS).test(a.email)) good.add(a.email);
    else bad.add([x.startsWith("@") ? word(all[i - 1]) : "", x, x.endsWith("@") ? word(all[i + 1]) : ""].filter(Boolean).join(" "));
  });
  return { good: [...good], bad: [...bad] };
}
