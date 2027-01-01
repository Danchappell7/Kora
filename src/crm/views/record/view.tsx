/* ============================================================
   KANBO CRM: what the record page and the record beside a table have
   in common: the buttons, the name you can edit, previous and next, and
   the body of each tab.
   ============================================================ */
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { addToContacts } from "../../../lib/cards";
import { inHand, isNative, shareLink, siteOrigin } from "../../../lib/native";
import { noteCall } from "../../../lib/rang";
import type { Attribute, CrmFile, CrmObject, CrmRecord, Id, NameValue, RecordPageConfig, Value } from "../../../../supabase/functions/_shared/crm/types";
import { filterRows, forView, sortRows } from "../../../../supabase/functions/_shared/crm/filter";
import { formatPhone } from "../../../../supabase/functions/_shared/crm/values";
import { Button, Icon, IconButton, Tabs } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import { useCrm, useLookups, useRows } from "../../data/store";
import { Menu, RecordAvatar, ValueEditor, type MenuItem } from "../../kit";
import { useCoarse } from "../../kit/base";
import { crmPath, go } from "../../router";
import { mayResearch } from "../../shell/nav";
import { useOverlays } from "../../shell/overlays";
import { emailHere } from "../email/mayConnect";
import { RecordEmails } from "../email/RecordEmails";
import { useAround, useWithoutGone } from "./around";
import { RecordCalls, RecordMeetings, useCalls } from "./calls";
import { Comments } from "./comments";
import { clip } from "./dates";
import { Details } from "./details";
import { mergedHere } from "./duplicates";
import { RecordFiles } from "./files";
import { RecordNotes, useNotes } from "./notes";
import { Overview } from "./overview";
import { useEnrich } from "./quickAdd";
import { ACTION_INFO, isNameAttr, isRelationTab, pageFor, visibleTabs, type PageAction, type TabEntry } from "./pageConfig";
import { rememberSiblings, siblingsOf } from "./siblings";
import { RelationTab } from "./relation";
import { RecordTasks, useRecordTasks } from "./tasks";
import { Timeline, type TimelineLinks } from "./timeline";
import { useReport } from "../../shell/useReport";

const ForgetPerson = lazy(() => import("./ForgetPerson"));
const Research = lazy(() => import("./Research"));

