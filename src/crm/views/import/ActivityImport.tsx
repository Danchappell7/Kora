/* Importing notes and tasks: the file, what each column is and how rows find their record, a check of every row, then the import. */
import { useEffect, useMemo, useRef, useState } from "react";
import type { CrmImport, Id } from "../../../../supabase/functions/_shared/crm/types";
import { Button, EmptyState, Icon, Meter, Segmented } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import { useCrm, useWrong } from "../../data/store";
import { CrmPage, RelTime } from "../../kit";
import { CrmLink, go } from "../../router";
import { Check, Choices, Note, count, lower, nf } from "../settings/bits";
import { FIELDS, activityKey, activityLookups, activityProblems, checkActivity, findable, guessActivity, plainText, type ActivityChecked, type ActivityColumn, type ActivityEnv, type ActivityKindOf, type ActivityOptions, type ActivityTarget } from "./activity";
import { byHeader, NOTHING, planFor, printOf, readPlan, useDraft, type Carry } from "./drafts";
import { lookupOf, sampleOf, type FileTable, type Lookup } from "./engine";
import { FileStep, type Pasting } from "./FileStep";
import { ACTIVITY_STEPS, CRUMBS, Steps, ToHistory, restOf, useLeaving } from "./ImportPage";
import { beforeOf, caughtUp, startActivityImport, type Left } from "./job";
import { tableOf, type Source } from "./source";

const PAGE = 100;

