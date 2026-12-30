/* ============================================================
   KANBO CRM — Campaigns: one that has been let go: leaving in a minute,
   waiting for its day, going out, stopped (why, what to do, who can), or
   stopped for good. It says plainly what has happened to whom, and the
   way to stop it is never more than one press away.
   ============================================================ */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Brand, Campaign, CampaignSetup, CampaignStatus, LeftOut } from "../../../../supabase/functions/_shared/campaigns/types";
import { leftOutWords, num, pausedWords, people } from "../../../../supabase/functions/_shared/campaigns/words";
import { useToast } from "../../../components/Toast";
import { isKanboAdmin } from "../../access";
import { CrmError } from "../../data/backend";
import { useCrm, useNow } from "../../data/store";
import { useConfirm } from "../../kit";
import { go } from "../../router";
import { leaveForKanbo } from "../../shell/leave";
import { errorText } from "../email/lib";
import { Button, Icon, Meter } from "../email/ui";
import { asRead, brandOf, clockWords, contentOf, exactWhen, forWords, fullWhen, goesOn, hadIt, howLong, maySend, QUICK_MS, whenKept, whenWords, whoSends, within, zoneWords } from "./campaignModel";
import { EmailPreview } from "./Preview";
import { useCampaignActions } from "./useCampaignActions";

const REASONS: LeftOut[] = ["unsubscribed", "never_agreed", "bounced", "complained", "blocked", "moved"];
/** the two minutes in which "Stop it" is all that matters */
const LEAVING_MS = 150_000;
const PUMP_MS = 5_000, WAIT_MS = 30_000, SLOW_MS = 10_000, RETRY_MS = 1_500;
/** what each of them comes to when it has worked */
const DONE: Record<"draft" | "pause" | "go" | "cancel", CampaignStatus[]> = { draft: ["draft"], pause: ["paused"], go: ["sending", "scheduled"], cancel: ["cancelled"] };

/** Looks again by itself: often while it's leaving or going out (and helps the every-minute job along), now and then while it waits. Never behind another tab. */
function useWatch(c: Campaign, load: () => Promise<void>) {
  const { backend } = useCrm(), leaves = c.status === "scheduled" && c.sendAt ? Date.parse(c.sendAt) : null;
  // (each second only while each second counts)
  const now = useNow(leaves !== null && leaves - Date.now() < LEAVING_MS + SLOW_MS ? 1_000 : SLOW_MS), left = leaves === null ? Infinity : leaves - now.getTime();
  const busy = c.status === "sending" || (c.status === "scheduled" && left < 3_000), waits = c.status === "scheduled" || c.status === "paused";
  useEffect(() => {
    if (!busy && !waits) return;
    let on = true, timer = 0;
    const next = () => { if (on) timer = window.setTimeout(() => void tick(), busy ? PUMP_MS : WAIT_MS); };
    const tick = async () => {
      window.clearTimeout(timer);
      if (document.visibilityState !== "hidden") { if (busy) await within(QUICK_MS, backend.mktPump()).catch(() => { /* the job does it, a little later */ }); if (on) await load(); }
      next();
    };
    if (busy) void tick(); else next();
    const back = () => { if (document.visibilityState !== "hidden") void tick(); };
    document.addEventListener("visibilitychange", back);
    return () => { on = false; window.clearTimeout(timer); document.removeEventListener("visibilitychange", back); };
  }, [busy, waits, backend, load]);
  return { now, left };
}

/** Minutes to go, from what this page has seen of it: a night spent paused or waiting isn't part of how fast it goes. */
function useGap(c: Campaign, done: number, waiting: boolean): number | null {
  const first = useRef<{ at: number; done: number } | null>(null), going = c.status === "sending" && !waiting;
  if (!going) first.current = null; else if (!first.current) first.current = { at: Date.now(), done };
  const f = first.current, went = f ? done - f.done : 0, took = f ? Date.now() - f.at : 0;
  if (!f || !c.totals || went < 50 || took < 15_000) return null;
  const minutes = ((took / went) * (c.totals.people - done)) / 60_000;
  return minutes >= 1 ? minutes : null;
}

