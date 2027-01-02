/* ============================================================
   KANBO CRM — Sequences: a few emails that go one after another until
   someone replies. The list with its results, and one sequence with
   its emails, its people and its settings. Edits save as you type to a
   draft; people only ever get what's been published.
   ============================================================ */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Access, Enrollment, Id, Level, Sequence, SequenceSettings, SequenceStep } from "../../../../supabase/functions/_shared/crm/types";
import { validateSequence } from "../../../../supabase/functions/_shared/crm/sequence";
import { useToast } from "../../../components/Toast";
import { useMediaQuery } from "../../../hooks/useMediaQuery";
import { ONE_PANE } from "../../../lib/breakpoints";
import type { Crm, CrmRoute, MenuItem } from "../../contracts";
import { useCrm, useSide, useWrong } from "../../data/store";
import { CrmPage, MemberChip, Menu, RelTime, Skeleton, useConfirm } from "../../kit";
import { crmPath, CrmLink, go } from "../../router";
import { onMailChange } from "../email/drafts";
import { errorText, plural } from "../email/lib";
import { HeldUp } from "../email/Outbox";
import { NeedMailbox } from "../email/connect";
import type { Side } from "../email/together";
import { Notice, sendingMailboxes, SetupNotice } from "../email/parts";
import { Button, EmptyState, Icon, IconButton, Pill, Sheet, Tabs } from "../email/ui";
import { EnrollDialog } from "./EnrollDialog";
import { blanksIn, changesSince, defaultSettings, mergeWork, percent, resultsOf, sameSettings, sameSteps, sameWork, STARTERS, STATE_LABEL, stateOf, withIds, type Results, type Starter, type Work } from "./model";
import { People } from "./People";
import { SettingsTab } from "./SettingsTab";
import { StepEditor, type Blank } from "./StepEditor";
import "../email/email.css";
import "./sequences.css";

export interface SequencesPageProps { route: Extract<CrmRoute, { page: "sequences" }> }
export function SequencesPage({ route }: SequencesPageProps): JSX.Element {
  const crm = useCrm();
  const sequence = route.id ? crm.sequences.find((s) => s.id === route.id) : undefined;
  if (route.id && !sequence) {
    return <CrmPage title="Sequence" crumbs={[{ label: "Sequences", to: { page: "sequences" } }]}><EmptyState title="That sequence isn't here" body="It may have been deleted, or you may not have access to it." action={<Button onClick={() => go({ page: "sequences" })}>See all sequences</Button>} /></CrmPage>;
  }
  return sequence ? <Detail key={sequence.id} sequence={sequence} tab={route.tab ?? "steps"} /> : <List />;
}
export default SequencesPage;

/** Nothing here can send without one, so it's said before the writing starts and not at the last step. */
function MailboxFirst() {
  const crm = useCrm();
  return crm.functions && !sendingMailboxes(crm).length ? <NeedMailbox>Sequences send from your own mailbox, and yours isn't connected yet. You can still write one now.</NeedMailbox> : null;
}

export const levelOn = (access: Access, me: Id, isAdmin: boolean, createdBy: Id | null): Level => (isAdmin || createdBy === me ? 3 : (Math.max(access.workspace, access.members[me] ?? 0) as Level));

