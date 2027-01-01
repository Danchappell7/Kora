/* ============================================================
   KANBO CRM — everything that opens on top of a page, from anywhere:
   ⌘K, the record beside the table, new record, email, task, note, call,
   add to list, run a workflow, enrol, merge, confetti. Each one is its
   owner's component, fetched when it's first needed (and warmed up while
   the browser is idle), and what's half-written in one is never thrown
   away by opening another: they stack, newest on top.
   ============================================================ */
import { createContext, Suspense, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ComponentType, type ReactNode } from "react";
import { ErrorBoundary } from "../../components/ErrorBoundary";
import { useBackCloses } from "../../lib/backCloses";
import { chunk, lazyComponent, prefetchWhenIdle, type Chunk } from "../../lib/lazyLoad";
import { isNative } from "../../lib/native";
import type { AskContext, CrmRecord, Id } from "../../../supabase/functions/_shared/crm/types";
import type { CrmRoute, Overlays, Src } from "../contracts";
import { useCrm } from "../data/store";
import { go, useCrmRoute } from "../router";
import { contextOf } from "../views/ask/context";
import { emailHere, inPhonesMail } from "../views/email/mayConnect";

/* ---------------- the components, each its own chunk ---------------- */
const peek = chunk(() => import("../views/record/RecordPeek"));
const create = chunk(() => import("../views/record/CreateRecord"));
const merge = chunk(() => import("../views/record/MergeRecords"));
const task = chunk(() => import("../views/record/NewTask"));
const note = chunk(() => import("../views/record/NewNote"));
const call = chunk(() => import("../views/record/LogCall"));
const afterCall = chunk(() => import("../views/record/AfterCall"));
const scan = chunk(() => import("../views/record/ScanCard"));
const toList = chunk(() => import("../views/lists/AddToList"));
const composer = chunk(() => import("../views/email/Composer"));
const enrollDialog = chunk(() => import("../views/sequences/EnrollDialog"));
const runFlow = chunk(() => import("../views/workflows/RunWorkflow"));
const meeting = chunk(() => import("../views/record/MeetingSheet"));
const twins = chunk(() => import("../views/record/DuplicatesSheet"));
const askPanel = chunk(() => import("../views/ask/AskPanel"));
const listDialog = chunk(() => import("../views/lists/CreateList"));
const objectDialog = chunk(() => import("../views/settings/Objects"));
const details = chunk(() => import("../views/table/RuleAsk"));
const research = chunk(() => import("../views/record/Research"));
const palette = chunk(() => import("./Palette"));
const shortcuts = chunk(() => import("./Shortcuts"));

const RecordPeek = lazyComponent(peek, (m) => m.RecordPeek, "RecordPeek");
const Palette = lazyComponent(palette, (m) => m.Palette, "Palette");
const Shortcuts = lazyComponent(shortcuts, (m) => m.Shortcuts, "Shortcuts");

const DIALOGS = {
  create: lazyComponent(create, (m) => m.CreateRecord, "CreateRecord"),
  merge: lazyComponent(merge, (m) => m.MergeRecords, "MergeRecords"),
  task: lazyComponent(task, (m) => m.NewTask, "NewTask"),
  note: lazyComponent(note, (m) => m.NewNote, "NewNote"),
  call: lazyComponent(call, (m) => m.LogCall, "LogCall"),
  after: lazyComponent(afterCall, (m) => m.AfterCall, "AfterCall"),
  scan: lazyComponent(scan, (m) => m.ScanCard, "ScanCard"),
  toList: lazyComponent(toList, (m) => m.AddToList, "AddToList"),
  compose: lazyComponent(composer, (m) => m.Composer, "Composer"),
  enroll: lazyComponent(enrollDialog, (m) => m.EnrollDialog, "EnrollDialog"),
  workflow: lazyComponent(runFlow, (m) => m.RunWorkflow, "RunWorkflow"),
  meeting: lazyComponent(meeting, (m) => m.MeetingSheet, "MeetingSheet"),
  twins: lazyComponent(twins, (m) => m.DuplicatesSheet, "DuplicatesSheet"),
  ask: lazyComponent(askPanel, (m) => m.AskPanel, "AskPanel"),
  list: lazyComponent(listDialog, (m) => m.CreateList, "CreateList"),
  object: lazyComponent(objectDialog, (m) => m.NewObject, "NewObject"),
  details: lazyComponent(details, (m) => m.RuleAsk, "RuleAsk"),
  research: lazyComponent(research, (m) => m.Research, "Research"),
} as const;
type Kind = keyof typeof DIALOGS;
type PropsOf<K extends Kind> = Omit<ComponentProps<typeof DIALOGS[K]>, "onClose">;
interface Layer { key: number; kind: Kind; props: Record<string, unknown> }

