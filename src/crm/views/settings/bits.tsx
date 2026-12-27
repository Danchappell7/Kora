/* Small pieces the settings, list and import screens share: a labelled field, a settings block, a list you can put in order. */
import { useCallback, useId, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import type { Access, Attribute, AttrType, Id, Level, Member } from "../../../../supabase/functions/_shared/crm/types";
import { Button, Icon } from "../../../components/primitives";
import type { Crm, Src } from "../../contracts";
import type { CrmBackend } from "../../data/backend";
import { useCrm } from "../../data/store";
import "./settings.css";

/** A label over its control, with a hint or what's wrong below. The control gets the id and descriptions. */
export function Field({ label, hint, error, optional, children, wide }: { label: string; hint?: ReactNode; error?: string | null; optional?: boolean; wide?: boolean; children: (p: { id: string; "aria-describedby"?: string; "aria-invalid"?: true }) => ReactNode }) {
  const id = useId();
  const note = error || hint;
  return (
    <div className="kcx-field" data-wide={wide || undefined}>
      <label htmlFor={id} className="kcx-label">{label}{optional && <span className="kcx-optional"> (optional)</span>}</label>
      {children({ id, ...(note ? { "aria-describedby": `${id}-n` } : {}), ...(error ? { "aria-invalid": true as const } : {}) })}
      {note && <p id={`${id}-n`} className={error ? "kcx-error" : "kcx-hint"} role={error ? "alert" : undefined}>{note}</p>}
    </div>
  );
}

/** One part of a settings page. */
export function Block({ title, body, action, children, id }: { title?: string; body?: ReactNode; action?: ReactNode; children?: ReactNode; id?: string }) {
  const h = useId();
  return (
    <section className="kcx-block" aria-labelledby={title ? h : undefined} id={id}>
      {(title || action || body) && (
        <div className="kcx-block-head">
          <div className="kcx-block-text">{title && <h2 id={h} className="kcx-h2">{title}</h2>}{body && <p className="kcx-body">{body}</p>}</div>
          {action && <div className="kcx-block-action">{action}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

/** One of a few, each explained. */
export function Choices<T extends string>({ label, value, onChange, options, disabled }: { label: string; value: T; onChange(v: T): void; disabled?: boolean; options: { value: T; title: string; body?: ReactNode; disabled?: boolean }[] }) {
  const name = useId();
  return (
    <fieldset className="kcx-choices" disabled={disabled}>
      <legend className="kcx-label">{label}</legend>
      {options.map((o) => (
        <label key={o.value} className="kcx-choice" data-on={o.value === value || undefined} data-disabled={o.disabled || undefined}>
          <input type="radio" name={name} value={o.value} checked={o.value === value} disabled={o.disabled} onChange={() => onChange(o.value)} />
          <span><span className="kcx-choice-title">{o.title}</span>{o.body && <span className="kcx-choice-body">{o.body}</span>}</span>
        </label>
      ))}
    </fieldset>
  );
}

export function Check({ checked, onChange, children, disabled }: { checked: boolean; onChange(v: boolean): void; children: ReactNode; disabled?: boolean }) {
  return <label className="kcx-check" data-disabled={disabled || undefined}><input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} /><span>{children}</span></label>;
}

/** An on and off switch with its name in the label only (its row says what it is). */
export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange(v: boolean): void; label: string; disabled?: boolean }) {
  return <button type="button" role="switch" className="kcx-switch" aria-checked={checked} aria-label={label} disabled={disabled} onClick={() => onChange(!checked)}><span /></button>;
}

export function Note({ tone = "info", children }: { tone?: "info" | "warn" | "error"; children: ReactNode }) {
  return <div className="kcx-note" data-tone={tone} role={tone === "error" ? "alert" : undefined}>{tone !== "info" && <Icon name="alert" size={14} sw={1.75} />}<div>{children}</div></div>;
}

/** Escape from a field closes the dialog at once, rather than only leaving the field. For dialogs that ask first, or while there's nothing to lose. */
export const escapeTo = (close: () => void, on = true) => (e: KeyboardEvent<HTMLElement>): void => {
  if (e.key !== "Escape" || !on || e.defaultPrevented || e.nativeEvent.isComposing || !(e.target instanceof Node) || !e.currentTarget.contains(e.target) || document.querySelector("[data-kpop]")) return;
  e.preventDefault(); e.stopPropagation();
  close();
};

/** Runs a change to the model. True when it saved; the store has already said why when it didn't. */
export function useSave(): [boolean, <T>(fn: (b: CrmBackend) => Promise<T>) => Promise<T | undefined>] {
  const crm = useCrm();
  const act = useRef(crm.act);
  act.current = crm.act;
  const [busy, setBusy] = useState(0);
  const save = useCallback(async <T,>(fn: (b: CrmBackend) => Promise<T>): Promise<T | undefined> => {
    setBusy((n) => n + 1);
    try { return await act.current.model(fn); } catch { return undefined; } finally { setBusy((n) => n - 1); }
  }, []);
  return [busy > 0, save];
}

/** A setting changed in place, over and over: each change shows at once and they save one after the other, the latest winning. When one can't be saved, what's saved shows again. */
export function useInPlace<T>(saved: T, send: (v: T) => Promise<unknown>): [T, (v: T) => void, boolean] {
  const [draft, setDraft] = useState<{ v: T } | null>(null);
  const line = useRef<{ busy: boolean; next: { v: T } | null }>({ busy: false, next: null });
  const go = useRef(send);
  go.current = send;
  const put = useCallback((v: T) => {
    const l = line.current;
    setDraft({ v }); l.next = { v };
    if (l.busy) return;
    l.busy = true;
    void (async () => {
      while (l.next) { const { v: x } = l.next; l.next = null; try { await go.current(x); } catch { l.next = null; } }
      l.busy = false; setDraft(null);
    })();
  }, []);
  return [draft ? draft.v : saved, put, !!draft];
}

/** Words that save with a button, with how much room is left once it matters. */
export function LongText({ label, hint, saved, max, rows = 4, placeholder, disabled, onSave }: { label: string; hint?: ReactNode; saved: string; max: number; rows?: number; placeholder?: string; disabled?: boolean; onSave(text: string): Promise<boolean> }) {
  const [text, setText] = useState(saved), [busy, setBusy] = useState(false);
  const was = useRef(saved);
  // saved somewhere else meanwhile: show that, unless there's something here to lose
  if (was.current !== saved) { if (text.trim() === was.current.trim()) setText(saved); was.current = saved; }
  const dirty = text.trim() !== saved.trim(), left = max - text.length;
  const put = async () => { setBusy(true); try { await onSave(text.trim()); } finally { setBusy(false); } };
  return (
    <form className="kcx-form" onSubmit={(e) => { e.preventDefault(); if (dirty && !busy) void put(); }}>
      <Field label={label} hint={hint}>{(p) => <textarea {...p} className="kfield" rows={rows} maxLength={max} disabled={disabled} placeholder={placeholder} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && dirty && !busy) { e.preventDefault(); void put(); } }} />}</Field>
      {!disabled && (dirty || left < max / 10) && (
        <div className="kcx-acts">
          {dirty && <><Button type="submit" size="sm" variant="primary" loading={busy}>Save</Button><Button size="sm" variant="ghost" disabled={busy} onClick={() => setText(saved)}>Undo</Button></>}
          {left < max / 10 && <span className="kcx-hint">{left > 0 ? `${nf(left)} characters left` : "That's all it can hold"}</span>}
        </div>
      )}
    </form>
  );
}

