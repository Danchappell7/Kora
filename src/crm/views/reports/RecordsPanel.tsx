/* ============================================================
   KANBO CRM — the records behind a value: beside the dashboard on a
   wide screen (so opening one keeps the list), a sheet on a small one.
   ============================================================ */
import { siteOrigin } from "../../../lib/native";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ColumnRef, CrmRecord, Id } from "../../../../supabase/functions/_shared/crm/types";
import { columnInfo, resolve } from "../../../../supabase/functions/_shared/crm/filter";
import { CLICK_LIMIT } from "../../../../supabase/functions/_shared/crm/report";
import { formatValue } from "../../../../supabase/functions/_shared/crm/values";
import { Button, IconButton, Sheet } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import { useCrm, useRecordNames, useSide } from "../../data/store";
import { RecordAvatar, Skeleton, ValueView } from "../../kit";
import { crmPath } from "../../router";
import { useOverlays } from "../../shell/overlays";
import type { PickedValue } from "./charts";
import { downloadCsv } from "./exporting";
import { plural } from "./format";

const PAGE = 100, NONE: Id[] = [];
export interface PanelProps { picked: PickedValue & { report: string; column?: ColumnRef | null }; wide: boolean; onClose(): void }

export function RecordsPanel({ picked, wide, onClose }: PanelProps) {
  const crm = useCrm();
  const overlays = useOverlays();
  const toast = useToast();
  // behind emails, meetings and calls: the records they were with, asked for now
  const { activity } = picked, { tz } = crm.evalCtx();
  const met = useSide<Id[]>(activity ? `report-behind:${tz}:${JSON.stringify(activity)}` : "report-behind:none", (b) => (activity ? b.activityRecords({ ...activity, zone: tz }) : Promise.resolve(NONE)), activity ? { what: "interactions" } : undefined);
  const given = activity ? met.data ?? NONE : picked.ids;
  const [show, setShow] = useState(PAGE);
  const [q, setQ] = useState("");
  const [on, setOn] = useState<Id | null>(null);
  const head = useRef<HTMLHeadingElement>(null);
  useEffect(() => { setShow(PAGE); setQ(""); setOn(null); }, [picked.ids]);
  /* closing hands the keyboard back to the bar it came from */
  const from = useRef<Element | null>(null);
  useEffect(() => {
    if (!wide) return;
    const was = document.activeElement;
    if (was && was !== document.body && !was.closest(".kcg-panel")) from.current = was;
    head.current?.focus({ preventScroll: true });
  }, [picked, wide]);
  const wideRef = useRef(wide); wideRef.current = wide;
  useEffect(() => () => { const el = from.current as HTMLElement | null; if (wideRef.current && el?.isConnected) window.setTimeout(() => { if (!document.activeElement || document.activeElement === document.body) el.focus({ preventScroll: true }); }, 0); }, []);

  const searching = q.trim().toLowerCase();
  // biggest first when the report adds something up, so the ones that matter lead
  const ids = useMemo(() => {
    const col = picked.column;
    if (!col || col.attr.includes(":")) return given;
    const ctx = crm.evalCtx(), worth = new Map(given.map((id) => { const r = crm.peek(id), v = r ? resolve({ record: r, entry: null }, col, ctx) : null; return [id, typeof v === "number" ? v : -Infinity] as const; }));
    return [...given].sort((a, b) => { const x = worth.get(a)!, y = worth.get(b)!; return x === y ? 0 : y > x ? 1 : -1; });
  }, [picked, given, crm]);
  const names = useRecordNames(searching ? ids : ids.slice(0, show));
  const found = useMemo(() => (searching ? ids.filter((id) => names.get(id)?.name.toLowerCase().includes(searching)) : ids), [ids, searching, names]);
  const shown = found.slice(0, show);
  const objects = new Set(shown.map((id) => names.get(id)?.objectId).filter(Boolean));
  const objectId = objects.size === 1 ? [...objects][0]! : null;

  const open = (id: Id) => { setOn(id); overlays.peekRecord(id, found); };
  const [saving, setSaving] = useState(false);
  const save = async () => {
    // not all of them may be here yet: a list with some left out would say nothing of it
    const left = ids.filter((id) => !crm.peek(id)), more = new Map<Id, CrmRecord>();
    if (left.length) {
      setSaving(true);
      try { for (const r of await crm.backend.recordsById(left)) more.set(r.id, r); } catch { toast.error("The list wasn't downloaded. Try again."); return; } finally { setSaving(false); }
    }
    const recs = ids.flatMap((id) => crm.peek(id) ?? more.get(id) ?? []);
    const col = picked.column && !picked.column.attr.includes(":") ? picked.column : null, ctx = crm.evalCtx(), about = col && columnInfo(col, ctx);
    downloadCsv([["Name", "Kind", ...(col ? [about?.title ?? "Value"] : []), "Link"], ...recs.map((r) => {
      const v = col ? resolve({ record: r, entry: null }, col, ctx) : null;
      return [r.name, crm.object(r.objectId)?.singular ?? "", ...(col ? [typeof v === "number" ? v : about?.attr ? formatValue(about.attr, v, ctx) : String(v ?? "")] : []), `${siteOrigin()}${crmPath({ page: "record", slug: crm.object(r.objectId)?.slug ?? "", id: r.id })}`];
    })], `${picked.report} ${picked.label}`);
  };
  const all = `${given.length < CLICK_LIMIT ? "" : activity ? "the latest " : "the first "}${plural(given.length, "record")}`;
  const body = activity && !met.data ? (
    met.state === "error" ? <><p className="kcg-panel-none" role="alert">Who they were with didn't load.</p><div><Button size="sm" onClick={met.reload}>Try again</Button></div></> : <Skeleton rows={6} label="Finding who they were with" />
  ) : (
    <>
      <p className="kcg-panel-sum"><b>{picked.value}</b> · {activity ? `with ${all}` : all}</p>
      {given.length > 12 && <input className="kfield" data-size="sm" data-variant="search" type="search" placeholder="Find by name" aria-label="Find a record in this list" value={q} onChange={(e) => setQ(e.target.value)} />}
      <ul className="kcg-panel-list">
        {shown.map((id) => {
          const r = names.get(id);
          return (
            <li key={id}>
              <button type="button" onClick={() => open(id)} aria-current={on === id || undefined} disabled={!r}>
                {r ? <>
                  <RecordAvatar record={r} size={24} />
                  <span className="kcg-panel-name">{r.name || "No name"}</span>
                  {picked.column && !picked.column.attr.includes(":") && <span className="kcg-panel-value"><ValueView col={picked.column} row={{ record: r, entry: null }} compact /></span>}
                </> : <Skeleton rows={1} kind="text" />}
              </button>
            </li>
          );
        })}
      </ul>
      {searching && !found.length && <p className="kcg-panel-none">No names match “{q.trim()}”.</p>}
      {found.length > show && <Button size="sm" variant="ghost" full onClick={() => setShow((n) => n + PAGE)}>Show {Math.min(PAGE, found.length - show)} more</Button>}
    </>
  );
  const foot = (
    <>
      {given.length > 0 && <Button size="sm" variant="ghost" icon="copy" loading={saving} onClick={() => void save()}>Download list</Button>}
      {objectId && <Button size="sm" icon="plus" onClick={() => overlays.addToList(found.slice(0, 500), objectId)}>Add to list</Button>}
    </>
  );
  if (!wide) return <Sheet open onClose={onClose} label={`Records: ${picked.label}`} title={picked.label} footer={foot}><div className="kcg-panel-in">{body}</div></Sheet>;
  return (
    <aside className="kcg-panel" aria-label={`Records behind ${picked.label}`} onKeyDown={(e) => { if (e.key === "Escape" && !e.defaultPrevented) { e.stopPropagation(); onClose(); } }}>
      <header>
        <div>
          <h2 ref={head} tabIndex={-1}>{picked.label}</h2>
          <p>{picked.report}</p>
        </div>
        <IconButton icon="x" size="sm" label="Close the list" onClick={onClose} />
      </header>
      <div className="kcg-panel-in">{body}</div>
      <footer>{foot}</footer>
    </aside>
  );
}
