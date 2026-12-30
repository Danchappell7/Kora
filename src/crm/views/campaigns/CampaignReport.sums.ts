/* The sums and words of a campaign's report that are its own: the hours as a chart, who did what, addresses made readable, what to do next. Pure. */
import type { Brand, Campaign, Report, ReportPerson, ReportWhat, Totals } from "../../../../supabase/functions/_shared/campaigns/types";
import { num, people, percent, rates } from "../../../../supabase/functions/_shared/campaigns/words";
import { formatDateTime, localDay, localTime } from "../../../../supabase/functions/_shared/crm/time";
import { dayText } from "../../kit/atoms";
import type { CardResult } from "../reports/chartMath";
import { asRead } from "./campaignModel";

export const MINUTE = 60_000, HOUR = 3_600_000, DAY = 24 * HOUR;
/** Mail services go on trying a full or busy mailbox for up to 14 hours before they say no. */
const STILL_TRYING = 14 * HOUR;
/** the same limits the sending stops at: addresses that don't work and mail that's refused (a full mailbox isn't either), and reports of spam */
const TOO_MANY_BOUNCES = 0.02, TOO_MANY_REPORTS = 0.001;
const tooManyBounces = (t: Totals): boolean => t.dead + t.refused >= 20 && t.sent > 0 && (t.dead + t.refused) / t.sent > TOO_MANY_BOUNCES;
const tooManyReports = (t: Totals): boolean => t.complained >= 5 && (rates(t).complained ?? 0) > TOO_MANY_REPORTS;

export interface Figure { key: "delivered" | "opened" | "clicked" | "unsubscribed" | "bounced" | "complained"; label: string; /** what it's called on its own, for a screen reader */ value: string; /** "3,026 of 49,610" */ of: string; bad?: boolean }
export function figures(t: Totals, brand: Pick<Brand, "openTracking"> | null): Figure[] {
  const r = rates(t), left = Math.max(0, t.sent - t.held), bounced = t.dead + t.refused + t.soft;
  const of = (n: number, all: number, none: string) => (all > 0 ? `${num(n)} of ${num(all)}` : none);
  const share = (key: Figure["key"], label: string, n: number, part: number | null): Figure => ({ key, label, value: percent(part), of: of(n, r.delivered, "Nobody has got it yet") });
  const uncounted = brand?.openTracking === false && !t.opened;
  return [
    { key: "delivered", label: "Delivered", value: num(r.delivered), of: t.sent > 0 ? `of ${num(t.sent)} sent` : "None sent yet" },
    uncounted ? { key: "opened", label: "Opened", value: "–", of: "This brand doesn’t count opens" } : share("opened", "Opened", t.opened, r.opened),
    share("clicked", "Clicked", t.clicked, r.clicked),
    share("unsubscribed", "Unsubscribed", t.unsubscribed, r.unsubscribed),
    { key: "bounced", label: "Bounced", value: percent(r.bounced), of: of(bounced, left, "None sent yet"), bad: tooManyBounces(t) },
    { ...share("complained", "Reported as spam", t.complained, r.complained), bad: tooManyReports(t) },
  ];
}

/** Where it is, in one line above the figures: when it went, to how many, and what it said on the outside. */
export function whereItIs(c: Campaign, t: Totals, tz: string, now: Date): string {
  const left = t.queued + t.sending, when = c.startedAt ? formatDateTime(c.startedAt, tz) : "", waits = c.status === "sending" && left > 0 && c.waitUntil && Date.parse(c.waitUntil) > now.getTime() ? c.waitUntil : null;
  // (a file taken back, or a list that's changed since: whoever pressed Send thinks it went to all of them)
  const fewer = c.expected !== null && c.expected - t.people >= 10 && t.people < c.expected * 0.8 ? ` It was for ${people(c.expected)} when it was scheduled, and ${num(t.people)} of them could still get it when it left.` : "";
  const said = asRead(c.subject), subject = said ? ` The subject was “${said}”.` : "";
  if (waits && c.stopAt && Date.parse(waits) >= Date.parse(c.stopAt)) return `Today’s limit is used up, and it was only to go out until ${formatDateTime(c.stopAt, tz)}: ${num(t.sent)} sent, and the other ${num(left)} won’t get it.${fewer}`;
  if (waits) return `Today’s limit is used up: ${num(t.sent)} sent, ${num(left)} to go. It goes on by itself on ${formatDateTime(waits, tz)}.${fewer}`;
  if (c.status === "sending" && left > 0) return `Still going out: ${num(t.sent)} sent, ${num(left)} to go. These figures keep up by themselves.${fewer}`;
  if (c.status === "paused") return `It’s paused: ${num(t.sent)} sent, ${num(left)} still to go.${fewer}`;
  if (c.status === "cancelled") return `It was stopped after ${people(t.sent)}.${subject}${fewer}`;
  // (a day's limit, or somebody's pause, can spread one over days)
  const until = c.startedAt && c.finishedAt && localDay(Date.parse(c.startedAt), tz) !== localDay(Date.parse(c.finishedAt), tz) ? formatDateTime(c.finishedAt, tz) : "";
  return `Sent ${until ? `from ${when} until ${until},` : `on ${when}`} to ${people(t.sent)}.${subject}${fewer}`;
}

