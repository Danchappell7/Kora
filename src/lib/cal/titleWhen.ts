/* ============================================================
   KANBO — Calendar: what a title says of when (pure): a day or
   several, a beginning with its end, a length, how it repeats, and
   birthdays. The words for one day, one time and a length are read
   by Kanbo's own reader (lib/nlp); what it has no fields for is
   read here. Never half a time: what's understood is marked in the
   title, and if anything beside the marks still looks like a day, a
   time or a repeat (SOLE, BESIDE), all of it stays words.
   ============================================================ */
import type { Recurrence } from "../../data/types";
import { parseDateText, parseTask, tidyTitle, type NlpKind } from "../nlp";
import { addDays, addMonths, daysFrom, isDay, monthOf, weekdayOf } from "./days";
import type { Repeat } from "./repeat";

export interface TitleWhen {
  /** the title without them */
  title: string;
  day?: string;
  /** so many whole days from there */
  days?: number;
  /** null: the whole day */
  minute?: number | null;
  length?: number; repeat?: Repeat;
  /** the words themselves */
  said: string[];
}
export interface TitleHow {
  /** a repeat without a day of its own begins on the first that fits, from here */
  from?: string;
  /** for a task: one day, and only the ways a task repeats */
  task?: boolean;
}

/* ---- the words ---- */
const WEEK: Record<string, number> = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 }, YEAR = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const NUMBER: Record<string, number> = { a: 1, one: 1, other: 2, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12 }, NTH: Record<string, number> = { first: 1, "1st": 1, second: 2, "2nd": 2, third: 3, "3rd": 3, fourth: 4, "4th": 4, last: -1 };
const WD = "(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tues|tue|weds|wed|thurs|thur|thu|fri|sat|sun)", MO = String.raw`(?:january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec)\.?`;
const D = String.raw`\d{1,2}(?:st|nd|rd|th)?`, DMO = String.raw`${D}\s+(?:of\s+)?${MO}(?:\s+\d{4})?`, MOD = String.raw`${MO}\s+${D}(?:,?\s+\d{4})?`, NN = String.raw`\d{1,2}/\d{1,2}(?:/\d{4})?`, ISO = String.raw`\d{4}-\d{2}-\d{2}`;
/** one day, however it's written ("fri 12 march" is one too) */
const DATE = `(?:${DMO}|${MOD}|${NN}|${ISO})`, FULL = String.raw`${WD}\b,?\s+(?:the\s+)?${DATE}`, DAY = String.raw`(?:${FULL}|${DATE}|(?:this\s+|next\s+)?${WD}|today|tomorrow)`;
const TO = String.raw`\s*(?:-|–|—|to(?=\s)|till?(?=\s)|until(?=\s)|through(?=\s))\s*`, N = String.raw`(?:\d{1,2}|two|three|four|five|six|seven|eight|nine|ten|twelve)`, ALSO_ON = String.raw`(?:\s*(?:,|&|/|\+)\s*(?:and\s+)?|\s+(?:and\s+)?)`, DAYS = `${WD}s?(?:${ALSO_ON}${WD}s?)*`;
// (a word of its own: "today's", "sat-nav" and "Q3" are others)
const BEFORE = String.raw`(?<![\p{L}\p{N}_'’./-])`, AFTER = String.raw`(?![\p{L}\p{N}_'’]|[-./]\p{L}|[./:-]\d)`;
const re = (s: string) => new RegExp(BEFORE + s + AFTER, "giu");

const CLOCK = String.raw`(noon|midday|midnight|\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)?)`;
/** what follows a number that counts something, or is one in a street: no end of a time ("7pm - 4 people", "2pm - 12 Mill Lane") */
const COUNTS = String.raw`\s*\d{1,3}\s+(?:people|persons?|guests?|adults|kids|children|seats?|places?|desks?|tables?|rooms?|pages?|chapters?|items?|boxes|questions|slides|points|options|copies|days?|weeks?|months?|years?|nights?|times|MO|(?:\p{Lu}\p{L}+\s+){1,3}(?:Street|St|Lane|Road|Rd|Avenue|Ave|Square|Place|Court|Way|Hill|Park|House|Row|Close|Gardens|Terrace|Yard|Works))(?![\p{L}])`.replace("MO", MO);
const counts = (s: string) => new RegExp(`^${COUNTS}`, "u").test(s);
const RANGE = new RegExp(String.raw`(^|[\s(,])((?:at|from)\s+)?${CLOCK}\s*(?:-|–|—|to(?=\s)|till?(?=\s)|until(?=\s))\s*${CLOCK}(?![\p{L}\p{N}_'’:.-]*[\p{L}\p{N}])`, "giu"), BETWEEN = new RegExp(String.raw`(^|[\s(,])(between\s+)${CLOCK}\s+and\s+${CLOCK}(?![\p{L}\p{N}_'’:.-]*[\p{L}\p{N}])`, "giu");
const LONG = String.raw`(?:\d+(?:\.\d+)?\s*(?:h|hrs?|hours?|m|mins?|minutes?)|half\s+an\s+hour|an\s+hour)`;

