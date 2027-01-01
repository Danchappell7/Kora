/* ============================================================
   KANBO CRM: small pieces the record's screens share. A failed list
   with Retry, a value shown outside its record, the records something
   is linked to, a person picker that looks like its value, and how
   wide the space is.
   ============================================================ */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import type { Attribute, ColumnRef, CrmEntry, CrmRecord, Id, Level, Row, Value } from "../../../../supabase/functions/_shared/crm/types";
import { resolve } from "../../../../supabase/functions/_shared/crm/filter";
import { isEmpty } from "../../../../supabase/functions/_shared/crm/values";
import { Button, EmptyState, Icon } from "../../../components/primitives";
import type { Crm } from "../../contracts";
import { useCrm } from "../../data/store";
import { MemberChip, MemberPicker, OptionPill, RecordChip, RecordPicker, ValueView } from "../../kit";
import type { Paged } from "./around";
import "./record.css";

export const cx = (...xs: (string | false | null | undefined)[]) => xs.filter(Boolean).join(" ");
export const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || "");
export const MOD_ENTER = isMac ? "⌘↵" : "Ctrl ↵";
export const isSend = (e: { key: string; metaKey: boolean; ctrlKey: boolean }) => e.key === "Enter" && (e.metaKey || e.ctrlKey);

/** A drawing pin: kept at the top of a list. (A star means a favourite, everywhere else.) */
export const Pin = () => <svg className="kcr-pin" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" role="img" aria-label="Pinned"><path d="M9 3h6l-1 7 4 4H6l4-4zM12 14v7" /></svg>;

export function Fail({ what, message, onRetry }: { what: string; message?: string | null; onRetry(): void }) {
  return <EmptyState size="sm" title={`${what} didn't load`} body={message ?? "Check your connection, then try again."} action={<Button size="sm" icon="refresh" onClick={onRetry}>Try again</Button>} />;
}

/** One of an attribute's values on its own (a past value, a value to pick between), drawn as the tables draw it. */
export function ShownValue({ attr, value, record, compact = true, onOpenRecord }: { attr: Attribute; value: Value | null | undefined; record: CrmRecord; compact?: boolean; onOpenRecord?(id: Id): void }) {
  const row = useMemo(() => {
    const values = { [attr.id]: value ?? null };
    if (!attr.listId) return { record: { ...record, values }, entry: null };
    const entry: CrmEntry = { id: "", workspaceId: record.workspaceId, listId: attr.listId, recordId: record.id, values, position: 0, createdAt: record.createdAt, createdBy: null, updatedAt: record.updatedAt };
    return { record, entry };
  }, [attr, value, record]);
  if (value === null || value === undefined) return <span className="kcr-none">Empty</span>;
  // a stage on its own, without how long the record has been in the one it's in now
  if (attr.type === "status") { const o = attr.config.options?.find((x) => x.id === value); return o ? <OptionPill option={o} dot /> : <span className="kcr-none">A deleted stage</span>; }
  return <ValueView col={{ attr: attr.id }} row={row} compact={compact} onOpenRecord={onOpenRecord} />;
}

/** A column's value for a record, as a table shows it, or that there's none. */
export function ColumnValue({ col, row, onOpenRecord }: { col: ColumnRef; row: Row; onOpenRecord?(id: Id): void }) {
  const crm = useCrm();
  if (isEmpty(resolve(row, col, crm.evalCtx()))) return <span className="kcr-none">None</span>;
  return <ValueView col={col} row={row} onOpenRecord={onOpenRecord} />;
}

export const canWrite = (l: Level) => l >= 2;
/** Every object a person can see, for pickers that take any record. */
export function useAnyObjects(): Id[] {
  const crm = useCrm();
  return useMemo(() => crm.objects.filter((o) => o.enabled && crm.level({ objectId: o.id }) > 0).map((o) => o.id), [crm]);
}

