/* ============================================================
   KANBO CRM — Campaigns: the last step before a lot of people get an
   email. It saves, asks the server who would get it now, and shows how
   many, who, when it's finished, who's left out and why. The button says
   the number, and if that has changed by the time it's pressed, nothing
   goes and it's asked again.
   When the answer to that press gets lost (a closed page, a dropped
   connection), it finds out for certain before it says anything.
   ============================================================ */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { leftOutWords, num, people } from "../../../../supabase/functions/_shared/campaigns/words";
import type { CampaignSetup, CheckAnswer, IsoTime, LeftOut, Problem } from "../../../../supabase/functions/_shared/campaigns/types";
import { useToast } from "../../../components/Toast";
import { CrmError } from "../../data/backend";
import { useCrm, useNow, useWrong } from "../../data/store";
import { DatePicker } from "../../kit";
import { wallClock } from "../../kit/dates";
import { go } from "../../router";
import { errorText } from "../email/lib";
import { Notice } from "../email/parts";
import { Button, Icon, Sheet } from "../email/ui";
import { asRead, brandOf, exactWhen, forWords, fullWhen, goesOn, howLong, ASK_MS, pressKept, QUICK_MS, testKept, markOf, tooSoon, whenKept, whenWords, within, zoneWords } from "./campaignModel";
import type { CampaignDraft } from "./useCampaign";
import { WhenField } from "./WhenField";

/** A number this young is still the number: pressing now doesn't ask for it again. */
const FRESH_MS = 20_000;
/** An order that was sent and not answered may still be on its way: it gets this long before we make sure that it can't arrive. */
const GRACE_MS = 10_000, LOOK_MS = 2_000, RETRY_MS = 5_000, DAY = 86_400_000;
/** The server said no: nothing went (its word for that is CRM_ something, or NOT_READY). Anything else may have gone. */
const refused = (code: string): boolean => code.startsWith("CRM_") || code === "NOT_READY";
const REASONS: LeftOut[] = ["unsubscribed", "never_agreed", "bounced", "complained", "blocked", "moved"];

/* ------------------------------------------------ an answer that never came ------------------------------------------------ */
export type Lost = "no" | "looking" | "cannot" | "not_sent";
/** They pressed Send, and never heard whether it went. Finds out: either it's on its way (the page moves on by itself) or it's a draft that nothing sent earlier can still send. */
export function useLostPress(key: string, draft: CampaignDraft, may: boolean) {
  const { backend } = useCrm();
  const [state, setState] = useState<Lost>(() => (may && pressKept.get(key) ? "looking" : "no")), [press, setPress] = useState(() => pressKept.get(key));
  const d = useRef(draft); d.current = draft;
  const looking = state === "looking" || state === "cannot";
  useEffect(() => {
    if (!looking) return;
    let on = true, timer = 0;
    const again = (ms: number) => { if (on) timer = window.setTimeout(() => void tick(), ms); };
    const tick = async () => {
      window.clearTimeout(timer);
      const waited = Date.now() - (pressKept.get(key)?.at ?? 0);
      try {
        if (waited < GRACE_MS) { await within(QUICK_MS, d.current.look()); setState((s) => (on && s === "cannot" ? "looking" : s)); return again(LOOK_MS); }
        const still = await within(QUICK_MS, d.current.settle());
        pressKept.set(key, null);
        if (on && still) setState("not_sent");
      } catch { if (on) setState("cannot"); again(RETRY_MS); }
    };
    void tick();
    const online = () => void tick();
    window.addEventListener("online", online);
    return () => { on = false; window.clearTimeout(timer); window.removeEventListener("online", online); };
  }, [looking, key, backend]);
  return { state, press, find: useCallback(() => { setPress(pressKept.get(key)); setState("looking"); }, [key]), done: useCallback(() => setState("no"), []) };
}
export type LostPress = ReturnType<typeof useLostPress>;

/** What the page says about it, once the last step has been closed (or the page was). */
export function LostNotice({ lost, tz, onAgain }: { lost: LostPress; tz: string; onAgain(): void }) {
  if (lost.state === "no") return null;
  const p = lost.press, pressed = `You pressed ${p?.sendAt ? "Schedule" : "Send"}${p ? ` ${whenWords(new Date(p.at).toISOString(), tz)}` : ""}`;
  // (a colleague may have taken it back since, so it isn't said why)
  if (lost.state === "not_sent") return <Notice tone="warn" action={<><Button size="sm" onClick={onAgain}>Send…</Button><Button size="sm" variant="ghost" onClick={lost.done}>Close</Button></>}>{pressed}, and it didn’t go. Nobody has been sent anything.</Notice>;
  return <Notice tone="warn">{lost.state === "looking" ? <>{pressed} and no answer came back. Finding out whether it went…</> : CANNOT}</Notice>;
}
const CANNOT = "We can’t reach Kanbo just now, so we can’t say yet whether it went. This page keeps trying. Don’t send it another way meanwhile.";

