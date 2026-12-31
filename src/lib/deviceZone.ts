/* ============================================================
   KANBO — the time zone this device is in, told to Kanbo's server
   (database update 0065), so a task due at 15:00 rings at 15:00
   where its person is. The device used last is the one that counts:
   it's said again when Kanbo is opened in another zone, or half a day
   after the last time. Only the zone's name is sent ("Europe/London"),
   only the last one is kept, and no teammate can read it.

   timedReminders() says whether the server can remind at a task's own
   time at all (0065 is in): Settings offers the choice only then.
   ============================================================ */
import { supabase } from "./supabase";

interface Said { uid: string; zone: string; /** 0065 is in */ there: boolean; at: number }
const KEY = "kanbo-zone", AGAIN_MS = 12 * 3_600_000;

let owner: string | null = null;
let asking: { uid: string; zone: string; answer: Promise<boolean> } | null = null;

const here = (): string => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch { return ""; } };
function said(uid: string): Said | null {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || "null") as Partial<Said> | null;
    return s?.uid === uid && typeof s.zone === "string" && typeof s.at === "number" && s.at <= Date.now() ? { uid, zone: s.zone, there: s.there === true, at: s.at } : null;
  } catch { return null; }
}

/** Say it, unless that was done a moment ago. `now`: ask even so where the last answer was "not yet" (Settings is open). */
async function tell(uid: string, now = false): Promise<boolean> {
  if (!supabase) return true;                                      // the demo
  const zone = here(), last = said(uid);
  if (!zone) return last?.there ?? false;
  if (last && last.zone === zone && Date.now() - last.at < AGAIN_MS && (last.there || !now)) return last.there;
  if (asking?.uid === uid && asking.zone === zone) return asking.answer;
  const answer = (async () => {
    try {
      const { error, status } = await supabase!.rpc("save_my_zone", { p_zone: zone });
      // no connection, a bad moment, or somebody who's still waiting to be let in: as it was, and said another time
      if (error && status !== 404) return last?.there ?? false;
      const there = !error;
      if (uid === owner) try { localStorage.setItem(KEY, JSON.stringify({ uid, zone, there, at: Date.now() } satisfies Said)); } catch { /* full or shut off: said again next time */ }
      return there;
    } catch { return last?.there ?? false; }
  })();
  asking = { uid, zone, answer };
  void answer.finally(() => { if (asking?.answer === answer) asking = null; });
  return answer;
}

/** While somebody is signed in: said now, and whenever they come back to Kanbo. Returns the end of it. */
export function keepZone(uid: string | null): () => void {
  owner = uid;
  if (!uid || !supabase) return () => { if (owner === uid) owner = null; };
  const go = () => { if (document.visibilityState !== "hidden") void tell(uid); };
  go();
  document.addEventListener("visibilitychange", go);
  return () => { document.removeEventListener("visibilitychange", go); if (owner === uid) owner = null; };
}

/** Can Kanbo remind at a task's own time (0065)? */
export const timedReminders = (): Promise<boolean> => (supabase ? (owner ? tell(owner, true) : Promise.resolve(false)) : Promise.resolve(true));
