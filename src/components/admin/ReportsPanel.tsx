/* ============================================================
   KANBO — /admin › Reports (0064). Everything reported in Kanbo, the
   open ones first: what it said, whose it is, who reported it, and
   whether it was sent to Kanbo only. Marking one as dealt with here is
   Kanbo's own; the workspace has its own list. The email about a report
   opens this page at #reports. Nothing shows until 0064 has run.
   ============================================================ */
import { useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "../../lib/supabase";
import { reportError } from "../../lib/monitoring";
import { reasonLabel, reportedLabel } from "../../lib/safety";
import { Button, Icon, Pill } from "../primitives";
import "../safety/safety.css";

interface AdminReport {
  id: string; created_at: string; workspace_name: string; subject_type: string; subject_name: string; subject_email: string | null;
  title: string; excerpt: string; reason: string; note: string | null; only_kanbo: boolean; reporter_name: string; reporter_email: string | null;
  team_done_at: string | null; done_at: string | null;
}
const when = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const person = (name: string, email: string | null) => (name && email && name !== email ? `${name} (${email})` : name || email || "");
/** "PGRST202" and friends: 0064 hasn't run */
const missing = (e: { code?: string; message?: string }) => ["42883", "PGRST202"].includes(e.code ?? "") || /could not find/i.test(e.message ?? "");

export function ReportsPanel() {
  const [rows, setRows] = useState<AdminReport[] | null>(null);
  const [state, setState] = useState<"loading" | "off" | "failed" | "ready">("loading");
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const load = useCallback(async () => {
    if (!supabase) { setState("off"); return; }
    const { data, error: e } = await supabase.rpc("admin_reports");
    if (e) { if (!missing(e)) reportError(e, { op: "admin_reports" }); setState(missing(e) ? "off" : "failed"); return; }
    setRows((data ?? []) as AdminReport[]);
    setState("ready");
  }, []);
  useEffect(() => { void load(); }, [load]);
  const shown = state === "ready" || state === "failed";
  useEffect(() => { if (shown && window.location.hash === "#reports") box.current?.scrollIntoView({ block: "start" }); }, [shown]);

  const done = async (r: AdminReport, yes: boolean) => {
    if (!supabase) return;
    setBusy(r.id); setError("");
    const { error: e } = await supabase.rpc("admin_report_done", { p_id: r.id, p_done: yes });
    if (e) { reportError(e, { op: "admin_report_done" }); setError("That didn't work. Try again in a moment."); }
    else setRows((l) => l?.map((x) => (x.id === r.id ? { ...x, done_at: yes ? new Date().toISOString() : null } : x)) ?? l);
    setBusy(null);
  };

  if (!shown) return null;
  const open = rows?.filter((r) => !r.done_at) ?? [], list = all ? rows ?? [] : open;
  return (
    <div ref={box} id="reports" className="glass" style={{ borderRadius: 16, padding: "16px 20px", marginBottom: 18 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 9, marginBottom: 12, flexWrap: "wrap" }}>
        <Icon name="flag" size={16} />
        <h2 style={{ fontSize: 15, fontWeight: 600 }}>Reports</h2>
        {open.length > 0 && <Pill tone="warn">{open.length} open</Pill>}
        {(rows?.length ?? 0) > open.length && <Button size="sm" variant="ghost" style={{ marginLeft: "auto" }} aria-pressed={all} onClick={() => setAll(!all)}>{all ? "Only the open ones" : `All ${rows!.length}`}</Button>}
      </div>
      {state === "failed" && <p className="ksafe-r-at" role="alert">Couldn't load the reports. <Button size="sm" onClick={() => void load()}>Try again</Button></p>}
      {error && <p className="ksafe-err" role="alert">{error}</p>}
      {state === "ready" && !list.length && <p className="ksafe-r-at">Nothing waits for you here. When someone reports something, you get an email too.</p>}
      <ul className="ksafe-reports" style={{ paddingBottom: 0 }}>
        {list.map((r) => {
          const whose = person(r.subject_name, r.subject_email), by = person(r.reporter_name, r.reporter_email);
          return (
            <li key={r.id} className="ksafe-report" data-done={r.done_at ? "" : undefined} style={{ padding: "12px 0 0", borderTop: "1px solid var(--hairline)" }}>
              <div className="ksafe-r-head">
                <b>{r.subject_type === "person" ? whose || "A person" : `${reportedLabel(r.subject_type)}${whose ? ` by ${whose}` : ""}`}</b>
                <Pill tone={r.done_at ? "neutral" : r.reason === "threat" ? "signal" : "warn"}>{reasonLabel(r.reason)}</Pill>
                {(r.only_kanbo || !r.workspace_name) && <Pill tone="neutral">Sent to Kanbo only</Pill>}
              </div>
              <p className="ksafe-r-at">{[r.workspace_name && `In ${r.workspace_name}`, r.title && r.title !== r.excerpt && r.title].filter(Boolean).join(" · ")}</p>
              {r.excerpt && <blockquote className="ksafe-r-said">{r.excerpt}</blockquote>}
              {r.note && <p className="ksafe-r-note">Their note: {r.note}</p>}
              <div className="ksafe-r-foot">
                <span>{by ? `Reported by ${by}` : "Reported"}, {when.format(new Date(r.created_at))}{r.team_done_at ? ". The workspace has dealt with it" : ""}{r.done_at ? ". Dealt with by Kanbo" : ""}</span>
                <Button size="sm" variant={r.done_at ? "ghost" : "secondary"} loading={busy === r.id} onClick={() => void done(r, !r.done_at)}>{r.done_at ? "Open again" : "Mark as dealt with"}</Button>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
