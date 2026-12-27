import { describe, expect, it } from "vitest";
import type { WorkflowBlock, WorkflowGraph } from "../../../../supabase/functions/_shared/crm/types";
import { outcomesOf } from "../../../../supabase/functions/_shared/crm/workflow";
import { allSlots, canMove, copyBlock, countChanges, endOfPath, insertBlock, loopsAround, moveBlock, moveSubtree, pasteClip, removeBlock, sameGraph, slotOf, subtree, upstream, withInside, type OutcomesOf } from "./graph";
import { historyReducer, startHistory } from "./history";
import { elbow, fitView, layoutGraph, neighbour, NODE_H, NODE_W, reveal, zoomAt } from "./layout";

const outcomes: OutcomesOf = (b) => {
  const base = b.type === "if" ? [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }] : b.type === "loop" ? [{ id: "each", label: "Each" }, { id: "next", label: "After" }] : [{ id: "next", label: "Next" }];
  return b.continueOnError ? [...base, { id: "error", label: "If it fails" }] : base;
};
const blk = (id: string, type: WorkflowBlock["type"] = "create_task", next: Record<string, string | null> = {}, more: Partial<WorkflowBlock> = {}): WorkflowBlock => ({ id, type, config: {}, next, ...more });
const graph = (first: string | null, ...bs: WorkflowBlock[]): WorkflowGraph => ({ trigger: { type: "manual", config: {} }, first, blocks: Object.fromEntries(bs.map((b) => [b.id, b])) });
const path = (g: WorkflowGraph) => { const out: string[] = []; let at = g.first; while (at) { out.push(at); at = g.blocks[at].next.next ?? g.blocks[at].next.yes ?? null; } return out; };

const abc = graph("a", blk("a", "create_task", { next: "b" }), blk("b", "create_task", { next: "c" }), blk("c"));
const forked = graph("a", blk("a", "create_task", { next: "if" }), blk("if", "if", { yes: "y", no: "n" }), blk("y", "create_task", { next: "y2" }), blk("y2"), blk("n"));

