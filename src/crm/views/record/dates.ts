/* ============================================================
   KANBO CRM: days and times in the words people use. Pure; the
   viewer's own clock (local time) throughout, as the rest of Kanbo.
   ============================================================ */
import type { IsoDate } from "../../../../supabase/functions/_shared/crm/types";

const pad = (n: number) => String(n).padStart(2, "0");
export const isoDay = (d: Date): IsoDate => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
/** Midnight, local, of an ISO day or of a moment's day. */
export function dayOf(iso: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (m) return new Date(+m[1], +m[2] - 1, +m[3]);
  const d = new Date(iso);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}
/** Whole days from `now`'s day to that day: 0 today, 1 tomorrow, -1 yesterday. */
export const daysFrom = (iso: string, now: Date) =>
  Math.round((dayOf(iso).getTime() - new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) / 86400000);

/** "Today" · "Yesterday" · "Wednesday 23 December" · "2 October 2025" */
export function dayHeading(iso: string, now: Date): string {
  const n = daysFrom(iso, now);
  if (n === 0) return "Today";
  if (n === -1) return "Yesterday";
  if (n === 1) return "Tomorrow";
  const d = dayOf(iso);
  const sameYear = d.getFullYear() === now.getFullYear();
  return d.toLocaleDateString("en-GB", { ...(sameYear ? { weekday: "long" } : {}), day: "numeric", month: "long", ...(sameYear ? {} : { year: "numeric" }) }).replace(",", "");
}
/** the same, inside a sentence: "today" · "Wednesday 23 December" */
export const dayInSentence = (iso: string, now: Date): string => dayHeading(iso, now).replace(/^(Today|Yesterday|Tomorrow)$/, (w) => w.toLowerCase());
/** "14:05" */
export const clock = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
/** "Today, 14:05" · "Wed 23 Dec, 14:05" */
export function dayAndTime(iso: string, now: Date): string {
  const n = daysFrom(iso, now);
  const d = new Date(iso);
  const day = n === 0 ? "Today" : n === -1 ? "Yesterday" : n === 1 ? "Tomorrow"
    : d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", ...(d.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) }).replace(",", "");
  return `${day}, ${clock(iso)}`;
}
/** "45 min" · "1 h 30 min" */
export function minutes(n: number): string {
  const h = Math.floor(n / 60), m = Math.round(n % 60);
  return h ? (m ? `${h} h ${m} min` : `${h} h`) : `${m} min`;
}
/** A moment as the value of an <input type="datetime-local"> (local, to the minute). */
export const toLocalInput = (iso: string) => { const d = new Date(iso); return `${isoDay(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };

/** 820 KB · 3.4 MB */
export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1).replace(/\.0$/, "")} MB`;
}
/** The start of some longer writing on one line: its lines kept apart, cut between words. */
export function snippet(text: string, max = 180): string {
  const lines = text.split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
  const all = lines.reduce((a, l) => (!a ? l : /[.!?:;,…]$/.test(a) ? `${a} ${l}` : `${a} · ${l}`), "");
  if (all.length <= max) return all;
  const cut = all.slice(0, max), at = cut.lastIndexOf(" ");
  return `${cut.slice(0, at > max * 0.5 ? at : max).replace(/[\s·,;:.]+$/, "")}…`;
}
export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;

/** A name that has to fit in a short message. */
export const clip = (name: string, most = 48): string => (name.length > most ? `${name.slice(0, most - 1).trimEnd()}…` : name);
