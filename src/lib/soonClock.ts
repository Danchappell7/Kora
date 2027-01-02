/* ============================================================
   KANBO — before a meeting, on the website: the clock. Every open tab
   looks every few seconds at what's known and shows what's next in the
   sidebar. One of them (lib/soonTabs.ts) reads the calendars, and says
   when a meeting is near: as a card in the tab that's in front, or as a
   notice of the computer when none is. Whatever is said of a meeting is
   written down in the same breath, so nobody says it again.
   What's kept is in this browser only, and goes when they sign out
   (lib/soon.ts forgetSoon).
   ============================================================ */
import { switchArea } from "../entryChunks";
import { HIDDEN_CALENDARS_KEY, loadHiddenCalendars } from "./calendars";
import { localZone } from "./cal/days";
import { readPrefs } from "./cal/prefs";
import { MEET, type MeetChoice } from "./phoneNotices";
import { pushIsFor } from "./push";
import { forgetSoon, KEPT, MEETING, openerOf, SAID, show, SOON_CHANGED, type CalendarsGot } from "./soon";
import { HALF, isDue, isOn, keepOf, LATE, lineOf, noticeOf, saidOf, soonIn, USUAL, type Said, type SoonKept, type SoonMeeting } from "./soonRules";
import { dropOwn, get, inFront, put, putOwn, tabName, tabsFor } from "./soonTabs";

const LOOK = 5000, STALE = 5 * 60_000, SETTLE = 5000, READ_MS = 20_000, AHEAD = 24 * 3_600_000;

export const soonKept = (uid: string): SoonKept => { const k = get<SoonKept>(KEPT + uid); return k && Array.isArray(k.all) ? k : { at: 0, all: [] }; };
/** How long before, as they've chosen it on this device; 0 is never. */
export const soonLead = (uid: string): number => { const min = get<MeetChoice>(MEET + uid)?.min; return typeof min === "number" ? min : USUAL; };
export const chooseLead = (uid: string, c: MeetChoice): void => { put(MEET + uid, c); };
/** May this browser show Kanbo's notices? "none": it has no such thing (an iPhone's, until Kanbo is on its Home Screen). */
export const noticesHere = (): NotificationPermission | "none" => { try { return typeof Notification === "undefined" ? "none" : Notification.permission; } catch { return "none"; } };

/** May the computer say it as well? The browser's yes is for everybody who uses it, and stays when Kanbo's notifications are switched off: so it's only
 *  for somebody who has chosen a time themselves, or has those on here (as on a phone: beforeMeeting.ts leadOf). */
export const mayNotify = (uid: string): boolean => noticesHere() === "granted" && (get<MeetChoice>(MEET + uid)?.own === true || pushIsFor(uid));

/** To an address in Kanbo, in place: from its own pages, or out of the CRM (which asks first about what isn't saved). */
export const goSoon = (path: string): void => { const open = openerOf(); if (open) open(path); else switchArea(path); };

let now_: { uid: string; look(): void } | null = null;
/** Their cards are closed, for good. (`ids`: every copy's.) */
export function closeSoon(ids: string[]): void {
  if (!now_) return;
  put(SAID + now_.uid, { ...get<Said>(SAID + now_.uid), ...Object.fromEntries(ids.map((id) => [id, "closed"])) });
  now_.look();
}

