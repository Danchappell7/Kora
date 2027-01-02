/* ============================================================
   KANBO CRM — a campaign's draft: undo and redo over the whole of it,
   saved by itself a moment after each change, and never lost.
   Only what changed is sent, and only over the version it was made from.
   When a colleague has changed it meanwhile, different parts are put
   together and said; the same part is a choice, never a guess.
   ============================================================ */
import { useCallback, useEffect, useRef, useState } from "react";
import type { Campaign, IsoTime } from "../../../../supabase/functions/_shared/campaigns/types";
import { useToast } from "../../../components/Toast";
import { CrmError } from "../../data/backend";
import { useCrm, useWrong } from "../../data/store";
import { errorText } from "../email/lib";
import { useHistory } from "../workflows/history";
import { ASK_MS, same, within, workOf, type Work } from "./campaignModel";

export type SaveState = "saved" | "saving" | "failed";
/** a moment after the last change · how often a colleague's changes are looked for · a save that failed goes again by itself · a colleague at work on it is mentioned this often at most */
const WAIT_MS = 700, LOOK_MS = 30_000, AGAIN_MS = 15_000, SAID_MS = 60_000;
export const OFFLINE = "You’re offline, so this isn’t saved yet. It saves by itself when you’re back.";

/** What changes together: a colleague's new subject and my new picture are both kept, but two people's emails can't be mixed. */
interface Part { words: string; keys: (keyof Work)[] }
const PARTS: Part[] = [
  { words: "its name", keys: ["name"] }, { words: "who it’s from", keys: ["brandId"] }, { words: "the subject", keys: ["subject"] }, { words: "the preview text", keys: ["preview"] },
  { words: "the email", keys: ["design", "html"] }, { words: "who it’s for", keys: ["audience", "most"] },
];
const apart = (a: Work, b: Work): Part[] => PARTS.filter((p) => p.keys.some((k) => !same(a[k], b[k])));
const taking = (to: Work, from: Work, parts: Part[]): Work => ({ ...to, ...Object.fromEntries(parts.flatMap((p) => p.keys.map((k) => [k, from[k]]))) });
const changesOf = (now: Work, base: Work): Partial<Work> | null => {
  const ks = (Object.keys(now) as (keyof Work)[]).filter((k) => !same(now[k], base[k]));
  return ks.length ? Object.fromEntries(ks.map((k) => [k, now[k]])) : null;
};
const listed = (ps: Part[]): string => { const w = ps.map((p) => p.words); return w.length < 2 ? w.join("") : `${w.slice(0, -1).join(", ")} and ${w[w.length - 1]}`; };

/* What didn't save stays in this tab, under the person and the campaign, and is only ever offered back to whoever made it. */
const keep = (id: string) => `kanbo.crm.campaign-draft.${id}`;
const store = (id: string, p: Partial<Work> | null) => { try { if (p) sessionStorage.setItem(keep(id), JSON.stringify(p)); else sessionStorage.removeItem(keep(id)); } catch { /* storage is full or off: the page still has it */ } };
const stashed = (id: string, there: Work): Partial<Work> | null => {
  try {
    const got = JSON.parse(sessionStorage.getItem(keep(id)) ?? "null") as Partial<Work> | null;
    if (!got || typeof got !== "object") return null;
    const ks = (Object.keys(there) as (keyof Work)[]).filter((k) => k in got && !same(got[k], there[k]));
    return ks.length ? Object.fromEntries(ks.map((k) => [k, got[k]])) : null;
  } catch { return null; }
};

export interface Clash { work: Work; at: IsoTime; /** what they changed */ by: Part[]; /** what we both did */ both: Part[]; words: string }

