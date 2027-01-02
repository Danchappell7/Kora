/* KANBO — Calendar: what's in a booking link: its name, how long, when, where, and what's seldom changed under "More". */
import { useId, useState, type ReactNode } from "react";
import { bookUrl, cityOf, lengthWords, zoneChoices } from "../../../lib/booking";
import { dayAt, dayShort, instantOf } from "../../../lib/cal/days";
import type { Cal, CalAccount, Spot } from "../../../lib/cal/types";
import { Button, IconButton, Toggle } from "../../primitives/kit";
import { Segmented } from "../../primitives";
import type { BusyCal } from "../../../../supabase/functions/_shared/booking.ts";
import { calOf, codeFrom, inZone, isBusy, listed, nameOfBusy, withBusy, withHome, type DraftField, type LinkDraft } from "./links";

const pad = (n: number) => String(n).padStart(2, "0");
const DAY = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"], ORDER = [1, 2, 3, 4, 5, 6, 0];
const MORE: DraftField[] = ["code", "home", "until"];

/** From one time to another. Midnight at the end is the end of that day; an end past 1440 is on the day after, and stays there. */
function FromTo({ from, to, label, onChange }: { from: number; to: number; label: string; onChange(from: number, to: number): void }) {
  const read = (v: string, end: boolean) => { const m = /^(\d\d):(\d\d)/.exec(v); if (!m) return null; const n = +m[1] * 60 + +m[2]; return !end ? n : to > 1440 && n <= from ? n + 1440 : n || 1440; };
  const input = (v: number, end: boolean) => (
    <input type="time" className="kfield" step={300} value={`${pad(Math.floor(v / 60) % 24)}:${pad(v % 60)}`} aria-label={`${label}, ${end ? "to" : "from"}`} aria-invalid={to <= from || undefined}
      onChange={(e) => { const n = read(e.target.value, end); if (n === null) return; if (end) onChange(from, n); else onChange(n, n >= to ? Math.min(1440, n + Math.max(15, to - from)) : to); }} />
  );
  return <span className="kdesk-fromto">{input(from, false)}<span aria-hidden="true">to</span>{input(to, true)}{to > 1440 && <span className="kdesk-hint">the day after</span>}</span>;
}
function Choice({ label, value, onChange, options }: { label: string; value: number; onChange(n: number): void; options: [number, string][] }) {
  const all = options.some(([n]) => n === value) ? options : [...options, [value, String(value)] as [number, string]];
  return <label className="kdesk-row"><span>{label}</span><select className="kfield" value={value} onChange={(e) => onChange(Number(e.target.value))}>{all.map(([n, say]) => <option key={n} value={n}>{say}</option>)}</select></label>;
}

