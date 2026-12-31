/* ============================================================
   KANBO CRM tables and boards: what you can do with rows. The same list
   serves the bar at the foot (ticked rows), a row's own menu, and a
   card's: one place, so they never disagree.
   ============================================================ */
import { useCallback, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import { siteOrigin } from "../../../lib/native";
import type { Attribute, ColumnRef, CrmRecord, Id, Row, Value } from "../../../../supabase/functions/_shared/crm/types";
import { isEmpty } from "../../../../supabase/functions/_shared/crm/values";
import { useToast } from "../../../components/Toast";
import { Icon } from "../../../components/primitives/Icon";
import { Segmented } from "../../../components/primitives";
import { Button, IconButton, Sheet } from "../../../components/primitives/kit";
import type { IconName } from "../../../data/types";
import type { ColumnInfo, EvalCtx, MenuItem } from "../../contracts";
import { aiOff, aiShown } from "../../data/backend";
import { emailHere } from "../email/mayConnect";
import { Menu, ValueField, useConfirm } from "../../kit";
import { ColumnPickBody } from "../../kit/ColumnPicker";
import { crmPath } from "../../router";
import { useOverlays } from "../../shell/overlays";
import { useEnrich } from "../record/quickAdd";
import { barButtons, ontoRows } from "./beside";
import { CELLS_TOAST, applyPlan, type SaveTools } from "./cellActions";
import { editableAttr } from "./cellText";
import { bulkValue, planEdits, stored, type BulkMode } from "./edits";
import { STILL_LOADING, plural, recordIdsOf, type Collection } from "./useCollection";

const CONFIRM_FROM = 25;

export interface RowActions {
  /** for a menu: everything these rows can have done to them */
  menu(rows: Row[]): MenuItem[];
  edit(rows: Row[]): void; addToList(rows: Row[]): void; email(rows: Row[]): void; enrol(rows: Row[]): void; remove(rows: Row[]): void;
  canEdit: boolean; canDelete: boolean; canEmail: boolean; canEnrol: boolean;
  /** the dialog that's open, if one is */
  dialog: JSX.Element | null;
}

/** Why some were left when many are filled at once, in words. The first sentence says what was done. */
export type Filled = { done: number; failed: number; left?: number; why?: "allowance" | "time" | "busy" };
export function filledText(r: Filled): string {
  const n = (x: number) => x.toLocaleString("en-GB"), left = r.left ?? 0;
  const parts = [r.done ? `Filled ${n(r.done)}.` : left ? "Nothing was filled yet." : "Nothing was filled."];
  if (r.failed) parts.push(`${n(r.failed)} couldn't be filled: there wasn't enough to go on.`);
  if (left) parts.push(r.why === "allowance" ? `You've used today's AI allowance, so ${n(left)} ${left === 1 ? "is" : "are"} left.` : r.why === "busy" ? `Kanbo AI is busy, so ${n(left)} ${left === 1 ? "is" : "are"} left.` : `It ran out of time with ${n(left)} left.`);
  return parts.join(" ");
}

const LOOK_UP_AT_ONCE = 50;
export function lookedUpText(say: string, done: number, left: number, why?: Filled["why"], failed = ""): string {
  const n = left.toLocaleString("en-GB"), are = `${n} ${left === 1 ? "is" : "are"} left`, first = done ? `Filled in details on ${say}.` : left ? "Nothing was filled in yet." : "Nothing new found.";
  return !left ? first : `${first} ${failed ? `Then it stopped with ${n} left. ${failed}` : why === "allowance" ? `Today's look-ups are used, so ${are}.` : why === "busy" ? `Kanbo is busy, so ${are}.` : `It ran out of time with ${n} left.`}`;
}
/** The server takes this many at a time (serverAi.ts: FILL_MAX, RESEARCH_MAX), so more go one lot after another. */
export const fillAtOnce = (a: Attribute): number => (a.config.ai?.kind === "research" ? 40 : 200);
/** The ones a lot didn't get to. The server says how many, not which: they're the ones that read as they did before. What's kept on a list isn't in reach here, so those are all tried again. */
export function stillToFill(rows: Row[], a: Attribute, now: (id: Id) => CrmRecord | undefined): Row[] {
  if (a.listId) return rows;
  return rows.filter((x) => JSON.stringify(now(x.record.id)?.values[a.id] ?? null) === JSON.stringify(x.record.values[a.id] ?? null));
}

export function useRowActions(c: Collection, ctx: EvalCtx, onExport: (rows: Row[]) => void, onDone: () => void): RowActions {
  const { crm, object, list } = c, overlays = useOverlays(), toast = useToast(), confirm = useConfirm();
  const [editing, setEditing] = useState<Row[] | null>(null);
  const canEdit = c.recordLevel >= 2 || c.level >= 2;
  const canEmail = useMemo(() => c.attrs.some((a) => a.type === "email") || c.attrs.some((a) => a.type === "record" && (a.config.objects ?? []).some((o) => crm.object(o)?.slug === "people")), [c.attrs, crm]);
  const aiAttrs = useMemo(() => (aiShown(crm) ? c.attrs.filter((a) => a.config.ai && c.canEdit(a)) : []), [c, crm]);
  const enrichable = c.attrs.some((a) => !a.listId && a.config.enrich) && c.recordLevel >= 2;

  const off = aiOff(crm), needsAi = (run: () => void) => { if (off) toast.toast(off); else run(); };
  const fill = async (rows: Row[], a: Attribute) => {
    if (!rows.length) return;
    toast.toast(`Filling ${a.title.toLowerCase()} on ${plural(rows.length, object)}. You can carry on.`);
    const total: Filled = { done: 0, failed: 0 }, size = fillAtOnce(a);
    let tried: Row[] = [], waiting = rows, stopped: string | null = null;
    while (waiting.length) {
      tried = waiting.slice(0, size);
      try {
        const r: Filled = await crm.backend.fillAttribute(a.id, tried.map((x) => ({ recordId: x.record.id, ...(a.listId && x.entry ? { entryId: x.entry.id } : {}) })));
        waiting = waiting.slice(size);
        total.done += r.done; total.failed += r.failed;
        if (r.left) { total.left = r.left + waiting.length; total.why = r.why; break; }
      } catch (e) { stopped = e instanceof Error && e.message ? e.message : "That couldn't be filled. Try again in a moment."; break; }
    }
    if (stopped) { toast.error(total.done ? `Filled ${total.done.toLocaleString("en-GB")}, then stopped with ${waiting.length.toLocaleString("en-GB")} left. ${stopped}` : stopped); return; }
    if (!total.failed && !total.left) { toast.toast(`Filled ${a.title.toLowerCase()} on ${plural(total.done, object)}.`); return; }
    // tomorrow's allowance can't be hurried; the rest can
    if (total.left && total.why !== "allowance") toast.action(filledText(total), "Carry on", () => { void fill([...stillToFill(tried, a, (id) => crm.peek(id)), ...waiting], a); }, {}); else toast.toast(filledText(total));
  };
  const enrich = useEnrich(), looking = useRef(false);
  /** The server looks up this many at a time (serverAi.ts: ENRICH_MAX): more go one lot after another, with one answer at the end. */
  const lookUp = async (ids: Id[]) => {
    if (ids.length <= LOOK_UP_AT_ONCE || !crm.functions) return enrich(ids);
    if (looking.current) return;
    looking.current = true;
    toast.toast(`Looking up ${plural(ids.length, object)}. You can carry on.`);
    let done = 0, waiting = ids, why: Filled["why"], failed = "";
    try {
      while (waiting.length && !why) {
        const lot = waiting.slice(0, LOOK_UP_AT_ONCE), r = await crm.backend.enrich(lot);
        done += r.done; waiting = r.left ? [...lot.slice(-r.left), ...waiting.slice(lot.length)] : waiting.slice(lot.length);
        if (r.left) why = r.why ?? "time";
      }
    } catch (e) { failed = e instanceof Error && e.message ? e.message : "The look-up didn't finish."; } finally { looking.current = false; }
    const text = lookedUpText(plural(done, object), done, waiting.length, why, failed);
    if (waiting.length && why !== "allowance") toast.action(text, "Carry on", () => { void lookUp(waiting); }, {}); else toast.toast(text);
  };
  const remove = async (rows: Row[]) => {
    const ids = recordIdsOf(rows);
    if (ids.length >= CONFIRM_FROM && !await confirm({ title: `Delete ${plural(ids.length, object)}?`, body: "They go from every list and view, with their notes and tasks. You can undo it for a few seconds.", action: `Delete ${ids.length.toLocaleString("en-GB")}`, danger: true })) return;
    onDone();
    void crm.act.deleteRecords(ids).catch(() => {});
  };
  const takeOff = async (rows: Row[]) => {
    const ids = rows.flatMap((r) => (r.entry ? [r.entry.id] : []));
    if (ids.length >= CONFIRM_FROM && !await confirm({ title: `Remove ${ids.length.toLocaleString("en-GB")} from ${list!.name}?`, body: "The records stay. What this list says about them goes with their place in it.", action: "Remove", danger: true })) return;
    onDone();
    void crm.act.deleteEntries(list!.id, ids).catch(() => {});
  };

  const edit = (rows: Row[]) => setEditing(rows);
  const addToList = (rows: Row[]) => overlays.addToList(recordIdsOf(rows), object.id);
  const canEnrol = canEmail && emailHere(crm);
  const email = (rows: Row[]) => overlays.compose({ recordIds: recordIdsOf(rows) });
  const menu = (rows: Row[]): MenuItem[] => {
    if (!rows.length) return [];
    const ids = recordIdsOf(rows), many = rows.length > 1, items: MenuItem[] = [];
    if (canEdit) items.push({ id: "bulk", label: many ? `Edit an attribute on ${rows.length.toLocaleString("en-GB")}` : "Edit an attribute", icon: "pen", onSelect: () => edit(rows) });
    items.push({ id: "list", label: "Add to list", icon: "layers", onSelect: () => addToList(rows) });
    if (canEmail) {
      items.push({ id: "email", label: "Email", icon: "mail", onSelect: () => email(rows) });
      if (canEnrol) items.push({ id: "enrol", label: "Enrol in a sequence", icon: "send", onSelect: () => overlays.enroll(ids) });
    }
    if (!many) {
      items.push({ id: "note", label: "New note", icon: "notes", onSelect: () => overlays.newNote({ recordId: ids[0] }) });
      items.push({ id: "comment", label: "Comment", icon: "message", onSelect: () => overlays.peekRecord(ids[0], undefined, { tab: "comments" }) });
    }
    items.push({ id: "task", label: "New task", icon: "tasks", onSelect: () => overlays.newTask({ recordIds: ids }) });
    items.push({ id: "flow", label: "Run a workflow", icon: "zap", onSelect: () => overlays.runWorkflow({ recordIds: ids, ...(list ? { entryIds: rows.flatMap((r) => (r.entry ? [r.entry.id] : [])) } : {}), src: c.src }) });
    if (aiAttrs.length) items.push({ id: "ai", icon: "sparkles", divider: true, ...(aiAttrs.length === 1 ? { label: `Fill ${aiAttrs[0].title.toLowerCase()} with AI`, onSelect: () => needsAi(() => { void fill(rows, aiAttrs[0]); }) } : { label: "Fill with AI", sub: aiAttrs.map((a) => ({ id: a.id, label: a.title, onSelect: () => needsAi(() => { void fill(rows, a); }) })) }) });
    if (enrichable) items.push({ id: "enrich", label: "Look up missing details", icon: "refresh", divider: !aiAttrs.length, onSelect: () => { void lookUp(ids); } });
    if (ids.length === 2 && c.recordLevel >= 2) items.push({ id: "merge", label: "Merge these two", icon: "copy", onSelect: () => overlays.mergeRecords(ids[0], ids[1]) });
    if (ids.length === 1) items.push({ id: "link", label: "Copy link", icon: "link", onSelect: () => { void navigator.clipboard?.writeText(siteOrigin() + crmPath({ page: "record", slug: object.slug, id: ids[0] })).then(() => toast.toast("Link copied."), () => toast.error("The link couldn't be copied.")); } });
    if (many) items.push({ id: "export", label: "Export", icon: "arrowUpRight", onSelect: () => onExport(rows) });
    let first = true;
    if (list && c.level >= 2) { items.push({ id: "off", label: "Remove from this list", icon: "x", divider: first, onSelect: () => { void takeOff(rows); } }); first = false; }
    if (c.recordLevel >= 2) items.push({ id: "delete", label: many ? `Delete ${plural(ids.length, object)}` : `Delete ${object.singular.toLowerCase()}`, icon: "trash", danger: true, divider: first, onSelect: () => { void remove(rows); } });
    return items;
  };
  const dialog = editing ? <BulkEdit c={c} rows={editing} onClose={() => setEditing(null)} /> : null;
  const enrol = (rows: Row[]) => overlays.enroll(recordIdsOf(rows));
  return { menu, edit, addToList, email, enrol, remove: (rows) => { void remove(rows); }, canEdit, canDelete: c.recordLevel >= 2, canEmail, canEnrol, dialog };
}

/* ---------------- the bar ---------------- */
export function BulkBar({ c, count, rows, actions, onClear, total, loading, extra }: { /** what the page around it can do with them, first */ extra?(rows: Row[]): MenuItem[]; c: Collection; count: number; /** worked out when it's needed: there may be thousands */ rows(): Row[]; actions: RowActions; onClear(): void; total: number; /** rows are still on their way, and some of what's ticked may be among them */ loading?: boolean }) {
  const more = useRef<HTMLButtonElement>(null), [open, setOpen] = useState(false), toast = useToast();
  // never on some of them without a word
  const take = (run: (of: Row[]) => void) => { const of = rows(); if (loading && of.length < count) toast.toast(STILL_LOADING); else run(of); };
  const own = count && extra ? extra(rows()) : [];
  if (!count) return null;
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const bar = e.currentTarget, take = () => { e.preventDefault(); e.stopPropagation(); };
    if (e.defaultPrevented || !bar.contains(e.target as Node) || e.metaKey || e.ctrlKey || e.altKey) return;      // (More's menu is drawn from here, and has its own keys)
    if (e.key === "Escape") { take(); ontoRows(bar); return; }                                                    // back to the row, with the ticks as they are
    const all = barButtons(bar), i = all.indexOf(document.activeElement as HTMLElement);
    const next = e.key === "ArrowRight" ? all[(i + 1) % all.length] : e.key === "ArrowLeft" ? all[(i - 1 + all.length) % all.length] : e.key === "Home" ? all[0] : e.key === "End" ? all[all.length - 1] : null;
    if (next) { take(); next.focus(); }
  };
  const btn = (icon: IconName, label: string, run: (rows: Row[]) => void, more = "") => <button type="button" className={`kct-bulkbtn ${more}`} onClick={() => take(run)}><Icon name={icon} size={14} sw={1.75} /><span>{label}</span></button>;
  return (
    <div className="kct-bulk" role="toolbar" aria-label={`${count} selected`} onKeyDown={onKeyDown}>
      <span className="kct-bulkn" role="status"><b>{count.toLocaleString("en-GB")}</b> selected{count === total && total > 1 && !loading ? " (all)" : ""}</span>
      <span className="kct-bulksep" aria-hidden="true" />
      {own.map((i) => <button key={i.id} type="button" className="kct-bulkbtn" disabled={i.disabled} onClick={() => i.onSelect?.()}>{i.icon && <Icon name={i.icon as IconName} size={14} sw={1.75} />}<span>{i.label}</span></button>)}
      {actions.canEdit && btn("pen", "Edit", actions.edit)}
      {btn("layers", "Add to list", actions.addToList)}
      {actions.canEmail && btn("mail", "Email", actions.email)}
      {actions.canEnrol && btn("send", "Enrol", actions.enrol, "kct-bulkwide")}
      <button ref={more} type="button" className="kct-bulkbtn kct-bulkmore" aria-haspopup="menu" aria-expanded={open} onClick={() => take(() => setOpen(true))}><Icon name="more" size={14} sw={1.75} /><span>More</span></button>
      <span className="kct-bulksep" aria-hidden="true" />
      {actions.canDelete && <IconButton icon="trash" size="sm" className="kct-bulkwide" label={`Delete ${count.toLocaleString("en-GB")}`} tone="danger" onClick={() => take(actions.remove)} />}
      <IconButton icon="x" size="sm" label="Clear the selection" onClick={onClear} />
      {open && <Menu anchorRef={more as RefObject<HTMLElement>} open onClose={() => setOpen(false)} side="top" items={actions.menu(rows()).filter((i) => !(["bulk", "list", "email"].includes(i.id)))} label={`${plural(count, c.object)} selected`} />}
    </div>
  );
}

