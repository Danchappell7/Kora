/* ============================================================
   KANBO — pictures and files shared into Kanbo from another app on
   the phone. Only in the phone app.

   Share › Kanbo adds the task by itself, in a small window that can't
   stay until they're all sent. So the phone keeps them, with the task's
   id, and while Kanbo is open this puts them where they belong: one
   after the other, quietly, and each goes from the phone only once the
   server has it. Without a connection they wait. When the task has gone
   meanwhile, that's said once, and they can be kept somewhere else
   (components/Brought.tsx). Nothing goes from the phone by itself but what
   has arrived: the rest only when somebody presses Delete, or signs out
   and says so.

   They belong to whoever shared them: the phone tells nobody else of
   them, and signing out asks first, as for unsent changes.
   The phone's side: app/ios/App/Shared/Brought.swift, Brought.java.
   ============================================================ */
import { inHand, isNative, onPhone, phone } from "./native";

export interface BroughtFile { id: string; name: string; mime: string; size: number }
/** One task's. `task`: its id, once Kanbo has answered; `no`: it wouldn't have it. `sent`: how many are on it by now. */
export interface Brought { id: string; title: string; task?: string; no?: boolean; sent: number; files: BroughtFile[] }
/** What can't go where it was meant to. "gone": the task, or their way to change it; "refused": the task was never added; "file": Kanbo won't have these. */
export interface Stuck { item: Brought; why: "gone" | "refused" | "file" }

/** They've reached a task: whoever has it open looks again. */
export const FILES_EVENT = "kanbo:files";
/** (a multiple of three, so each piece is whole in base64) */
const PIECE = 3 * 256 * 1024, LOOK_MS = 30_000, MOST_WAIT = 32 * 60_000;
/** An upload that neither ends nor fails is given up after this, longer for a larger one (25 MB: almost half an hour), and the next one has its turn. */
const patience = (size: number): number => 2 * 60_000 + (size / (1024 * 1024)) * 60_000;
/** after so many tries of the same one it's said that it's still here */
const SAY_AFTER = 3;

/** `waits`: it's about something that hasn't arrived. */
type Say = (words: string, task: string, waits?: boolean) => void;
let owner: string | null = null, tell: Say | null = null;
let here: Brought[] = [], stuck: Stuck | null = null;
/** What couldn't go just now: not again before then, however often they come back to Kanbo (a large file would be sent from the start each
    time). Only a connection that has just come back, and somebody signing out, don't wait for it. */
const rest = new Map<string, { until: number; ms: number; tries: number }>();
/** why one can't go where it was meant to, and what its task is called. Known for as long as Kanbo is open */
const cant = new Map<string, { why: "gone" | "file"; title: string }>();
/** files Kanbo won't have, and tasks that were asked about and left for another time */
const wontGo = new Set<string>(), leftAlone = new Set<string>(), toldOf = new Set<string>();
let going: Promise<void> | null = null, again = false, pressed = false;
const listening = new Set<() => void>(), ready = new Set<() => void>();
const changed = (): void => listening.forEach((f) => f());

export const onBrought = (f: () => void): (() => void) => { listening.add(f); return () => { listening.delete(f); }; };
export const stuckNow = (): Stuck | null => stuck;
/** What still waits on this phone, for whoever is asked about. */
export const waitingFiles = (): BroughtFile[] => flat;
let flat: BroughtFile[] = [], lost: Stuck[] = [];
/** …and what of it can't go, whether they've been asked about it or not. */
export const lostFiles = (): Stuck[] => lost;
function sort(): void { lost = here.flatMap((item): Stuck[] => { const no = cant.get(item.id); return item.no ? [{ item, why: "refused" }] : no ? [{ item: { ...item, title: no.title }, why: no.why }] : []; }); }
function show(items: Brought[]): void { here = items; sort(); const now = items.flatMap((i) => i.files); if (now.length || flat.length) { flat = now; changed(); } }

/** "picture" or "file", as many as there are. */
export const called = (files: BroughtFile[], n = files.length): string => `${files.every((f) => f.mime.startsWith("image/")) ? "picture" : "file"}${n === 1 ? "" : "s"}`;

/** What happened to them, and where they are now. */
export function aboutStuck({ item, why }: Stuck): { title: string; text: string } {
  const n = item.files.length, still = `still on this ${inHand()}.`, its = `Its ${n === 1 ? "" : `${n} `}${called(item.files)} ${n === 1 ? "is" : "are"} ${still}`;
  if (why === "refused") return { title: `“${item.title}” isn’t in Kanbo`, text: `Kanbo couldn’t add the task you shared, or it has been deleted since. ${its}` };
  if (why === "gone") return { title: `Your ${called(item.files)} couldn’t be added`, text: `“${item.title}” isn’t there any more, or you can’t change it. ${its}` };
  return { title: `Your ${called(item.files)} couldn’t be added`, text: `Kanbo couldn’t take ${n === 1 ? `“${item.files[0].name}”` : `${n} ${called(item.files)}`} for “${item.title}”, so ${n === 1 ? "it’s" : "they’re"} ${still}` };
}
/** …when this phone couldn't open its Share sheet with them. */
export const noSheet = (n: number): string => `This ${inHand()} couldn’t open ${n === 1 ? "it" : "them"} elsewhere. Make some room on it, and try again.`;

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

