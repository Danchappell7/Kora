import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Attribute, CrmView, FilterGroup, Row, ViewColumn } from "../../../../supabase/functions/_shared/crm/types";
import type { EvalCtx } from "../../contracts";
import { boardColumns, canBoard, cardHeight, daysSince, isOverdue, isSamePlace, moveGroup, orderGroups, placeEntries, stageAge, type BoardConfig } from "./boardModel";
import { canCarry, parseTsv, planFill, planPaste, recallCopy, rememberCopy, toHtml, toTsv } from "./clipboard";
import { makeQuickFilter } from "./cellText";
import { addColumn, clampWidth, columnDropIndex, columnWindow, hideColumn, layoutColumns, moveColumn, setCalc, setLabel, setWidth, visibleColumns, withName, colKey, NAME } from "./columns";
import { autoscroll, dropIndex, positionsBetween, stack, stackWindow } from "./dragMath";
import { bulkValue, celebrates, planEdits, prefillFrom, reportText, sameValue } from "./edits";
import { applyHold, buildLines, hold, lineWindow, scrollToShow, type Arranged } from "./lines";
import { FOOT, HEAD, cellAt, gridShape, moveCell, placeAt, pruneSelected, rectOf, rowLinesIn, tabCell, toggleAll, toggleRows } from "./selection";
import { getDraft, resetDrafts, sameConfig, setDraft } from "./viewDraft";
import { nextName, viewPosition } from "./ViewsBar";

const attr = (id: string, type: Attribute["type"], more: Partial<Attribute> = {}): Attribute => ({ id, workspaceId: "w", objectId: "o", listId: null, slug: id, title: id[0].toUpperCase() + id.slice(1), type, multi: false, required: false, unique: false, archived: false, position: 0, defaultValue: null, config: {}, ...more } as Attribute);
const row = (id: string, values: Record<string, unknown> = {}, entry?: { id: string; position?: number; values?: Record<string, unknown> }): Row => ({
  record: { id, objectId: "o", name: id.toUpperCase(), values } as unknown as Row["record"],
  entry: entry ? ({ id: entry.id, recordId: id, listId: "l", position: entry.position ?? 0, values: entry.values ?? {} } as unknown as Row["entry"]) : null,
});
const col = (a: string, more: Partial<ViewColumn> = {}): ViewColumn => ({ col: { attr: a }, ...more });
const keys = (cs: ViewColumn[]) => cs.map((c) => colKey(c.col));

describe("finding in a view", () => {
  const link = attr("company", "record"), stage = attr("stage", "select", { config: { options: [{ id: "x", title: "Lead", color: "blue" }] } } as Partial<Attribute>);
  const here = (names: Record<string, string>, attrs: Attribute[] = [link, stage]) => ({
    attrs: new Map(attrs.map((a) => [a.id, a])), objects: new Map(), me: null, now: new Date(), tz: "UTC", currency: "GBP", memberName: () => undefined,
    record: (id: string) => (names[id] ? { id, name: names[id], values: {} } : undefined),
  }) as unknown as EvalCtx;
  const rows = [row("ann", { company: ["c1"], stage: "x" }), row("bob", { company: ["c2"] }), row("cat", { company: ["c1"] })];
  const cols = [NAME, { attr: "company" }, { attr: "stage" }];
  const ids = (rs: Row[]) => rs.map((r) => r.record.id);

  it("finds by a linked record's name as soon as it's here, and by its new one once it's renamed", () => {
    const find = makeQuickFilter();
    expect(ids(find(rows, "oakline", cols, here({ c2: "Acme" })))).toEqual([]);
    expect(ids(find(rows, "oakline", cols, here({ c1: "Oakline Property", c2: "Acme" })))).toEqual(["ann", "cat"]);
    const renamed = here({ c1: "Zanzibar Works", c2: "Acme" });
    expect(ids(find(rows, "zanzibar", cols, renamed))).toEqual(["ann", "cat"]);
    expect(ids(find(rows, "oakline", cols, renamed))).toEqual([]);
    expect(ids(find(rows, "ann zanzibar", cols, renamed))).toEqual(["ann"]);
  });
  it("goes by an option's new title too", () => {
    const find = makeQuickFilter(), names = { c1: "Oakline Property" };
    expect(ids(find(rows, "lead", cols, here(names)))).toEqual(["ann"]);
    const hot = { ...stage, config: { options: [{ id: "x", title: "Hot", color: "blue" }] } } as Attribute;
    expect(ids(find(rows, "hot", cols, here(names, [link, hot])))).toEqual(["ann"]);
    expect(ids(find(rows, "lead", cols, here(names, [link, hot])))).toEqual([]);
  });
  it("reads a long table a part at a time, says so, and goes on from there", () => {
    const many = Array.from({ length: 1000 }, (_, i) => row(`r${i}`, { company: ["c1"] })), ctx = here({ c1: "Oakline Property" }), find = makeQuickFilter();
    const clock = vi.spyOn(Date, "now"); let now = 0; clock.mockImplementation(() => (now += 10));
    const some = find(many, "oakline", cols, ctx, 30);
    expect(find.done).toBe(false);
    expect(some.length).toBeGreaterThan(0); expect(some.length).toBeLessThan(1000);
    let goes = 1; while (!find.done && goes < 50) { find(many, "oakline", cols, ctx, 30); goes++; }
    expect(goes).toBeLessThan(20);
    expect(find(many, "oakline", cols, ctx, 30)).toHaveLength(1000);
    clock.mockRestore();
  });
});

