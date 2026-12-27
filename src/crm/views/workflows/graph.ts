/* ============================================================
   KANBO CRM — workflow graphs as data: every edit the canvas can make,
   as a pure function from one graph to the next (so undo is a list of
   graphs, and all of it can be tested without a screen).
   A graph is a tree: the trigger starts at `first`, and each block has
   named outcomes that lead to one block or to nothing.
   ============================================================ */
import type { WorkflowBlock, WorkflowGraph } from "../../../../supabase/functions/_shared/crm/types";

/** A place a block can go: under a block's outcome, or straight after the trigger (parent null). */
export interface Slot { parent: string | null; outcome: string }
export type OutcomesOf = (b: WorkflowBlock) => { id: string; label: string }[];
/** What copy holds: a block and what hangs off it, ids as they were. */
export interface Clip { root: string; blocks: Record<string, WorkflowBlock> }

export const slotKey = (s: Slot) => `${s.parent ?? ""}|${s.outcome}`;
export const sameSlot = (a: Slot | null, b: Slot | null) => !!a && !!b && a.parent === b.parent && a.outcome === b.outcome;
export const FIRST: Slot = { parent: null, outcome: "next" };

let seq = 0;
/** Short, unique in a graph, and safe in a token path. */
export function newBlockId(taken?: Record<string, unknown>): string {
  for (;;) {
    const id = `b${Date.now().toString(36).slice(-5)}${(seq++ % 1296).toString(36).padStart(2, "0")}${Math.random().toString(36).slice(2, 4)}`;
    if (!taken || !(id in taken)) return id;
  }
}

export function targetOf(g: WorkflowGraph, s: Slot): string | null {
  const id = s.parent === null ? g.first : g.blocks[s.parent]?.next[s.outcome] ?? null;
  return id && g.blocks[id] ? id : null;
}
function withTarget(g: WorkflowGraph, s: Slot, id: string | null): WorkflowGraph {
  if (s.parent === null) return { ...g, first: id };
  const p = g.blocks[s.parent];
  if (!p) return g;
  return { ...g, blocks: { ...g.blocks, [p.id]: { ...p, next: { ...p.next, [s.outcome]: id } } } };
}

/** Where a block hangs, or null when nothing leads to it. */
export function slotOf(g: WorkflowGraph, id: string): Slot | null {
  if (g.first === id) return FIRST;
  for (const b of Object.values(g.blocks)) {
    for (const [outcome, to] of Object.entries(b.next)) if (to === id) return { parent: b.id, outcome };
  }
  return null;
}

/** A block and everything under it, top first. Safe on a graph that loops back on itself. */
export function subtree(g: WorkflowGraph, id: string): string[] {
  const out: string[] = [], seen = new Set<string>(), todo = [id];
  while (todo.length) {
    const at = todo.shift()!;
    if (seen.has(at) || !g.blocks[at]) continue;
    seen.add(at); out.push(at);
    todo.push(...Object.values(g.blocks[at].next).filter((x): x is string => !!x));
  }
  return out;
}

/** Does a step take one of several paths, with a place under them for what follows whichever it was? (Not a loop: it repeats its one.) */
export const forks = (ways: { id: string }[]): boolean => ways.some((o) => o.id === "next") && !ways.some((o) => o.id === "each") && ways.some((o) => o.id !== "next" && o.id !== "error");
/** The outcome that carries the main path on: "next" when there is one, else the first. */
export function mainOutcome(b: WorkflowBlock, outcomes: OutcomesOf): string | null {
  const list = outcomes(b).filter((o) => o.id !== "error");
  return list.find((o) => o.id === "next")?.id ?? list[0]?.id ?? null;
}
/** The last open slot along a block's main path. */
export function tailSlot(g: WorkflowGraph, id: string, outcomes: OutcomesOf): Slot | null {
  const seen = new Set<string>();
  let at = id;
  for (;;) {
    const b = g.blocks[at];
    if (!b || seen.has(at)) return null;
    seen.add(at);
    const o = mainOutcome(b, outcomes);
    if (!o) return null;
    const next = targetOf(g, { parent: at, outcome: o });
    if (!next) return { parent: at, outcome: o };
    at = next;
  }
}
/** Where "add a step" goes when nothing in particular is selected: the end of the main path. */
export function endOfPath(g: WorkflowGraph, outcomes: OutcomesOf): Slot {
  return g.first && g.blocks[g.first] ? tailSlot(g, g.first, outcomes) ?? FIRST : FIRST;
}
/** Straight after a block (null: the trigger). */
export function slotAfter(g: WorkflowGraph, id: string | null, outcomes: OutcomesOf): Slot {
  if (id === null || !g.blocks[id]) return FIRST;
  return { parent: id, outcome: mainOutcome(g.blocks[id], outcomes) ?? "next" };
}

