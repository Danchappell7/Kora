/* ============================================================
   KANBO CRM — the webhook trigger: its private address, an example
   request, and "listen for a test", which waits for a real one and keeps
   its data so later steps can pick values from it.
   ============================================================ */
import { useCallback, useContext, useEffect, useId, useRef, useState } from "react";
import type { Id, WorkflowGraph, WorkflowRun } from "../../../../supabase/functions/_shared/crm/types";
import type { TokenOption } from "../../../../supabase/functions/_shared/crm/workflow";
import { Button, IconButton } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import { useCrm, useWrong } from "../../data/store";
import { RelTime, useConfirm } from "../../kit";
import { EditorContext } from "./context";
import { SAMPLE_BODY } from "./sample";
import { useSeesRuns } from "./useVersions";
import { SETUP_NOTE } from "./words";


export interface WebhookSample { body: unknown; query?: Record<string, unknown>; at: string }
export const sampleOf = (g: WorkflowGraph): WebhookSample | null => { const s = g.trigger.config.sample as WebhookSample | undefined; return s && typeof s === "object" && "body" in s ? s : null; };

/** The fields of the last test, as tokens: "Data received › email". Three levels deep, lists by their first item. */
export function sampleTokens(sample: WebhookSample | null): TokenOption[] {
  const out: TokenOption[] = [];
  const walk = (v: unknown, path: string, label: string, depth: number) => {
    if (out.length >= 80 || depth > 3 || !v || typeof v !== "object") return;
    for (const [k, x] of Array.isArray(v) ? [["first", v[0]] as [string, unknown]] : Object.entries(v)) {
      if (!/^[\w$ -]+$/.test(k)) continue;                       // a dot or a brace can't be in a path
      const at = `${path}.${k}`, name = `${label} › ${k === "first" && Array.isArray(v) ? "first one" : k}`;
      if (x === null || typeof x !== "object") out.push({ token: at, label: name, group: "Trigger", kind: typeof x === "number" ? "number" : typeof x === "boolean" ? "boolean" : typeof x === "string" && /^\d{4}-\d{2}-\d{2}/.test(x) ? "date" : "text" });
      else { if (Array.isArray(x)) out.push({ token: at, label: name, group: "Trigger", kind: "json" }); walk(x, at, name, depth + 1); }
    }
  };
  if (sample) { walk(sample.body, "trigger.body", "Data", 1); walk(sample.query, "trigger.query", "Parameter", 1); }
  return out;
}

