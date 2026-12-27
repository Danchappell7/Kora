/* ============================================================
   KANBO — "About" on a task: the company, person or deal in the
   CRM (0062) that it's for, each a link to its page there. A row of
   the task panel's own list (TaskDetail.tsx), drawn only where
   there's a CRM, and only for what this person may open in it.
   ============================================================ */
import { useEffect, useState, type MouseEvent } from "react";
import type { Task } from "../../data/types";
import { crmArea, switchArea } from "../../entryChunks";
import { onAbout, taskAbout, type AboutRecord } from "../../lib/crmInKanbo";
import { prefetch } from "../../lib/lazyLoad";
import { hueStyle, initialsOf } from "../../lib/recordFace";
import { Icon } from "../primitives/Icon";
import "./taskAbout.css";

/** Shown before "+3 more". */
const FIRST = 6;

function Face({ record }: { record: AboutRecord }) {
  const [broken, setBroken] = useState(false);
  const person = record.slug === "people" || record.slug === "users" || undefined;
  if (record.logoUrl && !broken) return <img className="kta-face" data-person={person} src={record.logoUrl} alt="" decoding="async" referrerPolicy="no-referrer" onError={() => setBroken(true)} />;
  const letters = initialsOf(record.name);
  return <span className="kta-face" data-person={person} aria-hidden="true" style={hueStyle(record.name || "?")}>{person ? letters : letters[0]}</span>;
}

/** `likely`: it's in the CRM's own project, so there's almost always something to say: its place is kept while that's read. */
export function TaskAbout({ task, likely }: { task: Pick<Task, "id" | "workspaceId">; likely?: boolean }) {
  const [found, setFound] = useState<{ id: string; records: AboutRecord[] } | null>(null);
  const [all, setAll] = useState(false);
  const { id } = task;
  useEffect(() => {
    let live = true;
    const read = () => { taskAbout(id).then((r) => { if (live) setFound((was) => (r ? { id, records: r } : was?.id === id ? was : { id, records: [] })); }, () => { if (live) setFound({ id, records: [] }); }); };
    read();
    // (the next of a repeating task, open before it had been told what it's about)
    const off = onAbout((made) => { if (made === id) read(); });
    return () => { live = false; off(); };
  }, [id]);

  const records = found?.id === id ? found.records : null;
  if (records ? !records.length : !likely) return null;
  const go = (e: MouseEvent<HTMLAnchorElement>, href: string) => {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    switchArea(href);
  };
  const warm = () => prefetch(crmArea().chunk);
  const shown = records && !all ? records.slice(0, FIRST) : records;
  return (
    <div className="ktd-prop kta-row">
      <dt>About</dt>
      <dd aria-busy={!records || undefined}>
        {!shown && <span className="ktd-val kta" data-static="true"><span className="kskel kta-wait" /></span>}
        {shown?.map((r) => {
          const href = `/crm/o/${encodeURIComponent(r.slug)}/${encodeURIComponent(r.id)}${task.workspaceId ? `?ws=${encodeURIComponent(task.workspaceId)}` : ""}`;
          return (
            <a key={r.id} className="ktd-val kta" href={href} title={`${r.kind} in the CRM`} onClick={(e) => go(e, href)} onPointerEnter={warm} onFocus={warm}>
              <Face record={r} />
              <span className="ktd-val-text">{r.name || "No name"}</span>
              <Icon name="arrowUpRight" size={12} sw={1.75} className="kta-go" />
            </a>
          );
        })}
        {records && shown && shown.length < records.length && (
          <button type="button" className="ktd-val kta" onClick={() => setAll(true)}><span className="ktd-val-sub">+{records.length - shown.length} more</span></button>
        )}
      </dd>
    </div>
  );
}