describe("graph edits", () => {
  it("puts a block between two others, and at an open end", () => {
    expect(path(insertBlock(abc, { parent: "a", outcome: "next" }, blk("x"), outcomes))).toEqual(["a", "x", "b", "c"]);
    expect(path(insertBlock(abc, endOfPath(abc, outcomes), blk("x"), outcomes))).toEqual(["a", "b", "c", "x"]);
    expect(path(insertBlock(graph(null), { parent: null, outcome: "next" }, blk("x"), outcomes))).toEqual(["x"]);
  });
  it("carries the rest on under Yes when an If goes in the middle, and after a loop", () => {
    const g = insertBlock(abc, { parent: "a", outcome: "next" }, blk("x", "if"), outcomes);
    expect(g.blocks.x.next).toEqual({ yes: "b" });
    const l = insertBlock(abc, { parent: "a", outcome: "next" }, blk("x", "loop"), outcomes);
    expect(l.blocks.x.next).toEqual({ next: "b" });
  });
  it("closes the gap when a block goes; a fork takes its branches with it unless only one is used", () => {
    expect(path(removeBlock(abc, "b", outcomes).graph)).toEqual(["a", "c"]);
    const gone = removeBlock(forked, "if", outcomes);
    expect(Object.keys(gone.graph.blocks)).toEqual(["a"]);
    expect(gone.removed).toBe(4);
    const one = removeBlock(removeBlock(forked, "n", outcomes).graph, "if", outcomes);
    expect(path(one.graph)).toEqual(["a", "y", "y2"]);
  });
  it("drops an error path with its block but keeps what follows", () => {
    const g = graph("a", blk("a", "http_request", { next: "b", error: "e" }, { continueOnError: true }), blk("b"), blk("e"));
    const r = removeBlock(g, "a", outcomes).graph;
    expect(path(r)).toEqual(["b"]);
    expect(r.blocks.e).toBeUndefined();
  });
  it("moves a block with everything under it, and what was there follows on", () => {
    const g = moveSubtree(abc, "b", { parent: null, outcome: "next" }, outcomes);
    expect(path(g)).toEqual(["b", "c", "a"]);
    expect(canMove(abc, "a", { parent: "c", outcome: "next" })).toBe(false);
    expect(moveSubtree(abc, "a", { parent: "c", outcome: "next" }, outcomes)).toBe(abc);
    const f = moveSubtree(forked, "y", { parent: "n", outcome: "next" }, outcomes);
    expect(f.blocks.if.next).toEqual({ yes: null, no: "n" });
    expect(f.blocks.n.next.next).toBe("y");
  });
  it("moves a block alone and closes the gap behind it", () => {
    expect(path(moveBlock(abc, "a", { parent: "c", outcome: "next" }, outcomes))).toEqual(["b", "c", "a"]);
    expect(path(moveBlock(abc, "a", { parent: "b", outcome: "next" }, outcomes))).toEqual(["b", "a", "c"]);
    expect(path(moveBlock(abc, "c", { parent: null, outcome: "next" }, outcomes))).toEqual(["c", "a", "b"]);
  });
  it("pastes copies with new ids, and tokens between the copies follow them", () => {
    const g = graph("a1b2", blk("a1b2", "ai_prompt", { next: "c3d4" }), blk("c3d4", "create_task", {}, { config: { title: "{{steps.a1b2.text}} for {{trigger.record.name}}" } }));
    const clip = copyBlock(g, "a1b2", true)!;
    const { graph: out, id } = pasteClip(g, { parent: "c3d4", outcome: "next" }, clip, outcomes);
    expect(Object.keys(out.blocks)).toHaveLength(4);
    const second = out.blocks[out.blocks[id].next.next!];
    expect(second.config.title).toBe(`{{steps.${id}.text}} for {{trigger.record.name}}`);
    expect(out.blocks.c3d4.config.title).toContain("steps.a1b2.");
    expect(copyBlock(g, "a1b2", false)!.blocks.a1b2.next).toEqual({});
  });
  it("knows what has run before a block, and the loops it's in", () => {
    const g = graph("l", blk("l", "loop", { each: "in", next: "after" }), blk("in", "if", { yes: "deep" }), blk("deep"), blk("after"));
    expect(upstream(g, "deep").map((b) => b.id)).toEqual(["l", "in"]);
    expect(upstream(g, "after").map((b) => b.id)).toEqual(["l"]);
    expect(loopsAround(g, "deep").map((b) => b.id)).toEqual(["l"]);
    expect(loopsAround(g, "after")).toEqual([]);
    expect(subtree(g, "l")).toHaveLength(4);
    expect(slotOf(g, "deep")).toEqual({ parent: "in", outcome: "yes" });
    expect(allSlots(g, outcomes)).toHaveLength(1 + 2 + 2 + 1 + 1);
  });
  it("compares graphs whatever the order of their keys", () => {
    const again = JSON.parse(JSON.stringify({ blocks: { c: abc.blocks.c, b: abc.blocks.b, a: { next: { next: "b", error: null }, config: {}, type: "create_task", id: "a" } }, first: "a", trigger: { config: {}, type: "manual" } }));
    expect(sameGraph(abc, again)).toBe(true);
    expect(countChanges(abc, again)).toBe(0);
    expect(countChanges(abc, insertBlock(abc, { parent: "c", outcome: "next" }, blk("x"), outcomes))).toBe(2);
  });
  it("survives a graph that points at itself or at nothing", () => {
    const bad = graph("a", blk("a", "create_task", { next: "b" }), blk("b", "create_task", { next: "a" }));
    expect(subtree(bad, "a")).toEqual(["a", "b"]);
    expect(layoutGraph(bad, outcomes).nodes).toHaveLength(3);
    expect(layoutGraph(graph("gone"), outcomes).nodes).toHaveLength(1);
  });
});

