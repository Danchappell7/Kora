/* ============================================================
   KANBO — Calendar: your booking links, kept once for the list beside
   the calendar and for the form they're made in. Nothing of it is
   shown until this server has both the tables (0070) and the function
   that takes the bookings: before that there's nothing to offer.
   ============================================================ */
import { useEffect, useSyncExternalStore } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { bookEndpoint } from "../../../lib/booking";
import { addDays, dayAt, instantOf, localZone } from "../../../lib/cal/days";
import { notYet } from "../../../lib/newPeople";
import { pageGoing } from "../../../lib/pageGoing";
import { supabase } from "../../../lib/supabase";
import { BOOKING_COLS, LINK_COLS, type Booking, type Link, type LinkDraft } from "./links";

/** The form that's open, kept here and not in the page: going to another page of Kanbo and back loses nothing that was filled in. */
export interface Form {
  /** each opening is a new one */
  n: number;
  first: LinkDraft; d: LinkDraft;
  /** the times that were drawn, as moments; and as they were at first (only where they're drawn) */
  offers?: LinkDraft["offers"]; began?: LinkDraft["offers"];
  made: Link | null; told: string | null; busy: boolean;
  /** what's wanted instead, while it asks whether to leave this one */
  next: LinkDraft | "close" | null;
}
export interface Desk {
  /** null: not known yet */
  ready: boolean | null;
  links: Link[]; bookings: Booking[];
  /** the link that's being made or changed */
  open: Form | null;
}
const NOTHING: Desk = { ready: null, links: [], bookings: [], open: null };
let state = NOTHING, opened = 0, whose = "", asked = 0, checked = 0, answers = false;
const heard = new Set<() => void>();
const set = (p: Partial<Desk>) => { state = { ...state, ...p }; heard.forEach((f) => f()); };
const db = (): SupabaseClient | null => supabase;
/** has something been filled in that isn't saved? */
export const changed = (f: Form): boolean => !f.made && (JSON.stringify(f.d) !== JSON.stringify(f.first) || (!!f.offers && JSON.stringify(f.offers) !== JSON.stringify(f.began)));
const start = (d: LinkDraft): Form => ({ n: ++opened, first: d, d, made: null, told: null, busy: false, next: null });
/** Opens the form for this link, or closes it. With something in it that isn't saved it asks first. */
export function openDesk(d: LinkDraft | null): void {
  const f = state.open;
  if (f?.busy || (f && d?.id && d.id === f.first.id)) return;
  if (f && changed(f)) set({ open: { ...f, next: d ?? "close" } }); else set({ open: d && start(d) });
}
/** the answer to that: leave it, for what was wanted */
export function leaveDesk(n?: number): void { if (n !== undefined && state.open?.n !== n) return; const next = state.open?.next; set({ open: next && next !== "close" ? start(next) : null }); }
/** something in the form, if it's still the one that's open */
export const putDesk = (n: number, p: Partial<Form>): void => { if (state.open?.n === n) set({ open: { ...state.open, ...p } }); };

/** What the database says when it says no, in words. */
export function saidBy(e: unknown): Error {
  const x = e as { code?: string; message?: string } | null;
  if (x?.code === "23505") return new Error("That address is taken. Try another one.");
  if (x?.code === "KB070" && x.message) return new Error(x.message);
  return new Error(notYet(e) ?? (x?.code === "42501" ? "You can’t make booking links with this account." : "That didn’t save. Check your connection, then try again."));
}

/** Everything, when it's more than a minute ago (or `now`). */
export async function load(me: string, now = false): Promise<void> {
  if (whose !== me) { whose = me; asked = 0; checked = 0; set(NOTHING); }
  if (!now && Date.now() - asked < 60_000) return;
  asked = Date.now();
  const s = db();
  if (!s) { if (state.ready === null) set({ ready: true, ...demo() }); return; }
  try {
    const all = Promise.resolve(s.from("booking_links").select(LINK_COLS).order("created_at", { ascending: false }));
    const [links, bookings, there] = await Promise.all([
      all, bookingsOf(s, all),
      answers || fetch(`${bookEndpoint()}?ping`, { credentials: "omit" }).then((r) => r.ok, () => false),
    ]);
    if (whose !== me) return;
    answers = there === true;
    if (links.error || bookings.error || !answers) { asked = 0; if (state.ready === null) set({ ready: false }); return; }
    set({ ready: true, links: links.data as unknown as Link[], bookings: bookings.data });
    follow(me, s).catch(() => undefined);
  } catch { asked = 0; if (whose === me && state.ready === null) set({ ready: false }); }
}

