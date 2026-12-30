/* KANBO CRM — Campaigns: when it goes: as soon as they press Send, or at a time they choose. The time is the CRM's, and says whose. */
import { useId, useRef, useState } from "react";
import { DatePicker } from "../../kit";
import { wallClock } from "../../kit/dates";
import { sendPresets } from "../email/lib";
import { Icon } from "../email/ui";
import { exactWhen, tooSoon, zoneWords } from "./campaignModel";

export function WhenField({ value, onChange, tz, now }: { /** null: as soon as they press Send */ value: string | null; onChange(iso: string | null): void; tz: string; now: Date }) {
  const id = useId(), btn = useRef<HTMLButtonElement>(null), [open, setOpen] = useState(false);
  // what was picked is still there after a look at the other answer
  const last = useRef(value); if (value) last.current = value;
  const picks = sendPresets(now), late = value !== null && tooSoon(value, now);
  return (
    <div className="kcm-when" role="radiogroup" aria-label="When it goes">
      <label className="kcm-pickone"><input type="radio" name={id} checked={value === null} onChange={() => onChange(null)} /><span><b>As soon as you press Send</b><span>It leaves two minutes later, so there’s time to stop it.</span></span></label>
      <label className="kcm-pickone"><input type="radio" name={id} checked={value !== null} onChange={() => onChange(last.current && !tooSoon(last.current, now) ? last.current : picks[0]!.at.toISOString())} /><span><b>At a time you choose</b></span></label>
      {value !== null && (
        <div className="kcm-when-at">
          <button ref={btn} type="button" className="kcm-field-btn" aria-haspopup="dialog" aria-expanded={open} aria-invalid={late || undefined} aria-describedby={`${id}-z`} onClick={() => setOpen(true)}><Icon name="calendar" size={14} sw={1.75} /><span>{exactWhen(value, tz, now)}</span><Icon name="chevronDown" size={12} sw={1.75} /></button>
          <span id={`${id}-z`} className="kcm-quiet">{zoneWords(tz)}</span>
          {late ? <p className="kcm-bad" role="alert">That time has gone, or nearly. Pick a later one.</p> : (
            <div className="kcm-chips">{picks.filter((p) => p.at.toISOString() !== value).map((p) => <button key={p.id} type="button" className="kcm-chip" onClick={() => onChange(p.at.toISOString())}>{p.label}</button>)}</div>
          )}
          <DatePicker value={value} onChange={(v) => { if (v) onChange(v); }} anchorRef={btn} open={open} onClose={() => setOpen(false)} withTime min={wallClock(now, tz).day} label="When it goes" />
        </div>
      )}
    </div>
  );
}
