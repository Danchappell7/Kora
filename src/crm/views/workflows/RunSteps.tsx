/* ============================================================
   KANBO CRM — a run (or a test) read step by step: marks for the canvas,
   the list of steps in order, and one step's input, output and error in
   words, with records, people and dates shown as themselves.
   ============================================================ */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { FilterGroup, Id, Value, WorkflowGraph, WorkflowRun } from "../../../../supabase/functions/_shared/crm/types";
import { BLOCKS, TRIGGERS, blockTitle, isEntryRef, isRecordRef, outcomesOf, type Compare, type ConfigField } from "../../../../supabase/functions/_shared/crm/workflow";
import { plainText } from "../../../../supabase/functions/_shared/crm/tokens";
import { formatValue } from "../../../../supabase/functions/_shared/crm/values";
import { Icon } from "../../../components/primitives";
import { useCrm } from "../../data/store";
import { MemberChip, OptionPill, RecordChip } from "../../kit";
import { go } from "../../router";
import type { CardMark, StepState } from "./Canvas";
import { questionsOf } from "./questionsOf";
import type { Header } from "./Headers";
import { compareWords, filterWords, kindName, textWords, iconOf, isBlank, shown, toneOf } from "./catalog";
import { stepInput, type Read } from "./dryRun";
import { forks, slotKey, slotOf, type Slot } from "./graph";
import { emailOf, mailLine, useRunMail } from "./runMail";
import { took } from "./stats";
import { ProjectName } from "./MoreFields";

type Step = WorkflowRun["steps"][number];
export const stateOfStep = (s: Step, run: Pick<WorkflowRun, "status">, last: boolean): StepState =>
  !s.ok ? "failed" : s.outcome === "stop" ? "stopped" : s.outcome === "waiting" ? (run.status === "waiting" ? "waiting" : "stopped") : s.outcome === "started" ? (last && (run.status === "running" || run.status === "queued") ? "running" : "failed") : "ok";

/** For the canvas: what happened at each block (a loop's steps count up) and which paths were taken. */
export function runMarks(g: WorkflowGraph, run: WorkflowRun): { marks: Map<string, CardMark>; taken: Set<string> } {
  const marks = new Map<string, CardMark>([["", { state: "ok" }]]), taken = new Set<string>();
  if (g.first) taken.add(slotKey({ parent: null, outcome: "next" }));
  const RANK: Record<StepState, number> = { skipped: 0, ok: 1, stopped: 2, waiting: 3, running: 4, failed: 5 };
  /** where a step left off: under the way it took */
  const left = (s: Step): Slot => ({ parent: s.blockId, outcome: s.outcome === "error" && !g.blocks[s.blockId]?.next.error ? "next" : s.outcome });
  run.steps.forEach((s, i) => {
    const state = stateOfStep(s, run, i === run.steps.length - 1), was = marks.get(s.blockId), loop = g.blocks[s.blockId]?.type === "loop";
    const n = (was?.count ?? 0) + (loop && s.outcome !== "each" ? 0 : 1);
    marks.set(s.blockId, { state: was && RANK[was.state] > RANK[state] ? was.state : state, count: n, note: s.error });
    const b = g.blocks[s.blockId], to = left(s);
    if (b?.next[to.outcome] && (s.ok || b.continueOnError)) taken.add(slotKey(to));
    // what's under a step's Afterwards is come to from the end of the path before it, through whatever that was inside
    const at = slotOf(g, s.blockId), fork = at?.parent ? g.blocks[at.parent] : null, before = i ? left(run.steps[i - 1]) : null;
    if (!before || !fork || at!.outcome !== "next" || !forks(outcomesOf(fork))) return;
    taken.add(slotKey(at!)); taken.add(slotKey(before));
    for (let up: Slot | null = before, n = 0; up?.parent && up.parent !== fork.id && n < 200; up = slotOf(g, up.parent), n++) {
      const inner = g.blocks[up.parent];
      if (inner && forks(outcomesOf(inner))) taken.add(slotKey({ parent: inner.id, outcome: "next" }));
    }
  });
  return { marks, taken };
}