/* ---------------- the list ---------------- */
function List() {
  const crm = useCrm();
  const [making, setMaking] = useState(false);
  const side = useSide<Enrollment[]>("enrolments:all", (b) => b.enrollments({}), { what: "automation" });
  const { reload } = side;
  useEffect(() => onMailChange(reload), [reload]);
  const results = useMemo(() => {
    const by = new Map<Id, Enrollment[]>();
    for (const e of side.data ?? []) { const l = by.get(e.sequenceId); if (l) l.push(e); else by.set(e.sequenceId, [e]); }
    return new Map([...by].map(([id, l]) => [id, resultsOf(l)]));
  }, [side.data]);
  const list = [...crm.sequences].sort((a, b) => Number(stateOf(b) === "live") - Number(stateOf(a) === "live") || b.updatedAt.localeCompare(a.updatedAt));
  const none = resultsOf([]);
  return (
    <CrmPage title="Sequences" icon={<Icon name="send" size={16} sw={1.75} />} actions={<Button variant="primary" size="sm" icon="plus" onClick={() => setMaking(true)}>New sequence</Button>}>
      {!crm.functions && <SetupNotice />}
      <MailboxFirst />
      {side.state === "error" && <Notice tone="error" action={<Button size="sm" onClick={side.reload}>Try again</Button>}>The results didn't load. {side.error}</Notice>}
      {!list.length ? (
        <div className="kce-sq-first">
          <h2>Follow up without having to remember</h2>
          <p>Write two or three emails once. Kanbo sends them from your own mailbox, days apart, in working hours, and stops the moment someone replies. Start from one of these, or from nothing.</p>
          <Starters />
        </div>
      ) : (
        <div className="kce-sq-scroll"><table className="kce-sq-table kce-sq-list">
          <thead><tr><th>Name</th><th>Status</th><th className="kce-sq-r">Added</th><th className="kce-sq-r">In progress</th><th className="kce-sq-r">Replied</th><th className="kce-sq-r">Meetings</th><th className="kce-sq-r">Finished</th><th className="kce-sq-wide">Made by</th><th className="kce-sq-wide">Changed</th><th><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>{list.map((s) => <ListRow key={s.id} s={s} r={side.data ? results.get(s.id) ?? none : null} />)}</tbody>
        </table></div>
      )}
      {making && <Sheet open onClose={() => setMaking(false)} label="New sequence" title="New sequence" width={720}><Starters onDone={() => setMaking(false)} /></Sheet>}
    </CrmPage>
  );
}
function ListRow({ s, r }: { s: Sequence; r: Results | null }) {
  const st = STATE_LABEL[stateOf(s)], changed = changesSince(s).length > 0;
  const n = (v: number | undefined, th: string) => <td className="kce-num kce-sq-r" data-th={th} data-none={(r && !v) || undefined}>{r ? v || "–" : "…"}</td>;
  return (
    <tr>
      <td><CrmLink to={{ page: "sequences", id: s.id }} className="kce-sq-name">{s.name}</CrmLink><span className="kce-quiet">{plural(s.steps.length, "email")}</span></td>
      <td data-th="Status"><Pill tone={st.tone}>{st.label}</Pill>{changed && <span className="kce-quiet kce-sq-changed">Changes to publish</span>}</td>
      {n(r?.enrolled, "Added")}{n(r ? r.active + r.paused : 0, "In progress")}
      <td className="kce-num kce-sq-r" data-th="Replied" data-none={(r && !r.replied) || undefined}>{r ? (r.replied ? <>{r.replied} <span className="kce-quiet kce-num">{percent(r.replyRate)}</span></> : "–") : "…"}</td>
      {n(r?.meetings, "Meetings")}{n(r?.finished, "Finished")}
      <td className="kce-sq-wide"><MemberChip id={s.createdBy} size={16} /></td><td className="kce-sq-wide"><RelTime iso={s.updatedAt} /></td>
      <td><SequenceMenu s={s} /></td>
    </tr>
  );
}
function SequenceMenu({ s, size = "sm" }: { s: Sequence; size?: "sm" | "md" }) {
  const { duplicate, toggle, remove } = useSequenceActions(s);
  const crm = useCrm();
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const canEdit = levelOn(s.access, crm.me.id, crm.isAdmin, s.createdBy) >= 2, full = levelOn(s.access, crm.me.id, crm.isAdmin, s.createdBy) >= 3;
  const fav = crm.favorites.some((f) => f.kind === "sequence" && f.refId === s.id);
  const items: MenuItem[] = [
    ...(s.published && canEdit ? [{ id: "toggle", label: s.enabled ? "Pause for everyone" : "Start again", icon: s.enabled ? "pause" : "play", onSelect: () => void toggle() }] : []),
    { id: "fav", label: fav ? "Remove from favourites" : "Add to favourites", icon: "star", onSelect: () => void crm.act.toggleFavorite("sequence", s.id) },
    { id: "copy", label: "Make a copy", icon: "copy", onSelect: () => void duplicate() },
    ...(full ? [{ id: "delete", label: "Delete", icon: "trash", danger: true, divider: true, onSelect: () => void remove() }] : []),
  ];
  return (<><IconButton ref={anchor} size={size} icon="more" label={`More for ${s.name}`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)} /><Menu anchorRef={anchor} open={open} onClose={() => setOpen(false)} align="end" label={s.name} items={items} /></>);
}
function useSequenceActions(s: Sequence) {
  const crm = useCrm();
  const toast = useToast();
  const confirm = useConfirm();
  const run = async <T,>(fn: () => Promise<T>, fail: string): Promise<T | undefined> => { try { return await fn(); } catch (e) { toast.error(errorText(e, fail)); return undefined; } };
  return {
    duplicate: async () => {
      const made = await run(() => crm.act.model((b) => b.saveSequence({ name: `${s.name} (copy)`.slice(0, 200), steps: withIds(s.steps), settings: s.settings, access: s.access, enabled: false })), "That copy wasn't made. Try again.");
      if (made) go({ page: "sequences", id: made.id });
    },
    toggle: async () => {
      if (s.enabled && !(await confirm({ title: `Pause “${s.name}”?`, body: "Nobody in it gets another email until you start it again. They keep their place.", action: "Pause" }))) return;
      const ok = await run(() => crm.act.model((b) => b.saveSequence({ id: s.id, enabled: !s.enabled })), "That didn't save. Try again.");
      if (ok) toast.success(ok.enabled ? "Sending again. Everyone carries on from where they were." : "Paused. Nobody gets another email until you start it again.");
    },
    remove: async () => {
      if (!(await confirm({ title: `Delete “${s.name}”?`, body: "Everyone in it stops getting emails, and its results go. This can't be undone.", action: "Delete", danger: true }))) return;
      go({ page: "sequences" }, { replace: true });
      await run(() => crm.act.model((b) => b.deleteSequence(s.id)), "That sequence wasn't deleted. Try again.");
    },
  };
}

