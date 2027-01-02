/* KANBO — Calendar: how the days are shown. Everything in here is kept on this device (lib/cal/prefs). */
import { useRef, useState } from "react";
import { ZONES_MAX } from "../../../lib/cal/prefs";
import { zoneName } from "../../../lib/cal/words";
import { Button, IconButton, Segmented, Toggle } from "../../primitives";
import { Popover } from "../../primitives/Popover";
import type { BarProps } from "../parts";
import { ZoneMenu } from "./bits";
import { ZoneRows } from "./Zones";

const WEEK_DAYS = [{ value: "1", label: "Monday" }, { value: "0", label: "Sunday" }, { value: "6", label: "Saturday" }];

export function ViewMenu({ prefs, onPrefs, now, zone, zones: ways, scope, onScope, fit, readOnly, narrow, onPrint, onCopyDays }: BarProps) {
  const [open, setOpen] = useState(false), ref = useRef<HTMLButtonElement>(null), zoneRef = useRef<HTMLButtonElement>(null), [zones, setZones] = useState(false);
  const days = prefs.view === "days", home = ways?.home ?? zone;
  return (
    <>
      <IconButton ref={ref} icon="sliders" size="sm" label="How it's shown" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)} />
      <Popover open={open} anchorRef={ref} onClose={() => setOpen(false)} role="dialog" label="How it's shown" align="end" minWidth={288}>
        <div className="kcp-view">
          {/* (three fit on a phone: those are in the list beside this) */}
          {!narrow && <div className="kcp-viewrow"><span id="kcp-days">Number of days</span>
            <span className="kcp-step" role="group" aria-labelledby="kcp-days">
              <Button size="sm" variant="ghost" aria-label="Fewer days" disabled={days && prefs.days <= 1} onClick={() => onPrefs({ view: "days", days: Math.max(1, prefs.days - 1) })}>−</Button>
              <output aria-live="polite">{prefs.days}</output>
              <Button size="sm" variant="ghost" aria-label="More days" disabled={days && prefs.days >= 9} onClick={() => onPrefs({ view: "days", days: Math.min(9, prefs.days + 1) })}>+</Button>
            </span></div>}
          <div className="kcp-viewrow kcp-viewtall"><span>Week starts on</span><Segmented options={WEEK_DAYS.map((d) => ({ ...d, label: d.label.slice(0, 3) }))} value={String(prefs.startsOn)} onChange={(v) => onPrefs({ startsOn: +v as 0 | 1 | 6 })} ariaLabel="Week starts on" /></div>
          <div className="kcp-viewrow kcp-viewtall"><span>Clock</span><Segmented options={[{ value: "24", label: "14:00" }, { value: "12", label: "2 PM" }]} value={prefs.twelve ? "12" : "24"} onChange={(v) => onPrefs({ twelve: v === "12" })} ariaLabel="Clock" /></div>
          <div className="kmenu-sep" />
          <Toggle label="Weekends" checked={prefs.weekends} onChange={(weekends) => onPrefs({ weekends })} />
          <Toggle label="Week numbers" checked={prefs.weekNumbers} onChange={(weekNumbers) => onPrefs({ weekNumbers })} />
          <Toggle label="Events you've said no to" checked={prefs.declined} onChange={(declined) => onPrefs({ declined })} />
          <Toggle label="Tasks" checked={prefs.tasks} onChange={(tasks) => onPrefs({ tasks })} />
          {prefs.tasks && !readOnly && <div className="kcp-viewrow kcp-viewtall kcp-viewsub"><span>Whose tasks</span><Segmented options={[{ value: "mine", label: "Mine" }, { value: "team", label: "Everyone's" }]} value={scope} onChange={onScope} ariaLabel="Whose tasks" /></div>}
          <div className="kmenu-sep" />
          <div className="kmenu-label">Time zones beside yours</div>
          <ZoneRows prefs={prefs} onPrefs={onPrefs} now={now} />
          {prefs.zones.length < ZONES_MAX
            ? <button ref={zoneRef} type="button" className="kmenu-item kcp-addzone" onClick={() => setZones(true)}>{prefs.zones.length ? "Add another" : "Add a time zone"}</button>
            : <p className="kcp-hint">Three is the most. Where there’s less room, only the first ones are shown.</p>}
          {ways && <button type="button" className="kmenu-item kcp-addzone" onClick={() => { setOpen(false); if (ways.look) ways.to(null); else ways.ask(); }}>{ways.look ? `Back to ${zoneName(ways.home)}` : "Show the days in another zone"}</button>}
          {ways && ways.home !== ways.computer && <div className="kcp-viewrow"><span>Your days stay in {zoneName(ways.home)}</span><Button size="sm" variant="ghost" onClick={() => ways.keep(null)}>Use {zoneName(ways.computer)}</Button></div>}
          {fit && fit.side !== "sheet" && <><div className="kmenu-sep" /><Toggle label="Panel on the left" checked={fit.sideOn} onChange={fit.onSide} /><Toggle label="Panel on the right" checked={fit.detailOn} onChange={fit.onDetail} /></>}
          {(onPrint || onCopyDays) && <div className="kmenu-sep" />}
          {onCopyDays && <button type="button" className="kmenu-item kcp-addzone" onClick={() => { setOpen(false); onCopyDays(); }}>Copy these days</button>}
          {onPrint && <button type="button" className="kmenu-item kcp-addzone" onClick={() => { setOpen(false); onPrint(); }}>Print</button>}
        </div>
      </Popover>
      <ZoneMenu open={zones} anchorRef={zoneRef} onClose={() => setZones(false)} now={now} twelve={prefs.twelve} chosen={[home, ...prefs.zones]} align="end" onPick={(z) => { if (z !== home && !prefs.zones.includes(z)) onPrefs({ zones: [...prefs.zones, z] }); }} />
    </>
  );
}
