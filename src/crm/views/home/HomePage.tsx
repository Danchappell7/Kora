/* ============================================================
   KANBO CRM — Home: today at a glance. What's due, who you're about to
   meet, which deals want a look, what's new for you and what you had
   open last. On day one, when there's nothing to show yet, the few
   things that make a CRM useful (Start.tsx), ticked off as they happen.
   ============================================================ */
import { useEffect, useMemo, useRef, useState } from "react";
import { Button, Icon, IconButton } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import { dayNumber, localDay, localTime, zonedTime, addDays } from "../../../../supabase/functions/_shared/crm/time";
import { formatValue, idsIn } from "../../../../supabase/functions/_shared/crm/values";
import type { EvalCtx } from "../../../../supabase/functions/_shared/crm/evalTypes";
import type { CrmNotice, CrmRecord, CrmTask, Id, Interaction, Row } from "../../../../supabase/functions/_shared/crm/types";
import type { CrmRoute } from "../../contracts";
import { useCrm, useNow, useRecordNames, useRows, useSide } from "../../data/store";
import { CrmPage, MemberChip, Menu, OptionPill, RecordAvatar, RecordChip } from "../../kit";
import { CrmLink } from "../../router";
import { useOverlays } from "../../shell/overlays";
import { useHomeParts, useRecents } from "../../shell/prefs";
import { noteHome } from "../record/activity";
import { useWithoutGone } from "../record/around";
import { ConnectCalendar } from "../email/calendar";
import { emailHere } from "../email/mayConnect";
import { calendarWaits, SyncStatus, useLooks } from "../email/parts";
import { TaskRow, useKeepPlace, useTaskActions, type TaskPatch } from "../record/tasks";
import { Activity } from "./Activity";
import { latest, needsAttention, quietFor, QUIET_DAYS, type Attention } from "./attention";
import { attends, meetingsAhead, upcoming } from "./meetings";
import { NoticeRow, useNotices } from "./notices";
import { Loaded, Part, WhoseSwitch, type Whose } from "./parts";
import { firstDeal, GetStarted, Keys, useStart } from "./Start";
import "./home.css";

type PartId = "meetings" | "tasks" | "deals" | "news" | "recent" | "activity";
const PARTS: [PartId, string][] = [["meetings", "Next meetings"], ["tasks", "Tasks due"], ["deals", "Deals that need a look"], ["news", "New for you"], ["recent", "Recently viewed"], ["activity", "Latest activity"]];
const TASKS = 8, MEETINGS = 5, DEALS = 6, RECENT = 6;
/** how long before it starts a meeting offers Join */
const SOON = 15 * 60_000;

export function HomePage(_: { route: Extract<CrmRoute, { page: "home" }> }) {
  const crm = useCrm();
  const now = useNow();
  const { tz } = crm.evalCtx();
  const today = localDay(now, tz);
  const hour = Number(localTime(now, tz).slice(0, 2));
  const first = crm.me.name.includes("@") ? "" : crm.me.name.trim().split(/\s+/)[0]; // (an address: they've only just signed up, and haven't said their name yet)
  const ov = useOverlays();
  const start = useStart();
  useLooks(); // (a calendar that's on its way is noted in the tab Google came back to)
  const fresh = start.showing && start.fresh;
  const canDeals = !!crm.object("deals")?.enabled && crm.level({ objectId: crm.object("deals")!.id }) >= 1;
  const [{ hidden }, keep] = useHomeParts(crm.workspaceId, crm.me.id);
  const [choosing, setChoosing] = useState(false);
  const choose = useRef<HTMLButtonElement>(null);
  const on = (id: PartId) => !hidden.includes(id);
  const parts = PARTS.filter(([id]) => id !== "deals" || canDeals);
  const none = parts.every(([id]) => !on(id));
  return (
    <CrmPage title="Home" icon={<Icon name="home" size={16} sw={1.75} />} actions={<>
      {/* day one shows what helps then: nothing to choose yet */}
      {(!fresh || hidden.length > 0) && <>
        <IconButton ref={choose} icon="sliders" label="What's on Home" aria-haspopup="menu" aria-expanded={choosing} onClick={() => setChoosing(true)} />
        <Menu anchorRef={choose} open={choosing} onClose={() => setChoosing(false)} align="end" label="What's on Home" items={parts.map(([id, label]) => ({ id, label, checked: on(id), onSelect: () => keep({ hidden: on(id) ? [...hidden, id] : hidden.filter((x) => x !== id) }) }))} />
      </>}
      <Button icon="plus" variant="primary" onClick={() => ov.createRecord()}>New record</Button>
    </>}>
      <div className="kcs-home">
        <header className="kcs-hello">
          <h2>{hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening"}{first ? `, ${first}` : ""}</h2>
          <p>{new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: tz }).format(now)}</p>
        </header>
        <GetStarted start={start} />
        {/* how a mailbox is getting on, above all one Google wants signing in to again: the setup steps say it while they're here */}
        {!start.showing && (start.gone || start.steps.length > 0) && <SyncStatus />}
        {none && <p className="kcs-part-note">Everything on Home is hidden. <button type="button" className="kcs-textbtn" onClick={() => keep({ hidden: [] })}>Show it all</button></p>}
        <div className="kcs-home-cols" data-one={(!on("meetings") && !on("tasks") && !(on("deals") && canDeals)) || (!on("news") && !on("recent") && !on("activity")) || undefined}>
          <div>
            {on("meetings") && <Meetings now={now} tz={tz} today={today} />}
            {on("tasks") && <Tasks today={today} />}
            {on("deals") && canDeals && !fresh && <Deals now={now} />}
          </div>
          <div>
            {on("news") && <News />}
            {on("recent") && <Recent fresh={fresh} />}
            {on("activity") && <Activity fresh={fresh} />}
          </div>
        </div>
      </div>
    </CrmPage>
  );
}
export default HomePage;

