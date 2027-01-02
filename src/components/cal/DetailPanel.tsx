/* KANBO — Calendar: what's chosen, with everything about it; or, with nothing chosen, what's next. Changes that were typed and not saved are
   kept, whatever is chosen after: the strip at the bottom has the way back to them. */
import { useRef } from "react";
import type { ExternalEvent } from "../../data/types";
import { reasonOf } from "../../lib/cal/api";
import { dayAt } from "../../lib/cal/days";
import { draftOf } from "../../lib/cal/draft";
import { eventCalendarKey, shownCalendar } from "../../lib/calendars";
import { Button } from "../primitives";
import { useToast } from "../Toast";
import { EventDetails } from "./panel/EventDetails";
import { TaskDetails } from "./panel/TaskDetails";
import { changed, discard, forget, oneOf, unsavedOf, useUnsaved, type Unsaved } from "./panel/unsaved";
import { Several, Upcoming } from "./panel/Upcoming";
import { wrong } from "./panel/useEdits";
import { useLost } from "./panel/useLost";
import type { DetailProps } from "./parts";
import "./panels.css";

export function DetailPanel(p: DetailProps) {
  const { chosen, fit, data } = p, toast = useToast(), looking = useRef(false), one = chosen.length === 1 ? chosen[0] : null, left = [...useUnsaved().values()].find((u) => u.e.id !== one?.id && !u.sent && u.lost !== "due" && changed(u));
  // (to the day it's on now, not the one that was typed: that one isn't saved)
  const go = (e: ExternalEvent) => { const day = e.allDay ? e.start.slice(0, 10) : dayAt(Date.parse(e.start), p.zone); if (!p.days.includes(day)) p.onGo(day); if (!shownCalendar(e, p.hidden)) p.onHide(eventCalendarKey(e)); p.onChoose?.(e.id); };
  const find = useLost(p, go);
  /** it isn't there any more: what was typed goes on as something new */
  const anew = (u: Unsaved) => {
    const name = `“${u.e.title || "No title"}” isn't in the calendar any more`, cals = data.accounts.flatMap((a) => a.calendars).filter((c) => c.canWrite), key = eventCalendarKey(u.e), cal = cals.find((c) => c.key === key) ?? cals.find((c) => c.key === p.prefs.defaultCal) ?? cals[0];
    if (!p.onMake || !cal) { toast.error(`${name}.`); return; }
    const d = draftOf(u.e, u.form, p.zone, cal.key); if (!p.days.includes(d.spot.day)) p.onGo(d.spot.day);
    p.onMake(d.spot, { title: d.title, cal: cal.key, makes: "event", more: d.more }); forget(u.e.id); toast.toast(`${name}. What you typed is in a new one now.`);
  };
  const goOn = async (u: Unsaved) => {
    if (looking.current) return;
    if (u.lost) { looking.current = true; try { await find(u); } finally { looking.current = false; } return; }
    if (data.events.some((x) => x.id === u.e.id)) { go(u.e); return; }
    // (not among the ones here: it may only be on other days, so the calendar is asked)
    looking.current = true;
    try { await data.details(u.e); } catch (x) { const now = unsavedOf(u.e.id); if (reasonOf(x) !== "gone") toast.error(wrong(x)); else if (now) anew(now); return; } finally { looking.current = false; }
    go(u.e);
  };
  const shown = p.waiting ? null : chosen.length > 1 ? <Several {...p} /> : one?.kind === "event" ? <EventDetails key={oneOf(one.id)} {...p} b={one} into={p.into?.id === one.id ? p.into.held : null} /> : one?.kind === "task" ? <TaskDetails key={one.id} {...p} b={one} /> : fit ? fit.detailOn && <Upcoming {...p} /> : null;
  return (
    <>
      {shown}
      {left && <div className="kcp-strip" role="status"><span>{left.lost ? `Kanbo can't tell whether your change to “${left.e.title || "No title"}” was saved. Look at it in the calendar.` : `Your changes to “${left.e.title || "No title"}” aren't saved.`}</span><Button size="sm" variant="ghost" onClick={() => discard(left.e.id)}>Discard</Button><Button size="sm" onClick={() => { void goOn(left); }}>Go on</Button></div>}
    </>
  );
}
