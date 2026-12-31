/* What hasn't been sent yet, kept a second time outside the web view (the app only). A phone that runs out of space may clear a web
   view's storage, and these changes are nowhere else. What's in the storage is the truth: the second copy is read only when that has
   been cleared, which is when the mark this leaves in it has gone. */
type Kept = { getItem(key: string): Promise<string | null>; setItem(key: string, value: string): Promise<void>; removeItem(key: string): Promise<void> };
interface Entry { id?: string; op?: { id?: string } }

const KEY = "kanbo-unsent", HERE = "kanbo-here";
/** Waiting, turned down, and set aside when a sign-in ran out (the names lib/offlineQueue and auth/localData give them). */
const PLACES = ["kanbo-offline-queue:", "kanbo-offline-deadletter:", "kanbo-offline-stash-"];
/** More than this isn't kept twice: the phone's safe is no place for a whole import. */
const MOST = 1_000_000;

const read = (key: string): string | null => { try { return window.localStorage.getItem(key); } catch { return null; } };
const list = (raw: string | null): Entry[] => { try { const v = JSON.parse(raw ?? "[]") as unknown; return Array.isArray(v) ? (v as Entry[]) : []; } catch { return []; } };
const idOf = (e: Entry) => e.op?.id ?? e.id;

/** Storage that has been cleared gets them back, before whatever was done since. */
async function bringBack(kept: Kept): Promise<boolean> {
  if (read(HERE)) return false;
  const raw = await kept.getItem(KEY);
  try {
    window.localStorage.setItem(HERE, "1");
    if (!raw) return false;
    const { who, was } = JSON.parse(raw) as { who: string; was: (string | null)[] };
    PLACES.forEach((place, i) => {
      if (!was[i]) return;
      const now = list(read(place + who)), had = new Set(now.map(idOf));
      window.localStorage.setItem(place + who, JSON.stringify([...list(was[i]).filter((e) => !had.has(idOf(e))), ...now]));
    });
    return true;
  } catch { return false; }
}

export async function keepUnsent(kept: Kept): Promise<void> {
  const back = await bringBack(kept), { offlineQueue } = await import("./offlineQueue");
  if (back) offlineQueue.setUser(offlineQueue.currentUser()); // (read again, should somebody be signed in by now)
  // (whose the copy is: what they threw away as they signed out goes from it too, though nobody is signed in now)
  let who: string | null = null, last: string | null = null, timer: number | undefined;
  try { who = (JSON.parse((await kept.getItem(KEY)) ?? "null") as { who?: string } | null)?.who ?? null; } catch { /* unreadable: it's written anew */ }
  const write = () => {
    const was = PLACES.map((place) => read(place + who)), next = was.some(Boolean) ? JSON.stringify({ who, was }) : "";
    if (next === last) return;
    last = next; void (next && next.length <= MOST ? kept.setItem(KEY, next) : kept.removeItem(KEY));
  };
  // (a moment later: what's set aside leaves the queue first)
  const note = () => { who = offlineQueue.currentUser() ?? who; if (who) { window.clearTimeout(timer); timer = window.setTimeout(write, 300); } };
  offlineQueue.subscribe(note); offlineQueue.subscribeDeadLetters(note);
}