describe("what follows a step's paths, whichever was taken", () => {
  // a → if (yes: y → y2, no: n), then z → end
  const both = graph("a", blk("a", "create_task", { next: "if" }), blk("if", "if", { yes: "y", no: "n", next: "z" }), blk("y", "create_task", { next: "y2" }), blk("y2"), blk("n"), blk("z", "create_task", { next: "end" }), blk("end"));
  const without = (...ids: string[]) => ids.reduce((g, id) => removeBlock(g, id, outcomesOf).graph, both);

  it("is where the rest goes when a step with paths is put in the middle", () => {
    for (const type of ["if", "switch", "approval", "loop"] as const) expect([type, insertBlock(abc, { parent: "a", outcome: "next" }, blk("x", type), outcomesOf).blocks.x.next]).toEqual([type, { next: "b" }]);
    expect(endOfPath(both, outcomesOf)).toEqual({ parent: "end", outcome: "next" });
  });
  it("stays when the step goes, after the one path that's left if there's only one", () => {
    const all = removeBlock(both, "if", outcomesOf);
    expect([path(all.graph), all.removed]).toEqual([["a", "z", "end"], 4]);
    const one = removeBlock(without("n"), "if", outcomesOf);
    expect([path(one.graph), one.removed]).toEqual([["a", "y", "y2", "z", "end"], 1]);
    expect(path(removeBlock(without("n", "y", "y2"), "if", outcomesOf).graph)).toEqual(["a", "z", "end"]);
  });
  it("stays where it is when the step is moved alone, and the step's own paths go with it", () => {
    const g = moveBlock(both, "if", { parent: "z", outcome: "next" }, outcomesOf);
    expect([g.blocks.a.next.next, g.blocks.z.next.next, g.blocks.if.next]).toEqual(["z", "if", { yes: "y", no: "n", next: "end" }]);
    expect(moveBlock(both, "if", { parent: "y", outcome: "next" }, outcomesOf)).toBe(both);
    expect(withInside(both, "if", outcomesOf).sort()).toEqual(["if", "n", "y", "y2"]);
    // a loop leaves what's after it too
    const l = graph("l", blk("l", "loop", { each: "in", next: "b" }), blk("in"), blk("b", "create_task", { next: "c" }), blk("c"));
    expect(moveBlock(l, "l", { parent: "b", outcome: "next" }, outcomesOf).blocks.l.next).toEqual({ each: "in", next: "c" });
  });
});

describe("undo", () => {
  it("steps back and forward, and merges typing in one field", () => {
    let h = startHistory("a");
    h = historyReducer(h, { type: "set", value: "b", label: "Edit", tag: "t", at: 1000 });
    h = historyReducer(h, { type: "set", value: "bc", label: "Edit", tag: "t", at: 1300 });
    h = historyReducer(h, { type: "set", value: "x", label: "Move", at: 1400 });
    expect(h.past.map((p) => p.value)).toEqual(["a", "bc"]);
    h = historyReducer(h, { type: "undo" });
    h = historyReducer(h, { type: "undo" });
    expect(h.now).toBe("a");
    h = historyReducer(h, { type: "redo" });
    expect([h.now, h.future[0].label]).toEqual(["bc", "Move"]);
    h = historyReducer(h, { type: "set", value: "z", label: "New" });
    expect(h.future).toEqual([]);
  });
});

