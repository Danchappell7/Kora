/* ============================================================
   KANBO — Settings › Reports (0064): what people in this workspace have
   reported, for its owner and admins. Open ones first. Never what's
   about you, nor what was sent to Kanbo only: the database leaves
   those out.
   ============================================================ */
import { useCallback, useEffect, useRef, useState } from "react";
import { reasonLabel, reportedLabel, SafetyError, setTeamReportDone, teamReports, type TeamReport } from "../../lib/safety";
import { reportError } from "../../lib/monitoring";
import { Button, EmptyState, Pill } from "../primitives";
import { useToast } from "../Toast";
import "./safety.css";

const when = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const said = (e: unknown): string => {
  if (e instanceof SafetyError) return e.message;
  reportError(e, { op: "teamReports" });
  return "That didn't work. Try again in a moment.";
};

export interface TeamReportsProps { workspaceId: string; workspaceName: string; /** go to where it was, in place */ onOpen: (path: string) => void }

export function TeamReports({ workspaceId, workspaceName, onOpen }: TeamReportsProps) {
  const toast = useToast();
  const [rows, setRows] = useState<TeamReport[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const seq = useRef(0);
  const load = useCallback(async () => {
    const n = ++seq.current;
    setError("");
    try { const r = await teamReports(workspaceId); if (n === seq.current) setRows(r); }
    catch (e) { if (n === seq.current) setError(said(e)); }
  }, [workspaceId]);
  useEffect(() => { setRows(null); void load(); return () => { seq.current++; }; }, [load]);

  const done = async (r: TeamReport, yes: boolean) => {
    setBusy(r.id);
    try {
      await setTeamReportDone(r.id, yes);
      setRows((all) => all?.map((x) => (x.id === r.id ? { ...x, doneAt: yes ? new Date().toISOString() : null, doneBy: yes ? "you" : "" } : x)) ?? all);
    } catch (e) { toast.error(said(e)); }
    setBusy(null);
  };

  if (error) return <EmptyState size="sm" art="layers" title="Couldn't open the reports" body={error} action={<Button size="sm" onClick={() => void load()}>Try again</Button>} />;
  if (!rows) return <p className="ksafe-who" role="status">Looking for reports…</p>;
  if (!rows.length) return <EmptyState size="sm" art="layers" title="No reports for you to look at" body={`Reports from ${workspaceName} show here and in your Inbox. Ones sent to Kanbo only don't.`} />;
  return (
    <>
      <p className="kset-intro">What people in {workspaceName} have reported. They aren't sent to the person they're about. Open one to see it where it was, and to remove a comment or a file.</p>
      <ul className="ksafe-reports" aria-label="Reports">
        {rows.map((r) => (
          <li key={r.id} className="ksafe-report ksafe-card" data-done={r.doneAt ? "" : undefined}>
            <div className="ksafe-r-head">
              <b>{r.type === "person" ? r.name || "A person" : `${reportedLabel(r.type)}${r.name ? ` by ${r.name}` : ""}`}</b>
              <Pill tone={r.doneAt ? "neutral" : r.reason === "threat" ? "signal" : "warn"}>{reasonLabel(r.reason)}</Pill>
            </div>
            {r.title && r.title !== r.excerpt && <p className="ksafe-r-at">In {r.title}</p>}
            {r.excerpt && <blockquote className="ksafe-r-said">{r.excerpt}</blockquote>}
            {r.note && <p className="ksafe-r-note">Their note: {r.note}</p>}
            <div className="ksafe-r-foot">
              <span>{r.by ? `Reported by ${r.by}` : "Reported"}, {when.format(new Date(r.createdAt))}{r.doneAt ? `. Dealt with${r.doneBy ? ` by ${r.doneBy}` : ""}` : ""}{r.stillThere === false ? ". It isn't there any more" : r.shut ? ". It's in a project you can't open: ask someone in it to remove it" : ""}</span>
              <div className="ksafe-r-acts">
                {r.link && r.stillThere !== false && <Button size="sm" variant="ghost" onClick={() => onOpen(r.link!)}>Open</Button>}
                <Button size="sm" variant={r.doneAt ? "ghost" : "secondary"} loading={busy === r.id} onClick={() => void done(r, !r.doneAt)}>{r.doneAt ? "Open again" : "Mark as dealt with"}</Button>
              </div>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}
