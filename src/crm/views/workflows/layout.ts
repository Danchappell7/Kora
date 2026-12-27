/* ============================================================
   KANBO CRM — where everything on the workflow canvas goes. A tidy
   tree from the trigger down: a single path runs straight, branches
   sit side by side and meet again above what's afterwards, an "if it
   fails" path goes to the right of the main one, and a loop is a box
   with its steps inside.
   Pure: a graph in, positions out (px, from 0,0), so it's tested.
   ============================================================ */
import type { WorkflowGraph } from "../../../../supabase/functions/_shared/crm/types";
import { FIRST, forks, sameSlot, slotKey, targetOf, type OutcomesOf, type Slot } from "./graph";

export const NODE_W = 272, NODE_H = 64;
const GAP_Y = 52;            // between a block and the next one, room for the +
const BRANCH_Y = 100;         // with a branch label too
const JOIN_Y = 36;            // from the lowest of a step's paths to where they meet again
const AFTER_Y = 20;           // and on to the + there, while nothing follows
const GAP_X = 48;
const LOOP_PAD = 20, LOOP_FOOT = 34;
const END_W = 176, END_H = 32;

export interface NodeBox { id: string | null /* null: the trigger */; x: number; y: number; w: number; h: number; depth: number; order: number }
export interface LoopBox { id: string; x: number; y: number; w: number; h: number }
export interface Edge { slot: Slot; to: string | null; d: string; label: string | null; tone: "plain" | "error"; labelX: number; labelY: number }
/** From the end of one of a step's paths to where they meet again, above what's afterwards. */
export interface Join { from: Slot; /** the step whose paths they are */ to: string; d: string }
/** Where a + goes; `end` when nothing follows yet. `after`: what follows a step's paths, whichever is taken. `joined`: the path goes on from here to where it meets the others. */
export interface SlotBox { slot: Slot; x: number; y: number; end: boolean; after?: boolean; joined?: boolean }
export interface Layout { nodes: NodeBox[]; loops: LoopBox[]; edges: Edge[]; joins: Join[]; slots: SlotBox[]; width: number; height: number }

/** where a path stops, for the line on to what's afterwards */
interface End { slot: Slot; x: number; y: number }
interface Part { w: number; h: number; /** the centre line, from the part's left */ cx: number; put(x: number, y: number, depth: number): End[] }

