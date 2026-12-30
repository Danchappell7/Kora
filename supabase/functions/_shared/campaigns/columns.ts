/* ============================================================
   KANBO CRM — Campaigns: what's in a file of people somebody brings in,
   from the usual platforms or a spreadsheet of their own, and the rows
   it makes. Three things it's for: a no is never missed, whatever the
   column is called; nobody is taken to have agreed because a file says
   nothing; and what can't be understood is shown and asked, not guessed.
   Fed a row at a time, so that a big file can be read in slices. Pure.
   ============================================================ */
import { validDay } from "../crm/time.ts";
import { fold, parseEmail, parseNumber, personName } from "../crm/values.ts";
import type { Basis, ContactField, FieldType, ImportRow, NewSource, SourceMeans } from "./types.ts";

/** "unsubscribedChannelIds" → "unsubscribed channel ids", "OPTIN_TIME" → "optin time", "Don’t email" → "don t email" */
export const plainName = (h: string): string => fold(h.trim().replace(/^'(?=\S)/, "").replace(/([a-z0-9])([A-Z])/g, "$1 $2")).replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const bare = (header: string): string => header.trim().replace(/^'(?=\S)/, "");
/** Cut to size, without the two things the database refuses a whole piece for: a zero character, and half an emoji. */
// eslint-disable-next-line no-control-regex
const cut = (s: string, n: number): string => s.slice(0, n).replace(/[\u0000\ud800-\udfff]/gu, "");

/* ------------------------------ what a column can be ------------------------------ */
export type Meaning = "email" | "was" | "first" | "last" | "name" | "said" | "agreed_at" | "seen_at" | "robot" | "field" | "out";
/** What a cell says about somebody. neither: we know them, and they never agreed; nothing: it isn't about this. */
export type Verdict = "yes" | "no" | "never" | "neither" | "nothing";
/** How a column says it: in answers of its own, a tick being a yes ("status"); anything in it is a no, or a never;
 *  or it's about something else, and only the cells that say no in as many words count ("words"). */
export type Speaks = "status" | "no" | "never" | "words";
export type DayOrder = "day" | "month";
/** like: one of them, when it stands for many (DAY) */
export interface Value { value: string; n: number; like?: string }
/** Every cell with a day in it, as one answer. */
export const DAY = "\u0001day";
export interface Column {
  /** its place in the file */ at: number; header: string; means: Meaning;
  /** how we came to it: its name, what's in it, or it's only the old platform's own workings; null: nobody has said */ why: "name" | "values" | "theirs" | null;
  /** cells with something in them */ filled: number; /** what's in them, most often first, up to a few hundred */ values: Value[]; /** cells whose value isn't in that list */ beyond: number;
  /** the ones that say no in as many words, whatever the column is about */ hits: Value[];
  speaks?: Speaks; /** the answers it's asked about */ listed: Value[]; /** what each means; null: we can't tell, so somebody has to say */ verdicts: Record<string, Verdict | null>;
  /** what an answer that isn't listed means, when its words don't say; null: that has to be said too */ rest: Verdict | null; /** cells with one */ restN: number;
  /** a cell can hold several, as "[123,456]" */ several?: boolean;
  /** its name doesn't settle what a yes in it means ("Photo opt-out", "GDPR"), so only plain words count, and the rest is asked */ unclear?: boolean;
  /** it may be about this, but not as it stands: somebody has to say what the column is */ doubt?: boolean;
  /** …because it's full of addresses, and not the ones on the same lines: a list of its own, beside the first */ second?: boolean;
  /** about texts, calls, post, photos: a yes or no to those isn't one to email */ elsewhere?: boolean;
  /** somebody has said that a yes in it is a yes to this brand: see yesesTo */ counts?: boolean;
  /** what its values look like */ kind: FieldType; /** 03/04/2026 is the 3rd of April, or the 4th of March; null: nothing in the column says which */ order?: DayOrder | null;
  /** kept about them, as this (no key yet: a new one) */ field?: ContactField;
}

/* ------------------------------ the names columns go by ------------------------------ */
// from most to least likely to be the one, when a file has several
const EMAIL = ["email", "email address", "e mail", "e mail address", "emailaddress", "primary email", "email primary", "contact email", "customer email", "member email", "client email", "user email", "subscriber email", "subscriber", "email 1", "e mail 1 value", "mail", "recipient", "email addresses", "username"];
const FIRST = new Set(["first name", "firstname", "forename", "forenames", "given name", "first", "fname", "f name", "contact first name", "customer first name"]);
const LAST = new Set(["last name", "lastname", "surname", "family name", "last", "lname", "l name", "second name", "contact last name", "customer last name"]);
const NAME = new Set(["name", "full name", "fullname", "contact name", "customer name", "client name", "member name", "display name", "subscriber name", "contact", "customer", "client", "member"]);
const WAS = new Set(["previous email", "previous email address", "old email", "old email address", "former email", "former email address", "email before"]);

const re = (...parts: string[]) => new RegExp(`\\b(?:${parts.join("|")})\\b`, "g"), says = (r: RegExp, t: string): boolean => { r.lastIndex = 0; return r.test(t); };
/** the same word abroad: French, German, Spanish, Italian, Dutch */
const ABROAD = String.raw`desabonn\w*|desinscri\w*|abgemeldet|abbestellt|desuscri\w*|dad[oa]s? de baja|disiscritt\w*|uitgeschreven|afgemeld`;
const STOP = String.raw`unsub(?!st|d|t)\w*|unsuscri\w*|un subscri\w*|opt(?:ed|s|ing)? ?(?:(?:me|us|him|her|them) )?outs?|(?:do ?not|don ?t) (?:e ?mail|contact|market|mail)`;
const NO_NAME = re(STOP, ABROAD, "dn[cde]", "(?:do ?not|don ?t) (?:send|disturb|allow)", "(?:do ?not|don ?t|rather not|prefer not) (?:(?:want|wish|like|agree|consent) )?to (?:hear|be (?:e ?mailed|contacted)|receive (?:\\w+ ){0,3}(?:e ?mails?|marketing|newsletters?|offers?|promotions?|news|updates|communications))", "no (?:more )?(?:e ?mails?|marketing|newsletters?|contact)", "withdr[ea]w\\w*", "stopped everything", "said no");
const NEVER_NAME = re("(?:hard ?)?bounce[ds]?", "cleaned", "clean (?:time|date|campaign)", "suppress\\w*", "complain\\w*", "spam", "abuse", "undeliverable", "invalid (?:e ?mail|address)", "black ?list\\w*", "block ?list\\w*", "deceased", "recipient state", "quarantined");
const ABOUT = re("e ?mail\\w*", "mailing\\w*", "mail ?shots?", "mails?", "mailable", "list", "marketing", "mktg", "contact\\w*", "reachable", "news", "newsletters?", "bulletins?", "updates?", "offers?", "promo\\w*", "consent\\w*", "subscri\\w*", "communications?", "comms", "gdpr"), DONE = re("verified", "validated", "sent", "delivered", "opened", "clicked");
const YES_NAME = re("subscribed", "opt(?:ed|s)? ?in", "accepts?(?: \\w+)? marketing", "e ?mail (?:status|state|permission\\w*)", "marketing (?:contact )?(?:status|permission\\w*|allowed)", "can (?:we )?(?:be )?e ?mail\\w*", "(?:e ?mail|marketing|newsletter|mailing list) (?:\\w+ )?(?:subscri\\w*|consent\\w*)", "(?:consent\\w*|agree[ds]?) (?:\\w+ ){0,3}(?:e ?mails?|marketing|newsletters?)", "newsletters?", "mailing list");
/** It could be about this, but a tick in it doesn't say what was ticked. (The last few are questions, as the form asked them: “Would you like to hear about future events?”) */
const UNCLEAR = [re(`(?:not?|never|non|without) (?:longer |yet )?(?:subscri\\w*|consent\\w*|opt(?:ed)? ?in|agreed|contactable)`, "baja"), re("consent\\w*", "agree[ds]?", "permissions?", "preferences?", "gdpr", "communications?", "comms", "market(?:ing|ed)", "mktg", "promo\\w*", "offers?", "subscri\\w*", "abonn\\w*", "suscri\\w*", "iscritt\\w*", "angemeldet", "aangemeld", "contactable", "to (?:be )?(?:e ?mail\\w*|contact\\w*)", "can (?:we )?(?:be )?contact\\w*", "to (?:hear|receive|be (?:told|informed|notified|kept|added))", "hearing (?:from|about)", "receiv(?:es?|ing)", "(?:keep|stay|be|get) (?:\\w+ )?(?:in touch|updated|posted|informed)")];
const TICKED = re("subscribed", "opt(?:ed|s)? ?in"), REFUSING = re("refus\\w*", "declin\\w*", "denied", "object\\w*", "revok\\w*", "exclu\\w*", "remov\\w*", "delet\\w*", "block\\w*", "bann?ed", "suspend\\w*", "disabl\\w*", "paus\\w*", "stop\\w*"), REACH = re("consent\\w*", "permissions?", "preferences?", "gdpr", "contactable", "communications?", "comms", "newsletters?");
/** …and its end: "Subscription cancelled at", "Consent expires". Anything but the day they agreed, and it may be how somebody was taken off. */
const ENDING = re("cancel\\w*", "end(?:s|ed|ing)?", "expir\\w*", "until", "lapse[ds]?", "terminat\\w*", "clos(?:e[ds]?|ing)", "left", "leaving", "quit", "finish\\w*", "deactivat\\w*", "inactive"), LASTS = re("e ?mail\\w*", "mailing\\w*", "lists?", "marketing", "newsletters?", "consent\\w*", "subscri\\w*", "opt(?:ed)? ?in", "permissions?", "gdpr", "communications?", "comms");
/** What somebody buys or books: "Next subscription payment", "Confirmed booking date". */
const DEALINGS = re("pay(?:s|ment|ments|ing)?", "paid", "bill(?:s|ed|ing)?", "invoices?", "price", "cost", "renew\\w*", "next", "due", "bookings?", "booked", "class(?:es)?", "visits?", "orders?", "purchases?", "appointments?", "sessions?", "trials?", "tickets?");
const OTHER_WAYS = re("sms", "mms", "texts?", "text messages?", "phone", "telephone", "calls?", "calling", "whats ?app", "push", "web ?push", "in ?app", "post", "postal", "direct mail", "fax", "mobile"), BY_EMAIL = re("e ?mails?", "newsletters?");
const OTHER_THINGS = re("pixel", "tracking", "cookies?", "analytics", "photos?", "photography", "images?", "videos?", "medical", "health", "waiver", "terms", "privacy", "liability", "contract", "profiling", "third part\\w*", "partners?");
/** What a yes came with, rather than the yes: where from, by whom, in which words. */
const EVIDENCE = /\b(?:ip|source|method|form|page|url|link|text|wording|version|language|country|campaign|title|name|id|ids|by|how|reason|frequency|score|type|provider|domain|code)$/, HOW = /\b(?:method|frequency|type)$/;
const STATUS = /^(?:(?:contact|subscriber|customer|member|client|list|current|record) )?(?:status|state)$/, ON = /^(?:is )?(?:active|inactive|enabled|disabled|send|invite|include[ds]?|skip(?:ped)?)$/;
const WHEN = /\b(?:date|time|timestamp|at|on|when|since)\b/;
const AGREED = [/\bdouble\b.*\bopt|\bconfirm\w*\b/, /\bconsent\w*\b/, /\bopt(?:ed)? ?in\b/, /\bagreed\b/, /\bsubscri\w*\b/, /\bsign(?:ed)? ?up\b/];
const SEEN = [/\blast\b.*\bclick\w*\b/, /\bclick\w*\b.*\b(?:last|latest)\b/];
const THEIRS = /^(?:itbl\b.*|devices?\b.*|(?:optin |opt in |confirm |signup |sign up )?ip(?: address)?|profile updated.*|locale|time ?zone|gmtoff|dstoff|latitude|longitude|cc|leid|euid|member rating|last changed|klaviyo id|kl id|record id|contact id|user id|customer id|profile id|ext id|external id|id|known litigator filter|received sms disclaimer|(?:email|user) list ids|message id|campaign id|template id|channel ids?|message type ids?|user agent.*|proxy source|href index)$/;

/* ------------------------------ what a cell says ------------------------------ */
const EMPTY = /^(?:[\s\-–—_.,;:/\\()[\]{}"']*|0000-00-00.*)$/, NOTHING = /^(?:n a|na|null|nil|undefined|unknown|not known|not set|no data|blank|empty|not applicable)$/;
const FALSE = new Set(["false", "no", "n", "0", "f", "off", "none", "unticked", "unchecked", "non", "nein", "nee"]), TRUE = new Set(["true", "yes", "y", "1", "t", "on", "ticked", "checked", "ok", "oui", "ja", "si"]), TICKS = /^(?:[✓✔☑✅]+|1[.,]0+)$/, ZERO = /^0+[.,]0+$/;
const isFalse = (raw: string, t: string) => FALSE.has(t) || ZERO.test(raw), isTrue = (raw: string, t: string) => TRUE.has(t) || TICKS.test(raw);
/** How somebody else writes it down, in a note: "please remove from mailing list", "asked us to stop emailing", "doesn't want newsletters". It has to be
 *  email itself that they don't want: "card declined, emailed him", "complained about the showers by email" and "off the waiting list" say nothing about that. */
const MAILS = "(?:e ?mails|e ?mailing|mailings?|mail ?shots?|newsletters?|marketing|promotions?|promos?)", EMAILED = "(?:e ?mailed|contacted|marketed)", THEM = "(?:(?:me|us|him|her|them) )?";
const SOME = "(?:(?:all|any|the|our|your|his|her|their|my|this|these|those|us|me|him|them|more|further|future|too|many|so|such|to|be|get|gets|getting|receive|receiving|send|sending|sent|about|of|e ?mail|marketing|promotional|regular|weekly|monthly|daily|spam) ){0,6}";
const LIST = `${SOME}(?:${MAILS}|(?:contacts? |mail |distribution )?lists?)`, MAILING = `${SOME}(?:${MAILS}|(?:contacts?|e ?mail|mail|distribution) lists?)`, NONE_OF = `${SOME}(?:${MAILS}|e ?mail|contact|contacting|${EMAILED})`, OFF = "(?:remov\\w*|delet\\w*|tak(?:e|en|ing)|took)";
const NOTED = [
  `stop(?:s|ped|ping)? ${SOME}${MAILS}`, `stop ${SOME}e ?mail`, `${OFF} (?:\\w+ ){0,3}(?:off|from) ${LIST}`, `${OFF} ${THEM}(?:off|from) (?:(?:all|the|our|your|any) )?e ?mail`, `(?:come|came|be) (?:\\w+ )?off ${LIST}`,
  `(?:(?:does|do|did|would)n ?t|not|no longer) (?:\\w+ ){0,2}(?:want|wish|like)(?:s|ed|ing)? ${NONE_OF}`, `rather not ${NONE_OF}`, "prefers? no contact", `no (?:thanks?|thank you) to ${NONE_OF}`, `not to be ${EMAILED}`, `(?:must|should) ?(?:not|n ?t) be ${EMAILED}`, `(?:refus|declin)\\w* to be ${EMAILED}`,
  `(?:do ?not|don ?t) (?:\\w+ )?send ${SOME}(?:${MAILS}|e ?mail|offers?)`, `not interested in ${SOME}(?:${MAILS}|e ?mail|offers?)`, `complain\\w* (?:about|of|re|regarding|that) (?:\\w+ )?${SOME}(?:${MAILS}|spam\\w*)`,
  `withdr[ea]w\\w* ${SOME}consent`, "consent (?:was |is |has been )?withdrawn", `(?:refus|declin|revok)\\w* ${SOME}${MAILS}`, `(?:${MAILS}|e ?mail (?:consent|permission)) (?:consent |permission )?(?:refused|declined|withdrawn|revoked)`,
  `not to (?:receive|get|be sent) ${NONE_OF}`, `not to be (?:(?:put|kept) )?(?:on|added to) ${LIST}`, `(?:do ?not|don ?t) (?:\\w+ )?(?:add|put|include) ${THEM}(?:to|on|in) ${MAILING}`, `(?:say|says|said) no to ${NONE_OF}`, `no to ${SOME}${MAILS}`, "no (?:more )?(?:mailings?|mail ?shots?)",
  `left ${SOME}(?:e ?mail|e ?mailing|mailing|mail|newsletter|marketing) lists?`, `object(?:s|ed)? to ${SOME}(?:direct )?${MAILS}`, `(?:exclud|suppress)\\w* ${THEM}from ${LIST}`, `cancel(?:led)? ${SOME}(?:newsletters?|mailings?)`, `cancel ${SOME}e ?mails`,
  "wants? no (?:more |further )?(?:contact|e ?mails?|marketing)", "(?:remov|delet)\\w* at (?:\\w+ ){1,2}request", "right to be forgotten", "gdpr (?:\\w+ ){0,3}(?:delet|remov|eras)\\w*", "erasure",
];
/** …or nothing else in the cell */
const NO_WHOLE = new RegExp(`^(?:(?:please|pls) )?(?:no contact|(?:remove|delete|take) (?:me|us|him|her|them)(?: off)?|stop(?: sending(?: (?:me|us))?(?: (?:stuff|things|these))?)?|(?:asked|wants?) to be (?:removed|deleted|taken off)|(?:${MAILS}|e ?mail)(?: (?:consent|permission))? (?:off|no?))(?: (?:please|pls|thanks?))?$`);
/** In a note only: they never agreed, and what's to be done about it was never asked. As an answer to a question of its own ("Marketing: hasn't agreed") it's asked. */
const NOT_GIVEN = re(`(?:(?:did|has|have|had)(?: ?n ?t| not) (?:\\w+ )?(?:agreed?|consent(?:ed)?|opt(?:ed)? in|sign(?:ed)? up)|no consent) (?:to|for) ${SOME}(?:${MAILS}|e ?mail)`, "(?:not|did ?n ?t|has ?n ?t) (?:opt|opted) in", `not on ${SOME}(?:e ?mail|e ?mailing|mailing|mail|newsletter|marketing) lists?`);
/** Said in as many words: a no whatever the column is about. */
const NO_SAID = re(STOP, ABROAD, "no (?:more )?(?:e ?mails?|marketing|newsletters?)", "no longer (?:subscribed|opted in)", "never (?:e ?mail|contact)", ...NOTED);
const NEVER_SAID = re("hard ?bounce[ds]?", "spam (?:complaint|report\\w*)", "(?:reported|marked) (?:(?:us|me|it|them) )?(?:(?:as|for) )?spam", "never to be emailed", "e ?mail (?:address )?(?:bounce[sd]|bouncing|invalid)", "address doesn t work", "deceased", "passed away");
/** One of a few answers, and it stops something, or lets it go on: “Never”, “None please”, “Paused”, “Do not allow”. */
const CURT = /^(?:(?:do ?not|don ?t) \w+|never|nothing|no(?:ne|t)?(?: \w+){0,2}|stop\w*|off|out|paus\w*|remov\w*|cancel\w*|ended|left|lapsed|expired|inactive|block\w*|delet\w*|exclud\w*|disabled|suspended|declin\w*|refus\w*|denied|withdr\w*|revoked|rejected|invalid)$/, INITIALS = /^dn[cde]$/, SPOILT = /^(?:(?:soft )?bounce[ds]?|complain(?:ts?|ed)|spam(?: ?trap)?|abuse|undeliver(?:ed|able)|(?:ex|former|past|lapsed) ?subscri\w*|baja)$/, LETS = /^(?:allow(?:ed)?|permitted|granted|active|ok(?:ay)?)$/;
/** Words that only mean it in a column that's about this: a card is declined and a cheque bounces too. */
const NO_HERE = re("refused?", "declined?", "denied", "rejected", "objected", "withdr[ea]w\\w*", "revoked", "user suppressed", "dn[cde]", "do not allow", "stopped", "no thank\\w*"), NEVER_HERE = re("bounce[ds]?", "cleaned", "complain\\w*", "spam", "abuse", "suppressed", "black ?listed", "block ?listed", "blocked", "undeliverable", "invalid(?: e ?mail)?");
const SOFT = re("soft", "soft ?bounce[ds]?", "transient", "temporary", "mail ?block\\w*", "dns ?failure", "unhandled"), NEITHER = /^(?:(?:never|non|not yet) ?(?:subscribed|opted in|confirmed|consented|agreed|signed up)|un ?confirmed|pending\b.*|awaiting\b.*|transactional(?: only)?|non marketing(?: contact)?|no response|not asked)$/;
const YES_SAID = re("(?:re ?)?subscribed", "opt(?:ed)? ?in"), YES_HERE = re("(?:re ?)?subscribed", "opt(?:ed)? ?in", "confirmed", "consented", "consent given", "agreed", "granted", "accepted", "explicit", "express"), BUT = re("not?", "never", "non", "without", "\\w+n t", "previously", "formerly", "expired", "lapsed", "until", "pending", "awaiting", "unconfirmed");
/** cheap, and lets nothing go that the ones above would catch: nearly every cell of a big file stops here */
export const WORTH_A_LOOK = /subscri|unsub|opt|inscri|abonn|suscri|baja|abge|abbe|disis|geschr|afgem|bounc|spam|invalid|email|deceased|passed|doesn|n.{0,4}t.{0,4}(?:e.{0,3}mail|mail|contact|market)|no.{0,8}(?:mail|market|news|contact)|never|(?:remov|delet|take).{0,6}(?:me|us|him|her|them)|stop|(?:remov|delet|off|want|wish|like|rather|thank|be|send|interested|complain|refus|declin|revok|no|n.{0,4}t|left|objec|exclu|suppress|cancel).{0,60}(?:mail|news.?letter|market|promo|list|contact|offer|spam)|(?:mail|market|news.?letter|promo).{0,20}(?:refus|declin|withdr|revok|(?:off|no?)\W*$)|to.{1,3}be.{1,3}(?:remov|delet|tak)|withdr.{0,40}consent|consent.{0,12}withdr|(?:remov|delet).{0,30}request|forgotten|gdpr|erasure/i;
const inWords = (t: string): Verdict | null => (NEITHER.test(t) || says(SOFT, t) ? null : says(NO_SAID, t) || says(NOT_GIVEN, t) || NO_WHOLE.test(t) ? "no" : says(NEVER_SAID, t) ? "never" : null);

/** "[1,2]", "1,2", "1|2" → ["1","2"]; "" and "[]" → []; null: something's there that isn't IDs. */
export function idsIn(cell: string): string[] | null {
  const t = cell.trim();
  if (!t || /^(?:\[\s*\]|null)$/i.test(t)) return [];
  return /^[[\]"'\s\d,;|]+$/.test(t) ? t.match(/\d+/g) : null;
}
/** What one value means in a column that speaks like this. Null: it isn't for us to say. */
export function verdictOf(value: string, speaks: Speaks): Verdict | null {
  const raw = value.trim(), t = plainName(raw);                                      // (a tick or a cross has no letters: t is "" by now, and it's still something)
  if (EMPTY.test(raw)) return "nothing";
  if (speaks === "words") return inWords(t) ?? "nothing";
  if (NOTHING.test(t)) return "nothing";
  if (speaks === "no") return isFalse(raw, t) ? "nothing" : NEITHER.test(t) ? "neither" : !says(SOFT, t) && (says(NEVER_SAID, t) || says(NEVER_HERE, t)) ? "never" : (says(YES_SAID, t) || LETS.test(t)) && !says(NO_SAID, t) ? null : "no";      // anything at all in an unsubscribed column is a no, even if it can't be read
  if (speaks === "never") return isFalse(raw, t) || says(SOFT, t) ? "nothing" : says(NO_SAID, t) || says(NO_HERE, t) ? "no" : "never";
  if (NEITHER.test(t)) return "neither";
  if (says(SOFT, t)) return null;
  if (says(NO_SAID, t) || says(NO_HERE, t)) return "no";
  if (says(NEVER_SAID, t) || says(NEVER_HERE, t)) return "never";
  return isTrue(raw, t) || (says(YES_HERE, t) && !says(BUT, t)) ? "yes" : null;      // "no" to "do they agree?" is one of two things, they said no or nobody ever asked, and only a person knows which
}
/** The same, for this column. */
function judge(c: Column, v: string): Verdict | null {
  const t = plainName(v), x = verdictOf(v, c.speaks!);
  if (c.speaks !== "status") return x;
  if (c.unclear) return x === "nothing" || inWords(t) || NEITHER.test(t) || (x === "yes" && says(YES_SAID, t)) ? x : null;
  return x ?? (t === "active" ? "yes" : null);
}

/* ------------------------------ days ------------------------------ */
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"], month = (w: string) => MONTHS.indexOf(w.slice(0, 3).toLowerCase()) + 1;
const pad = (n: number | string) => String(n).padStart(2, "0"), second = (ms: number) => `${new Date(ms).toISOString().slice(0, 19)}Z`;
const NUMERIC_DAY = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})(?!\d)/;
/** "2016-08-02 18:53:45 +00:00", "02/08/2016", "2 Aug 2016 6:53pm", "Aug 2nd, 2016", Excel's 42584.79 and a computer's 1470164025
 *  → "2016-08-02", or with its time in UTC. A day that can't be, or that reads two ways with nothing to say which: null. */
export function readDay(text: string, order: DayOrder | null | undefined): string | null {
  const s = text.trim().replace(/\s+/g, " ");
  if (!s || s.length > 60) return null;
  if (/^\d{10}(?:\d{3})?$/.test(s)) return second(s.length === 13 ? +s : +s * 1000);
  if (/^\d{5}(?:\.\d+)?$/.test(s)) return +s < 20_000 || +s > 80_000 ? null : s.includes(".") ? second(Math.round((+s - 25_569) * 86_400) * 1000) : second((+s - 25_569) * 86_400_000).slice(0, 10);
  let y = 0, mo = 0, d = 0, m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/.exec(s);
  if (m) [y, mo, d] = [+m[1], +m[2], +m[3]];
  else if ((m = NUMERIC_DAY.exec(s))) {
    const a = +m[1], b = +m[2], dayFirst = a > 12 || a === b || (b <= 12 && (order === "day" ? true : order === "month" ? false : null));
    if (dayFirst === null) return null;
    [d, mo] = dayFirst ? [a, b] : [b, a];
    y = m[3].length === 4 ? +m[3] : +m[3] + (+m[3] > (new Date().getFullYear() + 1) % 100 ? 1900 : 2000);
  } else if ((m = /^(?:[a-z]{3,9},? )?(\d{1,2})(?:st|nd|rd|th)?[ -]([a-z]{3,9})\.?,?[ -](\d{4})(?!\d)/i.exec(s))) [d, mo, y] = [+m[1], month(m[2]), +m[3]];
  else if ((m = /^(?:[a-z]{3,9},? )?([a-z]{3,9})\.? (\d{1,2})(?:st|nd|rd|th)?,? (\d{4})(?!\d)/i.exec(s))) [mo, d, y] = [month(m[1]), +m[2], +m[3]];
  else return null;
  const day = `${y}-${pad(mo)}-${pad(d)}`, rest = s.slice(m[0].length);
  if (!validDay(day)) return null;
  if (!rest) return day;
  const t = /^[T, ]*(?:at )?(\d{1,2})[:.](\d{2})(?:[:.](\d{2})(?:[.,]\d+)?)?\s*(am|pm)?\s*(Z|UTC|GMT|[+-]\d{2}(?::?\d{2})?)?$/i.exec(rest);
  if (!t) return /^[T, ]+(?:at )?\d/.test(rest) ? day : null;                             // a time we can't read doesn't spoil the day; other words after it do
  const half = t[4]?.toLowerCase(), h = half ? (+t[1] % 12) + (half === "pm" ? 12 : 0) : +t[1], zone = /^[+-]/.test(t[5] ?? "") ? `${t[5].slice(0, 3)}:${t[5].replace(":", "").slice(3) || "00"}` : "Z";
  const at = Date.parse(`${day}T${pad(h)}:${t[2]}:${t[3] ?? "00"}${zone}`);
  return Number.isNaN(at) ? day : second(at);
}
/** Yes or no, for a field that's kept (not for whether somebody agreed: that's a verdict). */
export function readYes(text: string): boolean | null { const raw = text.trim(), t = plainName(raw); return isTrue(raw, t) || t === "x" ? true : isFalse(raw, t) ? false : null; }

/* ------------------------------ looking at a file ------------------------------ */
const NAMED = [...EMAIL, ...FIRST, ...LAST, ...NAME, ...WAS];
/** Which of a file's first lines holds the names of its columns; -1: none does, it starts straight away. A line of people taken for names would lose
 *  one person; a line of names taken for a person would lose what every column is, and with it every no. So any address on it settles it, or a name we know. */
export function headerAt(lines: readonly (readonly string[])[]): number {
  const top = lines.slice(0, 20), filled = (r: readonly string[]) => r.filter((c) => c.trim()).length, address = (r: readonly string[]) => r.some((c) => AN_ADDRESS.test(c.trim()));
  const known = top.findIndex((r) => r.some((c) => (address(r) ? EMAIL : NAMED).includes(plainName(c)))), first = top.findIndex(address);       // (“Member” beside an address is what they are, not a column's name)
  if (known >= 0 && (first < 0 || known <= first)) return known;
  if (first < 0) return lines.length ? 0 : -1;
  // a title, a blank and then the names: the fullest of the lines above the first address, and the last of those
  let at = -1;
  for (let i = 0; i < first; i++) if (at < 0 || filled(top[i]) >= filled(top[at])) at = i;
  return at;
}
/** The best day there is comes first: confirmed, then consented, then signed up. */
const rankOf = (c: Column): number => { const n = AGREED.findIndex((r) => r.test(plainName(c.header))); return n < 0 ? AGREED.length : n; };
/** What a file could be, when it says so itself. Somebody still has to say yes to it. */
export interface Guess { means: SourceMeans | null; why: string; /** it lists things that happened, not people */ events?: boolean; /** it says itself that they never agreed */ neither?: boolean }
export interface Look { rows: number; columns: Column[]; /** whose file it is, when its columns say so */ from: string | null; guess: Guess | null }
export interface Looking { row(cells: readonly string[]): void; done(): Look }

const LISTED = 400, SHOWN = 40, SAMPLE = 400, AN_ADDRESS = /^\S+@\S+\.\S+$/;
interface Tally { filled: number; seen: Map<string, number>; beyond: number; hits: Map<string, number>; dayFirst: boolean; monthFirst: boolean; either: boolean; address: number; /** …that's on the same line in another column too */ same: number }
/** (our own is known by any two of its columns: somebody may have deleted the rest) */
const whose = (has: ReadonlySet<string>): string | null =>
  [...has].filter((h) => OURS.test(h) || h === "stopped everything" || h === "can t be emailed because").length > 1 ? "Kanbo"
    : (has.has("leid") && has.has("euid")) || (has.has("member rating") && has.has("optin time")) ? "Mailchimp"
      : ["klaviyo id", "kl id", "email marketing consent", "email suppressions"].some((h) => has.has(h)) ? "Klaviyo"
        : ["unsubscribed from all email", "marketing contact status", "email hard bounce reason"].some((h) => has.has(h)) ? "HubSpot"
          : has.has("accepts email marketing") && ["total spent", "tax exempt", "default address city"].some((h) => has.has(h)) ? "Shopify"
            : ["unsubscribed channel ids", "recipient state", "unsub source", "signup source"].some((h) => has.has(h)) || [...has].some((h) => h.startsWith("itbl ")) ? "Iterable" : null;

/** Reads the names, then a row at a time; `done` says what each column is and what the file could be. */
export function lookAt(headers: readonly string[], o: { fields: readonly ContactField[]; fileName: string }): Looking {
  const names = headers.map(plainName), width = headers.length;
  const tallies: Tally[] = headers.map(() => ({ filled: 0, seen: new Map(), beyond: 0, hits: new Map(), dayFirst: false, monthFirst: false, either: false, address: 0, same: 0 }));
  let rows = 0;
  return {
    row(cells) {
      let any = false;
      for (let i = 0; i < width; i++) {
        const v = (cells[i] ?? "").trim();
        if (!v) continue;
        any = true;
        const t = tallies[i], n = t.seen.get(v);
        if (t.filled++ < SAMPLE && AN_ADDRESS.test(v)) { t.address++; if (cells.some((x, k) => k !== i && x.trim().toLowerCase() === v.toLowerCase())) t.same++; }
        const hit = t.hits.get(v);
        if (hit !== undefined) t.hits.set(v, hit + 1);
        if (n !== undefined) { t.seen.set(v, n + 1); continue; }        // the same words again: looked at once
        if (t.seen.size < LISTED) t.seen.set(v, 1); else t.beyond++;
        if (hit === undefined && t.hits.size < LISTED && WORTH_A_LOOK.test(v) && inWords(plainName(v))) t.hits.set(v, 1);
        const m = v.length < 40 ? NUMERIC_DAY.exec(v) : null;
        if (m) { if (+m[1] > 12) t.dayFirst = true; else if (+m[2] > 12) t.monthFirst = true; else if (m[1] !== m[2]) t.either = true; }
      }
      if (any) rows++;
    },
    done() {
      const has = new Set(names), from = whose(has), columns = names.map((name, at) => columnOf(headers[at], name, at, tallies[at], from, o.fields));
      onlyOne(columns, names, tallies);
      const guess = guessOf(o.fileName, names, columns, rows), happened = names.indexOf("created at");
      if (guess?.means === "seen" && happened >= 0 && !columns.some((c) => c.means === "seen_at")) columns[happened] = { ...columns[happened], means: "seen_at", why: "name" };
      return { rows, columns, from, guess };
    },
  };
}

const total = (vs: readonly Value[]) => vs.reduce((n, v) => n + v.n, 0);
const share = (vs: readonly Value[], f: (v: string) => boolean): number => { const all = total(vs); return all ? total(vs.filter((v) => f(v.value))) / all : 0; };
const orderOf = (t: Tally): DayOrder | null | undefined => (t.dayFirst !== t.monthFirst ? (t.dayFirst ? "day" : "month") : t.either || t.dayFirst ? null : undefined);
/** Words, a number, a day, or yes and no. Codes that only look like numbers (phones, postcodes, 007) stay words. */
function kindOf(name: string, vs: Value[], t: Tally): FieldType {
  if (!vs.length) return "text";
  const day = (v: string) => readDay(v, orderOf(t) ?? "day") !== null, bareNumber = (v: string) => /^\d{5}(\.\d+)?$|^\d{10}(\d{3})?$/.test(v);
  if (!t.beyond && vs.length <= 4 && vs.every((v) => readYes(v.value) !== null)) return "checkbox";
  if (share(vs, (v) => day(v) && (WHEN.test(name) || !bareNumber(v))) > 0.95) return "date";
  if (!/\b(?:phone|mobile|tel|telephone|post ?code|zip|ids?|number|no|code|card|sort)\b/.test(name) && share(vs, (v) => /^[-+]?[£$€]?[\d.,\s]*\d%?$/.test(v) && !/^0\d/.test(v) && parseNumber(v) !== null) > 0.98) return "number";
  return "text";
}
/** "first_visit_date" → "First visit date" */
export function labelOf(header: string): string {
  const h = bare(header), t = /_|[a-z0-9][A-Z]|^[^a-z]+$/.test(h) ? plainName(h) : h.replace(/\s+/g, " ");
  return cut(t.charAt(0).toUpperCase() + t.slice(1), 80) || "Untitled";
}

/** Our own download has a yes and a no for every brand. */
const OURS = /^agreed to emails from /;
function columnOf(header: string, name: string, at: number, t: Tally, from: string | null, fields: readonly ContactField[]): Column {
  const top = (m: Map<string, number>) => [...m].map(([value, n]) => ({ value, n })).sort((a, b) => b.n - a.n);
  const vs = top(t.seen), hits = top(t.hits), kind = kindOf(name, vs, t), order = orderOf(t), few = vs.length <= SHOWN && !t.beyond, short = few && vs.length > 0 && vs.length <= 12 && kind !== "number";
  const base: Column = { at, header: bare(header) || `Column ${at + 1}`, means: "out", why: null, filled: t.filled, values: vs, beyond: t.beyond, hits, listed: [], verdicts: {}, rest: "nothing", restN: 0, kind, ...(order === undefined ? {} : { order }) };
  const is = (means: Meaning, why: Column["why"] = "name"): Column => ({ ...base, means, why });
  const tells = (speaks: Speaks, why: Column["why"], more: Partial<Column> = {}): Column => speaking({ ...base, why, ...more }, speaks);
  /** close: its name is about this, so "Refused" is a no; it's only a tick that says too little */
  const asks = (why: Column["why"], close = false): Column => { const c = tells("status", why, { unclear: true }), known = (v: string) => { const x = verdictOf(v, "status"); return x === "no" || x === "never" ? x : null; }; return close ? { ...c, verdicts: Object.fromEntries(Object.entries(c.verdicts).map(([v, x]) => [v, x ?? known(v)])) } : c; };

  // our own, back again
  if (from === "Kanbo") {
    if (OURS.test(name)) { const c = tells("status", "name"); return { ...c, verdicts: Object.fromEntries(Object.entries(c.verdicts).map(([k, v]) => [k, plainName(k) === "no" ? "no" : v])) }; }
    if (name === "stopped everything") return tells("no", "name");
    // (an address that has stopped working is known here already, and may be put right one day: "never" would be for good, and go along to their next one)
    if (name === "can t be emailed because") { const c = tells("never", "name"); return { ...c, verdicts: Object.fromEntries(Object.entries(c.verdicts).map(([k, v]) => [k, plainName(k) === "address doesn t work" ? "neither" : v])) }; }
  }
  // who it is
  if (EMAIL.includes(name) && (t.address || !t.filled)) return is("email");
  if (WAS.has(name)) return is("was");
  if (FIRST.has(name)) return is("first");
  if (LAST.has(name)) return is("last");
  const cells = vs.map((v) => plainName(v.value)), curt = short && (kind === "checkbox" || cells.some((x, i) => CURT.test(x) || readYes(vs[i].value) !== null));
  if (NAME.has(name) && kind === "text" && !(curt && !/name/.test(name)) && t.address * 2 <= Math.min(t.filled, SAMPLE)) return is("name");      // (“Contact: none” isn't somebody called None)
  if (name === "is bot" || name === "bot") return is("robot");

  // yes and no, by its name. One that's only about texts, calls or post says nothing about email
  const no = says(NO_NAME, name), never = says(NEVER_NAME, name) && !says(SOFT, name), rest = name.replace(NO_NAME, " ").trim(), ids = /\bids?$/.test(name), coded = few && vs.length <= 4 && vs.every((v) => /^-?\d$/.test(v.value));      // 1 for a yes and 2 for a no
  const unsure = !no && !never && (says(UNCLEAR[0], name) || (says(REFUSING, name) && says(ABOUT, name)) || (says(ENDING, name) && says(LASTS, name))), dealt = says(DEALINGS, name) && !says(BY_EMAIL, name), yes = !unsure && says(YES_NAME, rest), maybe = unsure || says(UNCLEAR[1], rest);
  if ((no || never || yes || maybe) && t.address * 2 > Math.min(t.filled, SAMPLE) && t.same * 2 < t.address) return { ...base, doubt: true, second: true };      // "Subscribed" and "Unsubscribed", with people under each: the no beside somebody isn't theirs
  if (/^subscribed message type ids?$/.test(name)) return tells("status", "name", { several: true });
  const away = says(OTHER_WAYS, name) && !says(BY_EMAIL, name);
  if ((no || never || yes || maybe) && !ids && away) return { ...base, why: "name", elsewhere: true };
  const links = share(vs, (v) => /^https?:\/\//i.test(v)) > 0.5, others = says(OTHER_THINGS, name);
  if (no || never) {
    if (/^no\b/.test(name) && vs.some((v) => /^\d{1,9}$/.test(v.value) && +v.value > 1)) return { ...base, doubt: true };                              // "No. emails sent": how many, not a no
    if (links || (never && !no && kind === "number" && !/\bhard ?bounce|\bcomplain|\babuse/.test(name))) return { ...base, doubt: true };              // everybody's own unsubscribe link, or how many times
    if (others || (no && says(TICKED, rest))) return asks("name");                                                                                     // "Photo opt-out", "Opt-in/opt-out"
    if (name === "recipient state") { const c = tells("never", "name"); return { ...c, verdicts: Object.fromEntries(c.listed.map((v) => [v.value, /\b(?:hard ?bounce|complaint|suppressed)\b/.test(plainName(v.value)) ? "never" : "nothing"])), rest: "nothing" }; }
    if (!no) return tells("never", "name");
    return tells("no", "name", ids || (vs.length > 0 && vs.every((v) => idsIn(v.value) !== null) && vs.some((v) => /[[,]/.test(v.value))) ? { several: true } : {});
  }
  if (others && (yes || maybe) && !unsure) return { ...base, why: "name", elsewhere: true };
  if ((yes || maybe) && t.filled && (!EVIDENCE.test(name) || unsure)) {
    if (kind === "date" && !unsure) return dealt ? base : is("agreed_at");
    if (yes && kind !== "number") return tells("status", "name");
    if (unsure && kind === "text" && vs.length > 12) return { ...base, doubt: true };                   // "Subscription cancelled because", in everybody's own words
    if (unsure || short || coded) return asks("name", true);
    if (kind === "text" && says(REACH, name)) return { ...base, doubt: true };                          // "Contact preferences", with too many answers in it to go through one by one
  }
  if (yes && WHEN.test(name) && !t.filled) return is("agreed_at");
  // …or by what's in it. A few answers to one question, some of which say no: all of them are answers. A tag or a note among many: only the ones that say it
  // "Receives emails: no", "Emails: never", "Active: no", "Status: cancelled", "Deleted at": it may be how somebody was taken off, so it's asked. And so is a yes or no with no name to it at all
  const plain = cells.filter((x) => inWords(x) || says(YES_SAID, x)).length, mail = says(ABOUT, name) && !says(DONE, name) && !away && (!EVIDENCE.test(name) || HOW.test(name)), off = says(REFUSING, name) && !dealt;
  if ((few && vs.length > 0 && STATUS.test(name)) || (few && hits.length > 0 && (plain * 2 >= vs.length || (short && cells.some((x) => CURT.test(x) && !inWords(x))))) || (curt && mail) || (short && cells.some((x) => INITIALS.test(x) || (SPOILT.test(x) && !inWords(x))))
    || (few && kind === "checkbox" && (ON.test(name) || off)) || (kind === "date" && off && !/\bpaus/.test(name))) return asks("values");
  if (!name && curt) return { ...base, doubt: true };
  const kept = fields.find((f) => plainName(f.label) === name || f.key === name.replace(/ /g, "_"));
  if (hits.length && !kept) return tells("words", "values");

  // when
  if (!away && (kind === "date" || (WHEN.test(name) && !t.filled))) {
    if (SEEN.some((r) => r.test(name))) return is("seen_at");
    if (AGREED.some((r) => r.test(name)) && !dealt && !says(ENDING, name)) return is("agreed_at");
  }
  // something that's kept already, by its name here or there
  if (kept) return { ...is("field"), field: kept };
  return THEIRS.test(name) ? { ...base, why: "theirs" } : base;
}
/** "[1,2]" twice and "[2]" once → 2 three times, 1 twice */
function split(vs: readonly Value[]): Value[] {
  const n = new Map<string, number>();
  for (const v of vs) for (const x of idsIn(v.value) ?? [v.value]) n.set(x, (n.get(x) ?? 0) + v.n);
  return [...n].map(([value, k]) => ({ value, n: k })).sort((a, b) => b.n - a.n);
}
/** Hundreds of different days are one answer: "a day, such as 2 Aug 2016". */
function byDay(c: Column): Value[] {
  const days = c.values.filter((v) => readDay(v.value, c.order ?? "day") !== null);
  if (days.length < 3) return c.values;
  return [...c.values.filter((v) => !days.includes(v)), { value: DAY, like: days[0].value, n: total(days) + (days.length > c.values.length * 0.9 ? c.beyond : 0) }].sort((a, b) => b.n - a.n);
}
/** The same column, speaking like this, and what each of its answers means then. */
export function speaking(c: Column, speaks: Speaks): Column {
  const next: Column = { ...c, means: "said", speaks }, listed = (speaks === "words" ? c.hits : c.several ? split(c.values) : byDay(c)).slice(0, SHOWN), sure = speaks === "no" || speaks === "never" ? speaks : null;
  const one = (v: string): Verdict | null => (c.several ? sure ?? "nothing" : v === DAY ? sure ?? (c.unclear ? null : "yes") : judge(next, v)), restN = c.several ? 0 : Math.max(0, c.filled - total(listed));
  return { ...next, listed, verdicts: Object.fromEntries(listed.map((v) => [v.value, one(v.value)])), restN, rest: sure ?? (speaks === "words" || c.several || !restN ? "nothing" : null) };
}

/** There can only be one of these: the likeliest keeps it, and the others are shown as left out. */
function onlyOne(columns: Column[], names: string[], tallies: Tally[]): void {
  const holds = (c: Column) => { const t = tallies[c.at]; return t.filled ? t.address / Math.min(t.filled, SAMPLE) : 0; }, drop = (c: Column) => Object.assign(c, { means: "out", why: null }), refuses = (c: Column) => says(NO_NAME, names[c.at]) || says(NEVER_NAME, names[c.at]);
  const best = (means: Meaning, rank: (c: Column) => number) => { for (const c of columns.filter((x) => x.means === means).sort((a, b) => rank(a) - rank(b) || a.at - b.at).slice(1)) drop(c); };
  best("email", (c) => (holds(c) > 0.2 ? 0 : 100) + EMAIL.indexOf(names[c.at]));
  // no column is called that: the one that's full of them is it
  if (!columns.some((c) => c.means === "email")) { const c = columns.filter((x) => holds(x) > 0.6 && x.means !== "was").sort((a, b) => +refuses(a) - +refuses(b) || b.filled - a.filled)[0]; if (c) Object.assign(c, { means: "email", why: "values", doubt: undefined, second: undefined }); }
  for (const m of ["first", "last", "name", "was", "robot"] as const) best(m, (c) => -c.filled);
  if (columns.some((c) => c.means === "first")) columns.filter((c) => c.means === "name").forEach(drop);
  // it says itself which bounces are for good: the message beside it doesn't
  if (names.includes("recipient state")) for (const c of columns) if (c.speaks === "never" && names[c.at] !== "recipient state") Object.assign(c, { means: "out", why: "theirs" });
}

/** It's about something else (tags, a note, even a name: "Smith (do not email)"), and some of its cells say no all the same. */
export const besides = (c: Column): boolean => c.hits.length > 0 && !["said", "email", "was", "out"].includes(c.means);
/** How many cells of a column say this. */
export const saying = (c: Column, v: Verdict): number => (besides(c) ? total(c.hits.filter((x) => inWords(plainName(x.value)) === v)) : c.means !== "said" ? 0 : total(c.listed.filter((x) => c.verdicts[x.value] === v)) + (c.rest === v ? c.restN : 0));
function guessOf(fileName: string, names: string[], columns: Column[], rows: number): Guess | null {
  const file = plainName(fileName.replace(/\.[a-z]{2,5}$/i, "")), has = new Set(names), all = !/\b(?:except|excluding|excl|without|minus|not?|and)\b/.test(file.replace(NO_NAME, " "));
  if (has.has("recipient state")) return { means: "never", why: "It’s a list of addresses that bounced, and of people who reported spam." };
  if (has.has("unsub source")) return { means: "said_no", why: "It’s a list of people who unsubscribed." };
  if (["is bot", "link url", "href index"].some((h) => has.has(h))) return { means: "seen", why: "It’s a list of who opened or clicked, and when." };
  if (has.has("created at") && (has.has("campaign id") || has.has("message id"))) return { means: null, events: true, why: "It looks like a record of things that happened, not a list of people." };
  const mail = columns.find((c) => c.means === "email"), over = mail ? names[mail.at] : "", under = `Its addresses are under “${mail?.header}”.`;
  if (says(NO_NAME, over)) return { means: "said_no", why: under };
  if (says(NEVER_NAME, over) && !says(SOFT, over)) return { means: "never", why: under };
  if (/\bnon ?subscribed\b/.test(file)) return { means: null, neither: true, why: "Its name says these people never subscribed." };
  if (all && says(NO_NAME, file)) return { means: "said_no", why: "Its name says these people unsubscribed." };
  if (all && (says(NEVER_NAME, file) || /\b(?:invalid|never e ?mail)\b/.test(file)) && !says(SOFT, file)) return { means: "never", why: "Its name says these addresses don’t work, or mustn’t be used." };
  for (const [v, means, why] of [["never", "never", "says that nobody in it should be emailed"], ["no", "said_no", "says that everybody in it has unsubscribed"]] as const) {
    const c = rows ? columns.find((x) => saying(x, v) >= rows * 0.98) : undefined;
    if (c) return { means, why: `“${c.header}” ${why}.` };
  }
  return null;
}

/* ------------------------------ what somebody changes ------------------------------ */
/** The column as something else, said by the person who knows. There's one address, one first name and so on: the one that was it steps back. */
export function change(columns: readonly Column[], at: number, means: Meaning, o: { speaks?: Speaks; field?: ContactField } = {}): Column[] {
  const single = !["said", "agreed_at", "seen_at", "field", "out"].includes(means);
  return columns.map((c) => {
    if (c.at !== at) return single && c.means === means ? { ...c, means: "out", why: null } : c;
    const next: Column = { ...c, means, why: "name", elsewhere: undefined, unclear: undefined, doubt: undefined, second: undefined, field: means === "field" ? o.field ?? { key: "", label: labelOf(c.header), type: c.kind } : undefined };
    return means === "said" ? speaking(next, o.speaks ?? "status") : next;
  });
}
/** The next piece of the same export: what somebody said about its columns holds for these. An answer that's new here is still asked about, and a column that was left out
 *  without anybody saying so, or that hadn't a no in it then, is looked at afresh: last time there was nothing in it to see. */
export const asBefore = (columns: readonly Column[], before: readonly Column[]): Column[] => columns.map((c, i) => {
  const b = before[i], chosen = b.why === "name" && !b.elsewhere;
  if (b.means === "out" && (!chosen || (c.hits.length > 0 && !b.hits.length)) && (c.doubt || ["said", "agreed_at", "seen_at"].includes(c.means))) return c;
  const next: Column = { ...c, means: b.means, why: b.why, elsewhere: b.elsewhere, unclear: b.unclear, doubt: b.doubt, second: b.second, field: b.field, counts: b.counts, ...(c.order === null && b.order ? { order: b.order } : {}) };
  if (b.means !== "said") return next;
  const s = speaking(next, b.speaks!), known = (v: string) => Object.prototype.hasOwnProperty.call(b.verdicts, v) && b.verdicts[v] !== null;
  return { ...s, verdicts: Object.fromEntries(Object.entries(s.verdicts).map(([v, x]) => [v, known(v) ? b.verdicts[v] : x])), rest: s.rest === null && b.restN ? b.rest : s.rest };
});
/** The same columns, in the same order. */
export const sameColumns = (a: readonly Column[], b: readonly Column[]): boolean => a.length === b.length && a.every((c, i) => plainName(c.header) === plainName(b[i].header));
/** What somebody says one answer means; null: all the ones that aren't listed. */
export const saysHere = (c: Column, value: string | null, v: Verdict): Column => (value === null ? { ...c, rest: v } : { ...c, verdicts: { ...c.verdicts, [value]: v } });
/** It says who agreed, not only who said no: then somebody with nothing in it hasn't. */
export const proves = (c: Column): boolean => c.means === "said" && c.speaks === "status" && (Object.values(c.verdicts).includes("yes") || c.rest === "yes");
/** Our own download, for one of its brands: a yes to another brand isn't one to this. A no to another counts when it's one company, or when this brand isn't in the file at all (renamed, perhaps).
    said: the same columns with what somebody has said about them since: whatever isn't about a brand stays as they said. */
export function forBrand(columns: readonly Column[], brand: string, oneCompany: boolean, said: readonly Column[] = columns): Column[] {
  const ours = (c: Column) => OURS.test(plainName(c.header)), own = (c: Column) => plainName(c.header).replace(OURS, "") === plainName(brand), here = columns.some((c) => ours(c) && own(c));
  return columns.map((c, i) => (c.means !== "said" || !ours(c) ? said[i] : own(c) ? c : { ...c, verdicts: Object.fromEntries(Object.entries(c.verdicts).map(([k, v]) => [k, v === "no" && (oneCompany || !here) ? "no" : "nothing"])) }));
}

/** The brand they're for, and what the others are called. */
export interface For { brand: string; others: readonly string[] }
/** Columns whose yes needn't be one to this brand: more than one says who agreed, or when ("Studio news", "Clay news"), or it's called after another brand (then `named` is that one). */
export function yesesTo(columns: readonly Column[], to: For): { at: number; named: string | null }[] {
  const yeses = columns.filter(proves), days = columns.filter((c) => c.means === "agreed_at" && c.filled > 0), twin = (c: Column) => (c.means === "said" ? yeses.length > 1 : !yeses.length && days.some((x) => x !== c && rankOf(x) === rankOf(c)));
  const named = (c: Column) => { const n = ` ${plainName(c.header)} `, b = [to.brand, ...to.others].filter((x) => plainName(x) && n.includes(` ${plainName(x)} `)).sort((x, y) => y.length - x.length)[0]; return b === undefined || b === to.brand ? null : b; };
  return [...yeses, ...days].filter((c) => !c.counts && (twin(c) || named(c))).map((c) => ({ at: c.at, named: named(c) }));
}

/** Another column says already that everybody in it has unsubscribed, or is never to be written to (the day each of them did): what the rest might mean changes nobody, so nobody's asked. */
export const settled = (columns: readonly Column[]): boolean => {
  const all = columns.find((c) => c.means === "email")?.filled ?? 0;
  return all > 0 && columns.some((c) => c.means === "said" && !c.several && saying(c, "no") + saying(c, "never") >= all);
};

export interface Ask { at: number; what: "email" | "column" | "answers" | "order" | "yes"; words: string }
/** What has to be answered before a single row can be read right. to: for a file of people who agreed. */
export function toAsk(columns: readonly Column[], to?: For): Ask[] {
  const moot = settled(columns);
  const out: Ask[] = columns.some((c) => c.means === "email") ? [] : [{ at: -1, what: "email", words: "Say which column holds their addresses." }], which = new Set(to ? yesesTo(columns, to).map((y) => y.at) : []);
  for (const c of columns) {
    if (which.has(c.at) && !moot) out.push({ at: c.at, what: "yes", words: `Say whether “${c.header}” is about emails from ${to!.brand}.` });
    if (c.doubt && !moot) out.push({ at: c.at, what: "column", words: `Say what “${c.header}” is.` });
    if (c.means === "said" && !moot && (c.rest === null || c.listed.some((v) => c.verdicts[v.value] === null))) out.push({ at: c.at, what: "answers", words: `Say what the answers in “${c.header}” mean.` });
    if ((c.means === "agreed_at" || c.means === "seen_at" || (c.means === "field" && c.field?.type === "date")) && c.order === null) out.push({ at: c.at, what: "order", words: `Say how the days in “${c.header}” are written.` });
  }
  return out;
}

/* ------------------------------ the rows it makes ------------------------------ */
export interface Bad { line: number; value: string; why: string }
export interface Unread { header: string; n: number; example: string }
export interface Sorted {
  /** each person once, in the order they came; somebody can be in several of the first five, with their details in the first */
  never: ImportRow[]; saidNo: ImportRow[]; agreed: ImportRow[]; neither: ImportRow[]; seen: ImportRow[];
  /** for somebody to decide. against: in a file of noes, but it says itself that they agreed; roles: agreed, at an address that reaches a job rather than a person (postmaster@, abuse@);
   *  lists: they left one list on the old platform, which isn't a no to email; undated: the file gives the day people agreed, and has none for these */ against: ImportRow[]; roles: ImportRow[]; lists: ImportRow[]; undated: ImportRow[];
  rows: number; /** in any of them, the last four too */ people: number; twice: number; /** lines with no address we can write to, up to a few thousand of them */ bad: Bad[]; badCount: number;
  /** lines that say no in as many words, and not whose no it is: a heading, perhaps, over the people who said it. Up to forty */ signs: { line: number; value: string }[];
  /** made up by the platform they came from */ madeUp: number; /** Apple's hidden ones: they only take email from a domain Apple knows */ hidden: number;
  /** in a file of dead addresses, but it may work again: a full mailbox, a slow server */ alive: number; /** opened by a machine, not a person */ robots: number;
  /** cells we couldn't read, by column */ unread: Unread[];
}
export interface Plan { means: SourceMeans; columns: readonly Column[]; /** how many columns the file has: a line with more has slipped, and nothing on it is where it seems */ width?: number; now?: Date }
export interface Sorting { row(cells: readonly string[], line: number): void; done(): Sorted }

const ROLES = new Set(["abuse", "postmaster", "noc", "hostmaster", "webmaster", "mailer-daemon", "noreply", "no-reply", "donotreply", "do-not-reply", "spam", "security", "root", "usenet", "uucp"]);
/** Why there's no address: it isn't somebody saying no. */
const NO_ADDRESS = /\b(?:no|without|missing|invalid|unknown|wrong|bad) (?:valid |known |an? )?e ?mail(?: address)?\b|\be ?mail (?:address )?(?:invalid|unknown|missing|bounce[sd]|bouncing)\b/g;
const MADE_UP = /@placeholder\.email$/, HIDDEN = /@(?:privaterelay\.appleid\.com|private\.icloud\.com)$/, MOST_BAD = 5000, MOST_KEPT = 10_000;
/** An address as the database keeps it, or why it can't be one. */
export function addressOf(cell: string): { email: string } | { why: string } {
  const raw = bare(cell), p = raw ? parseEmail(raw) : null;
  // eslint-disable-next-line no-control-regex
  if (p) return /[^\x00-\x7f]/.test(p.email) ? { why: "It has letters email can’t be sent to." } : { email: p.email };
  return { why: !raw ? "There’s no address." : !raw.includes("@") ? "It isn’t an address." : /@.*@/.test(raw) ? "There’s more than one address." : "It isn’t a whole address." };
}
/** Every address in a few words. */
const addressesIn = (text: string): string[] => [...new Set((text.match(/[^\s<>,;:"“”()[\]{}|]+@[^\s<>,;:"“”()[\]{}|]+/g) ?? []).flatMap((x) => { const a = addressOf(x); return "email" in a ? [a.email] : []; }))];
interface Person { row: ImportRow; at?: string; seen?: string; no: boolean; never: boolean; yes: boolean; /** nothing in a file of noes says otherwise */ meant: boolean; list: boolean }

/** Turns rows into people, by what every column is. Ask toAsk first: an answer nobody has explained never counts as a yes. */
export function sortRows(plan: Plan): Sorting {
  const by = (m: Meaning) => plan.columns.find((c) => c.means === m), now = (plan.now ?? new Date()).toISOString();
  const email = by("email"), first = by("first"), last = by("last"), name = by("name"), was = by("was"), robot = by("robot"), seenAt = plan.columns.filter((c) => c.means === "seen_at");
  const agreedAt = plan.columns.filter((c) => c.means === "agreed_at").sort((a, b) => rankOf(a) - rankOf(b));
  const tell = plan.columns.filter((c) => c.means === "said" || besides(c)), shows = tell.some(proves), kept = plan.columns.filter((c) => c.means === "field" && c.field);
  const called = (h: string) => plan.columns.find((c) => plainName(c.header) === h), channels = called("channel ids"), types = called("message type ids"), left = channels && types && called("unsub source");
  const all = new Map<string, Person>(), unread = new Map<number, Unread>(), bad: Bad[] = [], signs: Sorted["signs"] = [], moot = settled(plan.columns);
  const n = { rows: 0, twice: 0, badCount: 0, madeUp: 0, robots: 0 };
  const lost = (c: Column, example: string) => { const u = unread.get(c.at); if (u) u.n++; else unread.set(c.at, { header: c.header, n: 1, example }); };
  const cell = (cells: readonly string[], c: Column | undefined) => (c ? (cells[c.at] ?? "").trim() : "");
  /** The day somebody agreed or was last seen: one we can't read, or that hasn't come yet, is none. */
  const when = (cells: readonly string[], c: Column): string | undefined => {
    const v = cell(cells, c);
    if (EMPTY.test(v) || NOTHING.test(plainName(v)) || /^(?:0001|1970-01-01)/.test(v)) return undefined;
    const d = readDay(v, c.order);
    if (d && d >= "1990" && d.slice(0, 10) <= now.slice(0, 10)) return d;
    lost(c, v); return undefined;
  };
  const hear = (c: Column, v: string): (Verdict | null)[] => {
    if (!v) return [];
    if (c.means !== "said") return [WORTH_A_LOOK.test(v) ? inWords(plainName(v)) ?? "nothing" : "nothing"];
    const told = (x: string) => (Object.prototype.hasOwnProperty.call(c.verdicts, x) ? c.verdicts[x] : undefined);
    if (c.several) { const ids = idsIn(v); return ids ? ids.map((x) => told(x) ?? c.rest) : [told(v) ?? (c.speaks === "no" ? "no" : "nothing")]; }
    let x = told(v);
    if (x === undefined && told(DAY) !== undefined && readDay(v, c.order ?? "day")) x = told(DAY);
    if (x === undefined) x = judge(c, v) ?? c.rest;
    if (x === null && !moot) lost(c, v);
    return [x];
  };
  /** What a line says about one person. */
  const read = (cells: readonly string[], mail: string): Person => {
    const list = !!left && [channels, types].every((c) => idsIn(cell(cells, c))?.length === 0);
    let yes = false, no = false, never = false, neither = list, clear = false;
    for (const c of tell) if (!list || c !== left) for (const v of hear(c, cell(cells, c))) {
      if (v === "yes") yes = true; else if (v === "no") no = true; else if (v === "never") never = true; else if (v !== "nothing") neither = true;      // (null: nobody has said what it means, so it isn't a yes)
      else if (c.speaks === (plan.means === "never" ? "never" : "no")) clear = true;                                                                    // "Unsubscribed: false", "SoftBounce"
    }
    const p: Person = { row: { email: mail }, no, never, yes: !neither && (yes || !shows), meant: plan.means === "said_no" ? !list && !yes && !clear : plan.means === "never" && !clear, list };
    let f = cell(cells, first), l = cell(cells, last);
    if (!f && !l && name) { const w = cell(cells, name); if (w && !w.includes("@")) { const x = personName(w); f = x.first; l = x.last; } }
    if ((f = cut(f, 100))) p.row.first = f;
    if ((l = cut(l, 100))) p.row.last = l;
    const old = was ? addressOf(cell(cells, was)) : null;
    if (old && "email" in old && old.email !== mail) p.row.was = old.email;
    let size = 0;
    for (const c of kept) {
      const v = cell(cells, c), type = c.field!.type;
      if (EMPTY.test(v)) continue;
      const x = type === "text" ? cut(v.replace(/^'(?=[=+\-@\d])/, ""), 1000) : type === "number" ? parseNumber(v)?.n ?? null : type === "checkbox" ? readYes(v) : readDay(v, c.order)?.slice(0, 10) ?? null;
      if (x === null) { if (!NOTHING.test(plainName(v))) lost(c, v); continue; }
      if ((size += String(x).length + 30) > MOST_KEPT) { lost(c, v); continue; }              // the database keeps 16 KB about somebody
      (p.row.attrs ??= {})[c.field!.key || newKey(c)] = x;
    }
    if (p.yes) for (const c of agreedAt) p.at ??= when(cells, c);
    for (const c of seenAt) { const d = when(cells, c); if (d && d > (p.seen ?? "")) p.seen = d; }
    return p;
  };
  const add = (p: Person): void => {
    const had = all.get(p.row.email);
    if (!had) { all.set(p.row.email, p); return; }
    // twice in a file: what's filled in later wins, except that a no in either stays, and the latest click counts
    n.twice++;
    const attrs = had.row.attrs || p.row.attrs ? { attrs: { ...had.row.attrs, ...p.row.attrs } } : {};
    Object.assign(had.row, p.row, attrs);
    had.no ||= p.no; had.never ||= p.never; had.yes ||= p.yes; had.meant ||= p.meant; had.list &&= p.list; had.at = p.at ?? had.at;
    if ((p.seen ?? "") > (had.seen ?? "")) had.seen = p.seen;
  };
  const take = (cells: readonly string[], line: number, half = false): void => {
    const raw = cell(cells, email), slipped = plan.width !== undefined && cells.length > plan.width && cells.slice(plan.width).some((c) => c.trim());
    const a = slipped ? { why: "It has more on it than the file has columns, so we can’t tell what’s what." } : addressOf(raw), part = half && "email" in a ? read(cells, a.email) : null;
    // whoever's in a file of noes has said one, however badly the line is written: a comma nobody quoted, two addresses in one place
    const those = "email" in a ? [a.email] : slipped ? (plan.means === "said_no" ? addressesIn(cells.join(" ")) : []) : plan.means === "said_no" || plan.means === "never" ? addressesIn(raw) : [];
    const why = "why" in a ? ((slipped ? those.length === 1 : those.length) ? null : a.why) : part && !part.no && !part.never ? "It stops halfway, so we can’t tell what the rest of it says." : null;
    n.rows++;
    if (why) {
      n.badCount++; if (bad.length < MOST_BAD) bad.push({ line, value: raw, why });
      const said = signs.length < SHOWN ? cells.map((c) => c.trim()).filter(Boolean) : [], whole = said.join(" "), t = plainName(whole).replace(NO_ADDRESS, " ").trim();
      if ((WORTH_A_LOOK.test(whole) && inWords(t)) || (said.length === 1 && (says(NO_NAME, t) || says(NEVER_NAME, t)))) signs.push({ line, value: whole });      // (on its own it may be a heading, which is as good as a column's name)
      return;
    }
    for (const mail of those) {
      if (MADE_UP.test(mail)) n.madeUp++;
      else if (robot && readYes(cell(cells, robot))) n.robots++;
      else add(slipped ? { row: { email: mail }, no: false, never: false, yes: false, meant: true, list: false } : part ?? read(cells, mail));
    }
  };
  /** A line break that nobody put in quotes cuts a record in two, and what it says about them is on the other half: a line of its own, with nobody's address. (A spreadsheet leaves out
   *  the empty cells at the end of a line as well. Then it does so all through the file, and the next line is somebody else.) */
  const lastWord = plan.means === "people" ? Math.max(-1, ...tell.map((c) => c.at)) : -1, halves: { cells: readonly string[]; line: number }[] = [], somebody = (cells: readonly string[]) => cells.some((c) => c.includes("@") && "email" in addressOf(c));
  let short: { cells: readonly string[]; line: number } | null = null, whole = false, trims = false;
  return {
    row(cells, line) {
      if (!cell(cells, email) && !cells.some((c) => c.trim())) return;
      if (short) { if (somebody(cells)) { trims = true; take(short.cells, short.line); } else halves.push(short); short = null; }
      if (plan.width !== undefined && cells.length < plan.width && cells.length <= lastWord && somebody(cells)) { short = { cells, line }; return; }
      whole ||= cells.length === plan.width;
      take(cells, line);
    },
    done() {
      if (short) halves.push(short);
      for (const h of halves) take(h.cells, h.line, whole && !trims);
      bad.sort((a, b) => a.line - b.line);
      const s: Sorted = { ...n, bad, signs, never: [], saidNo: [], agreed: [], neither: [], seen: [], against: [], roles: [], lists: [], undated: [], people: all.size, hidden: 0, alive: 0, unread: [...unread.values()].sort((a, b) => b.n - a.n) };
      const dated = agreedAt.some((c) => c.filled > 0);
      for (const [mail, p] of all) {
        let told = false;
        const put = (to: ImportRow[], more: Partial<ImportRow> = {}) => { to.push({ ...(told ? { email: mail } : p.row), ...more }); told = true; };
        if (HIDDEN.test(mail)) s.hidden++;
        const never = p.never || (plan.means === "never" && p.meant), no = p.no || (plan.means === "said_no" && p.meant);
        if (never) put(s.never);
        if (no) put(s.saidNo);
        if (never || no) continue;
        if (plan.means === "never") { s.alive++; s.people--; }
        else if (plan.means === "said_no") put(p.list ? s.lists : s.against);
        else {
          if (plan.means === "people") { const at = p.at ? { at: p.at } : {}; if (!p.yes) put(s.neither); else if (ROLES.has(mail.slice(0, mail.indexOf("@")))) put(s.roles, at); else put(p.at || !dated ? s.agreed : s.undated, at); }
          if (p.seen || plan.means === "seen") s.seen.push({ email: mail, ...(p.seen ? { at: p.seen } : {}) });
        }
      }
      return s;
    },
  };
}
const newKey = (c: Column) => `new_${c.at}`;
/** New fields have been made: what's kept under a stand-in goes under their keys now. */
export function nameFields(s: Sorted, columns: readonly Column[], keys: ReadonlyMap<number, string>): void {
  const swap = columns.filter((c) => c.means === "field" && !c.field?.key && keys.has(c.at)).map((c) => [newKey(c), keys.get(c.at)!] as const);
  if (swap.length) for (const to of [s.never, s.saidNo, s.agreed, s.neither, s.against, s.roles, s.lists, s.undated]) for (const { attrs } of to) if (attrs) for (const [from, key] of swap) if (from in attrs) { attrs[key] = attrs[from]; delete attrs[from]; }
}

/* ------------------------------ what's sent, in order ------------------------------ */
export interface Answers {
  file: string; brandId: number | null; /** null: not sure they agreed, so nobody in it is subscribed */ basis: Basis | null; told: string; /** for people the file gives no day for */ dated: string | null; /** a list they're put on */ audienceId?: number | null;
  /** the ones for somebody to decide. Till they have, a no is a no and a yes isn't one */ against?: "no" | "out"; roles?: "in" | "out"; lists?: "no" | "out"; undated?: "yes" | "neither";
}
export interface Part { source: NewSource; rows: ImportRow[] }
/** One file, as up to five of its own in the database, the noes first: half an import then never leaves somebody in who said no.
 *  A row can say no for itself but not that it's unsure, so who agreed and who didn't can't be in one. */
export function partsOf(s: Sorted, a: Answers): Part[] {
  // (not sure how they agreed: nobody gets anything, so there's nobody to leave out)
  const sure = a.basis !== null, no = [...s.saidNo, ...(a.against === "out" ? [] : s.against), ...(a.lists === "no" ? s.lists : [])], agreed = [...s.agreed, ...(a.undated === "yes" ? s.undated : []), ...(a.roles === "in" || !sure ? s.roles : [])], rest = a.undated === "yes" ? s.neither : [...s.neither, ...s.undated];
  const people = { means: "people" as const, brandId: a.brandId, audienceId: a.audienceId ?? null }, none = { basis: null, told: "", dated: null };
  const parts: [string, ImportRow[], Omit<NewSource, "kind" | "name" | "rowsTotal">][] = [
    ["never to be emailed", s.never, { ...none, means: "never", brandId: null }],
    ["people who unsubscribed", no, { ...none, means: "said_no", brandId: a.brandId }],
    ["people who agreed", sure ? agreed : [], { ...people, basis: a.basis, told: cut(a.told.trim(), 2000), dated: a.dated }],
    ["people who haven’t agreed", sure ? rest : [...agreed, ...rest], { ...none, ...people }],
    ["when they last clicked", s.seen, { ...none, means: "seen", brandId: null, dated: a.dated }],
  ];
  const some = parts.filter(([, rows]) => rows.length), file = a.file.trim() || "A file";
  return some.map(([what, rows, x]) => ({ source: { ...x, kind: "file", name: some.length > 1 ? `${cut(file, 160)}: ${what}` : cut(file, 200), rowsTotal: rows.length }, rows }));
}
