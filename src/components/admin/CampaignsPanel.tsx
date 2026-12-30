/* ============================================================
   KANBO — /admin › Campaigns (0063): the bulk marketing email some
   customers pay for, from Kanbo's own side. Is everything behind it set
   up, and what to do when it isn't; the address Amazon sends its news
   to; "Try everything"; each workspace with its switch, what its price
   includes, where its month stops, its domains, and campaigns that
   stopped by themselves; and when the every-minute job last ran.
   Closed until somebody opens it, and asks for nothing before that.
   ============================================================ */
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { AdminDomain, AdminState, AdminStatus, AdminWorkspace } from "../../../supabase/functions/_shared/campaigns/types";
import { num, pausedWords, people } from "../../../supabase/functions/_shared/campaigns/words";
import { amount, campaignsState, campaignsStatus, letGoOfDomain, letItGoOn, setCampaigns, setDomainFloor, stopFor, tryCampaigns, waitWords } from "../../lib/campaignsAdmin";
import { isSupabaseConfigured } from "../../lib/supabase";
import { timeAgo } from "../../lib/systemHealth";
import { useToast } from "../Toast";
import { Button, Icon, IconButton, Meter, Pill, Sheet } from "../primitives";
import "./campaignsPanel.css";

const AGAIN_MS = 60_000, LATE_MS = 5 * 60_000, FEW = 6;
const GUIDE = "https://github.com/Danchappell7/Kora/blob/main/DEPLOYMENT.md";
const wordsOf = (e: unknown, otherwise: string) => (e instanceof Error && e.message ? e.message : otherwise);

export function CampaignsPanel() {
  const [open, setOpen] = useState(() => window.location.hash === "#campaigns"), id = useId();
  return (
    <section id="campaigns" className="kcm-s-adm" aria-labelledby={`${id}-t`}>
      <div className="kcm-s-adm-head">
        <span className="kcm-s-adm-icon" aria-hidden="true"><Icon name="megaphone" size={16} /></span>
        <h2 id={`${id}-t`}>Campaigns</h2>
        <Button size="sm" iconRight={open ? undefined : "chevronDown"} aria-expanded={open} aria-controls={`${id}-b`} onClick={() => setOpen(!open)}>{open ? "Close" : "Open"}</Button>
      </div>
      <p className="kcm-s-adm-lede">Marketing email to thousands of people at once, for the customers who pay for it: who has it, how much they may send, and whether everything behind it works.</p>
      <div id={`${id}-b`}>{open && <Inside />}</div>
    </section>
  );
}

/** What a call answered last, and whether it's being asked again. An answer that's on its way is never asked for twice, and an error leaves the last answer standing. */
function useAnswer<T>(ask: () => Promise<T>) {
  const [s, set] = useState<{ data: T | null; error: string | null; busy: boolean; at: number }>({ data: null, error: null, busy: false, at: 0 }), on = useRef(true), going = useRef(false), fn = useRef(ask);
  useEffect(() => { on.current = true; return () => { on.current = false; }; }, []);
  const load = useCallback(async (other?: () => Promise<T>) => {
    if (going.current) return;
    going.current = true; set((x) => ({ ...x, busy: true }));
    try { const data = await (other ?? fn.current)(); if (on.current) set({ data, error: null, busy: false, at: Date.now() }); }
    catch (e) { if (on.current) set((x) => ({ ...x, busy: false, error: wordsOf(e, "That couldn’t be read. Try again in a moment.") })); }
    finally { going.current = false; }
  }, []);
  return { ...s, load };
}

/** The every-minute job, as of the last look: whether it has stopped. This computer's clock may be wrong: as long as the job's own time moves on between two looks, it's running. */
function useJob(state: AdminState | null, at: number): { /** null: not looked at yet */ stopped: boolean | null; justNow: boolean } {
  const tickedAt = state?.tickedAt ?? null, last = useRef({ tickedAt, at }), [ran, setRan] = useState(0);
  useEffect(() => { const was = last.current; if (was.tickedAt && tickedAt !== was.tickedAt && at - was.at < 2.5 * AGAIN_MS) setRan(at); last.current = { tickedAt, at }; }, [tickedAt, at]);
  const old = (tickedAt ? at - Date.parse(tickedAt) : Infinity) > LATE_MS;
  return { stopped: state && old && at - ran > LATE_MS, justNow: old && ran === at };
}

