/* ============================================================
   KANBO — pictures and files shared into Kanbo from another app on
   the phone. Only in the phone app.

   Share › Kanbo adds the task by itself, in a small window that can't
   stay until they're all sent. So the phone keeps them, with the task's
   id, and while Kanbo is open this puts them where they belong: one
   after the other, quietly, and each goes from the phone only once the
   server has it. Without a connection they wait. When the task has gone
   meanwhile, that's said once, and they can be kept somewhere else
   (components/Brought.tsx).

   They belong to whoever shared them: the phone tells nobody else of
   them, and signing out asks first, as for unsent changes.
   The phone's side: app/ios/App/Shared/Brought.swift, Brought.java.
   ============================================================ */
import { isNative, onPhone, phone } from "./native";

export interface BroughtFile { id: string; name: string; mime: string; size: number }
/** One task's. `task`: its id, once Kanbo has answered; `no`: it wouldn't have it. `sent`: how many are on it by now. */
export interface Brought { id: string; title: string; task?: string; no?: boolean; sent: number; files: BroughtFile[] }
/** What can't go where it was meant to. "gone": the task, or their way to change it; "refused": the task was never added; "file": Kanbo won't have these. */
export interface Stuck { item: Brought; why: "gone" | "refused" | "file" }

/** They've reached a task: whoever has it open looks again. */
export const FILES_EVENT = "kanbo:files";
/** (a multiple of three, so each piece is whole in base64) */
const PIECE = 3 * 256 * 1024, LOOK_MS = 30_000, MOST_WAIT = 32 * 60_000;

let owner: string | null = null, tell: ((words: string, task: string) => void) | null = null;
let here: Brought[] = [], stuck: Stuck | null = null;
/** what couldn't go just now: not again before then, unless somebody is waiting for it */
const rest = new Map<string, { until: number; ms: number }>();
/** files Kanbo won't have, and tasks that were asked about and left for another time */
const wontGo = new Set<string>(), leftAlone = new Set<string>();
let going: Promise<void> | null = null, again = false, pressed = false;
const listening = new Set<() => void>(), ready = new Set<() => void>();
const changed = (): void => listening.forEach((f) => f());

export const onBrought = (f: () => void): (() => void) => { listening.add(f); return () => { listening.delete(f); }; };
export const stuckNow = (): Stuck | null => stuck;
/** What still waits on this phone, for whoever is asked about. */
export const waitingFiles = (): BroughtFile[] => flat;
let flat: BroughtFile[] = [];
function show(items: Brought[]): void { here = items; const now = items.flatMap((i) => i.files); if (now.length || flat.length) { flat = now; changed(); } }

/** "picture" or "file", as many as there are. */
export const called = (files: BroughtFile[], n = files.length): string => `${files.every((f) => f.mime.startsWith("image/")) ? "picture" : "file"}${n === 1 ? "" : "s"}`;

const isFile = (f: unknown): f is BroughtFile => { const x = f as Partial<BroughtFile> | null; return typeof x?.id === "string" && typeof x.name === "string" && typeof x.mime === "string" && typeof x.size === "number"; };
/** All that waits for this person. Nothing, on the website and in an app that's too old for it. */
export async function lookForBrought(uid: string): Promise<BroughtFile[]> {
  let items: Brought[] = [];
  try {
    const all = isNative() ? (await phone("Brought", "list", { user: uid })).items : null;
    if (Array.isArray(all)) items = (all as Brought[]).filter((i) => typeof i?.id === "string" && Array.isArray(i.files)).map((i) => ({ ...i, sent: i.sent || 0, files: i.files.filter(isFile) })).filter((i) => i.files.length);
  } catch { /* this phone can't */ }
  show(items);
  return flat;
}

async function read(item: string, f: BroughtFile): Promise<File> {
  const parts: BlobPart[] = [];
  for (let at = 0; at < f.size; at += PIECE) {
    const { data } = await phone("Brought", "piece", { item, file: f.id, at, size: PIECE });
    if (typeof data !== "string" || !data) throw new Error("The phone couldn't read it");
    parts.push(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)));
  }
  return new File(parts, f.name, { type: f.mime });
}