export interface RecordSetup { object: CrmObject; attrs: Attribute[]; page: RecordPageConfig; tabs: TabEntry[]; canWrite: boolean }
export function useRecordSetup(record: CrmRecord | undefined): RecordSetup | null {
  const crm = useCrm();
  return useMemo(() => {
    const object = record && crm.object(record.objectId);
    if (!object) return null;
    const attrs = crm.attrsOf({ objectId: object.id });
    const page = pageFor(object, attrs);
    return { object, attrs, page, tabs: visibleTabs(page, attrs).filter((t) => t.id !== "emails" || emailHere(crm)), canWrite: crm.level({ objectId: object.id }) >= 2 };
  }, [crm, record?.objectId]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** A key for the view of a record, and it stays when the record on show becomes another because somebody merged it: a note being written on it goes
 *  on. That's said once, and so is an old address that led to the one that was kept. */
export function useOneView(record: CrmRecord | undefined, asked: Id): Id | undefined {
  const crm = useCrm();
  const { toast } = useToast();
  const shown = useRef<{ key: Id; id: Id } | null>(null), told = useRef<CrmRecord | null>(null);
  // (one that was just made has another id once it's saved: that's no merge)
  const turned = (from: Id | undefined) => !!record && !!from && from !== record.id && !from.startsWith("tmp-") && crm.peek(from)?.id === record.id;
  if (record) shown.current = { key: shown.current && (shown.current.id === record.id || turned(shown.current.id)) ? shown.current.key : record.id, id: record.id };
  useEffect(() => {
    if (!record) return;
    const was = told.current, here = turned(was?.id), one = crm.object(record.objectId)?.singular.toLowerCase() ?? "record", into = record.name || `another ${one}`;
    told.current = record;
    if (here && !mergedHere.has(was!.id)) toast(was!.name && was!.name === record.name ? `${was!.name} was merged with another ${one}.` : `${was!.name || `This ${one}`} was merged into ${into}. This is ${record.name || "that one"} now.`);
    else if (!here && was?.id !== record.id && turned(asked)) toast(`The ${one} you opened was merged into ${into}.`);
  }, [record, asked]); // eslint-disable-line react-hooks/exhaustive-deps
  return shown.current?.key;
}

/* ---------------- the name ---------------- */
export function RecordTitle({ record, attrs, canWrite, size = "lg" }: { record: CrmRecord; attrs: Attribute[]; canWrite: boolean; size?: "lg" | "sm" }) {
  const crm = useCrm();
  const [editing, setEditing] = useState(false);
  const box = useRef<HTMLSpanElement>(null), btn = useRef<HTMLButtonElement>(null);
  const attr = attrs.find((a) => a.type === "name") ?? attrs.find(isNameAttr);
  const done = () => { setEditing(false); requestAnimationFrame(() => btn.current?.focus()); };
  const name = record.name || "No name";
  return (
    <span className="kcr-title" data-size={size}>
      <RecordAvatar record={record} size={size === "lg" ? 28 : 22} />
      {editing && attr
        ? <span ref={box} className="kcr-title-in"><ValueEditor attr={attr} value={record.values[attr.id] ?? null} recordId={record.id} anchorRef={box} autoFocus onCancel={done}
          onCommit={(v: Value | null) => { done(); if (v !== null) void crm.act.setValue({ record, entry: null }, attr.id, v).catch(() => { /* said by the store */ }); }} /></span>
        : <h1 title={name.length > 32 ? name : undefined}>{canWrite && attr && !attr.archived ? <button ref={btn} type="button" title={name.length > 32 ? `${name} (click to rename)` : "Rename"} onClick={() => setEditing(true)}><span>{name}</span></button> : <span>{name}</span>}</h1>}
    </span>
  );
}

/* ---------------- the buttons ---------------- */
/** Every number it has, in the order its details are in. */
const numbersOf = (record: CrmRecord, attrs: Attribute[]): string[] =>
  [...new Set(attrs.filter((a) => a.type === "phone").flatMap((a) => { const v = record.values[a.id]; return (Array.isArray(v) ? v : typeof v === "string" && v ? [v] : []) as string[]; }))];
/** Rings them, from the phone in their hand. With more than one number, it asks which. */
function RingButton({ record, numbers, onRing }: { record: CrmRecord; numbers: string[]; onRing(): void }) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  if (numbers.length === 1) return <a className="kbtn" data-variant="secondary" data-size="sm" href={`tel:${numbers[0]}`} aria-label={`Call ${formatPhone(numbers[0])}`} onClick={onRing}><Icon name="phone" size={14} sw={1.75} /><span className="kbtn-label">Call</span></a>;
  const ring = (n: string) => { const a = document.createElement("a"); a.href = `tel:${n}`; a.click(); onRing(); };
  return (
    <>
      <Button ref={btn} size="sm" icon="phone" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(true)}>Call</Button>
      <Menu anchorRef={btn} open={open} onClose={() => setOpen(false)} search={false} label={`Call ${record.name || "them"} on`} items={numbers.map((n) => ({ id: n, label: formatPhone(n), icon: "phone", onSelect: () => ring(n) }))} />
    </>
  );
}

