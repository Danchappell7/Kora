/* ============================================================
   KANBO — the status-update composer: a status, the words (Kanbo
   drafts them on request) and Post update. The project header and
   the directory open it as a popover; the Updates tab keeps it at
   the top of the history. Every one of them edits the same draft
   per project, so closing a popover or switching tabs never throws
   typed words away.
   Honest status (0053): picking On track while Kanbo sees overdue or
   blocked work brings up one calm question (lib/honestStatus), never
   a block on posting; At risk and Off track take a "Plan to recover"
   and a new target date; On hold is a status of its own.
   Sections (0054): optional Highlights / Risks / Asks / Next under the
   words, which Kanbo's drafts fill (Asks are yours to write), and the
   people an Ask is for, who get it under "Needs your reply" (offered
   only once 0054 is known to be in: before it nobody could be told).
   ============================================================ */
import { useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import { AiMark, Button, DateChip, Segmented, VellumFoot } from "../primitives";
import { Popover } from "../primitives/Popover";
import { KANBO_TODAY, todayISO } from "../../data/data";
import type { Project, StatusKind, StatusUpdate, Task, UpdateSections } from "../../data/types";
import type { AiOutcome } from "../../lib/askTypes";
import { draftStatusLocal, factLines, statusFacts, statusFactsForAi, statusFromHealth, type StatusFacts } from "../../lib/statusDraft";
import { honestQuestion } from "../../lib/honestStatus";
import { draftUpdateLocal, hasSections, parseSections, SECTION_HINTS, SECTION_KEYS, SECTION_LABELS, SECTION_MAX, type SectionKey } from "../../lib/updateSections";
import { useUpdateAsksOn } from "../../lib/updateSchema";
import "./projects.css";
import "../updates/updates.css";
import "../updates/conversation.css";

/** What an At risk or Off track update adds (0053): its plan to recover and a new target date;
 *  and (0054) its sections and the people its Asks are for. */
export interface StatusExtras { recoveryPlan?: string; targetDate?: string; sections?: UpdateSections; askUserIds?: string[] }
export type PostStatus = (projectId: string, summary: string, status: StatusKind, extras?: StatusExtras) => Promise<boolean> | void;
export type AiStatus = (facts: unknown) => Promise<AiOutcome<{ summary: string; status: StatusKind; sections?: UpdateSections }>>;

export const STATUS_OPTIONS: { value: StatusKind; label: string }[] = [
  { value: "on_track", label: "On track" },
  { value: "at_risk", label: "At risk" },
  { value: "off_track", label: "Off track" },
  { value: "on_hold", label: "On hold" },
];
const KINDS = new Set<string>(STATUS_OPTIONS.map((o) => o.value));
/** the calls that take a plan to recover and a new target date */
export const takesPlan = (k: StatusKind): boolean => k === "at_risk" || k === "off_track";
export const PLAN_MAX = 2000;

export const PLACEHOLDER = "What's the latest? Wins, risks, next steps…";

/* ---------------- the drafts: one per project, shared by every composer ----------------
   The header popover, the Updates tab and a directory row all read and write
   the same draft, and it outlives each of them (switching tab unmounts the
   Updates tab). Kept in memory only: signing out reloads the page, so nothing
   is left behind for the next person at this desk. */
interface Draft {
  text: string;
  /** null: not chosen yet, so it follows the latest update (or the project's health) */
  kind: StatusKind | null;
  /** what wrote the words: Kanbo's AI, the on-device template, or you (null) */
  source: "ai" | "template" | null;
  note: string | null;
  /** you've changed Kanbo's words, so they're yours now */
  edited: boolean;
  /** At risk / Off track: the plan to recover, and a new target date */
  plan: string;
  target: string | null;
  /** you answered Kanbo's question ("Keep On track"), so it's not asked again for this draft */
  kept: boolean;
  /** 0054: Highlights / Risks / Asks / Next ({} none), shown when open or filled */
  sections: UpdateSections;
  sectionsOpen: boolean;
  /** the people the Asks are for */
  asks: string[];
}
interface Entry { draft?: Draft; drafting?: { seq: number; typed: boolean }; posting?: boolean }
const EMPTY: Draft = { text: "", kind: null, source: null, note: null, edited: false, plan: "", target: null, kept: false, sections: {}, sectionsOpen: false, asks: [] };
const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();
let draftSeq = 0;
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
const patchEntry = (pid: string, patch: Partial<Entry>) => {
  entries.set(pid, { ...entries.get(pid), ...patch });
  listeners.forEach((fn) => fn());
};
const writeDraft = (pid: string, patch: Partial<Draft>) => patchEntry(pid, { draft: { ...(entries.get(pid)?.draft ?? EMPTY), ...patch } });

/* ---------------- the Updates tab's composer, per project ----------------
   While it's on the page, the header's Draft and Post update fill and focus it
   rather than opening a second composer over it (one editor, one Post update). */
const inPage = new Map<string, () => void>();
const inPageListeners = new Set<() => void>();
const subscribeInPage = (fn: () => void) => { inPageListeners.add(fn); return () => { inPageListeners.delete(fn); }; };
/** The Updates tab registers its composer's field while it's showing. */
export function useInPageComposer(projectId: string, textRef: RefObject<HTMLTextAreaElement>, on: boolean): void {
  useEffect(() => {
    if (!on) return;
    const focus = () => {
      const el = textRef.current;
      if (!el) return;
      el.focus({ preventScroll: true });
      el.scrollIntoView?.({ block: "nearest" });
    };
    inPage.set(projectId, focus);
    inPageListeners.forEach((fn) => fn());
    return () => {
      if (inPage.get(projectId) === focus) inPage.delete(projectId);
      inPageListeners.forEach((fn) => fn());
    };
  }, [projectId, textRef, on]);
}
/** Is this project's composer on the page (the Updates tab)? */
export function useHasInPageComposer(projectId: string): boolean {
  return useSyncExternalStore(subscribeInPage, () => inPage.has(projectId), () => false);
}
/** Focus it; false when it isn't on the page. */
export function focusInPageComposer(projectId: string): boolean {
  const f = inPage.get(projectId);
  if (!f) return false;
  f();
  return true;
}

/** Forget every draft (tests start from a clean slate). */
export function clearStatusDrafts(): void {
  entries.clear();
  listeners.forEach((fn) => fn());
}

export interface Composer {
  project: Project;
  facts: StatusFacts;
  text: string;
  setText: (v: string) => void;
  kind: StatusKind;
  setKind: (k: StatusKind) => void;
  /** what wrote the words: Kanbo's AI, the on-device template, or you */
  source: Draft["source"];
  note: string | null;
  drafting: boolean;
  /** fill the words: Kanbo's AI when it's on, else the on-device template */
  draft: (how?: "best" | "template", opts?: DraftOpts) => void;
  /** Draft update: Kanbo writes it, unless there are words worth keeping (yours, or its own) */
  ensureDraft: (opts?: DraftOpts) => void;
  /** Post update: an empty field to write in. Kanbo's untouched words go; yours stay. */
  startFresh: () => void;
  canDraftAi: boolean;
  canPost: boolean;
  posting: boolean;
  post: () => void;
  /** At risk / Off track: the plan to recover ("" none) and a new target date */
  plan: string;
  setPlan: (v: string) => void;
  target: string | null;
  setTarget: (d: string | null) => void;
  /** Kanbo's one question when you pick On track and it sees overdue or blocked work (null: nothing to ask) */
  question: string | null;
  /** "Keep On track": the question goes, and the update posts as you called it */
  keep: () => void;
  /** "Add a plan to recover": the call Kanbo's read makes, with the plan field ready */
  addPlan: () => void;
  /** 0054: the sections (shown once opened, or once a draft fills them) */
  sections: UpdateSections;
  setSection: (k: SectionKey, v: string) => void;
  sectionsOpen: boolean;
  setSectionsOpen: (open: boolean) => void;
  /** who the Asks are for */
  asks: string[];
  toggleAsk: (id: string) => void;
}

/** `auto`: written as something opened (Today's sheet), not asked for: when Kanbo's AI simply isn't
 *  there, the on-device draft says so calmly rather than as a failure. */
export interface DraftOpts { auto?: boolean }

/** Why the on-device draft stood in for Kanbo's (the interface never says "AI", §2.3); null: no need to say. */
const why = (out: AiOutcome<unknown> | null, auto = false): string | null =>
  out?.source === "limit" ? "You've used today's Kanbo drafts, so this one was written on this device."
  : out?.source === "off" ? "Kanbo's drafting is turned off, so this one was written on this device."
  : auto ? null
  : "Kanbo couldn't draft this one just now, so it was written on this device.";

/**
 * A composer for one project. Its draft is shared with every other composer
 * on the same project and survives unmounting. `onPosted` runs once the
 * update is saved; a failed save keeps the words (the caller shows the error).
 */
export function useStatusComposer({ project, tasks, statusUpdates, onPost, aiStatus, onPosted }: {
  project: Project;
  tasks: Task[];
  statusUpdates: StatusUpdate[];
  onPost?: PostStatus;
  aiStatus?: AiStatus;
  onPosted?: () => void;
}): Composer {
  // the facts read today's date, so they recompute when the day rolls over in a tab left open
  const today = todayISO();
  const facts = useMemo(() => statusFacts(project, tasks, statusUpdates, KANBO_TODAY), [project, tasks, statusUpdates, today]);
  const id = project.id;
  const entry = useSyncExternalStore(subscribe, () => entries.get(id));
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const onPostedRef = useRef(onPosted);
  onPostedRef.current = onPosted;

  const cur = entry?.draft ?? EMPTY;
  const kind = cur.kind ?? facts.latest?.status ?? statusFromHealth(facts.health);
  const drafting = !!entry?.drafting;
  const posting = !!entry?.posting;

  const draft = (how: "best" | "template" = "best", { auto = false }: DraftOpts = {}) => {
    const pid = id;
    // (the words and the sections, saying each thing once)
    const local = draftUpdateLocal(facts);
    // Kanbo's sections come with its words (a redraft rewrites both); an Ask you wrote stays yours
    const withSections = (keep: Draft, drafted: UpdateSections | undefined): UpdateSections => {
      const out: UpdateSections = { ...(drafted ?? {}) };
      if (keep.sections.asks?.trim()) out.asks = keep.sections.asks;
      return out;
    };
    if (!aiStatus || how === "template") {
      const keep = entries.get(pid)?.draft ?? EMPTY;
      patchEntry(pid, { drafting: undefined, draft: { ...keep, text: local.summary, kind: local.status, source: "template", note: null, edited: false,
        sections: withSections(keep, local.sections) } });
      return;
    }
    const seq = ++draftSeq;
    patchEntry(pid, { drafting: { seq, typed: false } });
    // the draft lands even if this composer has gone (it's shared), unless it was superseded
    const settle = (out: AiOutcome<{ summary: string; status: StatusKind; sections?: UpdateSections }> | null) => {
      const pending = entries.get(pid)?.drafting;
      if (pending?.seq !== seq) return;
      patchEntry(pid, { drafting: undefined });
      if (pending.typed) return; // your words win over a late draft
      const summary = out?.source === "ai" ? out.data?.summary?.trim() : "";
      const keep = entries.get(pid)?.draft ?? EMPTY;
      if (out?.source === "ai" && summary) {
        const k = KINDS.has(out.data.status) ? out.data.status : local.status;
        // (an AI draft without sections says it all in its words: nothing laid under them to say it twice)
        writeDraft(pid, { text: summary, kind: k, source: "ai", note: null, edited: false, sections: withSections(keep, parseSections(out.data.sections)) });
      } else {
        writeDraft(pid, { text: local.summary, kind: local.status, source: "template", note: why(out, auto), edited: false, sections: withSections(keep, local.sections) });
      }
    };
    let pending: Promise<AiOutcome<{ summary: string; status: StatusKind; sections?: UpdateSections }>>;
    try { pending = aiStatus(statusFactsForAi(facts)); } catch { settle(null); return; }
    pending.then(settle, () => settle(null));
  };

  const hasText = !!cur.text.trim();
  const ensureDraft = (opts: DraftOpts = {}) => {
    if (drafting) return;
    // an untouched on-device draft is replaced by Kanbo's AI when it's on (unless the AI just fell back to it)
    const redraft = !hasText || (cur.source === "template" && !cur.edited && !cur.note && !!aiStatus);
    if (redraft) draft("best", opts);
  };
  const startFresh = () => {
    if (drafting) patchEntry(id, { drafting: undefined });
    if (hasText && cur.source && !cur.edited) writeDraft(id, { ...EMPTY });
  };

  const plan = cur.plan.trim();
  const sections = parseSections(cur.sections);
  const asksOn = useUpdateAsksOn();
  const asks = asksOn && sections?.asks ? cur.asks : [];
  const parts: StatusExtras = {
    ...(takesPlan(kind) && plan ? { recoveryPlan: plan.slice(0, PLAN_MAX) } : {}), ...(takesPlan(kind) && cur.target ? { targetDate: cur.target } : {}),
    ...(sections ? { sections } : {}), ...(asks.length ? { askUserIds: asks } : {}),
  };
  const extras: StatusExtras | undefined = Object.keys(parts).length ? parts : undefined;
  const question = cur.kept ? null : honestQuestion(kind, { health: facts.total ? facts.health : null, overdue: facts.overdue.length, blocked: facts.blocked.length });

  const post = () => {
    const v = cur.text.trim();
    if (!v || posting || !onPost) return;
    const pid = id;
    const done = () => {
      // words typed while it was saving are kept
      const now = entries.get(pid)?.draft;
      patchEntry(pid, { posting: false, ...(now && now.text.trim() !== v ? {} : { draft: EMPTY }) });
      if (alive.current) onPostedRef.current?.();
    };
    const r = extras ? onPost(pid, v, kind, extras) : onPost(pid, v, kind);
    if (r && typeof (r as Promise<boolean>).then === "function") {
      patchEntry(pid, { posting: true });
      (r as Promise<boolean>).then(
        (ok) => { if (ok) done(); else patchEntry(pid, { posting: false }); },
        () => patchEntry(pid, { posting: false }),
      );
    } else done();
  };

  return {
    project, facts,
    text: cur.text,
    setText: (v) => {
      if (entry?.drafting) patchEntry(id, { drafting: { ...entry.drafting, typed: true } });
      writeDraft(id, v.trim() ? { text: v, edited: true } : { text: v, source: null, note: null, edited: false });
    },
    kind,
    setKind: (k) => writeDraft(id, { kind: k }),
    source: hasText ? cur.source : null,
    note: hasText ? cur.note : null,
    drafting,
    draft,
    ensureDraft,
    startFresh,
    canDraftAi: !!aiStatus,
    canPost: !!onPost,
    posting,
    post,
    plan: cur.plan,
    setPlan: (v) => writeDraft(id, { plan: v }),
    target: cur.target,
    setTarget: (d) => writeDraft(id, { target: d }),
    question,
    keep: () => writeDraft(id, { kept: true }),
    addPlan: () => writeDraft(id, { kind: facts.health === "off_track" ? "off_track" : "at_risk" }),
    sections: cur.sections,
    setSection: (k, v) => writeDraft(id, { sections: { ...cur.sections, [k]: v }, ...(cur.source ? { edited: true } : {}) }),
    sectionsOpen: cur.sectionsOpen || hasSections(cur.sections),
    // (taking the sections away from Kanbo's untouched on-device draft puts what they said back into its words)
    setSectionsOpen: (open) => writeDraft(id, open ? { sectionsOpen: true } : { sectionsOpen: false, sections: {}, asks: [],
      ...(cur.source === "template" && !cur.edited && cur.text.trim() ? { text: draftStatusLocal(facts).summary } : {}) }),
    asks: cur.asks,
    toggleAsk: (pid) => writeDraft(id, { asks: cur.asks.includes(pid) ? cur.asks.filter((x) => x !== pid) : [...cur.asks, pid].slice(0, 20) }),
  };
}

/** A P11 popover's panel: raised surface, r-lg and --e2, whose own 1px ring is the
 *  edge (so no border on top of it; before the Paper & Navy tokens, the fallback
 *  draws that ring itself). */
export const POP_STYLE = {
  borderRadius: "var(--r-lg, 12px)", border: "none", background: "var(--surface-raised)",
  boxShadow: "var(--e2, 0 0 0 1px var(--hairline), var(--shadow-lg))",
} as const;

const MOD = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? "⌘" : "Ctrl ";
const FOCUSABLE = 'button:not([disabled]),textarea:not([disabled]),input:not([disabled]),[href],[tabindex]:not([tabindex="-1"])';

/** The composer's body: status, the words, and its buttons. */
export function ComposerPanel({ c, onCancel, textRef, title, people }: {
  c: Composer;
  onCancel?: () => void;
  textRef?: RefObject<HTMLTextAreaElement>;
  /** a heading line (the popover names the project) */
  title?: string;
  /** 0054: who an Ask can be for (people who can read the update; never you) */
  people?: { id: string; name: string }[];
}) {
  const { facts } = c;
  const empty = !c.text.trim();
  // the field grows with the words (up to a point), so a drafted update is readable without scrolling
  const ownRef = useRef<HTMLTextAreaElement>(null);
  const ref = textRef ?? ownRef;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(Math.max(el.scrollHeight + 2, c.source === "ai" ? 72 : 104), 280)}px`;
  }, [c.text, c.source, ref]);
  const onKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); c.post(); }
  };
  const field = (
    <textarea ref={ref} value={c.text} onChange={(e) => c.setText(e.target.value)} onKeyDown={onKeyDown}
      placeholder={c.drafting ? "Kanbo is drafting…" : PLACEHOLDER} aria-label="Update" rows={4}
      aria-busy={c.drafting || undefined} className={c.source === "ai" ? undefined : "kpj-field"}
      // inside the vellum card the card itself shows focus (a ring round the card, not a box inside it)
      data-focus-ring={c.source === "ai" ? "none" : undefined} />
  );
  const changes = facts.changes === 1 ? "1 change" : `${facts.changes} changes`;
  const planRef = useRef<HTMLTextAreaElement>(null);
  const addPlan = () => {
    c.addPlan();
    // the plan field appears with the new call: put the cursor in it
    window.setTimeout(() => planRef.current?.focus(), 0);
  };
  const withPlan = takesPlan(c.kind);
  return (
    <div className="kpj-composer">
      {title && (
        <div className="kpj-composer-head">
          <span className="kpj-composer-title">{title}</span>
        </div>
      )}
      <Segmented ariaLabel="Project status" options={STATUS_OPTIONS} value={c.kind} onChange={c.setKind} />
      {/* Kanbo's one question: asked, never in the way (Post update still posts it as you called it) */}
      {c.question && (
        <div className="kup-ask" role="status">
          <span className="kup-ask-mark" aria-hidden="true"><AiMark size={14} /></span>
          <p className="kup-ask-text">{c.question}</p>
          <div className="kup-ask-acts">
            <Button variant="ghost" size="sm" onClick={c.keep}>Keep On track</Button>
            <Button variant="secondary" size="sm" onClick={addPlan}>Add a plan to recover</Button>
          </div>
        </div>
      )}
      {/* one wrapper either way, so the field never remounts (and never drops focus) as Kanbo's words arrive or go */}
      <div className={c.source === "ai" ? "kvellum" : "kpj-draft"}>
        {field}
        {c.source === "ai" && <VellumFoot provenance={{ summary: `from this week's ${changes}`, details: factLines(facts) }} />}
      </div>
      {c.source === "template" && (
        <p className="kpj-composer-note">{c.note ?? `Drafted on this device from this week's ${changes}.`} Edit it before you post.</p>
      )}
      {c.sectionsOpen ? <ComposerSections c={c} people={people} /> : (
        <button type="button" className="kuc-sec-add" onClick={() => c.setSectionsOpen(true)}>
          <span aria-hidden="true">+</span> Highlights, risks, asks and next
        </button>
      )}
      {withPlan && (
        <div className="kup-plan">
          <label className="kup-plan-label">
            <span>Plan to recover <span className="kup-opt">optional</span></span>
            <textarea ref={planRef} className="kpj-field kup-plan-field" rows={2} value={c.plan} maxLength={PLAN_MAX}
              onChange={(e) => c.setPlan(e.target.value)} placeholder="What will get it back on track, and who's doing it?" />
          </label>
          <div className="kup-plan-date">
            <span className="kup-plan-label-text" aria-hidden="true">New target date <span className="kup-opt">optional</span></span>
            <DateChip size="sm" tone="plain" label="New target date" value={c.target ?? undefined} placeholder="Add a date"
              onChange={(d) => c.setTarget(d ?? null)} />
          </div>
        </div>
      )}
      <div className="kpj-composer-foot">
        <Button variant="ghost" size="sm" onClick={() => { if (!c.drafting) c.draft(); }} aria-busy={c.drafting || undefined}>
          <span className="kpj-btn-mark"><AiMark size={14} thinking={c.drafting} />{c.drafting ? "Drafting" : empty ? "Draft it for me" : "Redraft"}</span>
        </Button>
        <span className="kpj-spacer" />
        {onCancel && <Button variant="ghost" size="sm" onClick={onCancel}>Cancel</Button>}
        {c.canPost && (
          <Button variant="primary" size="sm" onClick={c.post} disabled={empty || c.posting} loading={c.posting} kbd={`${MOD}↵`}>Post update</Button>
        )}
      </div>
    </div>
  );
}