/* ------------------------------------------------ the last step ------------------------------------------------ */
type Ready = { at: "ready"; check: CheckAnswer; basedOn: IsoTime; asked: number; /** how many it was when they pressed */ before?: number };
type Step = { at: "saving" } | { at: "unsaved" } | { at: "checking" } | { at: "stuck"; why: string; /** not switched on yet: nothing went wrong */ calm?: boolean } | Ready | { at: "sending"; ready: Ready } | { at: "lost"; /** what the server said, if it said anything */ why: string | null };

export interface SendDialogProps {
  id: number; draft: CampaignDraft; setup: CampaignSetup; stopped: string | null; lost: LostPress;
  when: string | null; onWhen(iso: string | null): void;
  onClose(): void; /** it's on its way: when it leaves */ onSent(sendAt: IsoTime): void; /** to where a problem is put right */ onJump(p: Problem): void; onTest(): void;
}
export function SendDialog({ id, draft, setup, stopped, lost, when, onWhen, onClose, onSent, onJump, onTest }: SendDialogProps): JSX.Element {
  const crm = useCrm(), toast = useToast(), { backend } = crm, { tz } = crm.evalCtx(), key = `${crm.me.id}.${id}`;
  const [step, setStep] = useWrong<Step>({ at: "saving" }, "That didn’t work. Try again."), [note, setNote] = useState<string | null>(null), [stopAt, setStopAt] = useState<string | null>(null), [, look] = useState(0);
  useNow(15_000);
  const now = new Date();
  const d = useRef(draft), turn = useRef(0), pressed = useRef(false), open = useRef(true); d.current = draft;
  useEffect(() => { open.current = true; return () => { open.current = false; }; }, []);

  /** Saves, and asks who would get it now. */
  const prepare = useCallback(async (say: string | null = null, /** how many it was when they pressed */ before?: number) => {
    const mine = ++turn.current, still = () => open.current && mine === turn.current;
    setNote(say); setStep({ at: "saving" });
    if (!(await d.current.flush())) { if (still()) setStep({ at: "unsaved" }); return; }
    if (!still()) return;
    setStep({ at: "checking" });
    const basedOn = d.current.stamp();
    try { const check = await within(ASK_MS, backend.mktCheck(id)); if (still()) setStep({ at: "ready", check, basedOn, asked: Date.now(), before: check.count?.get === before ? undefined : before }); }
    catch (e) { if (still()) setStep({ at: "stuck", why: errorText(e, "We couldn’t work out who would get it."), calm: e instanceof CrmError && e.code === "NOT_READY" }); }
  }, [backend, id]);
  useEffect(() => { void prepare(); }, [prepare]);

  const send = async () => {
    if (step.at !== "ready" || pressed.current || !step.check.count) return;
    const shown = step.check.count.get, ready = step;
    if (when && tooSoon(when)) return look((n) => n + 1);      // the time went by since this was drawn: now it says so
    if (navigator.onLine === false) return setNote("You’re offline, so nothing has been sent. Try again when you’re back.");
    pressed.current = true; setNote(null); setStep({ at: "sending", ready });
    /** Whoever has left this page since they pressed still hears that it didn't go. */
    const no = (next: Step, why: string) => { if (open.current) setStep(next); else toast.action(`“${d.current.work.name}” wasn’t sent. ${why}`, "Open it", () => go({ page: "campaigns", id: String(id) })); };
    try {
      if (Date.now() - ready.asked > FRESH_MS) {
        let check: CheckAnswer;
        try { check = await within(ASK_MS, backend.mktCheck(id)); } catch (e) { const why = errorText(e, "We couldn’t check it once more."); return no({ at: "stuck", why }, why); }
        if (check.count?.get !== shown || check.problems.some((p) => p.level === "stop")) return no({ ...ready, check, asked: Date.now(), before: shown }, check.count && check.count.get !== shown ? `The number of people changed just as you pressed: it’s ${num(check.count.get)} now.` : "Something changed just as you pressed.");
      }
      pressKept.set(key, { at: Date.now(), expected: shown, sendAt: when });
      const { sendAt } = await within(ASK_MS, backend.mktSchedule({ id, basedOn: ready.basedOn, sendAt: when, stopAt, expected: shown }));
      pressKept.set(key, null); whenKept.set(key, null);
      onSent(sendAt);
    } catch (e) {
      const code = e instanceof CrmError ? e.code : null;
      if (!code || !refused(code)) {      // it may have gone: find out
        if (open.current) { lost.find(); setStep({ at: "lost", why: code && code !== "OFFLINE" ? errorText(e, "") || null : null }); }
        else toast.action(`No answer came back about “${d.current.work.name}”, so we can’t say yet whether it went.`, "Find out", () => go({ page: "campaigns", id: String(id) }));
        return;
      }
      pressKept.set(key, null);
      // refused because it's on its way already, by a colleague or from another window? Then the page has moved on and says so
      const was = d.current.stamp(), why = errorText(e, "It wasn’t sent."), draftStill = await within(QUICK_MS, d.current.look()).catch(() => true);
      if (!draftStill) return;
      if (code !== "CRM_CONFLICT") return no({ at: "stuck", why }, why);
      if (!open.current) return no(ready, "Something in it changed just as you pressed.");
      await prepare(d.current.stamp() === was ? `${why} Nothing has been sent.` : "Somebody changed this just as you pressed, so nothing has been sent. Look it over again.", shown);
    } finally { pressed.current = false; }
  };
  // closing the page now would leave them wondering: the browser asks first
  const sending = step.at === "sending";
  useEffect(() => {
    if (!sending) return;
    const leaving = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", leaving);
    return () => window.removeEventListener("beforeunload", leaving);
  }, [sending]);

  const ready = step.at === "ready" ? step : step.at === "sending" ? step.ready : null, count = ready?.check.count ?? null;
  const stops = ready?.check.problems.filter((p) => p.level === "stop") ?? [], late = !!when && tooSoon(when, now);
  const can = !!ready && !!count && !stops.length && count.get > 0;
  const title = can ? (when ? "Ready to schedule" : "Ready to send") : ready ? "Not ready yet" : "Send";
  return (
    <Sheet open onClose={() => { if (!sending) onClose(); }} label={title} title={title} width={580}
      footer={<>
        {sending && <span className="kcm-last-wait" role="status">Getting it ready. This can take half a minute.</span>}
        <Button variant="ghost" disabled={sending} onClick={onClose}>{can || (!ready && step.at !== "lost") ? "Not yet" : "Close"}</Button>
        {step.at === "unsaved" && !draft.clash && <Button variant="primary" onClick={() => void prepare()}>Try again</Button>}
        {step.at === "stuck" && <Button variant="primary" onClick={() => void prepare()}>Check again</Button>}
        {step.at === "lost" && lost.state === "not_sent" && <Button variant="primary" onClick={() => { lost.done(); void prepare(); }}>Check it again</Button>}
        {ready && !can && <Button onClick={() => void prepare()}>Check again</Button>}
        {can && <Button variant="primary" icon={when ? "calendar" : "send"} loading={sending} disabled={late} onClick={() => void send()}>{when ? `Schedule for ${exactWhen(when, tz, now)}` : `Send to ${people(count!.get)}`}</Button>}
      </>}>
      <div className="kcm-last" aria-busy={step.at === "saving" || step.at === "checking" || sending || undefined}>
        {note && <Notice tone="warn">{note}</Notice>}
        {(step.at === "saving" || step.at === "checking") && <p className="kcm-wait" role="status">{step.at === "saving" ? "Saving your last changes…" : "Working out who gets it…"}</p>}
        {step.at === "unsaved" && <Notice tone="error">{draft.clash ? `Somebody else changed ${draft.clash.words} while you were here. Choose which one to keep first. Nothing has been sent.` : `Your last changes didn’t save, so nothing has been sent. ${draft.error ?? ""}`}</Notice>}
        {step.at === "stuck" && <Notice tone={step.calm ? "warn" : "error"}>{step.why} Nothing has been sent.</Notice>}
        {step.at === "lost" && (lost.state === "not_sent" ? <Notice tone="warn">It didn’t go. Nobody has been sent anything. {step.why}</Notice> : <p className="kcm-wait" role="status">{lost.state === "cannot" ? CANNOT : "No clear answer came back. Finding out whether it went…"}</p>)}
        {ready && ready.before !== undefined && <Notice tone="warn">{can && count!.get !== ready.before ? <>The number changed while this was open: it was {num(ready.before)}, and it’s <b>{num(count!.get)}</b> now. Nothing has been sent. Press again if that’s right.</> : "Something changed while this was open. Nothing has been sent."}</Notice>}
        {ready && !can && <NotReady stops={stops} nobody={!!count && count.get === 0} taken={count && count.get > count.leftThisMonth ? setup.month.waiting : 0} onJump={onJump} />}
        {can && <Facts {...{ draft, setup, count: count!, check: ready!.check, when, onWhen, stopAt, onStopAt: setStopAt, tz, now, stopped, onJump, onTest, onClose }} tested={testKept.get(key) === markOf(draft.work)} />}
      </div>
    </Sheet>
  );
}

