/* ============================================================
   KANBO CRM views: the unsaved copy of a view. Changing a filter, a
   sort or a column changes your copy; the shared view stays as it was
   until you save. The copy outlives a trip to another page (it's kept
   for this tab), so nothing you set up is lost by looking elsewhere.
   When somebody else saves the view meanwhile, what you haven't touched
   is as they left it, here and in what you save.
   ============================================================ */
import { useCallback, useMemo, useSyncExternalStore } from "react";
import type { CrmView, Id, ViewColumn, ViewConfig } from "../../../../supabase/functions/_shared/crm/types";
import type { BoardConfig } from "./boardModel";
import { colKey } from "./columns";

export const EMPTY_CONFIG: BoardConfig = { columns: [], filter: null, sorts: [], groupBy: null };

/** The parts that mean something, so "never set", null, false and [] all read the same. */
function tidy(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(tidy);
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v).sort()) {
      // in a column's format "no" is an answer: no commas isn't the same as whatever settings say
      if (k === "format") { const f = (v as { format?: Record<string, unknown> }).format, set = Object.entries(f ?? {}).filter(([, x]) => x != null).sort(); if (set.length) out[k] = set.map(([a, b]) => `${a}=${String(b)}`); continue; }
      const x = tidy((v as Record<string, unknown>)[k]);
      if (x == null || x === false || (Array.isArray(x) && !x.length)) continue;
      out[k] = x;
    }
    return out;
  }
  return v;
}
/** An empty filter group is no filter. */
const canon = (c: ViewConfig): unknown => tidy({ ...c, filter: c.filter?.items.length ? c.filter : null });
export const sameConfig = (a: ViewConfig, b: ViewConfig): boolean => a === b || JSON.stringify(canon(a)) === JSON.stringify(canon(b));

/* ---------------- your changes, on top of what's saved now ---------------- */
type Key = keyof BoardConfig;
/** what two people can each want their own way, in the words for it */
const PARTS: Partial<Record<Key, string>> = { filter: "the filter", sorts: "the sort", groupBy: "the grouping" };
/** another grouping brings its own folded, hidden and ordered groups */
const GROUPING: Key[] = ["groupBy", "hiddenGroups", "collapsedGroups", "groupOrder", "hideEmptyGroups"];
/** Is one setting the same in both? (By its name, which `tidy` goes by.) */
const same = <T extends object>(a: T | undefined, b: T | undefined, k: string): boolean => {
  const of = (x: T | undefined) => { const v = (x as Record<string, unknown> | undefined)?.[k]; return JSON.stringify(tidy({ [k]: k === "filter" && !(v as BoardConfig["filter"])?.items.length ? null : v })); };
  return of(a) === of(b);
};
function columnsOnTop(was: ViewColumn[], mine: ViewColumn[], now: ViewColumn[]): ViewColumn[] {
  const by = (cs: ViewColumn[]) => new Map(cs.map((x) => [colKey(x.col), x])), w = by(was), m = by(mine), n = by(now);
  const keysIn = (cs: ViewColumn[], other: Map<string, ViewColumn>) => cs.map((x) => colKey(x.col)).filter((k) => other.has(k));
  // in my order if I moved any, else in theirs. What only the other has goes in after the column it follows there
  const first = keysIn(was, m).join() !== keysIn(mine, w).join() ? mine : now, second = (first === mine ? now : mine).map((x) => colKey(x.col));
  const keys = first.map((x) => colKey(x.col));
  second.forEach((k, i) => { if (!keys.includes(k)) keys.splice(keys.indexOf(second.slice(0, i).reverse().find((x) => keys.includes(x)) ?? "") + 1, 0, k); });
  return keys.flatMap((k) => {
    const a = w.get(k), x = m.get(k), y = n.get(k);
    if (a && (!x || !y)) return [];                                             // one of us took it out
    if (!x || !y) return [(x ?? y)!];
    const out = { ...y } as Record<string, unknown>;
    for (const p of Object.keys({ ...a, ...x })) if (!same(a, x, p)) out[p] = (x as unknown as Record<string, unknown>)[p];
    return [out as unknown as ViewColumn];
  });
}
/** `was` is what was saved when you began, `now` what's saved since. What you changed is yours and the rest is theirs; `both`: what you'd each changed, where it's yours that stays. */
export function onTop(was: BoardConfig, mine: BoardConfig, now: BoardConfig): { config: BoardConfig; both: string[] } {
  if (sameConfig(was, now)) return { config: mine, both: [] };
  const regrouped = !same(was, mine, "groupBy") ? mine : !same(was, now, "groupBy") ? now : null, out: Record<string, unknown> = {}, both: string[] = [];
  for (const k of Object.keys({ ...was, ...now, ...mine }) as Key[]) {
    out[k] = k === "columns" ? columnsOnTop(was.columns, mine.columns, now.columns) : (regrouped && GROUPING.includes(k) ? regrouped : same(was, mine, k) ? now : mine)[k];
    if (PARTS[k] && !same(was, mine, k) && !same(was, now, k) && !same(mine, now, k)) both.push(PARTS[k]!);
  }
  return { config: out as unknown as BoardConfig, both };
}