/* ---------------- days ---------------- */
const inDays = (day: string, today: string) => dayNumber(day) - dayNumber(today);
export function dayWord(day: string, today: string): string {
  const n = inDays(day, today);
  if (n === 0) return "Today";
  if (n === 1) return "Tomorrow";
  if (n === -1) return "Yesterday";
  return new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));
}

/* ---------------- tasks ---------------- */
function Tasks({ today }: { today: string }) {
  const ov = useOverlays();
  const toast = useToast();
  const side = useSide<CrmTask[]>("home:tasks", (b) => b.tasks({ mine: true }), { what: "tasks" });
  const { patch, drop } = useTaskActions(side);
  const box = useRef<HTMLDivElement>(null), place = useKeepPlace(box);
  const list = useWithoutGone(side.data);
  // one put off while it's on screen stays until the page is opened again, so it doesn't vanish from under the pointer
  const [kept, keep] = useState<ReadonlySet<Id>>(new Set());
  const due = useMemo(() => (list ?? []).filter((t) => (t.dueDate && inDays(t.dueDate, today) <= 7) || kept.has(t.id))
    .sort((a, b) => (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999") || a.createdAt.localeCompare(b.createdAt)), [list, today, kept]);
  const open = due.filter((t) => !t.done);
  const rest = due.slice(TASKS), late = rest.filter((t) => !t.done && t.dueDate && t.dueDate < today).length;
  const change = (t: CrmTask, p: TaskPatch) => {
    place.ticking(t, p);
    if (p.dueDate !== undefined) keep((k) => new Set(k).add(t.id));
    void patch(t, p).then((ok) => { if (ok && p.done) toast.action(`Done: ${t.title}`, "Undo", () => { side.set((d) => (d && !d.some((x) => x.id === t.id) ? [...d, t] : d)); void patch({ ...t, done: true }, { done: false }); }); });
  };
  return (
    <Part title="Tasks due" count={open.length} action={<><IconButton size="sm" icon="plus" label="New task" onClick={() => ov.newTask()} /><CrmLink className="kcs-more" to={{ page: "tasks" }}>All tasks</CrmLink></>}>
      <Loaded state={side.data ? "ready" : side.state} onRetry={side.reload} what="tasks">
        {due.length === 0 ? <p className="kcs-part-note">Nothing due in the next week. <button type="button" className="kcs-textbtn" onClick={() => ov.newTask()}>Add a task</button></p>
          : <div ref={box} style={{ display: "contents" }}>{place.said}<ul className="kcs-tasks">{due.slice(0, TASKS).map((t) => <TaskRow key={t.id} task={t} compact onPatch={(p) => change(t, p)} onDelete={() => { place.leaving([t.id]); drop(t); }} />)}</ul></div>}
        {rest.length > 0 && <CrmLink className="kcs-more kcs-more-row" to={{ page: "tasks" }}>{rest.length} more{late ? `, ${late} overdue` : ""}</CrmLink>}
      </Loaded>
    </Part>
  );
}

/* ---------------- meetings ---------------- */
function Meetings({ now, tz, today }: { now: Date; tz: string; today: string }) {
  const crm = useCrm();
  const { me, mailboxes } = crm;
  // asked for by the day, so the answer is shared until the date changes
  const side = useSide<Interaction[]>(`home:meetings:${today}`, (b) => meetingsAhead(b, now, zonedTime(addDays(today, 8), "00:00", tz).toISOString()), { what: "interactions" });
  const own = useMemo(() => mailboxes.filter((m) => m.userId === me.id && m.enabled), [mailboxes, me.id]);
  const addresses = useMemo(() => new Set([me.email, ...own.map((m) => m.address)].map((x) => x.toLowerCase())), [me.email, own]);
  const all = useMemo(() => upcoming(side.data ?? [], now), [side.data, now]);
  const my = useMemo(() => all.filter((m) => attends(m, me.id, addresses)), [all, me.id, addresses]);
  const [who, setWho] = useState<Whose>("mine");
  const [open, setOpen] = useState(false);
  const choice = my.length > 0 && my.length < all.length;
  const shown = choice && who === "mine" ? my : all;
  const list = shown.slice(0, open ? 50 : MEETINGS), more = Math.min(shown.length, 50) - list.length;
  return (
    <Part title="Next meetings" count={shown.length} action={choice && <WhoseSwitch label="Whose meetings" value={who} onChange={setWho} />}>
      <Loaded state={side.data ? "ready" : side.state} onRetry={side.reload} what="meetings" rows={2}>
        {shown.length === 0 ? (
          <p className="kcs-part-note">{own.some((m) => m.calendarId) ? "No meetings with your contacts in the next week."
            : !crm.functions ? "Your meetings show here once email and calendar are switched on."
            : own.some(calendarWaits) ? "Kanbo has your calendar. Your meetings show here once it has caught up with your email."
            : !emailHere(crm) ? "Meetings you log with your contacts show here."
            : own.length ? <>Connect your calendar to see who you're meeting. <ConnectCalendar mailbox={own[0]} className="kcs-textbtn" /></>
              : <>Connect your email and calendar to see who you're meeting. <CrmLink className="kcs-textbtn" to={{ page: "settings", section: "email" }}>Connect them</CrmLink></>}</p>
        ) : <ul className="kcs-rows">{list.map((m) => <Meeting key={m.id} m={m} mine={attends(m, me.id, addresses)} now={now} tz={tz} today={today} />)}</ul>}
        {more > 0 && <button type="button" className="kcs-more kcs-more-row kcs-textbtn" onClick={() => setOpen(true)}>Show {more} more</button>}
      </Loaded>
    </Part>
  );
}
function Meeting({ m, mine, now, tz, today }: { m: Interaction; mine: boolean; now: Date; tz: string; today: string }) {
  const crm = useCrm();
  const ov = useOverlays();
  const records = useRecordNames(m.recordIds);
  const about = m.recordIds.map((id) => records.get(id)).filter((r): r is CrmRecord => !!r);
  const people = about.filter((r) => crm.object(r.objectId)?.slug === "people").slice(0, 3);
  // whoever isn't a teammate: as records where we have them, else as the invitation names them
  const guests = m.participants.filter((p) => !p.email || !crm.members.some((x) => x.email.toLowerCase() === p.email.toLowerCase()));
  const named = people.length ? [] : guests.slice(0, 2);
  const extra = guests.length - (people.length || named.length);
  const live = Date.parse(m.at) <= now.getTime();
  const home = people[0] ?? about[0];
  const joinUrl = m.joinUrl?.startsWith("https://") && Date.parse(m.at) - now.getTime() <= SOON ? m.joinUrl : null;
  const title = m.title ?? (mine ? "Meeting" : "Private meeting");
  return (
    <li className="kcs-row kcs-meet" data-live={live || undefined}>
      <time className="kcs-when" dateTime={m.at}><b>{localTime(m.at, tz)}</b><span>{live ? "Now" : dayWord(localDay(m.at, tz), today)}</span></time>
      <span className="kcs-row-main">
        {/* its owner may not share titles, not even with the people going */}
        <button type="button" className="kcs-row-title" aria-haspopup="dialog" onClick={() => ov.openMeeting(m.id)}>{title}</button>
        <span className="kcs-chips">
          {people.map((r) => <RecordChip key={r.id} id={r.id} record={r} />)}
          {!people.length && about.slice(0, 1).map((r) => <RecordChip key={r.id} id={r.id} record={r} />)}
          {named.map((p, n) => <span key={p.email || n} className="kcs-guest">{p.name || p.email}</span>)}
          {extra > 0 && <span className="kcs-guest">and {extra} more</span>}
        </span>
      </span>
      {!mine && m.userId && <MemberChip id={m.userId} nameless size={20} />}
      {(!home || crm.level({ objectId: home.objectId }) >= 2) && <Button size="sm" variant="ghost" aria-label={`Take notes for ${title}`} onClick={() => ov.newNote({ interactionId: m.id, ...noteHome(m, home?.id), title: m.title ?? "" })}>Take notes</Button>}
      {joinUrl && <a className="kbtn" data-variant="secondary" data-size="sm" href={joinUrl} target="_blank" rel="noopener noreferrer" aria-label={`Join ${title}`}><span className="kbtn-label">Join</span></a>}
    </li>
  );
}

/* ---------------- deals ---------------- */
/** True once `ms` have gone by since `from`: how long to hold back a claim that's still being checked. */
function useWaited(from: boolean, ms: number): boolean {
  const [done, setDone] = useState(false);
  useEffect(() => { if (!from) return; const t = window.setTimeout(() => setDone(true), ms); return () => window.clearTimeout(t); }, [from, ms]);
  return done;
}

function Deals({ now }: { now: Date }) {
  const crm = useCrm();
  const deals = crm.object("deals")!;
  const { rows, state, retry } = useRows({ objectId: deals.id });
  const attrs = crm.attrsOf({ objectId: deals.id });
  const by = (slug: string) => attrs.find((a) => a.slug === slug);
  const stage = by("stage") ?? attrs.find((a) => a.type === "status"), owner = by("owner"), value = by("value"), company = by("associated_company"), people = by("associated_people");
  const linked = (r: Row) => [...(company ? idsIn(r.record.values[company.id]) : []), ...(people ? idsIn(r.record.values[people.id]) : [])];
  const own = (r: Row) => latest(r.record.comms?.last?.at, r.record.updatedAt);
  const open = useMemo(() => {
    const over = new Set((stage?.config?.options ?? []).filter((o) => o.outcome === "won" || o.outcome === "lost").map((o) => o.id));
    return rows.filter((r) => { const v = stage && r.record.values[stage.id]; return typeof v === "string" && !over.has(v); });
  }, [rows, stage]);
  // not touched themselves for a fortnight: then it's down to when their people and company were last in touch
  const still = useMemo(() => open.filter((r) => quietFor(own(r), now) >= QUIET_DAYS).slice(0, 300), [open, now]);
  const asked = useMemo(() => new Set(still.map((r) => r.record.id)), [still]);
  const contactIds = useMemo(() => [...new Set(still.flatMap(linked))], [still]); // eslint-disable-line react-hooks/exhaustive-deps
  const contacts = useRecordNames(contactIds);
  const ctx: EvalCtx = crm.evalCtx();
  // when each deal reached its stage is read separately. Until it's here nobody can say how long that's been, so nothing is said
  const timed = open.length > 0 && !!stage?.config?.options?.some((o) => o.targetDays);
  const known = !timed || !ctx.stageTime || ctx.stageTime(open[0], stage!.id, []) !== null;
  const ready = state === "ready", gaveUp = useWaited(ready, 8000), someGone = useWaited(ready, 2000);   // (a contact may be deleted, or not theirs to see)
  const mine = (r: Row) => !!owner && r.record.values[owner.id] === crm.me.id;
  const [who, setWho] = useState<Whose>("mine");
  const all = needsAttention(open, stage, {
    now,
    since: (r) => (stage && known ? ctx.stageSince?.(r, stage.id) ?? null : null),
    touched: (r) => {
      if (!asked.has(r.record.id)) return null;
      const ids = linked(r);
      return !someGone && ids.some((id) => !contacts.has(id)) ? null : latest(own(r), ...ids.map((id) => contacts.get(id)?.comms?.last?.at));
    },
  });
  const my = all.filter((x) => mine(x.row));
  const choice = my.length > 0 && my.length < all.length;
  const shown = choice && who === "mine" ? my : all;
  // "nothing needs you" is only said once every deal has been looked at
  const checked = ready && known && (someGone || contactIds.every((id) => contacts.has(id)));
  const holding = rows.length > 0 && !known && !gaveUp;
  const phase = holding ? "loading" : shown.length || checked || gaveUp ? "ready" : state === "error" ? "error" : "loading";
  // reads on from the stage beside it: "In progress for 40 days, target 30"
  const say = (x: Attention) => (x.kind === "stage" ? `for ${x.days} days, target ${x.target}` : `Quiet for ${x.days} days`);
  return (
    <Part title="Deals that need a look" count={holding ? 0 : shown.length} action={choice && !holding
      ? <WhoseSwitch label="Whose deals" value={who} onChange={setWho} />
      : <CrmLink className="kcs-more" to={{ page: "object", slug: "deals" }}>All deals</CrmLink>}>
      <Loaded state={phase} onRetry={retry} what="deals">
        {shown.length === 0 ? <p className="kcs-part-note">{!open.length ? <>No open deals. <NewDeal objectId={deals.id} /></>
          : checked ? "Every open deal is moving. Nothing is past its stage's target or has gone quiet."
          : "How long each deal has been in its stage couldn't be checked just now. Kanbo will keep trying."}</p> : (
          <ul className="kcs-rows">
            {shown.slice(0, DEALS).map((x) => (
              <li key={x.row.record.id} className="kcs-row kcs-deal">
                <span className="kcs-row-main">
                  <CrmLink className="kcs-row-title" to={{ page: "record", slug: "deals", id: x.row.record.id }}>{x.row.record.name || "Unnamed deal"}</CrmLink>
                  <span className="kcs-why"><OptionPill option={x.stage} dot /> <span data-tone={x.kind === "stage" ? "warn" : undefined}>{say(x)}</span></span>
                </span>
                {value && x.row.record.values[value.id] != null && <span className="kcs-money">{formatValue(value, x.row.record.values[value.id], ctx)}</span>}
                {owner && !mine(x.row) && <MemberChip id={x.row.record.values[owner.id] as Id | null} nameless size={20} />}
                <FollowUp record={x.row.record} />
              </li>
            ))}
          </ul>
        )}
        {shown.length > DEALS && <CrmLink className="kcs-more kcs-more-row" to={{ page: "object", slug: "deals" }}>{shown.length - DEALS} more</CrmLink>}
      </Loaded>
    </Part>
  );
}
function NewDeal({ objectId }: { objectId: Id }) {
  const ov = useOverlays();
  const crm = useCrm();
  return crm.level({ objectId }) >= 2 ? <button type="button" className="kcs-textbtn" onClick={() => ov.createRecord(firstDeal(crm, objectId))}>Add one</button> : null;
}
function FollowUp({ record }: { record: CrmRecord }) {
  const ov = useOverlays();
  const title = `Follow up on ${record.name || "this deal"}`;
  return <Button size="sm" variant="ghost" aria-label={title} onClick={() => ov.newTask({ recordIds: [record.id], title })}>Follow up</Button>;
}

/* ---------------- what's new, and where you were ---------------- */
function News() {
  const n = useNotices();
  // one answered here stays, saying what was answered, until Home is opened again
  const [answered, setAnswered] = useState<ReadonlySet<Id>>(new Set());
  const acts = { ...n, answer: (x: CrmNotice, w: string) => { setAnswered((s) => new Set(s).add(x.id)); return n.answer(x, w); } };
  const unread = (n.items ?? []).filter((x) => !x.readAt || answered.has(x.id)).slice(0, 5);
  return (
    <Part title="New for you" action={<CrmLink className="kcs-more" to={{ page: "notifications" }}>All notifications</CrmLink>}>
      <Loaded state={n.items ? "ready" : n.state} onRetry={n.reload} what="notifications" rows={2}>
        {unread.length ? <ul className="kcs-rows">{unread.map((x) => <li key={x.id}><NoticeRow notice={x} compact acts={acts} /></li>)}</ul>
          : <p className="kcs-part-note">You're all caught up.</p>}
      </Loaded>
    </Part>
  );
}

function Recent({ fresh }: { fresh: boolean }) {
  const crm = useCrm();
  const ids = useRecents(crm.workspaceId, crm.me.id);
  const records = useRecordNames(useMemo(() => ids.slice(0, RECENT + 4), [ids]));
  const list = ids.map((id) => records.get(id)).filter((r): r is CrmRecord => !!r).slice(0, RECENT);
  if (fresh && !list.length) return <Part title="Quicker with the keyboard"><Keys /></Part>;
  return (
    <Part title="Recently viewed">
      {list.length === 0 ? <p className="kcs-part-note">Records you open show here.</p> : (
        <ul className="kcs-rows">
          {list.map((r) => {
            const o = crm.object(r.objectId);
            return o ? (
              <li key={r.id}>
                <CrmLink className="kcs-row kcs-row-link" to={{ page: "record", slug: o.slug, id: r.id }}>
                  <RecordAvatar record={r} size={20} /><span className="kcs-row-main"><span className="kcs-row-title">{r.name || "Unnamed"}</span></span>
                  <span className="kcs-row-side">{o.singular}</span>
                </CrmLink>
              </li>
            ) : null;
          })}
        </ul>
      )}
    </Part>
  );
}