export function RecordActions({ record, setup, room, onCustomise, onDeleted, extra = [] }: { record: CrmRecord; setup: RecordSetup; /** how many to show as buttons */ room: number; onCustomise?(): void; onDeleted(): void; extra?: MenuItem[] }) {
  const crm = useCrm();
  const overlays = useOverlays();
  const toast = useToast();
  const enrich = useEnrich();
  const [open, setOpen] = useState(false);
  const [sheet, setSheet] = useState<"research" | "forget" | null>(null);
  const more = useRef<HTMLButtonElement>(null);
  const { object, page, canWrite, attrs } = setup;
  // only what this kind of record can have: a lookup needs somewhere to put what it finds, the web needs a name it might know
  const enrichable = canWrite && attrs.some((a) => a.config.enrich);
  const searchable = mayResearch(object.slug, attrs, crm);
  const run: Record<PageAction, () => void> = {
    compose: () => overlays.compose({ recordIds: [record.id] }),
    note: () => overlays.newNote({ recordId: record.id }),
    task: () => overlays.newTask({ recordIds: [record.id] }),
    call: () => overlays.logCall({ recordIds: [record.id] }),
    list: () => overlays.addToList([record.id], record.objectId),
    sequence: () => overlays.enroll([record.id]),
    workflow: () => overlays.runWorkflow({ recordIds: [record.id], src: { objectId: record.objectId } }),
  };
  const can = page.actions.filter((a) => (canWrite || a === "compose") && (a !== "sequence" || emailHere(crm)));
  // in a hand that can ring them, Call does: it's never left in the menu, and logging the call is offered once it's made (and stays in the menu)
  const touch = useCoarse(), numbers = touch ? numbersOf(record, attrs) : [], logs = can.includes("call");
  const others = numbers.length ? can.filter((a) => a !== "call") : can, at = Math.min(logs ? can.indexOf("call") : room, room - 1);
  const shown: (PageAction | "ring")[] = numbers.length ? [...others.slice(0, at), "ring", ...others.slice(at, room - 1)] : can.slice(0, room);
  const under = can.filter((a) => !shown.includes(a));
  // in the app it's asked about when they're back, however long the call was (shell/FromPhone.tsx)
  const rung = () => {
    if (!logs) return;
    if (isNative()) { const n = attrs.find((a) => a.type === "name"), v = n && (record.values[n.id] as NameValue | null | undefined); noteCall(crm.workspaceId, record.id, clip(v?.first || record.name) || "them"); return; }
    toast.action(`Called ${clip(record.name) || "them"}?`, "Log the call", run.call, { key: "crm-rang", ms: 30_000 });
  };
  const short: Partial<Record<PageAction, string>> = { compose: "Email", note: "Note", task: "Task", call: "Call", list: "List", sequence: "Sequence", workflow: "Workflow" };
  const copy = async () => {
    const url = siteOrigin() + crmPath({ page: "record", slug: object.slug, id: record.id });
    if (isNative() && await shareLink(record.name || object.singular, url)) return;
    try { await navigator.clipboard.writeText(url); toast.success("Link copied"); } catch { toast.error("Your browser didn't let us copy. Copy it from the address bar."); }
  };
  /** Into the phone's own contacts: only what's here goes there, nothing comes back. */
  const keep = async () => {
    const all = (slug: string) => { const a = attrs.find((x) => x.slug === slug), v = a && record.values[a.id]; return (Array.isArray(v) ? v : typeof v === "string" && v ? [v] : []) as string[]; };
    const named = attrs.find((a) => a.type === "name"), n = named && (record.values[named.id] as NameValue | null | undefined), firm = all("company")[0];
    const at = firm ? crm.peek(firm) ?? (await crm.backend.recordsById([firm]).catch(() => []))[0] : undefined;
    await addToContacts({ name: record.name, first: n?.first ?? "", last: n?.last ?? "", company: at?.name ?? "", job: all("job_title")[0] ?? "", phones: numbersOf(record, attrs), emails: all("email_addresses") })
      .catch(() => toast.error(`That didn't reach your ${inHand()}'s contacts. Try again.`));
  };
  const report = useReport();
  const items: MenuItem[] = [
    ...under.map((a) => ({ id: a, label: ACTION_INFO[a].label, icon: ACTION_INFO[a].icon, onSelect: run[a] })),
    { id: "copy", label: isNative() ? "Share link" : "Copy link", icon: isNative() ? "share" : "link", divider: under.length > 0, onSelect: () => void copy() },
    ...(isNative() && object.slug === "people" ? [{ id: "contact", label: `Add to ${inHand()} contacts`, icon: "user", onSelect: () => void keep() }] : []),
    ...(report ? [{ id: "report", label: `Report ${object.singular.toLowerCase()}`, icon: "flag", onSelect: () => report("crm_record", record.id, { by: record.createdBy, text: record.name }) }] : []),
    ...(enrichable ? [{ id: "enrich", label: "Look up missing details", icon: "refresh", divider: true, onSelect: () => void enrich([record.id]) }] : []),
    ...(searchable ? [{ id: "research", label: "Research on the web", icon: "search", divider: !enrichable, onSelect: () => setSheet("research") }] : []),
    ...extra,
    ...(canWrite ? [{ id: "merge", label: "Merge with another", icon: "layers", divider: enrichable || searchable, onSelect: () => overlays.mergeRecords(record.id) }] : []),
    ...(onCustomise ? [{ id: "customise", label: "Customise page", icon: "sliders", onSelect: onCustomise }] : []),
    ...(canWrite ? [{ id: "delete", label: `Delete ${object.singular.toLowerCase()}`, icon: "trash", danger: true, divider: true, onSelect: () => { void crm.act.deleteRecords([record.id]); onDeleted(); } }] : []),
    ...(crm.isAdmin && object.slug === "people" ? [{ id: "forget", label: "Forget completely", icon: "x", danger: true, onSelect: () => setSheet("forget") }] : []),
  ];
  return (
    <span className="kcr-btns">
      {shown.map((a) => a === "ring" ? <RingButton key={a} record={record} numbers={numbers} onRing={rung} />
        : <Button key={a} size="sm" icon={ACTION_INFO[a].icon} aria-label={ACTION_INFO[a].label} title={ACTION_INFO[a].label} onClick={run[a]}>{short[a]}</Button>)}
      <IconButton ref={more} icon="more" size="sm" variant="secondary" label="More" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(true)} />
      <Menu anchorRef={more} open={open} onClose={() => setOpen(false)} items={items} align="end" label={`${record.name || "Record"}: more`} search={false} />
      <Suspense fallback={null}>
        {sheet === "research" && <Research record={record} canWrite={canWrite} onClose={() => setSheet(null)} />}
        {sheet === "forget" && <ForgetPerson record={record} onClose={() => setSheet(null)} onDone={onDeleted} />}
      </Suspense>
    </span>
  );
}

