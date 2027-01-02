/* KANBO — Calendar: tasks that have no time yet. Dragged onto the days, or sent there from their menu. */
import { Suspense, useMemo, useRef, useState } from "react";
import type { Task } from "../../../data/types";
import { getProject } from "../../../data/data";
import { useTaskDragSource } from "../../../lib/dnd";
import { taskBlock } from "../../../lib/cal/blocks";
import { addDays, clock, dayAt, dayShort, minuteAt } from "../../../lib/cal/days";
import { toPlace } from "../../../lib/cal/place";
import { dayWords } from "../../../lib/cal/words";
import { ScheduleMenu } from "../../dnd/lazy";
import { durOf } from "../../views/planCanvas";
import { useGuestRow } from "../../businesses/Businesses";
import { Check, IconButton, projectIdentity } from "../../primitives";
import { Popover } from "../../primitives/Popover";
import type { PanelProps } from "../parts";
import { Fold, Item } from "./bits";

function One({ t, p, note }: { t: Task; p: PanelProps; note: string }) {
  const [menu, setMenu] = useState(false), [pick, setPick] = useState(false), ref = useRef<HTMLButtonElement>(null), { today } = p;
  const drag = useTaskDragSource({ taskIds: [t.id], source: "list", originId: `cal-place-${t.id}`, label: t.title, meta: { title: t.title, dur: durOf(t) } }), proj = getProject(t.projectId);
  const put = (day: string, minute?: number | null) => { p.onPlace?.([t.id], day, minute); setMenu(false); };
  return (
    <li className="kcp-task" {...drag.bind}>
      <Check done={false} size={16} name={t.title} celebrateKey={t.id} onToggle={() => p.onToggleTask(t.id)} />
      <button type="button" className="kcp-taskname" onClick={() => p.onOpenTask(t.id)}><span dir="auto">{t.title}</span>
        {(proj || note) && <small>{proj && <i aria-hidden="true" style={{ background: projectIdentity(proj).fill }} />}{[proj?.name, note].filter(Boolean).join(" · ")}</small>}</button>
      <IconButton ref={ref} icon="calendarPlus" size="sm" className="kcp-taskput" label={`Put “${t.title}” on a day`} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(true)} />
      <Popover open={menu} anchorRef={ref} onClose={() => setMenu(false)} label={`When: ${t.title}`} align="end" minWidth={184}>
        <Item icon="sun" onClick={() => put(today)}>Today</Item><Item icon="arrowRight" onClick={() => put(addDays(today, 1))}>Tomorrow</Item><Item icon="clock" onClick={() => { setMenu(false); setPick(true); }}>Pick a time</Item>
      </Popover>
      {pick && <Suspense fallback={null}>
        <ScheduleMenu open anchorRef={ref} onClose={() => setPick(false)} title={t.title} today={today} allowNoTime days={Array.from({ length: 14 }, (_, i) => { const d = addDays(today, i); return { date: d, label: i < 2 ? dayWords(d, today) : dayShort(d) }; })}
          value={{ date: t.dueDate && t.dueDate.slice(0, 10) >= today ? t.dueDate.slice(0, 10) : today, minute: null, dur: durOf(t) }} nowMin={minuteAt(p.now, p.zone)} onPick={(v) => { setPick(false); put(v.date ?? today, v.minute); }} />
      </Suspense>}
    </li>
  );
}

/** how many there are to begin with: the parts under it stay in sight */
const FEW = 5;
export function PlaceTasks(p: PanelProps) {
  const [q, setQ] = useState(""), [more, setMore] = useState(false), guestRow = useGuestRow();
  // (one that can only be looked at can't be put anywhere)
  const g = useMemo(() => toPlace(p.tasks.filter((t) => !guestRow(t)), p.me, p.today, p.prefs.startsOn, q), [p.tasks, p.me, p.today, p.prefs.startsOn, q, guestRow]), n = g.late.length + g.week.length + g.none.length;
  if (p.readOnly || !p.onPlace) return null;
  let left = more || q ? 200 : FEW;
  const part = (name: string, list: Task[], note: (t: Task) => string) => {
    const some = list.slice(0, left); left -= some.length;
    return some.length ? <><h4 data-late={name === "Late" || undefined}>{name}</h4><ul>{some.map((t) => <One key={t.id} t={t} p={p} note={note(t)} />)}</ul></> : null;
  };
  const day = (t: Task) => { const b = taskBlock(t, p.zone, p.today, "", false, undefined, p.zones?.home); return b ? dayWords(dayAt(b.start, p.zone), p.today) + (b.allDay ? "" : `, ${clock(minuteAt(b.start, p.zone), p.prefs.twelve)}`) : ""; };
  return (
    <Fold name="place" title={<>Tasks to place{n > 0 && <small>{n}</small>}</>} folded={p.prefs.folded} onFold={(folded) => p.onPrefs({ folded })}>
      {(n > 8 || q) && <input className="kfield kcp-find" data-size="sm" data-variant="search" aria-label="Find a task" placeholder="Find a task" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape" && q) { e.stopPropagation(); setQ(""); } }} />}
      {part("Late", g.late, day)}{part("This week", g.week, day)}{part("No day yet", g.none, () => "")}
      {n > FEW && !q && <button type="button" className="kcp-quiet" onClick={() => setMore(!more)}>{more ? "Show fewer" : `Show all ${n}`}</button>}
      {!n && <p className="kcp-hint">{q ? "No task of yours has that in its title." : "Everything you have to do this week has a time. Nice."}</p>}
    </Fold>
  );
}
