/* KANBO — Calendar: beside it: a small month, your calendars, tasks to place, teammates and booking links. A column on a computer; over the
   days on a tablet held upright; from below on a phone. */
import { Sheet } from "../primitives";
import { useBusyDays } from "./panel/busyDays";
import { Calendars } from "./panel/Calendars";
import { MiniMonth } from "./panel/MiniMonth";
import { PlaceTasks } from "./panel/PlaceTasks";
import { Teammates } from "./panel/Teammates";
import type { PanelProps } from "./parts";
import { Scheduling } from "./Scheduling";
import "./panels.css";

export function SidePanel(p: PanelProps) {
  const { prefs, fit } = p, busyDays = useBusyDays(p);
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
