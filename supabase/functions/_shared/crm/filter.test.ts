import { describe, expect, it } from "vitest";
import type { AttrConfig, Attribute, AttrType, ColumnRef, Comms, Condition, CrmRecord, FilterGroup, FilterOp, Row, Value, Values } from "./types.ts";
import type { EvalCtx } from "./evalTypes.ts";
import {
  calcsFor, calculate, cellText, columnInfo, compileFilter, countConditions, describeCondition, describeFilter, filterRows, formatCalc, forView, groupRows, isComplete, matches, OP_LABELS, opsFor, resolve, sortRows, targetOf,
} from "./filter.ts";

const A = (objectId: string, slug: string, type: AttrType, config: AttrConfig = {}, more: Partial<Attribute> = {}): Attribute => ({
  id: `${objectId}.${slug}`, workspaceId: "w", objectId, listId: null, slug, title: slug[0].toUpperCase() + slug.slice(1).replace(/_/g, " "), description: "", type, config, multi: false, required: false, unique: false, system: false, archived: false, defaultValue: null, position: 0, ...more,
});
const stages = [{ id: "lead", title: "Lead", color: "grey" as const }, { id: "won", title: "Won", color: "green" as const }, { id: "lost", title: "Lost", color: "red" as const }, { id: "old", title: "Old", color: "red" as const, archived: true }];
const cats = [{ id: "r", title: "Retail", color: "blue" as const }, { id: "m", title: "Média", color: "red" as const }, { id: "s", title: "Software", color: "teal" as const }];
const attrs: Attribute[] = [
  A("people", "name", "name"), A("people", "email", "email", {}, { multi: true }), A("people", "phone", "phone", {}, { multi: true }), A("people", "company", "record", { objects: ["companies"] }), A("people", "owner", "user"), A("people", "vip", "checkbox"), A("people", "born", "date"),
  A("people", "seen", "timestamp"), A("people", "rating", "rating"), A("people", "score", "number"), A("people", "share", "number", { percent: true }), A("people", "place", "location"), A("people", "bio", "text"), A("people", "site", "url"), A("people", "last", "interaction", { comms: "last" }),
  A("people", "strength", "strength", { comms: "strength" }), A("people", "strongest", "strength", { comms: "strongest" }), A("people", "double", "formula", { expr: "{score} * 2", output: "number" }), A("people", "stage", "status", { options: stages }), A("people", "tags", "select", { options: cats }, { multi: true }),
  A("companies", "name", "text"), A("companies", "domains", "domain", {}, { multi: true }), A("companies", "team", "record", { objects: ["people"] }, { multi: true }), A("companies", "worth", "currency", { currency: "GBP" }), A("companies", "deals", "record", { objects: ["deals"] }, { multi: true }),
  A("deals", "value", "currency", { currency: "GBP" }), A("deals", "stage", "status", { options: stages }), A("deals", "close", "date"),
  { ...A("x", "priority", "select", { options: cats }), id: "list.priority", objectId: null, listId: "list" },
];
const rec = (id: string, objectId: string, name: string, values: Record<string, Value | null>, more: Partial<CrmRecord> = {}): CrmRecord => ({
  id, workspaceId: "w", objectId, name, values: Object.fromEntries(Object.entries(values).map(([k, v]) => [`${objectId}.${k}`, v])) as Values, comms: null, logoUrl: null, createdAt: "2026-12-01T10:00:00Z", createdBy: "u1", createdSource: "person", updatedAt: "2026-12-20T10:00:00Z", ...more,
});
const at = (iso: string) => ({ at: iso, userId: "u1", kind: "email" as const });
const people = [
  rec("ana", "people", "Ana Silva", { name: { first: "Ana", last: "Silva", full: "Ana Silva" }, email: ["ana@acme.com", "ana@home.io"], phone: ["+447700900123"], company: ["acme"], owner: "u1", vip: true, born: "1990-04-03", seen: "2026-12-26T00:30:00Z", rating: 5, score: 10, share: 0.2, place: { city: "London", country: "GB" }, bio: "Loves cafés", site: "https://www.acme.com/ana", stage: "won", tags: ["r", "m"] }, { comms: { last: at("2026-12-25T09:00:00Z"), strength: 4, strongest: "u1" } as Comms }),
  rec("bo", "people", "Bo Éclair", { name: { first: "Bo", last: "Éclair", full: "Dr Bo Éclair" }, email: ["bo@beta.co.uk"], company: ["beta"], owner: "u2", born: "1985-12-31", seen: "2026-12-25T23:30:00Z", score: 9, place: { city: "Paris", country: "FR" }, stage: "lead", tags: ["r"] }, { comms: { strength: 1 }, createdAt: "2026-12-26T08:00:00Z", createdBy: "u2" }),
  rec("cy", "people", "Cy", { vip: false, score: -3, stage: "lead" }), rec("di", "people", "", {}),
];
const others = [
  rec("acme", "companies", "Acme", { name: "Acme", domains: ["acme.com", "acme.co.uk"], team: ["ana", "bo"], worth: 1000, deals: ["d1", "d2"] }), rec("beta", "companies", "Beta", { name: "Beta", domains: ["beta.co.uk"], team: ["bo"], worth: 50 }),
  rec("d1", "deals", "One", { value: 100.1, stage: "won", close: "2026-12-30" }), rec("d2", "deals", "Two", { value: 200.2, stage: "lead", close: "2027-01-02" }),
];
const ctx: EvalCtx = {
  attrs: new Map(attrs.map((a) => [a.id, a])), objects: new Map(), record: (id) => [...people, ...others].find((r) => r.id === id), me: "u1", now: new Date("2026-12-26T20:00:00Z"), tz: "Europe/London", currency: "GBP",
  memberName: (id) => ({ u1: "Zoë Adams", u2: "Al Brown" } as Record<string, string>)[id], listIdsOf: (id) => (id === "ana" ? ["l1", "l2"] : id === "bo" ? ["l2"] : []), nextTask: (id) => (id === "ana" ? "Call Ana" : null), listName: (id) => ({ l1: "Hiring", l2: "Press" } as Record<string, string>)[id],
};
const rows: Row[] = people.map((record) => ({ record, entry: null })), companies: Row[] = others.slice(0, 2).map((record) => ({ record, entry: null }));
const c = (slug: string, via?: string[]): ColumnRef => ({ attr: slug.startsWith("$") || slug.includes(".") ? slug : `people.${slug}`, ...(via ? { via } : {}) });
const cond = (col: ColumnRef, op: FilterOp, value?: unknown, range?: Condition["range"]): Condition => ({ col, op, value, range });
const hits = (cd: Condition, on = rows, x = ctx) => filterRows(on, { join: "and", items: [cd] }, x).map((r) => r.record.id).join(" ");

