/* KANBO — Calendar: what's chosen, with everything about it; or, with nothing chosen, what's next. Changes that were typed and not saved are
   kept, whatever is chosen after: the strip at the bottom has the way back to them. */
import { dayAt } from "../../lib/cal/days";
import { eventCalendarKey } from "../../lib/calendars";
import { Button } from "../primitives";
import { EventDetails } from "./panel/EventDetails";
import { TaskDetails } from "./panel/TaskDetails";
import { changed, forget, useUnsaved, type Unsaved } from "./panel/unsaved";
import { Several, Upcoming } from "./panel/Upcoming";
import type { DetailProps } from "./parts";
import "./panels.css";

export function DetailPanel(p: DetailProps) {
  const { chosen, fit } = p, one = chosen.length === 1 ? chosen[0] : null, left = [...useUnsaved().values()].find((u) => u.e.id !== one?.id && !u.sent && changed(u));
  // (to the day it's on now, not the one that was typed: that one isn't saved)
  const goOn = ({ e }: Unsaved) => { const day = e.allDay ? e.start.slice(0, 10) : dayAt(Date.parse(e.start), p.zone), key = eventCalendarKey(e); if (!p.days.includes(day)) p.onGo(day); if (p.hidden.has(key)) p.onHide(key); p.onChoose?.(e.id); };
  const shown = p.waiting ? null : chosen.length > 1 ? <Several {...p} /> : one?.kind === "event" ? <EventDetails key={one.id} {...p} b={one} /> : one?.kind === "task" ? <TaskDetails key={one.id} {...p} b={one} /> : fit ? fit.detailOn && <Upcoming {...p} /> : null;
  return (
    <>
      {shown}
      {left && <div className="kcp-strip" role="status"><span>Your changes to “{left.e.title || "No title"}” aren't saved.</span><Button size="sm" variant="ghost" onClick={() => forget(left.e.id)}>Discard</Button><Button size="sm" onClick={() => goOn(left)}>Go on</Button></div>}
    </>
  );
}
