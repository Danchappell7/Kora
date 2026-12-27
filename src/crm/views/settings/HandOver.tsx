/* Handing over what someone looks after: before they go, or once they've gone. Goes in batches, and stopping part-way is safe. */
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import type { FilterGroup, Id, NamedPlace, OwnedCount, WorkflowGraph } from "../../../../supabase/functions/_shared/crm/types";
import { BLOCKS, TRIGGERS, type ConfigField } from "../../../../supabase/functions/_shared/crm/workflow";
import { Button, Meter, Sheet } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import type { Crm, CrmRoute } from "../../contracts";
import type { CrmBackend } from "../../data/backend";
import { idsIn, peopleIn } from "../../data/named";
import { useCrm } from "../../data/store";
import { Skeleton } from "../../kit";
import { CrmLink } from "../../router";
import { Block, Check, Field, Note, count, nf, useSave } from "./bits";

type What = OwnedCount["what"];
const WORDS: Record<What, { one: string; many: string; body?: string }> = {
  records: { one: "record", many: "records", body: "Where they're the owner, or named in any other teammate attribute" },
  entries: { one: "place in a list", many: "places in lists", body: "Where they're named in the list's own details" },
  tasks: { one: "open task", many: "open tasks" },
  workflows: { one: "workflow", many: "workflows", body: "One they published switches off until somebody publishes it again" },
  sequences: { one: "sequence", many: "sequences" },
  enrollments: { one: "person part-way through a sequence", many: "people part-way through a sequence", body: "They pause: the mailbox sending to them can't be handed over" },
  lists: { one: "list they made", many: "lists they made" },
  dashboards: { one: "dashboard", many: "dashboards" },
  names: { one: "place that names them", many: "places that name them", body: "In a workflow's steps, a starting value, a rule or a filter. The new name goes in instead" },
};
const said = (e: unknown) => (e instanceof Error && e.message ? e.message : "That didn't work. Try again.");

/** A place that names somebody: what to call it, what it is, and where to look at it (nowhere, when it's on something this person can't open). */
function placeOf(p: NamedPlace, crm: Crm): { name: string; what: string; to: CrmRoute | null } {
  const o = p.of ? crm.object(p.of) : undefined, l = p.of && !o ? crm.list(p.of) : undefined, of = o?.plural ?? l?.name ?? crm.dashboards.find((d) => d.id === p.of)?.name;
  const on = (what: string) => (of ? `${what} ${of}` : what.replace(/ \w+$/, ""));
  switch (p.kind) {
    case "workflow": return { name: p.name, what: "Workflow", to: { page: "workflows", id: p.id } };
    case "default": return { name: p.name, what: on("Starting value in"), to: o ? { page: "settings", section: "objects", id: o.slug } : l ? { page: "settings", section: "lists", id: l.id } : null };
    case "rule": return { name: p.name || "A rule", what: on("Rule for"), to: { page: "settings", section: "rules" } };
    case "view": return { name: p.name, what: on("View of"), to: o ? { page: "object", slug: o.slug, view: p.id } : l ? { page: "list", id: l.id, view: p.id } : null };
    case "report": return { name: p.name, what: on("Report on"), to: p.of ? { page: "reports", id: p.of } : null };
  }
}
const FEW = 6;
function Places({ places }: { places: NamedPlace[] }) {
  const crm = useCrm();
  const [all, setAll] = useState(false);
  const shown = all || places.length <= FEW + 1 ? places : places.slice(0, FEW);
  return (
    <ul className="kcx-plain kcx-spots" aria-label="Places that name them">
      {shown.map((p) => { const x = placeOf(p, crm); return <li key={`${p.kind}:${p.id}`}>{x.to ? <CrmLink className="kcx-link" to={x.to}>{x.name}</CrmLink> : <span>{x.name}</span>}<span>{x.what}</span></li>; })}
      {shown.length < places.length && <li><button type="button" className="kcx-link" onClick={() => setAll(true)}>Show all {nf(places.length)}</button></li>}
    </ul>
  );
}