describe("reading columns", () => {
  it("reads attributes, built-ins and what Kanbo works out", () => {
    const [ana] = rows;
    expect(resolve(ana, c("last"), ctx)).toBe("2026-12-25T09:00:00Z");
    expect([resolve(ana, c("strength"), ctx), resolve(ana, c("strongest"), ctx), resolve(ana, c("double"), ctx)]).toEqual([4, "u1", 20]);
    expect(["$name", "$created_at", "$created_by", "$record_id", "$next_task", "$lists", "$entry_created_at"].map((p) => resolve(ana, c(p), ctx))).toEqual(["Ana Silva", "2026-12-01T10:00:00Z", "u1", "ana", "Call Ana", ["l1", "l2"], null]);
    expect(resolve(rows[3], c("$name"), ctx)).toBeNull();
    expect(resolve(ana, { attr: "gone" }, ctx)).toBeNull();
  });
  it("what was planned and has begun isn't next any more: not shown, sorted or found as to come", () => {
    const next = A("people", "next", "interaction", { comms: "next" }), meeting = A("people", "nextMeeting", "interaction", { comms: "nextMeeting" }), last = A("people", "last", "interaction", { comms: "last" });
    const x: EvalCtx = { ...ctx, attrs: new Map([...ctx.attrs, ...[next, meeting, last].map((a) => [a.id, a] as const)]) };
    const on = (["2026-12-26T19:59:00Z", "2026-12-26T20:30:00Z", "2026-12-28T09:00:00Z"]).map((iso, i): Row => ({ record: { ...people[i], comms: { next: at(iso), nextMeeting: at(iso), last: at(iso) } }, entry: null }));
    expect(on.map((r) => [resolve(r, { attr: next.id }, x), resolve(r, { attr: meeting.id }, x)])).toEqual([[null, null], ["2026-12-26T20:30:00Z", "2026-12-26T20:30:00Z"], ["2026-12-28T09:00:00Z", "2026-12-28T09:00:00Z"]]);
    expect(resolve(on[0], { attr: last.id }, x)).toBe("2026-12-26T19:59:00Z");                       // (the others stay as they are)
    expect([hits(cond({ attr: next.id }, "empty"), on, x), hits(cond({ attr: next.id }, "not_empty"), on, x)]).toEqual(["ana", "bo cy"]);
  });
  it("follows relationships and gathers what several records hold", () => {
    expect(resolve(rows[0], c("companies.domains", ["people.company"]), ctx)).toEqual(["acme.com", "acme.co.uk"]);
    expect(resolve(companies[0], c("deals.value", ["companies.deals"]), ctx)).toBe(300.3);
    expect(resolve(companies[0], c("deals.close", ["companies.deals"]), ctx)).toBe("2027-01-02");
    expect(resolve(companies[0], c("deals.stage", ["companies.deals"]), ctx)).toEqual(["won", "lead"]);
    expect(resolve(companies[0], c("$name", ["companies.team"]), ctx)).toBe("Ana Silva, Bo Éclair");
    expect(resolve(rows[0], c("deals.value", ["people.company", "companies.deals"]), ctx)).toBe(300.3);
    expect(resolve(rows[2], c("companies.domains", ["people.company"]), ctx)).toBeNull();
    expect(cellText(companies[0], c("deals.stage", ["companies.deals"]), ctx)).toBe("Won, Lead");
    expect(cellText(rows[0], c("$lists"), ctx)).toBe("Hiring, Press");
  });
  it("describes them", () => {
    expect(columnInfo(c("companies.domains", ["people.company"]), ctx)).toMatchObject({ type: "domain", title: "Company › Domains", readOnly: true, multi: true });
    expect(columnInfo(c("$created_at"), ctx)).toMatchObject({ type: "timestamp", title: "Created", attr: null, readOnly: true });
    expect(columnInfo(c("double"), ctx)?.readOnly).toBe(true);
    expect(columnInfo({ attr: "gone" }, ctx)).toBeNull();
    expect(columnInfo(c("companies.domains", ["people.owner"]), ctx)).toBeNull();
  });
  it("reads an entry's own values", () => {
    const row: Row = { record: people[0], entry: { id: "e", workspaceId: "w", listId: "list", recordId: "ana", values: { "list.priority": "s" }, position: 0, createdAt: "2026-12-05T00:00:00Z", createdBy: "u2", updatedAt: "" } };
    expect([resolve(row, { attr: "list.priority" }, ctx), resolve(row, c("$entry_created_by"), ctx), resolve(rows[0], { attr: "list.priority" }, ctx)]).toEqual(["s", "u2", null]);
  });
});

