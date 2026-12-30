/* ============================================================
   KANBO CRM — Campaigns: merge fields. "{{first_name|there}}" is read by
   the CRM's own engine (crm/tokens.ts), so a preview, a check and the
   email that's sent agree; here is which fields there are, what's wrong
   with one, and how a person's value goes in without ever becoming
   anything but words.
   Pure.
   ============================================================ */
import { decodeHtml, escapeHtml } from "../crm/mailHtml.ts";
import { fillToken, listTokens, type TokenScope } from "../crm/tokens.ts";
import { fold } from "../crm/values.ts";
import type { ContactField, Person } from "./types.ts";

/** What everybody has. A workspace's own field never takes one of these names. */
export const PERSON_FIELDS: ContactField[] = [{ key: "first_name", label: "First name", type: "text" }, { key: "last_name", label: "Last name", type: "text" }, { key: "email", label: "Email", type: "text" }];
export const allFields = (own: readonly ContactField[]): ContactField[] => [...PERSON_FIELDS, ...(own ?? []).filter((f) => !PERSON_FIELDS.some((p) => p.key === f.key))];

/* ---------- finding them ---------- */
/** Not tokens.ts's own pattern: that one takes minutes over a page of spaces after "{{". A field is one line of 500 letters at most. */
const FIELD = /\{\{([^{}]{1,500})\}\}/g;
export interface Piece { /** null: ordinary words */ field: string | null; text: string; at: number }
/** A text cut into words and fields. Three braces, or an empty pair, aren't a field: they stay words, and the checks refuse them. */
export function pieces(s: string): Piece[] {
  const out: Piece[] = [];
  let at = 0;
  for (const m of s.matchAll(FIELD)) {
    const from = m.index!, to = from + m[0].length;
    if (s[from - 1] === "{" || s[to] === "}" || !m[1].replace(/\|[\s\S]*$/, "").trim()) continue;
    if (from > at) out.push({ field: null, text: s.slice(at, from), at });
    out.push({ field: tidy(m[1]), text: m[0], at: from });
    at = to;
  }
  if (at < s.length) out.push({ field: null, text: s.slice(at), at });
  return out;
}
/** "{{ first_name | there }}" and "{{first_name|there}}" are one field. */
function tidy(inside: string): string {
  const bar = inside.indexOf("|"), path = (bar < 0 ? inside : inside.slice(0, bar)).trim();
  return bar < 0 ? `{{${path}}}` : `{{${path}|${inside.slice(bar + 1).replace(/[\s\u00a0]+/g, " ").trim()}}}`;
}
/** The same field as it stands in HTML ("{{first_name|O&#39;Brien}}"), as it was meant. */
export const fromHtml = (field: string): string => tidy(decodeHtml(field).slice(2, -2).replace(/[{}]/g, ""));

/* ---------- filling them ---------- */
// deno-lint-ignore no-control-regex
const UNSEEN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;
/** One line of ordinary words, however it was typed or imported: nothing that hides, turns the text round, or starts a new line in a subject. */
export const oneLine = (s: unknown): string => (typeof s === "string" ? s : "").replace(/[\r\n\t\u2028\u2029]+/g, " ").replace(UNSEEN, "").replace(/ {2,}/g, " ").trim();
const LONGEST = 500, HALVES = /[\ud800-\udbff][\udc00-\udfff]|[\ud800-\udfff\u0000]/g;
/** Without half an emoji (cut in two, or written "&#xD83D;") or a zero character: neither the database nor Amazon takes a text with one in it. */
// deno-lint-ignore no-control-regex
export const sound = (s: string): string => s.replace(HALVES, (m) => (m.length > 1 ? m : ""));
/** People sign strangers up with an advert for a name ("Win £500 www.…"): a name with an address in it is no name. */
const ADVERT = /:\/\/|\bwww\.|\.[a-z]{2,}\//i;
const nameOf = (s: unknown): string => (typeof s === "string" && !ADVERT.test(s) ? s : "");

