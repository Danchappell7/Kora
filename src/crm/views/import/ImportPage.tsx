/* ============================================================
   KANBO CRM: import. Five steps: the file, where each column goes, how to
   recognise what's already here, a check of every row, then the import.
   Nothing goes into the CRM before the last step. The import itself runs in
   job.ts: coming back to this page finds it wherever it's got to. The choices
   are kept as a draft (drafts.ts), so leaving loses only the file.
   ============================================================ */
import { useEffect, useMemo, useRef, useState } from "react";
import type { CrmImport, CrmList, CrmObject } from "../../../../supabase/functions/_shared/crm/types";
import { Button, EmptyState } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import { CrmError } from "../../data/backend";
import type { CrmRoute } from "../../contracts";
import { useCrm, useWrong } from "../../data/store";
import { CrmPage, Skeleton, useConfirm } from "../../kit";
import { CrmLink, go, guardNavigation } from "../../router";
import { leaveForKanbo } from "../../shell/leave";
import { Note, count, lower } from "../settings/bits";
import { guessColumns, IMPORTABLE, matchChoices, planOf, sampleOf, usualValue, type Checked, type ColumnPlan, type FileTable, type GuessMore, type ImportEnv, type ImportOptions, type Plan } from "./engine";
import { ActivityImport } from "./ActivityImport";
import { blockers } from "./blockers";
import { ColumnsStep } from "./ColumnsStep";
import { byHeader, NOTHING, planFor, printOf, readPlan, useDraft, type Carry } from "./drafts";
import { FileStep, type Pasting } from "./FileStep";
import { Guide } from "./Guide";
import { HistoryPage } from "./HistoryPage";
import { MatchStep } from "./MatchStep";
import { PreviewStep } from "./PreviewStep";
import { RunStep } from "./RunStep";
import { beforeOf, caughtUp, clearImport, forgetImport, startImport, unfinishedImport, useActiveImport, type Before, type Left } from "./job";
import { alive, asBefore, lastChoices, settledReading, tableOf, type Source } from "./source";
import "./import.css";

type ImportRoute = Extract<CrmRoute, { page: "import" }>;
export const STEPS = ["File", "Columns", "Matching", "Check", "Import"] as const;

export function ImportPage({ route }: { route: ImportRoute }) {
  return route.tab === "history" ? <HistoryPage /> : <Importing route={route} />;
}

/** The past import an address asks to carry on with. */
type Asked = { state: "none" } | { state: "loading" } | { state: "failed"; why: string } | { state: "ready"; carry: Carry };
function useCarry(id: string | undefined): [Asked, () => void] {
  const { backend } = useCrm();
  const [got, setGot] = useWrong<{ id: string; asked: Asked } | null>(null, "That didn’t load. Try again."), [tries, setTries] = useState(0);
  useEffect(() => {
    if (!id) return;
    let gone = false;
    const say = (asked: Asked) => { if (!gone) setGot({ id, asked }); };
    say({ state: "loading" });
    backend.imports().then((all: CrmImport[]) => {
      const imp = all.find((i) => i.id === id), plan = imp && readPlan(imp);
      say(!imp ? { state: "failed", why: "That import isn't here any more. It may have been deleted, or it's someone else's." } : imp.status !== "draft" && imp.status !== "running" ? { state: "failed", why: "That import has finished already." } : !plan ? { state: "failed", why: "The choices for that import can't be read. Start it again with the file." } : { state: "ready", carry: { imp, plan } });
    }, (e) => say({ state: "failed", why: e instanceof CrmError ? e.message : "Kanbo couldn't get that import." }));
    return () => { gone = true; };
  }, [backend, id, tries]);
  return [id ? (got?.id === id ? got.asked : { state: "loading" }) : { state: "none" }, () => setTries((n) => n + 1)];
}

