/* ============================================================
   KANBO CRM — one dashboard: its reports on a grid you arrange, a
   period for all of them, the records behind any value beside it, the
   builder to add and change them, and a full screen to present.
   ============================================================ */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Dashboard, Id, Report } from "../../../../supabase/functions/_shared/crm/types";
import { Button, EmptyState, IconButton } from "../../../components/primitives";
import { Icon } from "../../../components/primitives/Icon";
import { useToast } from "../../../components/Toast";
import { useCrm, useSide } from "../../data/store";
import { CrmPage, Menu, Skeleton } from "../../kit";
import { useOverlays } from "../../shell/overlays";
import { deleteSettled, deleteWaits, finishDeletes, isWaiting } from "../ask/later";
import { AccessSheet } from "./AccessSheet";
import type { PickedValue } from "./charts";
import { askAboutReport, blankReport, onReport, ownerColumn, PERIODS, tidy, withChanged, type CardConfig, type Draft, type Person } from "./config";
import { Presenter } from "./Presenter";
import { RecordsPanel } from "./RecordsPanel";
import { ReportBuilder } from "./ReportBuilder";
import { ReportCard, type CardActions, type CardReport } from "./ReportCard";
import { starterReports, TEMPLATES } from "./templates";
import { useArrange } from "./useArrange";
import { accessLabel, dashboardLevel, useDashboards } from "./useDashboards";
import { PHONE_BELOW } from "../../../lib/breakpoints";

const byPlace = (a: Report, b: Report) => a.layout.position - b.layout.position;

function useColumns(): [(el: HTMLDivElement | null) => void, number] {
  const [cols, setCols] = useState(3);
  const obs = useRef<ResizeObserver | null>(null);
  const ref = useCallback((el: HTMLDivElement | null) => {
    obs.current?.disconnect(); obs.current = null;
    if (!el) return;
    const read = () => { const w = el.clientWidth; if (w) setCols(w >= 1000 ? 3 : w >= 640 ? 2 : 1); };
    read();
    if (typeof ResizeObserver !== "undefined") { obs.current = new ResizeObserver(read); obs.current.observe(el); }
  }, []);
  return [ref, cols];
}

interface Chosen { period?: string; who?: Id }
function useKept(key: string): [Chosen, (c: Chosen) => void] {
  const [chosen, set] = useState<Chosen>(() => { try { const x = JSON.parse(sessionStorage.getItem(key) ?? "{}") as Chosen | null; return x && typeof x === "object" ? x : {}; } catch { return {}; } });
  return [chosen, (c) => { set(c); try { sessionStorage.setItem(key, JSON.stringify(c)); } catch { /* full or blocked: this page still has it */ } }];
}