export function HandOver({ from, name, onClose }: { from: Id; /** how to call them */ name: string; onClose(): void }) {
  const crm = useCrm();
  const toast = useToast();
  const [owned, setOwned] = useState<OwnedCount[] | null>(null), [error, setError] = useState<string | null>(null);
  const [skip, setSkip] = useState<Set<What>>(new Set());
  const [to, setTo] = useState<Id>("");
  const [tried, setTried] = useState(false);
  const [at, setAt] = useState<{ moved: number; total: number } | null>(null);
  const [end, setEnd] = useState<string | null>(null);
  const stop = useRef(false), who = useRef<HTMLSelectElement>(null);
  const [, save] = useSave();
  const load = () => { setError(null); void crm.backend.ownedBy(from).then(setOwned, (e) => setError(said(e))); };
  useEffect(() => { load(); return () => { stop.current = true; }; }, [from]);   // eslint-disable-line react-hooks/exhaustive-deps
  // the question to answer first, once there is one
  const asks = !!owned?.some((o) => o.count > 0 && WORDS[o.what]);
  useEffect(() => { if (asks) who.current?.focus(); }, [asks]);
  // (a kind this page has no words for is a newer database's: left alone)
  const has = (owned ?? []).filter((o) => o.count > 0 && WORDS[o.what]), chosen = has.filter((o) => !skip.has(o.what)), total = chosen.reduce((n, o) => n + o.count, 0);
  const team = crm.members.filter((m) => m.role !== "guest" && m.id !== from).sort((a, b) => a.name.localeCompare(b.name));
  const running = !!at && end === null;
  const run = async () => {
    setTried(true);
    if (!to || !chosen.length) { who.current?.focus(); return; }
    stop.current = false; setEnd(null); setAt({ moved: 0, total });
    let moved = 0, left = 1, why = "";
    // through the model: workflows, sequences, lists and dashboards show their new owner straight away
    await save(async (b: CrmBackend) => {
      try {
        while (left > 0 && !stop.current) {
          const r = await b.handOver(from, to, chosen.map((o) => o.what));
          moved += r.moved; left = r.left;
          setAt({ moved, total: Math.max(total, moved + left) });
          if (!r.moved && left > 0) { why = `${nf(left)} couldn't be moved.`; break; }
        }
      } catch (e) { why = said(e); }
    });
    const person = crm.member(to)?.name ?? "them";
    if (!why && left <= 0) { toast.success(moved ? `Handed over to ${person}` : "There was nothing left to hand over"); onClose(); return; }
    setEnd(`${moved ? `${nf(moved)} moved to ${person}. ` : ""}${why || `Stopped with ${nf(left)} to go.`} Start again whenever you like: it carries on from here.`);
    setOwned(null); setAt(null); load();
  };
  return (
    <Sheet open onClose={() => { if (running) stop.current = true; onClose(); }} label={`Hand over from ${name}`} title={`Hand over from ${name}`} width={520} initialFocus={who}
      footer={running ? <Button onClick={() => { stop.current = true; }}>Finish later</Button>
        : <><Button onClick={onClose}>{end || (owned && !has.length) ? "Close" : "Cancel"}</Button>{has.length > 0 && <Button variant="primary" disabled={!chosen.length} onClick={() => { void run(); }}>{end ? "Carry on" : "Hand over"}</Button>}</>}>
      <div className="kcx-form">
        {end && <Note tone="warn"><p role="status">{end}</p></Note>}
        {error && <Note tone="error">{error} <button type="button" className="kcx-link" onClick={load}>Try again</button></Note>}
        {!owned && !error && <Skeleton rows={4} />}
        {owned && !has.length && <p className="kcx-body">{end ? "Everything has moved." : `${name} doesn't look after anything in the CRM, so there's nothing to hand over.`}</p>}
        {has.length > 0 && !running && (
          <>
            <Field label="To" error={tried && !to ? "Choose who takes it on." : null}>{(p) => <select {...p} ref={who} className="kfield" value={to} onChange={(e) => setTo(e.target.value)}><option value="">Choose a teammate</option>{team.map((m) => <option key={m.id} value={m.id}>{m.name}{m.id === crm.me.id ? " (you)" : ""}</option>)}</select>}</Field>
            <fieldset className="kcx-field"><legend className="kcx-label">What to hand over</legend>
              {has.map((o) => (
                <Fragment key={o.what}>
                  <Check checked={!skip.has(o.what)} onChange={(on) => setSkip((s) => { const n = new Set(s); if (on) n.delete(o.what); else n.add(o.what); return n; })}>{count(o.count, WORDS[o.what].one, WORDS[o.what].many)}{WORDS[o.what].body && <span className="kcx-choice-body">{WORDS[o.what].body}</span>}</Check>
                  {!!o.places?.length && <Places places={o.places} />}
                </Fragment>
              ))}
            </fieldset>
            <p className="kcx-hint">What {name.split(" ")[0]} wrote stays in their name: notes, comments and history. Whoever takes this on gets one notification.</p>
          </>
        )}
        {running && at && <><Meter label="Handing over" value={at.total ? Math.round((at.moved / at.total) * 100) : 0} showValue /><p className="kcx-hint" role="status">{nf(at.moved)} of {nf(at.total)}. You can finish later: what has moved stays moved.</p></>}
      </div>
    </Sheet>
  );
}

/* ------------------------------------------------------------ people who've already gone */

type Traces = Map<Id, string[]>;
/** Who made or is named on something here without being in the workspace any more, and on what. */
export function traces(crm: Pick<Crm, "members" | "workflows" | "sequences" | "lists" | "dashboards">): Traces {
  const here = new Set(crm.members.map((m) => m.id)), out: Traces = new Map();
  const add = (id: Id | null | undefined, on: string) => { if (id && !here.has(id)) out.set(id, [...(out.get(id) ?? []), on]); };
  for (const x of crm.lists) add(x.createdBy, x.name);
  for (const x of crm.workflows) add(x.createdBy, x.name);
  for (const x of crm.sequences) add(x.createdBy, x.name);
  for (const x of crm.dashboards) add(x.createdBy, x.name);
  return out;
}

