/* ============================================================
   KANBO — Calendar: the time zones beside your own. Their headings
   over the hours, with what can be done with each; the rows they
   have in "How it's shown"; and the line that says whose clock the
   days are going by, while it isn't yours.
   ============================================================ */
import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { dayAt, instantOf } from "../../../lib/cal/days";
import { zoneShort } from "../../../lib/cal/hit";
import type { CalPrefs } from "../../../lib/cal/prefs";
import { zoneName, zoneWords } from "../../../lib/cal/words";
import { zoneTurn } from "../../../lib/cal/zones";
import { Button, IconButton } from "../../primitives";
import { Popover } from "../../primitives/Popover";
import { Item, zoneLabel, ZoneMenu } from "./bits";
import type { ZoneWays } from "./useZones";

interface Have { prefs: CalPrefs; onPrefs(p: Partial<CalPrefs>): void; zones?: ZoneWays }
const calledOf = (prefs: CalPrefs, z: string): string | undefined => prefs.zoneNames[z];
const without = (prefs: CalPrefs, z: string): Partial<CalPrefs> => { const { [z]: _, ...zoneNames } = prefs.zoneNames; return { zones: prefs.zones.filter((x) => x !== z), zoneNames }; };
/** the ones that have their hours beside the days: the saved ones, and your own while the days are in another */
export const zonesBeside = (prefs: CalPrefs, zone: string, narrow: boolean, home = zone, fit = 0): string[] => [...(home !== zone ? [home] : []), ...prefs.zones.filter((z) => z !== zone && z !== home)].slice(0, fit ? Math.min(4, fit) : narrow ? 2 : 4);
/** how many have room, so that a day keeps enough of it to be read: one always does (grid.css: --gut, --zone) */
export const zonesFit = (room: number, days: number, twelve: boolean, narrow = false): number => Math.max(1, Math.floor((room - (narrow ? 46 : 56) - days * 44) / (narrow ? (twelve ? 56 : 40) : twelve ? 62 : 46)));

/** a name of one's own for it */
function NameIt({ zone, prefs, onPrefs, onDone }: Have & { zone: string; onDone(): void }) {
  const [v, setV] = useState(calledOf(prefs, zone) ?? ""), keep = () => { const { [zone]: _, ...rest } = prefs.zoneNames; onPrefs({ zoneNames: v.trim() ? { ...rest, [zone]: v.trim() } : rest }); onDone(); };
  return (
    <form className="kcp-zonename" onSubmit={(e) => { e.preventDefault(); keep(); }}>
      <label><span>A name for {zoneName(zone)}</span><input className="kfield" value={v} maxLength={40} placeholder="New York office" autoComplete="off" onChange={(e) => setV(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onDone(); } }} /></label>
      <Button type="submit" size="md" variant="primary">Save</Button>
    </form>
  );
}

/** over its hours: what it's called, and a press on it says what can be done */
export function ZoneHead({ of, zone, days, today, narrow, ...have }: Have & { of: string; zone: string; days: string[]; today: string; narrow: boolean }) {
  const ref = useRef<HTMLButtonElement>(null), [open, setOpen] = useState<"menu" | "name" | null>(null), { prefs, onPrefs, zones: way } = have;
  const on = days.includes(today) ? today : days[0], at = instantOf(on, 720, zone), turned = zoneTurn(of, zone, days, on), called = calledOf(prefs, of), words = `${called ? `${called}, ` : ""}${zoneWords(of, at)}`;
  const close = () => setOpen(null), saved = prefs.zones.includes(of);
  /** its heading goes, or stands somewhere else: whoever pressed it goes on from the nearest one, or from where zones are added */
  const land = (after: (heads: HTMLElement[]) => HTMLElement | undefined) => { const page = ref.current?.closest(".kcal"); setTimeout(() => { if (page?.isConnected) (after([...page.querySelectorAll<HTMLElement>(".kcg-zone")]) ?? page.querySelector<HTMLElement>('[aria-label="How it\'s shown"]'))?.focus({ preventScroll: true }); }); };
  const away = () => { const next = ref.current?.nextElementSibling; close(); land((heads) => heads.find((x) => x === next) ?? heads[heads.length - 1]); onPrefs(without(prefs, of)); };
  const to = (z: string | null) => { close(); land((heads) => heads[heads.length - 1]); way!.to(z); };
  return (
    <>
      <button ref={ref} type="button" className="kcg-zone" title={turned ? `${words}. ${turned.say}` : words} aria-label={`Time zone: ${words}${turned ? `. ${turned.say}` : ""}`} aria-haspopup="menu" aria-expanded={open === "menu"} onClick={() => setOpen("menu")}>
        <span>{called ?? zoneShort(of, at)}</span>{turned && <small>{turned.short}</small>}
      </button>
      <Popover open={open === "menu"} anchorRef={ref} onClose={close} label={words} minWidth={220}>
        <div className="kmenu-label" role="presentation">{words}</div>
        {way && of !== zone && <Item icon="eye" onClick={() => to(of)}>{of === way.home ? `Back to ${zoneName(of)}` : "Show the days in this zone"}</Item>}
        {way && of === zone && way.look && <Item icon="undo" onClick={() => to(null)}>Back to {zoneName(way.home)}</Item>}
        {way && of === zone && <Item icon="globe" onClick={() => { close(); way.ask(); }}>Show the days in another zone</Item>}
        {saved && <Item icon="pen" onClick={() => setOpen("name")}>{called ? "Change its name" : "Give it a name"}</Item>}
        {saved && <Item icon="x" onClick={away}>Take away</Item>}
      </Popover>
      <Popover open={open === "name"} anchorRef={ref} onClose={close} role="dialog" label={`A name for ${zoneName(of)}`} minWidth={narrow ? 240 : 264}><NameIt {...have} zone={of} onDone={close} /></Popover>
    </>
  );
}

