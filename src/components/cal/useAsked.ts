/* ============================================================
   KANBO — Calendar: what the page is asked for from somewhere else: an
   event (the word before a meeting, a row of the command menu) or a
   wish (the calendar's commands in that menu). The page may have only
   just opened, with nothing read yet, so each waits until it can be
   done; and somebody who goes on to something else is left alone.
   ============================================================ */
import { useEffect, useRef } from "react";
import { shownCalendar } from "../../lib/calendars";
import type { CalPrefs } from "../../lib/cal/prefs";
import type { CalendarData } from "../../lib/cal/types";
import type { CalWish, EventLink } from "../../lib/settingsLink";
import { writableOf } from "./booking/BookingDesk";
import { openDesk, useDesk } from "./booking/desk";
import { fresh } from "./booking/links";
import type { PanelProps } from "./parts";

/** for so long it waits */
const WAIT_MS = 20_000;

export interface Asked {
  at?: EventLink | null; onAt?(): void;
  wish?: CalWish | null; onWish?(): void;
}
interface Here {
  panel: PanelProps; data: CalendarData; prefs: CalPrefs; onPrefs(p: Partial<CalPrefs>): void; zone: string; days: string[]; hidden: ReadonlySet<string>;
  /** what's chosen, and what's being made: when those change, somebody has gone on */
  selected: ReadonlySet<string>; draft: unknown;
  clear(): void; go(day: string): void; /** the same, also where that day is left out of the view */ show(day: string, month?: boolean): void; say(words: string): void;
  /** this one is shown whatever the page leaves out (an event they've said no to) */
  onShow(id: string): void;
  onNew(): void; /** something can be added to a calendar */ may: boolean; onDate(): void;
}

export function useAsked({ at, onAt, wish, onWish }: Asked, h: Here): void {
  const { data, zone, prefs, selected, draft, panel, go } = h;
  const asked = useRef<{ link: EventLink; till: number; over: unknown[]; again?: true } | null>(null), wished = useRef<{ w: CalWish; till: number } | null>(null);
  useEffect(() => {
    if (!at) return;
    asked.current = { link: at, till: Date.now() + WAIT_MS, over: [selected, draft] }; wished.current = null;
    h.clear(); if (at.day) go(at.day);
    onAt?.();
  }, [at]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const a = asked.current; if (!a) return;
    // (not any more: they've gone on to something else, or it takes too long)
    if (Date.now() > a.till || (selected.size && selected !== a.over[0]) || (draft && draft !== a.over[1])) { asked.current = null; return; }
    if (selected.size || draft) return;   // (what was open when it was asked for is just closing)
    const { event, day, title } = a.link, e = data.events.find((x) => x.id === event), name = title ? `“${title}”` : "That event";
    if (e) {
      asked.current = null;
      if (!shownCalendar(e, h.hidden)) { h.say(`${name} is in a calendar you’ve hidden here.`); return; }
      h.onShow(e.id); panel.onChoose?.(e.id, true);
      return;
    }
    // (its days have been read, and read anew, for what was here may be from before it was made: then it isn't there)
    if (!day || !data.accounts.length || data.loading || data.syncing || panel.anchor !== day) return;
    if (!a.again) { a.again = true; void data.refresh(); return; }
    asked.current = null;
    h.say(data.warnings.some((w) => !w.cut) ? `Kanbo can’t find ${title ? name : "that event"} just now: some of your calendars didn’t answer.` : `${name} isn’t in your calendar any more.`);
  }); // (every time: what's read arrives in its own time)

  /* ---- a wish ---- */
  const desk = useDesk(panel.me);
  useEffect(() => {
    if (!wish) return;
    wished.current = { w: wish, till: Date.now() + WAIT_MS }; asked.current = null; h.clear(); onWish?.();
  }, [wish]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const it = wished.current; if (!it) return;
    if (Date.now() > it.till || selected.size || draft) { if (Date.now() > it.till) wished.current = null; return; }
    const done = () => { wished.current = null; }, { w } = it;
    if (w.do === "day") { done(); h.show(w.day, w.month); }
    else if (w.do === "date") { done(); h.onDate(); }
    else if (w.do === "new") { if (h.may) { done(); h.onNew(); } }
    else if (w.do === "mates") {
      if (!data.writes || !data.accounts.length) return;
      // (its part of the panel may be folded, and the panel shut: first the one, then the other, then the field)
      if (prefs.folded.includes("mates")) { h.onPrefs({ folded: prefs.folded.filter((x) => x !== "mates") }); return; }
      if (panel.fit && !panel.fit.sideOn) { panel.fit.onSide(true); return; }
      const field = document.querySelector<HTMLInputElement>('input[aria-label="See when somebody is busy"]'); if (!field) return;
      done(); setTimeout(() => { field.scrollIntoView?.({ block: "nearest" }); field.focus(); });
    } else {
      const can = writableOf({ data }); if (!desk.ready || !can.length) return;
      done(); if (panel.fit && panel.fit.side !== "beside") panel.fit.onSide(false);
      openDesk(fresh(w.do === "share" ? "once" : "weekly", panel.zones?.home ?? zone, data.accounts.flatMap((a) => a.calendars), can.find((c) => c.key === prefs.defaultCal) ?? can.find((c) => c.primary) ?? can[0]));
    }
  });
}