/* ---- hours ---- */
/** one end of it. sure: it says which half of the day it's in */
function endOf(words: string): { at: number; twelve: boolean; sure: boolean } | null {
  const w = words.toLowerCase().trim(); if (w === "noon" || w === "midday") return { at: 720, twelve: true, sure: true }; if (w === "midnight") return { at: 0, twelve: true, sure: true };
  const [, h, m, half] = /^(\d{1,2})(?:[:.](\d{2}))?\s*([ap])?/.exec(w)!, hour = +h, min = +(m ?? 0); if (min > 59 || hour > 23 || (half && (hour < 1 || hour > 12))) return null;
  return half ? { at: (hour % 12) * 60 + min + (half === "p" ? 720 : 0), twelve: true, sure: true } : { at: hour * 60 + min, twelve: hour >= 1 && hour <= 12, sure: false };
}
/** "2-4pm", "7pm to 11pm", "10am to noon", "at 2-4", "14:00-15:30". Two numbers that say nothing of a time ("rooms 2-4") are left alone */
function rangeIn(title: string): { a: number; b: number; minute: number; length: number } | null {
  for (const m of [...title.matchAll(BETWEEN), ...title.matchAll(RANGE)]) {
    const a = endOf(m[3]), b = endOf(m[4]), at = /^at/i.test(m[2] ?? ""); if (!a || !b || !(a.sure || b.sure || at || /\d:\d/.test(m[0]))) continue;
    if (!b.sure && counts(title.slice(m.index! + m[0].length - m[4].length))) continue;
    let start = a.at, end = b.at;
    // (the one that doesn't say takes the other's half of the day, if that leaves them in order)
    if (!a.sure && b.sure && a.twelve) { const last = end || 1440, near = (start % 720) + (last > 720 || end === 720 ? 720 : 0); start = near < last ? near : near % 720; }
    else if (!a.sure && !b.sure && at && !/[:.]/.test(m[3]) && start >= 60 && start <= 360) start += 720;   // ("at 2" is the afternoon: lib/nlp)
    if (!b.sure && b.twelve) { const near = (end % 720) + (start >= 720 ? 720 : 0); end = !a.sure && end > start ? end : near > start ? near : (near + 720) % 1440; }
    const length = end > start ? end - start : end - start + 1440, from = m.index! + m[1].length; if (length > 16 * 60) continue;
    return { a: from, b: m.index! + m[0].trimEnd().length, minute: start, length };
  }
  return null;
}

/* ---- days ---- */
const weekday = (w: string) => WEEK[w.toLowerCase().replace(/^(?:this|next)\s+/, "").slice(0, 3)], isWeekday = (w: string) => new RegExp(`^(?:this\\s+|next\\s+)?${WD}s?$`, "i").test(w.trim());
const onOrAfter = (day: string, wd: number) => addDays(day, (wd - weekdayOf(day) + 7) % 7), pad = (n: number | string) => String(n).padStart(2, "0");
/** the day and the month in such words, and the year if they have one */
function partsOf(words: string): { d: number; m: number; y?: number } | null {
  const w = words.toLowerCase(), n = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?$/.exec(w); if (n) return { d: +n[1], m: +n[2], ...(n[3] ? { y: +n[3] } : {}) };
  const mon = new RegExp(MO, "i").exec(w), y = /\d{4}$/.exec(w), d = /(?:^|\s)(\d{1,2})(?:st|nd|rd|th)?(?=[\s,]|$)/.exec(w); if (!mon || !d) return null;
  return { d: +d[1], m: YEAR.indexOf(mon[0].slice(0, 3)) + 1, ...(y ? { y: +y[0] } : {}) };
}
function dayOf(words: string, today: string): string | null {
  const full = new RegExp(String.raw`^(${WD}),?\s+(?:the\s+)?(?=.*\d)`, "i").exec(words.trim());
  // (a weekday with its date: if that's another weekday, nobody can say which of the two is meant)
  if (full) { const day = dayOf(words.trim().slice(full[0].length), today); return day && weekdayOf(day) === weekday(full[1]) ? day : null; }
  const w = words.trim(), p = partsOf(w);
  if (p) { for (const y of p.y ? [p.y] : [+today.slice(0, 4), +today.slice(0, 4) + 1]) { const day = `${y}-${pad(p.m)}-${pad(p.d)}`; if (isDay(day) && (p.y || daysFrom(day, today) <= 31)) return day; } return null; }
  return parseDateText(w, midnight(today))?.date?.slice(0, 10) ?? null;
}
/** the last of several: the next such day after the first */
function lastOf(words: string, first: string, today: string): string | null {
  const w = words.trim(), full = new RegExp(String.raw`^(${WD}),?\s+(?:the\s+)?(?=.*\d)`, "i").exec(w); if (isWeekday(w)) return onOrAfter(addDays(first, 1), weekday(w));
  if (full) { const day = lastOf(w.slice(full[0].length), first, today); return day && weekdayOf(day) === weekday(full[1]) ? day : null; }
  const p = partsOf(w); if (!p || p.y) return dayOf(w, today);
  return [0, 1].map((n) => `${+first.slice(0, 4) + n}-${pad(p.m)}-${pad(p.d)}`).find((d) => isDay(d) && d > first) ?? null;
}
// (that reader counts from a Date at this device's midnight: only its day is read)
const midnight = (day: string) => new Date(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10));

