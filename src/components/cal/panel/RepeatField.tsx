/* KANBO — Calendar: how something repeats: the common ways in a menu, the rest in a small form. */
import { useState } from "react";
import { addMonths, weekdayOf } from "../../../lib/cal/days";
import { buildRepeat, commonRepeats, longDay, nthOf, ordinal, parseRepeat, repeatWords, type Repeat } from "../../../lib/cal/repeat";
import { Button, DateChip, Segmented } from "../../primitives";
import { Item, NumberField, Pick } from "./bits";

const WEEK = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export function RepeatField({ rule, day, zone, allDay, startsOn, onChange, can, known = true }: { rule: string | null; day: string; zone: string; allDay: boolean; startsOn: number; onChange(rule: string | null): void; can: boolean; /** false: it's one of a series, and how that repeats isn't here yet */ known?: boolean }) {
  const [own, setOwn] = useState(false), some = commonRepeats(day), r = parseRepeat(rule, day, zone), words = known ? repeatWords(rule, day, zone) : "Repeats";
  const keep = (x: Repeat) => onChange(buildRepeat(x, zone, allDay));
  const start: Repeat = r && !r.fixed ? r : { every: "week", n: 1, on: [weekdayOf(day)] };
  const change = (p: Partial<Repeat>) => keep({ ...start, ...p });
  if (!can) return <p className="kcp-still">{words}</p>;
  const nth = nthOf(day), by = start.by ?? { day: +day.slice(8) }, ends = start.until ? "until" : start.count ? "count" : "never";
  return (
    <>
      <Pick label="Repeat" text={words} width={232}>{(close) => (
        <>
          {some.map((c) => <Item key={c.label} on={!own && (rule ?? null) === c.rule} onClick={() => { onChange(c.rule); setOwn(false); close(); }}>{c.label}</Item>)}
          {rule && !some.some((c) => c.rule === rule) && <Item on onClick={close}>{words}</Item>}
          <div className="kmenu-sep" /><Item onClick={() => { if (!r || r.fixed) keep(start); setOwn(true); close(); }}>Another way…</Item>
        </>)}
      </Pick>
      {own && rule && r && !r.fixed && (
        <div className="kcp-own" role="group" aria-label="How it repeats">
          <div className="kcp-ownrow"><span>Every</span><NumberField label="Every how many" max={99} value={start.n} onChange={(n) => change({ n })} />
            <Pick label="Of what" text={start.n === 1 ? start.every : `${start.every}s`} width={120}>{(close) => (["day", "week", "month", "year"] as const).map((v) => <Item key={v} on={start.every === v} onClick={() => { keep({ every: v, n: start.n, ...(v === "week" ? { on: [weekdayOf(day)] } : v === "month" ? { by: { day: +day.slice(8) } } : {}), until: start.until, count: start.count }); close(); }}>{start.n === 1 ? v : `${v}s`}</Item>)}</Pick></div>
          {start.every === "week" && <div className="kcp-weekdays" role="group" aria-label="On these days">{Array.from({ length: 7 }, (_, i) => (startsOn + i) % 7).map((d) => {
            const on = (start.on ?? []).includes(d);
            return <button key={d} type="button" aria-pressed={on} aria-label={WEEK[d]} onClick={() => { const next = on ? start.on!.filter((x) => x !== d) : [...(start.on ?? []), d]; if (next.length) change({ on: next }); }}>{WEEK[d].slice(0, 2)}</button>;
          })}</div>}
          {start.every === "month" && <Pick label="On" text={"day" in by ? (by.day === -1 ? "On the last day" : `On the ${ordinal(by.day)}`) : `On the ${by.nth === -1 ? "last" : ordinal(by.nth)} ${WEEK[by.weekday]}`} width={200}>{(close) => [
            { w: `On the ${ordinal(+day.slice(8))}`, by: { day: +day.slice(8) } }, { w: "On the last day", by: { day: -1 } }, { w: `On the ${nth.nth === -1 ? "last" : ordinal(nth.nth)} ${WEEK[nth.weekday]}`, by: nth },
          ].map((x) => <Item key={x.w} on={JSON.stringify(x.by) === JSON.stringify(by)} onClick={() => { change({ by: x.by }); close(); }}>{x.w}</Item>)}</Pick>}
          <div className="kcp-ownrow kcp-ownends"><Segmented ariaLabel="Ends" options={[{ value: "never", label: "No end" }, { value: "until", label: "Until" }, { value: "count", label: "So many" }]} value={ends}
            onChange={(v) => change({ until: v === "until" ? addMonths(day, 3) : undefined, count: v === "count" ? 10 : undefined })} />
            {ends === "until" && <DateChip label="Until" value={start.until} tone="plain" onChange={(d) => change({ until: d && d >= day ? d : d ? day : undefined })} />}
            {ends === "count" && <><NumberField label="How many times" max={730} value={start.count ?? 1} onChange={(count) => change({ count })} /><span>times</span></>}</div>
          <p className="kcp-hint">{words}{ends === "until" && start.until ? "" : `, from ${longDay(day)}`}. <Button size="sm" variant="ghost" onClick={() => setOwn(false)}>Done</Button></p>
        </div>)}
    </>
  );
}
