/* The last step: saving, in batches that can wait; then what happened, a file of what didn't go in, and a way to take it back out. */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button, Icon, Meter } from "../../../components/primitives";
import { useCrm } from "../../data/store";
import { useConfirm } from "../../kit";
import { CrmLink, go } from "../../router";
import { download, toCsv } from "../../lib/csv";
import { Note, count, lower, nf } from "../settings/bits";
import { problemRows, type Failure, type FileTable, type RunProgress } from "./engine";
import { madeAll } from "./drafts";
import { forgetImport, madeBy, watchImport, type ActiveActivity, type ActiveImport, type ActiveRecords } from "./job";
import { useTakeBack, type Added } from "./takeBack";

const PHASE: Record<RunProgress["phase"], string> = { setup: "Getting attributes and options ready", links: "Adding the records these link to", rows: "Saving rows", done: "Done" };

interface After { onAgain(): void; /** the rows it never reached, when they can still go in from here */ onCarryOn(): void }
export function RunStep({ active, ...after }: { active: ActiveImport } & After) {
  useEffect(() => watchImport(), []);
  if (!active.result) return <Running active={active} />;
  return active.kind === "records" ? <Records active={active} {...after} /> : <Activity active={active} {...after} />;
}

function Running({ active }: { active: ActiveImport }) {
  const confirm = useConfirm();
  const { control, progress: p, paused } = active;
  const stop = async () => {
    control.pause();
    if (await confirm({ title: "Stop here?", body: "What's already saved stays. The rest waits here for a week, in this browser, in case you want to carry on.", action: "Stop the import", danger: true, cancel: "Carry on" })) control.stop();
    else control.resume();
  };
  const share = !p || p.phase === "setup" ? 0 : p.total ? Math.round((p.done / p.total) * 100) : 0;
  return (
    <div className="kcx-step kcx-running">
      <Meter label={p ? PHASE[p.phase] : "Starting"} value={share} tone="accent" showValue />
      <p className="kcx-body tnum" role="status">{p?.phase === "rows" ? `${nf(p.done)} of ${count(p.total, "row")}. ${nf(p.created)} new${active.kind === "records" ? `, ${nf(p.updated)} updated` : ""}${p.failed ? `, ${nf(p.failed)} not saved` : ""}.` : p ? `${PHASE[p.phase]}.` : ""}</p>
      {p?.trouble ? <Note tone="warn">Paused: {p.trouble}{p.unsure ? "" : " Kanbo keeps trying by itself, or you can try now."}</Note> : <p className="kcx-hint">You can carry on using the CRM: it keeps going, and says when it's done. Only closing this tab stops it.</p>}
      <div className="kcx-acts">
        {paused ? <Button variant="primary" onClick={() => control.resume()}>{p?.trouble && !p.unsure ? "Try now" : "Carry on"}</Button> : <Button onClick={() => control.pause()}>Pause</Button>}
        <Button variant="ghost" onClick={() => { void stop(); }}>Stop</Button>
      </div>
    </div>
  );
}

function Head({ icon, children }: { icon: "alert" | "check" | "dot" | "pause"; children: ReactNode }) {
  const end = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (!document.activeElement || document.activeElement === document.body) end.current?.focus({ preventScroll: true }); }, []);
  return <p ref={end} tabIndex={-1} className="kcx-result-head" data-icon={icon}><Icon name={icon} size={20} /><strong>{children}</strong></p>;
}
const lostOf = (f: Failure[]) => new Set(f.filter((x) => !x.leftOut).map((x) => x.n)).size;
/** Rows that are in with something wrong. Each is in one of the two: something was left empty, or it only got what was chosen for new rows. */
export function gapsOf(f: Failure[]): { empty: number; stood: number } {
  const lost = new Set(f.filter((x) => !x.leftOut).map((x) => x.n)), empty = new Set(f.filter((x) => x.leftOut && !x.stoodIn && !lost.has(x.n)).map((x) => x.n));
  return { empty: empty.size, stood: new Set(f.filter((x) => x.leftOut && x.stoodIn && !lost.has(x.n) && !empty.has(x.n)).map((x) => x.n)).size };
}
const rowsIn = (f: Failure[]) => new Set(f.map((x) => x.n)).size;
/** "1 row went in with something left empty": after an import was carried on, only the rows since then are known. */
const Gaps = ({ empty, stood, since, how }: { empty: number; stood: number; since: boolean; how: "empty" | "out" }) => (
  <>
    {empty > 0 && <li data-tone="warn">{count(empty, "row")} went in with something left {how}{since ? ", since you carried on" : ""}</li>}
    {stood > 0 && <li data-tone="warn">{count(stood, "row")} said something that couldn't be used, so {stood === 1 ? "it" : "they"} got your choice for new records{since ? ", since you carried on" : ""}</li>}
  </>
);
const AllOfIt = ({ failed }: { failed: number }) => <li>These numbers are for the whole file, with what went in before you carried on{failed > 0 ? `. The reasons for ${count(failed, "row that wasn't", "rows that weren't")} imported then aren't kept` : ""}</li>;

/** Why rows, or parts of them, were left out; and those rows as a file. */
function Failures({ table, failures, called = "not imported", children }: { table: FileTable; failures: Failure[]; /** what the file's name ends with */ called?: string; children: ReactNode }) {
  if (!failures.length) return null;
  const reasons = [...failures.reduce((m, f) => { const why = `${f.col === null ? "" : `${table.headers[f.col]}: `}${f.message}`; return m.set(why, (m.get(why) ?? 0) + 1); }, new Map<string, number>())].sort((a, b) => b[1] - a[1]);
  const file = () => download(`${table.name.replace(/\.[a-z]+$/i, "")}, ${called}.csv`, toCsv(problemRows(table, failures), { bom: true }), "text/csv;charset=utf-8");
  return (
    <Note tone="warn"><p>{children}</p>
      <ul className="kcx-also">{reasons.slice(0, 5).map(([why, n]) => <li key={why}>{why}{n > 1 ? `, ${count(n, "row")}` : ""}</li>)}{reasons.length > 5 && <li>and {count(reasons.length - 5, "other reason")}</li>}</ul>
      <div className="kcx-acts"><Button size="sm" onClick={file}>Download {count(rowsIn(failures), "row")}</Button></div></Note>
  );
}

/** Takes back out what an import made. The past import does it when there is one: it also knows what's been changed since. */
function useUndo(active: ActiveImport) {
  const crm = useCrm(), takeBack = useTakeBack();
  const [state, setState] = useState<"idle" | "busy" | "done">("idle");
  const undo = async (a: Omit<Added, "importId" | "name">) => {
    setState("busy");
    const done = (await takeBack({ ...a, importId: active.importId, name: active.name })) === "done";
    if (done && active.importId && active.result?.left) await forgetImport(crm.workspaceId, crm.me.id);      // the rest isn't wanted either
    setState(done ? "done" : "idle");
  };
  return { state, undo };
}
const History = ({ active, gone }: { active: ActiveImport; gone: boolean }) => (active.importId ? <p className="kcx-hint">It's in <CrmLink className="kcx-link" to={{ page: "import", tab: "history" }}>Import history</CrmLink>{gone ? "." : ", where you can delete what it added for 90 days."}</p> : null);

function Records({ active, onAgain, onCarryOn }: { active: ActiveRecords } & After) {
  const { job, listName } = active, result = active.result!;
  const { object, listId } = job.env, one = lower(object.singular), many = lower(object.plural);
  const { state, undo } = useUndo(active);
  // an import carried on is one import: both parts are counted, and both parts go
  const all = active.whole ?? { created: result.created.length, updated: result.updated.length, skipped: result.skipped, failed: lostOf(result.failures), links: result.linksCreated };
  const lost = all.failed, gaps = gapsOf(result.failures), saved = all.created + all.updated, whole = !!active.importId, before = active.before, bad = rowsIn(result.failures), here = lostOf(result.failures);
  const made = whole ? all.created : result.created.length, linked = whole ? all.links : 0, added = made + linked;
  const takeBack = () => undo({ ids: result.created, n: added, one: linked ? "record" : one, many: linked ? "records" : many, links: whole ? linked : result.linksCreated, updated: whole ? all.updated : result.updated.length, made: madeAll(active.before?.made, madeBy(job.plan, result.made)), unfinished: whole && result.left > 0 });
  return (
    <div className="kcx-step kcx-result">
      <Head icon={state === "done" ? "dot" : result.fatal ? "alert" : result.stopped ? "pause" : saved || result.linksUpdated ? "check" : "dot"}>{state === "done" ? "You deleted what it added" : result.fatal ? "The import stopped" : result.stopped ? "You stopped the import" : !saved ? (all.links ? `Only ${all.links === 1 ? "a record" : "records"} to link to went in` : result.linksUpdated ? `${result.linksUpdated === 1 ? "A linked record" : "Linked records"} updated` : "Nothing was imported") : lost ? `Imported, apart from ${count(lost, "row")}` : gaps.empty ? "Imported, with some gaps" : "It's all in"}</Head>
      {result.fatal && <Note tone="error">{result.fatal}</Note>}
      <dl className="kcx-counts">
        <div><dt>New {all.created === 1 ? one : many}</dt><dd>{nf(all.created)}</dd></div>
        <div><dt>Updated</dt><dd>{nf(all.updated)}</dd></div>
        {listId && <div><dt>In {listName}{before ? " since you carried on" : ""}</dt><dd>{nf(result.entries)}</dd></div>}
        <div><dt>Skipped</dt><dd>{nf(all.skipped)}</dd></div>
        <div data-tone={lost ? "bad" : undefined}><dt>Not imported</dt><dd>{nf(lost)}</dd></div>
      </dl>
      {(all.links > 0 || result.linksUpdated > 0 || result.left > 0 || gaps.empty + gaps.stood > 0 || !!before) && (
        <ul className="kcx-also">
          {!!before && <AllOfIt failed={before.counts.failed} />}
          {all.links > 0 && <li>{count(all.links, "other record was", "other records were")} added, because {all.links === 1 ? "a row in the file links to it" : "rows in the file link to them"}</li>}
          {result.linksUpdated > 0 && <li>{count(result.linksUpdated, "linked record was", "linked records were")} filled in from this file</li>}
          <Gaps {...gaps} since={!!before} how="empty" />
          {result.left > 0 && <li data-tone="warn">{count(result.left, "row was", "rows were")} never reached</li>}
        </ul>
      )}
      <Failures table={job.table} failures={result.failures}>{here ? (bad === 1 ? "The row with a problem is in a CSV, with the reason beside it. Fix it there and import that file: the same columns are remembered." : "The rows with problems are in a CSV, with the reason beside each. Fix them there and import that file: the same columns are remembered.") : bad === 1 ? "1 row is in, but something it said couldn't be used. Get that row as a CSV with the reason beside it, fix it and import that file to put it right." : `${count(bad, "row")} are in, but something they said couldn't be used. Get those rows as a CSV with the reason beside each, fix them and import that file to put them right.`}</Failures>
      <div className="kcx-acts">
        {result.left > 0 && state === "idle" && <Button variant="primary" onClick={onCarryOn}>Carry on with the rest</Button>}
        <Button variant={result.left > 0 && state === "idle" ? undefined : "primary"} onClick={() => go(listId ? { page: "list", id: listId } : { page: "object", slug: object.slug })}>Open {listName ?? many}</Button>
        <Button onClick={onAgain}>Import another file</Button>
        {added > 0 && state !== "done" && <Button variant="ghost" icon="trash" loading={state === "busy"} onClick={() => { void takeBack(); }}>Delete what it added ({nf(added)})</Button>}
      </div>
      <History active={active} gone={state === "done"} />
    </div>
  );
}

function Activity({ active, onAgain, onCarryOn }: { active: ActiveActivity } & After) {
  const { job, kind } = active, result = active.result!, one = kind === "notes" ? "note" : "task";
  const { state, undo } = useUndo(active);
  const out = result.failures.filter((f) => !f.leftOut), gone = new Set(out.map((f) => f.n));
  const before = active.before, lost = active.whole?.failed ?? gone.size, gaps = gapsOf(result.failures), all = active.whole?.created ?? result.created, look = result.failures.filter((f) => !gone.has(f.n));
  return (
    <div className="kcx-step kcx-result">
      <Head icon={state === "done" ? "dot" : result.fatal ? "alert" : result.stopped ? "pause" : all ? "check" : "dot"}>{state === "done" ? "You deleted what it added" : result.fatal ? "The import stopped" : result.stopped ? "You stopped the import" : !all ? "Nothing was imported" : lost ? `Imported, apart from ${count(lost, "row")}` : gaps.empty ? "Imported, with some gaps" : "It's all in"}</Head>
      {result.fatal && <Note tone="error">{result.fatal}</Note>}
      <dl className="kcx-counts">
        <div><dt>New {all === 1 ? one : kind}</dt><dd>{nf(all)}</dd></div>
        <div data-tone={lost ? "bad" : undefined}><dt>Not imported</dt><dd>{nf(lost)}</dd></div>
      </dl>
      {(result.left > 0 || gaps.empty + gaps.stood > 0 || !!before) && (
        <ul className="kcx-also">
          {!!before && <AllOfIt failed={before.counts.failed} />}
          <Gaps {...gaps} since={!!before} how="out" />
          {result.left > 0 && <li data-tone="warn">{count(result.left, "row was", "rows were")} never reached</li>}
        </ul>
      )}
      {/* there's nothing to recognise a note by: a file to import again can only hold the rows that aren't in */}
      <Failures table={job.table} failures={out}>{gone.size === 1 ? "The row that didn't go in is in a CSV, with the reason beside it. Fix it" : "The rows that didn't go in are in a CSV, with the reason beside each. Fix them"} there and import only that file: importing the whole one again would add its {kind} twice.</Failures>
      <Failures table={job.table} failures={look} called="to look at">{rowsIn(look) === 1 ? `This row is in, but something it said couldn't be used. This CSV has it, with the reason beside it, to put right here by hand. Don't import it: that would add the ${one} twice.` : `These rows are in, but some of what they said couldn't be used. This CSV has them, with the reason beside each, to put right here by hand. Don't import it: that would add its ${kind} twice.`}</Failures>
      <div className="kcx-acts">
        {result.left > 0 && state === "idle" && <Button variant="primary" onClick={onCarryOn}>Carry on with the rest</Button>}
        <Button variant={result.left > 0 && state === "idle" ? undefined : "primary"} onClick={() => go({ page: kind })}>Open {kind}</Button>
        <Button onClick={onAgain}>Import another file</Button>
        {all > 0 && state !== "done" && <Button variant="ghost" icon="trash" loading={state === "busy"} onClick={() => { void undo({ n: all, one, many: kind, unfinished: result.left > 0 }); }}>Delete what it added ({nf(all)})</Button>}
      </div>
      <History active={active} gone={state === "done"} />
    </div>
  );
}