export interface FormProps {
  d: LinkDraft; onChange(d: LinkDraft): void;
  /** the calendars there are, and the ones Kanbo may add to */
  accounts: CalAccount[]; writable: Cal[];
  /** what counted as busy and isn't there any more: saving goes on without it */
  lost?: BusyCal[];
  spots: Spot[]; onSpots(s: Spot[]): void;
  zone: string; now: number;
  wrong: { at: DraftField; say: string } | null;
  /** where the calendar is behind this: put it aside to draw on it */
  onDraw?(): void;
  /** what somebody has at that time already, in words; and the next time they haven't (both as the calendar has them) */
  clash?(s: Spot): string; next?(): Spot | null;
}
export function LinkForm({ d, onChange, accounts, writable, lost = [], spots, onSpots, zone, now, wrong, onDraw, clash, next }: FormProps) {
  const id = useId(), put = (p: Partial<LinkDraft>) => onChange({ ...d, ...p }), cals = accounts.flatMap((a) => a.calendars), unread = (c: Cal) => d.busy.some((b) => !!b.missing && b.connection === c.connectionId && b.calendar === c.calendarId);
  const [more, setMore] = useState(() => cals.some(unread)), open = more || (!!wrong && MORE.includes(wrong.at));
  const err = (at: DraftField) => wrong?.at === at && <p className="kdesk-err" id={id + at} role="alert">{wrong.say}</p>;
  const bad = (at: DraftField) => ({ "data-at": at, "aria-invalid": wrong?.at === at || undefined, "aria-describedby": wrong?.at === at ? id + at : undefined });
  const part = (title: string, children: ReactNode, hint?: string) => <section className="kdesk-part" aria-label={title}><h3>{title}</h3>{hint && <p className="kdesk-hint">{hint}</p>}{children}</section>;
  const home = calOf(d, writable), still = cals.filter((c) => c.key === home?.key || isBusy(d, c)).map((c) => c.name), many = lost.length > 1, it = many ? "them" : "it";
  return (
    <div className="kdesk-form">
      {lost.length > 0 && <p className="kdesk-lost" role="note">{listed(lost.map(nameOfBusy))} counted as busy, and {lost.every((b) => !accounts.some((a) => a.id === b.connection)) ? (many ? "aren’t connected to Kanbo" : "isn’t connected to Kanbo") : "can’t be seen in the calendar account"} any more. Nobody can book with this link until you connect {it} again in Settings, or save it here to go on without {it}.{still.length ? ` Then ${listed(still)} ${still.length > 1 ? "count" : "counts"} as busy.` : ""}</p>}
      {cals.some(unread) && <p className="kdesk-lost" role="note">Kanbo can’t see {listed(cals.filter(unread).map((c) => c.name))} any more, and nobody can book with this link until it can. If it’s been deleted, untick it under Calendars.</p>}
      <label className="kdesk-field"><span>Name</span><input className="kfield" data-size="lg" value={d.title} maxLength={120} onChange={(e) => put({ title: e.target.value })} {...bad("title")} />{err("title")}</label>
      {part("How long", <><Lengths value={d.lengths} onChange={(lengths) => put({ lengths })} at={bad("lengths")} />{err("lengths")}</>, d.lengths.length > 1 ? "Whoever books chooses one of these." : undefined)}
      {d.kind === "once" ? part("Times", <><Times spots={spots.map((s) => inZone(s, zone, d.zone))} onSpots={(all) => onSpots(all.map((s) => inZone(s, d.zone, zone)))} zone={d.zone} now={now} onDraw={onDraw} clash={clash && ((s) => clash(inZone(s, d.zone, zone)))} next={next && (() => { const s = next(); return s && inZone(s, zone, d.zone); })} at={bad("times")} />{err("times")}
        <Zones label="Times are in" value={d.zone} onChange={(z) => put({ zone: z })} />{d.zone !== zone && <p className="kdesk-hint">The calendar {onDraw ? "itself" : "beside this"} is in {cityOf(zone)} time.</p>}</>, onDraw ? undefined : "Draw them on the calendar, or add them here.")
        : part("Every week", <><Hours value={d.hours} onChange={(hours) => put({ hours })} at={bad("hours")} />{err("hours")}</>)}
      {part("Where", <>
        <Segmented ariaLabel="Where" value={d.place_kind} onChange={(place_kind) => put({ place_kind })} options={[{ value: "video", label: "Video call" }, { value: "place", label: "A place" }, { value: "none", label: "No place" }]} />
        {d.place_kind === "place" && <input className="kfield" aria-label="The place" placeholder="An address, or a phone number" maxLength={300} value={d.place} onChange={(e) => put({ place: e.target.value })} {...bad("place")} />}{err("place")}
        {d.place_kind === "video" && <p className="kdesk-hint">{home?.provider === "microsoft" ? "Outlook" : home ? "Google" : "Your calendar"} makes the call, and its link is in the invitation.</p>}
      </>)}
      <div><Button variant="ghost" icon={open ? "chevronDown" : "chevronRight"} aria-expanded={open} onClick={() => setMore(!open)}>More</Button></div>
      {open && <>
        <label className="kdesk-field"><span>A note on the page</span><textarea className="kfield" rows={3} maxLength={2000} value={d.note} onChange={(e) => put({ note: e.target.value })} /></label>
        <label className="kdesk-field"><span>A question of your own</span><input className="kfield" maxLength={200} placeholder="What would you like to talk about?" value={d.question} onChange={(e) => put({ question: e.target.value })} /><span className="kdesk-hint">Their name and email are always asked.</span></label>
        {d.question.trim() && <Toggle label="It has to be answered" checked={d.question_must} onChange={(question_must) => put({ question_must })} />}
        {part("Calendars", <>
          <label className="kdesk-row"><span>Bookings go in</span><select className="kfield" value={home?.key ?? ""} onChange={(e) => { const c = writable.find((x) => x.key === e.target.value); if (c) onChange(withHome(d, c)); }} {...bad("home")}>{!home && <option value="">Choose one</option>}{writable.map((c) => <option key={c.key} value={c.key}>{c.name}{accounts.length > 1 && c.name !== c.accountEmail ? ` (${c.accountEmail})` : ""}</option>)}</select></label>{err("home")}
          <fieldset className="kdesk-cals"><legend>These count as busy</legend>{cals.map((c) => <label key={c.key}><input type="checkbox" checked={c.key === home?.key || isBusy(d, c)} disabled={c.key === home?.key} onChange={(e) => onChange(withBusy(d, c, e.target.checked))} /><span className="kdesk-dot" style={{ background: c.color }} aria-hidden="true" /><span>{c.name}{unread(c) && <span className="kdesk-hint"> Can’t be seen</span>}</span></label>)}</fieldset>
        </>)}
        {part("When it can be booked", <>
          <Choice label="Booked at the latest" value={d.notice} onChange={(notice) => put({ notice })} options={[[0, "Right up to it"], [60, "1 hour before"], [240, "4 hours before"], [1440, "A day before"], [2880, "2 days before"], [10080, "A week before"]]} />
          {d.kind === "weekly" && <Choice label="How far ahead" value={d.ahead} onChange={(ahead) => put({ ahead })} options={[[7, "A week"], [14, "2 weeks"], [30, "A month"], [60, "2 months"], [90, "3 months"], [180, "6 months"], [365, "A year"]]} />}
          {(["gap_before", "gap_after"] as const).map((k) => <Choice key={k} label={k === "gap_before" ? "Kept free before" : "Kept free after"} value={d[k]} onChange={(n) => put({ [k]: n })} options={[[0, "Nothing"], [5, "5 minutes"], [10, "10 minutes"], [15, "15 minutes"], [30, "30 minutes"], [60, "1 hour"]]} />)}
          <Choice label="A day, at most" value={d.day_max ?? 0} onChange={(n) => put({ day_max: n || null })} options={[[0, "No limit"], ...[1, 2, 3, 4, 5, 6, 8, 10].map((n) => [n, `${n} booking${n > 1 ? "s" : ""}`] as [number, string])]} />
          <label className="kdesk-row"><span>Open until</span><input type="date" className="kfield" min={dayAt(now, d.zone)} value={d.until ?? ""} onChange={(e) => put({ until: e.target.value || null })} {...bad("until")} /></label>{err("until")}
          {d.kind === "weekly" && <Zones label="Hours are in" value={d.zone} onChange={(z) => put({ zone: z })} />}
          <Toggle label="One booking only" description="The link closes once somebody has booked." checked={d.one_use} onChange={(one_use) => put({ one_use })} />
        </>)}
        <label className="kdesk-field"><span>Its address</span><span className="kdesk-code"><span aria-hidden="true">{bookUrl("").replace(/^https?:\/\/(www\.)?/, "")}</span><input className="kfield" aria-label="The end of its address" placeholder="made for you" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={d.code} onChange={(e) => put({ code: codeFrom(e.target.value) })} {...bad("code")} /></span>
          {err("code") || <span className="kdesk-hint">{d.id ? "The old address stops working when you change it." : "Left empty, it’s one that nobody can guess."}</span>}</label>
      </>}
    </div>
  );
}