function Inside() {
  const state = useAnswer(campaignsState), status = useAnswer(campaignsStatus), [trying, setTrying] = useState(false), [tried, setTried] = useState(false), job = useJob(state.data === "off" ? null : state.data, state.at);
  const { load } = state, { load: look } = status;
  useEffect(() => {
    void load(); void look();
    const t = window.setInterval(() => { if (document.visibilityState !== "hidden") void load(); }, AGAIN_MS);
    return () => window.clearInterval(t);
  }, [load, look]);
  const again = () => { void load(); if (!status.busy) { setTried(false); void look(); } };
  const tryAll = async () => { setTrying(true); await look(tryCampaigns); setTrying(false); setTried(true); void load(); };

  if (state.data === "off") {
    return (
      <div className="kcm-s-adm-calm" role="status">
        <p><strong>It isn’t set up yet, and nobody can see it.</strong> That’s fine: nothing here is wrong. It starts with its database update, 0063, whose steps are in <Guide>Step 25 of DEPLOYMENT.md</Guide>.</p>
        <Button size="sm" icon="refresh" loading={state.busy} onClick={again}>Check again</Button>
      </div>
    );
  }
  const s = state.data;
  return (
    <div className="kcm-s-adm-body">
      {!isSupabaseConfigured && <p className="kcm-s-adm-dim">Invented, as a demo: nothing here is sent or saved.</p>}
      <SetUp answer={status} stopped={job.stopped} trying={trying} tried={tried && !status.error} onAgain={again} onTry={() => void tryAll()} />
      {s ? <><Clock state={s} at={state.at} job={job} /><Workspaces state={s} reload={() => load()} />{state.error && <Said tone="warn">{state.error} What’s above is from before.</Said>}</>
        : state.error ? <Said tone="warn" action={<Button size="sm" loading={state.busy} onClick={again}>Try again</Button>}>{state.error}</Said>
          : <div className="kcm-s-adm-wait" role="status"><span className="sr-only">Loading</span>{[0, 1, 2].map((i) => <span key={i} className="kskel" aria-hidden="true" />)}</div>}
    </div>
  );
}
function Guide({ children }: { children: ReactNode }) { return <a href={GUIDE} target="_blank" rel="noopener noreferrer">{children}<span className="sr-only"> (opens in a new tab)</span></a>; }
function Said({ tone, action, seen, children }: { tone: "warn" | "info"; action?: ReactNode; /** brought into view: whoever pressed the button may be at the foot of it */ seen?: boolean; children: ReactNode }) {
  const at = useRef<HTMLDivElement>(null);
  useEffect(() => { if (seen) at.current?.scrollIntoView?.({ block: "nearest" }); }, [seen]);
  return <div ref={at} className="kcm-s-adm-said" data-tone={tone} role="status"><Icon name={tone === "warn" ? "alert" : "clock"} size={14} sw={1.75} /><p>{children}</p>{action}</div>;
}