/* ---------------- previous and next ---------------- */
/** The object's records in its first view's order, once someone asks for the next one without having come from a list. */
function Order({ objectId, onReady }: { objectId: Id; onReady(ids: Id[]): void }) {
  const crm = useCrm(), look = useLookups();
  const { rows, state } = useRows({ objectId });
  const cb = useRef(onReady); cb.current = onReady;
  const ids = useMemo(() => {
    if (state !== "ready") return [];
    const view = crm.viewsOf({ objectId }).find((v) => v.kind === "table") ?? crm.viewsOf({ objectId })[0];
    const ctx = forView(look.ctx);
    return sortRows(filterRows(rows, view?.config.filter, ctx), view?.config.sorts ?? [], ctx).map((r) => r.record.id);
  }, [state, rows, crm, objectId, look]);
  const ready = state === "ready" && look.state() !== "loading"; // (linked records the view goes by may still be on their way)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (ready) cb.current(ids); }, [ready]);
  return null;
}

export function PrevNext({ record, ids, onGo }: { record: CrmRecord; /** the order, when the caller knows it */ ids?: Id[]; onGo(id: Id): void }) {
  const crm = useCrm();
  const [want, setWant] = useState<-1 | 1 | null>(null);
  const [own, setOwn] = useState<Id[] | null>(null);
  const known = ids && ids.includes(record.id) ? ids : siblingsOf(record.id)?.ids ?? (own?.includes(record.id) ? own : null);
  const at = known ? known.indexOf(record.id) : -1;
  const step = useCallback((n: -1 | 1) => {
    if (!known) { setWant(n); return; }
    const next = known[at + n];
    if (next) onGo(next);
  }, [known, at, onGo]);
  const label = (n: -1 | 1) => { const id = known?.[at + n]; const name = id ? crm.peek(id)?.name : null; return `${n < 0 ? "Previous" : "Next"}${name ? `: ${name}` : ""}`; };
  const many = crm.object(record.objectId)?.plural.toLowerCase() ?? "records";
  return (
    <span className="kcr-prevnext" role="group" aria-label={`Other ${many}`}>
      {known && known.length > 1 && <span className="kcr-num kcr-when">{at + 1} of {known.length.toLocaleString("en-GB")}</span>}
      <IconButton icon="arrowLeft" size="sm" label={label(-1)} disabled={!!known && at <= 0} onClick={() => step(-1)} data-step="-1" />
      <IconButton icon="arrowRight" size="sm" label={label(1)} disabled={!!known && at >= known.length - 1} onClick={() => step(1)} data-step="1" />
      {want && !known && <Order objectId={record.objectId} onReady={(list) => {
        setWant(null);
        // (filtered out of the first view: it still counts as somewhere)
        const all = list.includes(record.id) ? list : [record.id, ...list];
        rememberSiblings(all); setOwn(all);
        const next = all[all.indexOf(record.id) + want];
        if (next) onGo(next);
      }} />}
    </span>
  );
}