describe("filtering", () => {
  const cases: [string, Condition, string][] = [
    ["text ignores case and accents", cond(c("bio"), "contains", "CAFES"), "ana"], ["not_contains keeps empties", cond(c("bio"), "not_contains", "cafe"), "bo cy di"], ["starts", cond(c("$name"), "starts_with", "bo e"), "bo"], ["ends", cond(c("$name"), "ends_with", "silva"), "ana"],
    ["name contains", cond(c("name"), "contains", "dr bo"), "bo"], ["is", cond(c("$name"), "is", "cy"), "cy"], ["is_not", cond(c("$name"), "is_not", "Cy"), "ana bo di"], ["several words, any", cond(c("$name"), "contains", ["cy", "ana"]), "ana cy"],
    ["any address of several", cond(c("email"), "contains", "home.io"), "ana"], ["whole address", cond(c("email"), "is", "Ana <ANA@home.io>"), "ana"], ["one bad email isn't enough", cond(c("email"), "not_contains", "home.io"), "bo cy di"],
    ["phone as people write it", cond(c("phone"), "is", "07700 900 123"), "ana"], ["phone part", cond(c("phone"), "contains", "07700"), "ana"], ["phone start", cond(c("phone"), "starts_with", "+44"), "ana"], ["url without its www", cond(c("site"), "starts_with", "acme.com"), "ana"], ["url is", cond(c("site"), "is", "acme.com/ana/"), "ana"],
    ["number is", cond(c("score"), "is", "10"), "ana"], ["gt", cond(c("score"), "gt", 9), "ana"], ["gte", cond(c("score"), "gte", "9"), "ana bo"], ["lt", cond(c("score"), "lt", 0), "cy"], ["lte leaves out empties", cond(c("score"), "lte", 9), "bo cy"], ["is_not keeps empties", cond(c("score"), "is_not", 10), "bo cy di"],
    ["between, either way round", cond(c("score"), "between", [10, 9]), "ana bo"], ["between, open", cond(c("score"), "between", [null, 9]), "bo cy"], ["percent typed", cond(c("share"), "gte", "20"), "ana"], ["formula", cond(c("double"), "is", 18), "bo"], ["rating", cond(c("rating"), "gte", 4), "ana"],
    ["ticked", cond(c("vip"), "is", true), "ana"], ["not ticked counts never set", cond(c("vip"), "is", false), "bo cy di"], ["ticked as text", cond(c("vip"), "is", "false"), "bo cy di"],
    ["stage any", cond(c("stage"), "any_of", ["won", "lost"]), "ana"], ["stage none", cond(c("stage"), "none_of", ["lead"]), "ana di"], ["by title", cond(c("stage"), "is", "Lead"), "bo cy"], ["tags any", cond(c("tags"), "any_of", ["m"]), "ana"], ["tags all", cond(c("tags"), "all_of", ["m", "r"]), "ana"], ["tags none", cond(c("tags"), "none_of", ["m"]), "bo cy di"], ["option words", cond(c("tags"), "contains", "med"), "ana"],
    ["me", cond(c("owner"), "any_of", ["$me"]), "ana"], ["not me", cond(c("owner"), "none_of", ["$me"]), "bo cy di"], ["created by me", cond(c("$created_by"), "is", "$me"), "ana cy di"], ["strongest", cond(c("strongest"), "any_of", ["u1"]), "ana"], ["person's name", cond(c("owner"), "contains", "brown"), "bo"],
    ["empty", cond(c("email"), "empty"), "cy di"], ["not empty", cond(c("email"), "not_empty"), "ana bo"], ["name empty", cond(c("$name"), "empty"), "di"], ["tick empty", cond(c("vip"), "empty"), "bo cy di"],
    ["strength", cond(c("strength"), "gte", 3), "ana"], ["strength in words", cond(c("strength"), "is", "Very weak"), "bo"], ["no connection", cond(c("strength"), "is", 0), "cy di"], ["strength empty", cond(c("strength"), "empty"), "cy di"],
    ["linked", cond(c("company"), "any_of", ["acme"]), "ana"], ["linked by name", cond(c("company"), "contains", "bet"), "bo"], ["city", cond(c("place"), "contains", "lond"), "ana"], ["country", cond(c("place"), "contains", "UK"), "ana"], ["is a country", cond(c("place"), "is", "France"), "bo"], ["is a city", cond(c("place"), "is", "paris"), "bo"],
    ["in list", cond(c("$lists"), "in_list", ["l1"]), "ana"], ["not in list", cond(c("$lists"), "not_in_list", ["l2"]), "cy di"], ["in no list", cond(c("$lists"), "empty"), "cy di"], ["has a task", cond(c("$next_task"), "not_empty"), "ana"], ["by id", cond(c("$record_id"), "is", "cy"), "cy"],
  ];
  it.each(cases)("%s", (_n, cd, want) => expect(hits(cd)).toBe(want));

  it("goes through relationships: any for yes, all for no", () => {
    expect(hits(cond(c("companies.domains", ["people.company"]), "is", "https://www.acme.com/"))).toBe("ana");
    expect(hits(cond(c("companies.domains", ["people.company"]), "is_not", "acme.com"))).toBe("bo cy di");
    expect(hits(cond(c("people.score", ["companies.team"]), "gt", 9), companies)).toBe("acme");
    expect(hits(cond(c("people.score", ["companies.team"]), "is_not", 9), companies)).toBe("");
    expect(hits(cond(c("deals.stage", ["companies.deals"]), "all_of", ["won", "lead"]), companies)).toBe("acme");
    expect(hits(cond(c("deals.stage", ["companies.deals"]), "empty"), companies)).toBe("beta");
    expect(hits(cond(c("people.owner", ["companies.team"]), "any_of", ["$me"]), companies)).toBe("acme");
    expect(hits(cond(c("$lists", ["companies.team"]), "in_list", ["l1"]), companies)).toBe("acme");
  });
  it("reads days in the person's zone", () => {
    expect(hits(cond(c("born"), "before", "1990-04-03"))).toBe("bo");
    expect(hits(cond(c("born"), "after", "1985-12-31"))).toBe("ana");
    expect(hits(cond(c("born"), "on", "03/04/1990"))).toBe("ana");
    expect(hits(cond(c("born"), "between", ["1985-01-01", "1990-04-03"]))).toBe("ana bo");
    expect(hits(cond(c("born"), "between", undefined, { from: "1990-01-01" }))).toBe("ana");
    expect(hits(cond(c("seen"), "on", "today"))).toBe("ana");
    expect(hits(cond(c("seen"), "on", "today"), rows, { ...ctx, tz: "Europe/Paris" })).toBe("ana bo");                     // 23:30 in London is tomorrow in Paris
    expect(hits(cond(c("seen"), "before", "2026-12-26"))).toBe("bo");
    expect(hits(cond(c("seen"), "after", "2026-12-25T23:59:00Z"))).toBe("ana");
    expect(hits(cond(c("seen"), "is_not", "2026-12-25"))).toBe("ana cy di");
    expect(hits(cond(c("$created_at"), "within", undefined, { unit: "day", n: 7, dir: "last" }))).toBe("bo");
    expect(hits(cond(c("$created_at"), "within", { unit: "month", n: 1, dir: "this" }))).toBe("ana bo cy di");
    expect(hits(cond(c("last"), "within", undefined, { unit: "week", n: 1, dir: "this" }))).toBe("ana");
    expect(hits(cond(c("deals.close", ["companies.deals"]), "within", undefined, { unit: "week", n: 1, dir: "next" }), companies)).toBe("acme");
  });
  it("draws the line at a clock change", () => {
    const r = (seen: string): Row => ({ record: rec("x", "people", "x", { seen }), entry: null }), f: FilterGroup = { join: "and", items: [cond(c("seen"), "on", "2026-03-29")] };
    expect(["2026-03-28T23:59:59Z", "2026-03-29T00:00:00Z", "2026-03-29T22:59:59Z", "2026-03-29T23:00:00Z"].map((s) => matches(r(s), f, ctx))).toEqual([false, true, true, false]);
  });
  it("asks the history what a stage was", () => {
    const asked: unknown[] = [], x: EvalCtx = { ...ctx, was: (row, id, ids, from, to) => { asked.push([id, ids, from?.toISOString(), to?.toISOString()]); return row.record.id === "cy"; } };
    expect(hits(cond(c("stage"), "was", ["Won"], { from: "2026-12-01", to: "2026-12-02" }), rows, x)).toBe("cy");
    expect(asked[0]).toEqual(["people.stage", ["won"], "2026-12-01T00:00:00.000Z", "2026-12-03T00:00:00.000Z"]);
    expect(hits(cond(c("stage"), "was", ["won"]))).toBe("ana");
  });
  it("joins groups inside groups", () => {
    const f: FilterGroup = { join: "or", items: [cond(c("score"), "lt", 0), { join: "and", items: [cond(c("tags"), "any_of", ["r"]), { join: "or", items: [cond(c("vip"), "is", true), cond(c("$name"), "is", "nobody")] }] }] };
    expect(filterRows(rows, f, ctx).map((r) => r.record.id)).toEqual(["ana", "cy"]);
    expect(countConditions(f, ctx)).toBe(4);
  });
  it("ignores what isn't finished, and never widens over a deleted attribute", () => {
    for (const cd of [cond(c("bio"), "contains", ""), cond(c("score"), "gt"), cond(c("score"), "gt", "abc"), cond(c("stage"), "any_of", []), cond(c("born"), "within"), cond(c("born"), "on", "soon"), cond(c("vip"), "is"), cond(c("score"), "between", [null, ""])]) { expect(hits(cd), JSON.stringify(cd)).toBe("ana bo cy di"); expect(isComplete(cd, ctx)).toBe(false); }
    expect(hits(cond({ attr: "gone" }, "is_not", "x"))).toBe("");
    expect(filterRows(rows, { join: "or", items: [cond(c("bio"), "contains", ""), cond(c("score"), "is", 10)] }, ctx)).toHaveLength(1);
    expect(matches(rows[0], { join: "or", items: [] }, ctx)).toBe(true);
    expect(matches(rows[0], { join: "and", items: [{ join: "or", items: [] }] }, ctx)).toBe(true);
    expect(matches(rows[0], null, ctx)).toBe(true);
    expect(filterRows(rows, null, ctx)).toBe(rows);
    expect(hits(cond(c("owner"), "any_of", ["$me"]), rows, { ...ctx, me: null })).toBe("");
  });
  it("compiles once per context, and again when the day or person changes", () => {
    const f: FilterGroup = { join: "and", items: [cond(c("owner"), "any_of", ["$me"])] };
    expect(compileFilter(f, ctx)).toBe(compileFilter(f, ctx));
    const x = { ...ctx };
    expect(matches(rows[0], f, x)).toBe(true);
    x.me = "u2";
    expect(matches(rows[0], f, x)).toBe(false);
  });
  it("handles every operator it offers, on every type, without throwing", () => {
    for (const a of attrs) for (const op of opsFor(a.type, columnInfo({ attr: a.id }, ctx))) { expect(OP_LABELS[op]).toBeTruthy(); for (const v of ["x", 3, "2026-01-01", ["r"], null]) expect(() => hits(cond({ attr: a.id }, op, v))).not.toThrow(); }
  });
});

