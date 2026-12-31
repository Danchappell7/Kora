/* A few words nobody may write to a colleague here: slurs that mean nothing else. A comment with one in it isn't sent;
   what was typed stays in the box. Everything short of that is for people to judge, which is what Report is for.

   Kept as fingerprints, so this file isn't a page of slurs. (Another word: run print() on it, in small letters.) */
import { safety } from "./safety";

export const print = (s: string): string => {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
};

/** never, also with an s or z at the end */
const ALWAYS = new Set(["29krqq48gq9", "2an9oh2fhrj", "fczestqpo1", "1xrcwerfzyj", "20pqn2ul52w", "nfbfdvsr9d", "yu7ia21spl", "16xmqfxze3k", "g68s6r4hz6", "odwcrgc5sr", "1ntllclsdhj", "tke2fk5yjv", "z8e4cdlrtk", "1i59lhb4cz0"]);
/** somebody can be called this: only when it isn't written like a name */
const NOT_A_NAME = new Set(["29io4u9y554"]);
/** only just so: the plural of the first is a dish; one of the others is an ordinary word in Swahili, and both are names, but not in the plural */
const JUST_SO = new Set(["1stcheg892i", "1tiejo7900f", "j7897ce66g"]);

const LETTER: Record<string, string> = { "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "@": "a", $: "s", "!": "i" };

/** Is one of them in it? Whole words only, whatever the accents, digits for letters and letters drawn out. */
export function hasSlur(text: string): boolean {
  const said = text.replace(/\S+@\S+\.\S+|\bhttps?:\/\/\S+/gi, " ");           // (an address or a link isn't something said)
  for (const [found] of said.normalize("NFKD").replace(/\p{M}/gu, "").matchAll(/[\p{L}\d@$!]+/gu)) {
    const word = found.replace(/^[@!]+|!+$/g, "");                          // (@somebody, and so there!)
    if (!/\p{L}/u.test(word)) continue;
    const w = word.toLowerCase().replace(/[013457@$!]/g, (c) => LETTER[c]!).replace(/(.)\1{2,}/g, "$1$1");
    const p = print(w), one = /[sz]$/.test(w) ? print(w.slice(0, -1)) : "";
    if (ALWAYS.has(p) || ALWAYS.has(one) || JUST_SO.has(p)) return true;
    if ((NOT_A_NAME.has(p) || NOT_A_NAME.has(one)) && !/^\p{Lu}\p{Ll}/u.test(word)) return true;
  }
  return false;
}

export const NOT_ALLOWED = "There's a word in that we don't allow in Kanbo. Change it, then send it again.";
/** May this be sent? (Until 0064 has run, along with Report and Block, everything may.) */
export const mayBeSaid = (text: string): boolean => !safety().on || !hasSlur(text);