/** One file onto its task, or "hangs": nothing has come of it for so long that the others shouldn't wait for it. (Should it get there after all, it's found there) */
async function put(uid: string, it: Brought, f: BroughtFile) {
  const { store } = await import("../data/store"); // (the front door has this file, and needn't wait for the other)
  let late: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([store.attachOnce(it.task!, f, uid, () => read(it.id, f)), new Promise<"hangs">((end) => { late = setTimeout(() => end("hangs"), patience(f.size)); })]);
  } finally { clearTimeout(late); }
}
/** One task's, one after the other. False: nobody's there, so the next needn't be tried either. */
async function send(uid: string, it: Brought): Promise<boolean> {
  const task = it.task!, all = it.sent + it.files.length, kinds = it.files;
  let title = it.title, left = it, sent = 0;
  for (const f of it.files) {
    if (wontGo.has(f.id)) continue;
    const end = await put(uid, it, f);
    if (owner !== uid) return false;
    if (end === "later" || end === "hangs") {
      const was = rest.get(it.id), ms = Math.min(MOST_WAIT, (was?.ms ?? LOOK_MS) * 2), tries = (was?.tries ?? 0) + 1, n = left.files.length;
      rest.set(it.id, { until: Date.now() + ms, ms, tries });
      if (tries >= SAY_AFTER && !held && !toldOf.has(it.id)) { toldOf.add(it.id); tell?.(`${n === 1 ? `The ${called(left.files)}` : `${n} ${called(left.files)}`} for “${title}” ${n === 1 ? "is" : "are"} still on this ${inHand()}. Kanbo keeps trying to add ${n === 1 ? "it" : "them"}.`, task, true); }
      return end === "hangs";
    }
    if (end === "gone") { stop({ item: left, why: "gone" }); return true; }
    if (end === "no") { wontGo.add(f.id); continue; }
    title = end.title || title; sent++;
    rest.delete(it.id); cant.delete(it.id);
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
function stop(what: Stuck): void {
  const { item, why } = what, ask = !stuck && !held && !leftAlone.has(item.id);
  if (why !== "refused") { cant.set(item.id, { why, title: item.title }); sort(); }
  if (ask) stuck = what;
  if (ask || why !== "refused") changed();
}

async function go(uid: string): Promise<void> {
  do {
    again = false;
    await lookForBrought(uid);
    if (navigator.onLine === false) return;
    for (const it of here) {
      if (owner !== uid) return;
      if (it.no) { stop({ item: it, why: "refused" }); continue; }
      // (signing out: also those they were asked about. A task may be back from the bin by now)
      if (!it.task || (!held && (leftAlone.has(it.id) || stuck?.item.id === it.id)) || (!pressed && (rest.get(it.id)?.until ?? 0) > Date.now())) continue;
      if (!(await send(uid, it))) return;
    }
  } while (again && owner === uid);
}
/** Puts what waits on its tasks. Asked twice at once, it's done once. `now`: without the pause after one that failed (`rest`). */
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
export function keepBrought(uid: string | null, say: Say): () => void {
  owner = uid; tell = say;
  const over = () => { if (tell === say) { owner = null; tell = null; stuck = null; show([]); } };   // (nothing of theirs for the next one, or for a question that's still open)
  if (!uid || !isNative()) return over;
  const look = () => { if (document.visibilityState !== "hidden") void sendBrought(); }, back = () => { if (document.visibilityState !== "hidden") void sendBrought(true); };
  const came = () => { [...ready].forEach((f) => f()); look(); };
  look();
  document.addEventListener("visibilitychange", look);
  window.addEventListener("online", back);
  const off = onPhone("Brought", "ready", came), often = setInterval(look, LOOK_MS);
  return () => { document.removeEventListener("visibilitychange", look); window.removeEventListener("online", back); off(); clearInterval(often); over(); };
}

/* ---------- when they can't go where they were meant to ---------- */

/** Through the phone's own Share sheet: Save Image, Files, a message. True: the sheet was there. That says nothing of whether anything was
    saved (Android's answers also when somebody goes Home from it, or turns back inside the app they chose), so nothing goes from here: only
    they know, and press Delete. False: they closed it. Null: this phone couldn't. */
export async function keepElsewhere(what: Stuck): Promise<boolean | null> {
  try {
    const { files } = await phone("Brought", "out", { item: what.item.id });
    if (!Array.isArray(files) || !files.length) return null;
    await phone("Share", "share", { files });
  } catch (e) { return /cancel/i.test(String((e as { message?: unknown } | null)?.message ?? e)) ? false : null; }
  return true;
}
/** They have them somewhere else, or don't want them: they pressed Delete. */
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

export function __resetBroughtForTests(): void { owner = null; tell = null; here = []; flat = []; stuck = null; going = null; again = false; pressed = false; held = 0; lost = []; rest.clear(); cant.clear(); wontGo.clear(); leftAlone.clear(); toldOf.clear(); ready.clear(); listening.clear(); }