function Zones({ label, value, onChange }: { label: string; value: string; onChange(z: string): void }) {
  const [all] = useState(() => zoneChoices(false, value));
  return <label className="kdesk-row"><span>{label}</span><select className="kfield" value={value} onChange={(e) => onChange(e.target.value)}>{all.map((z) => <option key={z.id} value={z.id}>{z.label}</option>)}</select></label>;
}

const USUAL = [15, 30, 45, 60];
function Lengths({ value, onChange, at }: { value: number[]; onChange(l: number[]): void; at: object }) {
  const [own, setOwn] = useState<string | null>(null), all = [...new Set([...USUAL, ...value])].sort((a, b) => a - b), n = Number(own);
  const fine = own !== null && Number.isInteger(n) && n >= 5 && n <= 720, add = () => { if (fine) { onChange([...new Set([...value, n])].sort((a, b) => a - b).slice(0, 6)); setOwn(null); } };
  return (
    <div className="kdesk-chips" role="group" aria-label="How long" {...at}>
      {all.map((l) => <button key={l} type="button" aria-pressed={value.includes(l)} disabled={!value.includes(l) && value.length >= 6} onClick={() => onChange(value.includes(l) ? value.filter((x) => x !== l) : [...value, l].sort((a, b) => a - b))}>{l < 60 ? `${l} min` : lengthWords(l).replace("minutes", "min")}</button>)}
      {own === null ? <button type="button" onClick={() => setOwn("")}>Other…</button>
        : <span className="kdesk-own"><input className="kfield" type="number" inputMode="numeric" min={5} max={720} step={5} autoFocus aria-label="Minutes" placeholder="Minutes" value={own} onChange={(e) => setOwn(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } if (e.key === "Escape") { e.stopPropagation(); setOwn(null); } }} /><Button size="md" disabled={!fine} onClick={add}>Add</Button></span>}
    </div>
  );
}