export function ActivityImport({ kind, source, onSource, resume, unfinished, carry, pasting }: { kind: ActivityKindOf; pasting: Pasting; source: Source | null; onSource(s: Source | null): void; resume: Left | null; unfinished: { left: Left; onCarryOn(): void; onForget(): void } | null; carry: Carry | null }) {
  const crm = useCrm(), toast = useToast();
  const one = kind === "notes" ? "note" : "task";
  const env = useMemo((): ActivityEnv => ({
    objects: crm.objects.filter((o) => o.enabled && crm.level({ objectId: o.id }) >= 2).sort((a, b) => a.position - b.position), attrsOf: (id) => crm.attrsOf({ objectId: id }),
    members: crm.members.filter((m) => m.role !== "guest"), me: crm.me.id, tz: crm.evalCtx().tz, mayName: crm.isAdmin,
  }), [crm]);
  const [step, setStep] = useState(resume ? 2 : 0);
  const [columns, setColumns] = useState<ActivityColumn[]>((resume?.columns as unknown as ActivityColumn[] | undefined) ?? []);
  const [options, setOptions] = useState<ActivityOptions>({ missing: "keep", assignee: crm.me.id, names: true, ...(resume?.options as unknown as Partial<ActivityOptions> | undefined) });
  const [starting, setStarting] = useState(false), [refused, setRefused] = useState<string | null>(null), [back, setBack] = useState(false);
  const firstRow = (source?.header ?? 0) + 2;
  const whole = useMemo(() => (source ? tableOf(source) : null), [source]);
  const skip = useMemo(() => (carry && whole && carry.imp.status === "running" && printOf(whole) === carry.plan.print ? carry.plan.through + 1 : 0), [carry, whole]);
  const table = useMemo(() => whole && restOf(whole, skip, firstRow), [whole, skip, firstRow]);
  const mapped = useRef<FileTable | null>(resume ? table : null);
  const top = useRef<HTMLHeadingElement>(null);
  const to = (n: number) => { setStep(n); requestAnimationFrame(() => top.current?.focus({ preventScroll: false })); };

  const goesOn = !!resume || skip > 0;
  const draft = useDraft(crm.backend, carry && (carry.imp.status === "draft" || skip) ? carry.imp.id : null);
  const begun = useRef(false);
  useEffect(() => {
    if (!step || goesOn || !table || !source || columns.length !== table.headers.length) return;
    draft.put({ kind, name: source.name.slice(0, 200), objectId: null, listId: null, status: "draft", counts: { rows: table.rows.length, created: 0, updated: 0, skipped: 0, failed: 0 }, plan: planFor(table, { step, columns, options }) });
    if (!begun.current) { begun.current = true; void draft.flush(); }
  }, [draft, step, goesOn, kind, table, source, columns, options]);
  useLeaving(step > 0, () => goesOn || draft.safe(), source?.name ?? "This import");

  // the same file, imported before: notes and tasks have nothing to be recognised by, so they'd go in twice
  const [past, setPast] = useState<CrmImport[]>([]);
  useEffect(() => { let gone = false; crm.backend.imports().then((a) => { if (!gone) setPast(a); }, () => {}); return () => { gone = true; }; }, [crm.backend]);
  const print = whole && step > 0 ? printOf(whole) : null;
  const twice = goesOn || !print ? undefined : past.find((i) => i.kind === kind && (i.status === "done" || i.status === "running") && i.counts.created > 0 && readPlan(i)?.print === print);

  const begin = () => {
    if (!table) return;
    if (mapped.current === table) { to(1); return; }
    mapped.current = table;
    const guess = guessActivity(table, kind, env), was = carry ? byHeader<ActivityColumn>(carry.plan, table.headers, guess) : null;
    setColumns(was ? was.columns.map((c) => (c.target && alive(c.target, env) ? c : { ...c, target: { kind: "skip" } })) : guess);
    setBack(!!was?.all);
    if (carry) setOptions((o) => ({ ...o, ...(carry.plan.options as Partial<ActivityOptions>) }));
    to(was?.all && (skip || carry!.plan.step >= 2) ? 2 : 1);
  };
  const start = async (checked: ActivityChecked) => {
    if (!table || starting) return;
    setStarting(true); setRefused(null);
    const importId = resume?.importId ?? await draft.flush();
    if (!importId) { setStarting(false); setRefused(`Nothing has gone in. ${draft.why() ?? "Kanbo couldn't start the import."} Your choices are still here, so you can try again.`); return; }
    draft.stop();
    const before = await caughtUp(crm, importId, resume ? beforeOf(resume) : carry?.imp.status !== "running" ? null : skip ? { rows: skip, counts: carry.imp.counts, links: 0, print: { rows: carry.plan.rows, print: carry.plan.print } } : { rows: 0, counts: NOTHING, links: 0, print: null });
    startActivityImport(crm, { kind, env, table, columns, options, checked, firstRow }, {
      importId, name: source?.name ?? "Pasted rows",
      before,
      onAway: (r) => toast.action(r.fatal ? `The import stopped: ${r.fatal}` : `Import finished: ${count(r.created, one)} added`, "See the result", () => go({ page: "import", tab: kind }), { ms: 20000 }),
    });
  };
  const ready = !!table && columns.length === table.headers.length;
  return (
    <CrmPage title={`Import ${kind}`} crumbs={CRUMBS} actions={<ToHistory />}>
      <div className="kcx-import">
        <Steps step={step} onStep={to} names={ACTIVITY_STEPS} />
        <h2 ref={top} tabIndex={-1} className="kcx-step-title">{["Choose a file", "What is each column?", "Check before you import"][step]}</h2>
        {step === 0 && <><p className="kcx-body">{kind === "notes" ? "One row for each note, with a column that says who or what it's about. Import the records first: a note needs one to go on." : "One row for each task, with a column that says who or what it's about, if you have one. Import the records first, so tasks can be linked to them."}</p>
          <FileStep kind={kind} source={source} onSource={onSource} onNext={begin} looking={false} unfinished={unfinished} carry={carry} pasting={pasting} /></>}
        {step > 0 && twice && <Note tone="warn">This file was imported <RelTime iso={twice.finishedAt ?? twice.createdAt} />. Importing it again puts its {kind} in twice. You can delete what it added in <CrmLink className="kcx-link" to={{ page: "import", tab: "history" }}>Import history</CrmLink> first.</Note>}
        {step === 1 && ready && <Columns kind={kind} env={env} table={table!} columns={columns} options={options} back={back} onColumns={setColumns} onOptions={setOptions} onBack={() => to(0)} onNext={() => to(2)} />}
        {step === 2 && ready && <Preview kind={kind} env={env} table={table!} columns={columns} options={options} firstRow={firstRow} starting={starting} refused={refused} onBack={() => to(1)} onRun={(c) => { void start(c); }} />}
        {step > 0 && !ready && <EmptyState title="Start with a file" action={<Button onClick={() => to(0)}>Choose a file</Button>} />}
      </div>
    </CrmPage>
  );
}
const alive = (t: ActivityTarget, env: ActivityEnv): boolean => t.kind !== "record" || t.objectId === null || (env.objects.some((o) => o.id === t.objectId) && (t.by.startsWith("$") || env.attrsOf(t.objectId).some((a) => a.id === t.by && !a.archived)));