/** Fields written by hand: JSON, or name=value on each line (or with & between, as a form sends them). */
export function readBody(text: string): Record<string, unknown> | unknown[] | null {
  const t = text.trim();
  try { const v: unknown = JSON.parse(t); return v && typeof v === "object" ? v as Record<string, unknown> : null; } catch { /* perhaps pairs */ }
  if (/^[{[]/.test(t) || !t.includes("=")) return null;
  const pairs = t.split(/[\n&]/).map((x) => x.trim()).filter(Boolean).map((x) => { const i = x.indexOf("="); return [x.slice(0, i).trim(), x.slice(i + 1).trim()] as const; });
  return pairs.every(([k]) => k) ? Object.fromEntries(pairs) : null;
}

const LISTEN_MS = 5 * 60_000, EVERY_MS = 2_000;

export function WebhookField({ workflowId, graph, readOnly }: { workflowId: Id; graph: WorkflowGraph; /** its address starts it, so only whoever may change it sees one */ readOnly?: boolean }) {
  const crm = useCrm(), toast = useToast(), confirm = useConfirm(), seesRuns = useSeesRuns();
  const editor = useContext(EditorContext);
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useWrong(null, "That didn’t load. Try again.");
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [gaveUp, setGaveUp] = useState(false);
  const [typed, setTyped] = useState<string | null>(null);     // the fields, being written by hand
  const [bad, setBad] = useState<string | null>(null);
  const [came, setCame] = useState<WorkflowRun | null>(null);
  const typedId = useId();
  const sample = sampleOf(graph);
  const useTyped = () => {
    const got = readBody(typed ?? "");
    if (!got) return setBad("That isn't JSON. Check the commas and quotes, or write one field a line, like email=sam@example.com.");
    editor?.setSample({ body: got, query: {}, at: "" }); setTyped(null); setBad(null);
  };
  const off = !crm.functions || !!readOnly;

  const load = useCallback((rotate?: boolean) => {
    if (off) return;
    setBusy(true); setError(null);
    crm.backend.webhookUrl(workflowId, rotate).then((u) => { setUrl(u); if (rotate) toast.success("New address made. The old one no longer works."); }, (e: Error) => setError(e.message)).finally(() => setBusy(false));
  }, [crm.backend, workflowId, off, toast]);
  useEffect(() => { load(); }, [workflowId, off]); // eslint-disable-line react-hooks/exhaustive-deps

  // what's caught is kept in the draft, so only the editor can listen
  const may = !!editor && !editor.readOnly, keep = useRef(editor?.setSample); keep.current = editor?.setSample;
  const take = useCallback((r: WorkflowRun) => {
    keep.current?.({ body: r.trigger.body, query: (r.trigger.query as Record<string, unknown>) ?? {}, at: r.startedAt });
    toast.success("Got it. Its fields are ready to use in your steps.");
  }, [toast]);
  // one that came while nobody was listening: Kanbo keeps the last few, live or not
  useEffect(() => {
    if (!url || !may) return;
    let stop = false;
    crm.backend.runs(workflowId, 5).then((runs) => { if (!stop) setCame(runs.find((r) => r.trigger && "body" in r.trigger) ?? null); }, () => { /* there's still listening */ });
    return () => { stop = true; };
  }, [url, may, crm.backend, workflowId]);
  // listening: look for a run the address started, until one comes or five minutes pass
  useEffect(() => {
    if (!listening) return;
    let stop = false, timer = 0;
    const until = Date.now() + LISTEN_MS;
    let seen: Set<string> | null = null;   // the runs from before: anything new is the test, whatever the clocks say
    const look = async () => {
      let hit: WorkflowRun | undefined;
      try {
        const runs = await crm.backend.runs(workflowId, 5), before = seen;
        if (before) hit = runs.find((r) => !before.has(r.id) && r.trigger && "body" in r.trigger);
        else seen = new Set(runs.map((r) => r.id));
      } catch { /* try again in a moment */ }
      if (stop) return;
      if (hit) { take(hit); setListening(false); }
      else if (Date.now() > until) { setListening(false); setGaveUp(true); }
      else timer = window.setTimeout(look, EVERY_MS);
    };
    void look();
    return () => { stop = true; window.clearTimeout(timer); };
  }, [listening, crm.backend, workflowId, take]);

  const copy = async (text: string, what: string) => {
    try { await navigator.clipboard.writeText(text); toast.success(`${what} copied.`); } catch { toast.error("Your browser didn't allow copying. Select the text and copy it instead."); }
  };
  if (readOnly) return <p className="kcw-note">Only people who can change this workflow see its address, because anyone with it can start a run.</p>;
  if (off) return <p className="kcw-note">{SETUP_NOTE} This workflow's address appears here then.</p>;

  const live = editor?.live ?? true, newer = came && (!sample?.at || came.startedAt > sample.at) ? came : null;
  const curl = `curl -X POST '${url ?? "…"}' \\\n  -H 'Content-Type: application/json' \\\n  -d '${JSON.stringify(sample?.body ?? SAMPLE_BODY).replace(/'/g, "'\\''")}'`;
  return (
    <>
      <div className="kcw-f">
        <span className="kcw-f-label">Address</span>
        {error ? <p className="kcw-bad" data-tone="signal" role="alert">{error} <button type="button" className="kbtn" data-variant="ghost" data-size="sm" onClick={() => load()}><span className="kbtn-label">Retry</span></button></p> : (
          <div className="kcw-copy">
            <input className="kcw-in" readOnly aria-label="This workflow's address" value={url ?? ""} placeholder={busy ? "Getting the address…" : ""} onFocus={(e) => e.currentTarget.select()} />
            <IconButton icon="copy" label="Copy the address" disabled={!url} onClick={() => url && void copy(url, "Address")} />
            {editor && !editor.readOnly && (
              <IconButton icon="refresh" label="Make a new address" disabled={!url || busy} onClick={async () => {
                if (await confirm({ title: "Make a new address?", body: "The current one stops working at once. Anything sending to it needs the new one.", action: "Make a new address", danger: true })) load(true);
              }} />
            )}
          </div>
        )}
        <p className="kcw-f-help">Send JSON here with POST. Keep the address private: anyone with it can start this workflow.</p>
      </div>
      <div className="kcw-sub">
        <h3>{sample?.at ? "Last test" : "Try it"}</h3>
        {listening ? (
          <div className="kcw-listen" role="status"><span className="kcw-pulse" aria-hidden="true" /><span style={{ flex: 1 }}>Waiting for a request. Send one to the address now.{live ? "" : " Nothing runs yet."}</span><Button size="sm" variant="ghost" onClick={() => setListening(false)}>Stop</Button></div>
        ) : typed !== null ? (
          <div className="kcw-f">
            <label className="kcw-f-label" htmlFor={typedId}>What your form or app sends</label>
            <textarea id={typedId} className="kcw-in" data-mono="" rows={8} value={typed} spellCheck={false} autoFocus aria-invalid={!!bad || undefined} aria-describedby={bad ? `${typedId}e` : undefined} onChange={(e) => { setTyped(e.target.value); setBad(null); }} />
            {bad && <p id={`${typedId}e`} className="kcw-f-err" role="alert">{bad}</p>}
            <div className="kcw-act"><Button size="sm" variant="primary" onClick={useTyped}>Use these fields</Button><Button size="sm" variant="ghost" onClick={() => { setTyped(null); setBad(null); }}>Cancel</Button></div>
          </div>
        ) : (
          <>
            {may && !live && <p className="kcw-note">Listen, then send a real request to the address, or write down what will arrive. Nothing runs until this is published and on.</p>}
            {gaveUp && <p className="kcw-bad">{live && seesRuns === false ? "Nothing you can see arrived in five minutes. This workflow is on, so what arrives starts a run, and not all of its runs may be yours to see. Ask an admin, or write the fields." : "Nothing arrived in five minutes. Check the address, and that the request is a POST with JSON."}</p>}
            {newer && <div className="kcw-listen"><span style={{ flex: 1 }}>A request arrived <RelTime iso={newer.startedAt} />.</span><Button size="sm" onClick={() => take(newer)}>Use its fields</Button></div>}
            {may && (
              <div className="kcw-act">
                <Button size="sm" icon="pulse" disabled={!url} onClick={() => { setGaveUp(false); setListening(true); }}>Listen for a test</Button>
                <Button size="sm" icon="pen" variant="ghost" onClick={() => setTyped(JSON.stringify(sample?.body ?? SAMPLE_BODY, null, 2))}>{sample ? "Change the fields" : "Write the fields"}</Button>
              </div>
            )}
          </>
        )}
        {typed !== null ? null : sample ? (
          <>
            <p className="kcw-note">{sample.at ? <>Received <RelTime iso={sample.at} />.</> : "An example, until you send a real one."} Pick its fields in your steps.</p>
            <pre className="kcw-code" tabIndex={0} aria-label="Data received">{JSON.stringify(sample.body, null, 2)}</pre>
          </>
        ) : (
          <>
            <p className="kcw-note">An example you can paste into a terminal:</p>
            <pre className="kcw-code" tabIndex={0} aria-label="Example request">{curl}</pre>
            <div className="kcw-act"><Button size="sm" variant="ghost" icon="copy" disabled={!url} onClick={() => void copy(curl, "Example")}>Copy the example</Button></div>
          </>
        )}
      </div>
    </>
  );
}