/** The times somebody drew: each can be put right here too, and there's a way without drawing. */
function Times({ spots, onSpots, zone, now, onDraw, clash, next, at }: { spots: Spot[]; onSpots(s: Spot[]): void; zone: string; now: number; at: object } & Pick<FormProps, "onDraw" | "clash" | "next">) {
  const today = dayAt(now, zone), list = spots.map((s, i) => ({ s, i })).sort((a, b) => a.s.day.localeCompare(b.s.day) || (a.s.minute ?? 0) - (b.s.minute ?? 0));
  const put = (i: number, s: Spot | null) => onSpots(s ? spots.map((x, j) => (j === i ? s : x)) : spots.filter((_, j) => j !== i));
  const last = list[list.length - 1]?.s, add = () => { const s = next ? next() : last ? { day: last.day, minute: Math.max(0, Math.min(1380, (last.minute ?? 0) + last.length)), length: Math.min(last.length, 60) } : { day: dayAt(now + 86_400_000, zone), minute: 600, length: 60 }; if (s) onSpots([...spots, s]); };
  return (
    <div className="kdesk-times" {...at}>
      {list.length > 0 && <ul>{list.map(({ s, i }) => { const m = s.minute ?? 0, name = dayShort(s.day), then = clash?.(s); return (
        <li key={i} data-past={instantOf(s.day, m, zone) + s.length * 60_000 <= now || undefined}>
          <input type="date" className="kfield" min={today} value={s.day} aria-label={`The day of ${name}`} onChange={(e) => { if (e.target.value) put(i, { ...s, day: e.target.value }); }} />
          <FromTo from={m} to={m + s.length} label={name} onChange={(a, b) => put(i, { ...s, minute: a, length: Math.max(5, b - a) })} />
          <IconButton icon="x" size="sm" label={`Take away ${name}`} onClick={() => put(i, null)} />
          {then && <p className="kdesk-hint kdesk-then">{then}</p>}
        </li>); })}</ul>}
      <div className="kdesk-adds">{onDraw && <Button icon="calendar" onClick={onDraw}>Choose on the calendar</Button>}<Button variant={onDraw ? "ghost" : "secondary"} icon="plus" onClick={add}>Add a time</Button></div>
    </div>
  );
}

function Hours({ value, onChange, at }: { value: LinkDraft["hours"]; onChange(h: LinkDraft["hours"]): void; at: object }) {
  const put = (d: number, list: [number, number][]) => { const next = { ...value }; if (list.length) next[String(d)] = list; else delete next[String(d)]; onChange(next); };
  const first = ORDER.find((d) => value[String(d)]?.length), same = first !== undefined && [1, 2, 3, 4, 5].every((d) => JSON.stringify(value[String(d)] ?? []) === JSON.stringify(value[String(first)]));
  return (
    <div className="kdesk-hours" {...at}>
      {ORDER.map((d) => { const list = value[String(d)] ?? []; return (
        <div key={d} className="kdesk-day" role="group" aria-label={DAY[d]}>
          <label><input type="checkbox" checked={list.length > 0} onChange={(e) => put(d, e.target.checked ? (first !== undefined ? value[String(first)] : [[540, 1020]]) : [])} /><span>{DAY[d].slice(0, 3)}</span></label>
          <div>{list.length ? list.map(([a, b], i) => (
            <span key={i} className="kdesk-stretch">
              <FromTo from={a} to={b} label={DAY[d]} onChange={(x, y) => put(d, list.map((s, j) => (j === i ? [x, y] : s)))} />
              {i === 0 ? <IconButton icon="plus" size="sm" label={`Other hours on ${DAY[d]} as well`} disabled={list.length >= 8 || list[list.length - 1][1] >= 1410} onClick={() => { const end = list[list.length - 1][1], from = Math.min(1410, end + 60); put(d, [...list, [from, Math.min(1440, from + 120)]]); }} />
                : <IconButton icon="x" size="sm" label={`Take away these hours on ${DAY[d]}`} onClick={() => put(d, list.filter((_, j) => j !== i))} />}
            </span>)) : <span className="kdesk-no">Not on {DAY[d]}s</span>}</div>
        </div>); })}
      {first !== undefined && !same && <div><Button size="sm" variant="ghost" icon="copy" onClick={() => onChange({ ...value, ...Object.fromEntries([1, 2, 3, 4, 5].map((d) => [d, value[String(first)]])) })}>{DAY[first].slice(0, 3)}’s hours, Monday to Friday</Button></div>}
    </div>
  );
}