/** Fetched while the browser is idle, likeliest first, so the first press opens at once. */
export const OVERLAY_CHUNKS: Chunk[] = [...(isNative() ? [scan, afterCall] : []), palette, peek, create, task, note, toList, composer, call, runFlow, enrollDialog, merge, listDialog, shortcuts, meeting, askPanel, details, twins] as Chunk[];

/* ---------------- the current record or selection ---------------- */

/** What's ticked in the table or board on screen. */
export interface ShellSelection { src: Src; recordIds: Id[]; entryIds?: Id[] }
/** What ⌘K, N, T, C and E act on: the selection, else the record beside the table, else the page's record. */
export interface ActionTarget { from: "selection" | "peek" | "page"; recordIds: Id[]; entryIds: Id[]; src: Src | null }

export interface ShellOverlays extends Overlays {
  openShortcuts(): void;
  /** the "New list" dialog, starting from an object when one is given */
  newList(objectId?: Id): void;
  /** the "New object" dialog (admins) */
  newObject(): void;
  /** a rule needs more before a change can be saved: a small form asks for exactly that, then saves it all together (views/table/missing.ts says what's needed) */
  askDetails(q: PropsOf<"details">): void;
  /** ⌘J and the top bar's button: Ask beside the page, or away again */
  toggleAsk(): void;
  readonly askOpen: boolean;
  /** what "this" is now: the page (as it said itself with askAbout, if it did), the record beside it and what's ticked */
  askContext(): AskContext;
  /** a table or board says what's ticked, so ⌘K and the single keys act on it; null when nothing is */
  setSelection(sel: ShellSelection | null): void;
  target(): ActionTarget | null;
  /** research on the web about one record: the sheet its own More menu opens */
  research(record: CrmRecord): void;
  /** Delete the record in front of them, with Undo, and go on as its own More menu does: to the next one beside the table, or back to its table. */
  deleteRecord(id: Id): void;
  /** is anything open that owns the keyboard? */
  readonly paletteOpen: boolean;
}

interface Peeked { id: Id; siblings: Id[]; tab?: string; close(): void; go(id: Id): void }
const PeekCtx = createContext<Peeked | null>(null);
const PEEK = { get current() { return document.querySelector<HTMLElement>(".kcr-peek"); } };
export const usePeeking = (): boolean => useContext(PeekCtx) !== null;
/** The record that's open beside the page, if one is. */
export const useBeside = (): Id | null => useContext(PeekCtx)?.id ?? null;
/** Where the record beside the table sits: the shell places it, in the row with the page. */
export function PeekSlot() {
  const p = useContext(PeekCtx);
  if (!p) return null;
  return (
    <ErrorBoundary inline floating name="crm-peek" onHome={p.close} homeLabel="Close">
      <Suspense fallback={<Arriving />}><RecordPeek id={p.id} siblings={p.siblings} onClose={p.close} onNavigate={p.go} {...(p.tab ? { tab: p.tab } : {})} /></Suspense>
    </ErrorBoundary>
  );
}

const Ctx = createContext<ShellOverlays | null>(null);
export function useOverlays(): ShellOverlays {
  const v = useContext(Ctx);
  if (!v) throw new Error("useOverlays needs <OverlaysProvider>");
  return v;
}

const placeOf = (r: CrmRoute): string => (r.page === "object" ? `o:${r.slug}` : r.page === "list" ? `l:${r.id}` : r.page === "record" ? `r:${r.id}` : r.page);

let nextKey = 1;

/** A quiet sign that a dialog's code is on its way (only when it takes a moment). */
function Arriving() {
  const [show, setShow] = useState(false);
  useEffect(() => { const t = window.setTimeout(() => setShow(true), 250); return () => window.clearTimeout(t); }, []);
  return show ? <div className="kcs-arriving" role="status"><span className="kspin" aria-hidden="true" /><span className="sr-only">Opening…</span></div> : null;
}