/** Who's named in how things are set up without being here any more, and where: a workflow's steps, a starting value, a rule, a view. */
export function namings(crm: Pick<Crm, "members" | "workflows" | "attributes" | "views" | "rules">): Traces {
  const here = new Set(crm.members.map((m) => m.id)), out: Traces = new Map(), people = new Set(crm.attributes.filter((a) => a.type === "user").map((a) => a.id)), holds = (a: Id) => people.has(a);
  const add = (ids: Id[], where: string) => { for (const id of new Set(ids)) if (!here.has(id)) out.set(id, [...(out.get(id) ?? []), where]); };
  const inField = (f: ConfigField, c: Record<string, unknown>): Id[] => {
    const v = c[f.key];
    if (!v) return [];
    if (f.kind === "members") return idsIn(v);
    if (f.kind === "filter") return peopleIn(v as FilterGroup, holds);
    return f.kind === "values" && c.mode !== "remove" ? Object.entries(v as Record<Id, unknown>).flatMap(([a, x]) => (holds(a) ? idsIn(x) : [])) : [];
  };
  const inSteps = (g: WorkflowGraph | null): Id[] => (g ? [...(TRIGGERS[g.trigger.type]?.fields ?? []).flatMap((f) => inField(f, g.trigger.config)), ...Object.values(g.blocks).flatMap((b) => (BLOCKS[b.type]?.fields ?? []).flatMap((f) => inField(f, b.config)))] : []);
  for (const w of crm.workflows) add([...inSteps(w.draft), ...inSteps(w.published)], w.name);
  for (const a of crm.attributes) if (holds(a.id)) add(idsIn(a.defaultValue), a.title);
  for (const r of crm.rules) add([...peopleIn(r.when, holds), ...(holds(r.attributeId) ? idsIn(r.values) : [])], r.name || "a rule");
  for (const v of crm.views) add(peopleIn(v.config.filter, holds), v.name);
  return out;
}

/** For admins: finds what people who've left still look after. */
export function LeftBehind() {
  const crm = useCrm();
  const known = useMemo(() => traces(crm), [crm]), within = useMemo(() => namings(crm), [crm]);
  const [found, setFound] = useState<Map<Id, number> | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<{ id: Id; name: string } | null>(null);
  const look = async () => {
    setBusy(true); setError(null);
    const here = new Set(crm.members.map((m) => m.id)), hits = new Map<Id, number>();
    try {
      const tell = (rows: { values: Record<Id, unknown> }[], users: Id[]) => { for (const r of rows) for (const id of new Set(users.flatMap((a) => { const v = r.values[a]; return Array.isArray(v) ? v as Id[] : typeof v === "string" ? [v] : []; }))) if (!here.has(id)) hits.set(id, (hits.get(id) ?? 0) + 1); };
      const named = crm.attributes.filter((a) => a.type === "user");
      for (const o of crm.objects) { const users = named.filter((a) => a.objectId === o.id).map((a) => a.id); if (users.length) tell(await crm.backend.records(o.id), users); }
      for (const l of crm.lists) { const users = named.filter((a) => a.listId === l.id).map((a) => a.id); if (users.length) tell(await crm.backend.entries(l.id), users); }
      setFound(hits);
    } catch (e) { setError(said(e)); } finally { setBusy(false); }
  };
  const ids = [...new Set([...known.keys(), ...within.keys(), ...(found?.keys() ?? [])])];
  const some = (xs: string[]) => `${xs.slice(0, 2).join(", ")}${xs.length > 2 ? ` and ${nf(xs.length - 2)} more` : ""}`;
  // a mailbox they left connected can't be handed over (it's taken out under Email), but it says who they were
  const label = (id: Id, i: number) => crm.mailboxes.find((m) => m.userId === id)?.address ?? (ids.length > 1 ? `Someone who left (${i + 1})` : "Someone who left");
  return (
    <Block title="People who've left" body="Records, tasks, workflows and lists stay in the name of whoever had them. Pass them to somebody who's here."
      action={<Button size="sm" loading={busy} onClick={() => { void look(); }}>{found ? "Look again" : "Look through records"}</Button>}>
      {error && <Note tone="error">{error}</Note>}
      {ids.length ? (
        <ul className="kcx-plain kcx-table">{ids.map((id, i) => {
          const on = known.get(id) ?? [], at = within.get(id) ?? [], n = found?.get(id) ?? 0;
          return <li key={id} className="kcx-access-row"><span className="kcx-open">{label(id, i)}</span><span>{[on.length ? `Had ${some(on)}` : "", at.length ? `named in ${some(at)}` : "", n ? `named on ${count(n, "record")}` : ""].filter(Boolean).join(", ").replace(/^./, (c) => c.toUpperCase())}</span>
            <Button size="sm" onClick={() => setOpen({ id, name: label(id, i) })}>Hand over</Button></li>;
        })}</ul>
      ) : <p className="kcx-hint" role="status">{found ? "Nothing is in the name of anyone who's left." : "Nothing found in lists, workflows, sequences or dashboards. Records are only looked through when you ask."}</p>}
      {open && <HandOver from={open.id} name={open.name} onClose={() => { setOpen(null); if (found) void look(); }} />}
    </Block>
  );
}