/** Everything a column could be, in groups. */
function choicesOf(kind: ActivityKindOf, env: ActivityEnv): { group: string; items: { key: string; label: string; target: ActivityTarget }[] }[] {
  const put = (label: string, target: ActivityTarget) => ({ key: activityKey(target), label, target });
  return [
    { group: kind === "notes" ? "The note" : "The task", items: FIELDS[kind].map((f) => put(f.label, { kind: "field", field: f.field })) },
    ...env.objects.map((o) => ({ group: `Which ${lower(o.singular)} it's about`, items: [
      ...findable(env.attrsOf(o.id)).filter((a) => a.unique).map((a) => put(`${o.singular}, by ${a.type === "email" ? "email" : a.type === "domain" ? "website" : lower(a.title)}`, { kind: "record", objectId: o.id, by: a.id })),
      put(`${o.singular}, by name`, { kind: "record", objectId: o.id, by: "$name" }),
      ...findable(env.attrsOf(o.id)).filter((a) => !a.unique).map((a) => put(`${o.singular}, by ${lower(a.title)}`, { kind: "record", objectId: o.id, by: a.id })),
    ] })),
    { group: "Any record", items: [put("Record ID", { kind: "record", objectId: null, by: "$record_id" })] },
  ];
}

function Columns({ kind, env, table, columns, options, back, onColumns, onOptions, onBack, onNext }: { kind: ActivityKindOf; env: ActivityEnv; table: FileTable; columns: ActivityColumn[]; options: ActivityOptions; back: boolean; onColumns(c: ActivityColumn[]): void; onOptions(o: ActivityOptions): void; onBack(): void; onNext(): void }) {
  const groups = useMemo(() => choicesOf(kind, env), [kind, env]), all = useMemo(() => new Map(groups.flatMap((g) => g.items).map((i) => [i.key, i])), [groups]);
  const samples = useMemo(() => table.headers.map((_, i) => sampleOf(table, i, 3)), [table]);
  const problems = activityProblems(columns, kind), one = kind === "notes" ? "note" : "task";
  // a column takes a choice from the one that had it
  const set = (col: number, target: ActivityTarget) => onColumns(columns.map((c, i) => (i === col ? { ...c, target, why: undefined } : target.kind !== "skip" && activityKey(c.target) === activityKey(target) ? { ...c, target: { kind: "skip" } } : c)));
  const finds = columns.some((c) => c.target.kind === "record"), used = columns.filter((c) => c.target.kind !== "skip").length;
  const has = (f: string) => columns.some((c) => c.target.kind === "field" && c.target.field === f);
  return (
    <div className="kcx-step">
      <p className="kcx-body">{back ? "Your choices from last time are back." : `Kanbo matched ${used} of ${count(columns.length, "column")} from their names and what's in them. Change any that aren't right.`}</p>
      <ul className="kcx-plain kcx-columns" aria-label="Columns">
        {table.headers.map((h, i) => {
          const c = columns[i], t = c.target, day = t.kind === "field" && (t.field === "at" || t.field === "due");
          return (
            <li key={i} className="kcx-col" data-off={t.kind === "skip" || undefined}>
              <div className="kcx-col-from"><strong>{h}</strong><span>{samples[i].length ? samples[i].map((s) => plainText(s).replace(/\s+/g, " ").slice(0, 48)).join("  ·  ") : "Empty"}</span></div>
              <Icon name="arrowRight" size={14} sw={1.5} className="kcx-col-arrow" />
              <div className="kcx-col-to">
                <select className="kfield kcx-what" aria-label={`What ${h} is`} value={activityKey(t)} onChange={(e) => set(i, all.get(e.target.value)?.target ?? { kind: "skip" })}>
                  <option value="skip">Leave this column out</option>
                  {groups.map((g) => <optgroup key={g.group} label={g.group}>{g.items.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}</optgroup>)}
                </select>
                {t.kind === "skip" && c.why && <p className="kcx-hint">{c.why}</p>}
                {day && !c.orderSure && <div className="kcx-inline"><span className="kcx-hint">These dates could be read either way.</span><Segmented ariaLabel={`How the dates in ${h} are written`} value={c.order === "mdy" ? "mdy" : "dmy"} onChange={(order) => onColumns(columns.map((x, j) => (j === i ? { ...x, order } : x)))} options={[{ value: "dmy", label: "Day first" }, { value: "mdy", label: "Month first" }]} /></div>}
                {t.kind === "field" && (t.field === "author" || t.field === "assignee") && <Who table={table} col={i} column={c} env={env} role={t.field} kind={kind} onPeople={(people) => onColumns(columns.map((x, j) => (j === i ? { ...x, people } : x)))} />}
              </div>
            </li>
          );
        })}
      </ul>
      {kind === "tasks" && !finds && <Note>No column says who or what each task is about, so they come in without a record.</Note>}
      {kind === "tasks" && finds && <Choices<ActivityOptions["missing"]> label="When a task's record isn't here" value={options.missing} onChange={(missing) => onOptions({ ...options, missing })} options={[{ value: "keep", title: "Bring the task in without it" }, { value: "leave", title: "Leave the row out" }]} />}
      {kind === "tasks" && <label className="kcx-field"><span className="kcx-label">{has("assignee") ? "When a task doesn't say who it's for" : "Who the tasks are for"}</span><select className="kfield kcx-narrow" value={options.assignee} onChange={(e) => onOptions({ ...options, assignee: e.target.value })}>{env.members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select></label>}
      {kind === "notes" && has("author") && <Check checked={options.names} onChange={(names) => onOptions({ ...options, names })}>{env.mayName ? "End a note with “Written by” and the name, when that person isn't on the team here" : "End each note with “Written by” and the name, when someone else wrote it"}</Check>}
      {problems.map((p) => <Note key={p} tone="error">{p}</Note>)}
      <p className="kcx-hint">Nobody is sent a notice about an imported {one}, and no workflow starts.</p>
      <div className="kcx-step-foot"><Button size="lg" onClick={onBack}>Back</Button><Button variant="primary" size="lg" iconRight="arrowRight" disabled={problems.length > 0} onClick={onNext}>Next: check</Button></div>
    </div>
  );
}

/** Names in the file that aren't on the team here. */
function Who({ table, col, column, env, role, kind, onPeople }: { table: FileTable; col: number; column: ActivityColumn; env: ActivityEnv; role: "author" | "assignee"; kind: ActivityKindOf; onPeople(p: Record<string, Id>): void }) {
  const [more, setMore] = useState(false);
  const names = useMemo(() => {
    const team = new Set(env.members.flatMap((m) => [m.name.toLowerCase(), (m.email ?? "").toLowerCase()])), seen = new Map<string, string>();
    for (const v of sampleOf(table, col, 50_000)) { const p = v.split(/\s*;\s*/)[0].replace(/\s*[(<][^()<>]*@[^()<>]*[)>]$/, "") || v; if (!team.has(p.toLowerCase())) seen.set(p.toLowerCase(), p); }
    return [...seen.values()];
  }, [table, col, env]);
  if (role === "author" && !env.mayName) return <p className="kcx-hint">Only an admin can bring {kind} in under other people's names. {kind === "notes" ? "These" : "They"} will be yours{kind === "notes" ? ", with who wrote each at the end of it" : ""}.</p>;
  if (!names.length) return null;
  const shown = more ? names.slice(0, 200) : names.slice(0, 8);
  return (
    <div className="kcx-who">
      <p className="kcx-hint">{names.length === 1 ? "This name isn't" : "These names aren't"} on your team here. Say who {names.length === 1 ? "it is" : "they are"}, or leave {names.length === 1 ? "it" : "them"}: {role === "author" ? `the ${kind} are then yours` : "the task goes to whoever you choose below"}.</p>
      {shown.map((n) => (
        <label key={n}><span>{n}</span>
          <select className="kfield" data-size="sm" value={column.people?.[n.toLowerCase()] ?? ""} onChange={(e) => { const { [n.toLowerCase()]: _gone, ...rest } = column.people ?? {}; onPeople(e.target.value ? { ...rest, [n.toLowerCase()]: e.target.value } : rest); }}>
            <option value="">Not on the team</option>{env.members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select></label>
      ))}
      {names.length > shown.length && !more && <button type="button" className="kcx-link" onClick={() => setMore(true)}>Show {nf(Math.min(200, names.length) - shown.length)} more</button>}
    </div>
  );
}

type Show = "all" | "problems";
function Preview({ kind, env, table, columns, options, firstRow, starting, refused, onBack, onRun }: { kind: ActivityKindOf; env: ActivityEnv; table: FileTable; columns: ActivityColumn[]; options: ActivityOptions; firstRow: number; starting: boolean; refused: string | null; onBack(): void; onRun(c: ActivityChecked): void }) {
  const crm = useCrm(), { backend } = crm;
  const [checked, setChecked] = useState<ActivityChecked | null>(null), [state, setState] = useState({ step: "Looking for the records", share: 0 }), [error, setError] = useWrong(null, "That didn’t load. Try again.");
  const [tries, setTries] = useState(0), [show, setShow] = useState<Show>("all"), [many, setMany] = useState(PAGE);
  useEffect(() => {
    const control = new AbortController();
    (async () => {
      setError(null); setChecked(null); setState({ step: "Looking for the records", share: 0 });
      const known = new Map<Id, Lookup>(), want = activityLookups(columns, env);
      let n = 0;
      for (const [objectId, by] of want) {
        const records = await backend.records(objectId);
        if (control.signal.aborted) return;
        known.set(objectId, lookupOf(records, [...by]));
        setState({ step: "Looking for the records", share: ++n / want.size / 2 });
      }
      const r = await checkActivity(table, columns, kind, options, known, env, { signal: control.signal, onProgress: (d) => setState({ step: "Checking every row", share: 0.5 + d / Math.max(1, table.rows.length) / 2 }) });
      if (control.signal.aborted) return;
      setChecked(r); setShow(r.counts.problem && !r.counts.create ? "problems" : "all");
    })().catch((e) => { if ((e as Error).name === "AbortError" || control.signal.aborted) return; setError(e instanceof Error && e.message ? e.message : "Kanbo couldn't read what's already here."); });
    return () => control.abort();
  }, [backend, env, table, columns, kind, options, tries]);
  const reasons = useMemo(() => [...(checked?.rows ?? []).reduce((m, r) => { for (const p of r.problems) { const k = p.col === null ? p.message : `${table.headers[p.col]}: ${p.message}`; m.set(k, (m.get(k) ?? 0) + 1); } return m; }, new Map<string, number>())].sort((a, b) => b[1] - a[1]), [checked, table]);

  if (error) return <div className="kcx-step"><Note tone="error">{error} <button type="button" className="kcx-link" onClick={() => setTries((t) => t + 1)}>Try again</button></Note><div className="kcx-step-foot"><Button size="lg" onClick={onBack}>Back</Button><span /></div></div>;
  if (!checked) return <div className="kcx-step"><Meter label={state.step} value={Math.round(state.share * 100)} showValue /></div>;
  const { counts } = checked, one = kind === "notes" ? "note" : "task", problems = checked.rows.filter((r) => r.problems.length), rows = show === "all" ? checked.rows : problems;
  const who = (id: Id | null) => env.members.find((m) => m.id === id)?.name ?? "", me = who(env.me), authored = columns.some((c) => c.target.kind === "field" && c.target.field === "author");
  const day = (iso: string | null) => (iso ? <RelTime iso={iso} mode="date" /> : <span className="kcx-quiet">Today</span>);
  return (
    <div className="kcx-step">
      <dl className="kcx-counts">
        <div><dt>New {counts.create === 1 ? one : kind}</dt><dd>{nf(counts.create)}</dd></div>
        <div data-tone={counts.problem ? "bad" : undefined}><dt>Can't be imported</dt><dd>{nf(counts.problem)}</dd></div>
      </dl>
      {(counts.loose > 0 || checked.strangers.size > 0 || reasons.length > 0) && (
        <ul className="kcx-also">
          {counts.loose > 0 && <li>{count(counts.loose, "task has", "tasks have")} no record to link to</li>}
          {checked.strangers.size > 0 && <li>{[...checked.strangers.keys()].slice(0, 3).join(", ")}{checked.strangers.size > 3 ? ` and ${checked.strangers.size - 3} more` : ""} {checked.strangers.size === 1 ? "isn't" : "aren't"} on the team here{kind === "tasks" ? ", so their tasks go to the person you chose" : options.names ? ", so their notes go in under your name and say who wrote them" : ", so their notes go in under your name"}</li>}
          {reasons.slice(0, 5).map(([why, n]) => <li key={why} data-tone="warn">{why}{n > 1 ? `, ${count(n, "row")}` : ""}</li>)}
          {reasons.length > 5 && <li data-tone="warn">and {reasons.length - 5} more reasons, beside their rows below</li>}
        </ul>
      )}
      {problems.length > 0 && <Segmented<Show> ariaLabel="Which rows to show" value={show} onChange={(v) => { setShow(v); setMany(PAGE); }} options={[{ value: "all", label: `All ${nf(checked.rows.length)}` }, { value: "problems", label: `Problems ${nf(problems.length)}` }]} />}
      <div className="kcx-scroll">
        <table className="kcx-grid kcx-preview" aria-label={`${kind === "notes" ? "Notes" : "Tasks"} as they'll be saved`}>
          <thead><tr><th scope="col">Row</th><th scope="col">On</th><th scope="col">{kind === "notes" ? "Title" : "Task"}</th>{kind === "notes" ? <th scope="col">What it says</th> : <><th scope="col">Due</th><th scope="col">For</th><th scope="col">State</th></>}<th scope="col">Date</th><th scope="col">By</th></tr></thead>
          <tbody>
            {rows.slice(0, many).map((r) => (
              <Rows key={r.n} span={kind === "notes" ? 5 : 7} why={r.problems.map((p) => `${p.col !== null ? `${table.headers[p.col]}: ` : ""}${p.message}`).join(". ")}>
                <tr data-outcome={r.outcome}>
                  <td className="kcx-grid-n">{nf(table.nums?.[r.n] ?? r.n + firstRow)}</td>
                  <td>{r.outcome === "problem" ? <span className="kcx-outcome" data-outcome="problem">Can't be imported</span> : r.records.length ? r.records.map((id) => checked.names.get(id)?.name ?? "A record").join(", ") : <span className="kcx-quiet">No record</span>}</td>
                  <td>{r.title}</td>
                  {kind === "notes" ? <td>{r.text.replace(/\s+/g, " ").slice(0, 140)}</td> : <><td>{r.due ? <RelTime iso={r.due} mode="date" /> : null}</td><td>{who(r.assignee)}</td><td>{r.done ? "Done" : "Open"}</td></>}
                  <td>{day(r.at)}</td>
                  <td>{r.author ? who(r.author) : <span className={authored ? undefined : "kcx-quiet"}>{me}{r.byline ? `, for ${r.byline}` : ""}</span>}</td>
                </tr>
              </Rows>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > many && <Button size="sm" variant="ghost" onClick={() => setMany((n) => n + PAGE * 2)}>Show more ({nf(rows.length - many)} left)</Button>}
      {!counts.create && <Note tone="warn">No row can be imported as it is. {kind === "notes" ? "Notes need a record that's here: import the records first, or choose another column to find them by." : "The reasons are above."}</Note>}
      {refused && <Note tone="error">{refused}</Note>}
      <div className="kcx-step-foot"><Button size="lg" onClick={onBack}>Back</Button><Button variant="primary" size="lg" disabled={!counts.create} loading={starting} onClick={() => onRun(checked)}>Import {count(counts.create, one)}</Button></div>
    </div>
  );
}
function Rows({ children, why, span }: { children: JSX.Element; why: string; span: number }) {
  return <>{children}{why && <tr className="kcx-why"><td /><td colSpan={span}><span><Icon name="alert" size={12} />{why}</span></td></tr>}</>;
}
