/* KANBO CRM — a searchable, grouped picker in a popover: blocks, triggers, tokens and long lists of settings. */
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { Icon } from "../../../components/primitives";
import { Popover } from "../../../components/primitives/Popover";
import type { IconName } from "../../../data/types";
import type { Tone } from "./Canvas";

export interface PickOption { id: string; label: string; hint?: string; group?: string; keywords?: string; icon?: IconName; tone?: Tone; lead?: ReactNode; on?: boolean; disabled?: boolean }
export interface PickerProps {
  open: boolean; anchorRef: RefObject<HTMLElement | null>; onClose(): void; label: string; placeholder?: string;
  options: PickOption[]; onPick(id: string): void;
  /** stays open and ticks options */ multi?: boolean;
  align?: "start" | "end"; empty?: ReactNode; footer?: ReactNode; width?: number;
}

/** Best matches first: the start of the name, then a word in it, then its description. */
export function searchOptions<T extends Pick<PickOption, "label" | "hint" | "keywords" | "group">>(all: T[], q: string): T[] {
  const words = q.toLowerCase().trim().split(/\s+/).filter(Boolean);
  if (!words.length) return all;
  return all.map((o, i) => {
    const label = o.label.toLowerCase(), more = `${o.keywords ?? ""} ${o.group ?? ""}`.toLowerCase(), hint = (o.hint ?? "").toLowerCase();
    let score = 0;
    for (const w of words) {
      const s = label.startsWith(w) ? 5 : new RegExp(`(^|[^a-z0-9])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(label) ? 4 : label.includes(w) ? 3 : more.includes(w) ? 2 : hint.includes(w) ? 1 : 0;
      if (!s) return null;
      score += s;
    }
    return { o, i, score };
  }).filter((x): x is { o: T; i: number; score: number } => !!x).sort((a, b) => b.score - a.score || a.i - b.i).map((x) => x.o);
}

/** Without a mouse, a focused search box brings up the keyboard over half the list: leave it until it's tapped. */
export const byTouch = () => typeof window !== "undefined" && !!window.matchMedia?.("(pointer: coarse)")?.matches;

export function Picker(p: PickerProps) {
  const find = useRef<HTMLInputElement>(null);
  return (
    <Popover open={p.open} anchorRef={p.anchorRef} onClose={p.onClose} initialFocus={byTouch() ? undefined : find} role="dialog" label={p.label} align={p.align} maxHeight={440} className="kcw-picker" style={p.width ? { width: p.width } : undefined}>
      <PickerBody {...p} find={find} />
    </Popover>
  );
}
/** The search and the list, on their own: in a popover, or laid straight into a panel. */
export function PickerBody({ options, onPick, onClose, multi, label, placeholder, empty, footer, find, autoFocus }: Omit<PickerProps, "open" | "anchorRef" | "onClose"> & { onClose?(): void; find?: RefObject<HTMLInputElement>; autoFocus?: boolean }) {
  const uid = "kcwp" + useId().replace(/[^a-zA-Z0-9]/g, "");
  const [q, setQ] = useState("");
  const found = useMemo(() => searchOptions(options, q), [options, q]);
  const first = () => { const on = q ? -1 : found.findIndex((o) => o.on && !o.disabled); const i = on >= 0 ? on : found.findIndex((o) => !o.disabled); return Math.max(0, i); };
  const [at, setAt] = useState(first);
  const listRef = useRef<HTMLDivElement>(null), moved = useRef(true);
  useEffect(() => { setAt(first()); moved.current = true; }, [q]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (moved.current) { moved.current = false; listRef.current?.querySelector<HTMLElement>(`#${uid}-${at}`)?.scrollIntoView?.({ block: "nearest" }); } }, [at, uid]);
  const pick = (i: number) => { const o = found[i]; if (!o || o.disabled) return; if (!multi) onClose?.(); onPick(o.id); };
  const onKey = (e: KeyboardEvent) => {
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (step && found.length) {
      e.preventDefault(); moved.current = true;
      let i = at;
      for (let n = 0; n < found.length; n++) { i = (i + step + found.length) % found.length; if (!found[i].disabled) break; }
      setAt(i);
    } else if (e.key === "Enter") { e.preventDefault(); pick(at); } else if (e.key === "Tab" && onClose) { e.preventDefault(); onClose(); }
  };
  let group: string | undefined;
  return (
    <div onKeyDown={onKey}>
      <div className="kcw-picker-find">
        <input ref={find} autoFocus={autoFocus} className="kcw-in" type="text" role="combobox" aria-expanded="true" aria-controls={uid} aria-activedescendant={found.length ? `${uid}-${at}` : undefined} aria-autocomplete="list" aria-label={placeholder ?? label}
          placeholder={placeholder ?? "Search"} value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" spellCheck={false} />
      </div>
      <div id={uid} role="listbox" aria-label={label} aria-multiselectable={multi || undefined} ref={listRef}>
        {found.map((o, i) => {
          const head = !q && o.group && o.group !== group ? o.group : null;
          group = o.group;
          return (
            <div key={o.id} role="presentation">
              {head && <div className="kcw-picker-group" role="presentation">{head}</div>}
              <button type="button" tabIndex={-1} role="option" id={`${uid}-${i}`} aria-selected={!!o.on} disabled={o.disabled} className="kcw-opt" data-on={i === at || undefined}
                onPointerMove={() => { if (i !== at) setAt(i); }} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(i)}>
                {o.lead ?? (o.on && !o.icon ? <Icon name="check" size={16} sw={2} /> : o.icon ? <span className="kcw-ico" data-size="sm" data-tone={o.tone}><Icon name={o.icon} size={14} sw={1.75} /></span> : <span />)}
                <span><b>{o.label}</b>{(o.hint || (q && o.group)) && <small>{o.hint ?? o.group}</small>}</span>
                {o.on && (o.lead || o.icon) && <Icon name="check" size={16} sw={2} />}
              </button>
            </div>
          );
        })}
        {!found.length && <p className="kcw-none">{q ? `Nothing matches “${q.trim()}”.` : empty ?? "Nothing to choose from yet."}</p>}
      </div>
      {footer}
    </div>
  );
}

/** A field that opens a Picker: shows what's chosen, or a prompt. */
export function PickField({ id, label, shown, prompt, options, onPick, multi, disabled, describedBy, invalid, placeholder, empty, icon, said }: {
  id?: string; label: string; shown: ReactNode; prompt: string; options: PickOption[]; onPick(id: string): void; multi?: boolean; disabled?: boolean; describedBy?: string; invalid?: boolean; placeholder?: string; empty?: ReactNode; icon?: ReactNode;
  /** what's chosen in words, when `shown` is a drawing */ said?: string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  const has = shown !== null && shown !== undefined && shown !== "";
  return (
    <>
      <button ref={ref} id={id} type="button" className="kcw-pick" data-empty={!has || undefined} disabled={disabled} aria-haspopup="dialog" aria-expanded={open} aria-label={`${label}: ${typeof shown === "string" && shown ? shown : has ? said ?? "chosen" : prompt}`}
        aria-describedby={describedBy} aria-invalid={invalid || undefined} onClick={() => setOpen(true)}>
        {has && icon}<span className="kcw-pick-t">{has ? shown : prompt}</span><Icon name="chevronDown" size={14} sw={1.75} />
      </button>
      <Picker open={open} anchorRef={ref} onClose={() => setOpen(false)} label={label} placeholder={placeholder} options={options} onPick={onPick} multi={multi} empty={empty} />
    </>
  );
}