const WORDS: Record<StepState, string> = { ok: "Done", failed: "Failed", stopped: "Stopped", waiting: "Waiting", running: "Running", skipped: "Not reached" };
const ICON = { ok: "check", failed: "alert", stopped: "pause", waiting: "clock", running: "refresh", skipped: "dot" } as const;
export function StepMark({ state }: { state: StepState }) {
  return <span className="kcw-mark" data-state={state} role="img" aria-label={WORDS[state]} title={WORDS[state]}><Icon name={ICON[state]} size={12} sw={2.25} /></span>;
}

/** One line on what a step did, without its input. */
export function stepLine(g: WorkflowGraph, s: Step, /** the run ended here, while this step waited */ over = false): string {
  const b = g.blocks[s.blockId], out = (s.output ?? {}) as Record<string, unknown>;
  if (!s.ok) return s.error ?? "It didn't work.";
  if (!b) return "This step isn't in the workflow any more.";
  if (s.outcome === "stop") return "The conditions weren't met, so it stopped here.";
  if (over && s.outcome === "waiting") return b.type === "approval" ? "Nobody had answered yet." : "It was still waiting.";
  if (b.type === "approval" && s.outcome === "waiting") return "Waiting for an answer";
  if (s.outcome === "waiting" || b.type === "delay" || b.type === "delay_until") return out.at ? `${s.outcome === "waiting" ? "Waiting until" : "Waited until"} ${when(String(out.at))}` : "Waiting";
  if (s.outcome === "started") return "In progress";
  if (b.type === "loop") return s.outcome === "each" ? `Item ${out.index} of ${out.count}${nameIn(out.item) ? `: ${nameIn(out.item)}` : ""}` : `Went through ${out.count ?? 0}`;
  if (b.type === "if" || b.type === "switch" || (b.type === "approval" && !out.answer)) return `Took “${outcomesOf(b).find((o) => o.id === s.outcome)?.label ?? s.outcome}”`;
  if (b.type === "approval") return `${out.name || "Someone"} answered “${out.answer}”`;
  if (b.type === "filter") return "The conditions were met.";
  const rec = Object.values(out).map(nameIn).find(Boolean);
  if ((b.type === "notify" || b.type === "celebrate") && typeof out.count === "number") return `Told ${out.count} ${out.count === 1 ? "person" : "people"}`;
  if (b.type === "complete_task") return `Ticked off ${out.count ?? 0} ${out.count === 1 ? "task" : "tasks"}`;
  if (typeof out.count === "number" && typeof out.total === "number" && out.total > out.count) return `${out.count} of ${out.total} results`;
  if (typeof out.count === "number") return `${out.count} ${out.count === 1 ? "result" : "results"}`;
  if (rec) return rec;
  if (b.type === "web_research" && !out.text) return "Found nothing it could show a source for.";
  if (b.type === "http_request" && typeof out.status === "number") return `Answered ${out.status}`;
  if (b.type === "send_email") return "Passed to the outbox";
  const text = out.text ?? out.label ?? out.name ?? out.title ?? out.value;
  return text === null || text === undefined || typeof text === "object" ? "Done" : String(text);
}
const nameIn = (v: unknown): string => (isRecordRef(v) || isEntryRef(v) ? v.name ?? "" : "");
export const when = (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }); };

