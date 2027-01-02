/* KANBO — Calendar: beside it: a small month, your calendars, tasks to place, teammates and booking links. A column on a computer; over the
   days on a tablet held upright; from below on a phone. */
import { useMemo } from "react";
import { addDays } from "../../lib/cal/days";
import { blockDays, eventBlock } from "../../lib/cal/blocks";
import type { Cal } from "../../lib/cal/types";
import { Sheet } from "../primitives";
import { Calendars } from "./panel/Calendars";
import { MiniMonth } from "./panel/MiniMonth";
import { PlaceTasks } from "./panel/PlaceTasks";
import { Teammates } from "./panel/Teammates";
import type { PanelProps } from "./parts";
import { Scheduling } from "./Scheduling";
import "./panels.css";

export function SidePanel(p: PanelProps) {
  const { data, tasks, hidden, zone, prefs, fit } = p;
  const busyDays = useMemo(() => {
    const out = new Set<string>(), none = new Map<string, Cal>();
    for (const e of data.events) { const b = eventBlock(e, zone, none); if (!b || hidden.has(b.cal) || e.mine === "no") continue; const on = blockDays(b, zone); for (let d = on.first, i = 0; d <= on.last && i < 62; d = addDays(d, 1), i++) out.add(d); }
    if (prefs.tasks) for (const t of tasks) if (t.dueDate && t.status !== "done" && !t.archivedAt) out.add(t.dueDate.slice(0, 10));
    return out;
  }, [data.events, tasks, hidden, zone, prefs.tasks]);
  const place = fit?.side ?? "beside", close = () => fit?.onSide(false);
  // (from below it covers the days: somebody who goes to one wants to see it)
  const all: PanelProps = place === "sheet" ? { ...p, onGo: (d) => { p.onGo(d); close(); } } : p;
  const inside = (
    <>
      <MiniMonth anchor={p.anchor} days={p.days} today={p.today} prefs={prefs} busyDays={busyDays} onGo={all.onGo} />
      <Calendars {...all} /><PlaceTasks {...all} /><Scheduling {...all} /><Teammates {...all} />
    </>
  );
  if (place === "sheet") return <Sheet open={fit?.sideOn ?? false} onClose={close} side="bottom" label="Calendars and tasks" title="Calendars and tasks"><div className="kcp-sheet">{inside}</div></Sheet>;
  if (fit && !fit.sideOn && !fit.covered) return null;
  return <><aside className="kcal-side kcp-side" data-over={place === "over" || undefined} data-wide={(fit && place === "beside" && fit.detail !== "beside") || undefined} data-under={fit?.covered} aria-label="Calendars and tasks">{inside}</aside>{place === "over" && <div className="kcp-veil" onClick={close} aria-hidden="true" />}</>;
}