function Starters({ onDone }: { onDone?(): void }) {
  const crm = useCrm();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const make = async (s: Starter | null) => {
    setBusy(s?.id ?? "blank");
    try {
      const made = await crm.act.model((b) => b.saveSequence({ name: s?.name ?? "New sequence", steps: withIds(s?.steps ?? [{ delayDays: 0, subject: "", body: "", reply: false }]), settings: defaultSettings(), access: { workspace: 2, members: {} }, enabled: false }));
      onDone?.();
      go({ page: "sequences", id: made.id });
    } catch (e) { toast.error(errorText(e, "That sequence wasn't made. Try again.")); setBusy(null); }
  };
  return (
    <div className="kce-sq-starters">
      {STARTERS.map((s) => (
        <button key={s.id} type="button" className="kce-sq-starter" disabled={!!busy} aria-busy={busy === s.id || undefined} onClick={() => void make(s)}>
          <b>{s.name}</b><span>{s.about}</span>
          <span className="kce-num kce-quiet">{plural(s.steps.length, "email")} over {plural(s.steps.reduce((n, x) => n + x.delayDays, 0), "working day")}</span>
        </button>
      ))}
      <button type="button" className="kce-sq-starter" data-blank="" disabled={!!busy} aria-busy={busy === "blank" || undefined} onClick={() => void make(null)}><b>Start from nothing</b><span>One empty email, yours to write.</span></button>
    </div>
  );
}

