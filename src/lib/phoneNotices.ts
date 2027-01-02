/* ============================================================
   KANBO — this phone, as Kanbo's server knows it (database update
   0065). Only in the phone app.

   While somebody is signed in, the phone has a row of its own there:
   where Apple or Google finds it (only once they've switched
   notifications on) and a key of its own, for what's pressed while
   Kanbo is closed: a button on a notice, a widget. That key is kept
   where the sign-in is kept, and the phone's own code reads it there
   (Notices.swift, Notices.java). It can add, tick, move and answer, and
   nothing else (supabase/functions/_shared/device.ts).

   Signing out takes the row, the key, what's waiting and every notice
   off this phone. Without a connection the key is remembered just long
   enough to tell the server later.
   ============================================================ */
import { inHand, isIPad, isNative, phone, platform, safe } from "./native";
import { offered, offersAfterSignOut } from "./phoneOffers";
import { supabase } from "./supabase";
import type { PushAvailability } from "../data/types";

/** as the phone's own code reads it: key, user and api. The rest is ours. */
interface Mine { key: string; user: string; api: string; id: string; /** when the key was made */ made: number;
  on: boolean; details: boolean; at: Address | null }
interface Address { handle: string; kind: string; env: string }
export interface PhoneState { /** the phone's own yes: "ask" before anybody was asked */ allowed: "on" | "off" | "ask"; on: boolean; details: boolean; id: string }

const MINE = "kanbo-phone", LEFT = "kanbo-phone-left", INSTALL = "kanbo-install";
/** Said behind the app's version: its own code has "Approve", "Add to Today" and a reply in the CRM (Notices.swift, Notices.java), so the server may send
 *  notices that have them (webpush.ts). An app that doesn't say it gets the buttons there always were. */
const KNOWS = "+press";
const AGAIN_MS = 12 * 3_600_000, NEW_KEY_MS = 30 * 86_400_000;

const read = async <T>(name: string): Promise<T | null> => { try { return JSON.parse((await safe.getItem(name)) || "null") as T | null; } catch { return null; } };
const within = <T>(ms: number, p: Promise<T>): Promise<T | null> => Promise.race([p.catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), ms))]);

/** null: this phone, or this version of the app, can't */
const ask = async <T>(plugin: string, method: string, options: Record<string, unknown> = {}): Promise<T | null> => { try { return await phone(plugin, method, options) as T; } catch { return null; } };

/** Has anybody been signed in on this phone? The sign-in page doesn't say "Welcome back" to somebody new. */
const BEEN = "kanbo-been-in";
export const beenInHere = (): boolean => { try { return localStorage.getItem(BEEN) !== null; } catch { return false; } };

let owner: string | null = null, leaving = false, told = 0, line: Promise<unknown> = Promise.resolve();
/** one after the other: two at once would each ask for a key, and only the later one works */
const inLine = <T>(go: () => Promise<T>): Promise<T> => { const next = line.then(go, go); line = next.catch(() => {}); return next; };

async function mine(uid: string): Promise<Mine | null> { const m = await read<Mine>(MINE); return m?.user === uid && m.key && m.id ? m : null; }
/** This phone has its key: its widget, Share and Siri can ask Kanbo for whoever is in. Before that (no connection at the first sign-in, or a Kanbo whose
 *  server doesn't know phones yet) each of them could only say "sign in". In the demo there's nobody to ask, and everything to see. */
export async function isKnown(): Promise<boolean> { const m = supabase ? await read<Mine>(MINE) : null; return !supabase || !!(m?.key && m.id); }
async function allowed(): Promise<PhoneState["allowed"]> { const a = await ask<{ state?: string }>("Kanbo", "notices"); return a?.state === "on" || a?.state === "ask" ? a.state : "off"; }
async function install(): Promise<string> {
  const had = await safe.getItem(INSTALL);
  if (had) return had;
  const id = crypto.randomUUID();
  await safe.setItem(INSTALL, id);
  return id;
}
/** what people call it in "your phones" */
function named(): string {
  const ua = navigator.userAgent;
  if (platform() === "ios") return isIPad() ? "iPad" : "iPhone";
  const model = /Android [^;)]*; ([^;)]+?)(?: Build\/|[;)])/.exec(ua)?.[1]?.trim();
  return model && model !== "K" ? model.slice(0, 60) : "Android phone";
}