/** One task's, one after the other. False: nobody's there, so the next needn't be tried either. */
async function send(uid: string, it: Brought): Promise<boolean> {
  const { store } = await import("../data/store"); // (the front door has this file, and needn't wait for the other)
  const task = it.task!, all = it.sent + it.files.length, kinds = it.files;
  let title = it.title, left = it, sent = 0;
  for (const f of it.files) {
    if (wontGo.has(f.id)) continue;
    const end = await store.attachOnce(task, f.id, uid, () => read(it.id, f));
    if (owner !== uid) return false;
    if (end === "later") {
      const ms = Math.min(MOST_WAIT, (rest.get(it.id)?.ms ?? LOOK_MS) * 2);
      rest.set(it.id, { until: Date.now() + ms, ms });
      return false;
    }
    if (end === "gone") { stop({ item: left, why: "gone" }); return true; }
    if (end === "no") { wontGo.add(f.id); continue; }
    title = end.title || title; sent++;
    await phone("Brought", "done", { item: it.id, file: f.id }).catch(() => { /* asked again, and found there */ });
    left = { ...left, sent: left.sent + 1, files: left.files.filter((x) => x.id !== f.id) };
    show(here.map((h) => (h.id === it.id ? left : h)).filter((h) => h.files.length));
    window.dispatchEvent(new CustomEvent(FILES_EVENT, { detail: task }));
  }
  rest.delete(it.id);
  const on = all - left.files.length;
  if (sent) tell?.(`${on === 1 ? `The ${called(kinds, 1)} was` : `${on} ${called(kinds, on)} were`} added to “${title}”.`, task);
  if (left.files.length) stop({ item: { ...left, title }, why: "file" });
  return true;
}
let held = 0;
/** While the question about signing out is open, no other one comes over it. Returns the end of it. */
export function holdStuck(): () => void { held++; return () => { held--; }; }
function stop(what: Stuck): void { if (!stuck && !held && !leftAlone.has(what.item.id)) { stuck = what; changed(); } }

async function go(uid: string): Promise<void> {
  do {
    again = false;
    await lookForBrought(uid);
    if (navigator.onLine === false) return;
    for (const it of here) {
      if (owner !== uid) return;
      if (it.no) { stop({ item: it, why: "refused" }); continue; }
      if (!it.task || leftAlone.has(it.id) || stuck?.item.id === it.id || (!pressed && (rest.get(it.id)?.until ?? 0) > Date.now())) continue;
      if (!(await send(uid, it))) return;
    }
  } while (again && owner === uid);
}
/** Puts what waits on its tasks. Asked twice at once, it's done once. `now`: somebody is waiting for it. */
export function sendBrought(now = false): Promise<void> {
  const uid = owner;
  if (!uid || !isNative()) return Promise.resolve();
  if (now) pressed = true;
  if (going) { again = true; return going; }
  return (going = go(uid).catch(() => {}).finally(() => { going = null; pressed = false; }));
}
/** …and for as long as a task itself is still on its way there, a moment longer: before they sign out. */
export async function sendBroughtNow(): Promise<void> {
  await sendBrought(true);
  if (!here.some((i) => !i.task && !i.no) || navigator.onLine === false) return;
  await new Promise<void>((done) => { const end = () => { clearTimeout(late); ready.delete(end); done(); }, late = setTimeout(end, 5000); ready.add(end); });
  await sendBrought(true);
}

/** While somebody is signed in: as Kanbo opens, whenever they come back to it or to a connection, when a task they shared has arrived, and now
    and then in between (on a large screen another app can be beside Kanbo). Returns the end of it. */
export function keepBrought(uid: string | null, say: (words: string, task: string) => void): () => void {
  owner = uid; tell = say;
  const over = () => { if (tell === say) { owner = null; tell = null; stuck = null; show([]); } };   // (nothing of theirs for the next one, or for a question that's still open)
  if (!uid || !isNative()) return over;
  const look = () => { if (document.visibilityState !== "hidden") void sendBrought(); }, open = () => { if (document.visibilityState !== "hidden") void sendBrought(true); };
  const came = () => { [...ready].forEach((f) => f()); look(); };
  open();
  document.addEventListener("visibilitychange", open);
  window.addEventListener("online", open);
  const off = onPhone("Brought", "ready", came), often = setInterval(look, LOOK_MS);
  return () => { document.removeEventListener("visibilitychange", open); window.removeEventListener("online", open); off(); clearInterval(often); over(); };
}

/* ---------- when they can't go where they were meant to ---------- */

/** Through the phone's own Share sheet: Save Image, Files, a message. True: they have them, and nothing of it waits here any more. Null: this phone couldn't. */
export async function keepElsewhere(what: Stuck): Promise<boolean | null> {
  try {
    const { files } = await phone("Brought", "out", { item: what.item.id });
    if (!Array.isArray(files) || !files.length) return null;
    await phone("Share", "share", { files });
  } catch (e) { return /cancel/i.test(String((e as { message?: unknown } | null)?.message ?? e)) ? false : null; }
  await letGo(what);
  return true;
}
/** They don't want them. */
export async function letGo(what: Stuck): Promise<void> {
  await phone("Brought", "drop", { item: what.item.id }).catch(() => {});
  show(here.filter((i) => i.id !== what.item.id));
  notNow(what);
}
/** Asked about again the next time Kanbo starts. */
export function notNow(what: Stuck): void { leftAlone.add(what.item.id); if (stuck?.item.id === what.item.id) { stuck = null; changed(); void sendBrought(); } }

/** Somebody signs out and says that what waits may go; or their account is gone. */
export async function forgetBrought(uid: string): Promise<void> {
  if (!isNative()) return;
  if (owner === uid) owner = null;
  await phone("Brought", "forget", { user: uid }).catch(() => {});
  show([]);
}

export function __resetBroughtForTests(): void { owner = null; tell = null; here = []; flat = []; stuck = null; going = null; again = false; pressed = false; held = 0; rest.clear(); wontGo.clear(); leftAlone.clear(); ready.clear(); listening.clear(); }