function NotReady({ stops, nobody, taken, onJump }: { stops: Problem[]; nobody: boolean; /** there's no room this month, and this many of its emails are spoken for */ taken: number; onJump(p: Problem): void }) {
  const all: Problem[] = stops.length || !nobody ? stops : [{ level: "stop", part: "to", message: "Nobody would get it. Choose who it’s for." }];
  return (
    <>
      <p className="kcm-say">{all.length === 1 ? "One thing is" : `${num(all.length)} things are`} in the way. Nothing has been sent.</p>
      <Problems list={all} onJump={onJump} />
      {taken > 0 && <p className="kcm-hint">{num(taken)} of this month’s emails are already waiting to go in other campaigns.</p>}
    </>
  );
}
/** What stops it is a thing still to do, as in the checklist: an empty ring. What's only worth a look has a sign. */
export const Mark = ({ level }: { level: Problem["level"] }) => (level === "stop" ? <span className="kcm-mark" aria-hidden="true" /> : <Icon name="alert" size={14} sw={1.75} />);
/** What's wrong or worth a look, each with the way to it. (`here`: the email is beside it already, so only a block is somewhere to go.) */
export function Problems({ list, onJump, here }: { list: Problem[]; onJump(p: Problem): void; here?: boolean }) {
  return <ul className="kcm-problems">{list.map((p, i) => <li key={i} data-level={p.level}><Mark level={p.level} /><span>{p.message}</span>{p.part !== "setup" && p.part !== "when" && (!here || p.blockId) && <Button size="sm" variant="ghost" aria-label={`Show me: ${p.message}`} onClick={() => onJump(p)}>Show me</Button>}</li>)}</ul>;
}