describe("sorting", () => {
  const order = (col: ColumnRef, dir: "asc" | "desc" = "asc", on = rows) => sortRows(on, [{ col, dir }], ctx).map((r) => r.record.id).join(" ");
  it("puts empties last both ways", () => {
    expect([order(c("score")), order(c("score"), "desc")]).toEqual(["cy bo ana di", "ana bo cy di"]);
    expect([order(c("born")), order(c("born"), "desc")]).toEqual(["bo ana cy di", "ana bo cy di"]);
  });
  it("uses the options' own order, people's and records' names", () => {
    expect(order(c("stage"))).toBe("bo cy ana di");
    expect(order(c("owner"))).toBe("bo ana cy di");
    expect(order(c("company"), "desc")).toBe("bo ana cy di");
    expect(order(c("name"))).toBe("ana bo cy di");
    expect(order(c("vip"), "desc")).toBe("ana bo cy di");
    expect(order(c("seen"))).toBe("bo ana cy di");
    expect(order(c("companies.worth", ["people.company"]))).toBe("bo ana cy di");
    expect(order(c("$lists"), "desc")).toBe("ana bo cy di");
  });
  it("is stable, by several keys, and leaves the original alone", () => {
    const before = [...rows];
    expect(sortRows(rows, [{ col: c("stage"), dir: "asc" }, { col: c("score"), dir: "asc" }], ctx).map((r) => r.record.id)).toEqual(["cy", "bo", "ana", "di"]);
    expect(rows).toEqual(before);
    expect(sortRows(rows, [], ctx)).toBe(rows);
    expect(sortRows(rows, [{ col: { attr: "gone" }, dir: "asc" }], ctx)).toBe(rows);
    const same = Array.from({ length: 50 }, (_, i): Row => ({ record: rec(String(i), "people", "Same", {}), entry: null }));
    expect(sortRows(same, [{ col: c("$name"), dir: "desc" }], ctx)).toEqual(same);
  });
  it("counts in names", () => {
    const n = ["Unit 10", "unit 9", "Unit 1", "Únit 2"].map((s, i): Row => ({ record: rec(String(i), "people", s, {}), entry: null }));
    expect(sortRows(n, [{ col: c("$name"), dir: "asc" }], ctx).map((r) => r.record.name)).toEqual(["Unit 1", "Únit 2", "unit 9", "Unit 10"]);
  });
});

