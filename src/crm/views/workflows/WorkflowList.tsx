/* ============================================================
   KANBO CRM — every workflow: is it on, when did it last run, how busy
   has its week been. Below, templates to start from.
   ============================================================ */
import { useMemo, useRef, useState } from "react";
import type { Workflow, WorkflowRun } from "../../../../supabase/functions/_shared/crm/types";
import { Button, Icon, IconButton, Pill } from "../../../components/primitives";
import type { MenuItem } from "../../contracts";
import { aiShown } from "../../data/backend";
import { useCrm, useNow, useSide } from "../../data/store";
import { CrmPage, Menu } from "../../kit";
import { CrmLink, go } from "../../router";
import { levelOf, mayTurn } from "./access";
import { Ago } from "./Ago";
import { useWorkflowActions } from "./actions";
import { hasUnseen, iconOf, toneOf, triggerSummary, UNNAMED } from "./catalog";
import { byActivity, useKindNames } from "./MoreFields";
import { DescribeNew } from "./Describe";
import { hasChanges, RUN_LABEL, STATE_LABEL, stateOf, workflowStats } from "./stats";
import { Switch } from "./Switch";
import { everyTemplate, templatesFor, type WorkflowTemplate } from "./templates";
import { TRIGGERS } from "../../../../supabase/functions/_shared/crm/workflow";
import { useSeesRuns } from "./useVersions";
import { SETUP_NOTE } from "./words";

const LOOK_BACK = 200;
type Actions = ReturnType<typeof useWorkflowActions>;

export function WorkflowList() {
  const crm = useCrm(), act = useWorkflowActions();
  useKindNames(crm.workflows.some((w) => byActivity(w.published ?? w.draft)));
  const canMake = crm.me.role !== "guest";
  const [q, setQ] = useState("");
  const gallery = useRef<HTMLElement>(null);
  const all = useMemo(() => crm.workflows.filter((w) => levelOf(w, crm) > 0).sort((a, b) => ORDER[stateOf(a)] - ORDER[stateOf(b)] || a.name.localeCompare(b.name)), [crm]);
  const words = q.trim().toLowerCase();
  const list = words ? all.filter((w) => `${w.name} ${w.description} ${TRIGGERS[w.draft.trigger.type]?.title ?? ""}`.toLowerCase().includes(words)) : all;
  const templates = templatesFor(crm);
  const blank = () => void act.create({ name: UNNAMED });
  return (
    <CrmPage title="Workflows" icon={<Icon name="zap" size={16} sw={1.75} />}
      actions={canMake && <Button variant="primary" size="sm" icon="plus" loading={act.busy === "new"} onClick={blank}>New workflow</Button>}
      toolbar={all.length > 7 ? <input className="kcw-in kcw-find" type="search" aria-label="Search workflows" placeholder="Search workflows" value={q} onChange={(e) => setQ(e.target.value)} /> : undefined}>
      <div className="kcw-page">
        {!crm.functions && <p className="kcw-bad kcw-setup">{SETUP_NOTE} You can build and test workflows now; they start running then.</p>}
        {!all.length && (
          <div className="kcw-hello">
            <h2>Let the routine work do itself</h2>
            <p>Choose what starts a workflow, then what happens next, step by step. Try it on a real record before you turn it on. {aiShown(crm) ? "Say what you want below, start from a template, or from nothing." : "Start from a template, or from nothing."}</p>
          </div>
        )}
        {canMake && aiShown(crm) && <DescribeNew onDraft={(d) => act.create({ name: d.name.trim().slice(0, 120) || UNNAMED, description: d.said.slice(0, 600), draft: d.graph, notes: d.notes }, "described").then((made) => { if (!made) throw new Error("The draft was ready but didn't save. Try again."); })} />}
        {all.length > 0 && (
          <div className="kcw-list-wrap">
            <table className="kcw-list">
              <thead><tr><th scope="col">Name</th><th scope="col">Status</th><th scope="col" className="kcw-hide-sm">Last run</th><th scope="col" data-num="" className="kcw-hide-sm">This week</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>{list.map((w) => <Line key={w.id} w={w} act={act} />)}</tbody>
            </table>
            {!list.length && <p className="kcw-none">No workflow matches “{q.trim()}”.</p>}
          </div>
        )}
        {canMake && (
          <section ref={gallery} aria-labelledby="kcw-tpls">
            {all.length > 0 && <div className="kcw-section"><h2 id="kcw-tpls">Start from a template</h2><p>Change anything before you turn it on.</p></div>}
            {!all.length && <h2 id="kcw-tpls" className="sr-only">Templates</h2>}
            <div className="kcw-gallery">
              {templates.map((t) => <Template key={t.id} t={t} busy={act.busy === t.id} disabled={!!act.busy} onUse={() => void act.create({ name: t.name, description: t.description, draft: t.build(crm) }, t.id)} />)}
              <button type="button" className="kcw-tpl" data-blank="" disabled={!!act.busy} onClick={blank}>
                <span className="kcw-tpl-icons"><span className="kcw-ico" data-tone="trigger"><Icon name="plus" size={16} sw={1.75} /></span></span>
                <span><span className="kcw-tpl-name">From nothing</span><span className="kcw-tpl-desc">Choose your own trigger and steps.</span></span>
                <span className="kcw-tpl-use">Start</span>
              </button>
            </div>
            {templates.length < everyTemplate(crm).length && <p className="kcw-note kcw-more-tpl">More templates appear when People, Companies and Deals are all switched on in Settings.</p>}
          </section>
        )}
      </div>
    </CrmPage>
  );
}
const ORDER = { on: 0, off: 1, draft: 2 } as const;