export function OverlaysProvider({ children, idle = true }: { children: ReactNode; idle?: boolean }) {
  const route = useCrmRoute();
  const crm = useCrm(), crmRef = useRef(crm); crmRef.current = crm;
  const [layers, setLayers] = useState<Layer[]>([]);
  const [peeked, setPeeked] = useState<{ id: Id; siblings: Id[]; tab?: string } | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [party, setParty] = useState(0);
  const selection = useRef<ShellSelection | null>(null);
  const about = useRef<AskContext | null>(null);
  const routeRef = useRef(route); routeRef.current = route;
  const peekRef = useRef(peeked); peekRef.current = peeked;

  const askKey = layers.find((l) => l.kind === "ask")?.key ?? null, askRef = useRef(askKey); askRef.current = askKey;
  const push = useCallback(<K extends Kind>(kind: K, props: PropsOf<K>) => {
    setPaletteOpen(false);
    // one Ask at a time: a new question takes the place of the last
    setLayers((ls) => [...(kind === "ask" ? ls.filter((l) => l.kind !== "ask") : ls), { key: nextKey++, kind, props: props as Record<string, unknown> }]);
  }, []);
  const drop = useCallback((key: number) => setLayers((ls) => ls.filter((l) => l.key !== key)), []);

  const celebrate = useCallback(() => setParty((n) => n + 1), []);

  // another page: the record beside the last one goes with it (a change of view doesn't count). In the layout phase, so
  // before the new page says what it shows
  const place = placeOf(route);
  const lastPlace = useRef(place);
  useLayoutEffect(() => {
    if (lastPlace.current === place) return;
    lastPlace.current = place;
    selection.current = null;
    about.current = null;
    setPeeked(null);
    setPaletteOpen(false);
  }, [place]);

  const api = useMemo<ShellOverlays>(() => {
    const o: ShellOverlays = {
    newObject: () => push("object", {}),
    askDetails: (q) => push("details", q),
    askOpen: askKey !== null,
    toggleAsk: () => { if (askRef.current !== null) drop(askRef.current); else o.openAsk(); },
    openPalette: () => setPaletteOpen(true),
    newList: (objectId) => push("list", objectId ? { objectId } : {}),
    openShortcuts: () => { setPaletteOpen(false); setShortcutsOpen(true); },
    peekRecord: (id, siblings, opts) => setPeeked({ id, siblings: siblings ?? [], ...(opts?.tab ? { tab: opts.tab } : {}) }),
    closePeek: () => setPeeked(null),
    createRecord: (q = {}) => push("create", q),
    compose: ({ html, fromAddress, ...q } = {}) => {
      if (emailHere(crmRef.current)) push("compose", { ...q, ...(html ? { html } : {}), ...(fromAddress ? { fromAddress } : {}) });
      else void inPhonesMail(crmRef.current, q);
    },
    newTask: (q = {}) => push("task", { recordIds: q.recordIds ?? [], ...(q.title ? { title: q.title } : {}) }),
    newNote: (q = {}) => push("note", q),
    logCall: (q = {}) => push("call", { recordIds: q.recordIds ?? [] }),
    askAboutCall: (q) => push("after", q),
    scanCard: (left) => push("scan", { left }),
    logActivity: (q = {}) => { const props = { ...q, recordIds: q.recordIds ?? q.edit?.recordIds ?? [] }; push("call", props); },
    openMeeting: (id) => push("meeting", { id }),
    openDuplicates: (objectId) => push("twins", { objectId }),
    askAbout: (context) => { about.current = context; },
    askContext: () => {
      const seen = contextOf(crmRef.current, routeRef.current, o.target());
      // a page that said what it's about knows better than its address does
      return about.current ? { ...about.current, ...(peekRef.current ? { recordId: peekRef.current.id } : {}), ...(seen.recordIds ? { recordIds: seen.recordIds } : {}) } : seen;
    },
    openAsk: (q = {}) => push("ask", { ...q, context: q.context ?? o.askContext() }),
    addToList: (recordIds, objectId) => push("toList", { recordIds, objectId }),
    runWorkflow: (q) => push("workflow", q),
    enroll: (recordIds) => push("enroll", { recordIds }),
    mergeRecords: (a, b) => push("merge", { a, ...(b ? { b } : {}) }),
    celebrate,
    setSelection: (sel) => { selection.current = sel && sel.recordIds.length ? sel : null; },
    target: () => {
      const sel = selection.current;
      if (sel) return { from: "selection", recordIds: sel.recordIds, entryIds: sel.entryIds ?? [], src: sel.src };
      if (peekRef.current) return { from: "peek", recordIds: [peekRef.current.id], entryIds: [], src: null };
      const r = routeRef.current;
      return r.page === "record" ? { from: "page", recordIds: [r.id], entryIds: [], src: null } : null;
    },
    research: (record) => push("research", { record, canWrite: crmRef.current.level({ objectId: record.objectId }) >= 2 }),
    deleteRecord: (id) => {
      const crm = crmRef.current, slug = crm.object(crm.peek(id)?.objectId ?? "")?.slug, p = peekRef.current, r = routeRef.current;
      void crm.act.deleteRecords([id]);
      if (p?.id === id) { const i = p.siblings.indexOf(id), next = p.siblings[i + 1] ?? p.siblings[i - 1]; setPeeked(next && i >= 0 ? { ...p, id: next } : null); }
      else if (r.page === "record" && r.id === id) go({ page: "object", slug: slug ?? r.slug });
    },
    paletteOpen,
    };
    return o;
  }, [push, drop, paletteOpen, askKey, celebrate]);

  const beside = useMemo<Peeked | null>(() => (peeked ? { ...peeked, close: () => setPeeked(null), go: (id) => setPeeked((p) => (p ? { ...p, id } : p)) } : null), [peeked]);
  useBackCloses(!!peeked, () => setPeeked(null), PEEK);   // on a phone it covers the page (every dialog says the same for itself: useFocusTrap)

  useEffect(() => (idle ? prefetchWhenIdle(OVERLAY_CHUNKS) : undefined), [idle]);

  return (
    <Ctx.Provider value={api}>
      <PeekCtx.Provider value={beside}>{children}</PeekCtx.Provider>
      {layers.map((l) => {
        const Dialog = DIALOGS[l.kind] as ComponentType<Record<string, unknown> & { onClose(): void }>;
        return (
          <ErrorBoundary key={l.key} inline floating name={`crm-${l.kind}`} onHome={() => drop(l.key)} homeLabel="Close">
            <Suspense fallback={<Arriving />}><Dialog {...l.props} onClose={() => drop(l.key)} /></Suspense>
          </ErrorBoundary>
        );
      })}
      {paletteOpen && <ErrorBoundary inline floating name="crm-palette" onHome={() => setPaletteOpen(false)} homeLabel="Close"><Suspense fallback={<Arriving />}><Palette onClose={() => setPaletteOpen(false)} /></Suspense></ErrorBoundary>}
      {shortcutsOpen && <ErrorBoundary inline floating name="crm-shortcuts" onHome={() => setShortcutsOpen(false)} homeLabel="Close"><Suspense fallback={<Arriving />}><Shortcuts onClose={() => setShortcutsOpen(false)} /></Suspense></ErrorBoundary>}
      {party > 0 && <Confetti key={party} onDone={() => setParty(0)} />}
    </Ctx.Provider>
  );
}