/** Tells the server about this phone. null: it couldn't be told, or it doesn't know phones yet (before 0065). */
async function register(uid: string, change: Partial<Pick<Mine, "on" | "details">> = {}): Promise<Mine | null> {
  if (!supabase || owner !== uid) return null;
  const was = await mine(uid), on = change.on ?? was?.on ?? false, details = change.details ?? was?.details ?? namesKept(uid);
  let at: Address | null = null;
  // the last one it had is better than none: Apple and Google aren't always there
  if (on && (await allowed()) === "on") at = (await within(15_000, phone("Kanbo", "address") as Promise<unknown> as Promise<Address>)) ?? was?.at ?? null;
  const { data: id, error } = await supabase.rpc("save_app_device", { p_install: await install(), p_platform: platform(), p_name: named(),
    p_version: `${(await ask<{ version?: string }>("App", "getInfo"))?.version ?? "?"}${KNOWS}`, p_handle: at?.handle ?? null, p_handle_kind: at?.kind ?? null, p_handle_env: at?.env ?? null, p_details: details });
  if (!error && id === null && was && owner === uid) await clear();   // (suspended: they may have no phone here any more)
  if (error || typeof id !== "string" || owner !== uid) return null;
  let key = was?.id === id && Date.now() - was.made < NEW_KEY_MS ? was.key : "", made = was?.made ?? 0;
  if (!key) {
    const { data, error: no } = await supabase.rpc("app_device_key", { p_id: id });
    if (no || typeof data !== "string" || owner !== uid) return null;
    key = data; made = Date.now();
  }
  const now: Mine = { key, user: uid, api: `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/device`, id, made, on, details, at };
  await safe.setItem(MINE, JSON.stringify(now));
  told = Date.now();
  window.dispatchEvent(new Event(PHONE_KEPT));
  return now;
}

/** What this phone knows about them has just been kept. Its key, perhaps a new one: what it asks for by itself can be asked for now (lib/places).
 *  Or what they chose about notices: a focus block that runs is told of again (hooks/useFocusRing.ts). */
export const PHONE_KEPT = "kanbo:phone";

/** While somebody is signed in: said now, and when they come back to Kanbo half a day later. Returns the end of it. */
export function keepPhone(uid: string | null): () => void {
  owner = uid; told = 0; if (uid) leaving = false;
  if (!uid || !supabase || !isNative()) return () => { if (owner === uid) owner = null; };
  try { localStorage.setItem(BEEN, "1"); } catch { /* full, or blocked */ }
  const go = () => { if (document.visibilityState === "hidden") return; if (icon !== null) { const n = icon; icon = null; onIcon(n); } if (Date.now() - told > AGAIN_MS) void inLine(async () => { await tellOfLeaving(); await register(uid); }).catch(() => {}); };
  go();
  document.addEventListener("visibilitychange", go);
  window.addEventListener("online", go);
  return () => { document.removeEventListener("visibilitychange", go); window.removeEventListener("online", go); if (owner === uid) owner = null; };
}

let icon: number | null = null, soon: ReturnType<typeof setTimeout> | undefined;
/** The number on Kanbo's icon: everything unread, as its server counts it for a notice. (A moment later: the parts of it don't arrive at once.
    And again whenever Kanbo comes to the front: a notice has counted since.) */
export function onIcon(count: number): void {
  clearTimeout(soon);
  if (isNative() && !leaving && count !== icon) soon = setTimeout(() => { icon = count; void ask("Kanbo", "unread", { count }); }, 1500);
}