/** What has to be known to read the figures, only where it's true of these. */
export function aboutFigures(r: Report, brand: Pick<Brand, "openTracking"> | null, now: Date): string[] {
  const t = r.totals, c = r.campaign, out: string[] = [];
  if (t.sent && !(brand?.openTracking === false && !t.opened)) out.push("Opens are an estimate: some mail apps open every email by themselves, and some never say. Go by clicks.");
  if (t.sent) out.push("Spam reports are only those that mail services tell us about, and Gmail doesn’t.");
  const late = c.finishedAt ? now.getTime() - Date.parse(c.finishedAt) < STILL_TRYING : c.status === "sending" || c.status === "paused";
  if (t.sent && late) out.push("Delivered can still go down a little: a mail service may take 14 hours to say it couldn’t.");
  if (t.held) out.push(`${people(t.held)} ${t.held === 1 ? "is" : "are"} left out of the bounces: an earlier email to them came back or was reported as spam, so this one never left.`);
  if (t.unsure) out.push(`For ${people(t.unsure)} we never heard whether it went, so we didn’t risk sending it twice.`);
  if (t.failed) out.push(`${num(t.failed)} ${t.failed === 1 ? "email" : "emails"} couldn’t be sent at all.`);
  return out;
}

/* ------------------------------ the first 48 hours ------------------------------ */
/** Under this many people in the busiest hour, or this few hours, a line says nothing: the hours are listed instead. */
const ENOUGH_FOR_A_LINE = 8, HOURS_FOR_A_LINE = 3;
export interface Hours { data: CardResult; /** there's enough of it to draw */ line: boolean; /** the hours in which something happened, first one first */ some: { key: string; label: string; opened: number; clicked: number }[] }
/** Every hour from the start, the empty ones too, up to now: a gap would make a quiet night look like a busy one. */
export function hoursOf(r: Report, tz: string, now: Date, opens: boolean): Hours {
  const start = Date.parse(r.campaign.startedAt ?? r.hours[0]?.at ?? "");
  const n = Number.isNaN(start) ? 0 : Math.max(1, Math.min(48, Math.ceil((now.getTime() - start) / HOUR)));
  const slot = Array.from({ length: n }, () => ({ opened: 0, clicked: 0 }));
  for (const h of r.hours) { const i = Math.floor((Date.parse(h.at) - start) / HOUR); if (slot[i]) { slot[i]!.opened += h.opened; slot[i]!.clicked += h.clicked; } }
  const at = (i: number) => new Date(start + i * HOUR).toISOString(), clock = (iso: string) => localTime(iso, tz).slice(0, 5);
  const going = n > 0 && now.getTime() < start + n * HOUR;
  const categories = slot.map((_, i) => ({
    key: at(i), short: `${dayText(at(i), tz, { weekday: "short" })} ${clock(at(i))}`,
    label: `${dayText(at(i), tz, { weekday: "short", day: "numeric", month: "short" })}, ${clock(at(i))} ${going && i === n - 1 ? "until now" : `to ${clock(at(i + 1))}`}`,
  }));
  const segments = [...(opens ? [{ key: "opened", label: "Opened it" }] : []), { key: "clicked", label: "Clicked" }];
  const values = segments.map((s) => slot.map((h) => (s.key === "opened" ? h.opened : h.clicked)));
  return {
    line: n >= HOURS_FOR_A_LINE && Math.max(0, ...values.flat()) >= ENOUGH_FOR_A_LINE, some: slot.flatMap((h, i) => (h.opened || h.clicked ? [{ key: categories[i]!.key, label: categories[i]!.label, ...h }] : [])),
    // not `additive`: somebody who opened and clicked is one person, so the two never make a total
    data: { kind: "series", categories, segments, values, recordIds: values.map((v) => v.map(() => [])), total: null, previous: null, format: { type: "number" }, additive: false, incompleteLast: going },
  };
}