describe("columns", () => {
  const cols = [{ col: NAME }, col("a"), col("b", { hidden: true }), col("c"), col("d")];
  it("keeps the name first and always there", () => {
    expect(keys(withName([col("a"), col("b")]))).toEqual(["$name", "a", "b"]);
    expect(keys(withName([col("a"), { col: NAME, width: 300, hidden: true }]))).toEqual(["$name", "a"]);
    expect(hideColumn(cols, "$name")).toBe(cols);
  });
  it("moves among the visible ones and leaves hidden ones where they were", () => {
    expect(keys(moveColumn(cols, "d", 1))).toEqual(["$name", "d", "a", "b", "c"]);
    expect(keys(moveColumn(cols, "a", 4))).toEqual(["$name", "b", "c", "d", "a"]);
    expect(moveColumn(cols, "a", 0)).toEqual(cols);         // never before the name
    expect(moveColumn(cols, "a", 2)).toEqual(cols);         // where it already is
    expect(moveColumn(cols, "$name", 3)).toEqual(cols);
  });
  it("adds beside another, brings back hidden ones, and never twice", () => {
    expect(keys(addColumn(cols, { attr: "x" }, { key: "a", side: "right" }))).toEqual(["$name", "a", "x", "b", "c", "d"]);
    expect(keys(addColumn(cols, { attr: "x" }, { key: "$name", side: "left" }))).toEqual(["$name", "x", "a", "b", "c", "d"]);
    expect(visibleColumns(addColumn(cols, { attr: "b" })).map((c) => colKey(c.col))).toEqual(["$name", "a", "b", "c", "d"]);
    expect(addColumn(cols, { attr: "a" })).toHaveLength(cols.length);
    expect(keys(addColumn(cols, { attr: "domains", via: ["company"] })).pop()).toBe("company>domains");
  });
  it("stores only what was changed", () => {
    expect(setLabel(setWidth(cols, "a", 5), "a", "  ")[1]).toEqual({ col: { attr: "a" }, width: 80 });
    expect(setCalc(setCalc(cols, "a", "sum"), "a", "none")[1]).toEqual(col("a"));
    expect(clampWidth(9999)).toBe(720);
  });
  it("lays out, windows and finds where a drop lands", () => {
    const l = layoutColumns([{ key: "$name", width: 200 }, ...Array.from({ length: 30 }, (_, i) => ({ key: `k${i}`, width: 100 }))], 44, 1000);
    expect(l.pinned).toBe(244); expect(l.total).toBe(3244); expect(l.boxes[1]).toEqual({ key: "k0", x: 244, w: 100 });
    const [from, to] = columnWindow(l, 1000, 1000, 0);
    expect(l.boxes[from].x + 100).toBeGreaterThan(1000); expect(to - from).toBeLessThan(13); expect(l.boxes[to - 1].x).toBeLessThan(2000);
    expect(columnDropIndex(l, 260)).toBe(1); expect(columnDropIndex(l, 340)).toBe(2); expect(columnDropIndex(l, 99999)).toBe(31);
    expect(layoutColumns([{ key: "$name", width: 300 }], 40, 375).pinned).toBeLessThan(200);   // a phone keeps room for the rest
  });
});