/** The four optional sections under the words, and who the Asks are for. */
function ComposerSections({ c, people }: { c: Composer; people?: { id: string; name: string }[] }) {
  // (before 0054 an update can't name who its Asks are for, so nobody would hear: the Ask's words still post)
  const asksOn = useUpdateAsksOn();
  const others = asksOn ? (people ?? []).filter((p) => p.name.trim()) : [];
  return (
    <fieldset className="kuc-sec">
      <legend className="kuc-sec-legend">
        <span>Sections <span className="kup-opt">optional</span></span>
        <Button variant="ghost" size="sm" onClick={() => c.setSectionsOpen(false)} aria-label="Remove the sections">Remove</Button>
      </legend>
      {SECTION_KEYS.map((k) => (
        <label key={k} className="kuc-sec-row">
          <span className="kuc-sec-label">{SECTION_LABELS[k]}</span>
          <textarea className="kpj-field kuc-sec-field" rows={k === "asks" ? 2 : 1} maxLength={SECTION_MAX} value={c.sections[k] ?? ""}
            placeholder={SECTION_HINTS[k]} onChange={(e) => c.setSection(k, e.target.value)} />
        </label>
      ))}
      {others.length > 0 && (c.sections.asks?.trim() || c.asks.length > 0) && (
        <div className="kuc-sec-who" role="group" aria-label="Who the asks are for">
          <span className="kuc-sec-who-label">Ask</span>
          {others.map((p) => {
            const on = c.asks.includes(p.id);
            return (
              <button key={p.id} type="button" className="kuc-chip" aria-pressed={on} onClick={() => c.toggleAsk(p.id)}>
                {p.name.split(/\s+/)[0]}
              </button>
            );
          })}
          <span className="kuc-sec-who-note">{c.asks.length ? "They'll see it under Needs your reply." : "Pick who it's for, and they'll see it under Needs your reply."}</span>
        </div>
      )}
    </fieldset>
  );
}