function Facts({ draft, setup, count, check, when, onWhen, stopAt, onStopAt, tz, now, stopped, tested, onJump, onTest, onClose }: {
  draft: CampaignDraft; setup: CampaignSetup; count: NonNullable<CheckAnswer["count"]>; check: CheckAnswer; when: string | null; onWhen(v: string | null): void; stopAt: string | null; onStopAt(v: string | null): void; tz: string; now: Date; stopped: string | null; tested: boolean; onJump(p: Problem): void; onTest(): void; onClose(): void;
}) {
  const w = draft.work, brand = brandOf(setup, w.brandId), start = when ? Date.parse(when) : now.getTime() + 2 * 60_000, days = check.days ?? 1;
  const out = REASONS.filter((r) => count.out[r]), gone = out.reduce((n, r) => n + (count.out[r] ?? 0), 0);
  const usual = new Date(start + Math.max(1, days) * DAY).toISOString(), hour = when ? Number(wallClock(when, tz).time.slice(0, 2)) : 12;
  // (what's already waiting to go in other campaigns has been taken off what's left)
  const waiting = setup.month.waiting, left = count.leftThisMonth - count.get;
  // nobody's go out until then: it leaves after that, or whenever somebody has put it right
  const held = setup.waitUntil ? Date.parse(setup.waitUntil) : 0, on = stopped || held > start ? goesOn(setup, stopped, tz, now) : null, from = Math.max(start, held);
  // told to stop before its last day has come round, or before it can be through
  const short = !!stopAt && Date.parse(stopAt) < from + (days > 1 ? (days - 1) * DAY : (check.minutes ?? 0) * 60_000);
  // (that nothing's going out is said once, at the top, and not again by the server)
  const warns = check.problems.filter((p) => p.level === "warn" && !(on && p.part === "setup"));
  return (
    <>
      <p className="kcm-last-n"><strong>{num(count.get)}</strong> <span>{count.get === 1 ? "person gets" : "people get"} this email</span></p>
      {on && <Notice tone="warn">Nothing is going out just now, so this waits. It leaves by itself {on}.</Notice>}
      <dl className="kcm-facts">
        <Fact name="Subject"><b>{asRead(w.subject, setup.fields) || "No subject"}</b>{w.preview && <span>{asRead(w.preview, setup.fields)}</span>}</Fact>
        <Fact name="From"><b>{brand?.fromName || brand?.name}</b><span>{brand?.fromEmail}{brand?.replyTo && brand.replyTo !== brand.fromEmail ? `. Replies go to ${brand.replyTo}` : ""}</span></Fact>
        <Fact name="To"><b>{forWords(w.audience, setup)}</b>{w.most !== null && <span>{people(w.most)} at most. Whoever opened or clicked most lately comes first.</span>}</Fact>
        <Fact name="Left out">{gone ? <ul>{out.map((r) => <li key={r}>{leftOutWords(r, count.out[r]!)}</li>)}</ul> : <span>Nobody. Everybody it’s for can get it.</span>}</Fact>
        <Fact name="When"><WhenField value={when} onChange={(v) => { onWhen(v); onStopAt(null); }} tz={tz} now={now} /></Fact>
        <Fact name="Finished">{days > 1 ? <>{!stopped && <b>{fullDay(from + (days - 1) * DAY, tz, now)}</b>}<span>It takes {days} days{stopped ? " from when it starts" : ""}: your sending domain has a limit for each day, so that mail services keep trusting it. The most engaged people get it first.</span></>
          : check.minutes === null ? <span>We can’t say yet.</span> : <>{!stopped && <b>{cap(fullWhen(new Date(from + check.minutes * 60_000).toISOString(), tz, now))}</b>}<span>It takes {howLong(check.minutes)} from when it starts.</span></>}
          <StopBy value={stopAt} usual={usual} min={start} onChange={onStopAt} tz={tz} now={now} />{short && <em>That’s before it’s finished, so not everybody gets it.</em>}</Fact>
        <Fact name="This month"><span>{left > 0 ? `${num(left)} more emails can go this month after ${waiting ? `this one and the ${num(waiting)} already waiting to go` : "this one"}.` : "This uses the last of this month’s emails."}</span></Fact>
      </dl>
      {(warns.length > 0 || !tested || draft.rescued || hour < 7 || hour > 21) && (
        <section className="kcm-worth"><h3>Worth a look first</h3>
          {draft.rescued && <ul className="kcm-problems"><li data-level="warn"><Mark level="warn" /><span>Some changes from last time never saved, so they’re not in this.</span><Button size="sm" variant="ghost" onClick={onClose}>Show me</Button></li></ul>}
          <Problems list={[...warns, ...(hour < 7 || hour > 21 ? [{ level: "warn", part: "when", message: `That’s ${wallClock(when!, tz).time}, when most people are asleep. Is it meant?` } as Problem] : [])]} onJump={onJump} />
          {!tested && <ul className="kcm-problems"><li data-level="warn"><Icon name="mail" size={14} sw={1.75} /><span>You haven’t sent a test of it as it is now.</span><Button size="sm" variant="ghost" onClick={onTest}>Send a test</Button></li></ul>}
        </section>
      )}
      <p className="kcm-quiet kcm-small">Times are {zoneWords(tz)}. {when ? "You can change it or take it back until then." : on ? "You can stop it until it leaves." : "For two minutes you can still stop it."}</p>
    </>
  );
}
const Fact = ({ name, children }: { name: string; children: ReactNode }) => <div><dt>{name}</dt><dd>{children}</dd></div>;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const fullDay = (at: number, tz: string, now: Date) => exactWhen(new Date(at).toISOString(), tz, now).split(",")[0]!;

/** What hasn't gone by then never goes: a day after it starts for each day it needs, unless they say. */
function StopBy({ value, usual, min, onChange, tz, now }: { value: string | null; usual: string; min: number; onChange(v: string | null): void; tz: string; now: Date }) {
  const btn = useRef<HTMLButtonElement>(null), [open, setOpen] = useState(false);
  return (
    <span>Anything still waiting at {exactWhen(value ?? usual, tz, now)} isn’t sent.{" "}
      <button ref={btn} type="button" className="kcm-link" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>Change</button>
      {value && <>{" "}<button type="button" className="kcm-link" onClick={() => onChange(null)}>Back to the usual</button></>}
      <DatePicker value={value ?? usual} onChange={(v) => { if (v && Date.parse(v) > min) onChange(v); }} anchorRef={btn} open={open} onClose={() => setOpen(false)} withTime min={wallClock(new Date(min).toISOString(), tz).day} label="Stop sending at" />
    </span>
  );
}
