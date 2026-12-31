/* ============================================================
   KANBO CRM: a record's first screen. The facts that matter most (six
   at most, edited where they stand), what AI makes of it, what's next,
   and the last few things that happened.
   ============================================================ */
import { useEffect, useMemo, useState } from "react";
import type { ColumnRef, CrmRecord, Id, RecordPageConfig, Row } from "../../../../supabase/functions/_shared/crm/types";
import { columnInfo, forView } from "../../../../supabase/functions/_shared/crm/filter";
import { AiFlag, AiMark, Button, Icon, IconButton, Vellum } from "../../../components/primitives";
import { aiOff, aiShown } from "../../data/backend";
import { useCrm, useNow, useSide } from "../../data/store";
import { AttrIcon, RelTime, Skeleton, ValueField } from "../../kit";
import { useOverlays } from "../../shell/overlays";
import { upcoming } from "../home/meetings";
import { ActivityTitle } from "./activity";
import { sayError, useGone } from "./around";
import { ColumnValue, Fail } from "./bits";
import { useInteractions } from "./calls";
import { dayAndTime } from "./dates";
import { useRowEdits } from "./details";
import { TaskRow, useRecordTasks, useTaskActions } from "./tasks";
import { TimelineList, useTimeline, type TimelineLinks } from "./timeline";

function Highlight({ col, row, canWrite, onOpenRecord, error, onEdit }: { col: ColumnRef; row: Row; canWrite: boolean; onOpenRecord(id: Id): void; error?: string; onEdit(id: Id, v: Parameters<ReturnType<typeof useRowEdits>["edit"]>[1]): void }) {
  const crm = useCrm();
  const info = columnInfo(col, forView(crm.evalCtx()));
  if (!info) return null;
  const a = !col.via?.length ? info.attr : null;
  const editable = canWrite && a && !info.readOnly && !a.listId;
  return (
    <div className="kcr-hi">
      <span className="kcr-hi-l"><AttrIcon type={info.type} size={12} />{info.title}</span>
      {editable && a
        ? <ValueField attr={a} value={row.record.values[a.id] ?? null} row={row} recordId={row.record.id} hideLabel layout="side" error={error} onChange={(v) => onEdit(a.id, v)} onOpenRecord={onOpenRecord} />
        : <span className="kcr-hi-v"><ColumnValue col={col} row={row} onOpenRecord={onOpenRecord} /></span>}
    </div>
  );
}

/* ---------------- the summary ---------------- */
type Summary = { text: string; at: string } | null;
export function AiSummary({ record }: { record: CrmRecord }) {
  const crm = useCrm();
  const worth = !!record.comms?.last;
  const [ask, setAsk] = useState(false);
  const [again, setAgain] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // only for someone who stays: flicking through records shouldn't write a summary of each
  useEffect(() => {
    setAsk(false); setError(null);
    if (!worth || !crm.ai) return;
    const t = window.setTimeout(() => setAsk(true), 800);
    return () => window.clearTimeout(t);
  }, [record.id, worth, crm.ai]);
  const side = useSide<Summary>(ask ? `rec:summary:${record.id}` : "rec:summary:none", (b) => (ask ? b.summarizeRecord(record.id) : Promise.resolve(null)));
  const data = ask ? side.data : null;
  const refresh = async () => {
    setAgain(true); setError(null);
    try { const s = await crm.backend.summarizeRecord(record.id, true); side.set(() => s); } catch (e) { setError(sayError(e)); } finally { setAgain(false); }
  };
  const why = error ?? (ask && side.state === "error" ? side.error : null);
  // (the button says it)
  const failed = why?.replace(/(\S)\s+Try again\.$/, "$1") ?? null;
  const busy = again || (ask && side.state === "loading" && !side.data);
  if (!aiShown(crm)) return null;
  if (!crm.ai) return <p className="kcr-hint" role="note"><AiMark size={14} /><span>{aiOff(crm)}</span></p>;
  if (!data && !busy && !failed) return <div className="kcr-hint"><AiMark size={14} /><span>A few lines on where things stand, from the email, meetings and notes here.</span><Button size="sm" onClick={() => setAsk(true)}>Summarise</Button></div>;
  return (
    <Vellum flag={false}>
      <div className="kcr-sum-h"><h3 className="kcr-h"><AiMark size={14} thinking={busy} /> Summary</h3><span className="kcr-grow" />{data && !busy && <><RelTime iso={data.at} className="kcr-when" /><AiFlag text={data.text} /><IconButton icon="refresh" size="sm" label="Write it again" onClick={() => void refresh()} /></>}</div>
      {busy && !data ? <Skeleton rows={3} kind="text" label="Writing a summary" />
        : failed && !data ? <p className="kcr-quiet">{failed} <button type="button" className="kcr-textbtn" onClick={() => { if (error) void refresh(); else side.reload(); }}>Try again</button></p>
          : <p className="kcr-words">{data?.text}</p>}
      {failed && data && <p className="kcr-quiet" role="alert">{failed}</p>}
    </Vellum>
  );
}

