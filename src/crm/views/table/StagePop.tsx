/* A board column's own settings, from its heading: what it's called, its colour, and for a stage the target and the confetti. Also makes a new one. */
import { useEffect, useId, useRef, useState, type RefObject } from "react";
import type { AttrOption, Attribute } from "../../../../supabase/functions/_shared/crm/types";
import { Button, Toggle } from "../../../components/primitives/kit";
import type { Crm } from "../../contracts";
import { ColorPicker, Pop } from "../../kit";
import { nextColor } from "../../kit/OptionPicker";

const fold = (s: string) => s.trim().toLowerCase();
/** An id for a new option, from its name: "In review" is "in_review", and "in_review_2" if that's gone. */
export function optionId(title: string, taken: string[]): string {
  const base = title.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40) || "option";
  if (!taken.includes(base)) return base;
  for (let i = 2; ; i++) if (!taken.includes(`${base}_${i}`)) return `${base}_${i}`;
}
/** A new stage goes with the ones still being worked on, ahead of Won and Lost; anything else goes at the end. */
export function addOption(options: AttrOption[], option: AttrOption): AttrOption[] {
  const over = options.findIndex((o) => !o.archived && (o.outcome === "won" || o.outcome === "lost"));
  return over < 0 || (option.outcome ?? "open") !== "open" || options.slice(over).some((o) => !o.archived && o.outcome !== "won" && o.outcome !== "lost") ? [...options, option] : [...options.slice(0, over), option, ...options.slice(over)];
}
/** Saves one option of an attribute, reading the newest list first so nobody else's change is written over. */
export async function saveOption(crm: Crm, attr: Attribute, option: AttrOption): Promise<boolean> {
  const now = crm.attr(attr.id) ?? attr, options = now.config.options ?? [];
  const next = options.some((o) => o.id === option.id) ? options.map((o) => (o.id === option.id ? { ...o, ...option } : o)) : addOption(options, option);
  try { await crm.act.model((b) => b.saveAttribute({ id: attr.id, config: { ...now.config, options: next } })); return true; } catch { return false; /* the store has said why */ }
}

export function StagePop({ crm, attr, option, anchorRef, onClose, onMade }: { crm: Crm; attr: Attribute; /** null: a new one */ option: AttrOption | null; anchorRef: RefObject<HTMLElement>; onClose(): void; onMade?(o: AttrOption): void }) {
  const options = attr.config.options ?? [], status = attr.type === "status", noun = status ? "stage" : "column";
  const [title, setTitle] = useState(option?.title ?? ""), [color, setColor] = useState(option?.color ?? nextColor(options));
  const [days, setDays] = useState(option?.targetDays ? String(option.targetDays) : ""), [celebrate, setCelebrate] = useState(!!option?.celebrate), [busy, setBusy] = useState(false);
  const name = useRef<HTMLInputElement>(null), clashId = useId();
  useEffect(() => { const t = window.setTimeout(() => name.current?.select(), 0); return () => window.clearTimeout(t); }, []);
  const clash = options.some((o) => o.id !== option?.id && !o.archived && fold(o.title) === fold(title)), ready = !!title.trim() && !clash && !busy;
  const save = async () => {
    if (!ready) return;
    setBusy(true);
    const n = Math.round(Number(days));
    const made: AttrOption = {
      ...(option ?? { id: optionId(title, options.map((o) => o.id)), ...(status ? { outcome: "open" as const } : {}) }), title: title.trim(), color,
      ...(status ? { targetDays: days.trim() && Number.isFinite(n) && n > 0 ? n : null, celebrate } : {}),
    };
    if (await saveOption(crm, attr, made)) { onClose(); if (!option) onMade?.(made); } else setBusy(false);
  };
  return (
    <Pop open anchorRef={anchorRef} onClose={onClose} role="dialog" label={option ? `Edit ${option.title}` : `New ${noun}`} minWidth={280} initialFocus={name}>
      <form className="kct-pop" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <label className="kct-lab"><span>Name</span><input ref={name} className="kfield" value={title} maxLength={80} aria-invalid={clash || undefined} aria-describedby={clash ? clashId : undefined} onChange={(e) => setTitle(e.target.value)} autoComplete="off" /></label>
        {clash && <p id={clashId} className="kct-bad" role="alert">There&apos;s already one with that name.</p>}
        <ColorPicker value={color} onChange={setColor} size="sm" />
        {status && <>
          <label className="kct-lab"><span>Target, in days</span><input className="kfield" type="text" inputMode="numeric" value={days} placeholder="No target" onChange={(e) => setDays(e.target.value.replace(/\D/g, "").slice(0, 4))} autoComplete="off" /></label>
          <Toggle checked={celebrate} onChange={setCelebrate} label="Celebrate" description="Confetti when a card arrives here." />
        </>}
        <p className="kct-hint">This changes {attr.title} for everyone, everywhere it&apos;s used.</p>
        <div className="kct-popfoot"><Button size="sm" onClick={onClose}>Cancel</Button><Button size="sm" variant="primary" type="submit" loading={busy} disabled={!ready}>{option ? "Save" : `Add ${noun}`}</Button></div>
      </form>
    </Pop>
  );
}