/* ------------------------------ links ------------------------------ */
/** An address as a person would say it: no scheme, no www, none of the tags put on it for counting. */
export function plainAddress(url: string): string {
  if (/^mailto:/i.test(url)) return decode(url.slice(7).split("?")[0]!);
  if (/^tel:/i.test(url)) return decode(url.slice(4));
  try {
    const u = new URL(url);
    for (const k of [...u.searchParams.keys()]) if (/^utm_/i.test(k)) u.searchParams.delete(k);
    const q = u.searchParams.toString();
    return decode(`${u.host.replace(/^www\./, "")}${u.pathname.replace(/\/$/, "")}${q ? `?${q}` : ""}${u.hash}`);
  } catch { return url; }
}
const decode = (s: string): string => { try { return decodeURIComponent(s); } catch { return s; } };
/** Only what a link in an email can be: anything else is shown, never linked. */
export const canOpen = (url: string): boolean => /^(https?:\/\/|mailto:|tel:)/i.test(url);

/* ------------------------------ who did what ------------------------------ */
export interface Group { what: ReportWhat; label: string; /** null: the totals don't say */ n: number | null; /** in the middle of a sentence and in a file's name: "who clicked" */ who: string; /** shown even at nobody */ always?: boolean; /** what the last column says */ detail?: string }
export function groups(t: Totals, opens: boolean, links: boolean): Group[] {
  const all = ([
    { what: "clicked", label: "Clicked", n: t.clicked, who: "who clicked", always: links, detail: "What they pressed" },
    ...(links ? [{ what: "not_clicked", label: "Didn’t click", n: null, who: "who didn’t click", always: true } as const] : []),
    { what: "opened", label: "Opened it", n: t.opened, who: "who opened it", always: opens },
    ...(opens ? [{ what: "not_opened", label: "Didn’t open it", n: null, who: "who didn’t open it", always: true } as const] : []),
    { what: "unsubscribed", label: "Unsubscribed", n: t.unsubscribed, who: "who unsubscribed", always: true },
    { what: "bounced", label: "Didn’t arrive", n: t.dead + t.refused + t.soft + t.held, who: "it didn’t reach", always: true, detail: "Why" },
    { what: "complained", label: "Reported as spam", n: t.complained, who: "who reported it as spam" },
    { what: "failed", label: "Couldn’t be sent", n: t.failed, who: "it couldn’t be sent to", detail: "Why" },
    { what: "unsure", label: "Not sure", n: t.unsure, who: "we’re not sure about", detail: "Why" },
    { what: "skipped", label: "Left out on the way", n: t.skipped, who: "left out on the way", detail: "Why" },
    { what: "sent", label: "Everybody it went to", n: t.sent, who: "it went to", always: true },
  ] satisfies Group[] as Group[]), some = all.filter((g) => (g.n ?? 0) > 0);
  // nobody has had it, but some were left out: only those, not a row of noughts
  return !t.sent && some.length ? some : all.filter((g) => g.always || some.includes(g));
}
/** Codes the sending writes down, and Amazon's own word for a bounce, which sns.ts puts before what the other mail service said. */
const CODES = new Map(Object.entries({
  no_answer: "No answer came back, so we can’t tell", too_late: "It had to stop before their turn", cancelled: "It was stopped before their turn", unsubscribed: "They unsubscribed first",
  never_agreed: "They hadn’t agreed any more", bounced: "Their address had stopped working", complained: "They had reported an earlier email as spam", blocked: "They’re never to be emailed", moved: "They’d changed their address", gone: "They’d been removed",
  NoEmail: "There’s no such address", Suppressed: "This address hasn’t worked for other senders either", OnTenantSuppressionList: "An earlier email came back or was reported as spam, so this one wasn’t sent", OnAccountSuppressionList: "An earlier email came back or was reported as spam, so this one wasn’t sent",
  EmailValidationSuppressed: "It doesn’t look like an address that works, so it wasn’t sent", MailboxFull: "Their mailbox is full", MessageTooLarge: "It’s bigger than their mail service takes", ContentRejected: "Their mail service didn’t like what’s in it",
  AttachmentRejected: "Their mail service didn’t like what’s in it", CustomTimeoutExceeded: "Their mail service didn’t answer in time", General: "Their mail service didn’t take it", Undetermined: "Their mail service didn’t take it",
  RENDER: "Their details wouldn’t go into the email", Attribute: "Their details wouldn’t go into the email", "Bad content": "The sending service found something in it that it won’t send",
  INVALID_PARAMETER: "The sending service wouldn’t take this address", FAILED: "The sending service couldn’t send it", TRANSIENT_FAILURE: "It was tried three times, and the sending service couldn’t send it", MESSAGE_REJECTED: "The sending service wouldn’t take it", BAD_REQUEST: "The sending service wouldn’t take it",
}));
/** `own`: what the other side said itself, for whoever has to find out more. Without a word we know, that's all there is. */
export function reasonOf(what: ReportWhat, detail: string | null): { words: string; own: string } {
  const d = (detail ?? "").trim(), [, code = "", rest = ""] = /^([A-Za-z_]+)[:\s]*([\s\S]*)$/.exec(d) ?? [];
  if (what === "clicked") return { words: [...new Set(d.split(/\s+/).filter(Boolean).map(plainAddress))].join(", "), own: "" };
  if (!d) return { words: what === "skipped" ? CODES.get("gone")! : "", own: "" };
  if (CODES.has(d)) return { words: CODES.get(d)!, own: "" };
  // "General" says nothing: the number after it does. 5.1.x is about the address, 5.7.x about whoever sent it
  const words = code === "General" && /\b5\.1\.(1|2|10)\b/.test(rest) ? CODES.get("NoEmail") : code === "General" && /\b5\.7\.\d+\b/.test(rest) ? "Their mail service turned it away because of how it’s sent" : CODES.get(code);
  return words ? { words, own: rest.replace(/^(?:\d\.\d+\.\d+\s+)?smtp;\s*/i, "") } : { words: d, own: "" };
}
/** The two in one line. */
export function detailWords(what: ReportWhat, detail: string | null): string { const { words, own } = reasonOf(what, detail); return own ? `${words} (${own})` : words; }
export const nameOf = (p: Pick<ReportPerson, "firstName" | "lastName">): string => `${p.firstName} ${p.lastName}`.trim();
/** Rows for a spreadsheet. People who've been removed since have no address any more: they're counted, not written down. */
export function csvRows(g: Group, rows: ReportPerson[], tz: string): { rows: (string | null)[][]; gone: number } {
  const here = rows.filter((p) => p.email), when = (iso: string | null) => (iso ? `${localDay(Date.parse(iso), tz)} ${localTime(iso, tz).slice(0, 5)}` : "");
  return { gone: rows.length - here.length, rows: [["Email", "First name", "Last name", "When", ...(g.detail ? [g.detail] : [])], ...here.map((p) => [p.email, p.firstName, p.lastName, when(p.at), ...(g.detail ? [detailWords(g.what, p.detail)] : [])])] };
}