/* ------------------------------ is it all set up ------------------------------ */
function SetUp({ answer, stopped, trying, tried, onAgain, onTry }: { answer: { data: AdminStatus | "off" | null; error: string | null; busy: boolean }; /** the every-minute job: with everything else right, nothing goes out without it, so nothing is called working before it's been looked at */ stopped: boolean | null; trying: boolean; tried: boolean; onAgain(): void; onTry(): void }) {
  // (Canva stands in the same list and is never counted: nothing that's sent needs it)
  const toast = useToast(), { data, error, busy } = answer, canva = data && data !== "off" ? data.canva : undefined, lines = data && data !== "off" ? [...data.lines, ...(stopped ? [{ ok: false, what: "The job that runs every minute", detail: "It isn’t running. What to do is just below." }] : [])] : null, todo = lines?.filter((l) => l.ok === false).length ?? 0;
  const copy = async (text: string) => { try { await navigator.clipboard.writeText(text); toast.success("The address is copied."); } catch { toast.error("It couldn’t be copied. Select it and copy it yourself."); } };
  return (
    <div className="kcm-s-adm-part">
      <div className="kcm-s-adm-line">
        <h3>Is it all set up?</h3>
        {lines && <span role="status">{todo ? <Pill tone="warn" icon="alert">{todo === 1 ? "One thing to do" : `${todo} things to do`}</Pill> : stopped === null ? null : lines.every((l) => l.ok) ? <Pill tone="ok" icon="check">Everything works</Pill> : <Pill tone="neutral">Not all of it tried yet</Pill>}</span>}
        <span className="kcm-s-adm-acts">
          <Button size="sm" icon="refresh" loading={busy && !trying} disabled={busy} onClick={onAgain}>Check again</Button>
          {lines && <Button size="sm" variant="primary" icon="zap" loading={trying} disabled={busy} onClick={onTry}>Try everything</Button>}
        </span>
      </div>
      {trying && <p className="kcm-s-adm-dim" role="status">Sending a few emails to Amazon’s test addresses, and waiting to hear what became of them. It takes up to two minutes.</p>}
      {data === "off" ? <Said tone="warn">Its database is ready, and the part that sends isn’t there yet. Put its two functions in, as <Guide>Step 25 of DEPLOYMENT.md</Guide> says, then check again.</Said>
        : lines ? (
          <ul className="kcm-s-adm-list" aria-busy={busy || undefined}>
            {[...lines, ...(canva ? [canva] : [])].map((l) => (
              <li key={l.what} data-ok={String(l.ok)}>
                <span className="kcm-s-adm-mark" aria-hidden="true"><Icon name={l.ok ? "check" : l.ok === false ? "alert" : "clock"} size={12} sw={2.25} /></span>
                <span><strong>{l.what}<span className="sr-only">: {l.ok ? "done" : l.ok === false ? "to do" : l === canva ? "optional" : "not known yet"}</span></strong>{l.detail && <span>{l.detail}</span>}</span>
              </li>
            ))}
          </ul>
        ) : !error && <div className="kcm-s-adm-wait" role="status"><span className="sr-only">Loading</span>{[0, 1, 2, 3].map((i) => <span key={i} className="kskel" aria-hidden="true" />)}</div>}
      {error && <Said tone="warn">{error}{lines ? " What’s above is from before." : ""}</Said>}
      {tried && lines && !trying && <p className="kcm-s-adm-dim" role="status">{todo ? "Tried just now. What’s marked above still needs you." : lines.every((l) => l.ok) ? "Tried just now, from sending to hearing back, and it all works." : "Not all of it could be tried just now. What’s above says why."}</p>}
      {data && data !== "off" && data.eventsUrl && (
        <div className="kcm-s-adm-copy">
          <label htmlFor="kcm-s-adm-events">Where Amazon sends its news</label>
          <div><input id="kcm-s-adm-events" className="kfield" readOnly value={data.eventsUrl} spellCheck={false} onFocus={(e) => e.currentTarget.select()} /><Button icon="copy" onClick={() => void copy(data.eventsUrl)}>Copy</Button></div>
          <p className="kcm-s-adm-dim">Paste it where Amazon’s form asks for the events address. It’s how we hear about bounces and spam reports, so keep it to yourself.</p>
        </div>
      )}
    </div>
  );
}