const NOBODY = { attrs: new Map(), objects: new Map(), record: () => undefined, me: null, currency: "GBP", memberName: () => undefined };
/** What the fields of one person's email are read from. */
export function scopeOf(p: Person, o: { now: Date; timeZone: string }): TokenScope {
  return { ctx: { ...NOBODY, now: o.now, tz: o.timeZone }, vars: { ...(p.attrs ?? {}), first_name: nameOf(p.firstName), last_name: nameOf(p.lastName), email: p.email ?? "" }, spoken: true };
}
/** One field's words for one person. `missing`: nothing there, and nothing to say instead. */
export function fillField(field: string, scope: TokenScope): { text: string; missing: boolean } {
  const words = (s: string) => sound(oneLine(s).slice(0, LONGEST));
  // (a value that's only spaces and hidden letters is an empty one: say the other words)
  const text = words(fillToken(field, scope).text) || words(listTokens(field)[0]?.fallback ?? "");
  return { text, missing: !text };
}
/** With nobody chosen: the words for when it's empty, or its name in brackets. */
export function emptyField(field: string, fields: readonly ContactField[]): string {
  const [t] = listTokens(field), path = t?.path.trim() ?? "";
  return t?.fallback ? oneLine(t.fallback) : `[${allFields(fields).find((f) => f.key === path)?.label ?? path}]`;
}

/* ---------- putting words where they go ---------- */
const brace = (s: string): string => s.replace(/\{/g, "&#123;").replace(/\}/g, "&#125;");
/** Words as HTML, in the text or inside quotes. A brace is written so that Amazon, which fills in {{…}}, never sees one of the author's or of a person's. */
export const asHtml = (s: string): string => brace(escapeHtml(s));
/** HTML's own words as they are, but for the braces. */
export const keepHtml = brace;
/** The same for a subject and for plain text, where there's no other way to write a brace. */
export const asText = (s: string): string => s.replace(/\{(?=\{)/g, "{ ").replace(/\}(?=\})/g, "} ");
/** Words with fields in them. A brace that touches a field would make three, which Amazon reads as something else. */
export function mergeText(s: string, field: (source: string) => string): string {
  const all = pieces(s);
  return all.map((p, i) => (p.field !== null ? field(p.field) : asText(p.text).replace(/^\}/, all[i - 1] ? " }" : "}").replace(/\{$/, all[i + 1] ? "{ " : "{"))).join("");
}
/** Plain words with fields in them, as HTML. */
export const mergeHtml = (s: string, field: (source: string) => string): string => pieces(s).map((p) => (p.field !== null ? field(p.field) : asHtml(p.text))).join("");
/** The same for words that are HTML already ("Oak &amp; Ash {{first_name}}"). */
export const mergeInHtml = (s: string, field: (source: string) => string): string => pieces(s).map((p) => (p.field !== null ? field(fromHtml(p.field)) : keepHtml(p.text))).join("");

