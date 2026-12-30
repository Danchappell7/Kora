/* ============================================================
   KANBO CRM: an object or a list, as a table or a board. Picks the view,
   works out which rows it shows and in what order, and holds what the
   parts share: what's ticked, what's open beside, what's being found.
   ============================================================ */
import { lazy, Suspense, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import { countConditions as countFinished, filterRows, forView, sortRows } from "../../../../supabase/functions/_shared/crm/filter";
import type { Attribute, ColumnRef, CrmList, CrmObject, CrmView, Id, Row, ViewColumn } from "../../../../supabase/functions/_shared/crm/types";
import { useToast } from "../../../components/Toast";
import { Button, EmptyState, IconButton } from "../../../components/primitives/kit";
import type { Crm, CrmRoute, MenuItem } from "../../contracts";
import { CrmPage, Menu, ObjectIcon, OptionPill, RecordPicker, Skeleton } from "../../kit";
import { useCrm, useLookups, useNow, useRows, useSide } from "../../data/store";
import { go } from "../../router";
import { useBeside, useOverlays } from "../../shell/overlays";
import { emailHere } from "../email/mayConnect";
import { rememberSiblings } from "../record/siblings";
import { BoardView, type BoardHandle } from "./BoardView";
import { intoPanel, onRow } from "./beside";
import { canBoard, type BoardConfig } from "./boardModel";
import { BulkBar, useRowActions } from "./BulkBar";
import { makeQuickFilter } from "./cellText";
import { NAME, visibleColumns } from "./columns";
import { rowId } from "./lines";
import { pruneSelected } from "./selection";
import { TableView, article, type TableHandle } from "./TableView";
import { SaveBar, Toolbar, countConditions } from "./Toolbar";
import { directAttr, plural, startingValues, useCollectionInfo } from "./useCollection";
import { putOnce } from "./once";
import { lastView, rememberView, useViewDraft } from "./viewDraft";
import { ViewsBar, boardAttrs } from "./ViewsBar";
import { leftHere, nowhere, useLeaveHere } from "./visit";
import "./table.css";

const ShareSheet = lazy(() => import("./ShareSheet").then((m) => ({ default: m.ShareSheet })));
const ExportDialog = lazy(() => import("../settings/ExportDialog").then((m) => ({ default: m.ExportDialog })));

/** How long Find may read rows for before it lets the page breathe. */
const FIND_MS = 40;

export interface CollectionPageProps { route: Extract<CrmRoute, { page: "object" | "list" }> }

export function CollectionPage({ route }: CollectionPageProps): JSX.Element {
  const crm = useCrm();
  const list = route.page === "list" ? crm.list(route.id) ?? null : null;
  const object = route.page === "object" ? crm.object(route.slug) : list ? crm.object(list.objectId) : undefined;
  if (!object || (route.page === "list" && !list)) {
    return <Notice title={route.page === "list" ? "This list isn't here" : "There's nothing at this address"} body={route.page === "list" ? "It may have been deleted, or it hasn't been shared with you." : "The object may have been renamed or deleted."} action={<Button onClick={() => go({ page: "home" })}>Go to CRM home</Button>} />;
  }
  if (crm.level({ objectId: object.id }) < 1 || (list && crm.level({ listId: list.id }) < 1)) {
    return <Notice title={`You don't have access to ${list ? list.name : object.plural.toLowerCase()}`} body="An admin can change that in CRM settings." action={<Button onClick={() => go({ page: "home" })}>Go to CRM home</Button>} />;
  }
  if (!object.enabled || list?.archived) {
    const name = list?.archived ? list.name : object.plural, manage = list?.archived ? crm.level({ listId: list.id }) === 3 : crm.isAdmin;
    return <Notice title={list?.archived ? `${name} is archived` : `${name} are switched off`} body={list?.archived ? "Everything in it is safe. Bring the list back to use it again." : "The records are safe. Switch the object back on to use it again."}
      action={manage ? <Button variant="primary" onClick={() => go({ page: "settings", section: list?.archived ? "lists" : "objects", id: list?.archived ? list.id : object.id })}>Open settings</Button> : undefined} />;
  }
  return <Collection key={list ? `l:${list.id}` : `o:${object.id}`} crm={crm} object={object} list={list} viewId={route.view} />;
}
export default CollectionPage;

const Notice = (p: { title: string; body: string; action?: JSX.Element }) => <div className="kct-notice"><EmptyState title={p.title} body={p.body} action={p.action} /></div>;

const ART: Record<string, "users" | "briefcase" | "target"> = { people: "users", companies: "briefcase", deals: "target" };

/** What a table shows before anyone has made a view: the name and the attributes most worth seeing. */
export function starterColumns(attrs: Attribute[]): ViewColumn[] {
  const worth = (a: Attribute) => (a.listId ? 0 : 10) + (a.type === "status" ? 0 : a.type === "currency" || a.type === "email" || a.type === "domain" ? 1 : a.type === "record" || a.type === "user" ? 2 : a.type === "interaction" ? (a.config.comms === "last" ? 3 : 99) : a.type === "strength" ? 99 : 5);
  const picked = attrs.filter((a) => a.slug !== "name" || a.listId).map((a, i) => ({ a, w: worth(a), i })).filter((x) => x.w < 90).sort((x, y) => x.w - y.w || x.i - y.i).slice(0, 7);
  return [{ col: NAME }, ...picked.map(({ a }) => ({ col: { attr: a.id } as ColumnRef }))];
}

function Collection({ crm, object, list, viewId }: { crm: Crm; object: CrmObject; list: CrmList | null; viewId?: Id }) {
  const c = useCollectionInfo(crm, object, list), overlays = useOverlays(), toast = useToast();
  /* ---- the view ---- */
  const saved = crm.viewsOf(c.src);
  const provisional = !saved.length;
  const starter = useMemo<CrmView>(() => ({
    id: `new:${c.key}`, workspaceId: crm.workspaceId, objectId: list ? null : object.id, listId: list?.id ?? null, name: list ? list.name : `All ${object.plural.toLowerCase()}`, kind: "table",
    config: { columns: starterColumns(c.attrs), filter: null, sorts: [], groupBy: null }, position: 0, personal: false, createdBy: null,
  }), [c, crm.workspaceId, list, object]);
  const views = useMemo(() => (provisional ? [starter] : saved), [provisional, starter, saved]);
  const view = views.find((v) => v.id === viewId) ?? views.find((v) => v.id === lastView(c.key)) ?? views[0];
  const draft = useViewDraft(view, crm.me.id), { config } = draft;
  const routeOf = useCallback((id: Id): CrmRoute => (list ? { page: "list", id: list.id, view: id } : { page: "object", slug: object.slug, view: id }), [list, object.slug]);
  const lost = !!viewId && viewId !== view.id;
  useEffect(() => {
    if (!lost) return;
    toast.toast("That view isn't here any more.");
    go(provisional ? (list ? { page: "list", id: list.id } : { page: "object", slug: object.slug }) : routeOf(view.id), { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lost]);
  useEffect(() => { if (!provisional) rememberView(c.key, view.id); }, [provisional, c.key, view.id]);
  const openView = useCallback((id: Id) => go(routeOf(id), { replace: true }), [routeOf]);

  /* ---- the rows ---- */
  const { rows, state, loaded, retry } = useRows(c.src);
  useNow(60_000);                                                              // "today", "3 days in Lead" and the like move on by themselves
  const look = useLookups(), ctx = forView(look.base), every = forView(look.ctx);   // (every: for what's worked out over all the rows)
  const revs = useRef({ ctx, n: 0 });
  if (revs.current.ctx !== ctx) revs.current = { ctx, n: revs.current.n + 1 };
  const rev = revs.current.n;
  const finding = `find:${crm.me.id}:${view.id}`, [quick, setQuick] = useState(() => leftHere<string>(finding) ?? ""), find = useDeferredValue(quick), quickRef = useRef<HTMLInputElement>(null);
  useLeaveHere(finding, quick);
  const finder = useRef(makeQuickFilter());
  const filtered = useMemo(() => (config.filter?.items.length ? filterRows(rows, config.filter, every) : rows), [rows, config.filter, every]);
  const sorted = useMemo(() => (config.sorts.length ? sortRows(filtered, config.sorts, every) : filtered), [filtered, config.sorts, every]);
  const findIn = useMemo(() => visibleColumns(config.columns).map((x) => x.col), [config.columns]);
  // tens of thousands of rows are read a little at a time, so the letters being typed don't wait for it
  const [turn, setTurn] = useState(0);
  const shown = useMemo(() => finder.current(sorted, find, findIn, every, FIND_MS), [sorted, find, findIn, every, turn]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (finder.current.done) return; const t = window.setTimeout(() => setTurn((n) => n + 1), 0); return () => window.clearTimeout(t); });
  // rows, or linked records the filter, the sort or Find goes by, are still on their way: what's shown is part of the answer, and nothing may take it for all of it
  const partial = state === "loading" || look.state() === "loading" || !finder.current.done;

  /* ---- shared by table and board ---- */
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const order = useRef<Row[]>([]);
  const [total, setTotal] = useState(0);
  const partNow = useRef(partial), [whole, setWhole] = useState(true); partNow.current = partial;
  const onOrder = useCallback((next: Row[]) => {
    order.current = next;
    setTotal(next.length);
    if (!partNow.current) setSelected((s) => pruneSelected(s, next.map(rowId)));
    rememberSiblings([...new Set(next.map((r) => r.record.id))]);
  }, []);
  // (a ticked row that isn't there yet may still come; `whole`: it's all here, and `order` has it)
  useEffect(() => { setWhole(!partial); if (!partial) setSelected((s) => pruneSelected(s, order.current.map(rowId))); }, [partial]);
  const picked = useCallback(() => { const seen = new Set<string>(); return order.current.filter((r) => { const id = rowId(r); if (!selected.has(id) || seen.has(id)) return false; seen.add(id); return true; }); }, [selected]);
  const clear = useCallback(() => setSelected((s) => (s.size ? new Set<string>() : s)), []);
  useEffect(() => { clear(); }, [view.id, draft.kind, clear]);
  // ⌘K and the single keys act on what's ticked
  const { setSelection } = overlays;
  useEffect(() => {
    const some = selected.size ? picked() : [];
    setSelection(some.length ? { src: c.src, recordIds: [...new Set(some.map((r) => r.record.id))], entryIds: some.flatMap((r) => (r.entry ? [r.entry.id] : [])) } : null);
  }, [selected, picked, setSelection, c.src]);
  useEffect(() => () => setSelection(null), [setSelection]);

  /* ---- the record beside the table (beside.ts says how the keyboard gets there and back). It follows the cursor, the cursor
     follows its own next and previous, and when it closes the keyboard is on the row it was at ---- */
  const body = useRef<HTMLDivElement>(null), table = useRef<TableHandle>(null), board = useRef<BoardHandle>(null);
  const beside = useBeside(), [ours, setOurs] = useState(false), peeked = ours ? beside : null, peekNow = useRef(peeked), asked = useRef<Id | null>(null);
  peekNow.current = peeked;
  useEffect(() => { if (!beside) setOurs(false); }, [beside]);
  const peek = useCallback((id: Id, ids?: Id[], tab?: string) => {
    asked.current = id; setOurs(true);
    overlays.peekRecord(id, ids ?? [...new Set(order.current.map((r) => r.record.id))], tab ? { tab } : undefined);
  }, [overlays]);
  const onPeek = useCallback((row: Row, ids: Id[], again?: boolean) => {
    if (peekNow.current !== row.record.id) peek(row.record.id, ids); else if (again) intoPanel(); else overlays.closePeek();
  }, [overlays, peek]);
  useEffect(() => {
    if (peeked === asked.current) return;                                      // it's where the cursor sent it
    asked.current = peeked;
    const rowsHere = table.current ?? board.current, at = document.activeElement;
    if (peeked) rowsHere?.follow(peeked);
    else if (at === document.body || (body.current?.contains(at) && !onRow(at) && !at?.closest("[data-kct-editor],.kct-bulk"))) rowsHere?.focus(true);
  }, [peeked]);
  // open comments by record, what's been said about its place in a list too: a click opens them all together
  const { data: comments } = useSide(`table-comments:${object.id}`, (b) => b.commentCounts({ objectId: object.id }), { what: "comments" });
  const onComments = useCallback((row: Row) => peek(row.record.id, undefined, "comments"), [peek]);
  const follow = useRef(0);
  const onActive = useCallback((row: Row | null, gone: boolean) => {
    window.clearTimeout(follow.current);
    // (`gone`: the row you were on went, and the next one took its place. What you were reading stays, and says so)
    if (!row || gone || !peekNow.current || row.record.id === peekNow.current) return;
    follow.current = window.setTimeout(() => {
      if (!peekNow.current) return;
      const had = document.activeElement as HTMLElement | null;
      peek(row.record.id);
      window.setTimeout(() => { if (had?.isConnected && body.current?.contains(had) && document.activeElement !== had && !body.current.contains(document.activeElement)) had.focus({ preventScroll: true }); }, 0);
    }, 140);
  }, [peek]);
  useEffect(() => () => window.clearTimeout(follow.current), []);

  // an arrow while the keyboard is nowhere in particular (you've only just come here, with G D say) steps into the rows
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !e.key.startsWith("Arrow") || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey || !nowhere() || !order.current.length || document.querySelector('[aria-modal="true"]')) return;
      const rowsHere = table.current ?? board.current;
      if (rowsHere) { e.preventDefault(); rowsHere.focus(); }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);
  // the bar for ticked rows takes the keyboard's place with it when it goes: hand it back to the rows
  const ticking = useRef(false);
  useEffect(() => {
    const had = ticking.current;
    ticking.current = selected.size > 0;
    if (!had || selected.size) return;
    const t = window.setTimeout(() => { if (document.activeElement === document.body) (table.current ?? board.current)?.focus(); }, 60);
    return () => window.clearTimeout(t);
  }, [selected]);

  const [exporting, setExporting] = useState<{ rows?: Row[] } | null>(null);
  const actions = useRowActions(c, ctx, (r) => setExporting({ rows: r }), clear);

  /* ---- the page's own buttons ---- */
  const moreAt = useRef<HTMLButtonElement>(null), [more, setMore] = useState(false);
  const shareAt = useRef<HTMLButtonElement>(null), [sharing, setSharing] = useState(false);
  const canAdd = list ? c.level >= 2 : c.recordLevel >= 2;
  const isBoard = draft.kind === "board", boardAttr = isBoard ? directAttr(c, config.groupBy) : null, boardOn = !!boardAttr && canBoard(boardAttr);
  const filters = countConditions(config.filter, ctx);
  const newAt = useRef<HTMLElement | null>(null), [picking, setPicking] = useState(false);
  const startNew = (e: { currentTarget: HTMLElement }) => {
    if (!list) { overlays.createRecord({ objectId: object.id, values: startingValues(c, config).record }); return; }
    // a list is for what you have already: it starts with finding one, with "make a new one" in the same place. In the table or on the
    // board, or under the button when there's no place for one there
    if ((isBoard ? board : table).current?.startNew()) return;
    newAt.current = e.currentTarget; setPicking(true);
  };
  const addPicked = (ids: Id[]) => { setPicking(false); putOnce(ids, rows, title, toast, addAll); };
  const addAll = (ids: Id[]) => {
    const values = startingValues(c, config).entry, name = ids.length === 1 ? crm.peek(ids[0])?.name : undefined;
    void crm.act.saveEntries(list!.id, ids.map((recordId) => ({ recordId, values }))).then(() => toast.success(`${name || (ids.length === 1 ? `1 ${object.singular.toLowerCase()}` : plural(ids.length, object))} added to ${title}`), () => { /* the store has said why */ });
  };
  const starred = list ? crm.favorites.some((f) => f.kind === "list" && f.refId === list.id) : false;
  const settings: CrmRoute = list ? { page: "settings", section: "lists", id: list.id } : { page: "settings", section: "objects", id: object.id };
  const moreItems: MenuItem[] = [
    ...(canAdd ? [{ id: "import", label: "Import a spreadsheet", icon: "folder", onSelect: () => go(list ? { page: "import", listId: list.id } : { page: "import", objectSlug: object.slug }) }] : []),
    { id: "export", label: "Export", icon: "arrowUpRight", onSelect: () => setExporting({}) },
    // where the header hasn't the room for its own button
    ...(more && shareAt.current && !shareAt.current.offsetWidth ? [{ id: "share", label: "Share", icon: "users", onSelect: () => setSharing(true) }] : []),
    ...(!list ? [{ id: "twins", label: "Find duplicates", icon: "copy", onSelect: () => overlays.openDuplicates(object.id) }] : []),
    ...(list ? [{ id: "fav", label: starred ? "Remove from favourites" : "Add to favourites", icon: "star", onSelect: () => { void crm.act.toggleFavorite("list", list.id); } }] : []),
    ...(c.level === 3 || crm.isAdmin ? [{ id: "settings", label: list ? "List settings" : `${object.singular} attributes and settings`, icon: "settings", divider: true, onSelect: () => go(settings) }] : []),
  ];
  const title = list ? list.name : object.plural;
  const tools = useRef<HTMLDivElement>(null);
  const onFilterAdded = useCallback(() => {
    // once the menu it came from has closed and handed focus back; then straight to what it should match
    window.setTimeout(() => {
      const chips = tools.current?.querySelectorAll<HTMLElement>('[role="group"][aria-label="Filters"] button[aria-haspopup="dialog"][title]');
      chips?.[chips.length - 1]?.click();
      window.setTimeout(() => { const lines = document.querySelectorAll("[data-kpop-panel] .kck-fpop-line"); lines[lines.length - 1]?.querySelector<HTMLElement>("input,button,select,[tabindex]")?.focus(); }, 60);
    }, 60);
  }, []);

  // rows off screen don't exist for the browser's own find, so ⌘F looks through the view instead; twice, and the browser has it
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "f" && document.activeElement !== quickRef.current) { e.preventDefault(); quickRef.current?.focus(); quickRef.current?.select(); }
  };

  // people and companies can arrive by themselves, once there's a mailbox to read them from
  const byEmail = !list && canAdd && crm.functions && emailHere(crm) && (object.slug === "people" || object.slug === "companies") && !crm.mailboxes.some((m) => m.userId === crm.me.id);
  const nothing = !rows.length, noMatch = !nothing && !shown.length && (filters > 0 || !!find.trim());
  // how many are left, said once the typing (or the filter) has settled, for whoever can't see the rows go
  const narrowed = countFinished(config.filter, ctx) > 0, question = JSON.stringify([find.trim(), narrowed && config.filter]);
  const [said, setSaid] = useState(""), answer = useRef(""), answered = useRef<string | null>(null);
  answer.current = noMatch ? "Nothing matches" : `${narrowed || find.trim() ? `${shown.length.toLocaleString("en-GB")} of ` : ""}${plural(rows.length, object)}`;
  useEffect(() => {
    if ((answered.current ??= question) === question || partial) return;
    setSaid("");
    const t = window.setTimeout(() => { answered.current = question; setSaid(answer.current); }, 700);
    return () => window.clearTimeout(t);
  }, [question, partial]);
  const common = {
    c, draft, shown, ctx, every, rev, loading: !partial ? null : state === "loading" ? loaded : shown.length, selected, onSelect: setSelected, peekedId: peeked, onPeek, comments, onComments, rowActions: actions.menu, onOrder, onActive,
  };
  const main = () => {
    if (nothing && state === "loading") return <div className="kct-wait"><Skeleton rows={12} kind={isBoard ? "cards" : "rows"} label={`Loading ${title.toLowerCase()}`} /></div>;
    if (nothing && state === "error") return <EmptyState title={`${title} didn't load`} body="Check your connection, then try again. Nothing has been lost." action={<Button onClick={retry}>Try again</Button>} />;
    // an empty board still shows its columns: that's where the first one goes
    if (nothing && !list && !(isBoard && boardOn)) {
      const one = object.singular.toLowerCase(), many = object.plural.toLowerCase(), stages = object.slug === "deals" ? c.attrs.find((a) => a.type === "status")?.config.options?.filter((o) => !o.archived) : undefined;
      return <EmptyState art={ART[object.slug] ?? "layers"} title={`No ${many} yet`} body={!canAdd ? "They'll show here once someone adds them." : byEmail ? `Connect your email and Kanbo adds the ${many} you're in touch with. Or add them yourself.` : stages ? "A deal moves along these stages, from the first hello to won or lost." : `Add your first ${one}, or bring them in from a spreadsheet.`}
        action={<div className="kct-emptyfoot">
          {!!stages?.length && <ol className="kct-stages" aria-label="Stages">{stages.map((o) => <li key={o.id}><OptionPill option={o} dot /></li>)}</ol>}
          {canAdd && <div className="kct-emptybtns">{byEmail && <Button variant="primary" icon="mail" onClick={() => go({ page: "settings", section: "email" })}>Connect email</Button>}<Button variant={byEmail ? undefined : "primary"} icon="plus" onClick={startNew}>New {one}</Button><Button onClick={() => go({ page: "import", objectSlug: object.slug })}>Import a spreadsheet</Button></div>}
        </div>} />;
    }
    if (isBoard && !boardOn) {
      const by = boardAttrs(c);
      return <EmptyState title="What should the columns be?" body={by.length ? "A board has a column for each option of a status or select." : "A board needs a status or select attribute, and there isn't one yet. You can add one in settings."}
        action={by.length ? <div className="kct-emptybtns">{by.slice(0, 5).map((a) => <Button key={a.id} onClick={() => draft.update({ groupBy: { attr: a.id }, hiddenGroups: undefined, collapsedGroups: undefined })}>{a.title}</Button>)}</div> : c.level === 3 ? <Button onClick={() => go(settings)}>Open settings</Button> : undefined} />;
    }
    const none = noMatch ? (
      <EmptyState art="search" title="Nothing matches" body={find.trim() ? `No ${object.plural.toLowerCase()} here with “${find.trim()}”.` : `None of the ${rows.length.toLocaleString("en-GB")} ${object.plural.toLowerCase()} match this view's filters.`}
        action={<div className="kct-emptybtns">{find.trim() && <Button onClick={() => setQuick("")}>Clear the search</Button>}{filters > 0 && <Button onClick={() => draft.update({ filter: null } as Partial<BoardConfig>)}>Clear the filters</Button>}</div>} />
    ) : nothing ? (
      <EmptyState art="layers" title={object.slug === "people" ? `Nobody is in ${title} yet` : `No ${object.plural.toLowerCase()} in ${title} yet`} body={canAdd ? `Find ${object.plural.toLowerCase()} to add here, or tick some in the ${object.plural} table and choose Add to list.` : "It'll fill up once someone does."}
        action={canAdd ? <div className="kct-emptybtns"><Button icon="plus" onClick={startNew}>Add {article(object.singular)}</Button><Button onClick={() => go({ page: "import", listId: list!.id })}>Import a spreadsheet</Button></div> : undefined} />
    ) : null;
    return isBoard
      ? noMatch && !partial ? none : <BoardView key={`${view.id}:${boardAttr!.id}`} ref={board} attr={boardAttr!} rows={rows} {...common} />
      : <TableView key={view.id} ref={table} viewId={view.id} viewName={view.name} rows={rows} quick={find} empty={none} onFilterAdded={onFilterAdded} {...common} />;
  };

  return (
    <>
      <CrmPage fill title={title} icon={<ObjectIcon icon={list ? list.icon : object.icon} color={list ? list.color : object.color} size={20} />}
        crumbs={list ? [{ label: object.plural, to: { page: "object", slug: object.slug } }] : undefined}
        actions={<>
          {canAdd && <Button variant="primary" size="sm" icon="plus" onClick={startNew}>{list ? `Add ${article(object.singular)}` : `New ${object.singular.toLowerCase()}`}</Button>}
          <Button ref={shareAt} variant="ghost" size="sm" icon="users" className="kct-sharebtn" aria-haspopup="dialog" onClick={() => setSharing(true)}>Share</Button>
          <IconButton ref={moreAt} icon="more" size="sm" label={`More for ${title}`} aria-haspopup="menu" aria-expanded={more} onClick={() => setMore(true)} />
        </>}
        toolbar={
          <div ref={tools} className="kct-top">
            <div className="kct-viewrow">
              <ViewsBar c={c} views={views} view={view} draft={draft} provisional={provisional} routeOf={routeOf} onOpen={openView} />
              {draft.dirty && <SaveBar c={c} view={view} views={views} draft={draft} provisional={provisional} onSaved={openView} />}
            </div>
            <Toolbar c={c} draft={draft} ctx={ctx} quick={quick} onQuick={setQuick} quickRef={quickRef} matches={shown.length} counting={partial} total={rows.length} />
          </div>
        }>
        <div ref={body} className="kct-main" data-selecting={selected.size > 0 || undefined} onKeyDown={onKeyDown}>
          {(state === "error" || look.state() === "error") && !nothing && <p className="kct-stale" role="status">Some rows didn't load, so what you see may not be everything. <button type="button" className="kct-textbtn" onClick={() => { if (state === "error") retry(); look.retry(); }}>Try again</button></p>}
          {main()}
          {/* (once rows have come or gone it isn't true any more) */}
          <p className="sr-only" role="status">{partial || said === answer.current ? said : ""}</p>
          <BulkBar c={c} count={selected.size} total={total} rows={picked} loading={partial} actions={actions} onClear={clear} />
        </div>
      </CrmPage>
      <Menu anchorRef={moreAt as RefObject<HTMLElement>} open={more} onClose={() => setMore(false)} align="end" items={moreItems} label={title} />
      {actions.dialog}
      {picking && list && <RecordPicker objectIds={[object.id]} value={[]} allowCreate open anchorRef={newAt} onChange={addPicked} onClose={() => setPicking(false)} />}
      {sharing && <Suspense fallback={null}><ShareSheet c={c} view={view} to={routeOf(view.id)} unsaved={draft.dirty} provisional={provisional} onClose={() => setSharing(false)} /></Suspense>}
      {exporting && <Suspense fallback={null}><ExportDialog src={c.src} view={{ name: view.name, config }} rows={exporting.rows ?? order.current} loading={!exporting.rows && (partial || !whole)} missing={!exporting.rows && look.state() === "error" ? look.retry : null} onClose={() => setExporting(null)} /></Suspense>}
    </>
  );
}
