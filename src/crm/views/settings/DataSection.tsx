/* Settings › Data: bring a file in, take a table out, or save everything as one zip. */
import { useEffect, useRef, useState } from "react";
import { localDay } from "../../../../supabase/functions/_shared/crm/time";
import { Button, Icon, Meter } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import type { Src } from "../../contracts";
import { useCrm, useWrong } from "../../data/store";
import { ObjectIcon } from "../../kit";
import { CrmLink } from "../../router";
import { download } from "../../lib/csv";
import { ExportDialog } from "./ExportDialog";
import { fullBackup, type BackupProgress } from "./backup";
import { Block, Check, Note, count } from "./bits";

export function DataSection() {
  const crm = useCrm();
  const [exporting, setExporting] = useState<Src | null>(null);
  const objects = crm.objects.filter((o) => o.enabled && crm.level({ objectId: o.id }) >= 1).sort((a, b) => a.position - b.position);
  const lists = crm.lists.filter((l) => !l.archived && crm.level({ listId: l.id }) >= 1).sort((a, b) => a.position - b.position);
  const into = objects.filter((o) => crm.level({ objectId: o.id }) >= 2);
  return (
    <>
      <Block title="Import" body="Bring in a CSV or Excel file from a spreadsheet, Attio, HubSpot, Pipedrive or another CRM. You see what will happen to every row before anything is saved.">
        {into.length ? <div className="kcx-places">{into.map((o) => <CrmLink key={o.id} className="kcx-place" to={{ page: "import", objectSlug: o.slug }}><ObjectIcon icon={o.icon} color={o.color} size={20} /><span><strong>Import {o.plural.toLowerCase() === o.plural ? o.plural : o.plural.charAt(0).toLowerCase() + o.plural.slice(1)}</strong></span><Icon name="chevronRight" size={14} /></CrmLink>)}</div>
          : <Note>You can look at the CRM but not add to it, so there's nothing to import into.</Note>}
        {into.length > 0 && (
          <div className="kcx-places">
            <CrmLink className="kcx-place" to={{ page: "import", tab: "notes" }}><Icon name="notes" size={16} /><span><strong>Import notes</strong></span><Icon name="chevronRight" size={14} /></CrmLink>
            <CrmLink className="kcx-place" to={{ page: "import", tab: "tasks" }}><Icon name="tasks" size={16} /><span><strong>Import tasks</strong></span><Icon name="chevronRight" size={14} /></CrmLink>
          </div>
        )}
        <div className="kcx-acts">{into.length > 0 && <CrmLink className="kcx-link" to={{ page: "import" }}>Moving from another CRM</CrmLink>}<CrmLink className="kcx-link" to={{ page: "import", tab: "history" }}>Import history</CrmLink></div>
      </Block>
      <Block title="Export" body="Every record with every attribute, as CSV or Excel. To export part of one, filter a table and export what's on screen.">
        <ul className="kcx-plain kcx-table">
          {objects.map((o) => <li key={o.id} className="kcx-access-row"><ObjectIcon icon={o.icon} color={o.color} size={20} /><span className="kcx-open">{o.plural}</span><span /><Button size="sm" variant="ghost" aria-label={`Export ${o.plural}`} onClick={() => setExporting({ objectId: o.id })}>Export</Button></li>)}
          {lists.map((l) => <li key={l.id} className="kcx-access-row"><ObjectIcon icon={l.icon} color={l.color} size={20} /><span className="kcx-open">{l.name}</span><span>List</span><Button size="sm" variant="ghost" aria-label={`Export ${l.name}`} onClick={() => setExporting({ listId: l.id })}>Export</Button></li>)}
        </ul>
      </Block>
      <Backup />
      {exporting && <ExportDialog src={exporting} onClose={() => setExporting(null)} />}
    </>
  );
}

function Backup() {
  const crm = useCrm();
  const toast = useToast();
  const [around, setAround] = useState(true);
  const [at, setAt] = useState<BackupProgress | null>(null);
  const [end, setEnd] = useWrong<{ tone: "info" | "warn" | "error"; text: string } | null>(null);
  const stop = useRef<AbortController | null>(null);
  useEffect(() => () => stop.current?.abort(), []);
  const run = async () => {
    const control = new AbortController();
    stop.current = control;
    setEnd(null); setAt({ step: "Starting", done: 0, total: 1 });
    try {
      const day = localDay(new Date(), crm.evalCtx().tz);
      const r = await fullBackup(crm, { day, around, onProgress: setAt, signal: control.signal });
      download(`Kanbo CRM backup ${day}.zip`, r.data as BlobPart, "application/zip");
      toast.success("Backup saved to your downloads");
      setEnd(r.missed.length ? { tone: "warn", text: `Saved, with ${count(r.records, "record")}, but these couldn't be read: ${r.missed.join(", ")}. Run it again to get them.` } : { tone: "info", text: `Saved ${count(r.records, "record")} in ${count(r.files, "file")}. Keep it somewhere safe: anyone with it can read it.` });
    } catch (e) { if ((e as Error).name !== "AbortError") setEnd({ tone: "error", text: e instanceof Error && e.message ? e.message : "The backup didn't finish. Try again." }); }
    setAt(null);
  };
  return (
    <Block title="Full backup" body="Your records and lists as CSV files, with the notes, tasks, calls, emails and meetings around them, who opted out, who's in sequences, and your settings, all in one zip. Its Read me lists what isn't in it, like what emails say and the history of changes."
      action={at ? <Button size="sm" onClick={() => stop.current?.abort()}>Stop</Button> : <Button size="sm" variant="primary" icon="archive" onClick={() => { void run(); }}>Make a backup</Button>}>
      <Check checked={around} onChange={setAround} disabled={!!at}>Include comments and the names of attached files</Check>
      {at && <><Meter label={at.step} value={Math.round((at.done / at.total) * 100)} showValue /><p className="kcx-hint">{at.step}</p></>}
      {end && <Note tone={end.tone}>{end.text}</Note>}
      {!crm.isAdmin && <p className="kcx-hint">It holds what you can open. An admin's holds every record and list.</p>}
    </Block>
  );
}