/* ---- repeats ---- */
const count = (w: string | undefined) => (w ? NUMBER[w.toLowerCase()] ?? +w : 1);
/** the first day such a rule has, from a day on */
function firstOf(r: Repeat, from: string): string {
  for (let d = from, i = 0; i < 800; i++, d = addDays(d, 1)) {
    const by = r.by; if (r.every === "day" || r.every === "year" || (r.every === "week" && (!r.on || r.on.includes(weekdayOf(d))))) return d;
    if (r.every === "month" && (!by || ("day" in by ? (by.day === -1 ? monthOf(addDays(d, 1)) !== monthOf(d) : +d.slice(8) === by.day) : weekdayOf(d) === by.weekday && (by.nth === -1 ? monthOf(addDays(d, 7)) !== monthOf(d) : Math.ceil(+d.slice(8) / 7) === by.nth)))) return d;
  }
  return from;
}
/** the same for a task, which has five of them */
export function taskRepeat(r: Repeat): Recurrence | null {
  if (r.until || r.count) return null;
  const all = r.every === "week" && r.on?.length === 5 && !r.on.includes(0) && !r.on.includes(6);
  return r.every === "day" && r.n === 1 ? "daily" : all && r.n === 1 ? "weekdays" : r.every === "week" && (r.on?.length ?? 1) === 1 && r.n <= 2 ? (r.n === 1 ? "weekly" : "biweekly") : r.every === "month" && r.n === 1 && (!r.by || ("day" in r.by && r.by.day > 0)) ? "monthly" : null;
}
type Rule = Omit<Repeat, "on" | "by"> & Pick<Repeat, "on" | "by"> & { /** the day it names itself: "every year on 12 march" */ day?: string };
const onDays = (w: string) => [...new Set([...w.matchAll(new RegExp(WD, "gi"))].map((m) => weekday(m[0])))];
const nthIn = (nth: string, what: string): NonNullable<Repeat["by"]> => { const n = NTH[nth.toLowerCase()]; return /^day$/i.test(what) ? { day: n } : { nth: n, weekday: weekday(what) }; };
/** "first monday", "last day", "15th", "first" (of every month) */
const byIn = (nth?: string, what?: string, date?: string, edge?: string): NonNullable<Repeat["by"]> | null => (nth && what ? nthIn(nth, what) : edge ? { day: NTH[edge.toLowerCase()] } : date && +date >= 1 && +date <= 31 ? { day: +date } : null);
const NTHS = `(${Object.keys(NTH).join("|")})`, EVERY = String.raw`(?:every|each)\s+`, SO_MANY = String.raw`(?:(\d+|${N}|other)\s+)?`, ON = String.raw`(?:on\s+)?(?:the\s+)?`, ORD = String.raw`\d{1,2}(?:st|nd|rd|th)`;
// ("monthly" is as often a word of the title: it counts where nothing but a time comes after it)
const LAST = String.raw`(?=\s*(?:$|[,.;:!?)]|\d|(?:at|from|until|till?|for|starting|noon|midday)\s))`;
const CLOCKY = String.raw`(?:at\s+|from\s+)?(?:\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm)?|noon|midday)(?![\p{L}\p{N}])`;
const RULES: [RegExp, (m: RegExpExecArray, today: string) => Rule | null][] = [
  [re(String.raw`${ON}(?:${NTHS}\s+(${WD}|day)|(\d{1,2})(?:st|nd|rd|th|(?=\s+of\s))|(first|last)(?=\s+of\s))(?:\s+(?:of|in))?\s*,?\s+(?:${EVERY}${SO_MANY}months?|monthly${LAST})`), (m) => { const by = byIn(m[1], m[2], m[3], m[4]); return by && { every: "month", n: count(m[5]), by }; }],
  [re(String.raw`(?:${EVERY}${SO_MANY}months?|monthly)\s*,?\s+(?:${ON}(?:${NTHS}\s+(${WD}|day)|(\d{1,2})(?:st|nd|rd|th))${LAST}|on\s+(?:the\s+)?(\d{1,2})(?![\p{L}]))`), (m) => { const by = byIn(m[2], m[3], m[4] ?? m[5]); return by && { every: "month", n: count(m[1]), by }; }],
  [re(String.raw`(?:${EVERY}(?:${SO_MANY}weeks?|(fortnight))|(weekly)|(fortnightly|biweekly))\s+(?:on\s+)?(${DAYS})`), (m) => ({ every: "week", n: m[2] || m[4] ? 2 : count(m[1]), on: onDays(m[5]) })],
  [re(String.raw`${EVERY}(?:(other)\s+)?(${DAYS})`), (m) => ({ every: "week", n: count(m[1]), on: onDays(m[2]) })],
  // ("on mondays", "mondays 10am", "10am mondays")
  [re(String.raw`(?:on\s+(${WD}s(?:${ALSO_ON}${WD}s?)*)|(${WD}s(?:${ALSO_ON}${WD}s?)*)(?=\s*,?\s*${CLOCKY})|(?<=\d(?:\s?(?:am|pm))?,?\s)(${WD}s(?:${ALSO_ON}${WD}s?)*))`), (m) => ({ every: "week", n: 1, on: onDays(m[1] ?? m[2] ?? m[3]) })],
  [re(String.raw`(?:${EVERY}${SO_MANY}years?\s+on\s+|${EVERY})(${DMO}|${MOD})`), (m, today) => { const day = dayOf(m[2], today); return day ? { every: "year", n: count(m[1]), day } : null; }],
  [re(String.raw`(?:${EVERY}weekdays?|on\s+weekdays)`), () => ({ every: "week", n: 1, on: [1, 2, 3, 4, 5] })],
  [re(String.raw`${EVERY}(?:${SO_MANY}(day|week|month|year)s?|(fortnight))`), (m) => (m[3] ? { every: "week", n: 2 } : { every: m[2].toLowerCase() as Repeat["every"], n: count(m[1]) })],
];
/** a word that's as often one of the title's own: it says how often only at the end of it, or beside a day or a time ("Team sync weekly 10am") */
const OFTEN: Record<string, Rule> = { daily: { every: "day", n: 1 }, everyday: { every: "day", n: 1 }, weekdays: { every: "week", n: 1, on: [1, 2, 3, 4, 5] }, weekly: { every: "week", n: 1 }, fortnightly: { every: "week", n: 2 }, biweekly: { every: "week", n: 2 }, monthly: { every: "month", n: 1 }, yearly: { every: "year", n: 1 }, annually: { every: "year", n: 1 } };