const shown = async (m: Mine | null): Promise<PhoneState | null> => (m ? { allowed: await allowed(), on: m.on, details: m.details, id: m.id } : null);
/** For Settings. null: nothing to offer here (yet). */
export async function phoneState(): Promise<PhoneState | null> {
  const uid = owner;
  if (!uid || !isNative()) return null;
  return shown((await mine(uid)) ?? (await inLine(() => register(uid))));
}
/** The switch in Settings. On: the phone asks the person, if it hasn't yet. */
export async function setPhone(change: { on?: boolean; details?: boolean }): Promise<PhoneState | null> {
  const uid = owner;
  if (!uid) return null;
  if (change.on) {
    const a = await ask<{ state?: string }>("Kanbo", "notices", { ask: true });
    if (a?.state !== "on") return shown(await mine(uid));
  }
  return shown(await inLine(async () => {
    // with Kanbo's notices off, or going off, it's this phone's business alone: it holds here at once, and a server that can't be reached hears of it later
    const was = await mine(uid), alone = !!was && owner === uid && !(change.on ?? was.on);
    if (alone) {
      await safe.setItem(MINE, JSON.stringify({ ...was, ...change }));
      told = 0;
      window.dispatchEvent(new Event(PHONE_KEPT));
    }
    return (await register(uid, change)) ?? (alone ? mine(uid) : null);
  }));
}

/** In this browser storage, by person: the focus timer's own notice, switched on by itself (lib/ring.ts), and that the page has said the phone is silent. */
export const RING = "kanbo-ring:", RING_SEEN = "kanbo-ring-seen:";
/** …and "Show names and titles" when it's off, for a phone the server has no row for (yet): that notice needs none. */
const NAMELESS = "kanbo-ring-names:";
const namesKept = (uid: string): boolean => { try { return localStorage.getItem(NAMELESS + uid) !== "off"; } catch { return true; } };
function keepNames(uid: string, yes: boolean): void { try { if (yes) localStorage.removeItem(NAMELESS + uid); else localStorage.setItem(NAMELESS + uid, "off"); } catch { /* the row has it, if there is one */ } }
export const ringChosen = (uid: string | undefined): boolean => { try { return localStorage.getItem(RING + (uid ?? "local")) === "on"; } catch { return false; } };
export function chooseRing(uid: string | undefined, yes: boolean): void { try { if (yes) localStorage.setItem(RING + (uid ?? "local"), "on"); else localStorage.removeItem(RING + (uid ?? "local")); } catch { /* until Kanbo is closed there's nowhere to keep it */ } }
/** Both go together, whoever's they are: that notice on its own would come back with the names in it. (Somebody who had wanted it is told again that the phone is silent.) */
function forgetRing(): void {
  try { for (const k of Object.keys(localStorage)) { if (k.startsWith(RING)) localStorage.removeItem(RING_SEEN + k.slice(RING.length)); if (k.startsWith(RING) || k.startsWith(NAMELESS)) localStorage.removeItem(k); } } catch { /* nothing was kept either */ }
}
/** …and the phone's word before a meeting (lib/beforeMeeting.ts): how long before, 0 for never, and whether it's on by itself (`own`), with the rest of Kanbo's
 *  notices off. Beside it the meetings it's planned from. */
export interface MeetChoice { min: number; own: boolean }
export const MEET = "kanbo-before-meeting:", MEETINGS = "kanbo-meetings-ahead:";
export function meetChosen(uid: string): MeetChoice | null { try { const c = JSON.parse(localStorage.getItem(MEET + uid) ?? "null") as MeetChoice | null; return typeof c?.min === "number" ? c : null; } catch { return null; } }
export function chooseMeet(uid: string, c: MeetChoice): void { try { localStorage.setItem(MEET + uid, JSON.stringify(c)); } catch { /* as above */ } }
/** Kanbo's notices go off, and this one with them. How long before is remembered for when they're on again. */
function meetWithTheRest(uid: string): void { const c = meetChosen(uid); if (c?.own) chooseMeet(uid, { ...c, own: false }); }
/** What their meetings are called, when they are and how to join goes, whoever's they are. */
function forgetMeetings(): void {
  try { for (const k of Object.keys(localStorage)) { if (k.startsWith(MEET)) meetWithTheRest(k.slice(MEET.length)); if (k.startsWith(MEETINGS)) localStorage.removeItem(k); } } catch { /* nothing was kept either */ }
}
const quietMeetings = async (): Promise<void> => { if (isNative()) await ask("Meeting", "clear"); };
/** They're signing out. Their page stands there for some seconds yet, and nothing is set on the phone for them any more. */
export const isLeaving = (): boolean => leaving;
/** As it stands on this phone, with nobody asked and nobody told: for that notice. */
export async function phoneHere(uid: string | undefined): Promise<Pick<PhoneState, "allowed" | "on" | "details">> {
  const m = uid ? await mine(uid) : null;
  return { allowed: await allowed(), on: !!m?.on, details: m?.details ?? (!uid || namesKept(uid)) };
}
/** …and nothing of it is waiting any more. */
export const quietRing = async (): Promise<void> => { if (isNative()) await ask("Ring", "clear"); };

