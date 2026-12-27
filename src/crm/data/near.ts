/* ============================================================
   KANBO CRM: names a slip or two from what was typed. A slip is a letter
   missing, added or wrong, or two swapped: "castelford" is one from
   Castleford. One is forgiven from four letters, two from eight; shorter
   words have to be right. The database answers by the same rule (crm_slips
   and crm_search's p_near, 0062): this is the sample data's, and what keeps
   the last answer's names up while the next one is on its way.
   ============================================================ */
import { fold } from "../../../supabase/functions/_shared/crm/values";

const MARKS = /[\s\-_/&@()[\],.;:|"'’]+/;
export const nameWords = (s: string): string[] => fold(s).split(MARKS).filter(Boolean);
const forgiven = (n: number): number => (n < 4 ? 0 : n < 8 ? 1 : 2);

/** How many slips from what was typed to this word, or from five letters to the beginning of it. Null when it's more than are forgiven. */
export function slips(typed: string, word: string): number | null {
  const n = typed.length, most = forgiven(n);
  if (n < 4) return word.startsWith(typed) ? 0 : null;
  if (word.length < n - most || (n < 5 && word.length > n + most)) return null;
  const m = Math.min(word.length, n + most);
  let older: number[] = [], old = Array.from({ length: m + 1 }, (_, j) => j);
  for (let i = 1; i <= n; i++) {
    const now = [i];
    for (let j = 1; j <= m; j++) {
      now[j] = Math.min(old[j] + 1, now[j - 1] + 1, old[j - 1] + (typed[i - 1] === word[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && typed[i - 1] === word[j - 2] && typed[i - 2] === word[j - 1]) now[j] = Math.min(now[j], older[j - 2] + 1);
    }
    if (Math.min(...now) > most) return null;
    older = old; old = now;
  }
  const best = n < 5 ? old[m] : Math.min(...old);
  return best <= most ? best : null;
}

const said = (s: string): string => fold(s).replace(/\s*&\s*/g, " and ").replace(/\s+/g, " ").trim();
/** Where in a name what was typed is, best first: 0 all of it, 1 how it starts, 2 how a word in it starts, 3 anywhere, 4 every word starts one in it,
 *  5 every word is somewhere in it, 6 it isn't (an email address or a website found it). "&" is "and". crm_search (0062) puts them in the same order. */
export function nameRank(name: string, typed: string): number {
  const n = said(name), q = said(typed), words = q.split(" "), address = n.includes("@");
  if (!q || n === q) return q ? 0 : 6;
  if (n.startsWith(q)) return 1;
  if (` ${n}`.includes(` ${q}`)) return 2;
  if (n.includes(q)) return address ? 6 : 3;
  if (words.every((w) => ` ${n} `.includes(w === "and" ? " and " : ` ${w}`))) return 4;
  return !address && words.every((w) => n.includes(w)) ? 5 : 6;
}

/** How far a name is from what was typed, closest first; the first letter is the one people get right. Null when it isn't near, or is there exactly (which the search itself finds). */
export function nearness(name: string, typed: string): number | null {
  const all = fold(name), words = [...new Set(nameWords(typed))], parts = nameWords(name);
  if (!words.some((w) => w.length >= 4) || words.every((w) => all.includes(w))) return null;
  let far = 0;
  for (const w of words) {
    const best = Math.min(...parts.map((p) => { const s = slips(w, p); return s === null ? Infinity : s * 2 + (w[0] === p[0] ? 0 : 1); }));
    if (best === Infinity) return null;
    far += best;
  }
  return far;
}