/* ---- birthdays ---- */
/** "Theo's birthday", "Birthday of Ada Park": the day itself. "Ada's birthday party", "Buy a card for…" and "40th birthday" are things of one day */
const birthday = (title: string) => (/^(?:\S+\s+){1,4}(?:birthday|b-?day)[^\p{L}\p{N}]*$/iu.test(title) || /^(?:birthday|b-?day)\s+of\s+\S/i.test(title)) && !/^(?:plan|buy|get|order|book|organi[sz]e|prepare|ring|call|remember|celebrate|card|gift|present|post|send)\s/i.test(title) && !/\d/.test(title);

/* ---- hours that say nothing of themselves ---- */
/** "12-1", "9 to 5": numbers, until they stand with a day */
const BARE = new RegExp(String.raw`(?<![\p{L}\p{N}_'’.:/#£$€+-])(?:(?:from\s+)?(\d{1,2})(?:[:.]([0-5]\d))?\s*(?:-|–|—|to(?=\s)|till?(?=\s)|until(?=\s))\s*|between\s+(\d{1,2})(?:[:.]([0-5]\d))?\s+and\s+)(\d{1,2})(?:[:.]([0-5]\d))?${AFTER}(?!\s*%)`, "giu");
/** what a number belongs to that comes after it: "rooms 2-4", "version 1-2" */
const NUMBERED = /(?<!\p{L})(?:rooms?|chapters?|ch|pages?|pp?|parts?|steps?|phases?|stages?|levels?|questions?|q|qs|exercises?|sections?|units?|lessons?|modules?|weeks?|days?|nights?|items?|points?|slides?|tables?|desks?|seats?|rows?|gates?|platforms?|bays?|floors?|houses?|flats?|nos?|numbers?|grades?|years?|ages?|aged|tickets?|episodes?|eps?|volumes?|vols?|books?|sets?|versions?|v|figures?|appendi\p{L}+|verses?|issues?|sprints?|groups?|teams?|lines?|lanes?|won|lost|beat|drew|score|under|sizes?|options?|series|seasons?|acts?|scenes?|rounds?|top)\.?\s*$/iu;
/** its minute, as a day has it: eight to eleven is the morning, twelve noon, one to seven the afternoon */
const hourOf = (h: string, m = "0") => (+h >= 1 && +h <= 12 ? (+h >= 8 && +h < 12 ? +h : (+h % 12) + 12) * 60 + +m : null);