/** Nothing of theirs stays to be seen here: no key, no names, no notices. (A task or a reply that couldn't be sent yet waits for them: Press.java, Notices.swift) */
async function clear(): Promise<Mine | null> {
  const was = await read<Mine>(MINE);
  await safe.removeItem(MINE);
  forgetRing();
  forgetMeetings();
  await ask("Kanbo", "leave");
  await quietRing();
  await quietMeetings();
  return was;
}
/** Signed out without the button: on another device ("Sign out of all devices", when this phone is lost), or their sign-in ran out. */
export async function leftElsewhere(): Promise<void> { if (!isNative()) return; if (await read<Mine>(MINE)) await leavePhone(); else { forgetRing(); forgetMeetings(); await quietRing(); await quietMeetings(); } }

/** Signing out. While the session can still say it, and never holding anybody up: without a connection the key says it later. */
export async function leavePhone(): Promise<void> {
  if (!isNative()) return;
  owner = null; leaving = true; icon = null; clearTimeout(soon);
  const was = await clear();
  if (was) offersAfterSignOut(was.user);
  if (!was?.id || !supabase) return;
  const gone = await within(4000, Promise.resolve(supabase.rpc("remove_app_device", { p_id: was.id })));
  if (!gone || gone.error) await safe.setItem(LEFT, JSON.stringify([...((await read<Left[]>(LEFT)) ?? []), { key: was.key, api: was.api }].slice(-5)));
}
interface Left { key: string; api: string }
async function tellOfLeaving(): Promise<void> {
  const all = await read<Left[]>(LEFT);
  if (!all?.length) return;
  const still: Left[] = [];
  for (const l of all) {
    // (through the phone itself: that door isn't open to pages)
    const a = await within(8000, phone("CapacitorHttp", "request", { url: `${l.api}/me`, method: "DELETE", headers: { Authorization: `Bearer ${l.key}` } })) as { status?: number; data?: { error?: unknown } | string } | null;
    // (a no counts when it's Kanbo's own, which says `error`: while that function isn't in, the answer is 404 as well)
    const no = (a?.status ?? 0) >= 400, own = typeof a?.data === "object" && typeof a.data?.error === "string";
    if (!a?.status || a.status >= 500 || a.status === 429 || (no && !own)) still.push(l);
  }
  if (still.length) await safe.setItem(LEFT, JSON.stringify(still)); else await safe.removeItem(LEFT);
}

/* ---------- what Settings › Notifications shows in the app: the website's panel, talking to the phone instead of a browser ---------- */

