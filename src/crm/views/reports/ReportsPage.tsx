/* ============================================================
   KANBO CRM — Reports: the workspace's dashboards, and the first one
   made in a click from the real model.
   ============================================================ */
import { useEffect, useMemo, useRef, useState } from "react";
import type { Dashboard, Id, Report } from "../../../../supabase/functions/_shared/crm/types";
import { Button, EmptyState, IconButton } from "../../../components/primitives";
import { Icon } from "../../../components/primitives/Icon";
import type { CrmRoute } from "../../contracts";
import { useCrm, useSide } from "../../data/store";
import { CrmPage, Menu, Skeleton } from "../../kit";
import { CrmLink, go } from "../../router";
import { AccessSheet } from "./AccessSheet";
import { finishDeletes, isWaiting } from "../ask/later";
import { headlineLabel, headlines, periodLabel, sourceGone, typeInfo, type CardConfig } from "./config";
import { DashboardPage } from "./DashboardPage";
import { formatNumber, plural } from "./format";
import { starterReports } from "./templates";
import { accessLabel, dashboardLevel, useDashboards } from "./useDashboards";
import { useCard } from "./useCard";
import "./reports.css";

export interface ReportsPageProps { route: Extract<CrmRoute, { page: "reports" }> }
export function ReportsPage({ route }: ReportsPageProps) {
  const crm = useCrm();
  const visible = useMemo(() => [...crm.dashboards].filter((d) => dashboardLevel(crm, d) >= 1).sort((a, b) => a.position - b.position), [crm]);
  const at = route.id ? visible.find((d) => d.id === route.id) : undefined;
  // one just made arrives with the model a moment after its address does
  const [waited, setWaited] = useState(false);
  useEffect(() => { setWaited(false); const t = window.setTimeout(() => setWaited(true), 2500); return () => window.clearTimeout(t); }, [route.id]);
  if (at) return <DashboardPage key={at.id} dashboard={at} />;
  if (route.id) {
    return (
      <CrmPage crumbs={[{ label: "Reports", to: { page: "reports" } }]} title="Dashboard">
        {waited ? <EmptyState art="chart" title="This dashboard isn't here" body="It may have been deleted, or it's not shared with you." action={<Button onClick={() => go({ page: "reports" })}>See all dashboards</Button>} /> : <Skeleton rows={6} kind="cards" label="Loading the dashboard" />}
      </CrmPage>
    );
  }
  return <DashboardList dashboards={visible} />;
}

function DashboardList({ dashboards }: { dashboards: Dashboard[] }) {
  const crm = useCrm();
  const boards = useDashboards();
  const [busy, setBusy] = useState<"starter" | "blank" | null>(null);
  const starter = useMemo(() => starterReports(crm), [crm]);
  useEffect(() => { void finishDeletes(`reports:${crm.workspaceId}:${crm.me.id}`, (id) => crm.backend.deleteReport(id)); }, [crm.backend, crm.workspaceId, crm.me.id]);
  const make = async (kind: "starter" | "blank") => { setBusy(kind); await boards.create(kind === "starter" ? "Sales overview" : "New dashboard", kind === "starter" ? starter : []); setBusy(null); };
  if (!dashboards.length) {
    return (
      <CrmPage title="Reports" icon={<Icon name="chart" size={16} sw={1.75} />}>
        <EmptyState art="chart" size="lg" title="See how it's going" body="One click makes a dashboard from your own records. Change anything afterwards."
          action={<div className="kcg-first">
            <div className="kcg-row"><Button variant="primary" icon="sparkles" loading={busy === "starter"} disabled={!!busy || !starter.length} onClick={() => void make("starter")}>Make my first dashboard</Button>
              <Button loading={busy === "blank"} disabled={!!busy} onClick={() => void make("blank")}>Start from empty</Button></div>
            {starter.length > 0 && <ul aria-label="What's on it">{starter.map((d) => <li key={d.name}><Icon name={typeInfo(d.type).icon} size={14} />{d.name}</li>)}</ul>}
          </div>} />
      </CrmPage>
    );
  }
  return (
    <CrmPage title="Reports" icon={<Icon name="chart" size={16} sw={1.75} />} actions={<>
      {starter.length > 0 && <Button icon="sparkles" loading={busy === "starter"} disabled={!!busy} aria-label="Start from an example dashboard" title="Makes a sales overview from your own records" onClick={() => void make("starter")}><span className="kcg-word">Start from an example</span><span className="kcg-word-s">Example</span></Button>}
      <Button variant="primary" icon="plus" loading={busy === "blank"} disabled={!!busy} aria-label="New dashboard" onClick={() => void make("blank")}>New<span className="kcg-word">&nbsp;dashboard</span></Button>
    </>}>
      <ul className="kcg-boards">{dashboards.map((d) => <DashboardTile key={d.id} dashboard={d} />)}</ul>
    </CrmPage>
  );
}

