/* KANBO — Calendar: the fields of an event, for one there is and one being made. What can't be changed is there to read, and what it hasn't
   got isn't there at all. */
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { ExternalEvent, IconName } from "../../../data/types";
import { clockLength, formClock, inZone, moveEnd, repeatsOn, type EventForm } from "../../../lib/cal/fields";
import { cleanNotes, safeHref } from "../../../lib/cal/html";
import { inAddress, peopleOf } from "../../../lib/cal/people";
import { firstOn } from "../../../lib/cal/repeat";
import type { Cal } from "../../../lib/cal/types";
import { lengthWords, whenWords, zoneWords } from "../../../lib/cal/words";
import { addDays, daysFrom, instantOf } from "../../../lib/cal/days";
import { DateChip, Icon } from "../../primitives";
import type { PanelProps } from "../parts";
import { AWAY, Item, Pick, TimeField, ZoneMenu } from "./bits";
import { COLOURS, Swatches } from "./Calendars";
import { Notes, NotesComing, NotesField } from "./Notes";
import { PeopleField } from "./PeopleField";
import { RepeatField } from "./RepeatField";

export function Row({ icon, label, children, top }: { icon?: IconName; label: string; children: ReactNode; top?: boolean }) {
  return <div className="kcp-row" role="group" aria-label={label} data-top={top || undefined}>{icon ? <Icon name={icon} size={16} sw={1.75} /> : <span />}<div>{children}</div></div>;
}
const BEFORE = [0, 5, 10, 15, 30, 60, 120, 1440, 2880, 10080];
const before = (m: number) => (m === 0 ? "At the start" : m === 10080 ? "A week before" : `${lengthWords(m)} before`);
const remindWords = (r: number[] | null) => (r === null ? "Reminders as the calendar has them" : r.length ? [...r].sort((a, b) => a - b).map(before).join(", ") : "No reminders");
/** a place as a link: where it says, or on a map */
export function placeHref(place: string): string {
  const own = safeHref(place); if (own) return own;
  const words = inAddress(place);
  return /iPhone|iPad/.test(navigator.userAgent) ? `https://maps.apple.com/?q=${words}` : `https://www.google.com/maps/search/?api=1&query=${words}`;
}