/** What's still to come, and what a link for one booking was used for, which may be long ago. */
async function bookingsOf(s: SupabaseClient, links: Promise<{ data: unknown }>): Promise<{ data: Booking[]; error: unknown }> {
  const booked = () => s.from("bookings").select(BOOKING_COLS).eq("state", "booked"), used = async () => {
    const ids = (((await links).data ?? []) as Link[]).filter((l) => l.one_use).map((l) => l.id);
    return ids.length ? await booked().in("link_id", ids.slice(0, 100)).limit(1000) : { data: [], error: null };
  };
  const [next, ones] = await Promise.all([booked().gte("ends_at", new Date().toISOString()).order("starts_at").limit(1000), used()]);
  const rows = (next.data ?? []) as unknown as Booking[], had = new Set(rows.map((b) => b.id));
  return { data: [...rows, ...((ones.data ?? []) as unknown as Booking[]).filter((b) => !had.has(b.id))], error: next.error ?? ones.error };
}
/** Asks the server to look in the calendar for what was moved or deleted there, now and then, and reads the list again when something was.
 *  Also when nothing is booked: one may have been made without an answer about it, and then only the server knows. */
async function follow(me: string, s: SupabaseClient): Promise<void> {
  if (Date.now() - checked < 300_000 || !(state.links.length || state.bookings.some((b) => Date.parse(b.ends_at) > Date.now()))) return;
  checked = Date.now();
  const r = await ask(s, { action: "check" });
  if (whose === me && Number(r?.said?.changed) > 0) await load(me, true);
}
/** the function, as whoever is signed in. Null: nothing came back */
async function ask(s: SupabaseClient, body: object): Promise<{ ok: boolean; said: { error?: string; reason?: string; changed?: number; leaving?: Booking["leaving"] } | null } | null> {
  const token = (await s.auth.getSession()).data.session?.access_token;
  const res = await fetch(bookEndpoint(), { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token ?? ""}` }, body: JSON.stringify(body) }).catch(() => null);
  return res && { ok: res.ok, said: await res.json().catch(() => null) };
}

export async function saveLink(d: LinkDraft): Promise<Link> {
  const s = db(), { id, ...row } = d;
  // (only what the form has: whose it is and when are the database's. Whether one that's there is on, only its menu changes: it may have been
  // turned off while this was open)
  const fields = Object.fromEntries(LINK_COLS.split(", ").filter((k) => !["id", "trouble", "trouble_at", "created_at", ...(id ? ["kind", "is_on"] : [])].includes(k)).map((k) => [k, row[k as keyof typeof row]]));
  let made: Link;
  if (!s) made = { ...d, is_on: state.links.find((l) => l.id === id)?.is_on ?? d.is_on, id: id ?? `demo-${Date.now()}`, code: d.code || "demo", trouble: null, created_at: new Date().toISOString() };
  else {
    const q = id ? s.from("booking_links").update(fields).eq("id", id) : s.from("booking_links").insert(fields);
    const { data, error } = await q.select(LINK_COLS).single();
    if (error) throw saidBy(error);
    made = data as unknown as Link;
  }
  set({ links: id ? state.links.map((l) => (l.id === id ? made : l)) : [made, ...state.links] });
  return made;
}
/** On or off: at once, and back when it's refused. */
export async function turn(l: Link, on: boolean): Promise<void> {
  const put = (x: Partial<Link>) => set({ links: state.links.map((y) => (y.id === l.id ? { ...y, ...x } : y)) });
  put({ is_on: on, trouble: null });
  const s = db(); if (!s) return;
  // (it says itself whether something still stands in its way)
  const { data, error } = await s.from("booking_links").update({ is_on: on }).eq("id", l.id).select(LINK_COLS).single();
  if (data && !error) put(data as unknown as Link);
  if (error) { put({ is_on: l.is_on, trouble: l.trouble }); throw saidBy(error); }
}
/** Ready to delete it: what it gives back does that at once, also while the page is being closed, when there's no time left to look up who's
 *  signed in. */
export function deletion(l: Link): () => Promise<void> {
  const s = db(); let token = "";
  void s?.auth.getSession().then(({ data }) => { token = data.session?.access_token ?? ""; }, () => undefined);
  return async () => {
    const at = state.links.findIndex((x) => x.id === l.id); set({ links: state.links.filter((x) => x.id !== l.id) });
    if (!s) return;
    const { error } = pageGoing() && token
      ? await fetch(`${import.meta.env.VITE_SUPABASE_URL}/rest/v1/booking_links?id=eq.${encodeURIComponent(l.id)}`, { method: "DELETE", keepalive: true, headers: { apikey: import.meta.env.VITE_SUPABASE_ANON_KEY ?? "", Authorization: `Bearer ${token}` } }).then((r) => ({ error: r.ok ? null : {} }), () => ({ error: {} }))
      : await s.from("booking_links").delete().eq("id", l.id);
    if (!error) return;
    if (at >= 0 && !state.links.some((x) => x.id === l.id)) set({ links: [...state.links.slice(0, at), l, ...state.links.slice(at)] });
    throw saidBy(error);
  };
}
/** Takes a booking out of the calendar, which writes to the guest. */
export async function dropBooking(b: Booking, reason: string): Promise<void> {
  const s = db(), put = (x: Partial<Booking>) => set({ bookings: state.bookings.map((y) => (y.id === b.id ? { ...y, ...x } : y)) });
  if (s) {
    const r = await ask(s, { action: "drop", id: b.id, reason });
    if (r?.said?.leaving !== undefined) put({ leaving: r.said.leaving });
    // (why it can't be: it may have become a repeating meeting, and then the list says so)
    if (r?.said?.reason === "cant") void load(whose, true);
    if (!r?.ok && r?.said?.reason !== "cancelled") throw new Error(r?.said?.error ?? "That didn’t work. Check your connection, then try again.");
  }
  put({ state: "cancelled" });
}

/** Keeps one after all that they cancelled, while it isn't out of the calendar. Its guest's own wish stands. */
export async function keepBooking(b: Booking): Promise<void> {
  const s = db(), put = (x: Partial<Booking>) => set({ bookings: state.bookings.map((y) => (y.id === b.id ? { ...y, ...x } : y)) });
  const r = s ? await ask(s, { action: "keep", id: b.id }) : { ok: true, said: null };
  if (r?.said?.reason === "cancelled") put({ state: "cancelled" });
  if (!r?.ok) throw new Error(r?.said?.reason === "cancelled" ? "It’s too late: the meeting is cancelled." : r?.said?.error ?? "That didn’t work. Check your connection, then try again.");
  put({ leaving: r.said?.leaving ?? null });
}

const sub = (f: () => void) => { heard.add(f); return () => { heard.delete(f); }; };
/** The links of whoever is signed in, looked at again when they come back to the page. */
export function useDesk(me: string): Desk {
  useEffect(() => {
    void load(me);
    const back = () => { if (document.visibilityState === "visible") void load(me); };
    document.addEventListener("visibilitychange", back);
    return () => document.removeEventListener("visibilitychange", back);
  }, [me]);
  // (what somebody else left unsaved in this tab isn't theirs to see, not for a moment)
  return useSyncExternalStore(sub, () => (whose === me ? state : NOTHING));
}
/** for tests: as after a reload */
export const forget = (): void => { whose = ""; asked = 0; checked = 0; answers = false; state = NOTHING; };

/* ---------------- the demo ---------------- */

function demo(): Pick<Desk, "links" | "bookings"> {
  const zone = localZone(), today = dayAt(Date.now(), zone), at = (day: number, minute: number) => new Date(instantOf(addDays(today, day), minute, zone)).toISOString();
  const base = { note: "", is_on: true, zone, notice: 240, ahead: 60, gap_before: 0, gap_after: 10, day_max: null, busy: [], connection_id: "demo", calendar_id: "primary", place: "", question: "", question_must: false, until: null, trouble: null, created_at: at(-9, 600) };
  const booking = { state: "booked" as const, guest_email: "gus@people.example", note: "", question: "", answer: "", place: "", join_url: "", moved: 0 };
  return {
    links: [
      { ...base, id: "demo-1", code: "demo", kind: "weekly", title: "A first chat", lengths: [30], hours: { 1: [[570, 720], [810, 1020]], 2: [[570, 1020]], 4: [[570, 1020]] }, offers: [], place_kind: "video", one_use: false },
      { ...base, id: "demo-2", code: "demo", kind: "once", title: "Look at the plans", lengths: [60], hours: {}, offers: [{ start: at(2, 600), end: at(2, 720) }, { start: at(3, 840), end: at(3, 960) }], place_kind: "none", one_use: true },
    ],
    bookings: [
      { ...booking, id: "demo-b1", link_id: "demo-1", title: "A first chat", starts_at: at(1, 600), ends_at: at(1, 630), guest_name: "Gus Lee", note: "I’d like to talk about the autumn plans." },
      { ...booking, id: "demo-b2", link_id: "demo-1", title: "A first chat", starts_at: at(4, 870), ends_at: at(4, 900), guest_name: "Mia Hart", guest_email: "mia@people.example" },
    ],
  };
}