/* ------------------------------------------------------------ putting things in order */

export interface SortHandle { onPointerDown(e: ReactPointerEvent<HTMLButtonElement>): void; onKeyDown(e: KeyboardEvent<HTMLButtonElement>): void; "aria-label": string; title: string; className: string; type: "button"; disabled?: boolean }

/** A list put in order by dragging its handles (mouse, pen, finger) or with the handle's up and down keys. */
export function SortList<T>({ items, keyOf, nameOf, onMove, children, label, className, disabled }: {
  items: readonly T[]; keyOf(t: T): string; nameOf(t: T): string; onMove(from: number, to: number): void;
  children(t: T, handle: SortHandle, i: number): ReactNode; label: string; className?: string; disabled?: boolean;
}) {
  const root = useRef<HTMLUListElement>(null);
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null);
  const [said, setSaid] = useState("");
  const handles = useRef(new Map<string, HTMLButtonElement>());

  const start = (from: number) => (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0 || disabled) return;
    const el = root.current;
    if (!el) return;
    e.preventDefault();
    e.currentTarget.focus();
    const rects = Array.from(el.children).map((c) => c.getBoundingClientRect());
    const top0 = el.getBoundingClientRect().top;
    let to = from, moved = false;
    const y0 = e.clientY;
    const move = (ev: PointerEvent) => {
      if (!moved && Math.abs(ev.clientY - y0) < 4) return;
      moved = true;
      const shift = el.getBoundingClientRect().top - top0;       // the page may scroll under the drag
      let i = 0;
      while (i < rects.length && ev.clientY > rects[i].top + shift + rects[i].height / 2) i++;
      to = i > from ? i - 1 : i;
      setDrag({ from, to });
      const scroller = scrollerOf(el);
      if (scroller) { const r = scroller.getBoundingClientRect(); if (ev.clientY > r.bottom - 32) scroller.scrollTop += 8; else if (ev.clientY < r.top + 32) scroller.scrollTop -= 8; }
    };
    const end = (keep: boolean) => {
      window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", cancel); window.removeEventListener("keydown", key, true);
      setDrag(null);
      if (keep && moved && to !== from) onMove(from, to);
    };
    const up = () => end(true), cancel = () => end(false);
    const key = (ev: globalThis.KeyboardEvent) => { if (ev.key === "Escape") { ev.preventDefault(); ev.stopImmediatePropagation(); end(false); } };
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", up); window.addEventListener("pointercancel", cancel); window.addEventListener("keydown", key, true);
  };
  const keys = (i: number) => (e: KeyboardEvent<HTMLButtonElement>) => {
    const to = e.key === "ArrowUp" ? i - 1 : e.key === "ArrowDown" ? i + 1 : -1;
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault(); e.stopPropagation();
    if (to < 0 || to >= items.length || disabled) return;
    const k = keyOf(items[i]);
    onMove(i, to);
    setSaid(`${nameOf(items[i])} is now ${to + 1} of ${items.length}`);
    requestAnimationFrame(() => handles.current.get(k)?.focus());
  };
  const edge = drag ? (drag.to > drag.from ? { i: drag.to, side: "after" } : { i: drag.to, side: "before" }) : null;
  return (
    <>
      <ul ref={root} className={`kcx-sort ${className ?? ""}`} aria-label={label} data-dragging={drag ? "" : undefined}
        onFocusCapture={(e) => { const li = (e.target as HTMLElement).closest<HTMLElement>("[data-sort]"); const b = li?.querySelector<HTMLButtonElement>(".kcx-grip"); if (li && b) handles.current.set(li.dataset.sort!, b); }}>
        {items.map((t, i) => (
          <li key={keyOf(t)} data-sort={keyOf(t)} data-lifted={drag?.from === i || undefined} data-drop={drag && edge && edge.i === i && drag.to !== drag.from ? edge.side : undefined}
            ref={(li) => { const b = li?.querySelector<HTMLButtonElement>(".kcx-grip"); if (b) handles.current.set(keyOf(t), b); }}>
            {children(t, { onPointerDown: start(i), onKeyDown: keys(i), "aria-label": `Move ${nameOf(t)}. ${i + 1} of ${items.length}. Use the up and down keys.`, title: "Drag to reorder", className: "kcx-grip", type: "button", disabled }, i)}
          </li>
        ))}
      </ul>
      <span className="sr-only" aria-live="polite">{said}</span>
    </>
  );
}
function scrollerOf(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) if (p.scrollHeight > p.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(p).overflowY)) return p;
  return null;
}
export function Grip(props: SortHandle) {
  return <button {...props}><svg width="10" height="14" viewBox="0 0 10 14" aria-hidden="true"><g fill="currentColor"><circle cx="2.5" cy="2.5" r="1.2" /><circle cx="7.5" cy="2.5" r="1.2" /><circle cx="2.5" cy="7" r="1.2" /><circle cx="7.5" cy="7" r="1.2" /><circle cx="2.5" cy="11.5" r="1.2" /><circle cx="7.5" cy="11.5" r="1.2" /></g></svg></button>;
}
export function moved<T>(list: readonly T[], from: number, to: number): T[] {
  const out = [...list];
  const [x] = out.splice(from, 1);
  out.splice(to, 0, x);
  return out;
}