describe("lines", () => {
  const rows = Array.from({ length: 20_000 }, (_, i) => row(`r${i}`));
  it("draws a screenful of twenty thousand", () => {
    const lines = buildLines({ groups: null, rows }, { canAdd: true });
    expect(lines).toHaveLength(20_001);
    const [a, b] = lineWindow(lines.length, 36, 360_000, 800);
    expect(b - a).toBeLessThan(45); expect(a).toBeLessThanOrEqual(10_000); expect(b).toBeGreaterThan(10_000 + 22);
    expect(lineWindow(3, 36, 99999, 800)).toEqual([0, 3]);        // it was long a moment ago
    expect(lineWindow(100, 36, 99999, 360, 2)).toEqual([88, 100]); expect(lineWindow(0, 36, 0, 800)).toEqual([0, 0]);
  });
  it("numbers across folded groups and adds a new line to open ones", () => {
    const g = (key: string, n: number) => ({ key, label: key, rows: rows.slice(0, n) });
    const lines = buildLines({ groups: [g("x", 2), g("y", 3), g("", 1)], rows: [] }, { collapsed: new Set(["y"]), canAdd: true });
    expect(lines.map((l) => l.kind)).toEqual(["group", "row", "row", "new", "group", "group", "row", "new"]);
    expect(lines[6]).toMatchObject({ kind: "row", n: 6, group: "" });
    expect(new Set(lines.map((l) => l.key)).size).toBe(lines.length);
  });
  it("scrolls no further than it must", () => {
    expect(scrollToShow(100, 500, 200, 236, 36, 36)).toBe(100);
    expect(scrollToShow(100, 500, 120, 156, 36, 36)).toBe(84);
    expect(scrollToShow(0, 500, 600, 636, 36, 36)).toBe(172);
  });
  it("holds edited rows still, drops deleted ones and files new ones", () => {
    const arrange = (rs: Row[]): Arranged => ({ groups: null, rows: rs });
    const [a, b, d, e, z] = ["a", "b", "d", "e", "z"].map((x) => row(x));
    const h = hold(arrange([a, b, d]));
    h.mine.set("e", null);
    const b2 = { ...b, record: { ...b.record, name: "changed" } };
    const out = applyHold(h, [z, d, b2, e], new Set(["a", "b", "d", "z"]), arrange);
    expect(out.rows.map((r) => r.record.id)).toEqual(["b", "d", "e"]);     // z was filtered out before: it stays out
    expect(out.rows[0]).toBe(b2);
    const g = hold({ groups: [{ key: "1", label: "1", rows: [a] }, { key: "2", label: "2", rows: [b] }], rows: [a, b] });
    g.mine.set("e", "1");
    expect(applyHold(g, [a, b, e], new Set(["a", "b"]), arrange).groups!.map((x) => x.rows.length)).toEqual([2, 1]);
  });
});

describe("selection", () => {
  const lines = buildLines({ groups: [{ key: "x", label: "x", rows: [row("a"), row("b")] }, { key: "y", label: "y", rows: [row("c")] }], rows: [] }, { canAdd: true });
  const g = gridShape(lines, ["$name", "p", "q"]);
  it("walks from heading to footer and stretches only over rows", () => {
    expect(moveCell(g, { r: 0, c: 1 }, "up")).toEqual({ r: -1, c: 1 });
    expect(placeAt(g, { r: -1, c: 1 }).line).toBe(HEAD);
    expect(cellAt(g, { line: FOOT, col: "q" })).toEqual({ r: lines.length, c: 2 });
    expect(moveCell(g, { r: 1, c: 0 }, "right", { jump: true }).c).toBe(2);
    const sel = { anchor: placeAt(g, { r: 1, c: 2 }), focus: placeAt(g, { r: 5, c: 1 }) };
    expect(rectOf(g, sel)).toEqual({ r0: 1, r1: 5, c0: 1, c1: 2 });
    expect(rowLinesIn(g, rectOf(g, sel)!)).toEqual([1, 2, 5]);
  });
  it("tabs along a row and on to the next", () => {
    expect(tabCell(g, { r: 1, c: 1 }, false)).toEqual({ r: 1, c: 2 });
    expect(tabCell(g, { r: 1, c: 2 }, false)).toEqual({ r: 2, c: 0 });
    expect(tabCell(g, { r: 1, c: 0 }, true)).toBeNull();
  });
  it("ticks one, a run with shift, and everything", () => {
    const order = ["a", "b", "c", "d"];
    const one = toggleRows(new Set(), order, "a", null, false);
    expect([...toggleRows(one, order, "c", "a", true)].sort()).toEqual(["a", "b", "c"]);
    expect(toggleAll(new Set(["a"]), order).size).toBe(4); expect(toggleAll(new Set(order), order).size).toBe(0);
    const s = new Set(["a", "gone"]);
    expect([...pruneSelected(s, order)]).toEqual(["a"]); expect(pruneSelected(one, order)).toBe(one);
  });
});