/** The records something is about, as chips, with "+" to change them. */
export function LinkedRecords({ ids, onChange, label = "Linked records", fixed, onOpen, placeholder = "Link a record", readOnly, max }: {
  ids: Id[]; onChange(ids: Id[]): void; label?: string; /** always linked: shown first, without a cross */ fixed?: Id[]; onOpen?(id: Id): void; placeholder?: string; readOnly?: boolean;
  /** show at most this many; the rest as "+n" */ max?: number;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  const objects = useAnyObjects();
  const shown = max ? ids.slice(0, max) : ids;
  return (
    <span className="kcr-links" role="group" aria-label={label}>
      {shown.map((id) => <RecordChip key={id} id={id} onOpen={onOpen} onRemove={readOnly || fixed?.includes(id) ? undefined : () => onChange(ids.filter((x) => x !== id))} />)}
      {shown.length < ids.length && <span className="kcr-more">+{ids.length - shown.length}</span>}
      {!readOnly && (
        <button ref={ref} type="button" className="kcr-add" aria-haspopup="dialog" aria-expanded={open} aria-label={placeholder} onClick={() => setOpen(true)}>
          <Icon name="plus" size={12} sw={2} />{!ids.length && <span>{placeholder}</span>}
        </button>
      )}
      <RecordPicker objectIds={objects} multi value={ids} anchorRef={ref} open={open} onClose={() => setOpen(false)}
        onChange={(next) => onChange([...(fixed ?? []).filter((f) => !next.includes(f)), ...next])} />
    </span>
  );
}

/** Who it's for: a button that shows the person and opens the picker. */
export function AssigneeButton({ id, onChange, readOnly, nameless, label = "Assignee" }: { id: Id | null; onChange(id: Id | null): void; readOnly?: boolean; nameless?: boolean; label?: string }) {
  const crm = useCrm();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  const name = crm.member(id)?.name;
  const face = id ? <MemberChip id={id} nameless={nameless} /> : <><Icon name="user" size={14} sw={1.75} />{!nameless && <span>Assign</span>}</>;
  if (readOnly) return id ? <MemberChip id={id} nameless={nameless} /> : <span className="kcr-none">Nobody</span>;
  return (
    <>
      <button ref={ref} type="button" className="kcr-pick" data-empty={!id || undefined} aria-haspopup="dialog" aria-expanded={open} aria-label={`${label}: ${name ?? "nobody"}`} title={name ?? label} onClick={() => setOpen(true)}>{face}</button>
      <MemberPicker value={id ? [id] : []} onChange={(ids) => { onChange(ids[ids.length - 1] ?? null); setOpen(false); }} anchorRef={ref} open={open} onClose={() => setOpen(false)} />
    </>
  );
}

/** Is there room for the wide layout? Measures the element itself, so it's right beside a sidebar or a panel.
 *  `hold`: where the two layouts put a field in two different places, the change waits until nobody's in one (turning a tablet
 *  round would take the half-written value with it). */
export function useRoom(ref: RefObject<HTMLElement>, min: number, hold = false): boolean {
  const [wide, setWide] = useState(true);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let first = true, later = 0;
    const read = () => {
      if (!el.clientWidth || (hold && !first && inField(el))) return;
      first = false; setWide(el.clientWidth >= min);
    };
    // (after the field has saved, and after the next one has the cursor)
    const left = () => { clearTimeout(later); later = window.setTimeout(read, 60); };
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    if (hold) document.addEventListener("focusout", left);
    return () => { ro.disconnect(); clearTimeout(later); document.removeEventListener("focusout", left); };
  }, [ref, min, hold]);
  return wide;
}
/** the cursor is in a field of this part of the page, or in a menu or picker opened from it */
function inField(el: HTMLElement): boolean {
  const at = document.activeElement;
  return !!at && (el.contains(at) ? at.matches("input, textarea, select, [contenteditable=true]") : !!at.closest("[data-kpop]"));
}

/** Calls back when it scrolls near: endless lists. A real button too, for keyboards and screen readers. */
export function MoreBelow({ busy, onMore, label = "Show older" }: { busy: boolean; onMore(): void; label?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const cb = useRef(onMore); cb.current = onMore;
  useEffect(() => {
    const el = ref.current;
    if (!el || busy || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) cb.current(); }, { rootMargin: "400px" });
    io.observe(el);
    return () => io.disconnect();
  }, [busy]);
  return <div ref={ref} className="kcr-morebelow"><Button size="sm" variant="ghost" loading={busy} onClick={onMore}>{busy ? "Loading…" : label}</Button></div>;
}

/** The end of a list that can go on for years: the next of it, for as long as there is any. One that comes in `pages` is read on until
 *  there are as many rows as were asked for (`shown`), so a press always shows more, or says why not. */
export function ShowMore({ what, rows, shown, pages: p, onShow }: { what: string; rows: number; shown: number; pages?: Paged<unknown>; onShow(): void }) {
  const short = !!p?.live && rows < shown && !p.done && !p.olderError, busy = p?.busy, more = p?.more;
  useEffect(() => { if (short && !busy) more?.(); }, [short, busy, more]);
  if (p?.olderError) return <Fail what={what} message={p.olderError} onRetry={p.retry} />;
  if (rows <= shown && (!p?.live || p.done)) return null;
  return <div className="kcr-morebelow"><Button size="sm" variant="ghost" loading={short} onClick={onShow}>{short ? "Loading…" : "Show more"}</Button></div>;
}

/** The people and companies one hop away, whose email and meetings belong to a record with no address of its own (a deal). */
export function relatedForComms(crm: Pick<Crm, "attrsOf">, record: CrmRecord): Id[] {
  const attrs = crm.attrsOf({ objectId: record.objectId });
  const own = attrs.some((a) => (a.type === "email" || a.type === "domain") && a.unique);
  if (own) return [record.id];
  const linked = attrs.filter((a) => a.type === "record").flatMap((a) => (Array.isArray(record.values[a.id]) ? (record.values[a.id] as string[]) : []));
  return [record.id, ...new Set(linked)].slice(0, 25);
}

export function Note({ children, tone, action }: { children: ReactNode; tone?: "warn"; action?: ReactNode }) {
  return <div className="kcr-hint" data-tone={tone} role="note"><Icon name={tone ? "alert" : "sparkles"} size={14} sw={1.75} /><span>{children}</span>{action}</div>;
}

/** Don't take "j", "k" and friends from someone typing. */
export const isTyping = (t: EventTarget | null): boolean => {
  const el = t as HTMLElement | null;
  return !!el?.closest?.("input, textarea, select, [contenteditable='true'], [role='dialog'], [role='listbox'], [role='menu']");
};