let offer: PushAvailability = "unconfigured", ways: { uid: string; there: boolean; at: number } | null = null;
const listening = new Set<() => void>();
const now = (o: PushAvailability): void => { if (o !== offer) { offer = o; listening.forEach((f) => f()); } };
/** Is there a way from Kanbo to phones like this one yet (Apple's or Google's key is in)? Asked again after ten minutes. */
async function reached(uid: string): Promise<boolean> {
  if (ways?.uid === uid && Date.now() - ways.at < 600_000) return ways.there;
  const a = await within(8000, supabase!.functions.invoke("notify", { body: { kind: "push_status" } }));
  if (!a || a.error) return ways?.uid === uid && ways.there;
  const can = a.data as { ios?: boolean; iosSandbox?: boolean; android?: boolean } | null;
  ways = { uid, there: platform() === "ios" ? can?.ios === true || can?.iosSandbox === true : can?.android === true, at: Date.now() };
  return ways.there;
}
async function look(): Promise<PhoneState | null> {
  const uid = owner, s = uid && supabase ? await phoneState() : null;
  // (on already: then there was a way, and it can be switched off without a connection too)
  if (!uid || !s || !((await reached(uid)) || s.on)) { now("unconfigured"); return null; }
  now(s.allowed === "off" ? "denied" : "ready");
  return s;
}
const NOT_NOW = "Kanbo couldn't be reached. Check your connection and try again.";
export const phonePush = {
  availability: (): PushAvailability => offer,
  isOnHere: async (): Promise<boolean> => { const s = await look(); return !!s && s.on && s.allowed === "on"; },
  onChange: (f: () => void): (() => void) => { listening.add(f); return () => { listening.delete(f); }; },
  enable: async (): Promise<{ ok: true } | { ok: false; reason: string; message: string }> => {
    const s = await setPhone({ on: true });
    if (s) now(s.allowed === "off" ? "denied" : "ready");
    if (s?.allowed === "off") return { ok: false, reason: "denied", message: phonePush.denied() };
    if (s?.allowed === "ask") return { ok: false, reason: "dismissed", message: "Notifications weren't allowed. Switch this on again when you're ready." };
    // allowed, and yet nobody at Apple or Google gave this phone an address
    if (s?.on && !(await mine(owner ?? ""))?.at) { await setPhone({ on: false }); return { ok: false, reason: "failed", message: `This ${inHand()} couldn't be set up for notifications. Try again in a moment.` }; }
    return s?.on ? { ok: true } : { ok: false, reason: "failed", message: NOT_NOW };
  },
  disable: async (): Promise<void> => { chooseRing(owner ?? undefined, false); if (owner) meetWithTheRest(owner); await setPhone({ on: false }); icon = null; await quietRing(); await quietMeetings(); await ask("Kanbo", "unread", { count: 0 }); },
  /** What they chose with the switch in Settings is their answer: a no there is for good as well, and Today doesn't ask (lib/phoneOffers.ts). */
  chose: (on: boolean): void => { if (owner) offered(owner, "notices", { visit: 0, answer: on ? "yes" : "no" }); },
  test: async (): Promise<{ ok: boolean; message: string }> => {
    const m = owner ? await mine(owner) : null;
    const a = m && supabase ? await within(15_000, supabase.functions.invoke("notify", { body: { kind: "test", device: m.id } })) : null;
    return a && !a.error ? { ok: true, message: "Test notification sent." } : { ok: false, message: a?.error ? "The test couldn't be sent. Switch notifications off and on again, then try once more." : NOT_NOW };
  },
  denied: () => `Notifications are off for Kanbo in this ${inHand()}'s settings. Allow them there, then come back.`,
  unsupported: () => `This ${inHand()} can't show notifications from Kanbo.`,
  /** the phone's own page about Kanbo's notifications */
  openSettings: () => ask("Kanbo", "noticeSettings"),
  details: async (): Promise<boolean> => (owner ? (await mine(owner))?.details ?? namesKept(owner) : true),
  setDetails: async (yes: boolean): Promise<boolean> => {
    const uid = owner, s = await setPhone({ details: yes });
    // (no row at all: then it's about the focus timer's notice only, and that's the phone's own)
    if (!uid || (s ? s.details !== yes : !!(await mine(uid))) || owner !== uid) return false;
    keepNames(uid, yes);
    if (!s) window.dispatchEvent(new Event(PHONE_KEPT));
    return true;
  },
  /** The end of a focus block is all that's said here: switched on on the focus page, and the rest is off. */
  ringAlone: async (): Promise<boolean> => { const uid = owner; if (!uid || !ringChosen(uid)) return false; const h = await phoneHere(uid); return h.allowed === "on" && !h.on; },
  setRing: async (yes: boolean): Promise<void> => { if (!owner) return; chooseRing(owner, yes); if (!yes) await quietRing(); window.dispatchEvent(new Event(PHONE_KEPT)); },
};

export function __resetPhoneForTests(): void { owner = null; leaving = false; told = 0; line = Promise.resolve(); offer = "unconfigured"; ways = null; icon = null; clearTimeout(soon); listening.clear(); }
