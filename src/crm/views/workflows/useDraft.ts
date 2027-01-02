/* ============================================================
   KANBO CRM — a workflow's draft: undo and redo over it, saved by itself
   a moment after each change, and never lost. A save that fails is kept
   in this tab and offered again; someone else's edit is noticed.
   ============================================================ */
import { useCallback, useEffect, useRef, useState } from "react";
import type { Id, Workflow, WorkflowGraph, WorkflowVersion } from "../../../../supabase/functions/_shared/crm/types";
import { useToast } from "../../../components/Toast";
import { WorkflowChanged } from "../../data/backend";
import { useCrm, useWrong } from "../../data/store";
import { hushed, sameExactly } from "./graph";
import { useHistory } from "./history";

export type SaveState = "saved" | "saving" | "failed";
const WAIT_MS = 700;
/** Live updates say when a teammate has saved a workflow. One can get lost, so an open one is read again this often too, and before each save. */
const LOOK_MS = 30_000;
/** A teammate at work on it saves every second or so: said once, and again only after they've left it alone this long. */
const SAID_MS = 60_000;
/** `id` here is the person's and the workflow's: a draft that didn't save is only ever offered back to whoever made it */
const keep = (id: string) => `kanbo.crm.workflow-draft.${id}`;
const stash = (id: string, g: WorkflowGraph) => { try { sessionStorage.setItem(keep(id), JSON.stringify(g)); } catch { /* storage is full or off: the page still has it */ } };
const forget = (id: string) => { try { sessionStorage.removeItem(keep(id)); } catch { /* nothing to forget */ } };
const stashed = (id: string): WorkflowGraph | null => {
  try { const g = JSON.parse(sessionStorage.getItem(keep(id)) ?? "null") as WorkflowGraph | null; return g && typeof g === "object" && g.trigger && g.blocks ? g : null; } catch { return null; }
};