/** The composer as a 400px popover under its trigger (header "Draft update" / "Post update", directory rows). */
export function ComposerPopover({ open, anchorRef, onClose, c, people }: {
  open: boolean;
  anchorRef: RefObject<HTMLElement>;
  onClose: () => void;
  c: Composer;
  /** who an Ask can be for (people who can read the update; never you) */
  people?: { id: string; name: string }[];
}) {
  const textRef = useRef<HTMLTextAreaElement>(null);
  // a small dialog: Tab cycles inside it (Popover leaves Tab alone for dialogs)
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Tab") return;
    const els = Array.from(e.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.tabIndex >= 0);
    if (!els.length) return;
    const i = els.indexOf(document.activeElement as HTMLElement);
    const n = e.shiftKey ? (i <= 0 ? els.length - 1 : i - 1) : (i === els.length - 1 ? 0 : i + 1);
    e.preventDefault();
    els[n].focus();
  };
  return (
    <Popover open={open} anchorRef={anchorRef} onClose={onClose} role="dialog" label={`Post an update on ${c.project.name}`}
      align="end" minWidth={320} initialFocus={textRef} className="kpj-pop"
      style={{ ...POP_STYLE, width: 400, padding: 0 }}>
      <div onKeyDown={onKeyDown}>
        <ComposerPanel c={c} onCancel={onClose} textRef={textRef} title={`Update on ${c.project.name}`} people={people} />
      </div>
    </Popover>
  );
}