describe("grouping", () => {
  const of = (col: ColumnRef, on = rows) => groupRows(on, col, ctx).map((g) => `${g.key || "-"}:${g.label}:${g.rows.map((r) => r.record.id).join(",")}`);
  it("gives a board every column, in order", () => {
    expect(of(c("stage"))).toEqual(["lead:Lead:bo,cy", "won:Won:ana", "lost:Lost:", "-:No stage:di"]);
    expect(groupRows(rows, c("stage"), ctx)[1].color).toBe("green");
    expect(of(c("stage"), [{ record: rec("z", "people", "z", { stage: "old" }), entry: null }])).toContain("old:Old:z");
  });
  it("puts everything linked to what they can't open in one group, last, and only once it's known", () => {
    const on = [...rows, ...["x1", "x2"].map((id) => ({ record: rec(`to-${id}`, "people", id, { company: [id] }), entry: null }))];
    const by = (closed?: (id: string) => boolean) => groupRows(on, c("company"), { ...ctx, closed }).map((g) => `${g.key || "-"}:${g.label}:${g.rows.map((r) => r.record.id).join(",")}`);
    expect(by(() => true)).toEqual(["acme:Acme:ana", "beta:Beta:bo", "$closed:Not shared with you:to-x1,to-x2", "-:No company:cy,di"]);
    // still on their way: nothing is said about whose they are
    expect(by(() => false).join()).not.toContain("Not shared");
  });
  it("puts a row in each of its groups, and sorts the rest naturally", () => {
    expect(of(c("tags"))).toEqual(["r:Retail:ana,bo", "m:Média:ana", "s:Software:", "-:No tags:cy,di"]);
    expect(of(c("owner"))).toEqual(["u2:Al Brown:bo", "u1:Zoë Adams:ana", "-:No owner:cy,di"]);
    expect(of(c("company"))).toEqual(["acme:Acme:ana", "beta:Beta:bo", "-:No company:cy,di"]);
    expect(of(c("vip"))).toEqual(["true:Yes:ana", "false:No:bo,cy,di"]);
    expect(of(c("born"))).toEqual(["1985-12-01:Dec 1985:bo", "1990-04-01:Apr 1990:ana", "-:No born:cy,di"]);
    expect(of(c("place"))).toEqual(["FR:France:bo", "GB:United Kingdom:ana", "-:No place:cy,di"]);
    expect(of(c("strength"))).toEqual(["4:Strong:ana", "1:Very weak:bo", "0:No connection:cy,di"]);
    expect(of(c("$created_by"))).toEqual(["u2:Al Brown:bo", "u1:Zoë Adams:ana,cy,di"]);
  });
});

