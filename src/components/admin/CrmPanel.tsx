/* ============================================================
   KANBO — /admin › CRM (0069). The CRM is the paid part of Kanbo: one
   switch says whether every team has it or only the ones you choose, and
   below it is each team, those who asked first. The database does the
   closing; nothing here is deleted or charged. Nothing shows until 0069
   has run.
   ============================================================ */
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { dayWords } from "../../lib/crmPlan";
import { reportError } from "../../lib/monitoring";
import { notYet } from "../../lib/newPeople";
import { supabase } from "../../lib/supabase";
import { Button, Icon, Pill, Segmented } from "../primitives";
import "./newPeoplePanel.css";
import "./crmPanel.css";

type State = "on" | "trial" | "off";
interface Team { id: string; name: string; owner: string | null; people: number; records: number; /** none: nobody has decided about it yet */ state: State | "none"; until: string | null; note: string | null; asked: string | null; /** asked, and nothing decided since */ waiting?: boolean; asked_by: string | null; words: string | null }
interface Crm { paid: boolean; /** it has been on, now or before */ before: boolean; /** the lock is really in place */ holds: boolean; /** 500 at most, of so many */ teams: Team[]; total: number }
/** The teams with these words in their name, where not all of them are here. */
interface Found { words: string; teams: Team[]; total: number; failed?: boolean }
const missing = (e: { code?: string; message?: string }) => ["42883", "PGRST202"].includes(e.code ?? "") || /could not find/i.test(e.message ?? "");
const count = (n: number, one: string, many: string) => `${n === 0 ? "no" : n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;
const day = (ahead = 0) => new Date(Date.now() + ahead * 86_400_000).toISOString().slice(0, 10);
const SHORT = 20, TRIAL_DAYS = 14, TYPING_MS = 300;
const many = (n: number) => n.toLocaleString("en-GB");
const waits = (t: Team) => t.waiting ?? (!!t.asked && t.state === "none");
/** What was pressed and is on its way: for a team, or (`state`) for the switch. */
interface Choice { state: State; until: string | null }
const SWITCH = "the switch";

export function CrmPanel() {
  const [crm, setCrm] = useState<Crm | null>(null);
  const [state, setState] = useState<"loading" | "off" | "failed" | "ready">("loading");
  const [saving, setSaving] = useState<Readonly<Record<string, Choice>>>({});
  // how each thing that was pressed went, one line each
  const [told, setTold] = useState<Readonly<Record<string, { ok: boolean; says: string }>>>({});
  const [all, setAll] = useState(false);
  const id = useId(), paid = useRef(false);
  const [words, setWords] = useState(""), [found, setFound] = useState<Found | null>(null);
  const part = words.trim().toLowerCase(), more = !!crm && crm.teams.length < crm.total, wanted = useRef("");
  wanted.current = more ? part : "";
  const look = useCallback(async () => {
    const q = wanted.current;
    if (!q || !supabase) return;
    const { data, error: e } = await supabase.rpc("admin_crm", { p_find: q });
    if (q !== wanted.current) return;
    if (e) reportError(e, { op: "admin_crm" });
    setFound({ words: q, teams: e ? [] : (data as Crm).teams, total: e ? 0 : (data as Crm).total, failed: !!e });
  }, []);
  const load = useCallback(async () => {
    if (!supabase) { setState("off"); return; }
    const { data, error: e } = await supabase.rpc("admin_crm");
    if (e) { if (!missing(e)) reportError(e, { op: "admin_crm" }); setState(missing(e) ? "off" : "failed"); return; }
    setCrm(data as Crm); paid.current = (data as Crm).paid; setState("ready");
    await look();
  }, [look]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!part || !more) return;
    const timer = window.setTimeout(() => void look(), TYPING_MS);
    return () => window.clearTimeout(timer);
  }, [part, more, look]);

  // everything that's pressed is done, one after the other, in the order it was pressed
  const line = useRef(Promise.resolve()), going = useRef(0), shown = useRef(new Set<string>()), drawn = useRef(new Map<string, Team>());
  const doing = (what: string, choice: Choice, fn: string, args: object, done: () => string, who = "") => {
    if (!going.current++) setTold({});
    setSaving((s) => ({ ...s, [what]: choice }));
    const say = (ok: boolean, says: string) => setTold((t) => ({ ...t, [what]: { ok, says } }));
    line.current = line.current.then(async () => {
      try {
        const { error: e } = await supabase!.rpc(fn, args);
        if (e) throw e;
        await load(); say(true, done());
      } catch (e) {
        const own = notYet(e);      // (the database's own sentence: what's shown here isn't how it is any more)
        if (own) await load(); else reportError(e, { op: fn });
        say(false, `${who && `${who}: `}${own ?? "That didn’t work. Try again in a moment."}`);
      }
      going.current--;
      setSaving((s) => { if (s[what] !== choice) return s; const { [what]: _done, ...rest } = s; return rest; });
    });
  };
  const pay = (on: boolean) => doing(SWITCH, { state: on ? "on" : "off", until: null }, "admin_crm_paid", { p_on: on }, () =>
    on ? "Only the teams you choose have the CRM now. Teams that were using it keep it, unless you’ve chosen otherwise." : "Every team has the CRM again. What you chose for each is kept for the next time.");
  const choose = (t: Team, to: State, until: string | null, note: string | null) => doing(t.id, { state: to, until }, "admin_crm_team", { p_ws: t.id, p_state: to, p_until: until, p_note: note }, () =>
    !paid.current ? `Noted for ${t.name}: ${to === "trial" ? `a trial until ${dayWords(until)}` : to}. Every team still has the CRM until you turn the switch.`
      : to === "on" ? `${t.name} has the CRM.` : to === "trial" ? `${t.name} has the CRM until ${dayWords(until)}.` : `${t.name} doesn’t have the CRM now. Everything in it is kept.`, t.name);

  if (state === "loading" || state === "off") return null;
  const teams = crm?.teams ?? [], total = crm?.total ?? 0, asked = teams.filter(waits).length, chosen = crm && (saving[SWITCH] ? saving[SWITCH].state === "on" : crm.paid);
  const answer = more && found?.words === part ? found : null;
  // (a row that has been shown stays, wherever the list has it after a change, and out of sight while another is looked for: somebody may be writing in it)
  const rows = part ? answer?.teams ?? teams.filter((t) => t.name.toLowerCase().includes(part)) : teams.filter((t, i) => all || i < SHORT || shown.current.has(t.id));
  if (!part) rows.forEach((t) => shown.current.add(t.id));
  for (const t of [...teams, ...rows]) if (drawn.current.has(t.id) || rows.includes(t)) drawn.current.set(t.id, t);
  const aside = [...drawn.current.values()].filter((t) => !rows.some((r) => r.id === t.id) && (more || teams.includes(t)));
  const lines = (ok: boolean) => Object.entries(told).filter(([, t]) => t.ok === ok).map(([what, t]) => <p key={what} className={ok ? "kdoor-p" : "kdoor-err"}>{t.says}</p>);
  return (
    <section id="crm-teams" className="glass kdoor" aria-labelledby={`${id}-t`}>
      <div className="kdoor-head">
        <Icon name="briefcase" size={16} />
        <h2 id={`${id}-t`}>CRM</h2>
        {asked > 0 && <Pill tone="accent">{asked.toLocaleString("en-GB")} asked for it</Pill>}
      </div>
      {state === "failed" && <p className="kdoor-p" role="alert">Couldn’t load this. <Button size="sm" onClick={() => void load()}>Try again</Button></p>}
      {crm && (
        <>
          <Segmented ariaLabel="Who has the CRM" value={chosen ? "chosen" : "every"} options={[{ value: "every", label: "Every team has it" }, { value: "chosen", label: "Only the teams I choose" }]}
            onChange={(v) => { if ((v === "chosen") !== chosen) pay(v === "chosen"); }} />{saving[SWITCH] && <span className="kcrmt-saving">Saving…</span>}
          <p className="kdoor-p kdoor-quiet">{crm.paid
            ? "A team you haven’t opened it for sees a page where its owner or an admin can ask. Kanbo doesn’t write to them when you open or close it, so tell them yourself."
            : `Turn it into the paid part and only the teams you choose below have it. ${crm.before ? "It has been on before, so besides the teams you chose only those with records in their CRM by then, or with Campaigns, keep it." : "Teams that have a CRM by then keep it, until you say otherwise."}`}</p>
          {crm.paid && !crm.holds && <p className="kdoor-err" role="alert">The database isn’t holding teams to this: a closed team could still use its CRM. Paste Step 31 again, from DEPLOYMENT.md.</p>}
        </>
      )}
      <div role="status">{lines(true)}</div>
      {lines(false).length > 0 && <div role="alert">{lines(false)}</div>}
      {total > SHORT && <input type="search" className="kcrmt-in kcrmt-find" aria-label="Find a team by its name" placeholder="Find a team" value={words} onChange={(e) => setWords(e.target.value)} />}
      {teams.length > 0 && (
        <ul className="kdoor-list" aria-label="Teams">
          {[...rows, ...aside].map((t, i) => <Row key={t.id} team={t} aside={i >= rows.length} saving={saving[t.id]} onChoose={(to, until, note) => choose(t, to, until, note)} />)}
        </ul>
      )}
      {!part && rows.length < teams.length && <Button size="sm" onClick={() => setAll(true)}>{more ? `Show the first ${many(teams.length)} of ${many(total)} teams` : `Show all ${many(total)} teams`}</Button>}
      <div aria-live="polite">
        {!part && all && more && <p className="kdoor-p kdoor-quiet">These are the first {many(teams.length)} of {many(total)} teams. Find any other by its name, above.</p>}
        {part && (answer?.failed ? <p className="kdoor-p">That didn’t work. Try again in a moment. <Button size="sm" onClick={() => void look()}>Try again</Button></p>
          : more && !answer ? <p className="kdoor-p kdoor-quiet">Looking…</p>
          : !rows.length ? <p className="kdoor-p">No team has “{words.trim()}” in its name.</p>
          : answer && answer.total > rows.length && <p className="kdoor-p kdoor-quiet">These are the first {many(rows.length)} of {many(answer.total)} teams with “{words.trim()}” in the name. Write more of it to find the others.</p>)}
      </div>
    </section>
  );
}

function Row({ team: t, aside, saving, onChoose }: { team: Team; /** another is being looked for */ aside: boolean; saving: Choice | undefined; onChoose(to: State, until: string | null, note: string | null): void }) {
  const id = useId();
  const state = saving?.state ?? t.state, last = saving ? saving.until : t.until;
  const [note, setNote] = useState(t.note ?? "");
  // what's being written stays, whatever the list brings; a field nobody has touched shows what's saved
  const was = useRef(note);
  useEffect(() => { const before = was.current.trim(); was.current = t.note ?? ""; setNote((n) => (n.trim() === before ? t.note ?? "" : n)); }, [t.note]);
  // the last day of a trial, while it's being chosen
  const [picked, setPicked] = useState<string | null>(null);
  useEffect(() => setPicked((p) => (p === t.until ? null : p)), [t.state, t.until]);
  const trial = picked !== null || state === "trial", until = picked ?? last ?? "", today = day(), ended = t.state === "trial" && !!t.until && t.until < today;
  const moved = picked !== null && (state !== "trial" || picked !== last), changed = note.trim() !== (t.note ?? "") || moved, good = !trial || until >= today;
  const words = note.trim() || (t.note ? "" : null);
  const save = (e: FormEvent) => { e.preventDefault(); if (changed && good && !saving) onChoose(trial ? "trial" : state as State, trial ? until : null, words); };
  return (
    <li hidden={aside} aria-busy={!!saving || undefined}>
      <div className="kdoor-who">
        <b>{t.name}</b>
        <span>{[t.owner, count(t.people, "person", "people"), count(t.records, "record", "records")].filter(Boolean).join(" · ")}</span>
        {t.asked && <p className="kcrmt-asked">Asked on {dayWords(t.asked)}{t.asked_by ? ` by ${t.asked_by}` : ""}{t.words ? <>: <q>{t.words}</q></> : "."}</p>}
        {ended && <p className="kcrmt-asked">Trial ended on {dayWords(t.until)}.</p>}
      </div>
      {saving && <span className="kcrmt-saving">Saving…</span>}
      <Segmented<string> ariaLabel={`The CRM for ${t.name}`} value={trial ? "trial" : state} options={[{ value: "on", label: "On" }, { value: "trial", label: "Trial" }, { value: "off", label: "Off" }]}
        onChange={(v) => { if (v === "trial") { if (!trial) setPicked(day(TRIAL_DAYS)); return; } setPicked(null); if (v !== state) onChoose(v as State, null, words); }} />
      {(trial || state !== "none") && (
        <form className="kcrmt-more" onSubmit={save}>
          {trial && <label>Last day <input type="date" className="kcrmt-in" value={until} min={today} required onChange={(e) => setPicked(e.target.value)} aria-describedby={good ? undefined : `${id}-d`} aria-invalid={!good || undefined} /></label>}
          <label className="kcrmt-note">Note <input className="kcrmt-in" value={note} maxLength={500} placeholder="Only you see this" onChange={(e) => setNote(e.target.value)} /></label>
          {changed && <Button size="sm" type="submit" variant="primary" disabled={!good} loading={!!saving}>Save</Button>}
          {!good && <span id={`${id}-d`} className="kdoor-quiet">Choose today or a later day.</span>}
        </form>
      )}
    </li>
  );
}