export function FavouriteStar({ id }: { id: Id }) {
  const crm = useCrm();
  const on = crm.favorites.some((f) => f.kind === "record" && f.refId === id);
  return <IconButton icon="star" size="sm" label={on ? "Remove from favourites" : "Add to favourites"} pressed={on} onClick={() => void crm.act.toggleFavorite("record", id)} />;
}

/* ---------------- the row of tabs ---------------- */
/** A finger swipes the row along. A mouse can't, so the tabs that aren't in sight are in a menu at its end. */
export function RecordTabs({ items, value, onChange, label, size }: { items: { id: string; label: string; count?: number; href?: string }[]; value: string; onChange(id: string): void; label: string; size?: "sm" }) {
  const touch = useCoarse();
  const box = useRef<HTMLDivElement>(null), more = useRef<HTMLButtonElement>(null);
  const [away, setAway] = useState<string[]>([]), [open, setOpen] = useState(false);
  const look = useCallback(() => {
    const row = box.current?.querySelector<HTMLElement>(".ktabs"), list = row?.querySelector<HTMLElement>("[role=tablist]");
    if (!row || !list) return;
    const { left, right } = list.getBoundingClientRect();
    // (the whole row's width, not what the menu's button leaves of it: or it would come and go)
    const next = list.scrollWidth <= row.clientWidth + 1 ? [] : [...list.querySelectorAll<HTMLElement>("[data-tab-id]")].filter((t) => { const r = t.getBoundingClientRect(); return r.left < left - 1 || r.right > right + 1; }).map((t) => t.dataset.tabId!);
    setAway((was) => (was.join() === next.join() ? was : next));
  }, []);
  useLayoutEffect(look);         // names and counts change how much fits
  useEffect(() => {
    const row = box.current?.querySelector(".ktabs"), list = row?.querySelector("[role=tablist]");
    if (!row || !list) return;
    list.addEventListener("scroll", look, { passive: true });
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(look) : null;
    ro?.observe(row);
    return () => { list.removeEventListener("scroll", look); ro?.disconnect(); };
  }, [look]);
  return (
    <div ref={box} className="kcr-tabs">
      <Tabs size={size} label={label} value={value} onChange={onChange} items={items} trailing={!touch && away.length > 0 && (
        <>
          <button ref={more} type="button" className="ktab" aria-label="More tabs" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(true)}>More<Icon name="chevronDown" size={14} sw={2} /></button>
          <Menu anchorRef={more} open={open} onClose={() => setOpen(false)} align="end" search={false} label="More tabs"
            items={items.filter((t) => away.includes(t.id)).map((t) => ({ id: t.id, label: t.label, hint: t.count ? t.count.toLocaleString("en-GB") : undefined, onSelect: () => onChange(t.id) }))} />
        </>
      )} />
    </div>
  );
}