describe("the clipboard", () => {
  it("writes and reads what spreadsheets write and read", () => {
    const cells = [["a", 'say "hi"'], ["two\nlines", "tab\there"], ["", ""]];
    expect(parseTsv(toTsv(cells))).toEqual(cells);
    expect(parseTsv("1\t2\r\n3\r\n")).toEqual([["1", "2"], ["3", ""]]);
    expect(parseTsv('5" pipe\tx')).toEqual([['5" pipe', "x"]]);
    expect(parseTsv('"a" b\tc')).toEqual([['"a" b', "c"]]);
    expect(toHtml([["<b>"]])).toBe("<table><tr><td>&lt;b&gt;</td></tr></table>");
  });
  it("lays a block over the table: tiles, skips headings, counts what doesn't fit", () => {
    const rowLines = [1, 2, 5, 6];
    expect(planPaste({ rows: 1, cols: 1 }, { r0: 1, r1: 5, c0: 1, c1: 2 }, rowLines, 4).cells).toHaveLength(6);
    const p = planPaste({ rows: 3, cols: 3 }, { r0: 5, r1: 5, c0: 2, c1: 2 }, rowLines, 4);
    expect(p.cells.map((c) => c.r)).toEqual([5, 5, 6, 6]); expect(p).toMatchObject({ droppedRows: 1, droppedCols: 1, rect: { r0: 5, r1: 6, c0: 2, c1: 3 } });
    expect(planPaste({ rows: 2, cols: 1 }, { r0: 1, r1: 6, c0: 0, c1: 0 }, rowLines, 4).cells.map((c) => c.sr)).toEqual([0, 1, 0, 1]);
  });
  it("fills down and up, repeating the range", () => {
    const rect = { r0: 1, r1: 2, c0: 1, c1: 1 };
    expect(planFill(rect, 6, [1, 2, 3, 5, 6]).map((c) => [c.r, c.sr])).toEqual([[3, 0], [5, 1], [6, 0]]);
    expect(planFill({ r0: 5, r1: 6, c0: 1, c1: 1 }, 1, [1, 2, 3, 5, 6]).map((c) => [c.r, c.sr])).toEqual([[3, 1], [2, 0], [1, 1]]);
  });
  it("remembers its own last copy, and only that one", () => {
    const c = { text: "a\nb", cells: [] };
    rememberCopy(c);
    expect(recallCopy("a\r\nb\r\n")).toBe(c); expect(recallCopy("a\nc")).toBeNull();
    expect(canCarry({ type: "select", attr: "s1", value: "x" }, { id: "s2", type: "select" })).toBe(false);
    expect(canCarry({ type: "user", attr: "s1", value: "x" }, { id: "s2", type: "user" })).toBe(true);
  });
});