/* ------------------------------ the every-minute job ------------------------------ */
function Clock({ state, at, job }: { state: AdminState; at: number; job: ReturnType<typeof useJob> }) {
  const { tickedAt, lastEventAt, waitUntil, waitWhy } = state, waiting = waitUntil && Date.parse(waitUntil) > at;
  return (
    <div className="kcm-s-adm-part">
      <h3>Going out</h3>
      {job.stopped ? <Said tone="warn">{tickedAt ? `The job that runs every minute last ran ${timeAgo(tickedAt, at)}. Nothing goes out by itself until it runs again: in Supabase, open Integrations, then Cron, and turn it off and on.` : <>The job that runs every minute has never run, so nothing goes out by itself. Its own short paste is in <Guide>Step 25 of DEPLOYMENT.md</Guide>.</>}</Said>
        : <p>The job that runs every minute last ran {job.justNow ? "just now" : timeAgo(tickedAt!, at)}.<br />{lastEventAt ? `Amazon last told us about an email ${timeAgo(lastEventAt, at)}.` : "Amazon hasn’t told us about an email yet."}</p>}
      {waiting && <Said tone="info">Nothing goes out until {new Date(waitUntil).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}. {waitWords(waitWhy)}</Said>}
    </div>
  );
}

/* ------------------------------ the workspaces ------------------------------ */
function Workspaces({ state, reload }: { state: AdminState; reload(): Promise<void> }) {
  const [q, setQ] = useState(""), [all, setAll] = useState(false), [open, setOpen] = useState<AdminWorkspace | null>(null), [gone, setGone] = useState<AdminDomain | null>(null);
  const on = state.workspaces.filter((w) => w.enabled && w.workspaceId), left = state.workspaces.filter((w) => !w.workspaceId).flatMap((w) => w.domains), off = state.workspaces.filter((w) => !w.enabled && w.workspaceId);
  const want = q.trim().toLowerCase(), found = off.filter((w) => !want || w.name.toLowerCase().includes(want)), shown = all || want ? found.slice(0, 200) : found.slice(0, FEW);
  return (
    <div className="kcm-s-adm-part">
      <h3>Workspaces that have it</h3>
      {on.length ? <ul className="kcm-s-adm-spaces">{on.map((w) => <Space key={w.workspaceId} w={w} reload={reload} onChange={() => setOpen(w)} />)}</ul> : <p>None yet. Nobody sees Campaigns until you turn it on for them.</p>}
      {left.length > 0 && (
        <>
          <h3>Closed, and still set up at Amazon</h3>
          <p className="kcm-s-adm-dim">Their workspace is gone, and nobody else can use these domains. Delete one under “Identities” in the Amazon SES console, then take it off here.</p>
          <ul className="kcm-s-adm-off">{left.map((d) => <li key={d.id}><span>{d.domain}</span><Button size="sm" variant="ghost" aria-label={`Take ${d.domain} off`} onClick={() => setGone(d)}>Take it off</Button></li>)}</ul>
        </>
      )}
      {off.length > 0 && (
        <>
          <div className="kcm-s-adm-line"><h3>Everybody else</h3>{off.length > FEW && <input className="kfield" data-size="sm" type="search" aria-label="Find a workspace" placeholder="Find a workspace" value={q} onChange={(e) => setQ(e.target.value)} />}</div>
          {shown.length ? <ul className="kcm-s-adm-off">{shown.map((w) => <li key={w.workspaceId}><span>{w.name}{w.sentThisMonth > 0 && <small>{num(w.sentThisMonth)} sent this month</small>}</span><Button size="sm" onClick={() => setOpen(w)} aria-label={`Turn it on for ${w.name}`}>Turn it on</Button></li>)}</ul>
            : <p className="kcm-s-adm-dim">No workspace is called that.</p>}
          {!want && found.length > shown.length && <Button size="sm" variant="ghost" onClick={() => setAll(true)}>Show {num(found.length - shown.length)} more</Button>}
          {all && found.length > 200 && <p className="kcm-s-adm-dim">These are the first 200. Find the others by name.</p>}
        </>
      )}
      {open && <Allow w={open} onClose={() => setOpen(null)} onSaved={reload} />}
      {gone && <Gone d={gone} onClose={() => setGone(null)} onDone={reload} />}
    </div>
  );
}
function Space({ w, reload, onChange }: { w: AdminWorkspace; reload(): Promise<void>; onChange(): void }) {
  const [go, setGo] = useState<AdminWorkspace["paused"][number] | null>(null), full = w.sentThisMonth >= w.stopsAt, over = w.sentThisMonth - w.allowance;
  return (
    <li>
      <div className="kcm-s-adm-line"><h4>{w.name}</h4><span className="kcm-s-adm-dim">{people(w.contacts)}</span><span className="kcm-s-adm-acts"><Button size="sm" aria-label={`Change ${w.name}`} onClick={onChange}>Change</Button></span></div>
      <Meter value={w.sentThisMonth} max={Math.max(w.stopsAt, 1)} marker={w.stopsAt > w.allowance ? w.allowance : undefined} height={6} tone={full ? "signal" : over > 0 ? "warn" : "accent"} label={`${w.name}, sent this month: ${num(w.sentThisMonth)} of the ${num(w.stopsAt)} it stops at`} />
      <p>{num(w.sentThisMonth)} of {num(w.allowance)} sent this month{over > 0 ? `, ${num(over)} over what’s included` : ""}. {full ? <strong>It has stopped at {num(w.stopsAt)}.</strong> : `It stops at ${num(w.stopsAt)}.`}</p>
      {w.domains.length > 0 ? <ul className="kcm-s-adm-off">{w.domains.map((d) => <Domain key={d.id} d={d} reload={reload} />)}</ul> : <p className="kcm-s-adm-dim">No sending domain yet: an owner or admin there adds it, under Campaigns › Settings.</p>}
      {w.paused.map((p) => {
        const said = pausedWords(p.why, { totals: null, expected: null, letGo: p.letGo });
        return (
          <div key={p.id} className="kcm-s-adm-said" data-tone="warn"><Icon name="alert" size={14} sw={1.75} />
            <p><strong>“{p.name}” stopped by itself.</strong> {said.title}. {p.sent ? `${num(p.sent)} of ${people(p.people)} had it by then.` : `It’s for ${people(p.people)}.`}{p.letGo === 1 ? " Somebody there let it go on once already." : ""}</p>
            <Button size="sm" onClick={() => setGo(p)}>Let it go on</Button></div>
        );
      })}
      {go && <GoOn p={go} onClose={() => setGo(null)} onDone={reload} />}
    </li>
  );
}
function Domain({ d, reload }: { d: AdminDomain; reload(): Promise<void> }) {
  const [edit, setEdit] = useState(false), [text, setText] = useState(""), [busy, setBusy] = useState(false), [bad, setBad] = useState<string | null>(null), id = useId(), way = useRef<HTMLButtonElement>(null), was = useRef(edit);
  useEffect(() => { if (was.current && !edit) way.current?.focus(); was.current = edit; }, [edit]);       // saved or left, the keyboard goes back to where it was
  const save = async () => {
    const n = amount(text);
    if (n === null) { setBad("Write a whole number, like 5,000."); return; }
    setBusy(true); setBad(null);
    try { await setDomainFloor(d.id, n); await reload(); setEdit(false); } catch (e) { setBad(wordsOf(e, "It wasn’t saved. Try again.")); } finally { setBusy(false); }
  };
  return (
    <li>
      <span>{d.domain}<small>{d.state === "ready" ? `${num(d.sentToday)} of ${num(d.limitToday)} sent today` : d.state === "waiting" ? "Waiting for its DNS records" : "One of its DNS records has gone or changed"}</small></span>
      {edit ? (
        <form className="kcm-s-adm-floor" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <label htmlFor={id}>It may always send, in a day</label>
          <div><input id={id} className="kfield" data-size="sm" inputMode="numeric" autoFocus maxLength={12} value={text} aria-invalid={!!bad || undefined} aria-describedby={`${id}-h`} onChange={(e) => { setText(e.target.value); setBad(null); }} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setEdit(false); } }} />
            <Button size="sm" type="submit" loading={busy}>Save</Button><IconButton size="sm" icon="x" label="Leave it as it was" onClick={() => setEdit(false)} /></div>
          <p id={`${id}-h`} className="kcm-s-adm-dim" role={bad ? "alert" : undefined} data-bad={bad ? "" : undefined}>{bad ?? "The limit grows by itself on every good day. Only raise this when the domain has already sent that much from somewhere else."}</p>
        </form>
      ) : <Button ref={way} size="sm" variant="ghost" aria-label={`Daily limit for ${d.domain}`} onClick={() => { setText(num(d.floor)); setBad(null); setEdit(true); }}>Daily limit</Button>}
    </li>
  );
}