export function EventFields({ p, form: f, set, can, invite, e, cal, cals, onCal, suggest, video, notes, noting }: {
  p: PanelProps; form: EventForm; set(f: EventForm): void;
  /** its fields may be changed; people may be asked in */
  can: boolean; invite: boolean;
  /** the one there is; left out: it's being made */
  e?: ExternalEvent;
  cal: Cal | undefined; cals: Cal[]; onCal(key: string): void;
  suggest?: ReactNode; video?: ReactNode;
  /** its notes aren't here yet: what to say meanwhile */
  notes?: { lost: boolean; again(): void } | null;
  /** somebody is in the middle of them */
  noting?: boolean;
}) {
  const { prefs, now, narrow, today } = p, zoneRef = useRef<HTMLButtonElement>(null), [zones, setZones] = useState(false), put = (x: Partial<EventForm>) => set({ ...f, ...x });
  const at = instantOf(f.day, f.minute, f.zone), outlook = (e?.provider ?? cal?.provider) === "microsoft", call = outlook ? "Teams" : "Google Meet", len = clockLength(f);
  const same = cals.length > 1, colour = f.color ?? cal?.color ?? "var(--accent)", repeats = f.repeat !== null || !!e?.series, known = !(e?.series && e.repeat === undefined), by = repeatsOn(f);
  // (a tick at Whole day by mistake, taken off again: the hours are as they were)
  const hours = useRef<{ minute: number; endMinute: number; days: number; whole: number } | null>(null);
  const whole = (on: boolean) => {
    if (on) { const endDay = f.endMinute === 0 && f.endDay > f.day ? addDays(f.endDay, -1) : f.endDay; hours.current = { minute: f.minute, endMinute: f.endMinute, days: daysFrom(f.day, f.endDay), whole: daysFrom(f.day, endDay) }; put({ allDay: true, endDay }); return; }
    const was = hours.current; hours.current = null;
    if (was && was.whole === daysFrom(f.day, f.endDay)) put({ allDay: false, minute: was.minute, endMinute: was.endMinute, endDay: addDays(f.day, was.days) });
    else put({ allDay: false, ...(f.endDay > f.day || f.endMinute <= f.minute ? { endDay: f.day, endMinute: Math.min(1439, f.minute + 60) } : {}) });
  };
  /** how it repeats is chosen: it's on the first day that has, as it will be made, and its block goes there. Chosen otherwise, that's from the day it had.
   *  (One of a series stays where it is: its first may be long past) */
  const home = useRef<{ day: string; to: string } | null>(null), repeat = (rule: string | null) => {
    if (e?.series) { put({ repeat: rule }); return; }
    const was = home.current?.to === f.day ? formClock(f, { day: home.current.day }) : f, on = repeatsOn(was), days = rule ? daysFrom(on.day, firstOn(rule, on.day, on.zone)) : 0, next = days ? formClock(was, { day: addDays(was.day, days) }) : was;
    home.current = days ? { day: was.day, to: next.day } : null; set({ ...next, repeat: rule });
  };
  // (one button takes the other's place: the focus goes along)
  const swap = useRef<HTMLButtonElement>(null), pressed = useRef(false), meet = (on: boolean) => { pressed.current = true; put({ meet: on }); };
  useLayoutEffect(() => { if (pressed.current) { pressed.current = false; swap.current?.focus({ preventScroll: true }); } }, [f.meet]);
  return (
    <div className="kcp-fields">
      <Row icon="clock" label="When" top>
        {can ? <>
          <div className="kcp-when">
            <DateChip label="Day" value={f.day} tone="plain" onChange={(d) => { if (d) set(formClock(f, { day: d })); }} />
            {!f.allDay && <><TimeField label="Starts" value={f.minute} twelve={prefs.twelve} narrow={narrow} onChange={(minute) => set(formClock(f, { minute }))} /><span aria-hidden="true">–</span>
              <TimeField label="Ends" value={f.endMinute} twelve={prefs.twelve} narrow={narrow} from={f.endDay === f.day ? f.minute : undefined} onChange={(endMinute) => set(moveEnd(f.endDay > f.day && endMinute > f.minute && len < 1440 ? { ...f, endDay: f.day } : f, { endMinute }))} /></>}
            {(f.allDay || f.endDay !== f.day) && <><span className="kcp-to">to</span><DateChip label="Last day" value={f.endDay} tone="plain" onChange={(d) => { if (d) set(moveEnd(f, { endDay: d })); }} /></>}
            {!f.allDay && <small>{lengthWords(Math.max(0, len)).replace(/ hrs?/, "h").replace(" min", "m")}</small>}
          </div>
          <div className="kcp-when">
            <label className="kcp-allday"><input type="checkbox" checked={f.allDay} onChange={(ev) => whole(ev.target.checked)} />Whole day</label>
            {!f.allDay && <button ref={zoneRef} type="button" className="kcp-pick" data-quiet="true" aria-haspopup="dialog" aria-expanded={zones} onClick={() => setZones(true)}><span className="sr-only">Time zone: </span><span className="kcp-picktext">{zoneWords(f.zone, at)}</span></button>}
          </div>
          <ZoneMenu open={zones} anchorRef={zoneRef} onClose={() => setZones(false)} now={now} twelve={prefs.twelve} chosen={[f.zone]} onPick={(z) => set(inZone(f, z))} />
        </> : e && <p className="kcp-still">{whenWords({ start: f.allDay ? instantOf(f.day, 0, p.zone) : Date.parse(e.start), end: f.allDay ? instantOf(f.endDay, 1439, p.zone) : Date.parse(e.end), allDay: f.allDay }, p.zone, { today, twelve: prefs.twelve })}{!f.allDay && <>{" "}<small>{lengthWords(len)}</small></>}</p>}
        {!f.allDay && f.zone !== p.zone && <p className="kcp-hint">{whenWords({ start: at, end: instantOf(f.endDay, f.endMinute, f.zone), allDay: false }, p.zone, { today, twelve: prefs.twelve })} for you</p>}
        {!f.allDay && f.zone === p.zone && f.tz !== p.zone && <p className="kcp-hint">{whenWords({ start: at, end: instantOf(f.endDay, f.endMinute, f.zone), allDay: false }, f.tz, { today, twelve: prefs.twelve })} in {zoneWords(f.tz, at)}</p>}
      </Row>
      {(can || repeats) && <Row icon="repeat" label="Repeat" top><RepeatField rule={f.repeat} day={by.day} zone={by.zone} allDay={f.allDay} startsOn={prefs.startsOn} can={can && known} known={known} onChange={repeat} />{f.repeat && by.day !== f.day && <p className="kcp-hint">By the day in {zoneWords(by.zone, at)}</p>}</Row>}
      {(can || invite || f.people.length > 0) && <Row icon="users" label="People" top><PeopleField guests={f.people} known={e ? peopleOf(e) : []} people={p.people} title={f.title} can={can || invite} mine={e ? undefined : cal?.accountEmail} onChange={(people) => put({ people })} />{suggest}</Row>}
      {video}
      {can && !video && <Row icon="video" label="Video call">{f.meet
        ? <span className="kcp-pair"><span className="kcp-still">{call} link, made when you save</span><button ref={swap} type="button" className="kcp-link" onClick={() => meet(false)}>Take it off</button></span>
        : <button ref={swap} type="button" className="kcp-pick" data-quiet="true" onClick={() => meet(true)}>Add a {call} call</button>}</Row>}
      {(can || f.location) && <Row icon="mapPin" label="Place" top={!can}>{can
        ? <span className="kcp-pair"><input className="kfield kcp-bare" aria-label="Place" dir="auto" placeholder="Add a place" value={f.location} onChange={(ev) => put({ location: ev.target.value })} />{f.location.trim() && <a className="kcp-go" href={placeHref(f.location.trim())} target="_blank" rel="noopener noreferrer" aria-label={safeHref(f.location) ? "Open the link" : "Show it on a map"} data-tip={safeHref(f.location) ? "Open the link" : "Show it on a map"}><Icon name="arrowUpRight" size={14} sw={1.75} /></a>}</span>
        : <a className="kcp-place" dir="auto" href={placeHref(f.location)} target="_blank" rel="noopener noreferrer">{f.location}</a>}</Row>}
      {notes ? <Row icon="notes" label="Notes" top><NotesComing {...notes} /></Row> : (can || cleanNotes(e?.description).length > 0) && <Row icon="notes" label="Notes" top>{can ? <NotesField begun={noting} html={e?.description ?? ""} text={f.notes} onText={(notes) => put({ notes })} /> : <Notes html={e?.description ?? ""} />}</Row>}
      <Row icon="calendar" label="Calendar">
        <div className="kcp-when">
          <Pick label="Calendar" disabled={!can || !same} width={232} text={<><span className="kcp-dot" style={{ "--c": colour } as React.CSSProperties} aria-hidden="true" />{cal?.name ?? e?.calendarName ?? "Calendar"}</>}>{(close) => cals.map((c, i) => (
            <div key={c.key}>{(i === 0 || cals[i - 1].connectionId !== c.connectionId) && <div className="kmenu-label">{c.accountEmail}</div>}<Item on={c.key === cal?.key} onClick={() => { onCal(c.key); close(); }}><span className="kcp-dot" style={{ "--c": c.color } as React.CSSProperties} aria-hidden="true" />{c.name}</Item></div>)).concat(e && cals.some((c) => c.connectionId !== cal?.connectionId) ? [<p key="away" className="kcp-menuhint">{AWAY}</p>] : [])}</Pick>
          {can && <Pick label="Colour" quiet width={200} text={COLOURS.find(([, c]) => c === f.color?.toLowerCase())?.[0] ?? (f.color ? "Its own colour" : "Calendar's colour")}>{(close) => <Swatches value={f.color} none="The calendar's" onPick={(color) => { put({ color }); close(); }} />}</Pick>}
        </div>
      </Row>
      {can ? <Row icon="eye" label="How it shows">
        <div className="kcp-when">
          <Pick label="Shown as" quiet text={f.free ? "Free" : "Busy"} width={220}>{(close) => <><Item on={!f.free} onClick={() => { put({ free: false }); close(); }}>Busy</Item><Item on={f.free} onClick={() => { put({ free: true }); close(); }}>Free</Item><p className="kcp-menuhint">What other people see when they look for a time with you.</p></>}</Pick>
          <Pick label="Who can see it" quiet text={f.privacy === "private" ? "Private" : f.privacy === "public" ? "Public" : "Seen as the calendar is"} width={232}>{(close) => (["default", ...(outlook ? [] : ["public"]), "private"] as EventForm["privacy"][]).map((v) => <Item key={v} on={f.privacy === v} icon={v === "private" ? "lock" : undefined} onClick={() => { put({ privacy: v }); close(); }}>{v === "default" ? "As the calendar is" : v === "public" ? "Public" : "Private"}</Item>)}</Pick>
        </div>
      </Row> : (f.free || f.privacy !== "default") && <Row icon={f.privacy === "private" ? "lock" : "eye"} label="How it shows"><p className="kcp-still">{[f.privacy === "private" ? "Private" : f.privacy === "public" && "Public", f.free && "Shown as free"].filter(Boolean).join(", ")}</p></Row>}
      {!can && !!f.reminders?.length && <Row icon="bell" label="Reminders"><p className="kcp-still">{remindWords(f.reminders)}</p></Row>}
      {can && <Row icon="bell" label="Reminders">
        <Pick label="Reminders" quiet text={remindWords(f.reminders)} width={232}>{(close) => (
          <><Item on={f.reminders === null} onClick={() => { put({ reminders: null }); close(); }}>As the calendar has them</Item><Item on={f.reminders?.length === 0} onClick={() => { put({ reminders: [] }); close(); }}>None</Item><div className="kmenu-sep" />
            {[...new Set([...BEFORE, ...(f.reminders ?? [])])].sort((a, b) => a - b).map((m) => { const on = !!f.reminders?.includes(m); return <Item key={m} on={on} many={!outlook} onClick={() => { put({ reminders: on ? f.reminders!.filter((x) => x !== m) : outlook ? [m] : [...(f.reminders ?? []), m].sort((a, b) => a - b).slice(0, 5) }); if (outlook) close(); }}>{before(m)}</Item>; })}</>)}</Pick>
      </Row>}
    </div>
  );
}
