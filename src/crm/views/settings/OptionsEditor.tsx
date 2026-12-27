/* The options of a select or a status: add, name, colour, order, archive, merge; for a status also what each stage means, its target and confetti. */
import { useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent } from "react";
import type { AttrOption, Attribute, Id, OptionColor, Row } from "../../../../supabase/functions/_shared/crm/types";
import { OPTION_COLORS } from "../../../../supabase/functions/_shared/crm/types";
import { Button, Icon, IconButton } from "../../../components/primitives";
import { Popover } from "../../../components/primitives/Popover";
import type { MenuItem } from "../../contracts";
import { ColorPicker, Menu, OptionPill } from "../../kit";
import { Grip, SortList, count, moved } from "./bits";
import { outcomeOf } from "./attributeModel";

/** A new stage called "Sold" or "Lost" means what it says, until someone says otherwise. */
const renamed = (o: AttrOption, title: string, status: boolean, isFresh: boolean): Partial<AttrOption> => {
  if (!status || !isFresh || (o.outcome ?? "open") !== outcomeOf(o.title)) return { title };
  const outcome = outcomeOf(title);
  if (outcome === (o.outcome ?? "open")) return { title };
  return { title, outcome, ...(outcome === "won" ? { color: "green" as const } : outcome === "lost" ? { color: "red" as const } : {}) };
};

export const newOptionId = (title: string, taken: Iterable<string>): string => {
  const used = new Set(taken);
  const base = title.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "option";
  if (!used.has(base)) return base;
  for (let n = 2; ; n++) if (!used.has(`${base}-${n}`)) return `${base}-${n}`;
};
/** Options as they're saved: no blank ones, and ids that say what they are. `fresh` are the ones made in this sitting. */
export function finishOptions(options: readonly AttrOption[], fresh: ReadonlySet<string>): AttrOption[] {
  const used = new Set(options.filter((o) => !fresh.has(o.id)).map((o) => o.id));
  return options.filter((o) => o.title.trim()).map((o) => {
    if (!fresh.has(o.id)) return { ...o, title: o.title.trim() };
    const id = newOptionId(o.title, used);
    used.add(id);
    return { ...o, id, title: o.title.trim() };
  });
}
export function optionProblems(options: readonly AttrOption[], status: boolean): string | null {
  const live = options.filter((o) => !o.archived && o.title.trim());
  if (!live.length) return status ? "Add at least one stage." : "Add at least one option.";
  const seen = new Set<string>();
  for (const o of live) { const t = o.title.trim().toLowerCase(); if (seen.has(t)) return `“${o.title.trim()}” is there twice. Give each one its own name.`; seen.add(t); }
  return null;
}
/** How many rows hold each option. */
export function optionUse(rows: readonly Row[], attr: Pick<Attribute, "id" | "listId">): Map<string, number> {
  const m = new Map<string, number>();
  for (const r of rows) {
    const v = attr.listId ? r.entry?.values[attr.id] : r.record.values[attr.id];
    for (const id of Array.isArray(v) ? v : typeof v === "string" ? [v] : []) m.set(id, (m.get(id) ?? 0) + 1);
  }
  return m;
}

export interface OptionsEditorProps {
  options: AttrOption[]; onChange(o: AttrOption[]): void;
  status: boolean;
  /** options made in this sitting (never saved): they can simply be deleted */
  fresh: ReadonlySet<string>; onFresh(id: string): void;
  /** saved attributes: how many records hold each option; null while counting */
  use?: Map<string, number> | null;
  noun: { one: string; many: string };
  /** moves every record from one option to another and drops the first; saved options only */
  onMerge?(from: AttrOption, into: AttrOption): void;
  /** a status needs one, and lists can't lose their meaning */
  busy?: boolean;
}

const OUTCOMES: { value: NonNullable<AttrOption["outcome"]>; label: string }[] = [{ value: "open", label: "Open" }, { value: "won", label: "Won" }, { value: "lost", label: "Lost" }];

