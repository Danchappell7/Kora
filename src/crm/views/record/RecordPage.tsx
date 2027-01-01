/* ============================================================
   KANBO CRM: a record's own page. /crm/o/<object>/<record>(/<tab>)
   Header, tabs, and the details beside them (a tab of their own when
   there isn't room). J and K, or the arrows, go to the next and previous.
   ============================================================ */
import { useCallback, useEffect, useRef, useState } from "react";
import type { CrmRecord, Id } from "../../../../supabase/functions/_shared/crm/types";
import { Button, EmptyState, Icon, Segmented } from "../../../components/primitives";
import type { CrmRoute } from "../../contracts";
import { useCrm, useLookAgain, useRecord } from "../../data/store";
import { CrmPage, ObjectIcon, Skeleton } from "../../kit";
import { crmPath, go } from "../../router";
import { cx, Fail, isTyping, useRoom } from "./bits";
import { useComments } from "./comments";
import { PageLayoutEditor } from "./PageLayoutEditor";
import { SameAs } from "./SameAs";
import { Unsent } from "./Unsent";
import { FavouriteStar, openRecordPage, PrevNext, RecordActions, RecordTabs, RecordTitle, TabBody, tabCalled, useOneView, useRecordSetup, useTabCounts } from "./view";

export interface RecordPageProps { route: Extract<CrmRoute, { page: "record" }> }

export function RecordPage({ route }: RecordPageProps): JSX.Element {
  const crm = useCrm();
  const { record, state, unsure } = useRecord(route.id), again = useLookAgain();
  const object = crm.object(record?.objectId ?? route.slug);
  const view = useOneView(record, route.id);
  // an old address, whose object was renamed or whose record was merged into another: put right quietly. (Merged while it's open, it waits for
  // the next move: a new address is a new page, and what's being written on this one would stop)
  useEffect(() => {
    if (!record || !object || (object.slug === route.slug && (record.id === route.id || view !== record.id))) return;
    const to = { ...route, slug: object.slug, id: record.id }, hash = window.location.hash;
    go(to, { replace: true });
    if (hash) window.history.replaceState(window.history.state, "", crmPath(to) + hash);   // the comment it's about
  }, [record, object, route, view]);
  if (record && object && !object.enabled) return (
    <CrmPage title={object.singular} icon={<ObjectIcon icon={object.icon} color={object.color} />}>
      <EmptyState art="search" title={`${object.plural} are switched off`} body="The records are safe. Switch the object back on to use it again."
        action={crm.isAdmin ? <Button onClick={() => go({ page: "settings", section: "objects", id: object.id })}>Open settings</Button> : <Button onClick={() => go({ page: "home" })}>Go home</Button>} />
    </CrmPage>
  );
  if (record && object) return <Loaded key={view} record={record} route={route} />;
  if (state === "loading") return <div className="kcr-page"><div className="kcr-loading"><Skeleton rows={8} label="Loading the record" /></div></div>;
  return (
    <CrmPage title={object?.singular ?? "Record"} icon={object ? <ObjectIcon icon={object.icon} color={object.color} /> : undefined} crumbs={object ? [{ label: object.plural, to: { page: "object", slug: object.slug } }] : undefined}>
      {unsure ? <Fail what={object ? `This ${object.singular.toLowerCase()}` : "This record"} onRetry={() => again(route.id)} /> : <EmptyState art="search" title="This record isn't here" body="It may have been deleted, or you may not have access to it." action={<Button onClick={() => go(object ? { page: "object", slug: object.slug } : { page: "home" })}>{object ? `See all ${object.plural.toLowerCase()}` : "Go home"}</Button>} />}
      <Unsent recordId={route.id} />
    </CrmPage>
  );
}

