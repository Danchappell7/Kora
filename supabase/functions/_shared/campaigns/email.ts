/* ============================================================
   KANBO CRM — Campaigns: from a design (or pasted HTML) to the email.
   The preview, the test email, the demo and the sending all use this, so
   what's looked at is what's sent. The drawing is render.ts, the fields
   fields.ts, pasted HTML clean.ts, and what's wrong with it checks.ts.
   Pure.
   ============================================================ */
import { escapeHtml } from "../crm/mailHtml.ts";
import { asHtml, asText, emptyField, fillField, mergeText, oneLine, scopeOf, sound } from "./fields.ts";
import { type Beside, drawBlock, drawEmail } from "./render.ts";
import type { Block, BrandLook, ContactField, Content, Frozen, Person } from "./types.ts";

export { checkContent } from "./checks.ts";
export { cleanEmailHtml } from "./clean.ts";
export { type Beside, spaceOf } from "./render.ts";

export interface EmailIn { content: Content; look: BrandLook; fields: ContactField[] }
/** Where something is in a list, put there if it wasn't. */
const place = (list: string[], x: string): number => { const n = list.indexOf(x); return n < 0 ? list.push(x) - 1 : n; };

/** The email as one person would see it, for the preview: its links go to the real addresses and nothing is counted ("Unsubscribe" goes nowhere). `person` null: a field shows the words to use when it's empty, else its label in brackets.
 *  A design's blocks carry data-block="<id>", so a click in the preview can find its block. */
export function previewEmail(i: EmailIn, person: Person | null, o: { now?: Date; timeZone?: string } = {}): { subject: string; preview: string; html: string; text: string } {
  const scope = person && scopeOf(person, { now: o.now ?? new Date(), timeZone: o.timeZone ?? "Europe/London" });
  const say = (field: string) => (scope ? fillField(field, scope).text : emptyField(field, i.fields)), line = (s: string) => mergeText(oneLine(s ?? ""), (f) => asText(say(f)));
  // (its fields go in as they do when it's sent: after it's drawn)
  const slots: string[] = [], { html, text } = drawEmail({ content: i.content, look: i.look, h: (f) => `{{h${place(slots, f)}}}`, to: (url) => url, leave: "#", pixel: null, mark: true });
  const words = slots.map(say), fill = (s: string, as: (s: string) => string) => s.replace(/\{\{h(\d+)\}\}/g, (_m, n: string) => as(words[Number(n)] ?? ""));
  return { subject: line(i.content.subject), preview: line(i.content.preview), html: fill(html, asHtml), text: fill(text, asText) };
}
/** One block as it will look, to draw on the designer's page: inline styles only, its words cleaned, nothing that can run or be pressed. Fields stay as they're written. `width` in px (600 when missing; under 480 it's drawn as on a phone).
 *  `beside`: what's above and below it, null for the edge of the email. Its own space depends on that, so say it and the page looks like the email. */
export function blockHtml(b: Block, look: BrandLook, width = 600, beside?: Beside): string {
  return drawBlock(b, { look, h: (f) => asHtml(f), to: (url) => url, canvas: true }, width, beside);
}

