/* KANBO CRM KIT: who can do what, and a thing's colour and icon. */
import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import { OPTION_COLORS, type Level, type OptionColor } from "../../../supabase/functions/_shared/crm/types";
import { Icon } from "../../components/primitives/Icon";
import { Pop, rank, useCoarse } from "./base";
import { ObjectIcon } from "./atoms";
import { PICKABLE_ICONS } from "./glyphs";
import { PickList, type PickItem } from "./PickList";
import type { ColorPickerProps, IconPickerProps, LevelPickerProps } from "./types";

export const LEVELS: { level: Level; label: string; detail: string; /** in an object or a list */ records?: string }[] = [
  { level: 0, label: "No access", detail: "Can't see it" },
  { level: 1, label: "Can view", detail: "See it, not change it", records: "See records, not change them" },
  { level: 2, label: "Can edit", detail: "See it and change it", records: "Add, change and delete records" },
  { level: 3, label: "Full access", detail: "Edit, plus delete it and choose who has access", records: "Edit, plus settings, attributes and access" },
];
export function LevelPicker({ value, onChange, label, disabled, min = 0, max = 3, records }: LevelPickerProps) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const items: PickItem[] = LEVELS.filter((l) => l.level >= min && l.level <= max).map((l) => ({
    id: String(l.level), label: l.label, on: l.level === value, content: <span className="kck-two"><span>{l.label}</span><span className="kck-two-sub">{(records && l.records) || l.detail}</span></span>,
  }));
  return (
    <>
      <button ref={btn} type="button" className="kck-select" disabled={disabled} aria-haspopup="listbox" aria-expanded={open} aria-label={`${label}: ${LEVELS[value].label}`} onClick={() => setOpen(true)}>
        <span>{LEVELS[value].label}</span><Icon name="chevronDown" size={14} sw={1.75} />
      </button>
      <Pop open={open} anchorRef={btn} onClose={() => setOpen(false)} label={label} align="end" minWidth={260}>
        <div className="kck-tall"><PickList label={label} searchable={false} items={items} onPick={(i) => { setOpen(false); if (Number(i.id) !== value) onChange(Number(i.id) as Level); }} onTab={() => setOpen(false)} /></div>
      </Pop>
    </>
  );
}

const COLOR_NAMES: Record<OptionColor, string> = { grey: "Grey", blue: "Blue", teal: "Teal", green: "Green", yellow: "Yellow", orange: "Orange", red: "Red", pink: "Pink", violet: "Violet" };
/** The nine option colours: one tab stop, arrows move and choose. */
export function ColorPicker({ value, onChange, label = "Colour", size = "md" }: ColorPickerProps) {
  const root = useRef<HTMLDivElement>(null);
  const onKeyDown = (e: KeyboardEvent) => {
    const d = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!d) return;
    e.preventDefault(); e.stopPropagation();
    const i = (OPTION_COLORS.indexOf(value) + d + OPTION_COLORS.length) % OPTION_COLORS.length;
    onChange(OPTION_COLORS[i]);
    (root.current?.children[i] as HTMLElement | undefined)?.focus();
  };
  return (
    <div ref={root} className="kck-colors" role="radiogroup" aria-label={label} data-size={size} onKeyDown={onKeyDown}>
      {OPTION_COLORS.map((c) => (
        <button key={c} type="button" role="radio" aria-checked={c === value} aria-label={COLOR_NAMES[c]} title={COLOR_NAMES[c]} tabIndex={c === value ? 0 : -1} className="kck-color" onClick={() => onChange(c)}>
          <span data-c={c}>{c === value && <Icon name="check" size={12} sw={2.5} />}</span>
        </button>
      ))}
    </div>
  );
}

/** A thing's icon as a button; opens a searchable grid, with the colours on top when `onColor` is given. */
export function IconPicker({ value, color = "grey", onChange, onColor, label = "Icon", disabled }: IconPickerProps) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const btn = useRef<HTMLButtonElement>(null), field = useRef<HTMLInputElement>(null), grid = useRef<HTMLDivElement>(null);
  const icons = useMemo(() => q.trim() ? PICKABLE_ICONS.filter((i) => rank(`${i.name} ${i.words}`, q)) : PICKABLE_ICONS, [q]);
  const close = () => { setOpen(false); setQ(""); };
  const cols = useCoarse() ? 6 : 8;       // 40px each for a finger
  const move = (e: KeyboardEvent) => {
    const all = Array.from(grid.current?.querySelectorAll<HTMLButtonElement>("button") ?? []);
    const i = all.indexOf(document.activeElement as HTMLButtonElement);
    const to = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : e.key === "ArrowDown" ? (i < 0 ? 0 : i + cols) : e.key === "ArrowUp" ? i - cols : -9;
    if (to === -9 || (i < 0 && e.key !== "ArrowDown")) return;
    e.preventDefault(); e.stopPropagation();
    if (to < 0) field.current?.focus(); else all[Math.min(to, all.length - 1)]?.focus();
  };
  return (
    <>
      <button ref={btn} type="button" className="kck-iconbtn" disabled={disabled} aria-haspopup="dialog" aria-expanded={open} aria-label={`${label}: ${value}. Change it`} onClick={() => setOpen(true)}>
        <ObjectIcon icon={value} color={color} size={24} /><Icon name="chevronDown" size={12} sw={1.75} />
      </button>
      <Pop open={open} anchorRef={btn} onClose={close} label={label} width={296} initialFocus={field}>
        <div className="kck-icons" onKeyDown={move}>
          {onColor && <ColorPicker value={color} onChange={onColor} />}
          <div className="kck-search kck-search-boxed"><Icon name="search" size={14} sw={1.75} /><input ref={field} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search icons" aria-label="Search icons" data-focus-ring="none"
            onKeyDown={(e) => { if (e.key === "Enter" && icons[0]) { e.preventDefault(); onChange(icons[0].name); close(); } }} /></div>
          <div ref={grid} className="kck-icongrid" role="group" aria-label="Icons" style={{ gridTemplateColumns: `repeat(${cols}, 1fr)` }}>
            {icons.map((i) => <button key={i.name} type="button" className="kck-iconcell" aria-pressed={i.name === value} aria-label={i.name.replace(/([A-Z])/g, " $1").toLowerCase()} title={i.words.split(" ")[0]} onClick={() => { onChange(i.name); close(); }}><Icon name={i.name} size={18} sw={1.75} /></button>)}
            {!icons.length && <div className="kck-none">No icon matches “{q.trim()}”</div>}
          </div>
        </div>
      </Pop>
    </>
  );
}