export function StepList({ graph, run, at, onPick, notes, read, onSetUp, onRetry }: { /** a failed run that can carry on from the step that stopped it */ onRetry?(): void; /** in a test: from a step's result to its settings */ onSetUp?(id: string | null): void; graph: WorkflowGraph; run: WorkflowRun; at: number | null; onPick(i: number | null): void; notes?: Map<number, string>; read: Read }) {
  const stopped = run.steps.reduce((last, s, i) => (s.ok ? last : i), -1), mail = useRunMail(graph, run, !!notes);
  return (
    <ol className="kcw-steps">
      <li>
        <button type="button" className="kcw-step" aria-expanded={at === -1} onClick={() => onPick(at === -1 ? null : -1)}>
          <span className="kcw-ico" data-size="sm" data-tone="trigger"><Icon name={iconOf(graph.trigger.type)} size={14} sw={1.75} /></span>
          <span style={{ minWidth: 0 }}><b>{TRIGGERS[graph.trigger.type]?.title ?? "Trigger"}</b><small>{nameIn(run.trigger.entry) || nameIn(run.trigger.record) || when(String(run.trigger.at ?? run.startedAt))}</small></span>
          <StepMark state="ok" />
        </button>
        {at === -1 && <><StepDetail graph={graph} run={run} at={-1} read={read} />{onSetUp && <div className="kcw-setup-step"><SetUp onClick={() => onSetUp(null)} words="Set up the trigger" /></div>}</>}
      </li>
      {run.steps.map((s, i) => {
        const b = graph.blocks[s.blockId], state = stateOfStep(s, run, i === run.steps.length - 1), sent = mail.get(emailOf(graph, s) ?? ""), went = sent && mailLine(sent);
        return (
          <li key={i}>
            <button type="button" className="kcw-step" aria-expanded={at === i} onClick={() => onPick(at === i ? null : i)}>
              <span className="kcw-ico" data-size="sm" data-tone={b ? toneOf(b.type) : "data"}><Icon name={b ? iconOf(b.type) : "circle"} size={14} sw={1.75} /></span>
              <span style={{ minWidth: 0 }}><b>{b ? blockTitle(b) : "A step that was deleted"}</b><small data-bad={!s.ok || went?.bad || undefined}>{s.ok ? went?.text ?? notes?.get(i) ?? stepLine(graph, s, state === "stopped") : s.error ?? stepLine(graph, s)}</small></span>
              <StepMark state={went?.bad ? "failed" : state} />
            </button>
            {at === i && <><StepDetail graph={graph} run={run} at={i} read={read} />{sent && <div className="kcw-setup-step"><button type="button" className="kcw-link" onClick={() => go({ page: "emails", tab: "outbox" })}>Open the outbox</button></div>}{((onSetUp && b) || (onRetry && i === stopped)) && <div className="kcw-setup-step kcw-act">{onRetry && i === stopped && <button type="button" className="kbtn" data-variant="secondary" data-size="sm" onClick={onRetry}><Icon name="play" size={14} sw={1.75} /><span className="kbtn-label">Try again from here</span></button>}{onSetUp && b && <SetUp onClick={() => onSetUp(b.id)} words="Set up this step" />}</div>}</>}
          </li>
        );
      })}
    </ol>
  );
}