/* ---------------- one sequence ---------------- */
const WAIT_MS = 700;
/** Nothing says when a teammate has saved a sequence, so an open one is read again this often, and before each save. */
const LOOK_MS = 30_000;
/** What became of a save. "met": someone else's changes came in with it. "clash": both changed the same thing, and that waits for a choice. */
type Saved = "ok" | "met" | "clash" | "failed";
const workOf = ({ name, steps, settings }: Work): Work => ({ name, steps, settings });
/** Nobody else here: it was this person, somewhere else. */
const changedBy = (crm: Crm, what: string) => (crm.members.length > 1 ? `Someone else changed ${what}` : `You changed ${what} in another tab`);
/** The draft on screen: saved a moment after typing stops, together with whatever a teammate has changed meanwhile. */
function useWork(s: Sequence, readOnly: boolean) {
  const crm = useCrm(), toast = useToast();
  const [work, setWork] = useState<Work>(() => workOf(s));
  const [status, setStatus] = useState<"saved" | "saving" | "error">("saved");
  const [error, setError] = useWrong(null, "Your changes didn’t save.");
  /** what we both changed, in words, until one of the two is chosen */
  const [clash, setClash] = useState<string | null>(null);
  const [more, setMore] = useState(0);
  const saved = useRef<Work>(work), live = useRef(work); live.current = work;
  const busy = useRef<Promise<Saved> | null>(null), theirs = useRef<{ there: Work; what: string } | null>(null), came = useRef(0);
  const now = useRef({ s, crm, toast }); now.current = { s, crm, toast };
  // (a name being retyped isn't a change until there is one: the old one stays)
  const mine = useCallback((): Work => (live.current.name.trim() ? live.current : { ...live.current, name: saved.current.name }), []);
  const unsaved = useCallback(() => !sameWork(mine(), saved.current), [mine]);
  /** `why`: look at what's saved even with nothing of mine to save */
  const flush = useCallback(async (why?: "open" | "look" | "publish"): Promise<Saved> => {
    while (busy.current) await busy.current;
    if (!why && !unsaved()) return "ok";
    const run = (async (): Promise<Saved> => {
      if (unsaved()) setStatus("saving");
      try {
        const { crm, toast, s: here } = now.current, { backend } = crm;
        // (a save with nothing in it only reads)
        const row = await backend.saveSequence({ id: here.id }), there = workOf(row), news = !sameWork(there, saved.current);
        // published, paused or shared by someone else meanwhile: the rest of the page goes by the setup, so that's read again
        if (row.enabled !== here.enabled || row.published?.version !== here.published?.version || JSON.stringify(row.access) !== JSON.stringify(here.access)) crm.act.model(async () => {}).catch(() => {});
        theirs.current = null;
        if (news) {
          const both = mergeWork(saved.current, live.current, there);
          if (both.clash) { theirs.current = { there, what: both.clash }; setClash(both.clash); setError(null); setStatus("error"); return "clash"; }
          saved.current = there; live.current = both.work; setWork(both.work);
          // said once for someone who's still typing, not at every pause of theirs
          if ((!why || why === "look") && Date.now() - came.current > 2 * LOOK_MS) toast.toast(`${changedBy(crm, `“${there.name}”`)}. You're seeing the latest.`);
          came.current = Date.now();
        }
        setClash(null);
        if (unsaved()) {
          const w = mine(), was = saved.current, name = w.name.trim();
          await backend.saveSequence({ id: here.id, ...(name !== was.name.trim() ? { name } : {}), ...(!sameSteps(w.steps, was.steps) ? { steps: w.steps } : {}), ...(!sameSettings(w.settings, was.settings) ? { settings: w.settings } : {}) });
          saved.current = w;
        }
        setError(null);
        if (unsaved()) { setStatus("saving"); setMore((n) => n + 1); } else setStatus("saved"); // (more was typed on the way)
        return news ? "met" : "ok";
      } catch (e) {
        if (!unsaved()) return "ok"; // it was only a look: the next one will do
        setError(errorText(e, "Your changes didn't save.")); setStatus("error");
        return "failed";
      }
    })();
    busy.current = run;
    const done = await run;
    busy.current = null;
    return done;
  }, [mine, unsaved]);
  /** Mine, or theirs, for what we both changed. Everything else either of us did stays. */
  const choose = useCallback((side: Side) => {
    const t = theirs.current; if (!t) return;
    const was = saved.current, me = live.current, one = mergeWork(was, me, t.there, side).work;
    theirs.current = null; saved.current = t.there; live.current = one; setWork(one); setClash(null);
    if (side === "theirs") now.current.toast.action("You're seeing the other version", "Undo", () => setWork((w) => mergeWork(one, mergeWork(was, me, t.there).work, w).work), {});
    void flush("look");
  }, [flush]);
  useEffect(() => {
    if (!unsaved() && !theirs.current) { if (!busy.current) { setStatus("saved"); setError(null); } return; }
    setStatus((x) => (x === "error" ? x : "saving"));
    const t = window.setTimeout(() => void flush("look"), WAIT_MS);
    return () => window.clearTimeout(t);
  }, [work, more, flush, unsaved]);
  // the setup was read again with other words in it: a teammate's, or older ones of mine. What's saved now tells which
  useEffect(() => {
    const next = workOf(s);
    if (sameWork(next, saved.current)) return;
    if (readOnly && !unsaved()) { saved.current = next; setWork(next); } else void flush("look");
  }, [s, readOnly, flush, unsaved]);
  const looks = crm.backend.kind !== "demo";
  useEffect(() => {
    if (!looks) return;
    void flush("open");
    const look = () => { if (document.visibilityState !== "hidden" && !busy.current) void flush("look"); };
    const t = window.setInterval(look, LOOK_MS);
    window.addEventListener("focus", look);
    return () => { window.clearInterval(t); window.removeEventListener("focus", look); };
  }, [looks, flush]);
  // leaving: what's typed goes now, and if it can't, that's said
  useEffect(() => {
    const go = () => { void flush(); };
    const hidden = () => { if (document.visibilityState === "hidden") go(); };
    const leaving = (e: BeforeUnloadEvent) => { if (!unsaved()) return; go(); e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", leaving); window.addEventListener("pagehide", go); document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("beforeunload", leaving); window.removeEventListener("pagehide", go); document.removeEventListener("visibilitychange", hidden);
      const last = () => { void flush().then((r) => {
        const { crm, toast } = now.current, name = `“${saved.current.name}”`;
        if (r === "failed") toast.action(`Your last changes to ${name} didn't save.`, "Try again", last, {});
        else if (r === "clash" && theirs.current) toast.action(`${changedBy(crm, `${theirs.current.what} of ${name}`)} at the same time, so what you wrote isn't saved.`, "Save mine", () => { choose("mine"); last(); }, {});
      }); };
      last();
    };
  }, [flush, unsaved, choose]);
  return { work, setWork, status, error, clash, choose, flush };
}