const CLICK = (host: string, n: number | string) => `https://${host}/e/c/{{k}}/${n}`;
/** An address with where the click came from added, before any "#". What it says already stays. */
export function withUtm(url: string, utm: { source: string; medium: string; campaign: string } | null): string {
  if (!utm || !/^https?:/i.test(url)) return url;
  const hash = url.indexOf("#"), page = hash < 0 ? url : url.slice(0, hash), said = page.slice(page.indexOf("?") + 1);
  const add = (["source", "medium", "campaign"] as const).filter((k) => utm[k]?.trim() && !(page.includes("?") && new RegExp(`(?:^|[&;])utm_${k}=`, "i").test(said))).map((k) => `utm_${k}=${encodeURIComponent(utm[k].trim())}`).join("&");
  return add ? `${page}${!page.includes("?") ? "?" : /[?&]$/.test(page) ? "" : "&"}${add}${hash < 0 ? "" : url.slice(hash)}` : url;
}
/** A token, and a person's words, are longer than the marks that stand for them. */
const TOKEN_LENGTH = 40, WORDS_LENGTH = 24;
export const bytesOf = (s: string): number => new TextEncoder().encode(s).length;
/** What's kept when a campaign is scheduled, and its links: links[0] is number 1. `bytes`: how big the HTML is once it's filled in. */
export function freezeEmail(i: EmailIn & { from: string; replyTo: string | null; linkHost: string; opens: boolean; utm: { source: string; medium: string; campaign: string } | null }): { frozen: Frozen; links: string[]; bytes: number } {
  const slots: string[] = [], links: string[] = [];
  const to = (url: string) => (/^https?:/i.test(url) ? CLICK(i.linkHost, place(links, sound(withUtm(url, i.utm))) + 1) : url);
  const subject = mergeText(oneLine(i.content.subject), (f) => `{{t${place(slots, f)}}}`);
  const drawn = drawEmail({ content: i.content, look: i.look, h: (f) => `{{h${place(slots, f)}}}`, to, leave: `https://${i.linkHost}/e/u/{{k}}`, pixel: i.opens ? `https://${i.linkHost}/e/o/{{k}}.gif` : null });
  const html = sound(drawn.html), text = sound(drawn.text).replace(/\{\{h(\d+)\}\}/g, "{{t$1}}");
  const frozen: Frozen = { from: sound(oneLine(i.from)), replyTo: i.replyTo, subject: sound(subject), html, text, slots: slots.map(sound), linkHost: i.linkHost, opens: i.opens };
  return { frozen, links, bytes: bytesOf(html.replace(/\{\{k\}\}/g, "k".repeat(TOKEN_LENGTH)).replace(/\{\{h\d+\}\}/g, "w".repeat(WORDS_LENGTH))) };
}
/** One person's values for a frozen email: every {{h0}}, {{t0}} … and {{k}}, always all of them. */
export function valuesFor(frozen: Pick<Frozen, "slots">, person: Person, token: string, o: { now: Date; timeZone: string }): Record<string, string> {
  const scope = scopeOf(person, o), out: Record<string, string> = { k: token };
  frozen.slots.forEach((slot, i) => { const said = fillField(slot, scope).text; out[`h${i}`] = asHtml(said); out[`t${i}`] = asText(said); });
  return out;
}
/** The email filled in, as Amazon fills it: for test emails, the demo and the tests. */
export function fillFrozen(frozen: Frozen, values: Record<string, string>): { subject: string; html: string; text: string } {
  const fill = (s: string) => s.replace(/\{\{(h\d+|t\d+|k)\}\}/g, (all, key: string) => (Object.prototype.hasOwnProperty.call(values, key) ? values[key] : all));
  return { subject: fill(frozen.subject), html: fill(frozen.html), text: fill(frozen.text) };
}
/** The same email for somebody who said not to be counted: links go straight to their pages, and there's no open picture. "Unsubscribe" stays theirs. */
export function untracked(frozen: Frozen, links: readonly string[]): Frozen {
  const click = new RegExp(CLICK(frozen.linkHost, "(\\d+)").replace(/[.{}/]/g, "\\$&"), "g"), pixel = new RegExp(`<img src="https://${frozen.linkHost.replace(/[.]/g, "\\.")}/e/o/\\{\\{k\\}\\}\\.gif"[^>]*>`, "g");
  const straight = (s: string, as: (url: string) => string) => s.replace(click, (all, n: string) => (links[Number(n) - 1] === undefined ? all : as(links[Number(n) - 1])));
  return { ...frozen, html: straight(frozen.html, escapeHtml).replace(pixel, ""), text: straight(frozen.text, (url) => url), opens: false };
}
