/* ============================================================
   KANBO — Calendar: days written out, one thing a line: when, its
   colour, its name, where. The list is made of these, and so are a
   month's "4 more" and the day under a phone's month.
   ============================================================ */
import { memo, useCallback, useId, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { blockDays } from "../../../lib/cal/blocks";
import { clock, dayAt, minuteAt } from "../../../lib/cal/days";
import { isBar } from "../../../lib/cal/lanes";
import type { Block } from "../../../lib/cal/types";
import { StatusGlyph } from "../../primitives";
import type { GridProps } from "../parts";
import { Faces, lookOf, mayTick, nameOf, sameBlock, wordsOf } from "./BlockView";
import { createLive } from "./live";
import { paint } from "./paint";
import { KEYS_HELP_LIST, useBlockKeys, type Stop } from "./useBlockKeys";

const rank = (b: Block) => (isBar(b) ? (b.kind === "task" ? 2 : 0) : 1);
/** what's on a day: whole days first, then by time; a whole day's tasks after the events, and nobody else's busy times */
export const sortDay = (list: Block[]) => list.sort((a, b) => Number(isBar(b)) - Number(isBar(a)) || rank(a) - rank(b) || a.start - b.start || a.end - b.end || (a.id < b.id ? -1 : 1));
export const onDay = (blocks: Block[], day: string, zone: string): Block[] => byDay(blocks, [day], zone).get(day) ?? [];
export function byDay(blocks: Block[], days: string[], zone: string): Map<string, Block[]> {
  const out = new Map<string, Block[]>(days.map((d) => [d, []]));
  for (const b of blocks) { if (b.kind === "busy") continue; const on = blockDays(b, zone); for (const d of days) if (d >= on.first && d <= on.last) out.get(d)!.push(b); }
  out.forEach(sortDay);
  return out;
}
/** on the day it begins both times; on the days it goes on into, when it ends */
export function rowTime(b: Block, day: string, zone: string, twelve: boolean): [string, string] {
  if (b.allDay) return ["All day", ""];
  const first = dayAt(b.start, zone) === day, last = dayAt(Math.max(b.start, b.end - 1), zone) === day;
  if (first) return [clock(minuteAt(b.start, zone), twelve), clock(minuteAt(b.end, zone), twelve)];
  return last ? [`Until ${clock(minuteAt(b.end, zone), twelve)}`, ""] : ["All day", ""];
}

export function DayRows({ p, days, blocks, head, bare }: { p: GridProps; days: string[]; /** sorted by day already */ blocks?: Map<string, Block[]>; head?(day: string, has: boolean): React.ReactNode; bare?: boolean }) {
  const { zone, prefs, selected, now } = p, root = useRef<HTMLDivElement>(null), help = useId(), [live] = useState(createLive);
  const list = useMemo(() => blocks ?? byDay(p.blocks, days, zone), [blocks, days, p.blocks, zone]);
  // (something over several days is on each of them: each line is its own stop)
  const stops = useMemo<Stop[]>(() => days.flatMap((d, col) => (list.get(d) ?? []).map((b, i) => ({ id: `${d}/${b.id}`, col, minute: isBar(b) ? i - 99 : minuteAt(b.start, zone) }))), [days, list, zone]);
  const real = (key: string) => key.slice(key.indexOf("/") + 1);
  const { onSelect, onMenu, onToggleTask } = p, all = useMemo(() => days.flatMap((d) => (list.get(d) ?? []).map((b) => ({ ...b, id: `${d}/${b.id}` }) as Block)), [days, list]);
  const mine = { ...p, blocks: all, days, onMenu: (id: string, at: { x: number; y: number }) => onMenu(real(id), at), onToggleTask: (id: string) => onToggleTask(real(id)), onFirst: (id: string) => p.onFirst?.(real(id)) ?? false };
  const keys = useBlockKeys(mine, root, stops, live, () => undefined, () => undefined, "list");
  const tab = [keys.at, ...stops.filter((s) => selected.has(real(s.id))).map((s) => s.id)].find((k) => k && stops.some((s) => s.id === k)) ?? stops[0]?.id;
  const onClick = useCallback((e: ReactMouseEvent) => { const el = (e.target as Element).closest<HTMLElement>("[data-block]"); if (el?.dataset.id && el.dataset.id !== "draft") onSelect(el.dataset.id, { add: e.shiftKey || e.metaKey, at: el.getBoundingClientRect() }); }, [onSelect]);
  const onContext = useCallback((e: ReactMouseEvent) => { const el = (e.target as Element).closest<HTMLElement>("[data-block]"); if (!el?.dataset.id || el.dataset.kind === "draft" || el.dataset.kind === "offer") return; e.preventDefault(); onMenu(el.dataset.id, { x: e.clientX, y: e.clientY }); }, [onMenu]);
  return (
    <div ref={root} className="kcl-rows" data-bare={bare || undefined} onClick={onClick} onContextMenu={onContext} onKeyDown={keys.onKeyDown} onKeyUp={keys.onKeyUp} onFocus={keys.onFocus}>
      <p id={help} hidden>{KEYS_HELP_LIST}</p>
      {days.map((d) => { const of = list.get(d) ?? []; return (
        <section key={d} className="kcl-day" data-day={d} data-today={d === p.today || undefined}>
          {head?.(d, of.length > 0)}
          <div className="kcl-list">{of.map((b) => <Row key={b.id} b={b} day={d} zone={zone} twelve={prefs.twelve} sel={selected.has(b.id)} past={b.end <= now && b.kind !== "draft"} on={!b.allDay && b.start <= now && b.end > now} tab={`${d}/${b.id}` === tab} help={help} onToggle={p.readOnly ? undefined : onToggleTask} />)}</div>
        </section>
      ); })}
    </div>
  );
}
interface RowProps { b: Block; day: string; zone: string; twelve: boolean; sel: boolean; past: boolean; on: boolean; tab: boolean; help: string; onToggle?(id: string): void }
const Row = memo(function Row({ b, day, zone, twelve, sel, past, on, tab, help, onToggle: tick }: RowProps) {
  const onToggle = mayTick(b) ? tick : undefined;
  const [from, to] = rowTime(b, day, zone, twelve), where = b.kind === "event" ? b.event.location?.trim() : "", look = lookOf(b);
  return (
    <div className="kcl-row" data-block={`${day}/${b.id}`} data-id={b.id} data-kind={b.kind} data-look={look} data-sel={sel || undefined} data-past={past || undefined} data-on={on || undefined} data-done={(b.kind === "task" && b.done) || undefined} style={paint(b.color)}>
      <button type="button" className="kcb-open" tabIndex={tab ? 0 : -1} aria-pressed={sel} aria-label={wordsOf(b, zone, twelve)} aria-describedby={help}>
        <span className="kcl-time">{from}{to && <i>–{to}</i>}</span>
        <span className="kcl-mark" />
        <span className="kcl-name" dir="auto">{nameOf(b)}</span>
        {where && <span className="kcl-where" dir="auto">{where}</span>}
        {look === "asked" && <span className="kcl-where" data-look="">Not answered yet</span>}
        <Faces b={b} size={18} max={3} className="kcl-faces" />
      </button>
      {b.kind === "task" && <span className="kcl-tick"><StatusGlyph status={b.task.status} size={16} label={b.title} celebrateKey={b.id} tabIndex={tab ? undefined : -1} readOnly={!onToggle} onToggle={onToggle ? () => onToggle(b.id) : undefined} /></span>}
    </div>
  );
}, (a, z) => sameBlock(a.b, z.b) && a.day === z.day && a.zone === z.zone && a.twelve === z.twelve && a.sel === z.sel && a.past === z.past && a.on === z.on && a.tab === z.tab && a.help === z.help && a.onToggle === z.onToggle);