/* ---- what may not be left over ---- */
// (what was taken is marked: T a time, Y a day or a repeat. L: the weekday a title begins with)
const T = "\u0001", Y = "\u0002", L = "\u0003", END = String.raw`(?![\p{L}\p{N}_'’]|[-/.]\p{L})`, LINK = String.raw`(?:-|–|—|&|/|\+|,|(?:to|till?|until|and|or)(?=\s))`;
// (sat and sun are words of their own too: "sun cream", "sat nav")
const A_WD = String.raw`(?:(?!(?:sat|sun)(?![\p{L}]))${WD}|(?:sat|sun)(?=\s*(?:$|[,.;:!?)/&+–—-]|\d|[${T}${Y}]|(?:at|from|and|or|to|until)\s))|(?<=(?:this|next|last|on|and|or|to|[,/&+–—-])\s*)(?:sat|sun))`;
const A_TIME = String.raw`(?:\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)|(?:[01]?\d|2[0-3]):[0-5]\d|\d{1,2}\s*o[’']?clock|(?:half|quarter)\s+(?:past|to)\s+\p{L}*\d*)`;
const A_DAY = String.raw`(?:${DMO}|${MOD}|${ISO}|(?=\d+/\d+/\d|\d\d/|\d/\d\d)(?:0?[1-9]|[12]\d|3[01])/(?:0?[1-9]|1[0-2])(?:/\d{2,4})?|${A_WD}|(?:mon|tues|wednes|thurs|fri|satur|sun)days|today|tomorrow|tonight|next\s+(?:week|month|weekend)|th(?:is|e)\s+weekend)`;
const UNIT = `(?:${WD}|${MO}|days?|weeks?|months?|years?|quarters?|hours?|minutes?|mornings?|afternoons?|evenings?|nights?|weekends?|fortnights?)`, FIRST = `(?:${Object.keys(NTH).join("|")}|fifth|${ORD})`;
/** it looks like a day, a time or a repeat wherever it stands */
const SOLE = [
  String.raw`(?:${A_TIME}|${A_DAY})`, String.raw`(?:every|each)\s+(?:\d|${FIRST}|other|couple|few|single|eleven|${UNIT})`,
  String.raw`(?:once|twice|(?:${N}|\d+)\s+(?:times|days|mornings|evenings|nights))\s+(?:a|per|every|each)\s+${UNIT}`, String.raw`at\s+half\s+\d{1,2}`, String.raw`(?:for\s+)?0\s+(?:times|${UNIT}|min|mins|h|hrs?)`,
].map((s) => new RegExp(String.raw`(?<![\p{L}\p{N}_'’.:/#£$€+-]|\p{L}-)${s}${END}`, "iu"));
/** and this does beside what was read */
const BESIDE = [
  String.raw`[${T}${Y}]\s*${LINK}\s*(?:noon|midday|midnight|${A_TIME})${END}`, String.raw`(?<![\p{L}])(?:noon|midday|midnight)\s*${LINK}\s*[${T}${Y}]`, String.raw`${L}\s*${LINK}\s*[${T}${Y}]`, String.raw`[${T}${Y}]\s*,?\s*(?:till?|until)(?![\p{L}'’-])`,
  String.raw`\d(?:st|nd|rd|th)?(?:-|–|\s*[&+]\s*|\s+(?:to|till?|until|and|or)\s+)[${T}${Y}]`, String.raw`(?<![\p{L}])(?:every|each)\s+[${T}${Y}]`, String.raw`(?<![\p{L}])(?:till?|until|before|after)\s+[${T}${Y}]`, String.raw`${T}\s*(?:(?:-|–|—|to)\s*(?:late|close|closing|whenever|open)|-?\s?ish|onwards?)(?![\p{L}])`,
  String.raw`[${T}${Y}]\s*,?\s*(?:except|excluding|but\s+not|apart\s+from|without)(?![\p{L}])`, String.raw`[${T}${Y}]\s*for\s+(?:${N}|an?)\s+(?:nights?|days?|weeks?|months?|years?)(?![\p{L}])`,
  // ("the first monday of the month": of this one, or of every one?)
  String.raw`(?<![\p{L}\p{N}])(?:first|second|third|fourth|fifth|[1-5](?:st|nd|rd|th)|last)\s+(?:(?:\p{L}+\s+)?(?:day|weekday|weekend|week)\s+(?:of\s+|in\s+)?)?${Y}`,
  String.raw`[${Y}${L}]\s*,?\s*(?:on\s+)?(?:the\s+)?(?:${ORD}|${NTHS}|\d{1,2}[.:]\d{2}|\d{1,2}(?:\d{2})?[^\p{L}\p{N}]*$)${END}`, String.raw`${Y}\s+(?:of|in)\s+(?:the|this|that|next|each|every)\s+${UNIT}`,
  String.raw`[${T}${Y}]\s*,?\s*(?:${Object.keys(OFTEN).join("|")}|quarterly|hourly|nightly|bimonthly|weekends)(?=\s*(?:$|[,.;:!?)${T}${Y}]))`, String.raw`(?<![\p{L}])(?:${Object.keys(OFTEN).join("|")}|quarterly|hourly|nightly|bimonthly|weekends)\s*(?:at\s+)?[${T}${Y}]`,
].map((s) => new RegExp(s, "iu")).concat(new RegExp(String.raw`${T}\s*\(?(?:E[SD]?T|C[SD]T|M[SD]T|P[SD]?T|GMT|BST|CES?T|UTC|IST|JST|AE[SD]T|(?:\p{Lu}\p{L}+\s+){1,2}time|local\s+time)(?![\p{L}])`, "u"));   // (another zone's)
const half = (s: string) => SOLE.some((r) => r.test(s)) || BESIDE.some((r) => r.test(s)) || [...s.matchAll(new RegExp(String.raw`${T}\s*(?:-|–|—|(?:to|till?|until)(?=\s))(?=\s*\d)`, "giu"))].some((m) => !counts(s.slice(m.index! + m[0].length)));

