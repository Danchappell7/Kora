/* Export: what's on screen or everything, as CSV or Excel. The file is made here in the browser; nothing leaves it. */
import { useMemo, useRef, useState } from "react";
import type { CrmView, Row } from "../../../../supabase/functions/_shared/crm/types";
import { filterRows, forView, sortRows } from "../../../../supabase/functions/_shared/crm/filter";
import { localDay } from "../../../../supabase/functions/_shared/crm/time";
import { Button, Meter, Segmented, Sheet } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import type { Src } from "../../contracts";
import { useCrm, useLookups, useRows } from "../../data/store";
import { download } from "../../lib/csv";
import { Check, Choices, Note, count, lower, objectOfSrc } from "./bits";
import { columnsIn, exportColumns, reach, tableFile } from "./exportData";
import "./settings.css";

export interface ExportDialogProps { src: Src; view?: Pick<CrmView, "name" | "config">; rows?: Row[]; /** `rows` aren't all there yet: it waits for them */ loading?: boolean; /** some of them didn't come: this asks again */ missing?: (() => void) | null; onClose(): void }

export function ExportDialog({ src, view, rows, loading, missing, onClose }: ExportDialogProps) {
  const crm = useCrm(), look = useLookups();
  const toast = useToast();
  const all = useRows(src);
  const object = objectOfSrc(crm, src);
  const title = src.listId ? crm.list(src.listId)?.name ?? "List" : object?.plural ?? "Records";
  const [what, setWhat] = useState<"shown" | "all">(view || rows ? "shown" : "all");
  const [format, setFormat] = useState<"csv" | "xlsx">("csv");
  const [ids, setIds] = useState(true);
  const [done, setDone] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const stop = useRef<AbortController | null>(null);

  const shown = useMemo(() => {
    if (rows) return rows;
    if (!view) return all.rows;
    const ctx = forView(look.ctx);
    return sortRows(filterRows(all.rows, view.config.filter, ctx), view.config.sorts, ctx);
  }, [rows, view, all.rows, look]);
  const picked = what === "shown" ? shown : all.rows;
  const cols = useMemo(() => exportColumns(crm, src, what === "shown" ? view : null, { ids }), [crm, src.objectId, src.listId, what, view, ids]);   // eslint-disable-line react-hooks/exhaustive-deps
  const counting = rows ? !!loading : look.state() === "loading"; // (what the view shows: linked records it's filtered by may be on their way)
  const waiting = what === "shown" && counting || all.state === "loading" && !(what === "shown" && rows);
  const again = what !== "shown" ? null : rows ? missing : look.state() === "error" ? look.retry : null;
  const noun = src.listId ? (["entry", "entries"] as const) : ([lower(object?.singular ?? "record"), lower(object?.plural ?? "records")] as const);

  const close = () => { stop.current?.abort(); onClose(); };
  const run = async () => {
    const control = new AbortController();
    stop.current = control;
    setError(null); setDone(0);
    try {
      const ctx = await reach(crm, crm.backend, picked, cols);
      const file = await tableFile({ title: what === "shown" && view && view.name !== title ? `${title}, ${view.name}` : title, sheet: title, rows: picked, cols, ctx, format, day: localDay(new Date(), ctx.tz), onProgress: setDone, signal: control.signal });
      download(file.name, file.data as BlobPart, file.mime);
      toast.success(`${count(file.rows, noun[0], noun[1])} exported`);
      onClose();
    } catch (e) {
      if ((e as Error).name === "AbortError") return;
      setError(e instanceof Error && e.message ? e.message : "The file couldn't be made. Try again."); setDone(null);
    }
  };
  const busy = done !== null;
  return (
    <Sheet open onClose={close} label={`Export ${title}`} title={`Export ${title}`} width={480}
      footer={<><Button onClick={close}>{busy ? "Stop" : "Cancel"}</Button><Button variant="primary" loading={busy} disabled={waiting || !picked.length || all.state === "error" || !!again} onClick={() => { void run(); }}>Export {picked.length && !waiting ? count(picked.length, noun[0], noun[1]) : ""}</Button></>}>
      <div className="kcx-form">
        {(view || rows) && (
          <Choices<"shown" | "all"> label="What to export" value={what} onChange={setWhat} disabled={busy} options={[
            { value: "shown", title: view ? (rows ? `What's in ${view.name} now` : view.name) : "The ones you chose", body: `${(rows || all.state === "ready") && !counting ? count(shown.length, noun[0], noun[1]) : "Counting…"}${view ? `, ${count(columnsIn(exportColumns(crm, src, view, { ids: false })), "column")}` : ""}` },
            { value: "all", title: `All ${src.listId ? "of the list" : noun[1]}`, body: `${all.state === "ready" ? count(all.rows.length, noun[0], noun[1]) : `${count(all.loaded, noun[0], noun[1])} loaded so far`}, every attribute` },
          ]} />
        )}
        <div className="kcx-field">
          <span className="kcx-label">Format</span>
          <Segmented ariaLabel="Format" value={format} onChange={setFormat} options={[{ value: "csv", label: "CSV" }, { value: "xlsx", label: "Excel" }]} />
          <p className="kcx-hint">{format === "csv" ? "Opens in any spreadsheet, and imports back into Kanbo." : "A workbook with real dates, numbers and currencies, ready to sort and filter."}</p>
        </div>
        <Check checked={ids} onChange={setIds} disabled={busy}>Include record IDs, so an edited file can update the same {src.listId ? "records" : noun[1]}, with the same links, when you import it</Check>
        {all.state === "error" && <Note tone="error">The {noun[1]} didn't load. <button type="button" className="kcx-link" onClick={all.retry}>Try again</button></Note>}
        {again && all.state !== "error" && !waiting && <Note tone="error">Some of these didn't load. <button type="button" className="kcx-link" onClick={again}>Try again</button></Note>}
        {waiting && <p className="kcx-hint" role="status">Loading {noun[1]}… {all.loaded && all.state === "loading" ? count(all.loaded, "so far", "so far") : ""}</p>}
        {error && <Note tone="error">{error}</Note>}
        {busy && <Meter label="Making the file" value={done} max={Math.max(1, picked.length)} showValue />}
        {!waiting && !picked.length && all.state === "ready" && <p className="kcx-hint">There's nothing here to export yet.</p>}
      </div>
    </Sheet>
  );
}