function Template({ t, busy, disabled, onUse }: { t: WorkflowTemplate; busy: boolean; disabled: boolean; onUse(): void }) {
  const [trigger, ...steps] = t.shows;
  return (
    <button type="button" className="kcw-tpl" disabled={disabled} aria-busy={busy || undefined} onClick={onUse}>
      <span className="kcw-tpl-icons" aria-hidden="true">
        <span className="kcw-ico" data-size="sm" data-tone="trigger"><Icon name={iconOf(trigger)} size={14} sw={1.75} /></span>
        {steps.map((b, i) => <span key={i} className="kcw-tpl-step"><Icon name="chevronRight" size={12} sw={1.75} /><span className="kcw-ico" data-size="sm" data-tone={toneOf(b)}><Icon name={iconOf(b)} size={14} sw={1.75} /></span></span>)}
      </span>
      <span><span className="kcw-tpl-name">{t.name}</span><span className="kcw-tpl-desc">{t.description}</span></span>
      <span className="kcw-tpl-use">{busy ? "Setting it up…" : "Use this"}</span>
    </button>
  );
}

function Line({ w, act }: { w: Workflow; act: Actions }) {
  const crm = useCrm(), now = useNow(), level = levelOf(w, crm), away = useMemo(() => hasUnseen(w, crm), [w, crm]);
  const more = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const side = useSide<WorkflowRun[]>(`workflow-stats:${w.id}`, (b) => b.runs(w.id, LOOK_BACK), { what: "automation" });
  const seesRuns = useSeesRuns(), stats = useMemo(() => (side.data ? workflowStats(side.data, now, LOOK_BACK) : null), [side.data, now]);
  // no runs for them to see isn't no runs (whoever made it is as good as always who published it, and they do see its runs)
  const hidden = !!w.published && !stats?.last && seesRuns !== true && w.createdBy !== crm.me.id;
  const state = stateOf(w), top = Math.max(1, ...(stats?.days ?? []));
  const live = w.published ?? w.draft;
  const items: MenuItem[] = [
    { id: "open", label: "Open", icon: level < 2 || away ? "eye" : "pen", onSelect: () => go({ page: "workflows", id: w.id }) },
    { id: "runs", label: "See runs", icon: "list", onSelect: () => go({ page: "workflows", id: w.id, tab: "runs" }) },
    { id: "star", label: act.starred(w.id) ? "Remove from favourites" : "Add to favourites", icon: "star", onSelect: () => act.star(w.id) },
    ...(away ? [] : [{ id: "copy", label: "Duplicate", icon: "copy" as const, onSelect: () => void act.duplicate(w) }]),
    ...(level === 3 ? [
      { id: "d", label: "", divider: true },
      { id: "delete", label: "Delete", icon: "trash" as const, danger: true, onSelect: () => void act.remove(w) },
    ] : []),
  ];
  return (
    <tr>
      <td>
        <CrmLink className="kcw-name" to={{ page: "workflows", id: w.id }}>
          <span className="kcw-ico" data-tone="trigger"><Icon name={iconOf(live.trigger.type)} size={16} sw={1.75} /></span>
          <span className="kcw-name-text"><span className="kcw-name-t">{w.name}</span><span className="kcw-name-s">{TRIGGERS[live.trigger.type]?.title ?? "No trigger yet"}{triggerSummary(live, crm) ? ` · ${triggerSummary(live, crm)}` : ""}</span></span>
        </CrmLink>
      </td>
      <td>
        <span className="kcw-status">
          {state === "draft" ? <Pill tone="neutral">Draft</Pill> : (
            <><Switch on={state === "on"} label={`${w.name} is ${STATE_LABEL[state].toLowerCase()}`} disabled={!mayTurn(level, away) || act.busy === w.id} onChange={(on) => void act.setOn(w, on)} /><span className="kcw-hide-sm">{STATE_LABEL[state]}</span></>
          )}
          {hasChanges(w) && <span className="kcw-quiet kcw-hide-sm" title="The draft has changes that aren't live yet">Edited</span>}
        </span>
      </td>
      <td className="kcw-hide-sm">
        {stats ? stats.last
          ? <CrmLink className="kcw-last" to={{ page: "workflows", id: w.id, tab: "runs", runId: stats.last.id }}><span className="kcw-dot" data-status={stats.last.status} aria-hidden="true" /><span className="sr-only">{RUN_LABEL[stats.last.status]}, </span><Ago iso={stats.last.startedAt} /></CrmLink>
          : <span className="kcw-quiet" title={hidden && seesRuns === false ? "Its runs can hold things you can't see. Admins can open them, and so can whoever published it." : undefined}>{!hidden ? "Never" : seesRuns === undefined ? "…" : "Not shown"}</span>
          : side.state === "error" ? <button type="button" className="kcw-link" onClick={side.reload}>Didn't load. Retry</button> : <span className="kcw-quiet">…</span>}
      </td>
      <td data-num="" className="kcw-hide-sm">
        {stats && !hidden && (
          <>
            {stats.failed > 0 && <span className="kcw-failed">{stats.failed} failed</span>}
            {stats.week > 0 && <span className="kcw-spark" aria-hidden="true">{stats.days.map((n, i) => <i key={i} data-on={n || undefined} style={{ height: `${Math.round((n / top) * 100)}%` }} />)}</span>}
            {stats.week.toLocaleString("en-GB")}{stats.more ? "+" : ""}
          </>
        )}
      </td>
      <td>
        <span className="kcw-rowend"><IconButton ref={more} icon="more" label={`More for ${w.name}`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(true)} /></span>
        <Menu open={open} anchorRef={more} onClose={() => setOpen(false)} items={items} align="end" label={w.name} />
      </td>
    </tr>
  );
}