export function DashboardPage({ dashboard }: { dashboard: Dashboard }) {
  const crm = useCrm();
  const toast = useToast();
  const boards = useDashboards();
  const level = dashboardLevel(crm, dashboard);
  const canEdit = level >= 2;
  const side = useSide<Report[]>(`dashboard:${dashboard.id}`, (b) => b.reports(dashboard.id));
  const gone = useRef(new Set<Id>());             // deleted, with Undo still on screen
  const goneKey = `reports:${crm.workspaceId}:${crm.me.id}`;
  const reports = useMemo(() => [...(side.data ?? [])].filter((r) => !gone.current.has(r.id) && !isWaiting(goneKey, r.id)).sort(byPlace) as CardReport[], [side.data, goneKey]);
  const [editing, setEditing] = useState<Draft | null>(null);
  const [picked, setPicked] = useState<(PickedValue & { id: Id; report: string; column?: CardConfig["metric"]["col"] | null }) | null>(null);
  // remembered while the browser is open: following a record and coming Back keeps them
  const [chosen, setChosen] = useKept(`kanbo-crm-dash:${dashboard.id}`);
  const period = chosen.period && PERIODS.some((p) => p.id === chosen.period) ? chosen.period : "own", who = chosen.who ?? "";
  const setPeriod = (v: string) => setChosen({ period: v, who }), setWho = (v: string) => setChosen({ period, who: v });
  const [access, setAccess] = useState(false), [filling, setFilling] = useState(false), [present, setPresent] = useState(false), [more, setMore] = useState(false), [adding, setAdding] = useState(false);
  const moreRef = useRef<HTMLButtonElement>(null), addRef = useRef<HTMLButtonElement>(null);
  const [grid, columns] = useColumns();
  const [wide, setWide] = useState(() => typeof window === "undefined" || window.innerWidth >= PHONE_BELOW);
  useEffect(() => { const f = () => setWide(window.innerWidth >= PHONE_BELOW); window.addEventListener("resize", f); return () => window.removeEventListener("resize", f); }, []);

  /* one person's side of it: every report with an owner, narrowed to theirs */
  const team = useMemo(() => crm.members.filter((m) => m.role !== "guest"), [crm.members]);      // a guest can't open the CRM, so nothing here is theirs
  const person = useMemo<Person | null>(() => { const m = team.find((x) => x.id === who); return m ? { id: m.id, name: m.name } : null; }, [team, who]);
  const people = useMemo(() => [...team].sort((a, b) => (a.id === crm.me.id ? -1 : b.id === crm.me.id ? 1 : a.name.localeCompare(b.name))), [team, crm.me.id]);
  const nobodys = person ? reports.filter((r) => !ownerColumn(crm, r.config)).length : 0;

  const range = period === "own" ? null : PERIODS.find((p) => p.id === period)?.range ?? null;

  /* what's open is what a question from here is about (a report being edited is shown over its own period) */
  const { askAbout } = useOverlays();
  const edited = editing?.id, looked = picked?.id;
  useEffect(() => { askAbout(edited ? askAboutReport(edited) : looked ? askAboutReport(looked, range, person) : null); return () => askAbout(null); }, [edited, looked, range, person, askAbout]);
  const reload = side.reload, setSide = side.set;
  // a teammate's change to a report isn't among what's heard live: read again when this window is come back to (what's here stays meanwhile)
  const lastLook = useRef(0);
  useEffect(() => {
    const look = () => { if (document.visibilityState === "hidden" || Date.now() - lastLook.current < 2000) return; lastLook.current = Date.now(); reload(); };
    window.addEventListener("focus", look); document.addEventListener("visibilitychange", look);
    return () => { window.removeEventListener("focus", look); document.removeEventListener("visibilitychange", look); };
  }, [reload]);
  const nextPlace = () => Math.max(-1, ...(side.data ?? []).map((r) => r.layout.position)) + 1;
  const put = useCallback((r: Report) => setSide((all) => { const list = all ?? []; return list.some((x) => x.id === r.id) ? list.map((x) => (x.id === r.id ? r : x)) : [...list, r]; }), [setSide]);

  // one deleted just before the browser was closed: isWaiting keeps it out of sight (touching the side here would throw away the load on its way)
  useEffect(() => { void finishDeletes(goneKey, (id) => crm.backend.deleteReport(id), { back: reload }); }, [goneKey, crm.backend, reload]);

  const latest = useRef(reports); latest.current = reports;
  const told = useRef(0);
  // moving one report saves each it passed: say what went wrong once
  const failed = useCallback((e: unknown, what: string) => { if (Date.now() - told.current > 1500) toast.error(e instanceof Error && e.message ? e.message : what); told.current = Date.now(); reload(); }, [toast, reload]);
  const patch = useCallback((id: Id, p: Partial<Pick<CardReport, "layout" | "config" | "name">>) => {
    const had = latest.current.find((r) => r.id === id);
    if (!had) return;
    put({ ...had, ...p });
    void (async () => {
      // the settings are saved whole: a teammate's change to another of them since this page was read stays
      const now = p.config && (await crm.backend.reports(had.dashboardId)).find((r) => r.id === id);
      return crm.backend.saveReport({ id, dashboardId: had.dashboardId, ...p, ...(now && p.config ? { config: withChanged(had.config, p.config, now.config as CardConfig) } : {}) });
    })().then(put, (e) => failed(e, "The change wasn't saved. Try again."));
  }, [crm.backend, put, failed]);
  const arrange = useCallback((order: Id[]) => {
    const at = new Map(order.map((id, i) => [id, i]));
    for (const r of latest.current) { const position = at.get(r.id); if (position != null && position !== r.layout.position) patch(r.id, { layout: { ...r.layout, position } }); }
  }, [patch]);
  const drag = useArrange(useMemo(() => reports.map((r) => r.id), [reports]), arrange);

  const add = useCallback(async (d: Draft, after?: Id) => {
    try {
      const saved = await crm.backend.saveReport({ dashboardId: dashboard.id, name: d.name, type: d.type, config: d.config, layout: { ...d.layout, position: nextPlace() } });
      const order = latest.current.map((r) => r.id).filter((x) => x !== saved.id), at = after ? order.indexOf(after) : -1;
      put(saved);
      // a copy sits beside its original
      if (at >= 0 && at < order.length - 1) { latest.current = [...latest.current.filter((r) => r.id !== saved.id), saved as CardReport]; order.splice(at + 1, 0, saved.id); arrange(order); }
      showCard(saved.id);
    }
    catch (e) { failed(e, "The report wasn't added. Try again."); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [crm.backend, dashboard.id, put, failed, side.data, arrange]);

  const actions = useMemo<CardActions>(() => ({
    edit: (id) => { const r = latest.current.find((x) => x.id === id); if (r) { setPicked(null); setEditing(r); } },
    patch,
    duplicate: (id) => { const r = latest.current.find((x) => x.id === id); if (r) void add({ ...r, id: undefined, name: `${r.name} copy` }, id); },
    remove: (id) => {
      const r = latest.current.find((x) => x.id === id);
      if (!r) return;
      let undone = false;
      gone.current.add(id); deleteWaits(goneKey, id); setSide((all) => [...(all ?? [])]);
      toast.action(`Deleted “${r.name}”.`, "Undo", () => { undone = true; gone.current.delete(id); deleteSettled(goneKey, id); setSide((all) => [...(all ?? [])]); }, {
        onExpire: () => {
          if (undone) return;
          crm.backend.deleteReport(id).then(() => { setSide((all) => all?.filter((x) => x.id !== id)); gone.current.delete(id); deleteSettled(goneKey, id); }, (e) => { gone.current.delete(id); deleteSettled(goneKey, id); failed(e, "The report wasn't deleted."); });
        },
      });
    },
    move: (id, by) => {
      const order = latest.current.map((r) => r.id), i = order.indexOf(id), j = i + by;
      if (i < 0 || j < 0 || j >= order.length) return;
      [order[i], order[j]] = [order[j], order[i]];
      arrange(order);
    },
    sendTo: (id, to) => {
      const r = latest.current.find((x) => x.id === id), name = crm.dashboards.find((d) => d.id === to)?.name ?? "the other dashboard";
      setSide((all) => all?.filter((x) => x.id !== id));
      crm.backend.saveReport({ id, dashboardId: to }).then(() => toast.success(`Moved “${r?.name ?? "Report"}” to ${name}.`), (e) => failed(e, "The report wasn't moved."));
    },
    pick: (id, p, name) => setPicked({ ...p, id, report: name, column: latest.current.find((x) => x.id === id)?.config.metric.col ?? null }),
    dragStart: drag.start,
  }), [patch, add, setSide, toast, crm.backend, crm.dashboards, failed, arrange, drag.start]);

  const elsewhere = useMemo(() => crm.dashboards.filter((d) => d.id !== dashboard.id && dashboardLevel(crm, d) >= 2).map((d) => ({ id: d.id, name: d.name })), [crm, dashboard.id]);
  const starred = crm.favorites.some((f) => f.kind === "dashboard" && f.refId === dashboard.id);
  const closeBuilder = useCallback(() => setEditing(null), []);
  const began = useRef<Draft | null>(null); if (began.current?.id !== editing?.id || !editing) began.current = editing;   // the report as it was when they started on it

  if (editing) {
    return <ReportBuilder draft={editing} dashboard={dashboard.name} onClose={closeBuilder}
      onSave={async (d) => {
        let made: Pick<Draft, "name" | "type" | "config" | "layout"> = d;
        const was = began.current, now = d.id && was ? (await crm.backend.reports(dashboard.id)).find((r) => r.id === d.id) as CardReport | undefined : undefined;
        if (was && now) {
          const { clash, ...both } = onReport({ ...was, config: tidy(crm, was.type, was.config) }, d, { ...now, config: tidy(crm, now.type, now.config) });
          if (clash) { began.current = now; put(now); throw new Error("Somebody else changed this report while you had it open. Save again to keep yours instead, or cancel to see theirs."); }
          made = { ...both, layout: now.layout };
        }
        const saved = await crm.backend.saveReport({ ...(d.id ? { id: d.id } : {}), dashboardId: dashboard.id, name: made.name, type: made.type, config: made.config, layout: d.id ? made.layout : { ...made.layout, position: nextPlace() } });
        put(saved); setEditing(null);
        if (!d.id) showCard(saved.id);
      }} />;
  }

  const byId = new Map(reports.map((r) => [r.id, r]));
  const templates = TEMPLATES.map((t) => ({ t, d: t.make(crm) })).filter((x) => !!x.d);
  return (
    <CrmPage
      crumbs={[{ label: "Reports", to: { page: "reports" } }]}
      title={<NameEditor key={dashboard.id} name={dashboard.name} canEdit={canEdit} onSave={(n) => boards.rename(dashboard, n)} />}
      actions={<>
        <IconButton icon="star" label={starred ? "Remove from favourites" : "Add to favourites"} pressed={starred} onClick={() => void crm.act.toggleFavorite("dashboard", dashboard.id)} />
        <IconButton ref={moreRef} icon="more" label="More for this dashboard" aria-haspopup="menu" aria-expanded={more} onClick={() => setMore(true)} />
        {reports.length > 0 && wide && <Button icon="play" onClick={() => { setPicked(null); setPresent(true); }}>Present</Button>}
        {canEdit && <Button ref={addRef} variant="primary" icon="plus" aria-haspopup="menu" aria-expanded={adding} aria-label="Add report" onClick={() => setAdding(true)}>{wide ? "Add report" : "Add"}</Button>}
      </>}
      toolbar={reports.length > 0 ? (
        <div className="kcg-bar">
          <label className="kcg-bar-period"><Icon name="calendar" size={14} /><span className="kcg-sr">Period for every report</span>
            <select className="kfield" data-size="sm" value={period} onChange={(e) => { setPicked(null); setPeriod(e.target.value); }}>
              <option value="own">{wide ? "Each report's own period" : "Own periods"}</option>
              {PERIODS.filter((p) => p.range && !("dir" in p.range && p.range.dir === "next")).map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>
          </label>
          {people.length > 1 && <label className="kcg-bar-period"><Icon name="user" size={14} /><span className="kcg-sr">Whose, for every report</span>
            <select className="kfield" data-size="sm" value={person ? who : ""} onChange={(e) => { setPicked(null); setWho(e.target.value); }}>
              <option value="">Everyone</option>
              {people.map((m) => <option key={m.id} value={m.id}>{m.name}{m.id === crm.me.id ? " (you)" : ""}</option>)}
            </select>
          </label>}
          {(period !== "own" || person) && <Button size="sm" variant="ghost" onClick={() => { setPicked(null); setChosen({}); }}>Reset</Button>}
          {nobodys > 0 && <span className="kcg-bar-hint">{nobodys === 1 ? "One report has no owner to go by, so it stays as it is." : `${nobodys} reports have no owner to go by, so they stay as they are.`}</span>}
          {period !== "own" && reports.some((r) => !r.config.range) && <span className="kcg-bar-hint">Reports set to all time stay as they are.</span>}
          <span className="kcg-bar-note">{accessLabel(crm, dashboard.access)}</span>
        </div>
      ) : undefined}>
      <div className="kcg-dash" data-panel={(!!picked && wide) || undefined}>
        {side.state === "error" && !side.data ? (
          <EmptyState title="This dashboard didn't load" body={side.error ?? "Check your connection and try again."} action={<Button onClick={reload}>Try again</Button>} />
        ) : !side.data ? <Skeleton rows={6} kind="cards" label="Loading the dashboard" /> : !reports.length ? (
          <EmptyState art="chart" title="Nothing on this dashboard yet" body={canEdit ? "Start with a set of reports built from your CRM, or make your own." : "When someone adds a report, it shows here."}
            action={canEdit ? <div className="kcg-row">
              <Button variant="primary" icon="sparkles" loading={filling} onClick={async () => { if (filling) return; setFilling(true); for (const [i, d] of starterReports(crm).entries()) { try { put(await crm.backend.saveReport({ dashboardId: dashboard.id, name: d.name, type: d.type, config: d.config, layout: { ...d.layout, position: i } })); } catch (e) { failed(e, "The reports weren't added."); break; } } setFilling(false); }}>Fill it for me</Button>
              <Button icon="plus" onClick={() => setEditing(blankReport(crm))}>Make a report</Button>
            </div> : undefined} />
        ) : (
          <div ref={grid} className="kcg-grid" data-dragging={!!drag.dragging || undefined} style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
            {drag.order.map((id, i) => { const r = byId.get(id); return r && (
              <ReportCard key={id} report={r} range={range} person={person} canEdit={canEdit} columns={columns} first={i === 0} last={i === drag.order.length - 1} dragging={drag.dragging === id} elsewhere={elsewhere} actions={actions} />
            ); })}
          </div>
        )}
        {drag.dragging && <div ref={drag.ghost} className="kcg-ghost" aria-hidden="true">{byId.get(drag.dragging)?.name}</div>}
        {picked && <RecordsPanel picked={picked} wide={wide} onClose={() => setPicked(null)} />}
      </div>
      <Menu anchorRef={addRef} open={adding} onClose={() => setAdding(false)} align="end" label="Add a report" search={false} width={280} items={[
        { id: "new", label: "Make your own", icon: "pen", onSelect: () => setEditing(blankReport(crm)) },
        ...templates.map(({ t, d }, i) => ({ id: t.id, label: t.label, icon: t.icon, divider: i === 0, onSelect: () => { void add(d!); } })),
      ]} />
      <Menu anchorRef={moreRef} open={more} onClose={() => setMore(false)} align="end" label="This dashboard" items={[
        ...(reports.length > 0 && !wide ? [{ id: "present", label: "Present", icon: "play", onSelect: () => setPresent(true) }] : []),
        ...(level >= 3 ? [{ id: "access", label: "Who can see this", icon: "users", onSelect: () => setAccess(true) }] : []),
        { id: "copy", label: "Duplicate", icon: "copy", onSelect: () => void boards.duplicate(dashboard) },
        ...(level >= 3 ? [{ id: "del", label: "Delete dashboard", icon: "trash", danger: true, divider: true, onSelect: () => void boards.remove(dashboard) }] : []),
      ]} />
      {access && <AccessSheet dashboard={dashboard} onClose={() => setAccess(false)} />}
      {present && <Presenter title={dashboard.name} reports={reports} range={range} person={person} onClose={() => setPresent(false)} />}
    </CrmPage>
  );
}

/** Bring a card just added into view. */
const showCard = (id: Id) => { window.setTimeout(() => document.querySelector(`[data-report="${id.replace(/["\\]/g, "\\$&")}"]`)?.scrollIntoView?.({ block: "nearest" }), 60); };

function NameEditor({ name, canEdit, onSave }: { name: string; canEdit: boolean; onSave(n: string): void }) {
  const [text, setText] = useState<string | null>(null);
  if (!canEdit) return <>{name}</>;
  if (text == null) return <button type="button" className="kcg-name" title="Rename" onClick={() => setText(name)}>{name}</button>;
  const done = (save: boolean) => { if (save && text.trim()) onSave(text); setText(null); };
  return <input className="kcg-name-in" autoFocus aria-label="Dashboard name" value={text} onChange={(e) => setText(e.target.value)} onFocus={(e) => e.target.select()} onBlur={() => done(true)}
    onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); done(true); } if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); done(false); } }} />;
}