export function useCampaign(first: Campaign, { readOnly = false, onMoved }: { readOnly?: boolean; /** it isn't a draft any more: somebody else has sent or scheduled it */ onMoved(c: Campaign, unsaved: boolean): void }) {
  const crm = useCrm(), toast = useToast(), { backend } = crm, id = first.id, mine = `${crm.me.id}.${id}`;
  const h = useHistory<Work>(workOf(first)), { set } = h;
  const [state, setState] = useState<SaveState>("saved"), [error, setError] = useWrong(null, "It didn’t save.");
  const [clash, setClash] = useState<Clash | null>(null), [gone, setGone] = useState(false);
  const [rescued, setRescued] = useState<Partial<Work> | null>(() => (readOnly ? null : stashed(mine, workOf(first))));
  const offered = useRef(rescued); offered.current = rescued;
  const now = useRef(h.value); now.current = h.value;
  /** what the server has, as far as we know, and its version */
  const base = useRef(h.value), stamp = useRef(first.updatedAt);
  /** what we sent and never heard back about: finding it there isn't a colleague's change */
  const sent = useRef<Work[]>([]);
  const busy = useRef<Promise<boolean> | null>(null), timer = useRef(0), choosing = useRef(false), moved = useRef(false), told = useRef(0);
  const tell = useRef(onMoved); tell.current = onMoved;
  choosing.current = !!clash;

  const put = useCallback((change: Partial<Work>, what: string, tag?: string) => {
    if (readOnly) return;
    const next = { ...now.current, ...change };
    if (!changesOf(next, now.current)) return;
    now.current = next; set(next, what, tag);
  }, [set, readOnly]);

  /** Keeps what hasn't saved in this tab, with anything from last time that hasn't been answered for yet. */
  const stash = useCallback(() => { const c = changesOf(now.current, base.current); if (c || offered.current) store(mine, { ...offered.current, ...c }); else store(mine, null); }, [mine]);

  /** How it is on the server, when that isn't the version we know. */
  const meet = useCallback((there: Campaign): "moved" | "together" | "choice" => {
    const theirs = workOf(there), mineNow = changesOf(now.current, base.current);
    if (there.kind !== "template" && there.status !== "draft") {
      moved.current = true; stash(); tell.current(there, !!mineNow);
      return "moved";
    }
    const ours = (p: Part) => sent.current.some((w) => p.keys.every((k) => same(w[k], theirs[k])));
    const by = apart(theirs, base.current).filter((p) => !ours(p)), changed = apart(now.current, base.current);
    const both = by.filter((p) => changed.includes(p) && p.keys.some((k) => !same(theirs[k], now.current[k])));
    if (both.length) { choosing.current = true; setClash({ work: theirs, at: there.updatedAt, by, both, words: listed(both) }); return "choice"; }
    base.current = theirs; stamp.current = there.updatedAt; sent.current = []; setClash(null); choosing.current = false;
    if (by.length) {
      const next = taking(now.current, theirs, by);
      now.current = next; set(next, "somebody else’s changes", "theirs");
      if (Date.now() - told.current > SAID_MS) toast.toast(`Somebody else changed ${listed(by)}. You’re seeing the latest.`);
      told.current = Date.now();
    }
    return "together";
  }, [stash, set, toast]);

  const save = useCallback(async (): Promise<boolean> => {
    setState("saving");
    try {
      if (navigator.onLine === false) throw new CrmError("OFFLINE", OFFLINE);   // said at once, not after several tries
      for (let tries = 0; ; tries++) {
        const work = now.current, change = changesOf(work, base.current);
        if (!change) break;
        sent.current = [...sent.current, work].slice(-5);
        try {
          const { updatedAt } = await within(ASK_MS, backend.mktSaveCampaign(id, change, stamp.current));
          base.current = work; stamp.current = updatedAt; sent.current = []; tries = 0;
        } catch (e) {
          const code = e instanceof CrmError ? e.code : null;
          if (tries > 4 || (code !== "CRM_CONFLICT" && code !== "CRM_INVALID")) throw e;
          const there = await within(ASK_MS, backend.mktCampaign(id));
          if (there.updatedAt === stamp.current && there.status === "draft") throw e;      // nobody has touched it: this is about what we sent
          if (meet(there) !== "together") { stash(); setError(null); setState("failed"); return false; }
        }
      }
      stash(); setError(null); setState("saved");
      return true;
    } catch (e) {
      stash();
      if (e instanceof CrmError && e.code === "CRM_NOT_FOUND") setGone(true);
      setError(errorText(e, "It didn’t save.")); setState("failed");
      return false;
    }
  }, [backend, id, stash, meet]);

  /** Everything written so far is on the server when this gives back true. */
  const flush = useCallback(async (): Promise<boolean> => {
    window.clearTimeout(timer.current);
    while (busy.current) await busy.current;
    if (readOnly || !changesOf(now.current, base.current)) return true;
    if (choosing.current || moved.current) return false;
    const one = save();
    busy.current = one;
    const ok = await one;
    busy.current = null;
    return ok ? flush() : false;      // something may have been written meanwhile
  }, [readOnly, save]);

  useEffect(() => {
    if (readOnly || clash || moved.current) return;
    if (!changesOf(h.value, base.current)) { window.clearTimeout(timer.current); if (!busy.current) { setState("saved"); setError(null); stash(); } return; }
    setState("saving");
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => { void flush(); }, WAIT_MS);
  }, [h.value, clash, flush, readOnly, stash]);
  // one that failed goes again by itself
  useEffect(() => {
    if (state !== "failed" || clash || gone || readOnly) return;
    const t = window.setTimeout(() => { void flush(); }, AGAIN_MS);
    return () => window.clearTimeout(t);
  }, [state, clash, gone, readOnly, flush]);

  // leaving the page, closing the tab, coming back online
  useEffect(() => {
    const unsaved = () => !readOnly && !moved.current && !!changesOf(now.current, base.current);
    const leaving = (e: BeforeUnloadEvent) => { if (!unsaved()) return; stash(); void flush(); e.preventDefault(); e.returnValue = ""; };
    const online = () => { void flush(); };
    window.addEventListener("beforeunload", leaving); window.addEventListener("online", online);
    return () => {
      window.removeEventListener("beforeunload", leaving); window.removeEventListener("online", online);
      if (!unsaved()) return;
      stash();
      void flush().then((ok) => { if (!ok && !moved.current) toast.error(`Your last changes to “${now.current.name}” didn’t save. Open it again in this tab to get them back.`); });
    };
  }, [flush, stash, readOnly, toast]);

  /** Has somebody else changed it, or sent it? True while it's still a draft (false: the page has moved on by itself). */
  const look = useCallback(async (): Promise<boolean> => {
    if (busy.current || moved.current) return !moved.current;
    const at = stamp.current, there = await backend.mktCampaign(id), left = there.kind !== "template" && there.status !== "draft";
    // (something of ours was saved while this was being read: then it's old news, not somebody's change)
    if (!busy.current && !moved.current && stamp.current === at && (left || there.updatedAt !== at)) meet(there);
    return !moved.current;
  }, [backend, id, meet]);
  /** For certain, when the answer to "send it" never came: false, it's on its way (the page moves on by itself). True, it's a draft, and its version has moved on, so that an order sent earlier is refused even if it only arrives now. */
  const settle = useCallback(async (): Promise<boolean> => {
    for (let tries = 0; ; tries++) {
      while (busy.current) await busy.current;
      const there = await backend.mktCampaign(id);
      if (there.status !== "draft") { if (!moved.current) meet(there); return false; }
      try {
        const { updatedAt } = await backend.mktSaveCampaign(id, { name: there.name }, there.updatedAt);
        meet({ ...there, updatedAt });
        return true;
      } catch (e) { if (tries > 4 || !(e instanceof CrmError) || (e.code !== "CRM_CONFLICT" && e.code !== "CRM_INVALID")) throw e; }
    }
  }, [backend, id, meet]);
  const others = crm.members.length > 1 && backend.kind !== "demo";
  useEffect(() => {
    if (!others || gone) return;
    const go = () => { if (document.visibilityState !== "hidden") look().catch(() => { /* next time */ }); };
    const t = window.setInterval(go, LOOK_MS);
    window.addEventListener("focus", go);
    return () => { window.clearInterval(t); window.removeEventListener("focus", go); };
  }, [look, others, gone]);

  const choose = useCallback((which: "mine" | "theirs") => {
    if (!clash) return;
    const { work, at, by, both } = clash, next = taking(now.current, work, which === "theirs" ? by : by.filter((p) => !both.includes(p)));
    base.current = work; stamp.current = at; choosing.current = false;
    if (changesOf(next, now.current)) { now.current = next; set(next, which === "theirs" ? "taking their changes" : "somebody else’s changes"); }
    setClash(null);
  }, [clash, set]);
  const recover = useCallback((use: boolean) => { const was = offered.current; offered.current = null; setRescued(null); if (use && was) put(was, "getting your changes back"); stash(); }, [put, stash]);
  /** it was deleted while it was open: made again from what's here */
  const revive = useCallback(async (): Promise<number> => {
    const { id: n } = await backend.mktSaveCampaign(null, { ...now.current, kind: first.kind === "template" ? "template" : "once" }, null);
    moved.current = true; store(mine, null);
    return n;
  }, [backend, first.kind, mine]);

  return { work: h.value, put, undo: h.undo, redo: h.redo, undoLabel: h.undoLabel, redoLabel: h.redoLabel, state, error, flush, look, settle, clash, choose, rescued, recover, gone, revive, /** the version what's saved has now */ stamp: () => stamp.current };
}
export type CampaignDraft = ReturnType<typeof useCampaign>;
