/* KANBO CRM — what the sign says (importing.tsx): how far the import is, or how it ended, until someone has looked. */
import { Icon, Meter } from "../../components/primitives";
import { useCrm } from "../data/store";
import { CrmLink, plainClick } from "../router";
import { useActiveImport, type ActiveImport } from "../views/import/job";
import type { ImportSignProps } from "./importing";

export function saying(a: Pick<ActiveImport, "progress" | "paused" | "result">): { text: string; done: number | null } {
  if (a.result) return { text: a.result.fatal || a.result.stopped ? "Import stopped" : "Import finished", done: null };
  // the steps before the rows count to 100 on their own: a figure for each would look like starting again
  const p = a.progress;
  if (!p || p.phase === "setup" || p.phase === "links") return { text: a.paused ? "Import paused" : "Getting ready to import", done: null };
  const done = p.total ? Math.min(99, Math.floor((p.done / p.total) * 100)) : 0;
  return { text: a.paused ? `Import paused at ${done}%` : `Importing ${done}%`, done };
}

export function ImportingSign({ as, onDone }: ImportSignProps): JSX.Element | null {
  const crm = useCrm();
  const a = useActiveImport(crm.workspaceId);
  if (!a) return null;
  const { text, done } = saying(a);
  return (
    <CrmLink to={{ page: "import", ...(a.kind === "records" ? {} : { tab: a.kind }) }} className={as === "strip" ? "kcs-importing" : "kcs-link"} aria-label={`${text}. Go to the import`}
      data-tip={as === "rail" ? text : undefined} onClick={(e) => { if (plainClick(e)) onDone?.(); }}>
      <span className="kcs-link-ico" aria-hidden="true"><Icon name={!a.result ? "layers" : a.result.fatal || a.result.stopped ? "alert" : "check"} size={16} sw={1.75} /></span>
      {as !== "rail" && <><span className="kcs-link-label">{text}</span>{done !== null && <span aria-hidden="true"><Meter value={done} max={100} width={48} tone="accent" label={text} /></span>}</>}
    </CrmLink>
  );
}