/** `open`: steps can be added, so the places for them are drawn too. */
export function layoutGraph(g: WorkflowGraph, outcomes: OutcomesOf, open = true): Layout {
  const out: Layout = { nodes: [], loops: [], edges: [], joins: [], slots: [], width: 0, height: 0 };
  const seen = new Set<string>();
  let order = 0;

  const node = (id: string | null, x: number, y: number, depth: number) => out.nodes.push({ id, x, y, w: NODE_W, h: NODE_H, depth, order: order++ });

  /** what hangs from one outcome: the next block, or an open end */
  const under = (slot: Slot): Part => {
    const id = targetOf(g, slot);
    // (with a + there, the line goes on from under it)
    if (!id || seen.has(id)) return { w: END_W, h: END_H, cx: END_W / 2, put: (x, y) => (id ? [] : [{ slot, x: x + END_W / 2, y: y + (open ? END_H - 2 : 4) }]) };
    return block(id);
  };

  const wire = (slot: Slot, x1: number, y1: number, x2: number, y2: number, label: string | null, after?: boolean) => {
    const to = targetOf(g, slot);
    const tone = slot.outcome === "error" ? "error" : "plain";
    const endY = to ? y2 : y2 + END_H / 2 - 12;
    out.edges.push({ slot, to, d: elbow(x1, y1, x2, endY), label, tone, labelX: x2, labelY: y1 + 38 });
    out.slots.push({ slot, x: x2, y: to ? y2 - GAP_Y / 2 : y2 + END_H / 2, end: !to, ...(after ? { after } : {}) });
  };

  function block(id: string): Part {
    seen.add(id);
    const b = g.blocks[id];
    const all = outcomes(b);
    const loop = all.some((o) => o.id === "each");
    const body = loop ? under({ parent: id, outcome: "each" }) : null;
    // what follows a step's own paths goes under them all. With nothing there, it's only worth drawing where a step can be added
    const fork = forks(all), then: Slot = { parent: id, outcome: "next" }, thenTo = fork ? targetOf(g, then) : null;
    const outs = all.filter((o) => o.id !== "each" && !(fork && o.id === "next"));
    const kids = outs.map((o) => ({ o, slot: { parent: id, outcome: o.id } as Slot, part: under({ parent: id, outcome: o.id }) }));
    const after = fork && (open || thenTo) ? under(then) : null, afterY = thenTo ? BRANCH_Y : AFTER_Y;
    const branches = kids.length > 1;
    const gapY = branches ? BRANCH_Y : GAP_Y;

    // the block itself: a card, or for a loop a box around the card and its steps
    const headCx = body ? Math.max(NODE_W / 2, body.cx) + LOOP_PAD : NODE_W / 2;
    const headW = body ? headCx + Math.max(NODE_W / 2, body.w - body.cx) + LOOP_PAD : NODE_W;
    const headH = body ? LOOP_PAD + NODE_H + GAP_Y + body.h + LOOP_FOOT : NODE_H;

    // children side by side
    const offs: number[] = [];
    let w = 0;
    kids.forEach((k, i) => { offs[i] = w; w += k.part.w + (i < kids.length - 1 ? GAP_X : 0); });
    // the line runs down through "next"; a true fork sits over the middle of its branches
    const main = kids.findIndex((k) => k.o.id === "next");
    const ways = kids.filter((k) => k.o.id !== "error");
    let kidsCx = 0;
    if (main >= 0) kidsCx = offs[main] + kids[main].part.cx;
    else if (ways.length) {
      const a = kids.indexOf(ways[0]), z = kids.indexOf(ways[ways.length - 1]);
      kidsCx = (offs[a] + kids[a].part.cx + offs[z] + kids[z].part.cx) / 2;
    }
    const cx = Math.max(headCx, kidsCx, after?.cx ?? 0);
    const width = cx + Math.max(headW - headCx, w - kidsCx, after ? after.w - after.cx : 0);
    const kidsH = kids.reduce((m, k) => Math.max(m, k.part.h), 0);
    return {
      w: width, h: headH + (kids.length ? gapY + kidsH : 0) + (after ? JOIN_Y + afterY + after.h : 0), cx,
      put(x, y, depth) {
        const mid = x + cx;
        if (body) {
          const lx = mid - headCx;
          out.loops.push({ id, x: lx, y, w: headW, h: headH });
          node(id, mid - NODE_W / 2, y + LOOP_PAD, depth);
          const by = y + LOOP_PAD + NODE_H + GAP_Y;
          wire({ parent: id, outcome: "each" }, mid, y + LOOP_PAD + NODE_H, mid, by, null);
          body.put(mid - body.cx, by, depth + 1);
        } else node(id, mid - NODE_W / 2, y, depth);
        const x0 = mid - kidsCx, ky = y + headH + gapY;
        const ends = kids.flatMap((k, i) => {
          const kx = x0 + offs[i];
          wire(k.slot, mid, y + headH, kx + k.part.cx, ky, branches ? k.o.label : null);
          return k.part.put(kx, ky, depth + 1);
        });
        if (!after) return ends;
        const meet = ky + kidsH + JOIN_Y;
        for (const e of ends) out.joins.push({ from: e.slot, to: id, d: gather(e.x, e.y, mid, meet) });
        wire(then, mid, meet, mid, meet + afterY, thenTo ? all.find((o) => o.id === "next")!.label : null, true);
        return after.put(mid - after.cx, meet + afterY, depth + 1);
      },
    };
  }

  const rest = under(FIRST);
  const cx = Math.max(NODE_W / 2, rest.cx);
  node(null, cx - NODE_W / 2, 0, 0);
  wire(FIRST, cx, NODE_H, cx, NODE_H + GAP_Y, null);
  rest.put(cx - rest.cx, NODE_H + GAP_Y, 1);
  out.width = cx + Math.max(NODE_W / 2, rest.w - rest.cx);
  out.height = NODE_H + GAP_Y + rest.h;
  const joined = new Set(out.joins.map((j) => slotKey(j.from)));
  for (const s of out.slots) if (s.end && joined.has(slotKey(s.slot))) s.joined = true;
  return out;
}

/** Down, across, down, with rounded corners. */
export function elbow(x1: number, y1: number, x2: number, y2: number): string {
  if (Math.abs(x1 - x2) < 1) return `M${r1(x1)} ${r1(y1)}V${r1(y2)}`;
  const turn = y1 + 16, dir = x2 > x1 ? 1 : -1;
  const r = Math.min(8, Math.abs(x2 - x1) / 2, 16);
  return `M${r1(x1)} ${r1(y1)}V${r1(turn - r)}Q${r1(x1)} ${r1(turn)} ${r1(x1 + dir * r)} ${r1(turn)}H${r1(x2 - dir * r)}Q${r1(x2)} ${r1(turn)} ${r1(x2)} ${r1(turn + r)}V${r1(y2)}`;
}
/** Down first, then across just above where a step's paths meet, and into the middle. */
export function gather(x1: number, y1: number, x2: number, y2: number): string {
  if (Math.abs(x1 - x2) < 1) return `M${r1(x1)} ${r1(y1)}V${r1(y2)}`;
  const turn = y2 - 10, dir = x2 > x1 ? 1 : -1, r = Math.min(8, Math.abs(x2 - x1) / 2);
  return `M${r1(x1)} ${r1(y1)}V${r1(turn - r)}Q${r1(x1)} ${r1(turn)} ${r1(x1 + dir * r)} ${r1(turn)}H${r1(x2 - dir * r)}Q${r1(x2)} ${r1(turn)} ${r1(x2)} ${r1(turn + r)}V${r1(y2)}`;
}
const r1 = (n: number) => Math.round(n * 10) / 10;

