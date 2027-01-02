/* KANBO — Calendar: a day by its name ("12 march", "next friday", "in 3 weeks", "march 2026"), for the command menu and Go to a date. What's typed
   is read by Kanbo's one reader of dates (lib/nlp, which New task has too). That one is for the day something is due, so it looks ahead: what has
   been ("yesterday", "last friday"), "the 12th", a month or a year by itself, and a few ways of writing a date it has no use for are read or reworded here. */
import { parseDateText } from "../nlp";
import { addDays, addMonths, dayFull, isDay, monthFull, monthOf, weekdayOf, weekStartOf } from "./days";

export interface NamedDay { day: string; /** a whole month was said: its first day */ month?: true }
const MONTH = /^(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?(?:\s+\d{4})?$/i;
const WEEKDAY = /^(?:mon|tues?|wed(?:nes)?|thur?s?|fri|sat(?:ur)?|sun)(?:day)?\.?,?\s+(?=\d|[a-z]+\s+\d)/i;

const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"], COUNT = ["a", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
const many = (s: string) => (/^(?:an|one)$/.test(s) ? 1 : COUNT.indexOf(s) + 1 || +s);
const SOME = `(\\d{1,3}|an|one|${COUNT.join("|")}) ?(day|week|fortnight|month|year)s?`, AGO = new RegExp(`^${SOME} ago$`), IN = new RegExp(`^in ${SOME}$`);
const LAST = /^last (sun|mon|tue|wed|thu|fri|sat)(?:s|nes|rs|r|ur)?(?:day)?$/;
const by = (day: string, n: number, unit: string) => (unit === "month" ? addMonths(day, n) : unit === "year" ? addMonths(day, 12 * n) : addDays(day, n * (unit === "day" ? 1 : unit === "week" ? 7 : 14)));
/** what the reader of due dates doesn't read */
function besides(s: string, today: string): NamedDay | null {
  if (s === "yesterday") return { day: addDays(today, -1) };
  if (/^(?:the )?day before yesterday$/.test(s)) return { day: addDays(today, -2) };
  const year = /^(next|last) year$/.exec(s); if (year) return { day: `${+today.slice(0, 4) + (year[1] === "next" ? 1 : -1)}-01-01`, month: true };
  // (as "next week" and "next month" are read there: its Monday, and the same date)
  if (s === "last week") return { day: addDays(weekStartOf(today), -7) };
  if (s === "last month") return { day: addMonths(today, -1) };
  let m = LAST.exec(s); if (m) return { day: addDays(today, -((weekdayOf(today) - DAYS.indexOf(m[1]) + 6) % 7) - 1) };
  m = AGO.exec(s); if (m) return { day: by(today, -many(m[1]), m[2]) };
  m = IN.exec(s); if (m) return { day: by(today, many(m[1]), m[2]) };
  // (the next one there is: not every month has a 31st)
  m = /^(?:on )?(?:the )?(\d{1,2})(?:st|nd|rd|th)$/.exec(s);
  if (m) for (let i = 0; i < 3; i++) { const d = `${monthOf(addMonths(`${monthOf(today)}-01`, i))}-${m[1].padStart(2, "0")}`; if (isDay(d) && d >= today) return { day: d }; }
  return null;
}
/** 15.3.2027 and 15.3. (but not 15.3, which may be a time) */
const DOTS = /^(\d{1,2})\. ?(\d{1,2})\.(?: ?(\d{4}|\d{2}))?$/;

export function dayNamed(text: string, today: string): NamedDay | null {
  const typed = text.trim().replace(/\s+/g, " "); if (!typed || typed.length > 60) return null;
  const other = besides(typed.toLowerCase(), today); if (other) return other;
  const said = typed.replace(DOTS, (_, d: string, m: string, y?: string) => `${d}/${m}${y ? `/${y}` : ""}`);
  const on = new Date(+today.slice(0, 4), +today.slice(5, 7) - 1, +today.slice(8, 10)), month = MONTH.test(said);
  const day = (month ? parseDateText(`1 ${said}`, on) : parseDateText(said, on) ?? parseDateText(said.replace(WEEKDAY, ""), on))?.date;
  return day ? { day: day.slice(0, 10), ...(month ? { month: true as const } : {}) } : null;
}
/** "Friday 12 March", with the year when it isn't this one (or always) · "March 2026" */
export const namedWords = (d: NamedDay, today: string, year = false): string => (d.month ? monthFull(d.day) : `${dayFull(d.day)}${year || d.day.slice(0, 4) !== today.slice(0, 4) ? ` ${d.day.slice(0, 4)}` : ""}`);