const SetUp = ({ onClick, words }: { onClick(): void; words: string }) => <button type="button" className="kbtn" data-variant="secondary" data-size="sm" onClick={onClick}><Icon name="settings" size={14} sw={1.75} /><span className="kbtn-label">{words}</span></button>;

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** Everything about one step, under its line: what it was given, what it gave, how it went. */
function StepDetail({ graph, run, at, read }: { graph: WorkflowGraph; run: WorkflowRun; at: number; read: Read }) {
  const crm = useCrm();
  const s = at >= 0 ? run.steps[at] : null, b = s ? graph.blocks[s.blockId] : null;
  const [input, setInput] = useState<Record<string, unknown> | null>(null);
  const [lost, setLost] = useState(false);
  useEffect(() => {
    let off = false;
    setInput(null); setLost(false);
    if (at >= 0) stepInput(graph, run, at, read).then((x) => { if (!off) setInput(x); }, () => { if (!off) setLost(true); });
    return () => { off = true; };
  }, [graph, run, at, read]);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { box.current?.parentElement?.scrollIntoView?.({ block: "nearest" }); }, [input]);
  if (!s) return <div className="kcw-detail" ref={box}><TriggerData graph={graph} run={run} /></div>;
  const spec = b && BLOCKS[b.type], fields = spec?.fields.filter((f) => shown(f, spec.fields, b!.config)) ?? [];
  const given = fields.filter((f) => f.kind !== "webhook_url" && !isBlank(input?.[f.key] ?? b!.config[f.key]));
  const out = Object.entries((s.output ?? {}) as Record<string, unknown>).filter(([k, v]) => k !== "items" && !(k === "links" && isPages((s.output as { sources?: unknown }).sources)) && v !== undefined && !(typeof v === "string" && UUID.test(v) && !crm.member(v)));   // an id says nothing to a person
  const next = run.steps[at + 1];
  return (
    <div className="kcw-detail" ref={box}>
      <p className="kcw-note">{when(s.at)}{next && Date.parse(next.at) - Date.parse(s.at) >= 1000 ? `, ${took(s.at, next.at)} before the next step` : ""}</p>
      {!s.ok && b?.continueOnError && <p className="kcw-note">The workflow carried on, as this step is set to.</p>}
      {b && (
        <section><h3>What it was given</h3>
          {lost ? <p className="kcw-note">Kanbo couldn't work this out again. A record it used may be gone.</p>
            : given.length ? <dl className="kcw-kv">{given.map((f) => <Row key={f.key} label={f.label}><FieldData f={f} raw={b.config[f.key]} value={input?.[f.key]} graph={graph} loading={!input} /></Row>)}</dl> : <p className="kcw-note">Nothing.</p>}
        </section>
      )}
      {(s.ok || out.length > 0) && <section><h3>What came out</h3>
        {b && (b.type === "if" || b.type === "switch" || b.type === "filter") && s.ok ? <p className="kcw-note" data-strong="">{stepLine(graph, s)}</p> : null}
        {out.length ? <dl className="kcw-kv">{out.map(([k, v]) => <Row key={k} label={spec?.outputs.find((x) => x.key === k)?.label ?? k}><Data v={v} kind={spec?.outputs.find((x) => x.key === k)?.kind} /></Row>)}</dl> : b?.type !== "filter" && <p className="kcw-note">Nothing.</p>}
      </section>}
    </div>
  );
}
function TriggerData({ graph, run }: { graph: WorkflowGraph; run: WorkflowRun }) {
  const spec = TRIGGERS[graph.trigger.type];
  const rows = (spec?.outputs ?? []).filter((o) => !isBlank(run.trigger[o.key]));
  const said = (run.trigger.answers ?? {}) as Record<string, unknown>, asks = questionsOf(graph.trigger.config).filter((q) => q.id in said);
  const logged = Object.entries((run.trigger.activity as { values?: Record<string, unknown> } | undefined)?.values ?? {}).filter(([, v]) => !isBlank(v));
  return rows.length || asks.length ? <dl className="kcw-kv">{rows.filter((o) => o.key !== "answers").map((o) => <Row key={o.key} label={o.label}><Data v={run.trigger[o.key]} kind={o.key === "actor" ? "user" : o.kind} /></Row>)}{asks.map((q) => <Row key={q.id} label={q.label}><Data v={(q.type === "select" && q.options?.find((o) => o.id === said[q.id])?.title) || said[q.id]} kind={q.type === "user" ? "user" : undefined} /></Row>)}{logged.map(([id, v]) => <Row key={id} label={kindName(id) ?? "A detail that was deleted"}><Data v={v} /></Row>)}</dl> : <p className="kcw-note">Started {when(run.startedAt)}.</p>;
}
const Row = ({ label, children }: { label: string; children: ReactNode }) => <><dt>{label}</dt><dd>{children}</dd></>;