/* ---------------- how much is in each tab ---------------- */
/** "Notes 3": what's there without opening it. Nothing for an empty tab, or before it's known. (All of it is read for the Overview anyway.) */
export function useTabCounts(record: CrmRecord, setup: RecordSetup | null): Record<string, number> {
  const notes = useNotes(record.id).list, tasks = useRecordTasks(record.id).list, calls = useCalls(record.id).list;
  const files = useWithoutGone(useAround<CrmFile[]>("files", record.id, (b) => b.files(record.id)).data);
  return useMemo(() => {
    const out: Record<string, number> = {};
    const put = (id: string, n: number | undefined) => { if (n) out[id] = n; };
    put("notes", notes?.length); put("tasks", tasks?.filter((t) => !t.done).length); put("calls", calls?.length); put("files", files?.filter((f) => !f.noteId).length);
    for (const t of setup?.tabs ?? []) if (isRelationTab(t.tab)) { const v = record.values[t.tab.relation]; if (Array.isArray(v)) put(t.id, v.length); }
    return out;
  }, [notes, tasks, calls, files, record.values, setup]);
}

/** The tab someone asked for by its address ("notes", "team") or by the relationship's attribute. Null when it isn't on show. */
export const tabCalled = (tabs: TabEntry[], id: string): string | null => tabs.find((t) => t.id === id || (isRelationTab(t.tab) && t.tab.relation === id))?.id ?? null;

/* ---------------- a tab's body ---------------- */
export interface BodyProps {
  id: string; record: CrmRecord; setup: RecordSetup; focusComment: Id | null;
  onTab(id: string, item?: Id): void; /** what to open in the tab it leads to */ item?: Id | null; onComment(id: Id): void; onOpenRecord(id: Id, siblings?: Id[]): void;
}
export function TabBody({ id, item, record, setup, focusComment, onTab, onComment, onOpenRecord }: BodyProps): JSX.Element {
  const { page, tabs, canWrite, attrs } = setup;
  const links: TimelineLinks = useMemo(() => ({ tab: onTab, comment: onComment, record: onOpenRecord }), [onTab, onComment, onOpenRecord]);
  const open = useCallback((x: Id) => onOpenRecord(x), [onOpenRecord]);
  // (keyed by the record where its own details can be typed in: when it's merged into another, what was typed over them isn't meant for that one)
  if (id === "details") return <Details key={record.id} record={record} page={page} canWrite={canWrite} onOpenRecord={open} />;
  if (id === "comments") return <Comments record={record} canWrite={canWrite} focusId={focusComment} />;
  const tab = tabs.find((t) => t.id === id)?.tab ?? "overview";
  if (isRelationTab(tab)) {
    const attr = attrs.find((a) => a.id === tab.relation);
    return attr ? <RelationTab key={`${attr.id}:${record.id}`} record={record} attr={attr} tab={tab} canWrite={canWrite} onOpenRecord={onOpenRecord} /> : <p className="kcr-quiet">This link has been deleted.</p>;
  }
  switch (tab) {
    case "overview": return <Overview key={record.id} record={record} page={page} canWrite={canWrite} links={links} onTab={onTab} onOpenRecord={open} />;
    case "activity": return <Timeline record={record} canWrite={canWrite} links={links} />;
    case "emails": return <RecordEmails recordId={record.id} record={record} />;
    case "meetings": return <RecordMeetings record={record} canWrite={canWrite} onOpenRecord={open} />;
    case "calls": return <RecordCalls openId={item} record={record} canWrite={canWrite} onOpenRecord={open} />;
    case "notes": return <RecordNotes openId={item} record={record} canWrite={canWrite} onOpenRecord={open} />;
    case "tasks": return <RecordTasks openId={item} record={record} canWrite={canWrite} />;
    case "files": return <RecordFiles openId={item} record={record} canWrite={canWrite} />;
  }
}

/** From the page: another record's page (and previous/next follow the list it came from). */
export function openRecordPage(crm: ReturnType<typeof useCrm>, id: Id, siblings?: Id[]): void {
  if (siblings) rememberSiblings(siblings);
  const slug = crm.object(crm.peek(id)?.objectId ?? "")?.slug;
  if (slug) { go({ page: "record", slug, id }); return; }
  crm.backend.recordsById([id]).then(([r]) => { const s = r && crm.object(r.objectId)?.slug; if (s) go({ page: "record", slug: s, id }); }, () => { /* gone, or offline: stay put */ });
}
