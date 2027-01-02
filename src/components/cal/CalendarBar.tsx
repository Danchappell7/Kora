/* KANBO — Calendar: the bar over it: where we are, the way on, how many days, and something new. One row at every width. */
import { useRef } from "react";
import { Button, Icon, IconButton, Segmented } from "../primitives";
import { clock, minuteAt } from "../../lib/cal/days";
import { mayJoin, soonWords } from "../../lib/cal/words";
import { safeHref } from "../../lib/cal/html";
import { shownCalendar } from "../../lib/calendars";
import { Item, Pick } from "./panel/bits";
import { GoToDate } from "./panel/GoToDate";
import { ViewMenu } from "./panel/ViewMenu";
import type { BarProps } from "./parts";
import "./panels.css";

type Shown = "1" | "7" | "month" | "list" | "other";
export const daysWords = (n: number) => (n === 1 ? "Day" : n === 7 ? "Week" : `${n} days`);

export function CalendarBar(p: BarProps) {
  const { title, onStep, onToday, onNew, prefs, onPrefs, narrow, fit, data, now, zone } = p;
  const where = useRef<HTMLButtonElement>(null);
  const shown: Shown = prefs.view !== "days" ? prefs.view : prefs.days === 1 ? "1" : prefs.days === 7 ? "7" : "other";
  const show = (v: Shown) => onPrefs(v === "month" || v === "list" ? { view: v } : v === "other" ? { view: "days" } : { view: "days", days: +v });
  const options: { value: Shown; label: string }[] = [{ value: "1", label: "Day" }, ...(shown === "other" && !narrow ? [{ value: "other" as const, label: daysWords(prefs.days) }] : []), { value: "7", label: "Week" }, { value: "month", label: "Month" }, { value: "list", label: "List" }];
  // a meeting that can be joined, wherever in the calendar you are: the way in is one press away
  const on = data.events.filter((e) => !e.allDay && e.join && e.mine !== "no" && shownCalendar(e, p.hidden) && mayJoin({ start: Date.parse(e.start), end: Date.parse(e.end) }, now)).sort((a, b) => Date.parse(b.start) - Date.parse(a.start))[0], href = on && safeHref(on.join!.url);
  // (not beside the panel that has it already)
  const join = href && !(fit?.detail === "beside") && <a className="kcp-join" href={href} target="_blank" rel="noopener noreferrer" aria-label={`Join ${on.title}`} title={`${on.title}, ${soonWords({ start: Date.parse(on.start), end: Date.parse(on.end) }, now, zone, prefs.twelve)}`}><Icon name="video" size={14} sw={1.75} /><span>{!narrow && "Join"}<b> {on.title}</b><small> {clock(minuteAt(Date.parse(on.start), zone), prefs.twelve)}</small></span></a>;
  const views = (
    <Pick label="Shown" text={prefs.view === "days" ? daysWords(narrow ? Math.min(prefs.days, 3) : prefs.days) : prefs.view === "month" ? "Month" : "List"} align="end" width={168}>
      {(close) => (narrow ? [["1", "Day"], ["3", "3 days"], ["month", "Month"], ["list", "List"]] : [["1", "Day"], ["4", "4 days"], ["7", "Week"], ["month", "Month"], ["list", "List"]]).map(([v, label]) => {
        const many = +v;
        return <Item key={v} on={many ? prefs.view === "days" && (narrow ? Math.min(prefs.days, 3) : prefs.days) === many : prefs.view === v} onClick={() => { onPrefs(many ? { view: "days", days: many } : { view: v as "month" | "list" }); close(); }}>{label}</Item>;
      })}
    </Pick>
  );
  return (
    <div className="kcp-bar" data-narrow={narrow || undefined}>
      {fit && <IconButton icon="panelLeft" size="sm" pressed={fit.sideOn} label={fit.sideOn ? "Hide calendars and tasks" : "Show calendars and tasks"} onClick={() => fit.onSide(!fit.sideOn)} />}
      <h2 aria-live="polite"><button ref={where} type="button" className="kcp-where" data-least={p.least} title="Go to a date" aria-haspopup="dialog" aria-expanded={p.dating} onClick={() => p.onDating(true)}>{title}</button></h2>
      <GoToDate {...p} open={p.dating} anchorRef={where} onClose={() => p.onDating(false)} />
      {!narrow && <div className="kcp-way"><IconButton icon="chevronLeft" size="sm" label="Back" onClick={() => onStep(-1)} /><Button size="sm" onClick={onToday}>Today</Button><IconButton icon="chevronRight" size="sm" label="On" onClick={() => onStep(1)} /></div>}
      {data.syncing && <span className="kcp-busy" role="status"><span className="kspin" aria-hidden="true" /><span className="sr-only">Fetching your calendars</span></span>}
      <span className="kcp-gap" />
      {join}
      {narrow ? <Button size="sm" variant="ghost" onClick={onToday}>Today</Button> : <span className="kcp-seg"><Segmented options={options} value={shown} onChange={show} ariaLabel="Shown" /></span>}
      <span className="kcp-seglist">{views}</span>
      <ViewMenu {...p} />
      {/* (while a call can be joined, its button needs the room) */}
      {fit && narrow && !join && <IconButton icon="clock" size="sm" label="What's next" onClick={() => fit.onDetail(true)} />}
      {fit && !narrow && fit.detail !== "sheet" && <IconButton icon="panelRight" size="sm" className="kcp-toright" pressed={fit.detailOn} label={fit.detailOn ? "Hide what's next" : "Show what's next"} onClick={() => fit.onDetail(!fit.detailOn)} />}
      {p.onMake && (narrow ? <IconButton icon="plus" size="sm" variant="secondary" label="New" onClick={onNew} /> : <Button size="sm" icon="plus" className="kcp-new" aria-label="New" onClick={onNew}>New</Button>)}
    </div>
  );
}