/** A setting with its tokens filled in. */
function FieldData({ f, raw, value, graph, loading }: { f: ConfigField; raw: unknown; value: unknown; graph: WorkflowGraph; loading: boolean }) {
  const crm = useCrm();
  if (loading) return <span className="kcw-quiet">…</span>;
  if (f.key === "choices") return <>{((value ?? raw ?? []) as { label: string }[]).map((x) => x.label).join(", ")}</>;
  if (f.key === "dueFrom") { const d = (value ?? raw) as { attributeId: Id; days: number } | undefined, n = Math.abs(d?.days ?? 0); return <>{n ? `${n} ${n === 1 ? "day" : "days"} ${d!.days < 0 ? "before" : "after"} ` : ""}{crm.attr(d?.attributeId ?? "")?.title ?? "a date that was deleted"}</>; }
  if (f.key === "taskId" && typeof value === "string" && UUID.test(value)) return <>{textWords(raw, graph)}</>;
  switch (f.kind) {
    case "object": return <>{crm.object(String(value))?.plural ?? "An object that was deleted"}</>;
    case "list": return <>{crm.list(String(value))?.name ?? "A list that was deleted"}</>;
    case "attribute": return <>{crm.attr(String(value))?.title ?? "An attribute that was deleted"}</>;
    case "sequence": return <>{crm.sequences.find((s) => s.id === value)?.name ?? "A sequence that was deleted"}</>;
    case "mailbox": return <>{crm.mailboxes.find((m) => m.id === value)?.address ?? "A mailbox that was removed"}</>;
    case "project": return <ProjectName id={String(value)} />;
    case "select": return <>{f.options?.find((o) => o.value === value)?.label ?? String(value ?? "")}</>;
    case "filter": return <>{filterWords(value as FilterGroup, crm) || "Everything"}</>;
    case "conditions": return <>{((raw ?? []) as Compare[]).map((c) => compareWords(c, graph)).join(", ")}</>;
    case "cases": return <>{((value ?? []) as { label?: string; value?: string }[]).map((c) => c.label || c.value).filter(Boolean).join(", ")}</>;
    case "labels": return <>{((value ?? []) as { title: string }[]).map((c) => c.title).join(", ")}</>;
    case "members": return <span className="kcw-chips">{((value ?? []) as Id[]).map((id) => <MemberChip key={id} id={id} size={18} />)}{!((value ?? []) as Id[]).length && "Nobody"}</span>;
    case "values": return (
      <dl className="kcw-kv">{Object.entries((value ?? {}) as Record<Id, unknown>).map(([id, v]) => <Row key={id} label={crm.attr(id)?.title ?? "Deleted"}><AttrData id={id} v={v} /></Row>)}</dl>
    );
    case "keyvalue": return <>{((value ?? []) as Header[]).map((h) => <span key={h.key} style={{ display: "block" }}>{h.key}: {h.secret ? "hidden" : h.value}</span>)}</>;
    case "toggle": return <>{value ? "Yes" : "No"}</>;
    default: return <Data v={value} />;
  }
}
function AttrData({ id, v }: { id: Id; v: unknown }) {
  const crm = useCrm(), a = crm.attr(id);
  if (isBlank(v)) return <span className="kcw-quiet">Empty</span>;
  if (!a) return <Data v={v} />;
  const all = (Array.isArray(v) ? v : [v]) as string[];
  if (a.type === "select" || a.type === "status") return <span className="kcw-chips">{all.map((x) => { const o = a.config.options?.find((y) => y.id === x); return o ? <OptionPill key={x} option={o} size="sm" dot={a.type === "status"} /> : <span key={x}>{x}</span>; })}</span>;
  if (a.type === "user") return <span className="kcw-chips">{all.map((x) => <MemberChip key={x} id={x} size={18} />)}</span>;
  if (a.type === "record") return <span className="kcw-chips">{all.map((x) => <RecordChip key={x} id={x} size="sm" />)}</span>;
  try { return <>{formatValue(a, v as Value, crm.evalCtx()) || plainText(v)}</>; } catch { return <>{plainText(v)}</>; }
}

