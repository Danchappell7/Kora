/* KANBO CRM KIT: a month laid out, and a typed clock time. Pure; the calendar sums are the engine's (time.ts). */
import { addDays, localDay, localTime, weekday, zonedTime } from "../../../supabase/functions/_shared/crm/time";
/** Six weeks of days, Monday first, around the month of `day`. */
export function monthGrid(day: string): string[] {
  const first = `${day.slice(0, 7)}-01`;
  const start = addDays(first, -weekday(first));
  return Array.from({ length: 42 }, (_, i) => addDays(start, i));
}
export const wallClock = (iso: string | Date, tz: string) => ({ day: localDay(iso, tz), time: localTime(iso, tz) });
export const momentOf = (day: string, time: string, tz: string): string => zonedTime(day, time, tz).toISOString();
/** Words that mean a different day tomorrow ("45 days ago", "end of month"), tidied for keeping in a filter; null for a day that stays put. */
export function movingWords(text: string): string | null {
  const s = text.trim().toLowerCase().replace(/\s+/g, " ");
  if (/^(today|tomorrow|yesterday)$/.test(s)) return s;
  const unit = "(day|week|month|quarter|year)s?";
  let m = new RegExp(`^(\\d{1,4}|an?|one) ${unit} (ago|from now|from today|time)$`).exec(s) ?? new RegExp(`^in (\\d{1,4}|an?|one) ${unit}$`).exec(s);
  if (m) { const n = /^\d/.test(m[1]) ? Number(m[1]) : 1, w = `${n} ${m[2]}${n === 1 ? "" : "s"}`; return m[3] === "ago" ? `${w} ago` : `in ${w}`; }
  m = /^(start|end) of (?:(this|next|last|the) )?(week|month|quarter|year)$/.exec(s);
  return m && !(m[1] === "end" && m[3] === "week") ? `${m[1]} of ${m[2] === "next" || m[2] === "last" ? m[2] : "this"} ${m[3]}` : null;
}
/** "9", "930", "9:30", "9.30pm", "14:05" → "09:30"; null when it isn't a time */
export function parseTime(text: string): string | null {
  const m = /^\s*(\d{1,2})(?:[:.\s]?(\d{2}))?\s*(am|pm|a|p)?\s*$/i.exec(text);
  if (!m) return null;
  let h = Number(m[1]); const min = Number(m[2] ?? 0);
  if (m[3]) { if (h < 1 || h > 12) return null; h = (h % 12) + (/^p/i.test(m[3]) ? 12 : 0); }
  return h > 23 || min > 59 ? null : `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}
