/* KANBO — Calendar: what's chosen, with everything about it; or, with nothing chosen, what's next. Changes that were typed and not saved are
   kept, whatever is chosen after: the strip at the bottom has the way back to them. */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ExternalEvent } from "../../data/types";
import { reasonOf } from "../../lib/cal/api";
import { dayFull } from "../../lib/cal/days";
import { draftOf } from "../../lib/cal/draft";
import { inShort } from "../../lib/cal/words";
import { eventCalendarKey, shownCalendar } from "../../lib/calendars";
import { Button } from "../primitives";
import { useToast } from "../Toast";
import { EventDetails } from "./panel/EventDetails";
import { inField } from "./panel/held";
import { itsDay, named, startDay } from "./panel/itsDay";
import { TaskDetails } from "./panel/TaskDetails";
import { besides, changed, discard, follow, forget, oneOf, unsavedOf, useUnsaved, type Unsaved } from "./panel/unsaved";
import { Several, Upcoming } from "./panel/Upcoming";
import { wrong } from "./panel/useEdits";
import { useDrawn, useLost } from "./panel/useLost";
import { useRead } from "./panel/useRead";
import type { DetailProps } from "./parts";
import "./panels.css";

/** The line at the foot of the days. How tall it is, is said on the page: Kanbo's messages stand above it (cal.css) */
function Strip({ u, busy, onDiscard, onGoOn }: { u: Unsaved; busy: boolean; onDiscard(): void; onGoOn(): void }) {
  const box = useRef<HTMLDivElement>(null), name = `“${inShort(u.e.title)}”`, read = useRead(u.e.id);
  useLayoutEffect(() => {
    const el = box.current, page = document.documentElement; if (!el) return;
    const say = () => page.style.setProperty("--kcp-strip", `${el.offsetHeight}px`), sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(say); say(); sizes?.observe(el);
    return () => { sizes?.disconnect(); page.style.removeProperty("--kcp-strip"); };
  }, []);
  return <div ref={box} className="kcp-strip" role="status"><span>{u.lost ? `Kanbo can't tell whether your change to ${name} was saved. Look at it in the calendar.` : `Your changes to ${name} aren't saved.`}</span>{/* (an Enter that's held is one press: the next one's words aren't thrown away with it) */}<div onKeyDown={(e) => { if (e.repeat) e.preventDefault(); }}><Button size="sm" variant="ghost" onClick={read(onDiscard)}>Discard</Button><Button size="sm" loading={busy} onClick={read(onGoOn)}>Go on</Button></div></div>;
}