/* ---------------- the store ---------------- */
/** `base`: what was saved when `config` was made of it. `both`: as in onTop, from before that */
type Draft = { config: BoardConfig; kind?: CrmView["kind"]; base?: BoardConfig; both?: string[] };
const KEY = "kanbo.crm.view-drafts:";      // and whose they are: signing in as somebody else in this tab must not show them
const LIMIT = 40;
let drafts: Map<Id, Draft> | null = null, owner = "";
const subs = new Set<() => void>();

/** Says whose drafts these are. Another person's stay where they are, unread. */
export function draftsOf(me: Id): void { if (owner !== me) { owner = me; drafts = null; } }
function load(): Map<Id, Draft> {
  if (drafts) return drafts;
  drafts = new Map();
  try {
    const raw = JSON.parse(sessionStorage.getItem(KEY + owner) ?? "[]") as [Id, Draft][];
    if (Array.isArray(raw)) for (const [id, d] of raw) if (typeof id === "string" && d?.config && Array.isArray(d.config.columns)) drafts.set(id, d);
  } catch { /* a private window, or a stale shape: start clean */ }
  return drafts;
}
function write() {
  const all = [...load()].slice(-LIMIT);
  try { if (all.length) sessionStorage.setItem(KEY + owner, JSON.stringify(all)); else sessionStorage.removeItem(KEY + owner); } catch { /* nothing to keep it in */ }
  subs.forEach((f) => f());
}
export function setDraft(id: Id, d: Draft | null): void { const m = load(); m.delete(id); if (d) m.set(id, d); write(); }
export const getDraft = (id: Id): Draft | undefined => load().get(id);
const rebased = (d: Draft, saved: BoardConfig) => { const x = onTop(d.base ?? saved, d.config, saved); return { config: x.config, both: [...new Set([...(d.both ?? []), ...x.both])] }; };
/** What to save for your copy when `now` is what's there: yours on top of it. */
export function toSave(id: Id, now: Pick<CrmView, "config" | "kind">): { config: BoardConfig; kind: CrmView["kind"]; both: string[] } {
  const d = load().get(id), saved = now.config as BoardConfig;
  return { kind: d?.kind ?? now.kind, ...(d ? rebased(d, saved) : { config: saved, both: [] }) };
}
/** for tests */
export function resetDrafts(): void { drafts = null; try { sessionStorage.removeItem(KEY + owner); } catch { /* */ } subs.forEach((f) => f()); }

export interface ViewDraft {
  config: BoardConfig; kind: CrmView["kind"]; dirty: boolean;
  /** changes your copy; back to what's saved and it stops being unsaved */
  update(p: Partial<BoardConfig> | ((c: BoardConfig) => Partial<BoardConfig>)): void;
  setKind(k: CrmView["kind"], also?: Partial<BoardConfig>): void;
  discard(): void;
}
const subscribe = (cb: () => void) => { subs.add(cb); return () => { subs.delete(cb); }; };

export function useViewDraft(view: Pick<CrmView, "id" | "config" | "kind">, me: Id = ""): ViewDraft {
  draftsOf(me);
  const { id } = view;
  const get = useCallback(() => load().get(id), [id]);
  const draft = useSyncExternalStore(subscribe, get, get);
  return useMemo(() => {
    const saved = view.config as BoardConfig, mine = (d: Draft | undefined) => (d ? rebased(d, saved) : { config: saved, both: [] });
    const kind = draft?.kind ?? view.kind, { config } = mine(draft);
    const dirty = !!draft && (kind !== view.kind || !sameConfig(config, saved));
    const put = (from: Draft | undefined, p: (c: BoardConfig) => Partial<BoardConfig>, k: CrmView["kind"]) => {
      const cur = mine(from), next = { ...cur.config, ...p(cur.config) };
      setDraft(id, k === view.kind && sameConfig(next, saved) ? null : { config: next, base: saved, ...(cur.both.length ? { both: cur.both } : {}), ...(k !== view.kind ? { kind: k } : {}) });
    };
    return {
      config, kind, dirty,
      // read the newest copy, not the one this render saw: two changes in one go both count
      update: (p) => { const cur = load().get(id); put(cur, typeof p === "function" ? p : () => p, cur?.kind ?? view.kind); },
      setKind: (k, also) => put(load().get(id), () => also ?? {}, k),
      discard: () => setDraft(id, null),
    };
  }, [draft, id, view.config, view.kind]);
}

/* ---------------- the view you were last on ---------------- */
const LAST = "kanbo.crm.last-view.";
export function lastView(src: string): Id | null { try { return localStorage.getItem(LAST + src); } catch { return null; } }
export function rememberView(src: string, id: Id): void { try { localStorage.setItem(LAST + src, id); } catch { /* */ } }
