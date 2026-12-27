/* KANBO CRM — every version of a workflow that has been live: who published it, when, what it looked like, and putting one back. */
import { useCallback, useState } from "react";
import type { Workflow, WorkflowVersion } from "../../../../supabase/functions/_shared/crm/types";
import { outcomesOf } from "../../../../supabase/functions/_shared/crm/workflow";
import { Button, Pill, Sheet } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import { useCrm } from "../../data/store";
import { MemberChip, Skeleton, useConfirm } from "../../kit";
import { go } from "../../router";
import { Ago } from "./Ago";
import { Canvas } from "./Canvas";
import { cardFor, loopFoot } from "./catalog";
import { byActivity, useKindNames, useProjectNames } from "./MoreFields";
import { countChanges, sameGraph } from "./graph";
import { hasChanges } from "./stats";
import type { Draft } from "./useDraft";
import { useVersions } from "./useVersions";

const FEW = 6;
const steps = (v: WorkflowVersion) => { const n = Object.keys(v.graph.blocks).length; return `${n} ${n === 1 ? "step" : "steps"}`; };

export function Versions({ wf, draft, canEdit }: { wf: Workflow; draft: Draft; canEdit: boolean }) {
  const toast = useToast(), confirm = useConfirm(), side = useVersions(wf);
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState<number | null>(null);
  const [seen, setSeen] = useState<WorkflowVersion | null>(null);
  const putBack = async (v: WorkflowVersion) => {
    // the draft holds work that was never live: say so before it's replaced
    if (hasChanges({ ...wf, draft: draft.value }) && !sameGraph(v.graph, draft.value) && !(await confirm({ title: `Put version ${v.version} back as the draft?`, body: "The draft has changes that were never published. This replaces them. You can undo it while the page is open.", action: "Put it back" }))) return;
    setBusy(v.version);
    try {
      await draft.restore(v);
      setSeen(null);
      toast.action(`Version ${v.version} is the draft now.${wf.enabled ? ` Version ${wf.version} stays live until you publish.` : ""}`, "Open the editor", () => go({ page: "workflows", id: wf.id }));
    } catch (e) { toast.error(e instanceof Error && e.message ? e.message : "That didn't work. Try again."); } finally { setBusy(null); }
  };
  if (!wf.version) return <p className="kcw-note">Each time you publish, that version is kept here, so you can look back or go back.</p>;
  if (side.state === "error" && !side.data) return <p className="kcw-bad" data-tone="signal" role="alert">The versions didn't load. <button type="button" className="kcw-link" onClick={side.reload}>Try again</button></p>;
  if (!side.data) return <Skeleton rows={2} label="Loading the versions" />;
  const list = side.data, back = (v: WorkflowVersion) => canEdit && !sameGraph(v.graph, draft.value) && <Button size="sm" variant="ghost" icon="undo" loading={busy === v.version} disabled={busy !== null} aria-label={`Put version ${v.version} back as the draft`} onClick={() => void putBack(v)}>Put back as draft</Button>;
  return (
    <>
      <ul className="kcw-versions" aria-label="Versions">
        {(all ? list : list.slice(0, FEW)).map((v, i) => {
          const was = list[i + 1], n = was ? countChanges(was.graph, v.graph) : 0;
          return (
            <li key={v.version}>
              <span className="kcw-version-n"><b>Version {v.version}</b>{v.version === wf.version && <Pill tone={wf.enabled ? "ok" : "neutral"}>{wf.enabled ? "Live" : "Latest, off"}</Pill>}</span>
              <span className="kcw-version-by">{v.publishedBy ? <MemberChip id={v.publishedBy} size={18} /> : "Someone who left"}<Ago iso={v.publishedAt} /><span>{was ? n ? `${n} ${n === 1 ? "step" : "steps"} changed` : "No steps changed" : steps(v)}</span>{v.note && <span>{v.note}</span>}</span>
              <span className="kcw-act"><Button size="sm" variant="ghost" icon="eye" aria-label={`Look at version ${v.version}`} onClick={() => setSeen(v)}>Look</Button>{back(v)}</span>
            </li>
          );
        })}
      </ul>
      {!all && list.length > FEW && <div><Button size="sm" variant="ghost" onClick={() => setAll(true)}>Show {list.length - FEW} older</Button></div>}
      {seen && (
        <Sheet open onClose={() => setSeen(null)} label={`Version ${seen.version}`} title={`Version ${seen.version}`} width={860} footer={<><Button variant="ghost" onClick={() => setSeen(null)}>Close</Button>{back(seen)}</>}>
          <Drawing v={seen} />
        </Sheet>
      )}
    </>
  );
}
function Drawing({ v }: { v: WorkflowVersion }) {
  const crm = useCrm();
  const kinds = useKindNames(byActivity(v.graph)), projects = useProjectNames(v.graph);
  const card = useCallback((id: string | null) => cardFor(id, v.graph, crm), [v, crm, kinds, projects]),  // eslint-disable-line react-hooks/exhaustive-deps -- a kind's name, or a project's, once it's read
    foot = useCallback((id: string) => loopFoot(id, v.graph, crm), [v, crm]);
  const [at, setAt] = useState<string | null | undefined>(undefined);
  return <div className="kcw-version-draw"><Canvas graph={v.graph} outcomes={outcomesOf} readOnly card={card} loopFoot={foot} selected={at} onSelect={setAt} label={`Steps of version ${v.version}`} /></div>;
}