/** Every open or filled slot, in reading order. */
export function allSlots(g: WorkflowGraph, outcomes: OutcomesOf): Slot[] {
  const out: Slot[] = [FIRST];
  if (g.first) for (const id of subtree(g, g.first)) for (const o of outcomes(g.blocks[id])) out.push({ parent: id, outcome: o.id });
  return out;
}

/** Hang a block (and anything already under it in `blocks`) at a slot. What was there carries on after it. */
function graft(g: WorkflowGraph, s: Slot, root: string, blocks: Record<string, WorkflowBlock>, outcomes: OutcomesOf): WorkflowGraph {
  const after = targetOf(g, s);
  let next: WorkflowGraph = { ...g, blocks: { ...g.blocks, ...blocks } };
  next = withTarget(next, s, root);
  if (after) {
    const tail = tailSlot(next, root, outcomes);
    if (tail) next = withTarget(next, tail, after);
  }
  return next;
}

export function insertBlock(g: WorkflowGraph, s: Slot, block: WorkflowBlock, outcomes: OutcomesOf): WorkflowGraph {
  return graft(g, s, block.id, { [block.id]: block }, outcomes);
}

/** Drop blocks nothing leads to any more. */
export function prune(g: WorkflowGraph): WorkflowGraph {
  const live = new Set(g.first ? subtree(g, g.first) : []);
  const ids = Object.keys(g.blocks);
  if (ids.every((id) => live.has(id)) && (!g.first || live.has(g.first))) return g;
  return { ...g, first: g.first && live.has(g.first) ? g.first : null, blocks: Object.fromEntries(ids.filter((id) => live.has(id)).map((id) => [id, g.blocks[id]])) };
}

/** A path that isn't there any more (its case or answer was taken out) goes, with the steps under it. */
export function dropPaths(g: WorkflowGraph, id: string, outcomes: OutcomesOf): { graph: WorkflowGraph; removed: number } {
  const b = g.blocks[id];
  if (!b) return { graph: g, removed: 0 };
  const has = new Set(outcomes(b).map((o) => o.id)), next = Object.fromEntries(Object.entries(b.next).filter(([k]) => has.has(k)));
  if (Object.keys(next).length === Object.keys(b.next).length) return { graph: g, removed: 0 };
  const graph = prune({ ...g, blocks: { ...g.blocks, [id]: { ...b, next } } });
  return { graph, removed: Object.keys(g.blocks).length - Object.keys(graph.blocks).length };
}
/** Take one block out and close the gap: what follows it stays. A block with one path left hands that on too; with several,
 *  or a loop's inside, those go with it. Says how many went, so the screen can. */
export function removeBlock(g: WorkflowGraph, id: string, outcomes: OutcomesOf): { graph: WorkflowGraph; removed: number } {
  const b = g.blocks[id], s = slotOf(g, id);
  if (!b || !s) return { graph: g, removed: 0 };
  const after = targetOf(g, { parent: id, outcome: "next" });
  const ways = Object.entries(b.next).flatMap(([o, to]) => (o !== "error" && o !== "each" && o !== "next" && to && g.blocks[to] ? [to] : []));
  const keep = ways.length === 1 ? ways[0] : after;
  const rest: Record<string, WorkflowBlock> = { ...g.blocks };
  const before = Object.keys(rest).length;
  delete rest[id];
  let next = withTarget({ ...g, blocks: rest }, s, keep);
  const tail = keep && after && keep !== after ? tailSlot(next, keep, outcomes) : null;
  if (tail) next = withTarget(next, tail, after);
  const graph = prune(next);
  return { graph, removed: before - Object.keys(graph.blocks).length };
}
export function removeSubtree(g: WorkflowGraph, id: string): { graph: WorkflowGraph; removed: number } {
  const s = slotOf(g, id);
  if (!s) return { graph: g, removed: 0 };
  const graph = prune(withTarget(g, s, null));
  return { graph, removed: Object.keys(g.blocks).length - Object.keys(graph.blocks).length };
}