/** the part of a day after a day, or after "at 7": "friday evening", "7 in the evening" */
const PART = new RegExp(String.raw`(?:(?<=${Y}\s+)|(?<=${T}\s+)in\s+the\s+)(?:in\s+the\s+|at\s+)?(morning|afternoon|evening|night)(?=\s*(?:$|[,.;:!?)(${T}${Y}\d]|(?:at|from|with|in|on|for|between)\s))`, "iu");
/** days with a name that has a weekday in it, and things that begin like one */
const NAMED = new RegExp(String.raw`(?<![\p{L}])(?:black|good|easter|cyber|giving|shrove|ash|maundy|whit)\s+${WD}(?![\p{L}])|^\s*(?:sat\s?-?nav|sun\s+(?:cream|hat|lotion|bed|lounger|terrace|deck|shade|tan|screen|salutations?))(?![\p{L}])`, "iu");

/** null: nothing, or nothing but that */
export function titleWhen(title: string, today: string, how: TitleHow = {}): TitleWhen | null {
  if (!title.trim()) return null;
  // (numbers that only look like one are covered up. The places of the letters stay the same all along)
  let text = title.replace(/(?<![\d/])24\/7(?![\d/])|\b\d{1,2}-to-\d{1,2}\b|\b\d{1,2}-\d{1,2}-\d{1,2}\b/gi, (s) => "x".repeat(s.length)), marked = text;
  const said: string[] = [], took: [number, number][] = [];
  const take = (a: number, b: number, as: string) => { said.push(title.slice(a, b).trim()); took.push([a, b]); text = text.slice(0, a) + " ".repeat(b - a) + text.slice(b); marked = marked.slice(0, a) + as.repeat(b - a) + marked.slice(b); };
  const find = (r: RegExp) => { r.lastIndex = 0; return r.exec(text); }, takeIt = (m: RegExpExecArray, as = Y) => take(m.index + /^[\s,]*/.exec(m[0])![0].length, m.index + m[0].length, as);

  text = text.replace(/\p{L}[\p{L}\d-]*\.\p{L}{2,}/gu, (s) => "x".repeat(s.length));   // (an address: "monday.com")
  const called = NAMED.exec(text); if (called) { const at = called.index, to = at + called[0].length; text = text.slice(0, at) + "x".repeat(to - at) + text.slice(to); marked = text; }
  let rule: Rule | null = null, start: string | null = null, days: number | undefined, goes: ((first: string) => string) | null = null;   // (goes: "for 6 weeks", from its first day)
  for (const [r, of] of RULES) { const m = find(r), got = m && of(m, today); if (got) { if (got.n < 1) return null; rule = got; takeIt(m!); break; } }   // ("every 0 days")
  const range = rangeIn(text); if (range) {
    // (the end wins: a length beside it is taken out with it, and says nothing more)
    take(range.a, range.b, T); const m = find(re(String.raw`for\s+${LONG}`)) ?? find(re(LONG)); if (m && (/^for/i.test(m[0]) || new RegExp(`${T}\\s*$`).test(marked.slice(0, m.index)))) takeIt(m, T);
  }
  const ends = (base: Rule) => {
    const until = find(re(String.raw`,?\s*(?:until|till?)\s+(${DAY})`)) ?? find(re(String.raw`(?:until|till?)\s+(${DAY})`)), day = until && dayOf(until[1], today); if (day) { base.until = day; takeIt(until!); return; }
    const times = find(re(String.raw`(?:for\s+)?(${N})\s+times`)); if (times) { base.count = count(times[1]); if (base.count) takeIt(times); return; }
    const on = find(re(String.raw`for\s+(${N}|a)\s+(day|week|month|year)s?`)); if (on) { const n = count(on[1]), u = on[2].toLowerCase(); goes = (first) => addDays(u === "day" ? addDays(first, n) : u === "week" ? addDays(first, 7 * n) : addMonths(first, u === "month" ? n : 12 * n), -1); takeIt(on); }
  };
  if (rule) { if (rule.every === "month" && !rule.by && new RegExp(String.raw`(?<![\p{L}\p{N}])(?:${ORD}|\d{1,2}\s+of)\s*${Y}`, "iu").test(marked)) return null; ends(rule); const m = find(re(String.raw`(?:from|starting|starts)\s+(?:on\s+)?(${DAY})(?:${TO}(${DAY}))?`)), day = m && dayOf(m[1], today); if (day) { const last = m![2] ? lastOf(m![2], day, today) : null; if (m![2] && (!last || last <= day || rule.until || rule.count)) return null; if (last) rule.until = last; start = day; takeIt(m!); } }

  // several whole days
  for (const [r, of] of [
    [re(String.raw`(?:from\s+)?(${D})${TO}(${D}\s+(?:of\s+)?(${MO})(?:\s+(\d{4}))?)`), (m: RegExpExecArray) => [`${m[1]} ${m[3]}${m[4] ? ` ${m[4]}` : ""}`, m[2]]],
    [re(String.raw`(?:from\s+)?(${MO})\s+(${D})${TO}(${D})(?:,?\s+(\d{4}))?`), (m: RegExpExecArray) => [`${m[2]} ${m[1]}${m[4] ? ` ${m[4]}` : ""}`, `${m[3]} ${m[1]}${m[4] ? ` ${m[4]}` : ""}`]],
    [re(String.raw`(?:from\s+)?(${DAY})${TO}(${DAY})`), (m: RegExpExecArray) => [m[1], m[2]]],
  ] as [RegExp, (m: RegExpExecArray) => string[]][]) {
    if (start) break; const m = find(r); if (!m) continue;
    const [a, z] = of(m), year = /\d{4}$/.exec(z), first = dayOf(year && !/\d{4}$/.test(a) && partsOf(a) ? `${a} ${year[0]}` : a, today), last = first && lastOf(z, first, today); if (!first || !last || last <= first || daysFrom(first, last) > 366 || (!/\d{4}$/.test(z) && monthOf(first).slice(5) === monthOf(last).slice(5) && monthOf(first) !== monthOf(last))) return null;   // ("28-3 march": from which month?)
    start = first; days = daysFrom(first, last) + 1; takeIt(m);
  }
  if (!start && !rule) {
    const m = find(re(String.raw`(?:(?:from|on)\s+)?(${DAY})\s+for\s+(${N}|a)\s+(day|week)s?`)), first = m && dayOf(m[1], today);
    if (first) { start = first; days = count(m![2]) * (m![3].toLowerCase() === "week" ? 7 : 1); takeIt(m!); }
  }

  // (a weekday with its date is one day)
  const now = find(re(String.raw`this\s+(morning|afternoon|evening)`)); if (now) takeIt(now);
  const full = start || now ? null : find(re(String.raw`(?:(?:on|by|due|due\s+(?:on|by))\s+)?(${FULL})`)), dated = full && dayOf(full[1], today); if (dated) takeIt(full!);
  const some: NlpKind[] = range ? [] : ["time", "duration"], p = parseTask(text, { kinds: dated || now || days ? some : ["date", ...some], today: midnight(today) });
  // (when it begins is said already: a second date isn't lost)
  if (start && p.spans.some((s) => s.kind === "date")) return null;
  let part = now?.[1].toLowerCase(), hour = "", ofWeek = false;
  for (const s of p.spans.filter((x) => x.kind === "date" || x.kind === "time" || x.kind === "duration")) {
    // (a day up to which isn't the day on which: a task is due by then, an event isn't)
    const words = title.slice(s.start, s.end); if (s.kind === "date" && !how.task && /^(?:until|till?|before)\s/i.test(words)) return null;
    if (s.kind === "time") hour = words; else if (/tonight$/i.test(words)) part = "night"; else if (s.kind === "date") ofWeek = isWeekday(words.replace(/^(?:due\\s+)?(?:by|on|for|due)\\s+/i, ""));
    const lead = s.kind === "duration" ? /(?<![\p{L}])for\s+$/iu.exec(text.slice(0, s.start))?.[0].length ?? 0 : 0;
    take(s.start - lead, s.end, s.kind === "date" ? Y : T);
  }
  const anHour = !range && !p.focusMin && find(re(String.raw`for\s+(half\s+)?an\s+hour`)); if (anHour) takeIt(anHour, T);
  let named = now ? today : dated || (p.spans.some((s) => s.kind === "date") ? p.dueDate?.slice(0, 10) ?? null : null), minute = range ? range.minute : p.dueTime ? +p.dueTime.slice(0, 2) * 60 + +p.dueTime.slice(3, 5) : undefined, length = range ? range.length : anHour ? (anHour[1] ? 30 : 60) : p.focusMin;
  if (range) hour = title.slice(range.a, range.b);
  // "… weekly 10am": beside what was read, or the last word there is
  if (!rule) for (const m of text.matchAll(re(`(${Object.keys(OFTEN).join("|")})`))) {
    const before = marked.slice(0, m.index!), after = marked.slice(m.index! + m[0].length);
    if (/(?:^|\s)(?:the|an?|our|my|this|your|last|next)\s+$/i.test(before) || !(/^[\s.,;:!?)]*$/.test(after) || new RegExp(`^\\s*(?:at\\s+)?[${T}${Y}]`).test(after) || new RegExp(`[${T}${Y}]\\s*$`).test(before))) continue;
    rule = { ...OFTEN[m[1].toLowerCase()] }; take(m.index!, m.index! + m[0].length, Y); ends(rule); break;
  }
  // the weekday a title begins with may be its name ("Monday standup"): it stays, and it's the day where nothing else says one
  const opens = new RegExp(`^\\s*(${WD})${END}`, "iu").exec(marked); if (opens) marked = marked.slice(0, opens[0].length - opens[1].length) + L.repeat(opens[1].length) + marked.slice(opens[0].length);
  // "12-1" with a day
  if (minute === undefined) for (const m of text.matchAll(BARE)) {
    const a = m.index!, z = a + m[0].length, before = marked.slice(0, a), after = marked.slice(z), on = new RegExp(`[${Y}]\\s*[,(]?\\s*(?:at\\s+)?$`).test(before), by = new RegExp(`^\\s*[,)]?\\s*${Y}`).test(after);
    if (NUMBERED.test(before) || counts(title.slice(z - m[5].length - (m[6] ? 3 : 0))) || (m[0].match(/\d+/g) ?? []).every((n, _, all) => n === all[0])) continue;
    if (!on && !by && !(new RegExp(`[${Y}${L}]`).test(before + after) && /^\s*(?:$|[,.;:!?)]|(?:with|in|at|on|for)\s)/i.test(after))) continue;
    // (beside a month they may be days of it)
    if ((on && new RegExp(`${MO}\\s*$`, "i").test(title.slice(0, a).replace(/[\s,(]+$/, ""))) || (by && new RegExp(`^[\\s,)]*${MO}(?![\\p{L}])`, "iu").test(title.slice(z)))) return null;
    const at = hourOf(m[1] ?? m[3], m[2] ?? m[4]), last = hourOf(m[5], m[6]); if (at === null || last === null) { if (on) return null; continue; }
    let end = last % 720; while (end <= at) end += 720; if (end > 1440 && end - at > 480) return null;
    minute = at; length = end - at; hour = m[0]; take(a, z, T); break;
  }
  // "friday evening at 7"
  const night = new RegExp(`^\\s*${L}+\\s+(morning|afternoon|evening|night)(?!\\p{L})`, "iu").exec(marked); if (night) part = night[1].toLowerCase();
  const its = PART.exec(marked); if (its) { if (minute === undefined) return null; part = its[1].toLowerCase(); take(its.index, its.index + its[0].length, Y); }
  if (part && minute !== undefined && !(part === "morning" ? minute < 780 : minute >= 720)) { if (part === "morning" || /[ap]\.?m|^(?:at\s+)?0/i.test(hour)) return null; minute += 720; }
  if (!took.length || half(marked) || re(String.raw`\d{1,2}\s*,\s*${DMO}`).test(title)) return null;   // ("12, 13 march")
  if (days && (named || minute !== undefined || length || (rule && rule.every !== "year"))) return null;
  // (the word's own day, where no other is said)
  if (opens && !named && !start && !rule?.on && !rule?.by && !rule?.day) { const at = how.from ?? today; named = weekdayOf(at) === weekday(opens[1]) ? at : dayOf(opens[1], today); said.push(opens[1]); ofWeek = true; } else if (called && /day$/i.test(called[0].trim()) && !named && !start && !rule) return null;
  // ("friday 5pm monthly": on that date, or on a Friday?)
  if (ofWeek && rule && (rule.every === "month" || rule.every === "year") && !rule.by && !rule.day) return null;

  const name = nameOf(title, took); if (!name) return null;
  let day = rule?.day ?? start ?? named ?? undefined, repeat: Repeat | undefined;
  if (rule) {
    const { day: own, ...r } = rule; if (own && named && named !== own) return null;
    const first = firstOf(r, day ?? how.from ?? today); if (goes) r.until = (goes as (d: string) => string)(first); if (r.until && r.until < first) return null;
    day = first; repeat = r.every === "week" && !r.on ? { ...r, on: [weekdayOf(first)] } : r.every === "month" && !r.by ? { ...r, by: { day: +first.slice(8) } } : r;
  } else if (!how.task && day && !days && minute === undefined && !length && birthday(name)) { repeat = { every: "year", n: 1 }; }
  const whole = days !== undefined || (!how.task && day && minute === undefined && !length && /\b(?:birthday|b-?day)[^\p{L}\p{N}]*$|^(?:birthday|b-?day)\s+of\s/iu.test(name) && (repeat?.every ?? "year") === "year");
  if (how.task && ((days ?? 1) > 1 || (repeat && !taskRepeat(repeat)))) return null;
  return { title: nameOf(title, took), ...(day ? { day } : {}), ...(whole ? { minute: null, days: days ?? 1 } : minute !== undefined ? { minute } : {}), ...(length ? { length } : {}), ...(repeat ? { repeat } : {}), said };
}
/** what's left of a title, without the words that only led to what was taken out of it */
function nameOf(title: string, took: [number, number][]): string {
  const first = Math.min(...took.map((t) => t[0])), last = Math.max(...took.map((t) => t[1])); let s = title;
  for (const [a, b] of took) s = s.slice(0, a) + " ".repeat(b - a) + s.slice(b);
  s = s.replace(/\(\s*\)|\[\s*\]/g, (x) => " ".repeat(x.length));
  const end = s.trimEnd().length; if (last > end) s = s.slice(0, end).replace(/(?:\s+(?:with|for|to|by|on|at|from|in|and|&|of|due)|\s*[-–—:,])\s*$/i, "");
  const open = s.length - s.trimStart().length; if (first < open) s = s.slice(open).replace(/^(?:(?:to|will|should|and|&)\s+|[-–—:,]\s*)/i, "");
  return tidyTitle(s);
}