/** What its price includes and where its month stops; and off again. */
function Allow({ w, onClose, onSaved }: { w: AdminWorkspace; onClose(): void; onSaved(): Promise<void> }) {
  const toast = useToast(), id = useId(), first = useRef<HTMLInputElement>(null);
  const [much, setMuch] = useState(w.allowance ? num(w.allowance) : ""), [stop, setStop] = useState(w.stopsAt ? num(w.stopsAt) : ""), [own, setOwn] = useState(!!w.stopsAt), [bad, setBad] = useState<{ at: "much" | "stop" | "all"; says: string } | null>(null), [busy, setBusy] = useState<"on" | "off" | null>(null), [sure, setSure] = useState(false);
  const n = amount(much), end = amount(stop);
  const save = async (enabled: boolean) => {
    if (busy) return;
    if (enabled) {
      if (!n) return setBad({ at: "much", says: "Write how many emails a month the price includes, like 50,000." });
      if (!end) return setBad({ at: "stop", says: "Write where the month stops, like 60,000. Anything over what’s included is on your Amazon bill." });
      if (end < n) return setBad({ at: "stop", says: "It can’t stop before what the price includes." });
    }
    setBusy(enabled ? "on" : "off"); setBad(null);
    try {
      // off is only off: what's half typed above isn't saved with it, and can't be a reason to refuse it
      await setCampaigns(w.workspaceId!, enabled ? { enabled, allowance: n!, stopsAt: end! } : { enabled, allowance: w.allowance, stopsAt: w.stopsAt });
      toast.success(!enabled ? `Campaigns is off for ${w.name}.` : w.enabled ? "Saved." : `Campaigns is on for ${w.name}.`);
      await onSaved(); onClose();
    } catch (e) { setBad({ at: "all", says: wordsOf(e, "It wasn’t saved. Try again.") }); setBusy(null); }
  };
  const field = (at: "much" | "stop", label: string, value: string, put: (v: string) => void, hint: ReactNode) => (
    <div className="kcm-s-adm-field">
      <label htmlFor={`${id}-${at}`}>{label}</label>
      <input ref={at === "much" ? first : undefined} id={`${id}-${at}`} className="kfield" inputMode="numeric" autoComplete="off" maxLength={12} value={value} aria-invalid={bad?.at === at || undefined} aria-describedby={`${id}-${at}-h`} onChange={(e) => { put(e.target.value); setBad(null); }} onBlur={() => { const v = amount(value); if (v !== null) put(num(v)); }} />
      <p id={`${id}-${at}-h`} role={bad?.at === at ? "alert" : undefined} data-bad={bad?.at === at ? "" : undefined}>{bad?.at === at ? bad.says : hint}</p>
    </div>
  );
  return (
    <Sheet open onClose={busy ? () => {} : onClose} label={`Campaigns for ${w.name}`} title={sure ? `Turn it off for ${w.name}?` : w.enabled ? `Campaigns for ${w.name}` : `Turn on Campaigns for ${w.name}`} width={480} initialFocus={first}
      footer={sure ? <><Button onClick={() => setSure(false)} disabled={!!busy}>Go back</Button><Button variant="danger" loading={busy === "off"} onClick={() => void save(false)}>Turn it off</Button></>
        : <>{w.enabled && <span className="kcm-s-adm-left"><Button variant="ghost" onClick={() => { setBad(null); setSure(true); }}>Turn it off</Button></span>}<Button onClick={onClose} disabled={!!busy}>Cancel</Button><Button variant="primary" loading={busy === "on"} onClick={() => void save(true)}>{w.enabled ? "Save" : "Turn it on"}</Button></>}>
      <form className="kcm-s-adm-form" onSubmit={(e) => { e.preventDefault(); if (!sure) void save(true); }}>
        {bad?.at === "all" && <Said tone="warn" seen>{bad.says}</Said>}
        {sure ? <p>Nobody at {w.name} can open Campaigns any more, and nothing goes out, not even what’s on its way or scheduled. Their people, campaigns and results stay, and the links in what they’ve sent go on working, Unsubscribe too. You can turn it back on.</p> : (
          <>
            {field("much", "Emails a month the price includes", much, (v) => { setMuch(v); const m = amount(v); if (!own) setStop(m ? num(stopFor(m)) : ""); }, "An email to 10,000 people is 10,000 emails.")}
            {field("stop", "Where the month stops", stop, (v) => { setOwn(true); setStop(v); }, "Nothing more goes out after that until the next month, so a mistake can’t run up a bill.")}
            {!w.enabled && <p>Their owners and admins see Campaigns in the CRM straight away. Before the first one can go out they add a sending domain and a brand.</p>}
          </>
        )}
      </form>
    </Sheet>
  );
}
/** A domain left behind by a workspace that has closed. Off this list and still at Amazon, nobody could use it and nothing here would say why: so it asks. */
function Gone({ d, onClose, onDone }: { d: AdminDomain; onClose(): void; onDone(): Promise<void> }) {
  const toast = useToast(), [busy, setBusy] = useState(false), [bad, setBad] = useState<string | null>(null);
  const go = async () => { setBusy(true); setBad(null); try { await letGoOfDomain(d.id); toast.success(`${d.domain} is off the list.`); await onDone(); onClose(); } catch (e) { setBad(wordsOf(e, "It’s still on the list. Try again.")); setBusy(false); } };
  return (
    <Sheet open onClose={busy ? () => {} : onClose} label={`Is ${d.domain} deleted at Amazon?`} title="Is it deleted at Amazon?" width={480} footer={<><Button onClick={onClose} disabled={busy}>Not yet</Button><Button variant="primary" loading={busy} onClick={() => void go()}>Yes, take it off</Button></>}>
      <div className="kcm-s-adm-form">
        {bad && <Said tone="warn" seen>{bad}</Said>}
        <p>Only take <strong>{d.domain}</strong> off once it’s gone from “Identities” in the Amazon SES console. After that, anybody whose domain it is can set it up with Kanbo again. If it’s still there, they can’t, and this list won’t show why any more.</p>
      </div>
    </Sheet>
  );
}
/** The last word on a campaign that stopped, so it asks. After bounces or spam reports nothing stops it for those again; after anything else they still do. */
function GoOn({ p, onClose, onDone }: { p: AdminWorkspace["paused"][number]; onClose(): void; onDone(): Promise<void> }) {
  const toast = useToast(), [busy, setBusy] = useState(false), [bad, setBad] = useState<string | null>(null), left = Math.max(0, p.people - p.sent), last = p.letGo > 1 || ["BOUNCES", "REFUSED", "COMPLAINTS"].includes(p.why), said = pausedWords(p.why, { totals: null, expected: null, letGo: p.letGo });
  const go = async () => { setBusy(true); setBad(null); try { await letItGoOn(p.id); toast.success(`“${p.name}” goes on.`); await onDone(); onClose(); } catch (e) { setBad(wordsOf(e, "It didn’t go on. Try again.")); setBusy(false); } };
  return (
    <Sheet open onClose={busy ? () => {} : onClose} label={`Let “${p.name}” go on?`} title="Let it go on?" width={480} footer={<><Button onClick={onClose} disabled={busy}>Cancel</Button><Button variant="danger" loading={busy} onClick={() => void go()}>Let it go on</Button></>}>
      <div className="kcm-s-adm-form">
        {bad && <Said tone="warn" seen>{bad}</Said>}
        <p><strong>{said.title}.</strong> {said.body}</p>
        <p>It goes to {p.sent ? `the other ${people(left)}` : "everybody who hasn’t had it yet"}{last ? ", and it doesn’t stop by itself for bounces or spam reports again. If those go on, Amazon can stop every customer’s email, so only" : ". It still stops by itself if too many bounce or report it as spam. Only"} do it when you know what was wrong and that it’s put right.</p>
      </div>
    </Sheet>
  );
}