/** Can the block (with everything under it) go there? Not inside itself, and not where it already is. */
export function canMove(g: WorkflowGraph, id: string, to: Slot): boolean {
  const from = slotOf(g, id);
  if (!from || sameSlot(from, to)) return false;
  return to.parent === null || !subtree(g, id).includes(to.parent);
}
export function moveSubtree(g: WorkflowGraph, id: string, to: Slot, outcomes: OutcomesOf): WorkflowGraph {
  if (!canMove(g, id, to)) return g;
  return graft(withTarget(g, slotOf(g, id)!, null), to, id, {}, outcomes);
}
/** A block and what's inside it (its own paths, a loop's steps), without what follows it. */
export function withInside(g: WorkflowGraph, id: string, outcomes: OutcomesOf): string[] {
  const b = g.blocks[id], after = b && mainOutcome(b, outcomes) === "next" ? targetOf(g, { parent: id, outcome: "next" }) : null;
  const follows = new Set(after ? subtree(g, after) : []);
  return subtree(g, id).filter((x) => x === id || !follows.has(x));
}
/** Move the block alone, with what's inside it: the gap closes behind it. */
export function moveBlock(g: WorkflowGraph, id: string, to: Slot, outcomes: OutcomesOf): WorkflowGraph {
  const b = g.blocks[id], from = slotOf(g, id);
  if (!b || !from || sameSlot(from, to) || to.parent === id) return g;
  const main = mainOutcome(b, outcomes);
  // a block that branches can't leave its branches behind, and with no place for what follows them it's all of it
  if (main !== "next" && Object.entries(b.next).some(([o, t]) => t && o !== main)) return moveSubtree(g, id, to, outcomes);
  if (to.parent !== null && withInside(g, id, outcomes).includes(to.parent)) return g;
  const lifted = withTarget(withTarget(g, from, main ? targetOf(g, { parent: id, outcome: main }) : null), { parent: id, outcome: main ?? "next" }, null);
  return graft(lifted, to, id, {}, outcomes);
}

export function copyBlock(g: WorkflowGraph, id: string, whole: boolean): Clip | null {
  const b = g.blocks[id];
  if (!b) return null;
  if (!whole) return { root: id, blocks: { [id]: { ...b, next: {} } } };
  return { root: id, blocks: Object.fromEntries(subtree(g, id).map((x) => [x, g.blocks[x]])) };
}
/** Fresh ids for a clip, with the tokens inside it pointing at the copies. */
export function renew(clip: Clip, taken: Record<string, unknown>): Clip {
  const ids = new Map<string, string>(), used: Record<string, unknown> = { ...taken };
  for (const id of Object.keys(clip.blocks)) { const n = newBlockId(used); ids.set(id, n); used[n] = true; }
  const swap = (v: unknown): unknown => {
    if (typeof v === "string") {
      let s = v;
      for (const [a, b] of ids) if (s.includes(a)) s = s.split(a).join(b);
      return s;
    }
    if (Array.isArray(v)) return v.map(swap);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, swap(x)]));
    return v;
  };
  const blocks: Record<string, WorkflowBlock> = {};
  for (const [id, b] of Object.entries(clip.blocks)) {
    const n = ids.get(id)!;
    blocks[n] = {
      ...b, id: n, config: swap(b.config) as Record<string, unknown>,
      next: Object.fromEntries(Object.entries(b.next).map(([o, t]) => [o, t ? ids.get(t) ?? null : null])),
    };
  }
  return { root: ids.get(clip.root)!, blocks };
}
export function pasteClip(g: WorkflowGraph, s: Slot, clip: Clip, outcomes: OutcomesOf): { graph: WorkflowGraph; id: string } {
  const c = renew(clip, g.blocks);
  return { graph: graft(g, s, c.root, c.blocks, outcomes), id: c.root };
}