/* ---------------- confetti ---------------- */
const COLOURS = ["var(--brand-blue)", "var(--brand-violet)", "var(--brand-magenta)", "var(--st-done-fill)", "var(--warn)"];
/** A second and a half of confetti for a deal won. Nothing at all for people who ask for less motion. */
function Confetti({ onDone }: { onDone(): void }) {
  const calm = typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const done = useRef(onDone); done.current = onDone;
  useEffect(() => { const t = window.setTimeout(() => done.current(), calm ? 0 : 1700); return () => window.clearTimeout(t); }, [calm]);
  const bits = useMemo(() => Array.from({ length: 70 }, (_, i) => {
    const a = (i / 70) * Math.PI * 2, r = 160 + ((i * 53) % 220);
    return { x: Math.cos(a) * r, y: Math.sin(a) * r * 0.7 - 140, spin: ((i * 97) % 720) - 360, delay: (i % 7) * 12, colour: COLOURS[i % COLOURS.length], round: i % 3 === 0 };
  }), []);
  if (calm) return null;
  return (
    <div className="kcs-party" aria-hidden="true">
      {bits.map((b, i) => (
        <i key={i} data-round={b.round || undefined} style={{ background: b.colour, animationDelay: `${b.delay}ms`, "--x": `${b.x}px`, "--y": `${b.y}px`, "--spin": `${b.spin}deg` } as React.CSSProperties} />
      ))}
    </div>
  );
}
