/* KANBO CRM — a workflow's name, what it's for, who may use it, what happens when it fails, its versions, its address, and the way out. */
import { useEffect, useState } from "react";
import type { Level, Workflow } from "../../../../supabase/functions/_shared/crm/types";
import { Button, Toggle } from "../../../components/primitives";
import { useCrm } from "../../data/store";
import { MemberChip } from "../../kit";
import { AccessEditor } from "../settings/AccessEditor";
import { EVERYONE } from "./access";
import { Ago } from "./Ago";
import { countChanges } from "./graph";
import { hasChanges, STATE_LABEL, stateOf } from "./stats";
import type { Draft } from "./useDraft";
import { useVersions } from "./useVersions";
import { Versions } from "./Versions";
import { WebhookField } from "./Webhook";

/** Text that saves when you leave it, and goes back to what it was if it can't be empty. */
function Saving({ label, value, long, required, max, readOnly, help, onSave }: { label: string; value: string; long?: boolean; required?: boolean; max: number; readOnly: boolean; help?: string; onSave(v: string): Promise<unknown> }) {
  const [text, setText] = useState(value);
  useEffect(() => { setText(value); }, [value]);
  const save = () => { const t = text.trim(); if (required && !t) return setText(value); if (t !== value) onSave(t).catch(() => { /* it said so; what was typed stays */ }); };
  const common = { className: "kcw-in", value: text, maxLength: max, readOnly, onBlur: save };
  return (
    <label className="kcw-f"><span className="kcw-f-label">{label}</span>
      {long ? <textarea {...common} rows={3} onChange={(e) => setText(e.target.value)} /> : <input {...common} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} />}
      {help && <span className="kcw-f-help">{help}</span>}
    </label>
  );
}

export function SettingsView({ wf, draft, level, readOnly, onDiscard, onDelete }: { wf: Workflow; draft: Draft; level: Level; readOnly: boolean; onDiscard(): void; onDelete(): void }) {
  const crm = useCrm();
  const live = useVersions(wf).data?.find((v) => v.version === wf.version), by = live?.publishedBy ? crm.member(live.publishedBy)?.name : undefined;
  const state = stateOf(wf), changed = wf.published ? hasChanges({ ...wf, draft: draft.value }) : false, n = wf.published && changed ? countChanges(wf.published, draft.value) : 0;
  const save = (patch: Partial<Workflow>) => crm.act.model((b) => b.saveWorkflow({ id: wf.id, ...patch }));
  return (
    <div className="kcw-settings">
      <Saving label="Name" value={wf.name} max={120} required readOnly={readOnly} onSave={(name) => save({ name })} />
      <Saving label="What it's for" value={wf.description} long max={600} readOnly={readOnly} help="Helps teammates know why it's here." onSave={(description) => save({ description })} />
      <div className="kcw-sub">
        <h3>Access</h3>
        <AccessEditor plain records={false} access={wf.access ?? EVERYONE} what={wf.name} readOnly={level < 3} onSave={async (access) => { try { await save({ access }); return true; } catch { return false; } }} extra="Whoever can view a workflow can run it by hand. They can see its runs too if they can see every object and list." />
      </div>
      <div className="kcw-sub">
        <h3>If a run fails</h3>
        {readOnly ? <p className="kcw-note" data-strong="">{wf.alertOnFailure !== false ? "Whoever published it gets a notification, at most once an hour." : "Nobody is told."} Every run is kept under Runs for 30 days.</p>
          : <Toggle checked={wf.alertOnFailure !== false} label="Tell whoever published it" description="A notification that says which step went wrong, or that Kanbo stopped it going round for ever. At most once an hour. Every run is kept under Runs for 30 days." onChange={(v) => { save({ alertOnFailure: v }).catch(() => { /* it said so */ }); }} />}
      </div>
      <div className="kcw-sub">
        <h3>Versions</h3>
        <dl className="kcw-kv">
          <dt>Status</dt><dd>{state === "draft" ? "Never published" : `${STATE_LABEL[state]}, version ${wf.version}`}</dd>
          <dt>Draft</dt><dd>{!wf.published ? "Publish it to turn it on" : changed ? <>{n} {n === 1 ? "step differs" : "steps differ"} from version {wf.version}{!readOnly && <> <button type="button" className="kcw-link" onClick={onDiscard}>Go back to version {wf.version}</button></>}</> : `Same as version ${wf.version}`}</dd>
          <dt>Changed</dt><dd><Ago iso={wf.updatedAt} /></dd>
          {wf.createdBy && <><dt>Made by</dt><dd><MemberChip id={wf.createdBy} size={18} /></dd></>}
        </dl>
        {wf.published && <p className="kcw-note">{live?.publishedBy === crm.me.id ? "It runs as you, because you published it. If you leave the team it turns off. If you lose access" : `It runs as ${by ? `${by}, who` : "whoever"} published it. If they leave the team it turns off. If they lose access`} to an object or list it uses, it stops hearing about that until someone else publishes it.</p>}
        <Versions wf={wf} draft={draft} canEdit={!readOnly} />
      </div>
      {draft.value.trigger.type === "webhook" && <div className="kcw-sub kcw-fields"><h3>Webhook</h3><WebhookField workflowId={wf.id} graph={draft.value} readOnly={readOnly} /></div>}
      {level === 3 && (
        <div className="kcw-sub">
          <h3>Delete</h3>
          <p className="kcw-note">Its steps and the history of its runs go too. Turn it off instead if you might want it later.</p>
          <div><Button variant="danger" icon="trash" onClick={onDelete}>Delete workflow</Button></div>
        </div>
      )}
    </div>
  );
}