/* ---------- the view: pan and zoom ---------- */
export interface View { x: number; y: number; k: number }
export const MIN_ZOOM = 0.15, MAX_ZOOM = 1.75;
export const clampZoom = (k: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, k));

/** Everything in sight, centred, never larger than life. `pad` leaves room for the controls. */
export function fitView(l: { width: number; height: number }, box: { width: number; height: number }, pad = 48): View {
  if (!box.width || !box.height) return { x: pad, y: pad, k: 1 };
  const k = clampZoom(Math.min(1, (box.width - pad * 2) / Math.max(1, l.width), (box.height - pad * 2) / Math.max(1, l.height)));
  const free = box.height - l.height * k, top = box.width < 600 ? 68 : pad;   // clear of the buttons over the canvas
  return { k, x: Math.round((box.width - l.width * k) / 2), y: Math.round(Math.max(top, Math.min(free / 2, pad + 24))) };
}
/** Readable first: the trigger at the top, at full size when it fits the width, for opening a workflow. */
export function openView(l: Layout, box: { width: number; height: number }): View {
  const all = fitView(l, box);
  if (all.k >= 0.7) return all;
  const k = Math.max(0.7, Math.min(1, (box.width - 32) / Math.max(NODE_W + 32, Math.min(l.width, NODE_W * 2.5))));
  const t = l.nodes[0];
  return { k, x: Math.round(box.width / 2 - (t.x + t.w / 2) * k), y: box.width < 600 ? 68 : 48 };
}
/** Zoom about a point on the screen, which stays put. */
export function zoomAt(v: View, k: number, px: number, py: number): View {
  const next = clampZoom(k);
  return { k: next, x: px - ((px - v.x) / v.k) * next, y: py - ((py - v.y) / v.k) * next };
}
/** The smallest move that brings a node into view, clear of the edges. */
export function reveal(v: View, n: { x: number; y: number; w: number; h: number }, box: { width: number; height: number }, pad = 40): View {
  const l = n.x * v.k + v.x, t = n.y * v.k + v.y, r = l + n.w * v.k, b = t + n.h * v.k;
  let { x, y } = v;
  if (l < pad) x += pad - l; else if (r > box.width - pad) x -= Math.min(r - (box.width - pad), l - pad);
  if (t < pad) y += pad - t; else if (b > box.height - pad) y -= Math.min(b - (box.height - pad), t - pad);
  return x === v.x && y === v.y ? v : { ...v, x, y };
}

/** Arrow keys on the canvas: up to what leads here, down to what follows, across to the next branch. */
export function neighbour(l: Layout, g: WorkflowGraph, id: string | null, key: "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight"): string | null | undefined {
  const at = l.nodes.find((n) => n.id === id);
  if (!at) return l.nodes[0]?.id;
  if (key === "ArrowUp") {
    const e = l.edges.find((x) => x.to === id);
    return id === null || !e ? undefined : e.slot.parent;
  }
  if (key === "ArrowDown") {
    // into a loop, or the first of a step's own paths, before what comes after them
    const down = l.edges.filter((e) => e.slot.parent === id && e.to), inside = (o: string) => o !== "next" && o !== "error";
    const to = (down.find((e) => inside(e.slot.outcome)) ?? down.find((e) => e.slot.outcome === "next") ?? down[0])?.to;
    if (to) return to;
    // the last step of a path: on to where it meets the others
    for (let j = l.joins.find((x) => x.from.parent === id); j;) {
      const then: Slot = { parent: j.to, outcome: "next" }, e = l.edges.find((x) => sameSlot(x.slot, then));
      if (e?.to) return e.to;
      j = l.joins.find((x) => sameSlot(x.from, then));
    }
    return undefined;
  }
  // across: the nearest block to that side, favouring the same height
  const dir = key === "ArrowRight" ? 1 : -1;
  let best: NodeBox | null = null, cost = Infinity;
  for (const n of l.nodes) {
    const dx = (n.x - at.x) * dir, dy = Math.abs(n.y - at.y);
    if (dx < NODE_W / 2) continue;
    const c = dx + dy * 3;
    if (c < cost) { cost = c; best = n; }
  }
  return best ? best.id : undefined;
}

export { slotKey };