function Detail({ sequence: s, tab }: { sequence: Sequence; tab: "steps" | "people" | "settings" }) {
  const crm = useCrm();
  const toast = useToast();
  const { toggle, remove } = useSequenceActions(s);
  const level = levelOn(s.access, crm.me.id, crm.isAdmin, s.createdBy);
  const readOnly = level < 2;
  const { work, setWork, status, error, clash, choose, flush } = useWork(s, readOnly);
  const side = useSide<Enrollment[]>(`enrolments:${s.id}`, (b) => b.enrollments({ sequenceId: s.id }), { what: "automation" });
  const { reload } = side;
  useEffect(() => onMailChange(reload), [reload]);
  const list = useMemo(() => side.data ?? [], [side.data]);
  const r = useMemo(() => resultsOf(list), [list]);
  const from = useMemo(() => new Set(list.flatMap((e) => (e.status === "active" && e.mailboxId ? [e.mailboxId] : []))), [list]);
  const [publishing, setPublishing] = useState(false);
  const [enrolling, setEnrolling] = useState<Id[] | null>(null);
  const [blank, setBlank] = useState<Blank | null>(null);
  const [showProblems, setShowProblems] = useState(false);
  const phone = useMediaQuery(ONE_PANE); // Pause is in the menu there, so the name can be read
  const asked = useRef<HTMLDivElement>(null), team = crm.members.length > 1;
  const state = stateOf(s), st = STATE_LABEL[state];
  const problems = useMemo(() => validateSequence(work.steps, work.settings), [work.steps, work.settings]);
  const changes = useMemo(() => changesSince({ ...s, steps: work.steps, settings: work.settings }), [s, work.steps, work.settings]);
  const toPublish = !s.published || changes.length > 0;
  const setSteps = useCallback((steps: SequenceStep[]) => setWork((w) => ({ ...w, steps })), [setWork]);
  const publish = () => { if (problems.length) { setShowProblems(true); if (tab !== "steps" && problems.some((p) => p.stepId || p.field === "steps")) go({ page: "sequences", id: s.id }); return; } setPublishing(true); };

  const backToLive = () => {
    if (!s.published) return;
    const was = work, live = { ...work, steps: s.published.steps, settings: s.published.settings };
    setWork(live); setShowProblems(false);
    // (what a teammate has changed since stays)
    toast.action("Back to what's live", "Undo", () => setWork((w) => mergeWork(live, was, w).work), {});
  };

  return (
    <CrmPage title={<input className="kce-sq-title" aria-label="Sequence name" value={work.name} maxLength={200} readOnly={readOnly} onChange={(e) => setWork((w) => ({ ...w, name: e.target.value }))} onBlur={() => { if (!work.name.trim()) setWork((w) => ({ ...w, name: s.name })); }}
      onKeyDown={(e) => { if (e.key === "Enter" || e.key === "Escape") { e.preventDefault(); e.stopPropagation(); e.currentTarget.blur(); } }} />}
      crumbs={[{ label: "Sequences", to: { page: "sequences" } }]}
      actions={<>
        <span className="kce-sq-saved" role="status" data-state={status}>{clash ? <>Not saved. <button type="button" className="kce-link" onClick={() => asked.current?.querySelector("button")?.focus()}>Choose</button></> : status === "error" ? <>Not saved. <button type="button" className="kce-link" onClick={() => void flush()}>Try again</button></> : status === "saving" ? "Saving…" : readOnly ? "" : "Saved"}</span>
        <Pill tone={st.tone}>{st.label}</Pill>
        {s.published && !readOnly && !phone && <Button size="sm" variant="ghost" icon={s.enabled ? "pause" : "play"} onClick={() => void toggle()}>{s.enabled ? "Pause" : "Start again"}</Button>}
        {s.published && !readOnly && <Button size="sm" variant={toPublish ? "secondary" : "primary"} icon="plus" onClick={() => setEnrolling([])}>Add people</Button>}
        {!readOnly && toPublish && <Button size="sm" variant="primary" onClick={publish}>{s.published ? "Publish changes" : "Publish"}</Button>}
        <SequenceMenu s={s} />
      </>}
      toolbar={<Tabs size="sm" mode="nav" label="Sequence" value={tab} onChange={(id) => go({ page: "sequences", id: s.id, tab: id as "steps" | "people" | "settings" })} items={[
        { id: "steps", label: "Emails", count: work.steps.length, href: crmPath({ page: "sequences", id: s.id }) },
        { id: "people", label: "People", count: r.enrolled || undefined, href: crmPath({ page: "sequences", id: s.id, tab: "people" }) },
        { id: "settings", label: "Settings", href: crmPath({ page: "sequences", id: s.id, tab: "settings" }) },
      ]} />}>
      {!crm.functions && <SetupNotice />}
      {!readOnly && <MailboxFirst />}
      {from.size > 0 && <HeldUp from={from} />}
      {error && status === "error" && <Notice tone="error">{error} They're still on this page.</Notice>}
      {clash && <div ref={asked} className="kce-sq-clash"><Notice tone="error" action={<><Button size="sm" variant="primary" onClick={() => choose("mine")}>{team ? "Keep mine" : "Keep this one"}</Button><Button size="sm" onClick={() => choose("theirs")}>{team ? "Use theirs" : "Use the other"}</Button></>}>{changedBy(crm, clash)} at the same time. What's here isn't saved until you choose.</Notice></div>}
      {readOnly && <Notice>You can look at this sequence, not change it.</Notice>}
      {(r.enrolled > 0 || !!s.published) && tab !== "settings" && <ResultStrip r={r} loading={!side.data && side.state === "loading"} />}
      {showProblems && problems.length > 0 && <Notice tone="warn"><b>Before you publish</b><ul className="kce-sq-problems">{problems.map((p, i) => <li key={i}>{p.message}</li>)}</ul></Notice>}
      {tab === "people" ? <People sequence={s} side={side} canEnroll={!!s.published && !readOnly} onEnroll={(ids) => setEnrolling(ids ?? [])} />
        : tab === "settings" ? <SettingsTab sequence={s} settings={work.settings} problems={problems} readOnly={readOnly} onChange={(settings) => setWork((w) => ({ ...w, settings }))} onDelete={() => void remove()}
          onAccess={(workspace) => { crm.act.model((b) => b.saveSequence({ id: s.id, access: { ...s.access, workspace } })).then(() => toast.success("Access saved"), (e) => toast.error(errorText(e, "That didn't save. Try again."))); }} />
          : <StepEditor sequence={s} steps={work.steps} settings={work.settings} enrollments={list} readOnly={readOnly} problems={showProblems ? problems : []} onChange={setSteps} blank={blank} />}
      {publishing && <PublishDialog s={s} work={work} changes={changes} inside={list} flush={flush} onClose={(done) => { setPublishing(false); setShowProblems(false); if (done === "enroll") setEnrolling([]); else if (done === "discard") backToLive(); }}
        onFill={(b) => { setPublishing(false); if (tab !== "steps") go({ page: "sequences", id: s.id }); setBlank({ ...b, at: Date.now() }); }} />}
      {enrolling && <EnrollDialog recordIds={enrolling} sequenceId={s.id} onClose={() => { setEnrolling(null); side.reload(); }} />}
    </CrmPage>
  );
}
function ResultStrip({ r, loading }: { r: Results; loading: boolean }) {
  if (loading) return <Skeleton rows={1} kind="text" label="Loading results" />;
  const cells: [string, string, string?][] = [
    [r.enrolled.toLocaleString("en-GB"), "added"], [(r.active + r.paused).toLocaleString("en-GB"), "in progress", r.paused ? `${r.paused} paused` : undefined],
    [percent(r.replyRate), "replied", r.reached ? `${r.replied} of ${r.reached} who've had an email` : undefined], [r.meetings.toLocaleString("en-GB"), r.meetings === 1 ? "meeting" : "meetings"], [r.finished.toLocaleString("en-GB"), "finished"],
    ...(r.bounced ? [[r.bounced.toLocaleString("en-GB"), "bounced", "Their address doesn't work"] as [string, string, string]] : []), ...(r.unsubscribed ? [[r.unsubscribed.toLocaleString("en-GB"), "unsubscribed"] as [string, string]] : []),
  ];
  return <dl className="kce-sq-strip">{cells.map(([v, l, t]) => <div key={l} title={t}><dd className="kce-num">{v}</dd><dt>{l}</dt></div>)}</dl>;
}
function PublishDialog({ s, work, changes, inside, flush, onClose, onFill }: { s: Sequence; work: Work; changes: string[]; inside: Enrollment[]; flush(why: "publish"): Promise<Saved>; onClose(done?: "enroll" | "discard"): void; onFill(b: { step: number; text: string }): void }) {
  const crm = useCrm();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useWrong();
  const first = !s.published, blanks = blanksIn(work.steps);
  // someone else's name is on the people they added: the new wording waits until they've seen it
  const part = inside.filter((e) => e.status === "active" || e.status === "paused"), yours = part.filter((e) => e.userId === crm.me.id).length;
  const theirs = [...new Set(part.map((e) => e.userId))].filter((id) => id !== crm.me.id).map((id) => ({ id, n: part.filter((e) => e.userId === id).length, name: crm.member(id)?.name.split(" ")[0] ?? "someone who's left" }));
  const go2 = async () => {
    setBusy(true); setError(null);
    try {
      const last = await flush("publish");
      if (last === "clash") return onClose(); // the page asks which of the two to keep
      if (last === "met") throw new Error(`${changedBy(crm, "this")} a moment ago, so nothing was published. Look it over, then publish.`);
      if (last === "failed") throw new Error("Your last changes didn't save, so nothing was published. Try again.");
      const p = await crm.act.model(async (b) => { const x = await b.publishSequence(s.id); return x.enabled || !first ? x : b.saveSequence({ id: s.id, enabled: true }); });
      toast.success(first ? `“${p.name}” is live` : "Published. New emails go out as they are now.");
      onClose(first ? "enroll" : undefined);
    } catch (e) { setError(errorText(e, "That didn't publish. Try again.")); setBusy(false); }
  };
  return (
    <Sheet open onClose={() => !busy && onClose()} label={first ? "Publish this sequence" : "Publish changes"} title={first ? "Publish this sequence?" : "Publish these changes?"} width={480}
      footer={<>{!first && <><Button variant="ghost" icon="undo" disabled={busy} onClick={() => onClose("discard")}>Go back to what's live</Button><span className="kce-grow" /></>}
        <Button variant="ghost" disabled={busy} onClick={() => onClose()}>Not yet</Button>
        {blanks.length > 0 && <Button loading={busy} onClick={() => void go2()}>Publish anyway</Button>}
        {blanks.length > 0 ? <Button variant="primary" data-autofocus="" disabled={busy} onClick={() => onFill(blanks[0])}>Fill {blanks.length === 1 ? "it" : "them"} in</Button>
          : <Button variant="primary" loading={busy} onClick={() => void go2()}>{first ? "Publish and add people" : "Publish"}</Button>}</>}>
      <div className="kce-sq-publish">
        {first ? <p>{plural(work.steps.length, "email")}, sent between {work.settings.from} and {work.settings.to}{work.settings.businessDays ? " on working days" : ""}, stopping when someone replies. Nothing goes to anyone until you add them.</p>
          : <><ul>{changes.map((c) => <li key={c}>{c}</li>)}</ul>
            <p>{!part.length ? "Nobody is part way through." : <>{yours > 0 && `${plural(yours, "person you added is", "people you added are")} part way through. They get the new version from their next email.`}{theirs.map((t) => ` ${plural(t.n, "person", "people")} ${t.name} added ${t.n === 1 ? "waits" : "wait"} until ${t.name} agrees to the new version.`)}</>}</p></>}
        {blanks.length > 0 && <Notice tone="warn">There {blanks.length === 1 ? "is still a gap" : "are still gaps"} to fill in: {[...new Set(blanks.map((b) => `${b.text} in email ${b.step + 1}`))].slice(0, 4).join(", ")}{blanks.length > 4 ? ` and ${blanks.length - 4} more` : ""}. They'd go out exactly as written.</Notice>}
        {error && <Notice tone="error">{error}</Notice>}
      </div>
    </Sheet>
  );
}