/* ------------------------------ what next ------------------------------ */
export interface Advice { tone: "warn" | "info"; text: string }
export function advice(r: Report, now: Date): Advice[] {
  const t = r.totals, out: Advice[] = [], since = now.getTime() - (Date.parse(r.campaign.startedAt ?? "") || now.getTime());
  if (t.refused >= 20 && t.sent && t.refused / t.sent > 0.01) out.push({ tone: "warn", text: "Mail services turned a lot of it away because of how it’s sent. Check the sending domain in Settings before you send anything else." });
  else if (tooManyBounces(t)) out.push({ tone: "warn", text: `${percent((t.dead + t.refused) / t.sent)} of it came back, and mail services judge a sender by that. Addresses that don’t work aren’t written to again, but find out where these people came from before you import more like them.` });
  if (tooManyReports(t)) out.push({ tone: "warn", text: "More than 1 in 1,000 people reported it as spam. If that goes on, your emails end up in the spam folder. Write to fewer people, and only to those who’ll recognise you." });
  if (!r.links.length && t.sent) out.push({ tone: "info", text: "There’s no link in it, so nobody could click. A button next time tells you who’s interested." });
  else if (t.sent >= 50 && !t.clicked && since > DAY) out.push({ tone: "info", text: "Nobody has clicked. One clear button, near the top, usually does more than several links." });
  return out;
}
/** At most how many "send it again" would go to: whoever it reached and who didn't, less those who may have unsubscribed since. */
export const atMostAgain = (t: Totals, which: "not_clicked" | "not_opened"): number => Math.max(0, rates(t).delivered - Math.max(which === "not_clicked" ? t.clicked : t.opened, 0));

/** A draft of the same email for the people of a campaign who didn't do something. It names the campaign in its rules, so whoever clicks before it goes is
 *  left out by itself; and somebody whose app hides that it was opened, but who clicked, did open it. */
export function againFor(c: Campaign, which: "not_clicked" | "not_opened") {
  const who = which === "not_clicked" ? "didn’t click" : "didn’t open", end = `, again for people who ${who}`, ops: (typeof which)[] = which === "not_clicked" ? [which] : [which, "not_clicked"];
  return {
    kind: "once" as const, name: `${c.name.slice(0, 200 - end.length)}${end}`, brandId: c.brandId, subject: c.subject, preview: c.preview, design: c.design, html: c.html,
    audience: { include: [{ rules: { join: "and" as const, items: ops.map((op) => ({ field: "$campaign", op, value: String(c.id) })) }, name: `People who ${who} “${c.name}”`.slice(0, 200) }], exclude: [] },
  };
}