/** While somebody is signed in, in this tab. */
export function watchSoon(uid: string): { read(got: CalendarsGot): void; stop(): void } {
  const me = tabName(), began = Date.now(), shownHere: Notification[] = [];
  let over = false, reading = false, saying = false, tried = 0, first: ReturnType<typeof setTimeout> | undefined;
  forgetSoon(uid);   // (what somebody else left here, when this browser was closed on them)
  const tabs = tabsFor(uid, me.name, () => { clearTimeout(first); first = setTimeout(look, 500); });   // (whoever had it may just have said something)

  const said = (now: number): Said => Object.fromEntries(Object.entries(get<Said>(SAID + uid) ?? {}).filter(([id]) => now < Number(id.slice(id.lastIndexOf("@") + 1)) + LATE));
  const coming = (now: number) => soonIn(soonKept(uid).all, loadHiddenCalendars(), now);
  const write = (read: CalendarsGot) => {
    // (a server that can't say yet which ones they've declined, or are somebody else's: then nothing is said at all, and it isn't asked for this again)
    const got = read?.reminds ? read : null;
    const now = Date.now(), k: SoonKept = { at: now, has: !!got, all: got ? keepOf(got.events, got.warnings, soonKept(uid).all, now) : [] };
    // (no room for them: the others mustn't take "just read, and nothing there" for it)
    if (!put(KEPT + uid, k)) { put(KEPT + uid, { at: 0, has: k.has, all: [] } satisfies SoonKept); putOwn(KEPT + uid, k); }
    window.dispatchEvent(new Event(SOON_CHANGED));
  };
  /** What Kanbo has read anyway: months of it. Where a calendar has more in them than it gives at once the end is missing, and that may be today: then the day is read from here. */
  const handed = (got: CalendarsGot) => {
    if (!got?.reminds || !got.warnings.some((w) => w.cut)) { write(got); return; }
    put(KEPT + uid, { ...soonKept(uid), has: true });
    window.dispatchEvent(new Event(SOON_CHANGED));
  };

  function look(): void {
    if (over) return;
    tabs.look();
    // (None: nobody reads the calendars then, so what's next wouldn't be true for long)
    if (!soonLead(uid)) { show(null); return; }
    const now = Date.now(), all = coming(now), was = said(now);
    show({ line: lineOf(all, now), cards: all.filter((m) => saidOf(m, was) === me.name && isOn(m, now)), now });
    if (tabs.mine()) void look2();
  }
  /** what only one of them does */
  async function look2(): Promise<void> {
    const lead = soonLead(uid), k = soonKept(uid);
    if (!lead || k.has === false || reading || saying) return;
    saying = true;
    try {
      const may = mayNotify(uid), front = inFront() ? [me.name] : await tabs.front();
      // (nobody there to see it, and no notice allowed: the calendars needn't be read for that either)
      if (over || !tabs.mine() || (!may && !front.length)) return;
      // (`tried`: where the store doesn't hold when that was, it's still only once in a while)
      if ((Date.now() - k.at >= STALE || k.at > Date.now()) && Math.abs(Date.now() - tried) >= STALE) {
        // (a moment after the beginning: Kanbo is probably reading them itself. Until then nothing is said: it may have been moved since)
        if (Date.now() - began >= SETTLE) void read();
        return;
      }
      const now = Date.now(), early = front.length ? 0 : HALF, was = said(now), due = coming(now).filter((m) => !saidOf(m, was) && isDue(m, lead, now, early));
      if (!due.length) return;
      const to = inFront() ? me.name : front[0] ?? "notice";   // (they may have come back while the tabs were asked)
      const kept = put(SAID + uid, { ...was, ...Object.fromEntries(due.flatMap((m) => m.ids.map((id) => [id, to]))) });
      // (on their screen, but they're in something else: a card in a corner of it isn't seen, so it's both)
      if (to === me.name) { look(); if (may && !document.hasFocus()) for (const m of due) void notice(m, lead); return; }
      if (to !== "notice" && kept) return;   // (that tab hears of it by the store; where it can't, the computer says it)
      for (const m of due) if (!(await notice(m, lead))) { const s = said(Date.now()); for (const id of m.ids) delete s[id]; put(SAID + uid, s); }   // (then it's a card, when they're back)
    } catch { /* the next look */ } finally { saying = false; }
  }

  async function notice(m: SoonMeeting, lead: number): Promise<boolean> {
    const { title, body, url, join } = noticeOf(m, lead, Date.now(), localZone(), readPrefs(uid).twelve);
    const o = { body, icon: "/icon-192.png?2", badge: "/badge-96.png?2", tag: `meeting-${m.id}`, lang: "en-GB", data: { url, kind: MEETING, of: uid, join } };
    try {
      const reg = await navigator.serviceWorker?.getRegistration?.("/");
      if (over) return true;
      if (reg?.active) { await reg.showNotification(title, { ...o, ...(join ? { actions: [{ action: "join", title: "Join" }] } : {}) } as NotificationOptions); return true; }
    } catch { /* from the page, then */ }
    try {
      const n = new Notification(title, o);
      n.onclick = () => { window.focus(); n.close(); goSoon(url); };
      shownHere.push(n);
      return true;
    } catch { return false; }
  }

  async function read(): Promise<void> {
    if (reading) return;
    reading = true; tried = Date.now();
    const k = soonKept(uid);
    put(KEPT + uid, { ...k, at: Date.now() });   // (tried: one that fails isn't tried again at once)
    let ok = true; const missed = () => { ok = false; };
    const late = new Promise<null>((r) => setTimeout(() => { ok = false; r(null); }, READ_MS));
    try {
      const got = await Promise.race([late, (async () => {
        const { store } = await import("../data/store"), t = Date.now();
        const some = k.has || (await store.listCalendarConnections(missed)).length > 0;
        return some && ok ? store.loadExternalEvents(new Date(t).toISOString(), new Date(t + AHEAD).toISOString(), missed) : null;
      })()]);
      if (ok && !over) write(got);
    } catch { /* what was known stays */ } finally { reading = false; }
    look();
  }

  const heard = (e: StorageEvent) => { if (e.key === null || [KEPT + uid, SAID + uid, MEET + uid, HIDDEN_CALENDARS_KEY].includes(e.key)) look(); };
  window.addEventListener("storage", heard);
  window.addEventListener(SOON_CHANGED, look);
  document.addEventListener("visibilitychange", look);
  const every = setInterval(look, LOOK);
  const here = now_ = { uid, look };
  look();
  return {
    read: (got) => { if (!over) handed(got); },
    stop: () => {
      over = true;
      if (now_ === here) now_ = null;
      clearInterval(every); clearTimeout(first); tabs.stop(); me.stop(); dropOwn();
      window.removeEventListener("storage", heard); window.removeEventListener(SOON_CHANGED, look); document.removeEventListener("visibilitychange", look);
      shownHere.forEach((n) => n.close());
    },
  };
}