describe("edits", () => {
  const stage = attr("stage", "status", { listId: "l", config: { options: [{ id: "won", title: "Won", color: "green", celebrate: true }, { id: "lead", title: "Lead", color: "grey" }] } });
  const size = attr("size", "number"), must = attr("must", "text", { required: true });
  it("groups cells into one patch a row", () => {
    const r = row("a", { size: 1 }, { id: "e1", values: { stage: "lead" } });
    const p = planEdits([
      { row: r, attr: size, next: { ok: true, value: 2 } }, { row: r, attr: stage, next: { ok: true, value: "won" } },
      { row: r, attr: must, next: { ok: true, value: null } }, { row: r, attr: size, next: { ok: false, error: "Not a number" }, text: "lots" },
    ]);
    expect(p.records).toEqual([{ id: "a", values: { size: 2 } }]);
    expect(p.entries).toEqual([{ id: "e1", values: { stage: "won" } }]); expect(p.changed).toBe(2); expect(p.celebrate).toBe(true); expect(p.failed).toHaveLength(1);
    expect(reportText("Pasted", p, { rows: 2 })).toBe("Pasted 2 cells. 1 cell couldn't take it: Size on A (“lots”). 2 rows didn't fit below the last one.");
  });
  it("leaves alone what already says that, and lets the last of two win", () => {
    const r = row("a", { size: 1 });
    expect(planEdits([{ row: r, attr: size, next: { ok: true, value: 1 } }]).changed).toBe(0);
    expect(planEdits([{ row: r, attr: size, next: { ok: true, value: 2 } }, { row: r, attr: size, next: { ok: true, value: 3 } }]).records).toEqual([{ id: "a", values: { size: 3 } }]);
    expect(planEdits([{ row: r, attr: size, next: { ok: true, value: 2 } }, { row: r, attr: size, next: { ok: true, value: 1 } }]).records).toEqual([]);
    expect(sameValue(["a"], ["a"])).toBe(true); expect(sameValue(null, undefined)).toBe(true);
  });
  it("celebrates arriving, not staying", () => { expect(celebrates(stage, "lead", "won")).toBe(true); expect(celebrates(stage, "won", "won")).toBe(false); });
  it("adds to and takes from lists of things", () => {
    expect(bulkValue("add", true, ["a"], ["a", "b"])).toEqual(["a", "b"]); expect(bulkValue("remove", true, ["a"], ["a"])).toBeNull(); expect(bulkValue("set", true, ["a"], ["c"])).toEqual(["c"]);
  });
  it("starts a new row with what the view asks for", () => {
    const owner = attr("owner", "user"), attrs = new Map([["owner", owner], ["stage", stage]]);
    const f = (join: "and" | "or"): FilterGroup => ({ join, items: [{ col: { attr: "owner" }, op: "any_of", value: ["$me"] }, { col: { attr: "stage" }, op: "any_of", value: ["lead", "won"] }, { col: { attr: "stage", via: ["x"] }, op: "is", value: "no" }] } as FilterGroup);
    expect(prefillFrom(f("and"), "me1", attrs).map((x) => x.value)).toEqual(["me1", "lead"]);
    expect(prefillFrom(f("or"), "me1", attrs)).toEqual([]);
  });
});

describe("the board", () => {
  const stage = attr("stage", "status", { listId: "l", config: { options: [{ id: "lead", title: "Lead", color: "grey", targetDays: 14 }, { id: "won", title: "Won", color: "green" }, { id: "old", title: "Old", color: "red", archived: true }] } });
  const cfg: BoardConfig = { columns: [], filter: null, sorts: [], groupBy: { attr: "stage" } };
  const e = (id: string, position: number, s: string | null) => row(id, {}, { id: `e${id}`, position, values: { stage: s } });
  it("has a column for none, and for an archived stage only while something's in it", () => {
    const rows = [e("a", 1, "lead"), e("b", 2, null), e("c", 3, "deleted-option")];
    expect(boardColumns(stage, rows, cfg).map((c) => [c.title, c.rows.length])).toEqual([["No stage", 2], ["Lead", 1], ["Won", 0]]);
    expect(boardColumns(stage, [...rows, e("d", 4, "old")], cfg).map((c) => c.key)).toContain("old");
    expect(boardColumns(stage, rows, { ...cfg, hiddenGroups: ["won"], collapsedGroups: ["lead"], groupOrder: ["won", "lead"] }).map((c) => [c.key, c.hidden, c.collapsed])).toEqual([["", false, false], ["won", true, false], ["lead", false, true]]);
    expect(boardColumns({ ...stage, required: true }, [e("a", 1, "lead")], cfg).map((c) => c.key)).toEqual(["lead", "won"]);
    expect(canBoard(attr("x", "select", { multi: true }))).toBe(false);
  });
  it("reorders columns and keeps new ones by their neighbours", () => {
    const cs = ["a", "b", "c"].map((key) => ({ key }));
    expect(moveGroup(cs, "c", 0)).toEqual(["c", "a", "b"]); expect(moveGroup(cs, "a", 3)).toEqual(["b", "c", "a"]);
    expect(orderGroups([...cs, { key: "d" }], ["c", "a", "b"]).map((c) => c.key)).toEqual(["c", "d", "a", "b"]);
  });
  it("keeps the place a card was dropped, renumbering only when there's no room", () => {
    const column = [e("a", 1024, "lead"), e("b", 2048, "lead"), e("c", 3072, "lead")], x = e("x", 5, "won");
    expect(placeEntries([x], { column, index: 1 })).toEqual([{ id: "ex", position: 1536 }]);
    expect(placeEntries([column[2]], { column, index: 0 })[0].position).toBeLessThan(1024);
    const tight = [e("a", 1, "lead"), e("b", 1, "lead")];
    const moved = placeEntries([x], { column: tight, index: 1 });
    expect(moved.map((m) => m.id)).toEqual(["ea", "ex", "eb"]); expect(new Set(moved.map((m) => m.position)).size).toBe(3);
    expect(isSamePlace([column[1]], { column, index: 1 })).toBe(true); expect(isSamePlace([column[1]], { column, index: 2 })).toBe(false);
  });
  it("tells time in a stage", () => {
    const now = new Date("2026-12-26T12:00:00Z");
    expect(daysSince("2026-12-06T12:00:00Z", now)).toBe(20); expect([0, 3, 20, 100].map(stageAge)).toEqual(["Today", "3d", "20d", "3mo"]);
    const lead = stage.config.options![0];
    expect(isOverdue(15, lead)).toBe(true); expect(isOverdue(14, lead)).toBe(false); expect(isOverdue(99, stage.config.options![1])).toBe(false);
    expect(cardHeight(2, true)).toBe(20 + 22 + 48 + 24);
  });
});