function Importing({ route }: { route: ImportRoute }) {
  const crm = useCrm();
  const [source, setSource] = useState<Source | null>(null);
  const [left, setLeft] = useState<Left | null>(null), [resume, setResume] = useState<Left | null>(null), [round, setRound] = useState(0);
  const [typed, setTyped] = useState<string | null>(null), chose = useRef(false);
  const active = useActiveImport(crm.workspaceId);
  const [asked, askAgain] = useCarry(route.draftId);
  // asking for a different import is done with looking at the last one's result
  const place = [route.tab, route.objectSlug, route.listId, route.draftId].join("|"), stood = useRef(place);
  useEffect(() => { if (stood.current !== place && active?.result) { clearImport(); setSource(null); setResume(null); } stood.current = place; }, [place, active]);
  // one that was cut off (a reload, a closed tab, Stop) can be carried on
  useEffect(() => {
    if (active) return;
    let gone = false;
    void unfinishedImport(crm.workspaceId, crm.me.id).then((l) => { if (!gone) setLeft(l); });
    return () => { gone = true; };
  }, [crm.workspaceId, crm.me.id, active]);
  // a file is for one import: carrying on with another asks for its own
  const was = useRef(route.draftId);
  useEffect(() => { if (route.draftId && was.current !== route.draftId) setSource(null); was.current = route.draftId; }, [route.draftId]);
  const list = route.listId ? crm.list(route.listId) : undefined;
  const object = list ? crm.object(list.objectId) : route.objectSlug ? crm.object(route.objectSlug) : undefined;
  // choosing what the rows are, on the first step, is still the same import. Past it, another place is another one.
  const spot = useRef({ n: 0, at: "", begun: true }), at = list?.id ?? object?.id ?? "none";
  if (spot.current.begun && spot.current.at !== at) spot.current = { n: spot.current.n + 1, at, begun: false };
  const past = () => { spot.current = { ...spot.current, at, begun: true }; };
  if (resume) past();
  const can = !!object && crm.level({ objectId: object.id }) >= 2 && (!list || crm.level({ listId: list.id }) >= 2);
  const places = crm.objects.some((o) => o.enabled && crm.level({ objectId: o.id }) >= 2);
  const kind = route.tab === "notes" || route.tab === "tasks" ? route.tab : null;
  if (!places) return <CrmPage title="Import"><EmptyState title="You can't add records" body="You can look at the CRM but not change it. Ask an admin for access to the object you want to import into." /></CrmPage>;
  const carryOn = (l: Left) => {
    setResume(l); setRound((n) => n + 1);      // the page may be on this object already: start it afresh
    setSource({ name: l.name, size: 0, bytes: null, text: "", encoding: "utf-8", delimiter: ",", rows: [l.headers, ...l.rows], nums: [0, ...l.nums], cut: false, header: 0 });
    go(l.kind === "notes" || l.kind === "tasks" ? { page: "import", tab: l.kind } : l.listId ? { page: "import", listId: l.listId } : { page: "import", objectSlug: crm.object(l.objectId)?.slug }, { replace: true });
  };
  if (active) {
    const again = () => { clearImport(); setSource(null); setResume(null); setRound((n) => n + 1); if (route.draftId) go({ ...route, draftId: undefined }, { replace: true }); };
    const name = active.kind !== "records" ? active.kind : active.listName ? `into ${active.listName}` : lower(active.job.env.object.plural);
    return (
      <CrmPage title={`Import ${name}`} crumbs={CRUMBS} actions={<ToHistory />}>
        <div className="kcx-import">
          {active.kind === "records" ? <Steps step={4} /> : <Steps step={3} names={ACTIVITY_STEPS} />}
          <h2 className="kcx-step-title">{!active.result ? "Importing" : active.result.left ? "Import stopped" : "Import finished"}</h2>
          <RunStep active={active} onAgain={again} onCarryOn={() => { void unfinishedImport(crm.workspaceId, crm.me.id).then((l) => { again(); if (l) carryOn(l); }); }} />
        </div>
      </CrmPage>
    );
  }
  if (asked.state === "loading" || asked.state === "failed") return (
    <CrmPage title="Import" crumbs={CRUMBS} actions={<ToHistory />}>
      {asked.state === "loading" ? <Skeleton kind="text" rows={4} label="Getting your choices back" /> : <div className="kcx-import"><Note tone="error"><p>{asked.why}</p><div className="kcx-acts"><Button size="sm" onClick={askAgain}>Try again</Button><Button size="sm" variant="ghost" onClick={() => go({ ...route, draftId: undefined }, { replace: true })}>Start a new import</Button></div></Note></div>}
    </CrmPage>
  );
  const carry = asked.state === "ready" ? asked.carry : null;
  const fits = !!left && !source && (left.kind === "notes" || left.kind === "tasks" || (left.listId ? !!crm.list(left.listId) : !!crm.object(left.objectId)));
  const unfinished = fits ? { left, onCarryOn: () => carryOn(left), onForget: () => { setLeft(null); void forgetImport(crm.workspaceId, crm.me.id); } } : null;
  const common = { source, onSource: (s: Source | null) => { setResume(null); setSource(s); }, carry, unfinished, pasting: { text: typed, set: setTyped, chose } };
  if (kind) return <ActivityImport key={`${kind}:${round}:${route.draftId ?? ""}`} kind={kind} {...common} resume={resume?.kind === kind ? resume : null} />;
  return <Flow key={`${spot.current.n}:${round}:${route.draftId ?? ""}`} object={can ? object : undefined} list={can ? list : undefined} {...common} onBegin={past}
    resume={resume && resume.objectId === object?.id && resume.listId === (list?.id ?? null) ? resume : null} />;
}
export const ToHistory = () => <CrmLink className="kcx-link kcx-to-past" aria-label="Import history" to={{ page: "import", tab: "history" }}>History</CrmLink>;
export const ACTIVITY_STEPS = ["File", "Columns", "Check", "Import"] as const;
export const CRUMBS: { label: string; to: CrmRoute }[] = [{ label: "Settings", to: { page: "settings", section: "general" } }, { label: "Data", to: { page: "settings", section: "data" } }];