describe("calculations", () => {
  const calc = (col: ColumnRef, k: Parameters<typeof calculate>[2], on = rows) => { const v = calculate(on, col, k, ctx); return [v, formatCalc(col, k, v, ctx)]; };
  it("works them out and says them", () => {
    expect(calc(c("score"), "sum")).toEqual([16, "16"]);
    expect(calc(c("score"), "avg")).toEqual([16 / 3 > 5 ? Number((16 / 3).toPrecision(14)) : 0, "5.33"]);
    expect(calc(c("score"), "median")).toEqual([9, "9"]);
    expect(calc(c("score"), "range")).toEqual([13, "13"]);
    expect(calc(c("deals.value", ["companies.deals"]), "sum", companies)).toEqual([300.3, "£300.30"]);
    expect(calc(c("email"), "filled")).toEqual([2, "2"]);
    expect(calc(c("email"), "percent_filled")).toEqual([0.5, "50%"]);
    expect(calc(c("tags"), "unique")).toEqual([2, "2"]);
    expect(calc(c("born"), "earliest")).toEqual(["1985-12-31", "31 Dec 1985"]);
    expect(calc(c("born"), "range")).toEqual([1554, "1,554 days"]);
    expect(calc(c("seen"), "latest")).toEqual(["2026-12-26T00:30:00Z", "26 Dec 2026"]);
    expect(calc(c("vip"), "unchecked")).toEqual([3, "3"]);
    expect(calc(c("share"), "avg")).toEqual([0.2, "20%"]);
    expect(calc(c("score"), "none")).toEqual([null, ""]);
  });
  it("says nothing about nothing, but a sum of nothing is nought", () => {
    expect([calculate([], c("score"), "sum", ctx), calculate([], c("score"), "avg", ctx), calculate([], c("score"), "count", ctx), calculate([], c("score"), "percent_filled", ctx), calculate([], c("born"), "latest", ctx)]).toEqual([0, null, 0, null, null]);
  });
  it("offers the right ones", () => {
    expect(calcsFor("currency")).toContain("median");
    expect(calcsFor("text")).not.toContain("sum");
    expect(calcsFor("formula", columnInfo(c("double"), ctx))).toContain("sum");
    expect(opsFor("formula", columnInfo(c("double"), ctx))).toContain("between");
    expect(opsFor("select", columnInfo(c("tags"), ctx))).toContain("all_of");
    expect(opsFor("select")).not.toContain("all_of");
    expect(opsFor("status")).toContain("was");
  });
});

describe("filters in words", () => {
  it.each<[Condition, string]>([
    [cond(c("stage"), "any_of", ["lead", "won"]), "Stage is Lead or Won"], [cond(c("owner"), "any_of", ["$me"]), "Owner is me"], [cond(c("owner"), "none_of", ["u2"]), "Owner is not Al Brown"], [cond(c("score"), "gte", 3), "Score is at least 3"], [cond(c("score"), "between", [1, null]), "Score is between 1 and …"],
    [cond(c("$created_at"), "within", undefined, { unit: "day", n: 7, dir: "last" }), "Created is in the last 7 days"], [cond(c("born"), "within", undefined, { unit: "month", n: 1, dir: "previous" }), "Born is last month"],
    [cond(c("born"), "within", undefined, { unit: "day", n: 1, dir: "previous" }), "Born is yesterday"], [cond(c("born"), "within", undefined, { unit: "quarter", n: 2, dir: "previous" }), "Born is in the 2 quarters before this quarter"], [cond(c("born"), "within", undefined, { unit: "month", n: 1, dir: "this" }), "Born is this month"], [cond(c("born"), "before", "2026-01-02"), "Born is before 2 Jan 2026"], [cond(c("vip"), "is", true), "Vip is ticked"],
    [cond(c("stage"), "was", ["won"], { unit: "month", n: 3, dir: "last" }), "Stage was ever Won in the last 3 months"], [cond(c("$lists"), "in_list", ["l1"]), "In Hiring"], [cond(c("bio"), "contains", "x"), "Bio contains “x”"], [cond(c("bio"), "contains", ""), "Bio contains …"], [cond(c("bio"), "empty"), "Bio is empty"], [cond({ attr: "gone" }, "is", 1), "A deleted attribute"],
    [cond(c("companies.worth", ["people.company"]), "gt", 1000), "Company › Worth is more than £1,000"], [cond(c("tags"), "all_of", ["r", "m"]), "Tags includes Retail and Média"], [cond(c("strength"), "gte", 3), "Strength is at least Good"],
  ])("%#", (cd, want) => expect(describeCondition(cd, ctx)).toBe(want));
  it("joins them", () => expect(describeFilter({ join: "or", items: [cond(c("vip"), "is", true), { join: "and", items: [cond(c("bio"), "empty"), cond(c("score"), "is", 1)] }] }, ctx)).toBe("Vip is ticked or (Bio is empty and Score is 1)"));
});

describe("20,000 rows", () => {
  const first = ["Ana", "Bo", "Cy", "Élodie", "Finn", "Grace"], many: Row[] = [];
  let seed = 7;
  const rnd = (n: number) => { seed = (seed * 16807) % 2147483647; return seed % n; };
  for (let i = 0; i < 20_000; i++) {
    const f = first[rnd(6)], l = `Name${rnd(5000)}`;
    many.push({ record: rec(`p${i}`, "people", `${f} ${l}`, { name: { first: f, last: l, full: `${f} ${l}` }, email: [`${f}${i}@x${rnd(500)}.com`.toLowerCase()], owner: rnd(3) ? "u1" : "u2", stage: ["lead", "won", "lost"][rnd(3)], score: rnd(1000), tags: rnd(2) ? ["r", "m"] : null, seen: new Date(1.7e12 + rnd(1e9) * 60).toISOString(), company: ["acme"] }), entry: null });
  }
  const f: FilterGroup = { join: "and", items: [cond(c("stage"), "any_of", ["lead", "won"]), { join: "or", items: [cond(c("email"), "contains", "x1"), cond(c("score"), "gte", 100)] }, cond(c("seen"), "after", "2000-01-01")] };
  const sorts = [{ col: c("stage"), dir: "asc" as const }, { col: c("owner"), dir: "desc" as const }, { col: c("$name"), dir: "asc" as const }, { col: c("seen"), dir: "desc" as const }];
  it("filters and sorts by four keys well inside 150ms", () => {
    const times = Array.from({ length: 5 }, () => { const x = { ...ctx }, t = performance.now(); const out = sortRows(filterRows(many, f, x), sorts, x); expect(out.length).toBeGreaterThan(10_000); return performance.now() - t; }).sort((a, b) => a - b);
    expect(times[2]).toBeLessThan(150);
  });
  it("groups and calculates them quickly", () => {
    const t = performance.now();
    for (const g of groupRows(many, c("seen"), ctx)) calculate(g.rows, c("score"), "median", ctx);
    groupRows(many, c("tags"), ctx); calculate(many, c("email"), "unique", ctx);
    expect(performance.now() - t).toBeLessThan(400);
  });
});

