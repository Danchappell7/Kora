/* ============================================================
   KANBO CRM: a record beside the table or board it's in, so the list
   stays where it was. The same tabs as its page, details first. The
   arrows go through the rows; J and K do too while the panel has focus.
   On a phone it covers the screen.
   ============================================================ */
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { CrmRecord, Id } from "../../../../supabase/functions/_shared/crm/types";
import { Button, EmptyState, IconButton } from "../../../components/primitives";
import { useCrm, useLookAgain, useRecord } from "../../data/store";
import { Skeleton } from "../../kit";
import { crmPath, go, plainClick } from "../../router";
import { Fail, isTyping } from "./bits";
import { useComments } from "./comments";
import { rememberSiblings } from "./siblings";
import { SameAs } from "./SameAs";
import { Unsent } from "./Unsent";
import { FavouriteStar, PrevNext, RecordActions, RecordTabs, RecordTitle, TabBody, tabCalled, useOneView, useRecordSetup, useTabCounts } from "./view";

export interface RecordPeekProps { id: Id; siblings: Id[]; onClose(): void; onNavigate(id: Id): void; /** open here, whatever was open last ("notes", "comments", a relationship); asking again while it's open goes there */ tab?: string }

const WIDTH = "kanbo-crm-peek-width", TAB = "kanbo-crm-peek-tab";
const MIN = 360, MAX = 760;
const read = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const write = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* blocked */ } };

export function RecordPeek({ id, siblings, onClose, onNavigate: onGo, tab: asked }: RecordPeekProps): JSX.Element {
  const { record, state, unsure } = useRecord(id), again = useLookAgain(), view = useOneView(record, id), crm = useCrm();
  const [width, setWidth] = useState(() => Math.min(MAX, Math.max(MIN, Number(read(WIDTH)) || 440)));
  const root = useRef<HTMLElement>(null);
  // the next record is drawn afresh, and what the keyboard was on goes with the last one: the panel itself keeps it, so J goes on being heard
  const onNavigate = (to: Id) => { if (root.current?.contains(document.activeElement)) root.current.focus({ preventScroll: true }); onGo(to); };
  // somebody deletes it while it's being read: the panel stays, and says so by the name it had
  const had = useRef<{ asked: Id; name: string; objectId: Id } | null>(null);
  if (record) had.current = { asked: id, name: record.name, objectId: record.objectId };
  const went = !record && state !== "loading" && had.current?.asked === id && crm.level({ objectId: had.current.objectId }) >= 1 ? had.current : null;
  // one of a kind that's been switched off, from a link in a note, an email or an answer: its page says the same
  const kind = record && crm.object(record.objectId), off = kind && !kind.enabled ? kind : null;
  const one = went && crm.object(went.objectId)?.singular.toLowerCase(), wentText = went ? `${went.name ? `“${went.name}”` : `This ${one}`} was deleted` : "";
  useEffect(() => { if (wentText && document.activeElement === document.body) root.current?.focus({ preventScroll: true }); }, [wentText]);
  // kept here, so it stays as it is from one row to the next
  const [tab, setTab] = useState(() => asked ?? read(TAB) ?? "details");
  // (each time someone asks, `siblings` is a new list: the same tab asked for twice counts twice)
  const lastAsk = useRef({ asked, siblings });
  useEffect(() => {
    if (lastAsk.current.asked === asked && lastAsk.current.siblings === siblings) return;
    lastAsk.current = { asked, siblings };
    if (asked) setTab(asked);
  }, [asked, siblings]);
  // "Comment" on a card: straight into the box
  useEffect(() => {
    if (asked !== "comments") return;
    let tries = 0, t = 0;
    const go = () => { const box = root.current?.querySelector<HTMLTextAreaElement>(".kcr-peek-b textarea"); if (box) box.focus({ preventScroll: true }); else if (tries++ < 20) t = window.setTimeout(go, 50); };
    t = window.setTimeout(go, 30);
    return () => window.clearTimeout(t);
  }, [asked, siblings]);
  const back = useRef<Element | null>(null);
  const drag = useRef<{ x: number; w: number } | null>(null);
  useEffect(() => {
    back.current = document.activeElement;
    return () => { const el = back.current as HTMLElement | null; if (el?.isConnected && (!document.activeElement || document.activeElement === document.body)) el.focus?.({ preventScroll: true }); };
  }, []);
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || !root.current?.contains(e.target as Node)) return;
    if (e.key === "Escape" && !isTyping(e.target)) { e.preventDefault(); onClose(); return; }
    if (isTyping(e.target)) return;
    const n = e.key === "j" ? 1 : e.key === "k" ? -1 : 0;
    if (n) { e.preventDefault(); root.current?.querySelector<HTMLButtonElement>(`[data-step="${n}"]`)?.click(); }
  };
  const resize = (w: number) => { const n = Math.min(MAX, Math.max(MIN, w)); setWidth(n); write(WIDTH, String(Math.round(n))); };
  const edge = {
    onPointerDown: (e: PointerEvent<HTMLDivElement>) => { e.preventDefault(); e.currentTarget.setPointerCapture?.(e.pointerId); drag.current = { x: e.clientX, w: width }; },
    onPointerMove: (e: PointerEvent<HTMLDivElement>) => { if (drag.current) setWidth(Math.min(MAX, Math.max(MIN, drag.current.w + drag.current.x - e.clientX))); },
    onPointerUp: () => { if (drag.current) { drag.current = null; resize(width); } },
    onKeyDown: (e: KeyboardEvent) => { if (e.key === "ArrowLeft" || e.key === "ArrowRight") { e.preventDefault(); e.stopPropagation(); resize(width + (e.key === "ArrowLeft" ? 24 : -24)); } },
  };
  return (
    <aside ref={root} tabIndex={-1} className="kcr-peek" aria-label={record ? `${record.name || "Record"}, beside the list` : "Record"} style={{ "--kcr-peek-w": `${width}px` } as React.CSSProperties} onKeyDown={onKeyDown}>
      <div className="kcr-peek-edge" role="separator" aria-orientation="vertical" aria-label="Panel width" aria-valuemin={MIN} aria-valuemax={MAX} aria-valuenow={Math.round(width)} tabIndex={0} {...edge} />
      {record && !off ? <Peeked key={view} record={record} tab={tab} onTabChange={setTab} siblings={siblings} onClose={onClose} onNavigate={onNavigate} />
        : (
          <div className="kcr-peek-in">
            <header className="kcr-peek-h"><div className="kcr-head-top"><span className="kcr-grow" /><IconButton icon="x" size="sm" label="Close" onClick={onClose} /></div></header>
            {state === "loading" ? <div className="kcr-loading"><Skeleton rows={6} label="Loading the record" /></div>
              : unsure && !off && !went ? <Fail what="This record" onRetry={() => again(id)} />
              : <EmptyState size="sm" title={off ? `${off.plural} are switched off` : wentText || "This record isn't here"} body={off ? (crm.isAdmin ? "The records are safe. Switch the object back on in Settings to use it again." : "The records are safe. An admin can switch the object back on.") : went ? `Choose another ${one}, or close this.` : "It may have been deleted, or you may not have access to it."} action={<Button size="sm" onClick={onClose}>Close</Button>} />}
            {state !== "loading" && <Unsent recordId={id} />}
          </div>
        )}
      <span className="sr-only" role="status">{wentText}</span>
    </aside>
  );
}

