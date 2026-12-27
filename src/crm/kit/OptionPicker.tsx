/* ============================================================
   KANBO CRM KIT: choosing options of a select or a status, and (with full
   access) keeping them: create from what you typed, rename, recolour, drag or
   ⌥↑↓ to reorder, archive. Changes to options are the model's, so everyone
   gets them; the choice itself goes back through onChange.
   ============================================================ */
import { useEffect, useId, useMemo, useRef, useState, type RefObject } from "react";
import { slugify } from "../../../supabase/functions/_shared/crm/values";
import { OPTION_COLORS, type AttrOption, type Attribute } from "../../../supabase/functions/_shared/crm/types";
import { useCrm } from "../data/store";
import { Icon } from "../../components/primitives/Icon";
import { Pop, fold, plural, useEscape, useRowDrag } from "./base";
import { OptionPill } from "./atoms";
import { ColorPicker } from "./pickers";
import { PickList, type PickItem } from "./PickList";

export interface OptionPickBodyProps { attr: Attribute; multi?: boolean; value: string[]; onChange(ids: string[]): void; onDone(): void; onTab?(shift: boolean): void; inputRef?: RefObject<HTMLInputElement>; initialQuery?: string; /** choose only (filters) */ fixed?: boolean }

export function OptionPickBody({ attr: given, multi, value, onChange, onDone, onTab, inputRef, initialQuery = "", fixed }: OptionPickBodyProps) {
  const crm = useCrm();
  const attr = crm.attr(given.id) ?? given;
  const src = attr.listId ? { listId: attr.listId } : { objectId: attr.objectId ?? "" };
  const manage = !fixed && crm.level(src) >= 3;
  const saved = useMemo(() => attr.config.options ?? [], [attr]);
  const [draft, setDraft] = useState<AttrOption[] | null>(null);      // shown until the model has caught up
  useEffect(() => { setDraft(null); }, [saved]);
  const options = draft ?? saved;
  const [q, setQ] = useState(initialQuery);
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const own = useRef<HTMLInputElement>(null), field = inputRef ?? own;

  const keep = async (next: AttrOption[]): Promise<boolean> => {
    setDraft(next); setBusy(true);
    try { await crm.act.model((b) => b.saveAttribute({ id: attr.id, config: { ...(crm.attr(attr.id) ?? attr).config, options: next } })); return true; }
    catch { setDraft(null); return false; /* the store has said why */ }
    finally { setBusy(false); }
  };
  const live = options.filter((o) => !o.archived || value.includes(o.id));
  const typed = q.trim();
  const exact = options.find((o) => fold(o.title) === fold(typed));
  const items = useMemo<PickItem[]>(() => [
    ...live.map((o) => ({ id: o.id, label: o.title, on: value.includes(o.id), content: <OptionPill option={o} dot={attr.type === "status"} /> })),
    ...(manage && typed && !exact ? [{ id: "$new", always: true, label: `Create “${typed}”`, disabled: busy, lead: <Icon name="plus" size={16} sw={1.75} />, content: <span className="kck-newopt">Create <OptionPill option={{ title: typed, color: nextColor(options) }} dot={attr.type === "status"} /></span> }] : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
  ], [options, value, manage, typed, busy, attr.type]);

  const toggle = (id: string) => {
    if (multi) onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id]);
    else { if (value[0] !== id) onChange([id]); onDone(); }
  };
  const create = async () => {
    const id = slugify(typed, options.map((o) => o.id)) || `option-${options.length + 1}`;
    const next: AttrOption = { id, title: typed, color: nextColor(options), ...(attr.type === "status" ? { outcome: "open" as const } : {}) };
    if (await keep([...options, next])) { setQ(""); toggle(next.id); field.current?.focus({ preventScroll: true }); }
  };
  const reorder = (from: string, to: string): AttrOption[] => {
    const a = options.findIndex((o) => o.id === from), b = options.findIndex((o) => o.id === to);
    if (a < 0 || b < 0 || a === b) return options;
    const next = [...options]; next.splice(b, 0, next.splice(a, 1)[0]);
    return next;
  };

  const { dragging, grip } = useRowDrag({
    row: ".kck-line", count: live.length,
    onMove: (from, to) => { if (live[from] && live[to]) setDraft(reorder(live[from].id, live[to].id)); },
    onDrop: (kept) => { if (!kept) setDraft(null); else if (draft) void keep(draft); },
  });

  const edited = editing ? options.find((o) => o.id === editing) : undefined;
  if (edited) {
    return (
      <OptionForm option={edited} status={attr.type === "status"} busy={busy} taken={options.filter((o) => o.id !== edited.id).map((o) => fold(o.title))}
        onBack={() => setEditing(null)}
        onSave={(o) => { setEditing(null); void keep(options.map((x) => x.id === o.id ? o : x)); }} />
    );
  }
  return (
    <PickList
      label={`${attr.title} options`} placeholder={manage ? "Find or create an option" : "Find an option"} items={items} query={q} onQuery={setQ} ownFilter multi={multi} inputRef={field}
      startAt={!multi ? value[0] : undefined}
      onPick={(i) => { if (i.id === "$new") void create(); else toggle(i.id); }} onSubmit={onDone}
      onTab={(shift, i) => { if (i && i.id !== "$new" && !value.includes(i.id)) { if (multi) onChange([...value, i.id]); else onChange([i.id]); } if (onTab) onTab(shift); else onDone(); }}
      onKey={(e) => { if (e.key === "Backspace" && !q && multi && value.length) { e.preventDefault(); onChange(value.slice(0, -1)); } }}
      onMove={manage && !typed ? (a, b) => void keep(reorder(a, b)) : undefined}
      empty={options.length ? `No option matches “${typed}”` : manage ? "No options yet. Type one to create it." : "No options yet. Someone with full access can add them."}
      trailing={manage ? (i) => i.id === "$new" ? null : (
        <span className="kck-opt-tools" data-dragging={(dragging !== null && live[dragging]?.id === i.id) || undefined}>
          <button type="button" tabIndex={-1} className="kck-tool" aria-label={`Edit ${i.label}`} onMouseDown={(e) => e.preventDefault()} onClick={() => setEditing(i.id)}><Icon name="pen" size={14} sw={1.75} /></button>
          {!typed && <span className="kck-tool kck-grip" aria-hidden="true" title="Drag to reorder (⌥↑↓)" {...grip(live.findIndex((o) => o.id === i.id))}><svg width="10" height="14" viewBox="0 0 10 14"><path d="M3 3h.01M7 3h.01M3 7h.01M7 7h.01M3 11h.01M7 11h.01" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg></span>}
        </span>
      ) : undefined}
      footer={value.length && (multi || !attr.required) ? <><span>{multi && value.length > 1 ? plural(value.length, "option") : ""}</span><button type="button" className="kck-link" onClick={() => { onChange([]); if (!multi) onDone(); }}>{multi ? "Clear all" : "Clear"}</button></> : undefined}
    />
  );
}
/** The next colour nobody has yet, so a new option stands out; round again when all are taken. */
export function nextColor(options: AttrOption[]): AttrOption["color"] {
  const used = new Map(OPTION_COLORS.map((c) => [c, options.filter((o) => o.color === c && !o.archived).length]));
  const order = [...OPTION_COLORS.slice(1), OPTION_COLORS[0]];
  return order.reduce((best, c) => (used.get(c)! < used.get(best)! ? c : best), order[0]);
}