/* ---------- what's wrong with them ---------- */
/** How other tools write a field. */
const OTHERS = /\*\|[^|*\r\n]{1,80}\|\*|\{\{\{[^{}\r\n]{1,200}\}\}\}|\{%[^%\r\n]{1,200}%\}|%%[^%\r\n]{1,80}%%|\[\[[^[\]\r\n]{1,80}\]\]|<%[^%\r\n]{1,200}%>|\{\$[a-z_][^{}\r\n]{0,60}\}|\$\{[^{}\r\n]{1,80}\}|\{[a-z][\w .]{1,60}\}|%[A-Z][A-Z0-9_:-]{2,40}%|&lt;%[^%\r\n]{1,200}%&gt;/gi;
const CAPS = /^%[A-Z][A-Z0-9_:-]{2,40}%$/;
/** How other tools show one thing to some people and another to the rest. */
const LOGIC = /^(?:\{\{\{?\s*(?:[#/^]|else\b)|\{%-?\s*(?:if|else|elsif|elif|endif|unless|endunless|for|endfor|case|when|endcase|assign|set|with|endwith|comment|endcomment)\b|\*\|(?:IF|ELSE|END|IFNOT|INTERESTED)\b|%%\[)/i;
const plain = (s: string): string => fold(s).replace(/[^a-z0-9]+/g, "");
const SAME: Record<string, string> = { fname: "first_name", first: "first_name", firstname: "first_name", givenname: "first_name", forename: "first_name", persfirstname: "first_name", lname: "last_name", last: "last_name", lastname: "last_name", surname: "last_name", familyname: "last_name", perslastname: "last_name", email: "email", emailaddress: "email", emailaddr: "email" };
/** Whose name it is: "contact.first_name" is theirs, "sender.first_name" isn't. */
const THEIRS = /^(?:contact|subscriber|person|user|customer|member|recipient|profile|lead|to|data|personali[sz]ation|attributes?|properties|fields?|custom_?attributes?|vars?|merge|pers)$/i;
/** The field somebody meant by "firstName", "contact.city" or "FNAME": one of ours, or null. */
export function meantField(name: string, own: readonly ContactField[]): string | null {
  const parts = name.trim().replace(/^\$/, "").split("."), p = plain(parts.pop() ?? "");
  if (!p || p.length > 60 || !parts.every((x) => THEIRS.test(x.trim()))) return null;
  return allFields(own).find((f) => plain(f.key) === p || plain(f.label) === p)?.key ?? (Object.prototype.hasOwnProperty.call(SAME, p) ? SAME[p] : null);
}
/** The same, to suggest it: whoever wrote "{$name}" most likely wants the first one. */
const likelyField = (name: string, own: readonly ContactField[]): string | null => meantField(name, own) ?? (/^(?:contact|customer|subscriber|person|user|member|recipient)?[._\s]?(?:full|your)?[._\s]?name$/i.test(name.trim()) ? "first_name" : null);
/** Somebody's own words, short enough to quote back to them. */
export const cut = (s: string, n = 60): string => (s.length > n ? `${sound(s.slice(0, n - 1)).trimEnd()}…` : s);
/** What to type for a field, with something to say when it's empty. */
const example = (key: string): string => `{{${key}${key === "email" ? "" : key === "first_name" ? "|there" : "|your words"}}}`;
export interface FieldTrouble {
  /** "blank": it's one of ours, with nothing to say when it's empty. "logic": it isn't a field, it's a rule */ kind: "unknown" | "blank" | "foreign" | "braces" | "logic";
  /** as it's written */ what: string; at: number;
  /** a whole sentence, with what to do. `shown`: another way to name it, in its own quotes */ say(shown?: string): string;
}
/** Everything wrong with the fields in some words. `html`: they're HTML, so "&amp;" is "&". `code`: somebody typed them as code, so say what to type; else they came from a menu, and are pressed to change them. */
export function fieldTrouble(s: string, own: readonly ContactField[], o: { html?: boolean; code?: boolean } = {}): FieldTrouble[] {
  const out: FieldTrouble[] = [], known = allFields(own), words = (x: string) => oneLine(o.html ? decodeHtml(x) : x), quoted = (x: string) => `“${cut(x)}”`;
  const label = (key: string) => quoted(known.find((f) => f.key === key)?.label ?? key);
  const instead = (key: string | null, what: string, none: string) => (!key ? (/year|\bnow\b/i.test(what) ? "Write the year itself." : none) : o.code ? `Write ${example(key)} instead.` : `Take it out, and choose ${label(key)} from the menu.`);
  // (an if comes with its end, and saying it of both is no help. In code each has its line)
  const logic = (what: string, at: number) => (!o.code && out.some((t) => t.kind === "logic")) || out.push({ kind: "logic", what, at, say: (shown = quoted(what)) => `${shown} is how another tool decides who sees what, and nothing here does that. Keep the words that suit everybody, and take the rest of it out.` });
  for (const p of pieces(s)) {
    if (p.field !== null && LOGIC.test(p.text)) { logic(words(p.text), p.at); continue; }
    if (p.field !== null) {
      const source = o.html ? fromHtml(p.field) : p.field, [t] = listTokens(source), path = t?.path.trim() ?? "", f = known.find((x) => x.key === path), what = words(p.text);
      if (!f) { const meant = likelyField(path, own); out.push({ kind: "unknown", what, at: p.at, say: (shown = quoted(what)) => `${shown} isn’t one of your fields. ${instead(meant, path, o.code ? "Take it out." : "Take it out, or choose one from the menu.")}` }); }
      else if (t.fallback === null && f.key !== "email") out.push({ kind: "blank", what, at: p.at, say: (shown = o.code ? quoted(what) : label(f.key)) => `${shown} leaves a gap for anybody who hasn’t got one. ${o.code ? `Say what to write instead, as in ${example(f.key)}.` : "Press it, and say what to write instead."}` });
      continue;
    }
    // (what's another tool's is blanked out, so its braces aren't complained about as well)
    const rest = p.text.replace(OTHERS, (all, at: number) => {
      // the pattern reads small letters too, and "5%off%" isn't a field; nor are "{Jerry}" and a part of "{{first_name}"
      if (/^%[^%]/.test(all) ? !CAPS.test(all) : /^\{[a-z]/i.test(all) && (p.text[at - 1] === "{" || p.text[at + all.length] === "}" || !(/^\{[a-z][a-z0-9]*(?:_[a-z0-9]+)+\}$/i.test(all) || likelyField(all.slice(1, -1), own)))) return all;
      const what = words(all);
      if (LOGIC.test(all)) logic(what, p.at + at);
      else {
        const meant = likelyField(all.replace(/^(?:&lt;%|[^a-z0-9]+)|(?:%&gt;|[^a-z0-9]+)$/gi, "").replace(/\|.*$/, ""), own);
        out.push({ kind: "foreign", what, at: p.at + at, say: (shown = quoted(what)) => `${shown} is how another tool writes a field, and people would see it just like that. ${instead(meant, what, "Take it out.")}` });
      }
      return " ".repeat(all.length);
    });
    const open = /\{\{|\}\}/.exec(rest);
    if (open) {
      // (somebody who wrote it in the designer has never seen its tags)
      const near = p.text.slice(Math.max(0, open.index - 20), open.index + 30), what = words(o.html && !o.code ? near.replace(/^[^<>]*>|<[^>]*>?/g, " ") : near), three = /^[^]?(?:\{\{\{|\}\}\}|\{\{[^{}]{0,500}\}\}\})/.test(s.slice(Math.max(0, p.at + open.index - 1), p.at + open.index + 510));
      out.push({ kind: "braces", what, at: p.at + open.index, say: (shown = quoted(what)) => (three ? `There are three braces by ${shown}. A field has two on each side, as in {{first_name|there}}.` : `There’s a field that isn’t finished by ${shown}. ${o.code ? "It should look like {{first_name|there}}." : "Take it out, and choose it from the menu again."}`) });
    }
  }
  return out;
}
const SPACES = /\[(?:(?:your|insert|add|enter|put|type|choose)\b[^[\]\r\n]{0,40}|(?:(?:first|last|full|company|brand|event|product|customer|start|end)[ _-]?)?(?:name|date|day|time|place|venue|address|city|link|url|title|headline|text|image|picture|photo|price|discount|code|offer|amount|number)(?: here| goes here)?)\]/i;
/** A space somebody meant to fill in, or have filled in for them: "[Name]", "[insert date]". Null: none. `code`: they typed it as code. */
export function leftOpen(s: string, own: readonly ContactField[], code = false): string | null {
  const all = SPACES.exec(s)?.[0], key = all && likelyField(all.slice(1, -1), own), label = key && allFields(own).find((f) => f.key === key)?.label;
  return !all ? null : `“${all}” looks like a space that’s still to be filled in, and people would see it just like that. ${label ? `For each person’s own, ${code ? `write ${example(key)}` : `choose “${label}” from the menu`}.` : "Write what goes there, or take it out."}`;
}