export function Steps({ step, onStep, names = STEPS }: { step: number; onStep?(n: number): void; names?: readonly string[] }) {
  return (
    <ol className="kcx-steps" aria-label="Steps">
      {names.map((s, i) => (
        <li key={s} data-state={i === step ? "now" : i < step ? "done" : "next"}>
          <button type="button" disabled={i >= step || !onStep} aria-current={i === step ? "step" : undefined} onClick={() => onStep?.(i)}><i aria-hidden="true">{i + 1}</i><span>{s}</span></button>
        </li>
      ))}
    </ol>
  );
}

const FRESH: ImportOptions = { match: null, mode: "both", createLinks: {}, onBad: "blank", emptyCells: "keep", fixed: {}, fixedEntry: {}, already: "update" };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Leaving part way: the draft keeps the choices, so it only asks when there isn't one. */
export function useLeaving(busy: boolean, kept: () => boolean, name: string): void {
  const confirm = useConfirm(), toast = useToast();
  const sure = useRef(false), now = useRef({ kept, name });
  now.current = { kept, name };
  useEffect(() => {
    if (!busy) return;
    const stop = guardNavigation((to) => {
      if (sure.current) return true;
      if (now.current.kept()) { if (to && !(to.page === "import" && to.tab === "history")) toast.action(`“${now.current.name}” is kept in Import history`, "Open", () => go({ page: "import", tab: "history" })); return true; }
      void confirm({ title: "Leave the import?", body: "Nothing has been saved yet. The file and your choices for it will be forgotten.", action: "Leave", cancel: "Stay" }).then((yes) => { if (!yes) return; sure.current = true; if (to) go(to); else leaveForKanbo(); });
      return false;
    });
    const unload = (e: BeforeUnloadEvent) => { if (now.current.kept()) return; e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", unload);
    return () => { stop(); window.removeEventListener("beforeunload", unload); };
  }, [busy, confirm, toast]);
}
/** The rest of a file whose first rows are in. */
export function restOf(table: FileTable, skip: number, firstRow: number): FileTable {
  return skip ? { ...table, rows: table.rows.slice(skip), nums: (table.nums ?? table.rows.map((_, i) => i + firstRow)).slice(skip) } : table;
}

function Flow({ object, list, source, onSource, resume, unfinished, carry, pasting, onBegin }: {
  object?: CrmObject; list?: CrmList; source: Source | null; onSource(s: Source | null): void; pasting: Pasting; /** the file step is done with */ onBegin(): void;
  /** carrying on: straight to the check, with the choices it had */ resume: Left | null;
  unfinished: { left: Left; onCarryOn(): void; onForget(): void } | null;
  /** the past import it goes on from, once its file is chosen */ carry: Carry | null;
}) {
  const crm = useCrm();
  const toast = useToast();
  const [step, setStep] = useState(resume ? 3 : 0);
  const [columns, setColumns] = useState<ColumnPlan[]>(resume?.columns ?? []);
  const [remembered, setRemembered] = useState(false);
  const [options, setOptions] = useState<ImportOptions>(resume?.options ?? FRESH);
  const [looking, setLooking] = useState(false), [starting, setStarting] = useState(false);
  const mapped = useRef<FileTable | null>(null);
  const top = useRef<HTMLHeadingElement>(null);

  const env = useMemo((): ImportEnv | null => (object ? {
    object, listId: list?.id ?? null, attrs: crm.attrsOf({ objectId: object.id }), listAttrs: list ? crm.attrsOf({ listId: list.id }) : [],
    attrsOf: (id) => crm.attrsOf({ objectId: id }), objectOf: (id) => crm.object(id), members: crm.members.filter((m) => m.role !== "guest"), me: crm.me.id, currency: crm.settings.currency, tz: crm.evalCtx().tz, rules: crm.rules, ctx: crm.evalCtx(), levelOf: (of) => crm.level(of.listId ? { listId: of.listId } : { objectId: of.objectId! }), addresses: { make: crm.settings.createCompanies, keepOut: crm.settings.blockList },
  } : null), [crm, object, list]);
  const firstRow = (source?.header ?? 0) + 2;
  const whole = useMemo(() => (source ? tableOf(source) : null), [source]);
  // one that stopped part way goes on from the row it got to, if this is the same file
  const skip = useMemo(() => (carry && whole && carry.imp.status === "running" && printOf(whole) === carry.plan.print ? carry.plan.through + 1 : 0), [carry, whole]);
  const table = useMemo(() => whole && restOf(whole, skip, firstRow), [whole, skip, firstRow]);
  const plan = useMemo(() => (env && table && columns.length === table.headers.length ? planOf(table, columns, options, env) : null), [env, table, columns, options.match]);   // eslint-disable-line react-hooks/exhaustive-deps

  if (resume && !mapped.current) mapped.current = table;

  // ---- the draft: every choice, as it's made ----
  const goesOn = !!resume || skip > 0;
  const draft = useDraft(crm.backend, carry && (carry.imp.status === "draft" || skip) ? carry.imp.id : null);
  const begun = useRef(false);
  useEffect(() => {
    if (!step || goesOn || !object || !table || !source || columns.length !== table.headers.length) return;
    draft.put({ kind: "records", name: source.name.slice(0, 200), objectId: object.id, listId: list?.id ?? null, status: "draft", counts: { rows: table.rows.length, created: 0, updated: 0, skipped: 0, failed: 0 }, plan: planFor(table, { step, columns, options }) });
    if (!begun.current) { begun.current = true; void draft.flush(); }
  }, [draft, step, goesOn, object, list, table, source, columns, options]);
  useLeaving(step > 0, () => goesOn || draft.safe(), source?.name ?? "This import");

  const to = (n: number) => { setStep(n); requestAnimationFrame(() => top.current?.focus({ preventScroll: false })); };
  const canMake = (o: CrmObject, inFile: ReadonlySet<string> = new Set()) => crm.level({ objectId: o.id }) >= 2 && blockers(crm.attrsOf({ objectId: o.id })).every((a) => inFile.has(a.id));
  const map = (more: GuessMore) => {
    if (!env || !table) return;
    mapped.current = table;
    const guess = guessColumns(table, env, more), kept = carry ? null : lastChoices(list?.id ?? env.object.id, table.headers, env), back = carry ? byHeader<ColumnPlan>(carry.plan, table.headers, guess) : null;
    const next = back ? back.columns.map((c): ColumnPlan => (c.target && alive(c.target, env) ? { ...c, ...(skip ? {} : { marks: undefined }) } : { ...c, target: { kind: "skip" } })) : kept ? guess.map((g, i) => ({ ...asBefore(g, kept.how?.[i], table, i), target: kept.targets[i], ...(kept.people?.[i] ? { people: kept.people[i]! } : {}), ...(kept.replacements?.[i] ? { replacements: kept.replacements[i]! } : {}) })) : guess;
    setRemembered(!!kept || !!back?.all); setColumns(next);
    const can = matchChoices(planOf(table, next, { match: null }, env)).map((m) => (typeof m === "string" ? m : m.id));
    // what a new record can't be saved without, or gets by itself: shown, so it's never a surprise, and theirs to change
    const start = (attrs: typeof env.attrs) => Object.fromEntries(attrs.filter((a) => !a.archived && IMPORTABLE.has(a.type)).flatMap((a) => {
      const usual = usualValue(a, env);
      if (usual !== undefined) return [[a.id, usual]];
      if (!a.required) return [];
      if (a.type === "user") return [[a.id, a.multi ? [env.me] : env.me]];
      const first = a.type === "status" || a.type === "select" ? (a.config.options ?? []).find((o) => !o.archived && (o.outcome ?? "open") === "open") : undefined;
      return first ? [[a.id, a.multi ? [first.id] : first.id]] : [];
    }));
    const links = Object.fromEntries([...env.attrs, ...env.listAttrs].filter((a) => a.type === "record").map((a) => { const o = env.objectOf(a.config.objects?.[0] ?? ""), inFile = new Set(next.flatMap((c) => (c.target.kind === "through" && c.target.via === a.id ? [c.target.attr] : []))); return [a.id, !!o && canMake(o, inFile)]; }));
    if (carry) {
      const was = carry.plan.options as Partial<ImportOptions>;
      setOptions({ ...FRESH, fixed: start(env.attrs), fixedEntry: start(env.listAttrs), createLinks: links, ...was, match: was.match === null || (was.match !== undefined && can.includes(was.match)) ? was.match : can[0] ?? null });
      to(back?.all ? (skip ? 3 : Math.min(3, Math.max(1, carry.plan.step))) : 1);
      return;
    }
    setOptions({
      ...FRESH, ...(kept?.linked ? { linked: kept.linked } : {}), match: kept && (kept.match === null || can.includes(kept.match)) ? kept.match : can[0] ?? null, mode: kept?.mode ?? "both", fixed: start(env.attrs), fixedEntry: start(env.listAttrs),
      createLinks: links,
    });
    to(1);
  };
  const begin = () => {
    if (!env || !table) return;
    onBegin();
    if (mapped.current === table) { to(1); return; }
    // what only the records can say: whether a Record ID column is Kanbo's (and the IDs beside linked records are), and whether links to things an import can't make lead anywhere
    const beside = [...new Set(table.headers.flatMap((h, i) => (/[>›]\s*record ids?$/i.test(h.trim()) ? sampleOf(table, i, 40).flatMap((v) => v.split(/[\s;,|]+/)).filter((x) => UUID.test(x)).slice(0, 40) : [])))];
    const idCol = table.headers.findIndex((h) => /^(?:kanbo |record[ _])id$/i.test(h.trim())), ids = idCol < 0 ? [] : sampleOf(table, idCol, 200).filter((x) => UUID.test(x));
    const unmade = env.attrs.concat(env.listAttrs).filter((a) => a.type === "record" && !a.archived).flatMap((a) => { const o = env.objectOf(a.config.objects?.[0] ?? ""); return o && !canMake(o) ? [{ a, o }] : []; });
    const linked = (idCol < 0 || ids.length) && unmade.length ? guessColumns(table, env).flatMap((c, col) => { const t = c.target, u = t.kind === "link" && unmade.find((x) => x.a.id === t.attr); return u ? [{ ...u, col }] : []; }) : [];
    const leave = (list_: { a: { id: string }; o: CrmObject }[]) => new Map(list_.map(({ a, o }) => [a.id, `None of these ${lower(o.plural)} are here yet. ${crm.level({ objectId: o.id }) >= 2 ? `Import ${lower(o.plural)} next and they'll join up.` : `You can't add ${lower(o.plural)}: ask an admin to import them, or to give you access.`}`]));
    if (!ids.length && !linked.length && !beside.length) { map({ ...(idCol < 0 ? {} : { idsAreOurs: false }), leaveLinks: leave(unmade) }); return; }
    setLooking(true);
    void (async () => {
      const here = ids.length || beside.length ? await crm.backend.recordsById([...new Set([...ids, ...beside])]) : [], of = new Set(here.map((r) => r.id));
      // a link can have several columns, its name and its ID: it leads somewhere if one of them does
      const leads = new Set<string>(), names = new Map<string, Set<string>>();
      for (const u of linked) {
        if (!names.has(u.o.id)) names.set(u.o.id, new Set((await crm.backend.records(u.o.id)).flatMap((r) => [r.id, r.name.toLowerCase()])));
        if (sampleOf(table, u.col, 100).some((v) => v.split(/\s*[;,\n]\s*/).concat(v).some((n) => names.get(u.o.id)!.has(n.trim().toLowerCase())))) leads.add(u.a.id);
      }
      map({ ...(idCol < 0 ? {} : { idsAreOurs: here.some((r) => r.objectId === env.object.id && ids.includes(r.id)) }), linkIdsAreOurs: beside.some((id) => of.has(id)), leaveLinks: leave(linked.length ? linked.filter((u) => !leads.has(u.a.id)) : ids.length ? [] : unmade) });
    })().catch(() => map({})).finally(() => setLooking(false));
  };
  const toMatch = () => {
    // a choice that's no longer possible (its column went elsewhere) falls back to the best one
    if (plan) { const can = matchChoices(plan).map((m) => (typeof m === "string" ? m : m.id)); if (options.match && !can.includes(options.match)) setOptions((o) => ({ ...o, match: can[0] ?? null })); }
    to(2);
  };
  const start = async (checked: Checked) => {
    if (!env || !table || !plan || starting) return;
    // it's kept with the past imports first, so what it makes can be taken back out. When that can't be done, the import still can.
    setStarting(true);
    const importId = resume ? resume.importId ?? null : await Promise.race([draft.flush(), new Promise<null>((r) => { setTimeout(() => r(null), 8000); })]);
    draft.stop();
    const before: Before | null = await caughtUp(crm, importId, resume ? beforeOf(resume) : carry?.imp.status !== "running" ? null : skip ? { rows: skip, counts: carry.imp.counts, links: carry.plan.links ?? 0, made: carry.plan.made, print: { rows: carry.plan.rows, print: carry.plan.print } } : { rows: 0, counts: NOTHING, links: 0, made: carry.plan.made, print: null });
    const where: CrmRoute = { page: "import", ...(list ? { listId: list.id } : { objectSlug: env.object.slug }) }, one = lower(env.object.singular), many = lower(env.object.plural);
    startImport(crm, { env, table, plan, checked, options, columns: settledReading(columns, plan), firstRow }, {
      importId, before, listName: list?.name ?? null, name: source?.name ?? "Pasted rows",
      onAway: (r) => toast.action(r.fatal ? `The import stopped: ${r.fatal}` : `Import finished: ${[r.created.length && `${count(r.created.length, one, many)} added`, r.updated.length && `${count(r.updated.length, one, many)} updated`].filter(Boolean).join(", ") || "nothing changed"}`, "See the result", () => go(where), { ms: 20000 }),
    });
  };

  const name = list?.name ?? (object ? lower(object.plural) : "");
  return (
    <CrmPage title={object ? `Import ${list ? `into ${name}` : name}` : "Import"} crumbs={CRUMBS} actions={<ToHistory />}>
      <div className="kcx-import">
        <Steps step={step} onStep={to} />
        <h2 ref={top} tabIndex={-1} className="kcx-step-title">{["Choose a file", "Where does each column go?", "Which records are already here?", "Check before you import"][step]}</h2>
        {step === 0 && <FileStep object={object} list={list} source={source} onSource={onSource} onNext={begin} looking={looking} unfinished={unfinished} carry={carry} pasting={pasting} />}
        {step === 0 && !object && !source && !carry && <Guide />}
        {step > 0 && env && table && plan && (
          <>
            {step === 1 && <ColumnsStep env={env} table={table} plan={plan} columns={columns} remembered={remembered} createLinks={options.createLinks} stands={{ ...options.fixed, ...options.fixedEntry }}
              onColumns={(c) => { setColumns(c); setRemembered(false); }} onLinks={(createLinks) => setOptions((o) => ({ ...o, createLinks }))} onBack={() => to(0)} onNext={toMatch} />}
            {step === 2 && <MatchStep env={env} plan={plan} options={options} onOptions={setOptions} onBack={() => to(1)} onNext={() => to(3)} />}
            {step === 3 && <PreviewStep env={env} table={table} plan={plan} options={options} firstRow={firstRow} starting={starting} onOptions={(p) => setOptions((o) => ({ ...o, ...p }))} onColumn={(col, patch) => setColumns((all) => all.map((c, i) => (i === col ? { ...c, ...patch } : c)))} onBack={() => to(2)} onRun={(c) => { void start(c); }} />}
          </>
        )}
        {step > 0 && (!env || !table || !plan) && <EmptyState title="Start with a file" action={<Button onClick={() => to(0)}>Choose a file</Button>} />}
      </div>
    </CrmPage>
  );
}
