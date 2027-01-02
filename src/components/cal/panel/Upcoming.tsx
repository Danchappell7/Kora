/* KANBO — Calendar: nothing chosen: what's next, with its Join, and the rest of today. And several chosen: what can be done to all of them. */
import { useMemo } from "react";
import type { Cal, EventBlock, TaskBlock } from "../../../lib/cal/types";
import { eventBlock, taskBlock } from "../../../lib/cal/blocks";
import { addDays, clock, dayAt, dayFull, minuteAt, monthOf } from "../../../lib/cal/days";
import { safeHref } from "../../../lib/cal/html";
import { mayJoin, soonWords, timeWords } from "../../../lib/cal/words";
import { getProject } from "../../../data/data";
import { Button, Icon, IconButton, Kbd, projectIdentity } from "../../primitives";
import { EventFaces } from "../../people/EventFaces";
import type { DetailProps } from "../parts";
import { Frame, fromLeft } from "./Frame";

/** the keys worth knowing. The rest is behind the last one */
const FEW = [["C", "Something new"], ["T", "Today"], ["← →", "Earlier, later"], ["?", "All the keys"]];
export function Upcoming(p: DetailProps) {
  const { data, tasks, hidden, zone, now, today, prefs } = p, home = p.zones?.home ?? zone;
  const { next, rest, whole, events } = useMemo(() => {
    const cals = new Map<string, Cal>(data.accounts.flatMap((a) => a.calendars).map((c) => [c.key, c]));
    const events = data.events.map((e) => eventBlock(e, zone, cals, hidden)).filter((b): b is EventBlock => !!b && !hidden.has(b.cal) && b.event.mine !== "no" && dayAt(b.start, zone) <= today && dayAt(Math.max(b.start, b.end - 1), zone) >= today);
    const mine = !prefs.tasks ? [] : tasks.flatMap((t) => { if (t.archivedAt || t.status === "done" || (t.assigneeId !== p.me && !t.collaborators?.includes(p.me))) return []; const proj = getProject(t.projectId), b = taskBlock(t, zone, dayAt(now, home), proj ? projectIdentity(proj).fill : "#6b7a90", false, undefined, home); return b && dayAt(b.start, zone) === today ? [b] : []; });
    const all = [...events, ...mine].sort((a, b) => a.start - b.start || a.end - b.end), timed = all.filter((b) => !b.allDay && b.end > now), meet = timed.find((b): b is EventBlock => b.kind === "event" && b.event.kind !== "focus" && b.event.kind !== "away");
    return { next: meet, rest: timed.filter((b) => b !== meet), whole: all.filter((b) => b.allDay), events: events.length > 0 };
  }, [data.accounts, data.events, tasks, hidden, zone, home, now, today, prefs.tasks, p.me]);
  const call = next?.event.join && safeHref(next.event.join.url), may = next && mayJoin(next, now);
  // (events are fetched by the month, for the days shown and ten on either side: from further away today's aren't here, unless it's been looked at before)
  const at = monthOf(today), far = !events && (at < monthOf(addDays(p.days[0], -10)) || at > monthOf(addDays(p.days[p.days.length - 1], 10))), choose = (id: string) => { if (p.fit?.detail === "sheet") p.fit.onDetail(false); p.onChoose?.(id); };
  const line = (b: EventBlock | TaskBlock) => (
    <li key={b.id}><button type="button" className="kcp-line" onClick={() => choose(b.id)}>
      {!b.allDay && <time>{clock(minuteAt(b.start, zone), prefs.twelve)}</time>}<i aria-hidden="true" data-kind={b.kind} style={{ "--c": b.color } as React.CSSProperties} /><span className="kcp-itemtext" dir="auto">{b.title || "No title"}</span></button></li>);
  return (
    <Frame place={p.fit?.detail ?? "beside"} label="What's next" onClose={() => p.fit?.onDetail(false)}>
      <div className="kcp-head"><span>{dayFull(today)}</span>{p.fit && p.fit.detail !== "beside" && <IconButton icon="x" size="sm" label="Close" onClick={() => p.fit?.onDetail(false)} />}</div>
      {next && <section className="kcp-next" aria-label="Next">
        <p data-now={next.start <= now || undefined}>{soonWords(next, now, zone, prefs.twelve)}</p>
        <h3><button type="button" dir="auto" onClick={() => choose(next.id)}>{next.title || "No title"}</button></h3>
        <p className="kcp-still">{timeWords(next.start, next.end, zone, prefs.twelve)}</p><EventFaces attendees={next.event.attendees} size={22} max={4} />
        {call && <a className="kbtn" data-variant={may ? "primary" : "secondary"} data-size="md" data-full="true" href={call} target="_blank" rel="noopener noreferrer"><Icon name="video" size={16} sw={1.75} /><span className="kbtn-label">Join{next.event.join!.name ? ` ${next.event.join!.name}` : ""}</span></a>}
      </section>}
      {rest.length > 0 && <section className="kcp-rest"><h4>{next ? "Also today" : "Still today"}</h4><ul>{rest.map(line)}</ul></section>}
      {whole.length > 0 && <section className="kcp-rest"><h4>All day</h4><ul>{whole.slice(0, 12).map(line)}</ul>{whole.length > 12 && <p className="kcp-hint">And {whole.length - 12} more.</p>}</section>}
      {(far || (!rest.length && !next && !whole.length)) && <div className="kcp-quietday"><p>{far ? "Today's events aren't fetched from this far away." : data.loading ? "Fetching your day…" : "Nothing left today."}</p>{far ? <Button size="sm" onClick={() => p.onGo(today)}>Back to today</Button> : !data.loading && p.onMake && <small>Press a day or an hour to put something there.</small>}</div>}
      {p.fit?.detail !== "sheet" && <dl className="kcp-few" aria-label="A few keys">{(p.onMake ? FEW : FEW.slice(1)).map(([k, does]) => <div key={k}><dt>{does}</dt><dd><Kbd>{k}</Kbd></dd></div>)}</dl>}
    </Frame>
  );
}