function OptionForm({ option, status, taken, busy, onSave, onBack }: { option: AttrOption; status: boolean; taken: string[]; busy: boolean; onSave(o: AttrOption): void; onBack(): void }) {
  const [title, setTitle] = useState(option.title);
  const [color, setColor] = useState(option.color);
  const [days, setDays] = useState(option.targetDays ? String(option.targetDays) : "");
  const [celebrate, setCelebrate] = useState(!!option.celebrate);
  const box = useRef<HTMLFormElement>(null), name = useRef<HTMLInputElement>(null), errId = useId();
  useEffect(() => { name.current?.focus({ preventScroll: true }); name.current?.select(); }, []);
  const settled = useRef(false);        // saved, archived, or dropped with Escape
  useEscape(box, () => { settled.current = true; onBack(); });
  const clash = taken.includes(fold(title.trim()));
  const made = (more: Partial<AttrOption> = {}): AttrOption => {
    const n = Number(days);
    return { ...option, title: title.trim() || option.title, color, ...(status ? { targetDays: days.trim() && Number.isFinite(n) && n > 0 ? Math.round(n) : null, celebrate } : {}), ...more };
  };
  const save = (o: AttrOption) => { settled.current = true; onSave(o); };
  // going back or clicking away keeps what was changed, as everywhere else in a picker
  const leaving = useRef(() => {});
  leaving.current = () => {
    const o = made();
    if (settled.current || clash || !title.trim()) return;
    if (o.title !== option.title || o.color !== option.color || (status && ((o.targetDays ?? null) !== (option.targetDays ?? null) || !!o.celebrate !== !!option.celebrate))) save(o);
  };
  useEffect(() => () => leaving.current(), []);
  return (
    <form ref={box} className="kck-optform" onSubmit={(e) => { e.preventDefault(); if (!clash && title.trim()) save(made()); }}>
      <button type="button" className="kck-crumb" onClick={onBack}><Icon name="chevronLeft" size={14} sw={1.75} /><span>Edit option</span></button>
      <div className="kck-optform-in">
        <input ref={name} className="kfield" value={title} onChange={(e) => setTitle(e.target.value)} aria-label="Option name" aria-invalid={clash || undefined} aria-describedby={clash ? errId : undefined} />
        {clash && <div id={errId} className="kck-err" role="alert">There's already an option with that name.</div>}
        <ColorPicker value={color} onChange={setColor} size="sm" />
        {status && (
          <div className="kck-optform-row">
            <label>Target <input className="kfield" data-size="sm" inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value.replace(/\D/g, "").slice(0, 4))} aria-label="Target days in this stage" placeholder="none" /> days</label>
            <label><input type="checkbox" checked={celebrate} onChange={(e) => setCelebrate(e.target.checked)} /> Celebrate</label>
          </div>
        )}
        <div className="kck-optform-foot">
          <button type="button" className="kck-link kck-link-quiet" disabled={busy} onClick={() => save(made({ archived: !option.archived }))}>{option.archived ? "Restore" : "Archive"}</button>
          <button type="submit" className="kbtn" data-variant="primary" data-size="sm" disabled={busy || clash || !title.trim()}><span className="kbtn-label">Save</span></button>
        </div>
      </div>
    </form>
  );
}

export interface OptionPickerProps { attr: Attribute; multi?: boolean; value: string[]; onChange(ids: string[]): void; anchorRef: RefObject<HTMLElement>; open: boolean; onClose(): void; fixed?: boolean }
export function OptionPicker({ attr, multi, value, onChange, anchorRef, open, onClose, fixed }: OptionPickerProps) {
  const field = useRef<HTMLInputElement>(null);
  return (
    <Pop open={open} anchorRef={anchorRef} onClose={onClose} label={attr.title} initialFocus={field} fitAnchor minWidth={240} width="min(280px, calc(100vw - 16px))">
      {open && <OptionPickBody attr={attr} multi={multi} value={value} onChange={onChange} onDone={onClose} inputRef={field} fixed={fixed} />}
    </Pop>
  );
}