/* ---------------- what's next ---------------- */
function Upcoming({ record, canWrite, onTab }: { record: CrmRecord; canWrite: boolean; onTab(id: string): void }) {
  const overlays = useOverlays();
  const now = useNow();
  const { side, list } = useRecordTasks(record.id);
  const { patch, drop } = useTaskActions(side);
  const inter = useInteractions(record, undefined, 60), gone = useGone();
  const meetings = upcoming(inter.items.filter((i) => i.kind === "meeting" && !gone.has(i.id)), now).slice(0, 3);
  const open = (list ?? []).filter((t) => !t.done).sort((a, b) => (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999"));
  if (!list && side.state === "error") return <Fail what="What's next" message={side.error} onRetry={side.reload} />;
  return (
    <section className="kcr-block" aria-label="Coming up">
      <div className="kcr-tab-head"><h3 className="kcr-h">Coming up</h3><span className="kcr-grow" />{canWrite && <Button size="sm" variant="ghost" icon="plus" onClick={() => overlays.newTask({ recordIds: [record.id] })}>Task</Button>}</div>
      {!list || (!inter.live && inter.state === "loading") ? <Skeleton rows={2} /> : !meetings.length && !open.length ? (inter.live ? <p className="kcr-quiet">Nothing planned. A next step keeps it moving.</p> : <Fail what="What's next" message={inter.error} onRetry={inter.reload} />) : (
        <ul className="kcr-tasks">
          {meetings.map((m) => <li key={m.id} className="kcr-next"><Icon name="calendar" size={16} sw={1.75} /><button type="button" className="kcr-next-t kcr-next-open" onClick={() => overlays.openMeeting(m.id)}><ActivityTitle i={m} /></button><span className="kcr-when">{dayAndTime(m.at, now)}</span></li>)}
          {open.slice(0, 4).map((t) => <TaskRow key={t.id} task={t} hideRecord={record.id} compact onPatch={(p) => void patch(t, p)} onDelete={() => drop(t)} />)}
        </ul>
      )}
      {open.length > 4 && <button type="button" className="kcr-textbtn" onClick={() => onTab("tasks")}>All {open.length} tasks</button>}
    </section>
  );
}

export function Overview({ record, page, canWrite, links, onTab, onOpenRecord }: { record: CrmRecord; page: RecordPageConfig; canWrite: boolean; links: TimelineLinks; onTab(id: string): void; onOpenRecord(id: Id): void }) {
  const row = useMemo<Row>(() => ({ record, entry: null }), [record]);
  const { errors, edit } = useRowEdits(row);
  const t = useTimeline(record, null);
  const now = Date.now();
  const latest = t.items.filter((i) => Date.parse(i.at) <= now).slice(0, 5);
  return (
    <section className="kcr-tab kcr-overview" aria-label="Overview">
      {page.highlights.length > 0 && <div className="kcr-his">{page.highlights.map((c) => <Highlight key={`${c.via?.join(">") ?? ""}${c.attr}`} col={c} row={row} canWrite={canWrite} onOpenRecord={onOpenRecord} error={errors[c.attr]} onEdit={edit} />)}</div>}
      {page.showSummary && <AiSummary record={record} />}
      <Upcoming record={record} canWrite={canWrite} onTab={onTab} />
      <section className="kcr-block" aria-label="Latest activity">
        <div className="kcr-tab-head"><h3 className="kcr-h">Latest activity</h3><span className="kcr-grow" /><Button size="sm" variant="ghost" iconRight="arrowRight" onClick={() => onTab("activity")}>All activity</Button></div>
        {t.error && !latest.length ? <Fail what="Activity" message={t.error} onRetry={t.retry} /> : t.loading && !latest.length ? <Skeleton rows={4} /> : latest.length ? <TimelineList items={latest} record={record} links={links} flat /> : <p className="kcr-quiet">Nothing yet.</p>}
      </section>
    </section>
  );
}