export function Several(p: DetailProps) {
  const { chosen } = p, ids = chosen.filter((b) => b.movable).map((b) => b.id), events = chosen.filter((b) => b.kind === "event" && b.movable), tasks = chosen.filter((b): b is TaskBlock => b.kind === "task" && !b.done && !b.fixed), still = chosen.length - ids.length;
  const by = (days: number) => p.onMove?.(ids, { days, minutes: 0 });
  return (
    <Frame place={p.fit?.detail ?? "beside"} label={`${chosen.length} chosen`} onClose={p.onClose} left={fromLeft(dayAt(chosen[0].start, p.zone), p.days, p.prefs.view)}>
      <div className="kcp-head"><span><b>{chosen.length} chosen</b></span><IconButton icon="x" size="sm" label="Close" onClick={p.onClose} /></div>
      <ul className="kcp-chosen">{chosen.slice(0, 12).map((b) => <li key={b.id}><span className="kcp-dot" style={{ "--c": b.color } as React.CSSProperties} aria-hidden="true" /><span className="kcp-itemtext" dir="auto">{b.title || "No title"}</span></li>)}</ul>
      {ids.length > 0 && p.onMove && <div className="kcp-acts" role="group" aria-label="Move them"><Button size="sm" icon="arrowLeft" onClick={() => by(-1)}>A day earlier</Button><Button size="sm" icon="arrowRight" onClick={() => by(1)}>A day later</Button><Button size="sm" onClick={() => by(7)}>A week later</Button></div>}
      <div className="kcp-acts">{tasks.length > 0 && !p.readOnly && <Button size="sm" icon="check" onClick={() => tasks.forEach((b) => p.onToggleTask(b.id))}>{tasks.length === 1 ? "Tick the task off" : `Tick ${tasks.length} tasks off`}</Button>}
        {events.length > 0 && <Button size="sm" icon="trash" onClick={() => { void p.onRemove(events); }}>{events.length === 1 ? "Delete the event" : `Delete ${events.length} events`}</Button>}</div>
      {still > 0 && <p className="kcp-hint">{still === 1 ? "One of them can't be changed here." : `${still} of them can't be changed here.`}</p>}
    </Frame>
  );
}
