/* ============================================================
   KANBO — somebody was rung from the CRM, in the phone app. Call hands
   over to the phone, and by the time the call ends a message that
   offered to log it would be long gone. So who it was and when is
   noted here, and coming back asks how it went (crm/shell/FromPhone.tsx).

   Kept for as long as the "tab" lives: whileAway.ts brings it back when
   the phone has shut Kanbo meanwhile, and signing out forgets it, as
   everything of the CRM's (lib/crmLocal.ts). Once, and for three hours.
   ============================================================ */
export interface Rang { ws: string; id: string; /** as the question calls them: "Ana" */ name: string; at: number; /** out of sight since */ left?: number; /** …and here again */ back?: number; /** …and once more out of sight, the question still unanswered */ off?: number; /** they've begun to answer: nothing moves any more */ held?: boolean }

const KEY = "kanbo-crm-rang";
/** The phone asks first ("Call +44…?"). Still in sight after this, they said no: whatever they leave for later is something else. */
const ASKED_MS = 10_000;
/** Less than this wasn't a call; more, and nobody remembers. */
const SHORT_MS = 10_000, LONG_MS = 3 * 3_600_000;
/** A call goes on behind a look at Kanbo only if they'd hardly rung, and went straight back to it. Any other time out of sight is something else: they're at their desk. */
const BARELY_MS = 60_000, STRAIGHT_MS = 30_000;

const read = (): Rang | null => { try { const r = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as Rang | null; return r && typeof r.id === "string" && typeof r.at === "number" ? r : null; } catch { return null; } };
const write = (r: Rang | null): void => { try { if (r) sessionStorage.setItem(KEY, JSON.stringify(r)); else sessionStorage.removeItem(KEY); } catch { /* storage blocked: nothing is asked */ } };

const heard = new Set<() => void>();
export const onRang = (f: () => void): (() => void) => { heard.add(f); return () => { heard.delete(f); }; };

/** Call was pressed. */
export const noteCall = (ws: string, id: string, name: string): void => write({ ws, id, name, at: Date.now() });
/** What whileAway.ts has put aside while nobody was looking. */
const ASIDE = "kanbo-app-away";
/** It was logged, or it won't be. (Not another one that was made since.) Also when that became known out of sight: what's put aside would ask again. */
export function forgetCall(at: number): void {
  if (read()?.at === at) write(null);
  try {
    const aside = JSON.parse(localStorage.getItem(ASIDE) ?? "null") as { kept?: Record<string, string> } | null, mine = aside?.kept?.[KEY];
    if (mine && (JSON.parse(mine) as Rang | null)?.at === at) { delete aside!.kept![KEY]; localStorage.setItem(ASIDE, JSON.stringify(aside)); }
  } catch { /* nothing there that can be read */ }
}

/** They've touched the question about it. */
export function holdCall(at: number): void { const r = read(); if (r?.at === at && !r.held) write({ ...r, held: true }); }

/** They went to ring somebody, and it's not too long ago. */
export const callWaits = (): boolean => { const r = read(), now = Date.now(); return !!r?.left && now >= r.at && now - r.at < LONG_MS; };
/** The call to ask about, now that they're back. Null: there's none, or it's another workspace's, which is never asked about here. */
export function callToAsk(ws: string): { id: string; name: string; at: number; minutes: number } | null {
  const r = read();
  if (!r?.left || !r.back) return null;
  if (!callWaits() || r.ws !== ws) { write(null); return null; }
  return { id: r.id, name: r.name, at: r.at, minutes: Math.max(1, Math.round((r.back - r.left) / 60_000)) };
}

function gone(): void {
  const r = read(), now = Date.now();
  if (r?.back) { write({ ...r, off: now }); return; }
  if (!r || r.left) return;
  const since = now - r.at;
  write(since >= 0 && since < ASKED_MS ? { ...r, left: now } : null);
}
/** In sight again: also right after the phone has started Kanbo afresh. */
export function backFromCall(): void {
  const r = read();
  if (!r?.left) return;
  const now = Date.now(), away = now - (r.off ?? r.left);
  // (a look at their notes as it rang: it went on until now)
  if (r.back) {
    if (!r.off) return;
    const on = !r.held && r.back - r.left < BARELY_MS && r.off - r.back <= STRAIGHT_MS && away >= SHORT_MS && now - r.left <= LONG_MS;
    write({ ...r, off: undefined, back: on ? now : r.back });
    if (on) heard.forEach((f) => f());
    return;
  }
  if (away < SHORT_MS || away > LONG_MS) { write(null); return; }
  write({ ...r, back: now });
  heard.forEach((f) => f());
}
/** On the document, so it's noted before whileAway.ts puts everything aside. */
export function hearCalls(): void {
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") gone(); else backFromCall(); });
  if (document.visibilityState !== "hidden") backFromCall();
}