export function patchBlock(g: WorkflowGraph, id: string, patch: Partial<WorkflowBlock>): WorkflowGraph {
  const b = g.blocks[id];
  return b ? { ...g, blocks: { ...g.blocks, [id]: { ...b, ...patch } } } : g;
}

/** The blocks that have certainly run before this one, nearest last: its ancestors. */
export function upstream(g: WorkflowGraph, id: string): WorkflowBlock[] {
  const out: WorkflowBlock[] = [], seen = new Set<string>();
  let at: string | null = id;
  while (at && !seen.has(at)) {
    seen.add(at);
    const s: Slot | null = slotOf(g, at);
    at = s?.parent ?? null;
    if (at && g.blocks[at]) out.unshift(g.blocks[at]);
  }
  return out;
}
/** The loops this block runs inside, outermost first. */
export function loopsAround(g: WorkflowGraph, id: string): WorkflowBlock[] {
  const out: WorkflowBlock[] = [], seen = new Set<string>();
  let at: string | null = id;
  while (at && !seen.has(at)) {
    seen.add(at);
    const s: Slot | null = slotOf(g, at);
    if (s?.parent && s.outcome === "each") out.unshift(g.blocks[s.parent]);
    at = s?.parent ?? null;
  }
  return out;
}

/** The same graph, whatever order its keys were written in. */
export function sameGraph(a: WorkflowGraph | null, b: WorkflowGraph | null): boolean {
  return a === b || (!!a && !!b && canon(bare(a)) === canon(bare(b)));
}
/** Nothing at all different, the webhook test included: has this very draft been saved? */
/** The header values the server takes out of a web request step and keeps to itself (crm_hide_headers). */
export const hides = (key: string) => !["accept", "accept-language", "content-type", "user-agent"].includes(key.trim().toLowerCase());
/** The graph as it comes back once saved: a value that's kept out of sight leaves only the fact that there is one. */
export function hushed(g: WorkflowGraph): WorkflowGraph {
  let any = false;
  const blocks = Object.fromEntries(Object.entries(g.blocks).map(([id, b]) => {
    if (b.type !== "http_request" || !Array.isArray(b.config.headers)) return [id, b];
    const headers = (b.config.headers as { key?: string; value?: unknown }[]).map((h) => {
      const v = String(h?.value ?? "");
      if (!v.trim() || v.includes("{{") || !h.key?.trim() || !hides(h.key)) return h;
      any = true;
      return { key: h.key, value: "", secret: true };
    });
    return [id, { ...b, config: { ...b.config, headers } }];
  }));
  return any ? { ...g, blocks } : g;
}
export const sameExactly = (a: WorkflowGraph | null, b: WorkflowGraph | null): boolean => a === b || (!!a && !!b && canon(a) === canon(b));
/** Without the last webhook test, which helps with building and changes nothing about how it runs. */
export function bare(g: WorkflowGraph): WorkflowGraph {
  if (!g.trigger?.config || !("sample" in g.trigger.config)) return g;
  const { sample: _sample, ...config } = g.trigger.config;
  return { ...g, trigger: { ...g.trigger, config } };
}
function canon(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canon).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.entries(v).filter(([, x]) => x !== undefined && x !== null).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => `${k}:${canon(x)}`).join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}
/** How many steps differ between two graphs: "3 changes since version 4". */
export function countChanges(a: WorkflowGraph, b: WorkflowGraph): number {
  let n = canon(bare(a).trigger) === canon(bare(b).trigger) ? 0 : 1;
  for (const id of new Set([...Object.keys(a.blocks), ...Object.keys(b.blocks)])) {
    if (!a.blocks[id] || !b.blocks[id] || canon(a.blocks[id]) !== canon(b.blocks[id])) n++;
  }
  return n || (canon({ f: a.first }) === canon({ f: b.first }) ? 0 : 1);
}