type Shown = Omit<Report, "config"> & { id: Id; config: CardConfig };
/** One figure from a dashboard, as its own card there has it. Nothing at all when it can't be worked out. */
function Headline({ report }: { report: Shown }) {
  const crm = useCrm();
  const { result, state, gone } = useCard(report);
  if (gone || state === "error") return null;
  const v = result?.total, label = headlineLabel(crm, report), when = periodLabel(report.config.range);
  return (
    <span className="kcg-tile-fig">
      <b>{result ? formatNumber(v, result.format, v != null && Math.abs(v) >= 1e7 ? "short" : "full") : <i aria-label="Working it out" />}</b>
      <span>{label}</span>
      {report.config.range && !label.toLowerCase().includes(when.toLowerCase()) && <small>{when}</small>}
    </span>
  );
}

function DashboardTile({ dashboard: d }: { dashboard: Dashboard }) {
  const crm = useCrm();
  const boards = useDashboards();
  const side = useSide<Report[]>(`dashboard:${d.id}`, (b) => b.reports(d.id));
  const [menu, setMenu] = useState(false), [access, setAccess] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const starred = crm.favorites.some((f) => f.kind === "dashboard" && f.refId === d.id);
  const full = dashboardLevel(crm, d) >= 3;
  const reports = useMemo(() => [...(side.data ?? [])].filter((r) => !isWaiting(`reports:${crm.workspaceId}:${crm.me.id}`, r.id)).sort((a, b) => a.layout.position - b.layout.position) as Shown[], [side.data, crm.workspaceId, crm.me.id]);
  const top = useMemo(() => headlines(reports.filter((r) => !sourceGone(crm, r.config))), [reports, crm]);
  return (
    <li className="kcg-tile">
      <CrmLink to={{ page: "reports", id: d.id }} className="kcg-tile-link">
        <span className="kcg-tile-name">{d.name}</span>
        <span className="kcg-tile-meta">{side.data ? `${plural(reports.length, "report")} · ` : side.state === "error" ? "Its reports didn't load. Open it to try again." : "Loading · "}{side.state === "error" && !side.data ? "" : accessLabel(crm, d.access)}</span>
        {top.length > 0 && <span className="kcg-tile-top">{top.map((r) => <Headline key={r.id} report={r} />)}</span>}
        <span className="kcg-tile-list">{reports.slice(0, 4).map((r) => <span key={r.id}><Icon name={typeInfo(r.type).icon} size={14} />{r.name}</span>)}{reports.length > 4 && <span>and {reports.length - 4} more</span>}{side.data && !reports.length && <span>Nothing on it yet</span>}</span>
      </CrmLink>
      <div className="kcg-tile-tools">
        <IconButton size="sm" icon="star" label={starred ? `Remove ${d.name} from favourites` : `Add ${d.name} to favourites`} pressed={starred} onClick={() => void crm.act.toggleFavorite("dashboard", d.id)} />
        <IconButton ref={btn} size="sm" icon="more" label={`More for ${d.name}`} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(true)} />
      </div>
      <Menu anchorRef={btn} open={menu} onClose={() => setMenu(false)} align="end" label={`More for ${d.name}`} items={[
        ...(full ? [{ id: "access", label: "Who can see this", icon: "users", onSelect: () => setAccess(true) }] : []),
        { id: "copy", label: "Duplicate", icon: "copy", onSelect: () => void boards.duplicate(d) },
        ...(full ? [{ id: "del", label: "Delete dashboard", icon: "trash", danger: true, divider: true, onSelect: () => void boards.remove(d) }] : []),
      ]} />
      {access && <AccessSheet dashboard={d} onClose={() => setAccess(false)} />}
    </li>
  );
}
export default ReportsPage;