/* ---------------------------------------------------------------------- words */

export const TYPE_LABEL: Record<AttrType, string> = {
  text: "Text", number: "Number", currency: "Currency", checkbox: "Checkbox", date: "Date", timestamp: "Date and time", rating: "Rating", select: "Select", status: "Status",
  name: "Name", email: "Email address", phone: "Phone number", domain: "Domain", url: "Link", location: "Location", user: "Teammate", record: "Relationship", formula: "Formula", interaction: "Interaction", strength: "Connection",
};
export const typeLabel = (a: Pick<Attribute, "type" | "multi" | "config">): string =>
  a.config.ai ? `${TYPE_LABEL[a.type]}, filled by AI` : a.type === "select" && a.multi ? "Multi-select" : a.type === "number" && a.config.percent ? "Percentage" : TYPE_LABEL[a.type];

const LEVEL_WORDS: Record<Level, string> = { 0: "can't see it", 1: "can view it", 2: "can edit", 3: "has full access" };
const names = (list: string[]): string => (list.length <= 2 ? list.join(" and ") : `${list.slice(0, 2).join(", ")} and ${list.length - 2} more`);
/** "Everyone can edit. Priya has full access. Admins always have full access." */
export function describeAccess(access: Access, members: readonly Member[], opts: { admins?: boolean } = {}): string {
  const team = members.filter((m) => m.role === "member");
  const every = access.workspace === 0 ? "Only admins and the people below can see it" : `Everyone ${access.workspace === 1 ? "can view it" : access.workspace === 2 ? "can edit" : "has full access"}`;
  const wider = new Map<Level, string[]>();
  for (const m of team) { const l = access.members[m.id]; if (l !== undefined && l > access.workspace) (wider.get(l) ?? wider.set(l, []).get(l)!).push(m.name.split(" ")[0]); }
  if (access.workspace === 0 && !wider.size) return "Only admins can see it.";
  const more = [...wider].sort((a, b) => b[0] - a[0]).map(([l, who]) => `${names(who)} ${who.length > 1 ? LEVEL_WORDS[l].replace("has", "have") : LEVEL_WORDS[l]}`);
  return [every, ...more].join(". ") + "." + (opts.admins ? " Admins always have full access." : "");
}
/** What one person can do, and why. */
export function levelOf(access: Access, m: Member): { level: Level; why: string } {
  if (m.role === "owner" || m.role === "admin") return { level: 3, why: `${m.role === "owner" ? "Owner" : "Admin"} of the workspace` };
  if (m.role === "guest") return { level: 0, why: "Guests don't see the CRM" };
  const own = access.members[m.id] ?? 0;
  return own > access.workspace ? { level: own as Level, why: "Given to them here" } : { level: access.workspace, why: "Same as everyone" };
}

export const srcKey = (s: Src): Id => (s.listId ?? s.objectId) as Id;
export const objectOfSrc = (crm: Crm, s: Src) => crm.object(s.objectId ?? crm.list(s.listId!)?.objectId ?? "");
export const nf = (n: number): string => n.toLocaleString("en-GB");
export const count = (n: number, one: string, many = `${one}s`): string => `${nf(n)} ${n === 1 ? one : many}`;
/** "people" inside a sentence, but "VIP guests" keeps its capitals */
export const lower = (t: string): string => (/^[A-Z][a-z]/.test(t) ? t.charAt(0).toLowerCase() + t.slice(1) : t);
export const an = (t: string): string => `${/^[aeiou]/i.test(t) ? "an" : "a"} ${t}`;
