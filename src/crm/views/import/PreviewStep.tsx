/* Step 4: every row checked against what's already here. What will happen, what's wrong, and what gets made on the way. */
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import type { Attribute, CrmRecord, Id, Value, Values } from "../../../../supabase/functions/_shared/crm/types";
import { findOption, formatValue } from "../../../../supabase/functions/_shared/crm/values";
import { Button, Icon, Meter, Segmented } from "../../../components/primitives";
import { useCrm, useWrong } from "../../data/store";
import { AttrIcon, OptionPill } from "../../kit";
import { Note, count, lower, nf } from "../settings/bits";
import { alike, check, inPlaces, laneOf, laneTitle, lookupOf, lookupsNeeded, nameAttr, readValue, type Checked, type CheckedRow, type Clash, type ColumnPlan, type FileTable, type ImportEnv, type ImportOptions, type Known, type Lane, type Lookup, type Plan, type Replacement } from "./engine";
import { CurrencySheet, twoWays } from "./Currencies";
import { exactly, tallyOf } from "./amounts";
import { moneyName, readDate } from "./read";
import { ValuesSheet } from "./ValuesSheet";

const PAGE = 100;
type Show = "all" | "problems" | "create" | "update" | "skip" | `of:${string}`;
const NONE: Lookup = { ids: new Set(), name: new Map(), twice: new Set(), by: new Map(), records: new Map(), all: new Map() };