/** in "How it's shown": each with its name and its place */
export function ZoneRows({ now, ...have }: Have & { now: number }) {
  const { prefs, onPrefs } = have, [naming, setNaming] = useState<string | null>(null), box = useRef<HTMLDivElement>(null), on = useRef<number | null>(null);
  // (the line that had the keys is gone: on with the one in its place, or where one is added)
  useLayoutEffect(() => { if (on.current == null) return; const row = box.current?.children[on.current]; on.current = null; ([...(row?.querySelectorAll("button") ?? [])].slice(-2)[0] ?? box.current?.parentElement?.querySelector<HTMLElement>(".kcp-addzone"))?.focus(); });
  const up = (z: string) => { const i = prefs.zones.indexOf(z), next = [...prefs.zones]; next.splice(i, 1); next.splice(i - 1, 0, z); onPrefs({ zones: next }); };
  return (
    <div ref={box} className="kcp-zonerows">{prefs.zones.map((z, i) => { const is = calledOf(prefs, z) ?? zoneLabel(z, now); return naming === z ? <NameIt key={z} {...have} zone={z} onDone={() => { on.current = i; setNaming(null); }} /> : (
      <div key={z} className="kcp-viewrow"><span className="kcp-itemtext" title={zoneLabel(z, now)}>{is}</span>
        <span className="kcp-zonedo">
          {prefs.zones.length > 1 && <IconButton icon="chevronUp" size="sm" label={i ? `Put ${is} before ${calledOf(prefs, prefs.zones[i - 1]) ?? zoneName(prefs.zones[i - 1])}` : `${is} is the first`} aria-disabled={i === 0 || undefined} onClick={() => { if (i) up(z); }} />}
          <IconButton icon="pen" size="sm" label={`Give ${is} a name`} onClick={() => setNaming(z)} /><IconButton icon="x" size="sm" label={`Take away ${is}`} onClick={() => { on.current = i; onPrefs(without(prefs, z)); }} /></span>
      </div>); })}</div>
  );
}

/** the line over the days, while they don't go by your clock, or don't any more; and the list that Z opens */
export function ZoneLine({ zones: way, now, prefs, asking, onAsked, narrow }: { zones: ZoneWays; now: number; prefs: CalPrefs; asking: boolean; onAsked(): void; narrow: boolean }) {
  const ref = useRef<HTMLSpanElement>(null), look = way.look ?? way.home, from = way.moved;
  const day = way.look && dayAt(now, way.look) !== dayAt(now, way.home);
  return (
    <>
      <span ref={ref} className="kcp-zoneat" aria-hidden="true" />
      {way.look && <p className="kcp-missing kcp-zoneline" role="status"><span>Times as they are in {zoneName(way.look)}{day && !narrow ? (dayAt(now, way.look) > dayAt(now, way.home) ? ", where it’s tomorrow already" : ", where it’s still yesterday") : ""}</span><button type="button" className="kcp-link" onClick={() => way.to(null)}>Back to {zoneName(way.home)}</button></p>}
      {from && <p className="kcp-missing kcp-zoneline" role="status"><span>Your days are in {zoneName(way.home)} time now</span><button type="button" className="kcp-link" onClick={() => way.keep(from)}>Keep {zoneName(from)}</button><IconButton icon="x" size="sm" label="Close" onClick={way.ok} /></p>}
      <ZoneMenu open={asking} anchorRef={ref as RefObject<HTMLElement>} onClose={onAsked} now={now} twelve={prefs.twelve} chosen={[look]} first={[...new Set([way.home, ...prefs.zones])]} names={prefs.zoneNames} onPick={(z) => way.to(z)} />
    </>
  );
}