export interface CampaignProgressProps { c: Campaign; setup: CampaignSetup; /** nobody's go out: useSetup's useStopped */ stopped: string | null; stale: string | null; load(): Promise<void>; /** read it again, and the page's numbers with it */ onChanged(status: CampaignStatus): Promise<void> }
export function CampaignProgress({ c, setup, stopped, stale, load, onChanged }: CampaignProgressProps): JSX.Element {
  const crm = useCrm(), toast = useToast(), confirm = useConfirm(), { tz } = crm.evalCtx(), { now, left } = useWatch(c, load);
  const may = maySend(setup), t = c.totals, brand = brandOf(setup, c.brandId), who = whoSends(crm, setup);
  /** how many have had it (or may have): none, and it can still be a draft again */
  const got = hadIt(c), started = got > 0;
  /** it was only to go out until a time that's gone, so it can't carry on */
  const over = !!c.stopAt && Date.parse(c.stopAt) <= now.getTime();
  const [busy, setBusy] = useState<string | null>(null);
  const email = useMemo(() => contentOf(c), [c.subject, c.preview, c.design, c.html]); // eslint-disable-line react-hooks/exhaustive-deps
  const run = useCallback(async (act: "draft" | "pause" | "go" | "cancel", said: string) => {
    setBusy(act);
    try {
      for (let tries = 0; ; tries++) {
        let is: CampaignStatus | null = null, why: unknown = null;
        try { is = await within(QUICK_MS, crm.backend.mktStop(c.id, act)); } catch (e) { why = e; }
        // no answer isn't a no, and "it's a draft already" is what was wanted: look at how it is before saying anything
        if (!is) { const there = await within(QUICK_MS, crm.backend.mktCampaign(c.id)).catch(() => null); if (there && DONE[act].includes(there.status)) is = there.status; }
        if (is) { await onChanged(is); toast.success(said); return; }
        const lost = why instanceof CrmError && (why.code === "OFFLINE" || why.code === "UNKNOWN");
        if (lost && tries < 2) { await new Promise((r) => window.setTimeout(r, RETRY_MS)); continue; }      // whoever presses Stop may have a minute, and shouldn't have to press it again
        toast.error(lost ? `We can’t reach Kanbo, so it may not ${act === "go" ? "be going again" : "have stopped"}. Try again in a moment.` : errorText(why, "That didn’t work. Try again."));
        return await load();
      }
    } finally { setBusy(null); }
  }, [crm.backend, c.id, onChanged, load, toast]);

  /* ---------- what can be done ---------- */
  const back = async (ask: boolean) => {
    if (ask && !(await confirm({ title: "Take it back to change it?", body: `It becomes a draft again, and won’t go out ${c.sendAt && Date.parse(c.sendAt) > now.getTime() ? whenWords(c.sendAt, tz, now) : "by itself"} unless you send it again.`, action: "Take it back" }))) return;
    if (c.sendAt && Date.parse(c.sendAt) - now.getTime() > LEAVING_MS) whenKept.set(`${crm.me.id}.${c.id}`, c.sendAt);      // the last step still has the day they'd chosen
    await run("draft", "It’s a draft again. Nobody has been sent anything.");
  };
  const stopAll = async () => {
    const waiting = t ? t.queued : 0;
    if (await confirm({ title: "Stop it for good?", body: started ? `${people(got)} ${got === 1 ? "has" : "have"} had it, and that can’t be undone.${waiting || !t ? ` The ${waiting ? `${num(waiting)} still waiting` : "rest"} never get this one. If you may want to carry on, ${c.status === "paused" ? "leave it paused" : "pause it instead"}.` : " Nobody is still waiting."}` : "Nobody gets it, and it can’t be started again. To change it instead, take it back to a draft.", action: "Stop for good", danger: true, cancel: "Leave it" })) await run("cancel", started ? "Stopped for good. Nobody else gets it." : "Stopped for good. Nobody got it.");
  };
  const say = pausedWords(c.pausedWhy, c), admin = setup.can === "admin", kanbo = isKanboAdmin();
  const mayGo = say.needs === "send" ? may : say.needs === "admin" ? admin : false;
  const goOn = async () => {
    const n = t ? t.queued : c.expected ?? 0;
    if (c.pausedWhy && !(await confirm({ title: `${say.go}?`, body: `${n ? `${people(n)} ${n === 1 ? "gets" : "get"} it` : "It goes out"}, starting within a minute.`, action: say.go }))) return;
    await run("go", "It’s on its way again.");
  };
  const make = useCampaignActions(), rest = <Button variant={c.status === "cancelled" ? "secondary" : "primary"} loading={make.busy === c.id} onClick={() => void make.rest(c)}>Make a draft for the rest</Button>;

  /* ---------- what it says ---------- */
  const count = people(c.expected ?? 0), done = t ? t.people - t.queued - t.sending : 0;
  /** its own wait (a day's limit), and everybody's (the notice above says why) */
  const wait = c.waitUntil && Date.parse(c.waitUntil) > now.getTime() ? c.waitUntil : null, on = goesOn(setup, stopped, tz, now, c.status === "scheduled" ? c.brandId : null), gap = useGap(c, done, !!wait || !!on);
  /** the day's limit is back only after it had to stop: whoever is still waiting never gets it */
  const short = !!wait && !!c.stopAt && Date.parse(wait) >= Date.parse(c.stopAt);
  const leaving = c.status === "scheduled" && left < LEAVING_MS, nobody = <>Only {who} can stop it or carry on.</>;
  let head: ReactNode, body: ReactNode, acts: ReactNode = null, bar: ReactNode = null, tone: "warn" | "ok" | undefined;
  if (leaving) {
    head = on ? "It’s waiting to leave" : left > 0 ? <span>It leaves in <span className="kcm-clock">{clockWords(left)}</span></span> : "It’s starting";
    body = on ? `${count} ${c.expected === 1 ? "gets" : "get"} it ${on}. You can close this page. Seen something wrong? Stop it now and nobody does.` : left > 0 ? `Then ${count} ${c.expected === 1 ? "gets" : "get"} it. Seen something wrong? Stop it now and nobody does.` : `${count} ${c.expected === 1 ? "gets" : "get"} it. This page keeps up by itself, and you can close it: it carries on without you.`;
    acts = may && <Button variant="primary" loading={busy === "draft"} onClick={() => void back(false)}>Stop it</Button>;
  } else if (c.status === "scheduled") {
    head = <>It goes out {fullWhen(c.sendAt!, tz, now)}</>;
    body = <>About {count} {c.expected === 1 ? "gets" : "get"} it, whether or not anybody has Kanbo open. They’re counted once more as it starts, and it asks you first if there are far more. Times are {zoneWords(tz)}.</>;
    acts = may && <><Button loading={busy === "draft"} onClick={() => void back(true)}>Change it</Button><Button variant="ghost" loading={busy === "cancel"} onClick={() => void stopAll()}>Stop for good</Button></>;
  } else if (c.status === "sending") {
    head = <>{num(t?.sent ?? 0)} of {people(t?.people ?? c.expected ?? 0)} so far</>;
    body = short ? <>Today’s limit is used up, and it was only to go out until {exactWhen(c.stopAt!, tz, now)}, so <b>{t ? people(t.queued) : "the rest"} won’t get it.</b> After that you can make a draft for them.</>
      : wait ? <>Today’s limit is used up, so it goes on by itself {whenWords(wait, tz, now)}. You can close this page.</> : on ? <>It carries on by itself {on}. You can close this page.</> : <>It’s going out now{gap !== null ? `, with ${howLong(gap)} to go` : ""}. You can close this page: it carries on without you.</>;
    bar = <Meter value={done} max={t?.people || 1} tone="accent" height={6} width="100%" label={`${num(done)} of ${people(t?.people ?? 0)}`} />;
    acts = may && <><Button icon="pause" loading={busy === "pause"} onClick={() => void run("pause", "Paused. Nobody else gets it until you carry on.")}>Pause</Button><Button variant="ghost" loading={busy === "cancel"} onClick={() => void stopAll()}>Stop for good</Button></>;
  } else if (c.status === "paused") {
    tone = c.pausedWhy ? "warn" : undefined;
    head = say.title; body = <>{over ? `It was only to go out until ${exactWhen(c.stopAt!, tz, now)}, so it can’t carry on.` : say.body}{started ? <> <b>{people(got)} {got === 1 ? "has" : "have"} had it, and {t!.queued ? num(t!.queued) : "nobody"} {t!.queued > 1 ? "are" : "is"} waiting.</b></> : c.pausedWhy !== "NOBODY" && <> <b>Nobody has been sent anything.</b></>}</>;
    if (started) bar = <Meter value={done} max={t!.people} tone="warn" height={6} width="100%" label={`${num(done)} of ${people(t!.people)}`} />;
    // (after something went wrong, going on is there but isn't what the page asks for)
    const calm = !over && (!c.pausedWhy || c.pausedWhy === "LATE" || c.pausedWhy === "MONTHLY_CAP"), draft = may && !started, domain = admin && !over && (c.pausedWhy === "DOMAIN" || c.pausedWhy === "MAIL_FROM_DOMAIN_NOT_VERIFIED" || c.pausedWhy === "REFUSED");
    const onward = mayGo && !over && <Button key="go" variant={calm ? "primary" : "secondary"} loading={busy === "go"} onClick={() => void goOn()}>{say.go}</Button>;
    acts = <>
      {calm && onward}
      {say.needs === "kanbo" && kanbo && <Button variant="primary" onClick={() => leaveForKanbo("/admin#campaigns")}>Open Kanbo’s admin</Button>}
      {domain && <Button variant={say.needs === "kanbo" && kanbo ? "secondary" : "primary"} onClick={() => go({ page: "campaigns", tab: "settings" })}>Open Settings</Button>}
      {draft && <Button variant={calm || domain || say.needs === "kanbo" ? "secondary" : "primary"} loading={busy === "draft"} onClick={() => void back(false)}>Take it back to a draft</Button>}
      {!calm && onward}
      {over && started && rest}
      {may && <Button variant={onward || draft || domain || over || (say.needs === "kanbo" && kanbo) ? "ghost" : "secondary"} loading={busy === "cancel"} onClick={() => void stopAll()}>Stop for good</Button>}
    </>;
  } else {
    head = started ? `Stopped after ${people(got)}` : "Stopped before it went";
    body = started ? (t!.people > got ? `${num(t!.people - got)} of ${people(t!.people)} never got it, and won’t from this one.` : "Everybody it was for has had it.") : "Nobody was sent anything. To use it again, make a copy.";
    if (started && t!.people > got) acts = rest;
  }
  const cannot = c.status === "cancelled" || (c.status === "paused" && over && (may || started)) ? null : c.status === "paused" && over ? `Only ${who} can take it back to a draft.` : c.status === "paused" && !mayGo ? (say.needs === "kanbo" ? (kanbo ? null : `Only Kanbo can let it go on: tell them${c.letGo ? ", and say what you’ve found out about these addresses" : ""}.`) : `Only ${say.needs === "admin" ? admins(crm) : who} can carry on.`) : !may ? nobody : null;

  return (
    <div className="kcm-go">
      <div className="kcm-go-main">
        <section className="kcm-go-now" data-tone={tone} data-leaving={leaving || undefined} aria-label="Where it is">
          <h2 tabIndex={-1}>{tone === "warn" && <Icon name="alert" size={18} sw={1.75} />}{head}</h2>
          {/* (the clock isn't read out each second: only what changes is) */}
          <p role="status">{body}</p>
          {bar}
          {acts && <div className="kcm-go-acts">{acts}</div>}
          {cannot && <p className="kcm-quiet">{cannot}</p>}
          {stale && <p className="kcm-bad" role="alert">This may be a little old: {stale}</p>}
          {started && c.status !== "sending" && <p><button type="button" className="kcm-link" onClick={() => go({ page: "campaigns", id: String(c.id), view: "report" })}>See the results so far</button></p>}
          {c.status === "sending" && !!t?.sent && <p><button type="button" className="kcm-link" onClick={() => go({ page: "campaigns", id: String(c.id), view: "report" })}>See who’s opened it so far</button></p>}
        </section>
        <About c={c} setup={setup} brand={brand} tz={tz} now={now} />
      </div>
      <div className="kcm-go-mail"><EmailPreview content={email} brand={brand} fields={setup.fields} title={asRead(c.subject, setup.fields) || c.name} /></div>
    </div>
  );
}
const admins = (crm: ReturnType<typeof useCrm>) => { const names = crm.members.filter((m) => m.role === "owner" || m.role === "admin").map((m) => m.name || m.email); return names.length && names.length < 4 ? `${names.slice(0, -1).join(", ")}${names.length > 1 ? " or " : ""}${names[names.length - 1]}` : "an owner or admin"; };