export function PreviewStep({ env, table, plan, options, firstRow, starting, onColumn, onOptions, onBack, onRun }: { env: ImportEnv; table: FileTable; plan: Plan; options: ImportOptions; firstRow: number; /** pressed, and on its way */ starting: boolean; /** something about a column was put right here */ onColumn(col: number, patch: Partial<ColumnPlan>): void; /** ...or about the whole import */ onOptions(o: Partial<ImportOptions>): void; /** to Matching */ onBack(): void; onRun(c: Checked): void }) {
  const crm = useCrm();
  const [state, setState] = useState<{ step: string; share: number } | null>({ step: "Looking at what's already here", share: 0 });
  const [checked, setChecked] = useState<Checked | null>(null);
  const [was, setWas] = useState<ReadonlyMap<Id, CrmRecord>>(new Map());
  const [names, setNames] = useState<ReadonlyMap<Id, string>>(new Map());
  const [error, setError] = useWrong(null, "That didn’t load. Try again.");
  const [tries, setTries] = useState(0);
  const [show, setShow] = useState<Show>("all");
  const [many, setMany] = useState(PAGE);
  const [fixing, setFixing] = useState<number | null>(null), [money, setMoney] = useState<number | null>(null);
  /** a value was put right: the button that opened them may be gone, so the new counts are where to go on from */
  const fixed = useRef(false), counted = useRef<HTMLDListElement>(null);
  useEffect(() => { if (!checked || !fixed.current) return; fixed.current = false; if (!document.activeElement || document.activeElement === document.body) counted.current?.focus({ preventScroll: true }); }, [checked]);
  const { backend } = crm;
  /** what's here already is read once: putting a value right checks the rows again, not the CRM */
  const read = useRef<{ key: string; env: ImportEnv; tries: number; known: Known; names: ReadonlyMap<Id, string> } | null>(null);

  useEffect(() => {
    const control = new AbortController();
    (async () => {
      setError(null); setChecked(null); setState({ step: "Looking at what's already here", share: 0 });
      const need = lookupsNeeded(plan, options, env);
      // one object may be both what's imported and what's linked to: it's read once
      const want = new Map<Id, Set<Id>>(need.links.map((l) => [l.objectId, new Set(l.uniques)]));
      if (need.own) { const s = want.get(env.object.id) ?? new Set<Id>(); need.uniques.forEach((u) => s.add(u)); want.set(env.object.id, s); }
      const key = [...want].map(([o, u]) => `${o}:${[...u].sort().join()}`).join("|") + need.own, had = read.current;
      const known: Known = { own: NONE, links: new Map() }, name = new Map<Id, string>();
      const again = had && had.key === key && had.env === env && had.tries === tries;
      let n = 0;
      if (!again) {
      for (const [objectId, uniques] of want) {
        const records = await backend.records(objectId);
        if (control.signal.aborted) return;
        const l = lookupOf(records, [...uniques]);
        for (const r of records) name.set(r.id, r.name);
        known.links.set(objectId, l);
        if (need.own && objectId === env.object.id) known.own = l;
        setState({ step: "Looking at what's already here", share: ++n / want.size / 2 });
      }
      if (env.listId) {
        const inList = inPlaces(await backend.entries(env.listId));
        if (control.signal.aborted) return;
        known.entries = new Map([...inList].map(([id, all]) => [id, all.map((e) => e.values)]));
      }
      read.current = { key, env, tries, known, names: name };
      }
      const from = read.current!;
      const result = await check(table, plan, options, from.known, env, { signal: control.signal, onProgress: (d) => setState({ step: "Checking every row", share: 0.5 + d / Math.max(1, table.rows.length) / 2 }) });
      if (control.signal.aborted) return;
      setNames(from.names); setWas(from.known.own.records); setChecked(result); setState(null);
      setShow((s) => s === "problems" && result.rows.some((r) => r.problems.length) ? s : result.counts.problem && !result.counts.create && !result.counts.update ? "problems" : "all");
    })().catch((e) => { if ((e as Error).name === "AbortError" || control.signal.aborted) return; setState(null); setError(e instanceof Error && e.message ? e.message : "Kanbo couldn't read what's already here."); });
    return () => control.abort();
  }, [backend, env, table, plan, options, tries]);

  const gaps = useMemo(() => {
    const m = new Map<number, { n: number; eg: Set<string> }>();
    for (const r of checked?.rows ?? []) for (const p of r.problems) if (!p.fatal && !p.stoodIn && !p.foreign && p.col !== null) { const g = m.get(p.col) ?? { n: 0, eg: new Set<string>() }; g.n++; if (g.eg.size < 4) g.eg.add((p.text ?? table.rows[r.n][p.col] ?? "").trim().slice(0, 40)); m.set(p.col, g); }
    return [...m].sort((a, b) => b[1].n - a[1].n);
  }, [checked, table]);
  const picked = useMemo(() => {
    if (!checked || show.startsWith("of:")) return [];
    return show === "all" ? checked.rows : show === "problems" ? checked.rows.filter((r) => r.problems.length) : checked.rows.filter((r) => r.outcome === show);
  }, [checked, show]);

  if (error) return <div className="kcx-step"><Note tone="error">{error} <button type="button" className="kcx-link" onClick={() => setTries((t) => t + 1)}>Try again</button></Note><div className="kcx-step-foot"><Button size="lg" onClick={onBack}>Back</Button><span /></div></div>;
  if (state || !checked) return <div className="kcx-step"><Meter label={state?.step ?? "Checking"} value={Math.round((state?.share ?? 0) * 100)} showValue /></div>;

  const { counts } = checked, one = lower(env.object.singular), more = lower(env.object.plural);
  const fills = [...checked.fills.values()].filter((f) => Object.keys(f.values).length);
  const going = counts.create + counts.update, withProblems = checked.rows.filter((r) => r.problems.length).length;
  // (the IDs they had elsewhere say the least: last)
  const ids_ = (l: Lane) => Number(l === plan.oldLane || l === plan.placeLane), inTable = [...plan.lanes].sort((a, b) => ids_(a) - ids_(b));
  const fresh = plan.lanes.filter((l) => l.isNew), options_ = [...plan.lanes, ...plan.through].filter((l) => !l.isNew && l.newOptions.size);
  const links = new Map<Id, number>(), named = new Map<Id, number>();
  for (const l of checked.newLinks.values()) { links.set(l.objectId, (links.get(l.objectId) ?? 0) + 1); if (!l.byAddress) named.set(l.objectId, (named.get(l.objectId) ?? 0) + 1); }
  // companies nobody in the file mentions: people's email addresses say they're there
  const byAddress = [...checked.newLinks.values()].filter((l) => l.byAddress).sort((a, b) => b.rows - a.rows), places = (n: number) => { const o = env.objectOf(byAddress[0]?.objectId ?? ""); return count(n, `new ${lower(o?.singular ?? "company")}`, `new ${lower(o?.plural ?? "companies")}`); };
  const set = (o: Partial<ImportOptions>) => { fixed.current = true; onOptions(o); };
  // who and what new records get when the file doesn't say
  const stood = [...checked.stood].flatMap(([id, n]) => { const a = env.attrs.find((x) => x.id === id), v = options.fixed[id]; return a && v !== null && v !== undefined ? [{ a, n, v, asked: plan.lanes.some((l) => l.attr.id === id) }] : []; });
  const gets = (a: Attribute, v: Value) => (a.type === "user" ? [v].flat().map((id) => (id === env.me ? "you" : env.members.find((m) => m.id === id)?.name ?? "someone")).join(" and ") : `“${exactly(a, v, crm.evalCtx())}”`);
  /** what a value that can't be used becomes, on a row that gets the choice for new ones */
  const instead = (col: number | null) => { const a = plan.lanes.find((l) => l.cols.some((c) => c.col === col))?.attr, v = a && { ...options.fixed, ...options.fixedEntry }[a.id]; return a && v !== null && v !== undefined ? (a.type === "user" ? `, so it goes to ${gets(a, v)}` : `, so it gets ${gets(a, v)}`) : ", so it gets your choice for new rows"; };
  const gain = new Map<Id, number>(), clashing = [...checked.newLinks.values(), ...checked.fills.values()].filter((l) => l.clashes.length);
  for (const f of fills) gain.set(f.objectId, (gain.get(f.objectId) ?? 0) + 1);
  const linked = [...new Set([...links.keys(), ...[...checked.fills.values()].map((f) => f.objectId)])];
  const said = (col: number) => { const m = new Map<string, string>(); for (const r of checked.rows) for (const p of r.problems) if (p.col === col && p.text) m.set(p.text, p.message); return m; };
  const mayFix = (col: number) => { const l = laneOf(plan, col); return !!l && !l.cols.some((c) => c.col === col && (c.part === "outcome" || c.by === "$record_id")); };
  const canFix = gaps.some(([col]) => mayFix(col));
  // amounts in another currency are said whatever becomes of them; so are numbers that could be read two ways, until someone says which it is
  const amounts = [...plan.lanes, ...plan.through].flatMap((lane) => lane.cols.filter((c) => c.money?.other.length).map((c) => ({ ...c, lane, money: c.money! })));
  const unsaid = plan.idCol !== null ? [] : [...plan.lanes, ...plan.through].flatMap((lane) => lane.cols.filter((c) => c.money?.unsaid && !c.money.ranges));
  const doubts = [...plan.lanes, ...plan.through].flatMap((lane) => lane.cols.flatMap((c) => (c.plan.decimal ? [] : twoWays(c.plan.marks)).flatMap((d) => { const r = readValue(lane.attr, d.eg, c.plan, env); return "error" in r ? [] : [{ ...d, col: c.col, as: exactly({ ...lane.attr, multi: false }, r.value, crm.evalCtx()) }]; })));
  // days that could be the 3rd of April or the 4th of March, and numbers that go in as a size
  const eitherWay = [...plan.lanes, ...plan.through].flatMap((lane) => (lane.attr.type !== "date" && lane.attr.type !== "timestamp" ? [] : lane.cols.flatMap((c) => {
    if (c.plan.orderSure) return [];
    const open = [...tallyOf(table, c.col)].filter(([t]) => { const a = readDate(t, "dmy"), b = readDate(t, "mdy"); return a && b && a.day !== b.day; }), r = open.length ? readValue(lane.attr, open[0][0], c.plan, env) : null;
    return r && "value" in r ? [{ col: c.col, n: open.reduce((n, [, k]) => n + k, 0), eg: open[0][0], as: exactly({ ...lane.attr, multi: false }, r.value, crm.evalCtx()) }] : [];
  })));
  // "2014" and "45292" in a column of days
  const roughly = [...plan.lanes, ...plan.through].flatMap((lane) => (lane.attr.type !== "date" && lane.attr.type !== "timestamp" ? [] : lane.cols.flatMap((c) => {
    const some = [...tallyOf(table, c.col)].flatMap(([t, n]) => { if (!/^\d{4,5}(?:\.\d+)?$/.test(t) || c.plan.replacements?.[t]) return []; const r = readValue(lane.attr, t, c.plan, env); return "value" in r ? [{ t, n, v: r.value }] : []; });
    return some.length ? [{ col: c.col, n: some.reduce((n, x) => n + x.n, 0), eg: some[0].t, as: exactly({ ...lane.attr, multi: false }, some[0].v, crm.evalCtx()) }] : [];
  })));
  const sizes = [...plan.lanes, ...plan.through].flatMap((lane) => lane.cols.flatMap((c) => (c.sized ? [{ ...c.sized, col: c.col }] : [])));
  const tabs: { value: Show; label: string }[] = [
    { value: "all" as const, label: `All ${nf(checked.rows.length)}` },
    ...(counts.create ? [{ value: "create" as const, label: `New ${nf(counts.create)}` }] : []),
    ...(counts.update ? [{ value: "update" as const, label: `Updates ${nf(counts.update)}` }] : []),
    ...(counts.skip ? [{ value: "skip" as const, label: `Skipped ${nf(counts.skip)}` }] : []),
    ...(withProblems ? [{ value: "problems" as const, label: `Problems ${nf(withProblems)}` }] : []),
    ...linked.map((id) => ({ value: `of:${id}` as const, label: `${env.objectOf(id)?.plural ?? "Linked"} ${nf((links.get(id) ?? 0) + [...checked.fills.values()].filter((f) => f.objectId === id).length)}` })),
  ];
  const about = show.startsWith("of:") ? show.slice(3) : null;
  return (
    <div className="kcx-step">
      <dl ref={counted} tabIndex={-1} className="kcx-counts" aria-label="What this import will do">
        <div><dt>New {counts.create === 1 ? one : more}</dt><dd>{nf(counts.create)}</dd></div>
        <div><dt>Updated</dt><dd>{nf(counts.update)}</dd></div>
        <div><dt>Skipped</dt><dd>{nf(counts.skip)}</dd></div>
        <div data-tone={counts.problem ? "bad" : undefined}><dt>Can't be imported</dt><dd>{nf(counts.problem)}</dd></div>
      </dl>
      {(fresh.length > 0 || options_.length > 0 || links.size > 0 || gain.size > 0 || clashing.length > 0 || checked.repeats > 0 || checked.again > 0 || checked.twins > 0 || options.twins || checked.namesakes > 0 || stood.length > 0 || options.fromAddress === false || counts.blanked > 0 || counts.same > 0 || amounts.length > 0 || unsaid.length > 0 || doubts.length > 0 || eitherWay.length > 0 || roughly.length > 0 || sizes.length > 0) && (
        <ul className="kcx-also">
          {fresh.length > 0 && <li>{count(fresh.length, "new attribute")}: {fresh.map((l) => l.attr.title).join(", ")}</li>}
          {options_.map((l) => { const all = [...l.newOptions.values()].map((o) => o.title); return <li key={laneTitle(l)}>{count(all.length, "new option")} for {laneTitle(l)}: {all.slice(0, 6).join(", ")}{all.length > 6 ? ` and ${nf(all.length - 6)} more` : ""}</li>; })}
          {[...named].map(([id, n]) => <li key={id}>{count(n, `new ${lower(env.objectOf(id)?.singular ?? "record")}`, `new ${lower(env.objectOf(id)?.plural ?? "records")}`)} to link to</li>)}
          {byAddress.length > 0 && <li>{places(byAddress.length)} the file doesn't mention, from people's email addresses, such as {byAddress[0].key.split("|")[2]} <button type="button" className="kcx-link" onClick={() => set({ fromAddress: false })}>Don't make {byAddress.length === 1 ? "it" : "them"}</button></li>}
          {options.fromAddress === false && <li>No companies are made from people's email addresses <button type="button" className="kcx-link" onClick={() => set({ fromAddress: undefined })}>Make them</button></li>}
          {stood.map(({ a, n, v, asked }) => <li key={`s${a.id}`}>{a.title}: {count(n, `new ${one}`, `new ${more}`)} {a.type === "user" ? `${n === 1 ? "goes" : "go"} to ${gets(a, v)}${asked ? ", because the file names nobody on your team" : ""}` : `${n === 1 ? "gets" : "get"} ${gets(a, v)}${asked ? ", because the file doesn't give one Kanbo can use" : ""}`} <button type="button" className="kcx-link" aria-label={`Change what new ${more} get for ${a.title}`} onClick={onBack}>Change</button></li>)}
          {[...gain].map(([id, n]) => <li key={`g${id}`}>{count(n, `${lower(env.objectOf(id)?.singular ?? "record")} that's`, `${lower(env.objectOf(id)?.plural ?? "records")} that are`)} here already {n === 1 ? "gains" : "gain"} something from this file</li>)}
          {clashing.length > 0 && <li data-tone="warn">Rows disagree about {clashing.slice(0, 2).map((l) => l.label).join(" and ")}{clashing.length > 2 ? ` and ${nf(clashing.length - 2)} more` : ""}. The first thing the file says is used.</li>}
          {checked.again > 0 && <li>{count(checked.again, "row is", "rows are")} about {checked.again === 1 ? `a ${one}` : `${lower(env.object.plural)}`} higher up in the file, so {checked.again === 1 ? "that one goes" : "those go"} in the list more than once, as where the file came from</li>}
          {checked.repeats > 0 && <li>{options.match === "$record_id" ? <>{count(checked.repeats, "row repeats", "rows repeat")} one higher up in the file, and {checked.repeats === 1 ? "updates" : "update"} the same {one}</> : <>{count(checked.repeats, "row is", "rows are")} about the same {one} as one higher up in the file. The first one's name stays, and the rest add what it doesn't say</>}</li>}
          {checked.twins > 0 && <li>{count(checked.twins, "row is", "rows are")} the same as one higher up, word for word, so {checked.twins === 1 ? "it's" : "they're"} skipped{checked.twinsFree > 0 && <> <button type="button" className="kcx-link" onClick={() => set({ twins: true })}>Import {checked.twins === 1 ? "it" : "them"} too</button></>}</li>}
          {options.twins && <li>Rows that are the same, word for word, each go in <button type="button" className="kcx-link" onClick={() => set({ twins: undefined })}>Import them once</button></li>}
          {checked.namesakes > 0 && <li>{count(checked.namesakes, `new ${one} has`, `new ${more} have`)} the same name as one higher up in the file. {checked.namesakes === 1 ? "It" : "Each"} goes in on its own</li>}
          {counts.same > 0 && <li>{count(counts.same, `${one} is`, `${more} are`)} here already, exactly as in the file, so {counts.same === 1 ? "it's" : "they're"} skipped</li>}
          {amounts.flatMap(({ col, lane, money: m, plan: p }) => m.ranges ? [<li key={`r${col}`} data-tone="warn">{table.headers[col]}: {m.other.map((o) => `${count(o.n, "row is", "rows are")} in ${moneyName(o.code)}`).join(" and ")}. They go by their numbers into {laneTitle(lane)}, which is in {moneyName(m.own)}, without converting</li>] : m.other.slice(0, 6).map((o) => {
            const how = p.currencies?.[o.code], what = `${table.headers[col]}: ${count(o.n, "amount")} in ${moneyName(o.code)}`;
            return <li key={`${col}${o.code}`} data-tone="warn">{how === undefined ? `${what} ${o.n === 1 ? "is" : "are"} left empty, because ${laneTitle(lane)} is in ${moneyName(m.own)}` : how === "same" ? `${what} ${o.n === 1 ? "goes" : "go"} in as ${moneyName(m.own)}, without converting` : `${what} ${o.n === 1 ? "becomes" : "become"} ${moneyName(m.own)} at ${how}`} <button type="button" className="kcx-link" aria-haspopup="dialog" aria-label={`Choose what to do with the ${moneyName(o.code)} in ${table.headers[col]}`} onClick={() => setMoney(col)}>{how === undefined ? "Choose what to do" : "Change"}</button></li>;
          }))}
          {unsaid.map(({ col, money: m }) => <li key={`u${col}`}>{table.headers[col]}: {count(m!.unsaid!, "amount doesn't", "amounts don't")} say {m!.unsaid === 1 ? "its" : "their"} currency, so {m!.unsaid === 1 ? "it goes" : "they go"} in as {moneyName(m!.own)}. If that's wrong, change it beside the column</li>)}
          {doubts.map((d) => <li key={`d${d.col}${d.eg}`} data-tone="warn">{table.headers[d.col]}: {count(d.n, "number")} could be read two ways. “{d.eg}” goes in as {d.as} <button type="button" className="kcx-link" aria-haspopup="dialog" aria-label={`Look at the values in ${table.headers[d.col]}`} onClick={() => setFixing(d.col)}>Look at {d.n === 1 ? "it" : "them"}</button></li>)}
          {eitherWay.map((d) => <li key={`e${d.col}`} data-tone="warn">{table.headers[d.col]}: {count(d.n, "date")} could be read either way round. “{d.eg}” goes in as {d.as}. If that's wrong, change it beside the column</li>)}
          {roughly.map((d) => <li key={`y${d.col}`}>{table.headers[d.col]}: {count(d.n, "value is just a number", "values are just numbers")}, not a full date. “{d.eg}” goes in as {d.as}</li>)}
          {sizes.map((d) => <li key={`z${d.col}`}>{table.headers[d.col]}: {count(d.n, "number goes", "numbers go")} in as the size {d.n === 1 ? "it fits" : "they fit"}, such as “{d.eg}” in “{d.as}”</li>)}
          {gaps.slice(0, 6).map(([col, g]) => <li key={col} data-tone="warn">{table.headers[col]}: {count(g.n, "value")} can't be used, {g.n > 1 ? "such as " : ""}{[...g.eg].slice(0, 3).map((x) => `“${x}”`).join(", ")}{mayFix(col) && <> <button type="button" className="kcx-link" aria-haspopup="dialog" aria-label={`Fix the values in ${table.headers[col]}`} onClick={() => setFixing(col)}>Fix {g.eg.size === 1 ? "it" : "them"}</button></>}</li>)}
          {gaps.length > 6 && <li data-tone="warn">and {count(gaps.length - 6, "more column")} with something left empty</li>}
        </ul>
      )}
      {canFix && gaps.length > 0 && <p className="kcx-hint">Put a value right once and it's right in every row. The rows are checked again.</p>}
      <Segmented ariaLabel="Which rows to show" value={show} onChange={(v) => { setShow(v); setMany(PAGE); }} options={tabs} />
      {about ? <Linked objectId={about} checked={checked} plan={plan} env={env} many={many} was={read.current?.known.links.get(about)?.records} rowOf={(n) => table.nums?.[n] ?? n + firstRow} onMore={() => setMany((n) => n + PAGE * 2)} /> : <div className="kcx-scroll">
        <table className="kcx-grid kcx-preview" aria-label="Rows as they'll be saved">
          <thead><tr><th scope="col">Row</th><th scope="col">What happens</th>{inTable.map((l) => <th key={l.attr.id} scope="col"><span><AttrIcon type={l.attr.type} size={12} />{l.attr.title}{l.isNew && <em>new</em>}</span></th>)}</tr></thead>
          <tbody>
            {picked.slice(0, many).map((r) => (
              <Fragment key={r.n}>
                <tr data-outcome={r.outcome}>
                  <td className="kcx-grid-n">{nf(table.nums?.[r.n] ?? r.n + firstRow)}</td>
                  <td><Outcome row={r} name={r.recordId ? names.get(r.recordId) : undefined} rowOf={(n) => nf(table.nums?.[n] ?? n + firstRow)} /></td>
                  {inTable.map((l) => <td key={l.attr.id} data-bad={r.problems.some((p) => p.col !== null && l.cols.some((c) => c.col === p.col)) || undefined}><Cell row={r} lane={l} table={table} checked={checked} names={names} before={r.outcome === "update" || r.same ? was.get(r.recordId!) : undefined} /></td>)}
                </tr>
                {r.problems.length > 0 && <tr className="kcx-why"><td /><td colSpan={plan.lanes.length + 1}><span><Icon name="alert" size={12} />{r.problems.map((p) => `${p.col !== null ? `${table.headers[p.col]}: ` : ""}${p.message}${p.fatal ? "" : p.stoodIn ? instead(p.col) : r.recordId ? ", so what's there stays" : ", left empty"}`).join(". ")}</span></td></tr>}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>}
      {picked.length > many && <Button size="sm" variant="ghost" onClick={() => setMany((n) => n + PAGE * 2)}>Show more ({nf(picked.length - many)} left)</Button>}
      {fixing !== null && laneOf(plan, fixing) && <ValuesSheet table={table} col={fixing} lane={laneOf(plan, fixing)!} env={env} said={said(fixing)} onClose={() => setFixing(null)} onDone={(replacements) => { setFixing(null); fixed.current = true; onColumn(fixing, { replacements }); }} />}
      {money !== null && amounts.filter((x) => x.col === money).map((x) => <CurrencySheet key={x.col} lane={x.lane} money={x.money} chosen={x.plan.currencies} onClose={() => setMoney(null)} onDone={(currencies) => { setMoney(null); fixed.current = true; onColumn(x.col, { currencies }); }} />)}
      {!going && !fills.length && <Note tone="warn">{counts.problem ? "No row can be imported as it is. The reasons are above; most are fixed by changing a column or how rows are matched." : counts.same === checked.rows.length ? `There's nothing to do. Everything in this file is here already, exactly as it is.` : `There's nothing to do: every row is skipped. Change how rows are matched to add or update ${more}.`}</Note>}
      <div className="kcx-step-foot"><Button size="lg" onClick={onBack}>Back</Button><Button variant="primary" size="lg" disabled={!going && !fills.length} loading={starting} onClick={() => onRun(checked)}>{going || !fills.length ? `Import ${count(going, "row")}` : `Update ${count(fills.length, "linked record")}`}</Button></div>
    </div>
  );
}

/** The companies the rows link to: which are new, what each is made from or gains, and where rows disagree. */
function Linked({ objectId, checked, plan, env, many, was, rowOf, onMore }: { objectId: Id; checked: Checked; plan: Plan; env: ImportEnv; many: number; was?: ReadonlyMap<Id, CrmRecord>; rowOf(n: number): number; onMore(): void }) {
  const crm = useCrm();
  const attrs = env.attrsOf(objectId), own = nameAttr(attrs)?.id;
  const rows = [
    ...[...checked.newLinks.values()].filter((l) => l.objectId === objectId).map((l) => ({ id: l.key, fresh: true, label: l.label, values: l.values, rows: l.rows, clashes: l.clashes, differs: [] as Id[], old: undefined as Values | undefined })),
    ...[...checked.fills.values()].filter((f) => f.objectId === objectId).map((f) => ({ id: f.recordId, fresh: false, label: f.label, values: f.values, rows: f.rows, clashes: f.clashes, differs: f.differs, old: was?.get(f.recordId)?.values })),
  ];
  const shown = attrs.filter((a) => a.id !== own && (rows.some((r) => r.values[a.id] !== undefined || r.differs.includes(a.id)) || plan.through.some((l) => l.attr.id === a.id && l.object.id === objectId)));
  const say = (a: Attribute, v: Value | null | undefined): string => {
    if (v === null || v === undefined) return "";
    if (a.type === "select" || a.type === "status") { const added = plan.through.filter((l) => l.attr.id === a.id).flatMap((l) => [...l.newOptions.values()]); return (Array.isArray(v) ? v : [String(v)]).map((id) => (added.find((o) => o.id === id) ?? findOption(a, id))?.title ?? id).join(", "); }
    return exactly(a, v, crm.evalCtx());
  };
  const title = (id: Id) => attrs.find((a) => a.id === id)?.title ?? "A value", clash = (c: Clash) => { const a = attrs.find((x) => x.id === c.attr); return a ? `${a.title}: row ${nf(rowOf(c.n))} says “${say(a, c.other)}”${c.times > 1 ? `, and ${count(c.times - 1, "more row disagrees", "more rows disagree")}` : ""}. “${say(a, c.kept)}” came first, so that's used` : ""; };
  return (
    <>
      <div className="kcx-scroll">
        <table className="kcx-grid kcx-preview" aria-label={`${env.objectOf(objectId)?.plural ?? "Records"} these rows link to`}>
          <thead><tr><th scope="col">What happens</th><th scope="col">Name</th><th scope="col">Rows</th>{shown.map((a) => <th key={a.id} scope="col"><span><AttrIcon type={a.type} size={12} />{a.title}</span></th>)}</tr></thead>
          <tbody>
            {rows.slice(0, many).map((r) => {
              const changes = Object.keys(r.values).length > 0, notes = [...r.clashes.map(clash), ...(r.differs.length ? [`${r.differs.map(title).join(" and ")} here ${r.differs.length === 1 ? "says" : "say"} something else, and ${r.differs.length === 1 ? "stays" : "stay"} as ${r.differs.length === 1 ? "it is" : "they are"}`] : [])];
              return (
                <Fragment key={r.id}>
                  <tr data-outcome={r.fresh ? "create" : changes ? "update" : "skip"}>
                    <td><span className="kcx-outcome" data-outcome={r.fresh ? "create" : changes ? "update" : "skip"}>{r.fresh ? "New" : changes ? "Updates" : "No change"}</span></td>
                    <td>{r.label}</td><td className="kcx-grid-n">{nf(r.rows)}</td>
                    {shown.map((a) => <td key={a.id}>{r.values[a.id] !== undefined ? <>{r.old && say(a, r.old[a.id]) && <><s>{say(a, r.old[a.id])}</s> </>}{say(a, r.values[a.id])}</> : <span className="kcx-quiet">{say(a, r.old?.[a.id])}</span>}</td>)}
                  </tr>
                  {notes.length > 0 && <tr className="kcx-why"><td /><td colSpan={shown.length + 2}><span><Icon name="alert" size={12} />{notes.join(". ")}.</span></td></tr>}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      {rows.length > many && <Button size="sm" variant="ghost" onClick={onMore}>Show more ({nf(rows.length - many)} left)</Button>}
    </>
  );
}

function Outcome({ row, name, rowOf }: { row: CheckedRow; name?: string; rowOf(n: number): string }) {
  // it's about the record an earlier row of the file makes
  const first = row.recordId?.startsWith("row:") ? rowOf(Number(row.recordId.slice(4))) : null;
  const say = row.outcome === "create" ? "New" : row.outcome === "update" ? (row.another ? "Another place in the list" : first ? `Adds to row ${first}` : `Updates ${name || "it"}`) : row.outcome === "skip" ? (row.twin ? "Skipped, the same as an earlier row" : row.same ? (first ? `Adds nothing to row ${first}` : `No change to ${name || "it"}`) : name ? `Skipped, ${name} is here` : first ? `Skipped, the same as row ${first}` : "Skipped") : "Can't be imported";
  return <span className="kcx-outcome" data-outcome={row.outcome}>{say}</span>;
}

function Cell({ row, lane, table, checked, names, before }: { row: CheckedRow; lane: Lane; table: FileTable; checked: Checked; names: ReadonlyMap<Id, string>; before?: CrmRecord }) {
  const crm = useCrm();
  const { attr } = lane;
  const v: Value | null | undefined = (lane.scope === "list" ? row.entry : row.values)[attr.id];
  const old = lane.scope === "object" ? before?.values[attr.id] : undefined;
  const made = row.pending.filter((p) => p.attr === attr.id).flatMap((p) => p.keys).map((k) => checked.newLinks.get(k)?.label ?? "");
  const same = !!before && lane.scope === "object" && !made.length && v !== undefined && alike(v, old);
  const show = (x: Value) => {
    if (attr.type === "record") return (Array.isArray(x) ? x : []).map((id) => names.get(id) ?? crm.peek(id)?.name ?? "A record").join(", ");
    if (attr.type === "select" || attr.type === "status") { const added = [...lane.newOptions.values()]; return <span className="kcx-pills">{(Array.isArray(x) ? x : [String(x)]).map((id) => { const o = added.find((y) => y.id === id) ?? findOption(attr, id); return o ? <OptionPill key={id} option={o} /> : null; })}</span>; }
    return exactly(attr, x, crm.evalCtx());
  };
  if (v === undefined && !made.length) return <Raw lane={lane} table={table} row={row} />;
  if (same) return <span className="kcx-quiet">{v === null ? "" : show(v!)}</span>;
  // what it says now is struck through beside what it will say; several values only gain, so there's nothing to strike
  const grows = Array.isArray(v) && Array.isArray(old) && old.every((x) => v.includes(x));
  return (
    <span className={before && lane.scope === "object" ? "kcx-change" : undefined}>
      {old !== undefined && old !== null && !grows && !(Array.isArray(old) && !old.length) && !(made.length && !v) && <><s>{typeof show(old) === "string" ? show(old) : exactly(attr, old, crm.evalCtx())}</s> </>}
      {v === null ? (old === undefined || old === null ? null : <span className="kcx-quiet">Cleared</span>) : v !== undefined && show(v)}
      {made.map((m, i) => <span key={i}>{(i > 0 || (Array.isArray(v) && v.length > 0)) && ", "}{m} <em className="kcx-new">new</em></span>)}
    </span>
  );
}
/** What the file said, when it can't be used. */
function Raw({ lane, table, row }: { lane: Lane; table: FileTable; row: CheckedRow }) {
  const bad = row.problems.find((p) => p.col !== null && lane.cols.some((c) => c.col === p.col));
  return bad ? <s>{(table.rows[row.n][bad.col!] ?? "").slice(0, 60)}</s> : null;
}