describe("dragging", () => {
  it("scrolls faster nearer the edge, and not at all in the middle", () => {
    expect(autoscroll(300, 0, 600)).toBe(0); expect(autoscroll(10, 0, 600)).toBeLessThan(autoscroll(50, 0, 600)); expect(autoscroll(700, 0, 600)).toBe(18);
  });
  it("finds the gap under the pointer and the cards on screen", () => {
    const h = Array.from({ length: 5000 }, () => 100), t = stack(h, 8);
    expect(dropIndex(t, h, 0)).toBe(0); expect(dropIndex(t, h, 60)).toBe(1); expect(dropIndex(t, h, 1e9)).toBe(5000);
    const [a, b] = stackWindow(t, 100_000, 800, 200);
    expect(b - a).toBeLessThan(16); expect(t[a]).toBeLessThanOrEqual(100_000);
  });
  it("makes room between two places until there isn't any", () => {
    expect(positionsBetween(1, 2, 1)).toEqual([1.5]); expect(positionsBetween(1, 1, 1)).toBeNull(); expect(positionsBetween(null, null, 2)).toEqual([1024, 2048]);
  });
});

describe("views", () => {
  beforeEach(() => resetDrafts());
  it("doesn't call a view changed when it says the same thing", () => {
    const a: BoardConfig = { columns: [col("a")], filter: null, sorts: [], groupBy: null };
    expect(sameConfig(a, { ...a, filter: { join: "and", items: [] }, hiddenGroups: [], hideEmptyGroups: false })).toBe(true);
    expect(sameConfig(a, { ...a, columns: [col("a", { width: 90 })] })).toBe(false);
  });
  it("keeps a draft for the tab", () => {
    const config: BoardConfig = { columns: [], filter: null, sorts: [], groupBy: null };
    setDraft("v1", { config }); expect(getDraft("v1")?.config).toBe(config);
    expect(sessionStorage.getItem("kanbo.crm.view-drafts:")).toContain("v1");
    setDraft("v1", null); expect(getDraft("v1")).toBeUndefined();
  });
  it("names copies and places tabs", () => {
    expect(nextName("Copy", [{ name: "copy" }, { name: "Copy 2" }])).toBe("Copy 3");
    const v = (id: string, position: number) => ({ id, position } as CrmView), vs = [v("a", 1), v("b", 2), v("c", 3)];
    expect(viewPosition(vs, 0, "c")).toBe(0); expect(viewPosition(vs, 1, "c")).toBe(1.5); expect(viewPosition(vs, 2, "a")).toBe(4);
  });
});