/** What was settled when it was let go. */
function About({ c, setup, brand, tz, now }: { c: Campaign; setup: CampaignSetup; brand: Brand | null; tz: string; now: Date }) {
  const crm = useCrm(), by = crm.members.find((m) => m.id === c.scheduledBy)?.name, out = REASONS.filter((r) => c.counts[r]);
  return (
    <dl className="kcm-facts">
      <Fact name="Subject"><b>{asRead(c.subject, setup.fields)}</b>{c.preview && <span>{asRead(c.preview, setup.fields)}</span>}</Fact>
      <Fact name="From"><b>{brand?.fromName || brand?.name || "A brand that isn’t here any more"}</b>{brand?.fromEmail && <span>{brand.fromEmail}</span>}</Fact>
      <Fact name="To"><b>{forWords(c.audience, setup)}</b>{c.most !== null && <span>{people(c.most)} at most, the most engaged first</span>}</Fact>
      {out.length > 0 && <Fact name="Left out"><ul>{out.map((r) => <li key={r}>{leftOutWords(r, c.counts[r]!)}</li>)}</ul></Fact>}
      {c.stopAt && c.status !== "cancelled" && <Fact name="Stops"><span>Anything still waiting {Date.parse(c.stopAt) > now.getTime() ? `at ${exactWhen(c.stopAt, tz, now)} isn’t sent` : "isn’t sent: its time is up"}</span></Fact>}
      {by && <Fact name={c.startedAt ? "Sent by" : "Scheduled by"}><span>{by}{c.startedAt && `, started ${whenWords(c.startedAt, tz, now)}`}</span></Fact>}
    </dl>
  );
}
const Fact = ({ name, children }: { name: string; children: ReactNode }) => <div><dt>{name}</dt><dd>{children}</dd></div>;