describe("the next task is a day", () => {
  const due: Record<string, string> = { ana: "2026-12-20", bo: "2027-01-02", cy: "Send the deck" };   // cy's has no day, so it's known by its title
  const x: EvalCtx = { ...ctx, nextTask: (id) => due[id] ?? null }, col = c("$next_task");
  it("compares, sorts and reads as one", () => {
    expect(opsFor("tasks", columnInfo(col, x)!)).toContain("within");
    expect(hits(cond(col, "before", "today"), rows, x)).toBe("ana");
    expect(hits(cond(col, "within", undefined, { unit: "day", n: 10, dir: "next" }), rows, x)).toBe("bo");
    expect(hits(cond(col, "not_empty"), rows, x)).toBe("ana bo cy");
    expect(sortRows(rows, [{ col, dir: "asc" }], x).map((r) => r.record.id).slice(0, 2)).toEqual(["ana", "bo"]);
    expect([cellText(rows[1], col, x), cellText(rows[2], col, x)]).toEqual(["2 Jan 2027", "Send the deck"]);
  });
  it("groups by month, with the ones that have no day last", () => {
    const g = groupRows(rows, col, x);
    expect(g.map((k) => k.rows.map((r) => r.record.id).join())).toContain("cy");
    expect(g.some((k) => /Send the deck|Invalid|NaN/.test(k.label))).toBe(false);
  });
});

describe("changing a linked record's value from the table", () => {
  it("says which record and attribute a cell stands for", () => {
    const domains = c("companies.domains", ["people.company"]);
    expect([columnInfo(domains, ctx)!.readOnly, columnInfo(domains, ctx)!.viaTarget]).toEqual([true, true]);
    expect(targetOf(rows[0], domains, ctx)).toEqual({ recordId: "acme", attributeId: "companies.domains" });
    expect(targetOf(rows[1], c("$name", ["people.company"]), ctx)).toEqual({ recordId: "beta", attributeId: "companies.name" });
  });
  it("says why when it isn't exactly one, can't be opened, or is worked out", () => {
    const why = (row: Row, col: ColumnRef) => (targetOf(row, col, ctx) as { why?: string }).why ?? "";
    expect(why(companies[0], c("people.score", ["companies.team"]))).toBe("Linked to 2 records, so open one to change it.");
    expect(why(rows[0], c("deals.value", ["people.company", "companies.deals"]))).toMatch(/^Linked to 2 /);         // at any step
    expect(why(rows[2], c("companies.domains", ["people.company"]))).toMatch(/^Nothing is linked under Company/);
    expect(why({ record: rec("ed", "people", "Ed", { company: ["secret"] }), entry: null }, c("companies.domains", ["people.company"]))).toBe("You can’t open the linked record.");
    for (const slug of ["people.double", "people.last", "$created_at", "$since:people.stage"]) {
      const col = c(slug, ["companies.team"]);
      expect([columnInfo(col, ctx)?.viaTarget, why(companies[1], col)]).toEqual([undefined, "This can’t be changed from here."]);
    }
    expect(columnInfo(c("score"), ctx)!.viaTarget).toBeUndefined();
  });
});