export function OptionsEditor({ options, onChange, status, fresh, onFresh, use, noun, onMerge, busy }: OptionsEditorProps) {
  const live = options.filter((o) => !o.archived), archived = options.filter((o) => o.archived);
  const [showArchived, setShowArchived] = useState(false);
  const inputs = useRef(new Map<string, HTMLInputElement>());
  const what = status ? "stage" : "option";
  // at once, so a fast typist's next letter lands in the new row; a frame later only if it isn't there yet
  const focus = (id: string) => queueMicrotask(() => { const el = inputs.current.get(id); if (el) el.focus(); else requestAnimationFrame(() => inputs.current.get(id)?.focus()); });

  const put = (next: AttrOption[]) => onChange([...next, ...archived]);
  const patch = (id: string, p: Partial<AttrOption>) => onChange(options.map((o) => (o.id === id ? { ...o, ...p } : o)));
  const blank = (color?: OptionColor): AttrOption => {
    const id = `tmp-${Math.random().toString(36).slice(2, 10)}`;
    onFresh(id);
    const usedColors = new Set(live.map((o) => o.color));
    return { id, title: "", color: color ?? OPTION_COLORS.find((c) => !usedColors.has(c)) ?? OPTION_COLORS[live.length % OPTION_COLORS.length], ...(status ? { outcome: "open" as const } : {}) };
  };
  const add = (after?: string) => {
    const o = blank();
    const i = after ? live.findIndex((x) => x.id === after) + 1 : live.length;
    put([...live.slice(0, i), o, ...live.slice(i)]);
    focus(o.id);
  };
  const onKey = (o: AttrOption, i: number) => (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" && !e.metaKey && !e.ctrlKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (o.title.trim()) add(o.id); }
    else if (e.key === "Backspace" && !o.title && fresh.has(o.id) && live.length > 1) { e.preventDefault(); put(live.filter((x) => x.id !== o.id)); focus(live[Math.max(0, i - 1)].id === o.id ? live[1].id : live[Math.max(0, i - 1)].id); }
    else if (e.key === "ArrowDown" && !e.altKey && live[i + 1]) { e.preventDefault(); focus(live[i + 1].id); }
    else if (e.key === "ArrowUp" && !e.altKey && live[i - 1]) { e.preventDefault(); focus(live[i - 1].id); }
  };
  // a column copied from a spreadsheet becomes one option per line
  const onPaste = (o: AttrOption, i: number) => (e: ClipboardEvent<HTMLInputElement>) => {
    const lines = e.clipboardData.getData("text").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.length < 2) return;
    e.preventDefault();
    const have = new Set(live.map((x) => x.title.trim().toLowerCase()));
    const list = [...live];
    let at = i;
    for (const l of lines) {
      if (have.has(l.toLowerCase())) continue;
      have.add(l.toLowerCase());
      if (at === i && !o.title) { list[i] = { ...o, ...renamed(o, l.slice(0, 200), status, fresh.has(o.id)) }; at = i + 1; continue; }
      const n = blank(OPTION_COLORS[list.length % OPTION_COLORS.length]);
      list.splice(at === i ? ++at : at, 0, { ...n, ...renamed(n, l.slice(0, 200), status, true) });
      at++;
    }
    put(list);
  };

  return (
    <div className="kcx-options" data-status={status || undefined}>
      {status && live.length > 0 && <div className="kcx-opt-cols" aria-hidden="true"><span>Stage</span><span>Means</span><span title="Days a record should spend here before it's flagged">Target days</span></div>}
      <SortList items={live} keyOf={(o) => o.id} nameOf={(o) => o.title || `New ${what}`} label={status ? "Stages" : "Options"} onMove={(a, b) => put(moved(live, a, b))}>
        {(o, handle, i) => (
          <OptionRow option={o} status={status} handle={<Grip {...handle} />} used={use?.get(o.id) ?? 0} counting={use === null && !fresh.has(o.id)} isFresh={fresh.has(o.id)} noun={noun} what={what} busy={busy}
            others={live.filter((x) => x.id !== o.id && x.title.trim() && !fresh.has(x.id))}
            canRemove={live.length > 1 || !status}
            inputRef={(el) => { if (el) inputs.current.set(o.id, el); else inputs.current.delete(o.id); }}
            onKeyDown={onKey(o, i)} onPaste={onPaste(o, i)} onPatch={(p) => patch(o.id, p)}
            onDelete={() => { onChange(options.filter((x) => x.id !== o.id)); if (live[i + 1] ?? live[i - 1]) focus((live[i + 1] ?? live[i - 1]).id); }}
            onArchive={() => patch(o.id, { archived: true })} onMerge={onMerge ? (into) => onMerge(o, into) : undefined} />
        )}
      </SortList>
      <div className="kcx-opt-foot">
        <Button size="sm" variant="ghost" icon="plus" onClick={() => add()}>Add {what === "stage" ? "a stage" : "an option"}</Button>
        <span className="kcx-hint">Enter adds the next one. Paste a list to add them all. {/Mac|iP/.test(navigator.platform) ? "⌘" : "Ctrl"} and Enter saves.</span>
      </div>
      {archived.length > 0 && (
        <div className="kcx-opt-archived">
          <button type="button" className="kcx-disclose" aria-expanded={showArchived} onClick={() => setShowArchived((v) => !v)}><Icon name={showArchived ? "chevronDown" : "chevronRight"} size={14} />{count(archived.length, `archived ${what}`)}</button>
          {showArchived && (
            <ul className="kcx-plain">
              {archived.map((o) => (
                <li key={o.id} className="kcx-opt-gone">
                  <OptionPill option={{ ...o, archived: false }} dot={status} />
                  <span className="kcx-hint">{use?.get(o.id) ? `Still on ${count(use.get(o.id)!, noun.one, noun.many)}` : "Not in use"}</span>
                  <Button size="sm" variant="ghost" onClick={() => patch(o.id, { archived: false })}>Restore</Button>
                  {!use?.get(o.id) && use !== null && <IconButton size="sm" icon="trash" tone="danger" label={`Delete ${o.title}`} onClick={() => onChange(options.filter((x) => x.id !== o.id))} />}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

function OptionRow({ option: o, status, handle, used, counting, isFresh, noun, what, others, canRemove, busy, inputRef, onKeyDown, onPaste, onPatch, onDelete, onArchive, onMerge }: {
  option: AttrOption; status: boolean; handle: JSX.Element; used: number; counting: boolean; isFresh: boolean; noun: { one: string; many: string }; what: string; others: AttrOption[]; canRemove: boolean; busy?: boolean;
  inputRef(el: HTMLInputElement | null): void; onKeyDown(e: KeyboardEvent<HTMLInputElement>): void; onPaste(e: ClipboardEvent<HTMLInputElement>): void;
  onPatch(p: Partial<AttrOption>): void; onDelete(): void; onArchive(): void; onMerge?(into: AttrOption): void;
}) {
  const [colors, setColors] = useState(false), [menu, setMenu] = useState(false);
  const dot = useRef<HTMLButtonElement>(null), more = useRef<HTMLButtonElement>(null);
  const name = o.title.trim() || `this ${what}`;
  const items = useMemo<MenuItem[]>(() => [
    ...(status ? [{ id: "party", label: "Confetti when a record arrives", icon: "sparkles", checked: !!o.celebrate, onSelect: () => onPatch({ celebrate: !o.celebrate }) }] : []),
    ...(onMerge && !isFresh && others.length ? [{ id: "merge", label: "Merge into", icon: "layers", sub: others.map((x) => ({ id: x.id, label: x.title, onSelect: () => onMerge(x) })) }] : []),
    ...(!isFresh && canRemove ? [{ id: "archive", label: "Archive", icon: "archive", hint: used ? "Records keep it" : undefined, onSelect: onArchive }] : []),
    ...(canRemove ? [{ id: "delete", label: "Delete", icon: "trash", danger: true, divider: true, disabled: !isFresh && (used > 0 || counting), hint: !isFresh && used ? "In use" : undefined, onSelect: onDelete }] : []),
  ], [status, o.celebrate, isFresh, others, used, counting, canRemove, onMerge, onPatch, onArchive, onDelete]);
  return (
    <div className="kcx-opt">
      {handle}
      <button ref={dot} type="button" className="kcx-dot" aria-haspopup="dialog" aria-expanded={colors} aria-label={`Colour of ${name}: ${o.color}`} onClick={() => setColors(true)}><OptionPill option={{ title: "A", color: o.color }} /></button>
      <Popover open={colors} anchorRef={dot} onClose={() => setColors(false)} role="dialog" label={`Colour of ${name}`}>
        <div className="kcx-pop"><ColorPicker value={o.color} onChange={(c) => onPatch({ color: c })} /></div>
      </Popover>
      <input ref={inputRef} className="kfield kcx-opt-name" data-size="sm" value={o.title} maxLength={200} placeholder={status ? "Stage name" : "Option name"} aria-label={`${status ? "Stage" : "Option"} name`} onChange={(e) => onPatch(renamed(o, e.target.value, status, isFresh))} onKeyDown={onKeyDown} onPaste={onPaste} />
      {status && (
        <>
          <select className="kfield kcx-opt-outcome" data-size="sm" aria-label={`What ${name} means`} value={o.outcome ?? "open"} onChange={(e) => onPatch({ outcome: e.target.value as AttrOption["outcome"] })}>
            {OUTCOMES.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}
          </select>
          <input className="kfield kcx-opt-days" data-size="sm" inputMode="numeric" placeholder="None" aria-label={`Target days in ${name}`} value={o.targetDays ?? ""} onChange={(e) => { const n = parseInt(e.target.value.replace(/\D/g, ""), 10); onPatch({ targetDays: Number.isFinite(n) && n > 0 ? Math.min(n, 3650) : null }); }} />
        </>
      )}
      {!status && !isFresh && <span className="kcx-opt-use" title={used ? `On ${count(used, noun.one, noun.many)}` : "Not in use"}>{counting ? "…" : used || ""}</span>}
      {status && <span className="kcx-opt-party" {...(o.celebrate ? { title: "Confetti when a record arrives", role: "img", "aria-label": "Celebrated" } : {})}>{o.celebrate && <Icon name="sparkles" size={14} />}</span>}
      <IconButton ref={more} size="sm" icon="more" label={`More for ${name}`} disabled={busy || !items.length} onClick={() => setMenu(true)} />
      <Menu anchorRef={more} open={menu} onClose={() => setMenu(false)} items={items} align="end" label={`More for ${name}`} />
    </div>
  );
}
export const optionName = (o: AttrOption | undefined): string => o?.title ?? "";
export type { Id };