export function DetailPanel(p: DetailProps) {
  const { chosen, fit, data } = p, toast = useToast(), looking = useRef(false), [busy, setBusy] = useState(false), one = chosen.length === 1 ? chosen[0] : null, unsaved = useUnsaved(), left = [...unsaved.values()].find((u) => u.e.id !== one?.id && !u.sent && u.lost !== "due" && changed(u));
  const latest = useRef(p), drawn = useDrawn(); latest.current = p;
  useEffect(() => { for (const u of unsaved.values()) if (!u.beside) besides(u.e.id, named(u.e, data.events)); }, [unsaved, data.events]);
  /** What was open when "Go on" was pressed, as long as the calendar hasn't answered. Whoever has gone on to something else by then (a form, another event, a
   *  field) is left alone: nothing comes up under their hands, where the next letters would be keys. What was typed is kept, and so is the line */
  const since = useRef<{ waiting: boolean; open: ReadonlySet<string> } | null>(null);
  const busyNow = (): boolean => { const s = since.current, p = latest.current; return !!s && ((!!p.waiting && !s.waiting) || p.chosen.some((b) => !s.open.has(b.id)) || inField()); };
  /** the one that's being brought up: where it doesn't come, that's said */
  const [due, setDue] = useState<{ id: string; title: string } | null>(null);
  // (to the day it's on now, not the one that was typed: that one isn't saved)
  const go = (e: ExternalEvent) => { if (busyNow()) return; const p = latest.current, day = startDay(e, p.zone); setDue({ id: e.id, title: e.title }); p.onShow?.(e.id); if (!p.days.includes(day)) p.onGo(day); if (!shownCalendar(e, p.hidden)) p.onHide(eventCalendarKey(e)); p.onChoose?.(e.id); };
  const find = useLost(p, go), came = !due || chosen.length > 0 || !!p.waiting, still = data.loading || data.syncing;
  useEffect(() => {
    if (!due) return; if (came) { setDue(null); return; } if (still) return;
    const t = setTimeout(() => { setDue(null); toast.error(`Kanbo can't show “${inShort(due.title)}” just now. What you typed in it is kept.`); }, 400); return () => clearTimeout(t);
  }, [due, came, still, toast]);
  /** it isn't there any more: what was typed goes on as something new */
  const anew = (u: Unsaved, why: string) => {
    const p = latest.current, cals = p.data.accounts.flatMap((a) => a.calendars).filter((c) => c.canWrite), key = eventCalendarKey(u.e), cal = cals.find((c) => c.key === key) ?? cals.find((c) => c.key === p.prefs.defaultCal) ?? cals[0];
    if (!p.onMake || !cal) { toast.error(`${why} There's no calendar Kanbo can add it to, so what you typed is kept here.`); return; }
    const d = draftOf(u.e, u.form, p.zone, cal.key); if (!p.days.includes(d.spot.day)) p.onGo(d.spot.day);
    p.onMake(d.spot, { title: d.title, cal: cal.key, makes: "event", more: d.more }); forget(u.e.id); toast.toast(`${why} What you typed is in a new one now.`);
  };
  /** the event that it is by now, with what was typed in it */
  const take = (u: Unsaved, got: ExternalEvent) => {
    const { zone, data } = latest.current, day = startDay(got, zone), name = `“${inShort(got.title)}”`, key = eventCalendarKey(got);
    if (!follow(u.e.id, got)) { toast.error(`${name} on ${dayFull(day)} already has other changes that aren't saved. Save or discard those first.`); go(got); return; }
    const where = [day !== startDay(u.e, zone) && `on ${dayFull(day)}`, key !== eventCalendarKey(u.e) && `in “${inShort(data.accounts.flatMap((a) => a.calendars).find((c) => c.key === key)?.name ?? got.calendarName ?? "another calendar")}”`].filter(Boolean).join(", ");
    // (the day it is now may belong to others than the one it was typed in: that's said, whatever day it's on)
    if (got.id !== u.e.id && (where || (!!u.e.series && !!got.series && got.series !== u.e.series))) toast.toast(`${where ? `${name} is ${where} now` : `${name} on ${dayFull(day)} is part of another series now`}. What you typed is in it, and isn't saved yet.`);
    go(got);
  };
  const bring = async (was: Unsaved): Promise<void> => {
    const { id } = was.e, now = () => latest.current, here = (x: string) => now().data.events.find((e) => e.id === x), name = `“${inShort(was.e.title)}”`, day = startDay(was.e, now().zone); let u: Unsaved | undefined = was;
    const known = here(id); if (known) { go(known); return; }
    // (not among the ones here: it may only be on other days, so the calendar is asked. It may be there under another id, or be the first of a series now)
    try { const got = await now().data.details(was.e); const it = got.series ? "none" : itsDay(was.e, now().data.events, now().zone, was.beside); u = unsavedOf(id); if (u) take(u, typeof it === "string" ? got : it); return; } catch (x) { if (reasonOf(x) !== "gone") { toast.error(`${wrong(x)} What you typed is kept.`); return; } }
    // gone, under that id: the days round it are read, and looked through for the one it is now
    if (busyNow()) return;
    if (!now().days.includes(day)) { now().onGo(day); await drawn(); }
    await now().data.refresh(); await drawn();
    const { data, zone } = now(), it = itsDay(was.e, data.events, zone, was.beside); u = unsavedOf(id); if (!u) return;   // (thrown away meanwhile)
    if (typeof it !== "string") { let got = it; try { got = await data.details(it); } catch { /* (it's in the list, so it can be opened) */ } u = unsavedOf(id); if (u) take(u, got); return; }
    if (data.loading || data.warnings.some((w) => w.connectionId === was.e.connectionId && !w.cut)) { toast.error(`Kanbo can't read that calendar just now, so it can't look for ${name}. What you typed is kept.`); return; }
    if (busyNow()) return;
    anew(u, it === "many" ? `${name} is there more than once on ${dayFull(day)}, so Kanbo can't tell which one you meant.` : was.e.series ? `${name} isn't on ${dayFull(day)} any more.` : `${name} isn't in the calendar any more.`);
  };
  const goOn = async (u: Unsaved) => {
    if (looking.current) return; looking.current = true; setBusy(true);
    if (inField()) (document.activeElement as HTMLElement).blur();   // (an iPad leaves the focus where it was)
    since.current = { waiting: !!p.waiting, open: new Set(chosen.map((b) => b.id)) };
    try { await (u.lost ? find(u) : bring(u)); } finally { looking.current = false; since.current = null; setBusy(false); }
  };
  const shown = p.waiting ? null : chosen.length > 1 ? <Several {...p} /> : one?.kind === "event" ? <EventDetails key={oneOf(one.id)} {...p} b={one} into={p.into?.id === one.id ? p.into.held : null} /> : one?.kind === "task" ? <TaskDetails key={one.id} {...p} b={one} /> : fit ? fit.detailOn && <Upcoming {...p} /> : null;
  return (
    <>
      {shown}
      {left && <Strip u={left} busy={busy} onDiscard={() => discard(left.e.id)} onGoOn={() => { void goOn(left); }} />}
    </>
  );
}