describe("time in a stage", () => {
  const since: Record<string, string | null> = { ana: "2026-12-14T20:00:00Z", bo: "2026-12-26T17:00:00Z", cy: null };          // cy's history hasn't loaded
  const x: EvalCtx = { ...ctx, stageSince: (r, a) => (a === "people.stage" ? since[r.record.id] ?? null : null) }, col = c("$since:people.stage");
  it("is a number of days nobody can type over, and nothing until it's known", () => {
    const info = columnInfo(col, x)!;
    expect([info.type, info.title, info.readOnly, info.attr, info.multi]).toEqual(["number", "Time in stage", true, null, false]);
    expect(rows.map((r) => resolve(r, col, x))).toEqual([12, 0.1, null, null]);
    expect(rows.map((r) => cellText(r, col, x))).toEqual(["12 days", "Under a day", "", ""]);
    expect(resolve(rows[0], c("$since:people.stage"), ctx)).toBeNull();             // nothing to count from
    expect([columnInfo(c("$since:people.tags"), x), columnInfo(c("$since:gone"), x)]).toEqual([null, null]);
    // half an hour short of thirty days is still 29, as it is on the board
    const late: EvalCtx = { ...x, stageSince: () => new Date(x.now.getTime() - 30 * 86_400_000 + 1_800_000).toISOString() };
    expect([cellText(rows[0], col, late), hits(cond(col, "is", 29), rows.slice(0, 1), late)]).toEqual(["29 days", "ana"]);
  });
  it("sorts, filters, averages and reads as days", () => {
    expect(sortRows(rows, [{ col, dir: "desc" }], x).map((r) => r.record.id).slice(0, 2)).toEqual(["ana", "bo"]);
    expect([hits(cond(col, "gt", 7), rows, x), hits(cond(col, "lt", "1 day"), rows, x), hits(cond(col, "between", [1, 30]), rows, x), hits(cond(col, "empty"), rows, x)]).toEqual(["ana", "bo", "ana", "cy di"]);
    expect(formatCalc(col, "avg", calculate(rows, col, "avg", x), x, { decimals: 2 })).toBe("6.1 days");
    // whole days are any time on that day
    const y: EvalCtx = { ...x, stageSince: () => "2026-12-14T09:00:00Z" };
    expect([hits(cond(col, "is", 12), rows, y), hits(cond(col, "is", 13), rows, y), hits(cond(col, "is_not", 12), rows, y)]).toEqual(["ana bo cy", "", "di"]);
    expect(describeCondition(cond(col, "gt", 1), x)).toBe("Time in stage is more than 1 day");
  });
  it("is over its target from the day after it, never on the day itself", () => {
    const timed = A("people", "stage", "status", { options: [{ ...stages[0], targetDays: 30 }, { ...stages[1], targetDays: null }, stages[2]] });
    const y = (days: Record<string, number | null>): EvalCtx => ({ ...x, attrs: new Map(ctx.attrs).set(timed.id, timed), stageSince: (r, a) => (a !== timed.id || days[r.record.id] == null ? null : new Date(x.now.getTime() - days[r.record.id]! * 86_400_000 - 60_000).toISOString()) });
    const lead = (id: string, stage: string | null = "lead"): Row => ({ record: rec(id, "people", id, stage ? { stage } : {}), entry: null });
    const some = [lead("thirty"), lead("later"), lead("unknown"), lead("untimed", "won"), lead("none", null)], known = { thirty: 30, later: 31, unknown: null, untimed: 400, none: 400 };
    expect(hits(cond(col, "over_target"), some, y(known))).toBe("later");
    expect(some.map((r) => cellText(r, col, y(known)))).toEqual(["30 days", "31 days", "", "400 days", ""]);
    // by the target of the stage it's in now, and complete with nothing typed
    expect([isComplete(cond(col, "over_target"), y(known)), describeCondition(cond(col, "over_target"), y(known))]).toEqual([true, "Time in stage is over its target"]);
    // through a link: any of them (Bo's a lead and in both; Ana's stage has no target)
    const company = c("$since:people.stage", ["companies.team"]);
    expect([hits(cond(company, "over_target"), companies, y({ ana: 3, bo: 31 })), hits(cond(company, "over_target"), companies, y({ ana: 400, bo: 30 }))]).toEqual(["acme beta", ""]);
  });
  it("offers being over its target first, only where a stage has one and nowhere else", () => {
    const timed = A("people", "stage", "status", { options: [{ ...stages[0], targetDays: 14 }, stages[1]] }), y: EvalCtx = { ...x, attrs: new Map(ctx.attrs).set(timed.id, timed) };
    expect(opsFor("number", columnInfo(col, y)!)[0]).toBe("over_target");
    for (const info of [columnInfo(col, x)!, columnInfo(c("score"), y)!, columnInfo(c("stage"), y)!]) expect(opsFor(info.type, info)).not.toContain("over_target");
    expect([hits(cond(c("score"), "over_target"), rows, y), hits(cond(c("stage"), "over_target"), rows, y)]).toEqual(["", ""]);       // by hand, on something that has no target
    expect(OP_LABELS.over_target).toBe("is over its target");
  });
  it("through a relationship it's the longest, not the total", () => {
    const y: EvalCtx = { ...x, stageSince: (r) => (r.record.id === "d1" ? "2026-12-16T20:00:00Z" : "2026-12-21T20:00:00Z") }, deals = c("$since:deals.stage", ["companies.deals"]);
    expect(columnInfo(deals, y)!.title).toBe("Deals › Time in stage");
    expect(resolve(companies[0], deals, y)).toBe(10);
  });
});

describe("a view of an attribute that's been archived", () => {
  const shut = (...ids: string[]): EvalCtx => ({ ...ctx, attrs: new Map([...ctx.attrs].map(([id, a]) => [id, ids.includes(id) ? { ...a, archived: true } : a])) });
  const x = shut("people.tags", "people.score"), v = forView(x);
  it("leaves out its column, its filter, its sort and what's reached through it", () => {
    expect([columnInfo(c("tags"), v), resolve(rows[0], c("tags"), v), columnInfo(c("companies.domains", ["people.company"]), forView(shut("people.company")))]).toEqual([null, null, null]);
    expect(columnInfo(c("companies.domains", ["people.company"]), v)?.title).toBe("Company › Domains");
    expect(hits(cond(c("tags"), "any_of", ["m"]), rows, v)).toBe("ana bo cy di");
    expect(sortRows(rows, [{ col: c("score"), dir: "asc" }], v).map((r) => r.record.id)).toEqual(rows.map((r) => r.record.id));
    const f: FilterGroup = { join: "and", items: [cond(c("tags"), "any_of", ["m"]), { join: "or", items: [cond(c("score"), "gt", 1)] }, cond(c("stage"), "any_of", ["won"])] };
    expect([countConditions(f, v), describeFilter(f, v)]).toEqual([1, "Stage is Won"]);
    expect(columnInfo(c("$since:people.stage"), forView(shut("people.stage")))).toBeNull();
  });
  it("is still read by formulas, and by everything that isn't a view", () => {
    expect(resolve(rows[0], c("double"), v)).toBe(20);
    expect([resolve(rows[0], c("score"), x), hits(cond(c("tags"), "any_of", ["m"]), rows, x)]).toEqual([10, "ana"]);
  });
  it("costs nothing when nothing is archived", () => { expect(forView(ctx)).toBe(ctx); expect(forView(v)).toBe(v); expect(forView(x)).toBe(v); });
});

describe("a figure under a column follows the view's own style", () => {
  it("numbers, money, formulas and dates", () => {
    const deals: Row[] = others.slice(2).map((record) => ({ record, entry: null }));
    expect(formatCalc(c("deals.value"), "sum", 1_234_000, ctx, { compact: true })).toMatch(/^£1\.2M$/i);
    expect(formatCalc(c("deals.value"), "sum", calculate(deals, c("deals.value"), "sum", ctx), ctx, { decimals: 0, display: "code" })).toBe("GBP 300");
    expect(formatCalc(c("double"), "sum", 1234.5, ctx, { decimals: 2, grouping: false })).toBe("1234.50");
    expect(formatCalc(c("deals.close"), "latest", "2027-01-02", ctx, { date: "iso" })).toBe("2027-01-02");
    expect(formatCalc(c("deals.close"), "latest", "2027-01-02", ctx)).toBe("2 Jan 2027");
  });
});