function Peeked({ record, tab, onTabChange, siblings, onClose, onNavigate }: { record: CrmRecord; tab: string; onTabChange(t: string): void; siblings: Id[]; onClose(): void; onNavigate(id: Id): void }) {
  const crm = useCrm();
  const setup = useRecordSetup(record);
  const [focusComment, setFocusComment] = useState<Id | null>(null);
  const { list: comments } = useComments(record.id);
  const [item, setItem] = useState<Id | null>(null);
  const counts = useTabCounts(record, setup);
  const toTab = useCallback((t: string, open?: Id) => { setItem(open ?? null); onTabChange(t); write(TAB, t); }, [onTabChange]);
  const toComment = useCallback((c: Id) => { setFocusComment(c); toTab("comments"); }, [toTab]);
  const toRecord = useCallback((id: Id) => onNavigate(id), [onNavigate]);
  if (!setup) return null;
  const { object, tabs } = setup;
  const open = (comments ?? []).filter((c) => !c.threadId && !c.resolvedAt).length;
  const items = [{ id: "details", label: "Details" }, ...tabs.filter((t) => t.id === "overview" || t.id === "activity"), { id: "comments", label: "Comments", ...(open ? { count: open } : {}) }, ...tabs.filter((t) => t.id !== "overview" && t.id !== "activity")];
  const on = items.some((t) => t.id === tab) ? tab : tabCalled(tabs, tab) ?? "details";
  const page = { page: "record" as const, slug: object.slug, id: record.id, ...(on === "overview" || on === "details" || on === "comments" ? {} : { tab: on }) };
  const openPage = () => { rememberSiblings(siblings); go(page); };
  return (
    <div className="kcr-peek-in">
      <header className="kcr-peek-h">
        <div className="kcr-head-top">
          <a className="kbtn" data-variant="ghost" data-size="sm" href={crmPath(page)} onClick={(e) => { if (!plainClick(e)) return; e.preventDefault(); openPage(); }}>Open page</a>
          <span className="kcr-grow" />
          <PrevNext record={record} ids={siblings.length ? siblings : undefined} onGo={onNavigate} />
          <IconButton icon="x" size="sm" label="Close" onClick={onClose} />
        </div>
        <div className="kcr-head-main">
          <RecordTitle key={record.id} record={record} attrs={setup.attrs} canWrite={setup.canWrite} size="sm" />
          <FavouriteStar id={record.id} />
        </div>
        <div className="kcr-peek-acts"><RecordActions record={record} setup={setup} room={3} onDeleted={() => { const i = siblings.indexOf(record.id), next = siblings[i + 1] ?? siblings[i - 1]; if (next && i >= 0) onNavigate(next); else onClose(); }} /></div>
        <RecordTabs size="sm" label={`${record.name || object.singular}: sections`} value={on} onChange={(t) => toTab(t)} items={items.map(({ id, label, ...r }) => ({ id, label, ...("count" in r ? { count: r.count } : counts[id] ? { count: counts[id] } : {}) }))} />
      </header>
      <SameAs record={record} canWrite={setup.canWrite} />
      <div className="kcr-peek-b" role="tabpanel" aria-label={items.find((t) => t.id === on)?.label} key={on}>
        <TabBody id={on} item={item} record={record} setup={setup} focusComment={focusComment} onTab={toTab} onComment={toComment} onOpenRecord={toRecord} />
      </div>
      <span className="sr-only" role="status">{crm.object(record.objectId)?.singular}: {record.name}</span>
    </div>
  );
}
export default RecordPeek;