export function useDraft(wf: Workflow, readOnly: boolean) {
  const crm = useCrm(), toast = useToast(), { backend } = crm;
  const id = wf.id, mine = `${crm.me.id}.${id}`;
  const h = useHistory<WorkflowGraph>(wf.draft);
  const [state, setState] = useState<SaveState>("saved");
  const [error, setError] = useWrong(null, "It didn’t save.");
  /** someone else's draft, waiting for a choice */
  const [theirs, setTheirs] = useState<WorkflowGraph | null>(null);
  const [rescued, setRescued] = useState<WorkflowGraph | null>(() => { const g = readOnly ? null : stashed(mine); return g && !sameExactly(g, wf.draft) ? g : null; });
  const now = useRef(h.value); now.current = h.value;
  const name = useRef(wf.name); name.current = wf.name;
  const saved = useRef(wf.draft);
  const sent = useRef<WorkflowGraph[]>([wf.draft]);
  const busy = useRef<Promise<boolean> | null>(null);
  const timer = useRef(0);

  const { swap, set } = h;
  /** the last save stopped at a teammate's changes */
  const met = useRef(false);
  const strange = useCallback((d: WorkflowGraph) => !sent.current.some((g) => sameExactly(g, d) || sameExactly(hushed(g), d)), []);
  /** a draft that isn't ours: shown if there's nothing here to lose, or else a choice */
  const told = useRef(0);
  const meet = useCallback((d: WorkflowGraph) => {
    if (now.current !== saved.current) return setTheirs(d);
    sent.current = [d]; saved.current = d; now.current = d;
    set(d, "someone else's changes", "theirs");
    if (Date.now() - told.current > SAID_MS) toast.toast(`Someone else changed ${name.current}. You're seeing the latest.`);
    told.current = Date.now();
  }, [set, toast]);
  /** `sure`: look at what's saved even with nothing to save, for publishing */
  const flush = useCallback(async (sure = false): Promise<boolean> => {
    window.clearTimeout(timer.current);
    while (busy.current) await busy.current;
    const g = now.current;
    met.current = false;
    if (readOnly || (g === saved.current && !sure)) return true;
    const one = (async () => {
      setState("saving");
      try {
        if (navigator.onLine === false) throw new Error("You're offline, so this isn't saved yet. It saves by itself when you're back.");   // said at once, not after several tries
        // (a save with nothing in it only reads)
        let there: Workflow | undefined = await backend.saveWorkflow({ id }), back: WorkflowGraph | undefined;
        for (let tries = 0; ; tries++) {
          if (there?.draft && strange(there.draft)) {
            met.current = true;
            const clean = now.current === saved.current;
            if (!clean) stash(mine, now.current);
            meet(there.draft); setError(null); setState(clean ? "saved" : "failed");
            return false;
          }
          if (g === saved.current) { setState("saved"); return true; }
          if (!tries) sent.current = [...sent.current, g].slice(-40);
          // only over the one just looked at: if somebody saved in between, theirs is looked at first (a new name isn't new steps, so it goes again)
          try { back = (await backend.saveWorkflow({ id, draft: g, basedOn: there?.updatedAt }))?.draft; break; }
          catch (e) { if (!(e instanceof WorkflowChanged) || tries > 8) throw e; there = e.workflow; }
        }
        const quiet = hushed(g);
        saved.current = g;
        // a key typed into a header is out of sight from here on
        if (quiet !== g && back && sameExactly(back, quiet) && now.current === g) { sent.current = [...sent.current, back].slice(-40); saved.current = back; now.current = back; swap(back); } forget(mine); setError(null); setState("saved");
        return true;
      } catch (e) {
        stash(mine, now.current);
        setError(e instanceof Error && e.message ? e.message : "It didn't save."); setState("failed");
        return false;
      }
    })();
    busy.current = one;
    const ok = await one;
    busy.current = null;
    return ok && now.current !== saved.current ? flush() : ok;
  }, [backend, id, mine, readOnly, swap, strange, meet]);

  useEffect(() => {
    if (readOnly || h.value === saved.current) { if (!busy.current && h.value === saved.current) { window.clearTimeout(timer.current); setState((s) => (s === "failed" ? "saved" : s)); } return; }
    setState("saving");
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => { void flush(); }, WAIT_MS);
  }, [h.value, flush, readOnly]);

  // leaving the page, closing the tab, coming back online
  useEffect(() => {
    const leaving = (e: BeforeUnloadEvent) => { if (now.current === saved.current || readOnly) return; stash(mine, now.current); void flush(); e.preventDefault(); e.returnValue = ""; };
    const online = () => { void flush(); };
    window.addEventListener("beforeunload", leaving);
    window.addEventListener("online", online);
    return () => {
      window.removeEventListener("beforeunload", leaving);
      window.removeEventListener("online", online);
      if (now.current !== saved.current && !readOnly) void flush().then((ok) => { if (!ok) toast.error(`Your last changes to ${name.current} didn't save. Open it again in this tab to get them back.`); });
    };
  }, [flush, mine, readOnly, toast]);

  // the model came back with a draft: one of ours, or someone else's?
  useEffect(() => { if (strange(wf.draft)) { if (busy.current) setTheirs(wf.draft); else meet(wf.draft); } }, [wf.draft, strange, meet]);
  const { model } = crm.act, others = crm.members.length > 1 && backend.kind !== "demo";
  useEffect(() => {
    if (!others) return;
    const look = () => { if (document.visibilityState !== "hidden" && !busy.current) model(async () => { /* only to read it all again */ }).catch(() => { /* next time */ }); };
    const t = window.setInterval(look, LOOK_MS);
    window.addEventListener("focus", look);
    return () => { window.clearInterval(t); window.removeEventListener("focus", look); };
  }, [model, others]);

  const choose = useCallback((which: "mine" | "theirs") => {
    if (!theirs) return;
    sent.current = [...sent.current, theirs].slice(-40);
    if (which === "theirs") { saved.current = theirs; set(theirs, "taking their changes"); } else { saved.current = theirs; window.setTimeout(() => { void flush(); }, 0); }
    setTheirs(null);
  }, [theirs, set, flush]);
  /** an old version into the draft: saved by the server, and one step to undo here */
  const restore = useCallback(async (v: WorkflowVersion) => {
    if (!(await flush())) throw new Error("Your last changes didn't save, so nothing was put back. Try again.");
    sent.current = [...sent.current, v.graph].slice(-40);
    const { draft } = await backend.restoreVersion(id, v.version);
    sent.current = [...sent.current, draft].slice(-40); saved.current = draft; now.current = draft;
    set(draft, `putting version ${v.version} back`);
  }, [backend, flush, id, set]);
  const recover = useCallback((use: boolean) => { if (use && rescued) set(rescued, "getting your changes back"); else forget(mine); setRescued(null); }, [rescued, set, mine]);

  return { ...h, state, error, flush, theirs, choose, rescued, recover, restore, met: () => met.current };
}
export type Draft = ReturnType<typeof useDraft>;