describe("layout", () => {
  const overlaps = (g: WorkflowGraph) => {
    const l = layoutGraph(g, outcomes), hit: string[] = [];
    l.nodes.forEach((a, i) => l.nodes.slice(i + 1).forEach((b) => { if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) hit.push(`${a.id}/${b.id}`); }));
    return hit;
  };
  it("runs a single path straight down", () => {
    const l = layoutGraph(abc, outcomes);
    expect(new Set(l.nodes.map((n) => n.x)).size).toBe(1);
    expect(l.nodes.map((n) => n.id)).toEqual([null, "a", "b", "c"]);
    expect(l.slots.filter((s) => s.end)).toHaveLength(1);
    expect(l.width).toBe(NODE_W);
  });
  it("centres a fork over its branches, with a label and a + on each, and nothing overlapping", () => {
    const l = layoutGraph(forked, outcomes), at = (id: string) => l.nodes.find((n) => n.id === id)!;
    expect(at("if").x).toBeCloseTo((at("y").x + at("n").x) / 2);
    expect(l.edges.filter((e) => e.label).map((e) => e.label)).toEqual(["Yes", "No"]);
    expect(overlaps(forked)).toEqual([]);
  });
  it("keeps the main path straight when a step has an error path", () => {
    const g = graph("a", blk("a", "http_request", { next: "b", error: "e" }, { continueOnError: true }), blk("b"), blk("e"));
    const l = layoutGraph(g, outcomes), at = (id: string) => l.nodes.find((n) => n.id === id)!;
    expect(at("b").x).toBe(at("a").x);
    expect(at("e").x).toBeGreaterThan(at("b").x);
    expect(l.edges.find((e) => e.slot.outcome === "error")!.tone).toBe("error");
  });
  it("draws a loop as a box around its own steps, with what follows below it", () => {
    const g = graph("l", blk("l", "loop", { each: "f", next: "z" }), blk("f", "if", { yes: "p", no: "q" }), blk("p"), blk("q"), blk("z"));
    const l = layoutGraph(g, outcomes), box = l.loops[0];
    for (const id of ["l", "f", "p", "q"]) {
      const n = l.nodes.find((x) => x.id === id)!;
      expect(n.x >= box.x && n.x + n.w <= box.x + box.w && n.y >= box.y && n.y + NODE_H <= box.y + box.h, id).toBe(true);
    }
    expect(l.nodes.find((n) => n.id === "z")!.y).toBeGreaterThan(box.y + box.h);
    expect(overlaps(g)).toEqual([]);
    expect(Math.min(...l.nodes.map((n) => n.x), box.x)).toBeGreaterThanOrEqual(0);
    expect(l.width).toBeGreaterThanOrEqual(box.x + box.w);
  });
  it("keeps a wide tree of forks clear of itself", () => {
    const bs: WorkflowBlock[] = [];
    const grow = (id: string, d: number): string => { bs.push(d ? blk(id, d % 2 ? "loop" : "if", d % 2 ? { each: grow(id + "e", d - 1), next: grow(id + "n", d - 1) } : { yes: grow(id + "y", d - 1), no: grow(id + "o", d - 1) }) : blk(id)); return id; };
    const g = graph(grow("r", 5), ...bs);
    expect(overlaps(g)).toEqual([]);
  });
  describe("with a place for what's afterwards", () => {
    const g = graph("a", blk("a", "create_task", { next: "if" }), blk("if", "if", { yes: "y", no: "n", next: "z" }), blk("y", "create_task", { next: "y2" }), blk("y2"), blk("n"), blk("z"));
    const empty: WorkflowGraph = { ...g, blocks: { ...g.blocks, if: blk("if", "if", { yes: "y", no: "n" }) } };
    /** cards that one of the lines runs behind */
    const crossed = (x: WorkflowGraph, open: boolean) => {
      const l = layoutGraph(x, outcomesOf, open), hit: string[] = [];
      for (const { d } of [...l.edges, ...l.joins]) {
        let [px, py] = [0, 0];
        for (const [, c, rest] of d.matchAll(/([MVHQ])([^MVHQ]*)/g)) {
          const n = rest.trim().split(/\s+/).map(Number), [qx, qy] = c === "V" ? [px, n[0]] : c === "H" ? [n[0], py] : c === "Q" ? [n[2], n[3]] : [n[0], n[1]];
          if (c !== "M") for (const b of l.nodes) if (Math.min(px, qx) < b.x + b.w - 1 && Math.max(px, qx) > b.x + 1 && Math.min(py, qy) < b.y + b.h - 1 && Math.max(py, qy) > b.y + 1) hit.push(`${b.id}: ${d}`);
          [px, py] = [qx, qy];
        }
      }
      return hit;
    };
    it("draws it below every path, in the middle, with a line to it from the end of each", () => {
      const l = layoutGraph(g, outcomesOf), at = (id: string) => l.nodes.find((n) => n.id === id)!;
      expect(at("z").x).toBeCloseTo((at("y").x + at("n").x) / 2);
      expect(at("z").x).toBeCloseTo(at("if").x);
      expect(at("z").y).toBeGreaterThan(at("y2").y + NODE_H);
      expect(l.joins.map((j) => [`${j.from.parent}.${j.from.outcome}`, j.to])).toEqual([["y2.next", "if"], ["n.next", "if"]]);
      expect(l.edges.filter((e) => e.label).map((e) => e.label)).toEqual(["Yes", "No", "Afterwards"]);
      expect(l.slots.filter((s) => s.after)).toHaveLength(1);
      expect(l.height).toBeGreaterThan(at("z").y + NODE_H);
      expect(crossed(g, true)).toEqual([]);
    });
    it("offers it while steps can be added, and leaves an empty one out otherwise, so an older version looks as it did", () => {
      const l = layoutGraph(empty, outcomesOf);
      expect(l.slots.find((s) => s.after)).toMatchObject({ slot: { parent: "if", outcome: "next" }, end: true });
      expect(l.slots.filter((s) => s.joined).map((s) => s.slot.parent)).toEqual(["y2", "n"]);
      const read = layoutGraph(empty, outcomesOf, false);
      expect([read.joins, read.slots.some((s) => s.after || s.joined)]).toEqual([[], false]);
      expect(read.nodes.map((n) => [n.id, n.x, n.y])).toEqual(layoutGraph(empty, outcomes).nodes.map((n) => [n.id, n.x, n.y]));
    });
    it("goes round whatever is in the paths: other questions, a loop, a path for failures", () => {
      const bs: WorkflowBlock[] = [];
      const kinds = ["if", "loop", "http_request", "approval"] as const;
      const grow = (id: string, d: number, turn: number): string => {
        const type = kinds[(d + turn) % 4], sub = (o: string) => grow(id + o, d - 1, turn + o.charCodeAt(0));
        bs.push(!d ? blk(id) : type === "if" ? blk(id, type, { yes: sub("y"), ...(turn % 3 ? { no: sub("o") } : {}), next: sub("n") }) : type === "loop" ? blk(id, type, { each: sub("e"), next: sub("n") })
          : type === "approval" ? blk(id, type, { timeout: sub("t"), next: sub("n"), error: sub("x") }, { continueOnError: true }) : blk(id, type, { next: sub("n"), error: sub("x") }, { continueOnError: true }));
        return id;
      };
      for (let turn = 0; turn < 4; turn++) {
        bs.length = 0;
        const x = graph(grow("r", 4, turn), ...bs), l = layoutGraph(x, outcomesOf);
        expect(l.nodes).toHaveLength(bs.length + 1);
        const hit: string[] = [];
        l.nodes.forEach((a, i) => l.nodes.slice(i + 1).forEach((b) => { if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) hit.push(`${a.id}/${b.id}`); }));
        expect([hit, crossed(x, true), crossed(x, false)]).toEqual([[], [], []]);
        expect(Math.min(...l.nodes.map((n) => n.x))).toBeGreaterThanOrEqual(0);
        expect(Math.max(...l.nodes.map((n) => n.x + n.w))).toBeLessThanOrEqual(l.width);
      }
    });
    it("is where the arrow keys go from the end of a path", () => {
      for (const open of [true, false]) {
        const l = layoutGraph(g, outcomesOf, open), go = (id: string, k: "ArrowDown" | "ArrowUp" = "ArrowDown") => neighbour(l, g, id, k);
        expect([go("if"), go("y"), go("y2"), go("n"), go("z"), go("z", "ArrowUp")]).toEqual(["y", "y2", "z", "z", undefined, "if"]);
        // from inside another question that has nothing after it
        const deep = graph("o", blk("o", "if", { yes: "i", next: "end" }), blk("i", "if", { yes: "p" }), blk("p"), blk("end")), d = layoutGraph(deep, outcomesOf, open);
        expect([neighbour(d, deep, "p", "ArrowDown"), neighbour(d, deep, "i", "ArrowDown"), neighbour(d, deep, "o", "ArrowDown")]).toEqual(["end", "p", "i"]);
      }
    });
  });
  it("moves with the arrow keys", () => {
    const l = layoutGraph(forked, outcomes);
    expect(neighbour(l, forked, null, "ArrowDown")).toBe("a");
    expect(neighbour(l, forked, "if", "ArrowDown")).toBe("y");
    expect(neighbour(l, forked, "y", "ArrowRight")).toBe("n");
    expect(neighbour(l, forked, "n", "ArrowUp")).toBe("if");
    expect(neighbour(l, forked, "a", "ArrowUp")).toBe(null);
    expect(neighbour(l, forked, null, "ArrowUp")).toBeUndefined();
  });
  it("zooms about the pointer, fits, and scrolls just enough", () => {
    const v = zoomAt({ x: 10, y: 20, k: 1 }, 1.5, 100, 100);
    expect((100 - v.x) / v.k).toBeCloseTo(90);
    const f = fitView({ width: 2000, height: 1000 }, { width: 1000, height: 800 });
    expect(2000 * f.k).toBeLessThanOrEqual(1000 - 96);
    expect(fitView({ width: 100, height: 100 }, { width: 1000, height: 800 }).k).toBe(1);
    const same = { x: 0, y: 0, k: 1 };
    expect(reveal(same, { x: 100, y: 100, w: 50, h: 50 }, { width: 800, height: 600 })).toBe(same);
    expect(reveal(same, { x: 900, y: 100, w: 50, h: 50 }, { width: 800, height: 600 }).x).toBe(-190);
    expect(elbow(0, 0, 0, 40)).toBe("M0 0V40");
    expect(elbow(0, 0, 100, 60)).toMatch(/^M0 0V8Q0 16 8 16H92Q100 16 100 24V60$/);
  });
});