function Loaded({ record, route }: { record: CrmRecord; route: RecordPageProps["route"] }) {
  const crm = useCrm();
  const id = record.id;
  const setup = useRecordSetup(record)!;
  const { object, tabs } = setup;
  const root = useRef<HTMLDivElement>(null);
  const wide = useRoom(root, 900, true);
  const [side, setSide] = useState<"details" | "comments">("details");
  const [focusComment, setFocusComment] = useState<Id | null>(null);
  const [customise, setCustomise] = useState(false);
  const [item, setItem] = useState<Id | null>(null);
  const counts = useTabCounts(record, setup);
  const { list: comments } = useComments(record.id);
  const open = (comments ?? []).filter((c) => !c.threadId && !c.resolvedAt).length;

  const own = [{ id: "details", label: "Details" }, { id: "comments", label: "Comments" }];
  const shown = wide ? tabs : [tabs[0], ...own.map((o) => ({ ...o, tab: "overview" as const, icon: "list" as const })), ...tabs.slice(1)];
  const wanted = route.tab ?? "overview";
  const tab = shown.some((t) => t.id === wanted) ? wanted : tabCalled(tabs, wanted) ?? shown[0].id;
  // "details" and "comments" in the address, on a wide screen, mean the panel
  useEffect(() => { if (wide && (wanted === "details" || wanted === "comments")) setSide(wanted); }, [wide, wanted]);
  // a link to one comment: /crm/o/companies/<id>/comments#<comment id>. A second one, with the page open already, goes to its own
  useEffect(() => {
    let f = 0;
    const read = () => { const h = window.location.hash.slice(1); if (!h) return; setSide("comments"); setFocusComment(null); f = requestAnimationFrame(() => setFocusComment(h.replace(/^comment-/, ""))); };
    read();
    // (moving within the app changes the address without the browser saying so: the router says it instead)
    const events = ["hashchange", "popstate", "kanbo:crm-nav"];
    for (const e of events) window.addEventListener(e, read);
    return () => { cancelAnimationFrame(f); for (const e of events) window.removeEventListener(e, read); };
  }, []);

  const toTab = useCallback((t: string, open?: Id) => { setItem(open ?? null); go({ page: "record", slug: object.slug, id, ...(t === "overview" ? {} : { tab: t }) }, { replace: true }); }, [object.slug, id]);
  const toComment = useCallback((c: Id) => { setFocusComment(null); requestAnimationFrame(() => setFocusComment(c)); if (wide) setSide("comments"); else toTab("comments"); }, [wide, toTab]);
  const toRecord = useCallback((r: Id, siblings?: Id[]) => openRecordPage(crm, r, siblings), [crm]);
  const step = useCallback((r: Id) => {
    const slug = crm.object(crm.peek(r)?.objectId ?? "")?.slug ?? object.slug;
    go({ page: "record", slug, id: r, ...(route.tab ? { tab: route.tab } : {}) }, { replace: true });
  }, [crm, object.slug, route.tab]);

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target) || document.querySelector('[aria-modal="true"]')) return;
      const n = e.key === "j" ? 1 : e.key === "k" ? -1 : 0;
      if (!n) return;
      e.preventDefault();
      root.current?.querySelector<HTMLButtonElement>(`[data-step="${n}"]`)?.click();
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);

  // the tab you're on stays in sight on a narrow screen, where the row scrolls and the counts widen it as they come in (in the middle: the row fades at its ends)
  useEffect(() => {
    const f = requestAnimationFrame(() => root.current?.querySelector<HTMLElement>('.kcr-head [role="tab"][aria-selected="true"]')?.scrollIntoView?.({ inline: "center", block: "nearest" }));
    return () => cancelAnimationFrame(f);
  }, [tab, wide, counts]);

  const body = (which: string) => <TabBody id={which} item={item} record={record} setup={setup} focusComment={focusComment} onTab={toTab} onComment={toComment} onOpenRecord={toRecord} />;
  return (
    <div ref={root} className="kcr-page" data-wide={wide || undefined}>
      <header className="kcr-head">
        <div className="kcr-head-top">
          <nav className="kcr-crumb" aria-label="Breadcrumb"><a href={crmPath({ page: "object", slug: object.slug })} onClick={(e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return; e.preventDefault(); go({ page: "object", slug: object.slug }); }}><Icon name="chevronLeft" size={18} sw={1.75} /><ObjectIcon icon={object.icon} color={object.color} size={16} />{object.plural}</a></nav>
          <span className="kcr-grow" />
          <PrevNext record={record} onGo={step} />
        </div>
        <div className="kcr-head-main">
          <RecordTitle key={id} record={record} attrs={setup.attrs} canWrite={setup.canWrite} />
          <FavouriteStar id={record.id} />
          <span className="kcr-grow" />
          <RecordActions record={record} setup={setup} room={wide ? 5 : 3} onCustomise={crm.level({ objectId: object.id }) >= 3 ? () => setCustomise(true) : undefined} onDeleted={() => go({ page: "object", slug: object.slug })} />
        </div>
        <RecordTabs label={`${record.name || object.singular}: sections`} value={tab} onChange={(t) => toTab(t)}
          items={shown.map((t) => ({ id: t.id, label: t.label, href: crmPath({ page: "record", slug: object.slug, id, ...(t.id === "overview" ? {} : { tab: t.id }) }), ...(t.id === "comments" && open ? { count: open } : counts[t.id] ? { count: counts[t.id] } : {}) }))} />
      </header>
      <SameAs record={record} canWrite={setup.canWrite} />
      <div className="kcr-cols">
        <div className={cx("kcr-main", wide && "kcr-main-wide")} role="tabpanel" aria-label={shown.find((t) => t.id === tab)?.label}>
          <div className="kcr-read" key={tab}>{body(tab)}</div>
        </div>
        {wide && (
          <aside className="kcr-side" aria-label="Details and comments">
            <div className="kcr-side-h"><Segmented ariaLabel="Beside the page" value={side} onChange={(v) => { setSide(v); setFocusComment(null); }} options={[{ value: "details", label: "Details" }, { value: "comments", label: open ? `Comments ${open}` : "Comments" }]} /></div>
            <div className="kcr-side-b" key={side}>{body(side)}</div>
          </aside>
        )}
      </div>
      {customise && <PageLayoutEditor objectId={object.id} onClose={() => setCustomise(false)} />}
    </div>
  );
}
export default RecordPage;