/* ---------------- one attribute, many rows ---------------- */
type Mode = BulkMode | "clear";
function BulkEdit({ c, rows, onClose }: { c: Collection; rows: Row[]; onClose(): void }) {
  const toast = useToast(), overlays = useOverlays();
  const [attr, setAttr] = useState<Attribute | null>(null), [mode, setMode] = useState<Mode>("set"), [value, setValue] = useState<Value | null>(null), [bad, setBad] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const can = useCallback((info: ColumnInfo) => { const a = editableAttr({ attr: info.attr?.id ?? "" }, info, c.nameAttr); return !!a && c.canEdit(a) && !(a.unique && rows.length > 1) && a.id !== c.nameAttr?.id; }, [c, rows.length]);
  const pick = (col: ColumnRef) => { const a = c.attrMap.get(col.attr); if (a) { setAttr(a); setMode(a.multi ? "add" : "set"); setValue(a.type === "checkbox" ? true : null); setBad(null); } };
  const many = !!attr && attr.multi, ready = !!attr && !bad && (mode === "clear" || !isEmpty(value) || attr.type === "checkbox");
  const apply = async () => {
    if (!attr || !ready || busy) return;
    setBusy(true);
    const seen = new Set<Id>();
    const edits = rows.flatMap((row) => {
      const id = attr.listId ? row.entry?.id : row.record.id;
      if (!id || seen.has(id)) return [];
      seen.add(id);
      return [{ row, attr, next: { ok: true as const, value: mode === "clear" ? null : bulkValue(mode, !!many, stored(row, attr), value) } }];
    });
    const tools: SaveTools = { crm: c.crm, objectId: c.object.id, listId: c.list?.id ?? null, hold: () => {}, celebrate: () => overlays.celebrate(), askDetails: overlays.askDetails, toast: { toast: (m) => toast.toast(m), action: (m, l, run, place) => toast.action(m, l, run, { ...CELLS_TOAST, place }) } };
    onClose();
    await applyPlan(tools, { plan: planEdits(edits), rect: null, left: {} }, "Changed");
  };
  const n = plural(rows.length, c.object);
  return (
    <Sheet open onClose={onClose} label={`Edit ${n}`} title={attr ? `${attr.title} on ${n}` : `Edit ${n}`} width={420} initialFocus={attr ? undefined : search}
      footer={attr ? <><Button onClick={() => setAttr(null)}>Back</Button><Button variant="primary" loading={busy} disabled={!ready} onClick={() => { void apply(); }}>{mode === "clear" ? "Clear" : mode === "remove" ? "Remove" : mode === "add" ? "Add" : "Change"} on {rows.length.toLocaleString("en-GB")}</Button></> : undefined}>
      {!attr ? <div className="kct-bulkpick"><ColumnPickBody src={c.src} flat filter={can} onPick={pick} onDone={() => {}} inputRef={search} /></div> : (
        <form className="kct-bulkedit" onSubmit={(e) => { e.preventDefault(); void apply(); }}>
          {(many || !attr.required) && attr.type !== "checkbox" && (
            <Segmented<Mode> ariaLabel="What to do" value={mode} onChange={setMode} options={[...(many ? [{ value: "add" as const, label: "Add" }, { value: "remove" as const, label: "Remove" }] : []), { value: "set" as const, label: many ? "Replace" : "Set to" }, ...(attr.required ? [] : [{ value: "clear" as const, label: "Clear" }])]} />
          )}
          {mode === "clear" ? <p className="kct-hint">Empties {attr.title.toLowerCase()} on every row that has one. You can undo it.</p>
            : <ValueField key={attr.id} attr={attr} value={value} onChange={setValue} onInvalid={setBad} layout="stack" hideLabel autoFocus />}
        </form>
      )}
    </Sheet>
  );
}