const MANY = 12;
/** Web pages something was read from: links, not code. */
const isPages = (v: unknown): v is { url: string; title: string }[] => Array.isArray(v) && v.length > 0 && v.every((x) => /^https?:\/\//i.test(String((x as { url?: unknown } | null)?.url ?? "")) && typeof (x as { title?: unknown }).title === "string");
/** What "Find tasks" gives. */
const isTasks = (v: unknown): v is { id: string; title: string; due: string | null; done: boolean; assignee: string }[] => Array.isArray(v) && v.length > 0 && v.every((x) => !!x && typeof x === "object" && typeof (x as { title?: unknown }).title === "string" && "done" in x && "due" in x);
const hostOf = (url: string): string => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; } };
/** Any value a run holds, as the thing it is. */
export function Data({ v, kind }: { v: unknown; kind?: string }) {
  const crm = useCrm();
  const [all, setAll] = useState(false);
  if (v === null || v === undefined || v === "" || (Array.isArray(v) && !v.length)) return <span className="kcw-quiet">Nothing</span>;
  if (isRecordRef(v) || isEntryRef(v)) {
    const known = crm.peek(v.$record);
    return known ? <RecordChip id={v.$record} record={known} size="sm" onOpen={(id) => { const o = crm.object(known.objectId); if (o) go({ page: "record", slug: o.slug, id }); }} /> : v.name ? <span>{v.name}</span> : <RecordChip id={v.$record} size="sm" />;
  }
  if (typeof v === "boolean") return <>{v ? "Yes" : "No"}</>;
  if (typeof v === "number") return <>{v.toLocaleString("en-GB", { maximumFractionDigits: 4 })}</>;
  if (typeof v === "string") {
    if (kind === "user" && crm.member(v)) return <MemberChip id={v} size={18} />;
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v)) return <>{when(v)}</>;
    if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return <>{new Date(`${v}T12:00:00`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric" })}</>;
    return <span style={{ whiteSpace: "pre-wrap" }}>{v.length > 1200 && !all ? <>{v.slice(0, 1200)}… <button type="button" className="kcw-link" onClick={() => setAll(true)}>Show all</button></> : v}</span>;
  }
  if (Array.isArray(v) && v.every((x) => isRecordRef(x) || isEntryRef(x))) {
    return <span className="kcw-chips">{(all ? v : v.slice(0, MANY)).map((x, i) => <Data key={i} v={x} />)}{!all && v.length > MANY && <button type="button" className="kcw-link" onClick={() => setAll(true)}>{v.length - MANY} more</button>}</span>;
  }
  if (isPages(v)) return <ul className="kcw-pages">{v.map((x) => <li key={x.url}><a href={x.url} target="_blank" rel="noopener noreferrer">{x.title || x.url}</a><small>{hostOf(x.url)}</small></li>)}</ul>;
  if (isTasks(v)) return <ul className="kcw-pages">{(all ? v : v.slice(0, MANY)).map((x) => <li key={x.id}>{x.title}<small>{[x.done ? "Done" : x.due ? `Due ${new Date(`${x.due.slice(0, 10)}T12:00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}` : "No date", x.assignee].filter(Boolean).join(", ")}</small></li>)}{!all && v.length > MANY && <li><button type="button" className="kcw-link" onClick={() => setAll(true)}>{v.length - MANY} more</button></li>}</ul>;
  if (typeof v === "object" && "id" in v && "name" in v && crm.member(String((v as { id: unknown }).id))) return <MemberChip id={String((v as { id: unknown }).id)} size={18} />;
  if (typeof v === "object" && "name" in v && kind === "user") return <>{String((v as { name: unknown }).name)}</>;
  return <Json v={v} />;
}
function Json({ v }: { v: unknown }) {
  const text = useMemo(() => { try { const s = JSON.stringify(v, null, 2); return s.length > 6000 ? `${s.slice(0, 6000)}\n…` : s; } catch { return String(v); } }, [v]);
  return <pre className="kcw-code" tabIndex={0}>{text}</pre>;
}
