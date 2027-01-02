import { describe, expect, it } from "vitest";
import type { AttrConfig, Attribute, AttrType, Comms, CrmRecord, Row, Value, Values } from "./types.ts";
import type { EvalCtx } from "./evalTypes.ts";
import { checkFormula, evaluateFormula, FORMULA_DOCS, formulaOutput, formulaReferences } from "./formula.ts";

const A = (objectId: string, slug: string, type: AttrType, config: AttrConfig = {}, more: Partial<Attribute> = {}): Attribute => ({
  id: `${objectId}.${slug}`, workspaceId: "w", objectId, listId: null, slug, title: slug.replace(/_/g, " "), description: "", type, config, multi: false, required: false, unique: false, system: false, archived: false, defaultValue: null, position: 0, ...more,
});
const stages = [{ id: "s1", title: "Lead", color: "grey" as const }, { id: "s2", title: "In progress", color: "blue" as const }, { id: "s3", title: "Won", color: "green" as const }];
const base: Attribute[] = [
  A("deals", "name", "text"), A("deals", "stage", "status", { options: stages }), A("deals", "value", "currency", { currency: "GBP" }), A("deals", "seats", "number"), A("deals", "probability", "number", { percent: true }), A("deals", "vip", "checkbox"),
  A("deals", "close_date", "date"), A("deals", "signed_at", "timestamp"), A("deals", "owner", "user"), A("deals", "company", "record", { objects: ["companies"] }), A("deals", "tags", "select", { options: [{ id: "r", title: "Retail", color: "blue" }, { id: "m", title: "Média", color: "red" }] }, { multi: true }),
  A("deals", "budget_note", "text"), A("deals", "place", "location"), A("deals", "rating", "rating"),
  A("companies", "name", "text"), A("companies", "domains", "domain", {}, { multi: true }), A("companies", "deals", "record", { objects: ["deals"] }, { multi: true }), A("companies", "last", "interaction", { comms: "last" }), A("companies", "strength", "strength", { comms: "strength" }), A("companies", "head", "record", { objects: ["companies"] }),
];
const rec = (id: string, objectId: string, name: string, values: Record<string, Value | null>, comms: Comms | null = null): CrmRecord => ({
  id, workspaceId: "w", objectId, name, values: Object.fromEntries(Object.entries({ name, ...values }).map(([k, v]) => [`${objectId}.${k}`, v])) as Values, comms, logoUrl: null, createdAt: "2026-12-01T10:00:00Z", createdBy: "u1", createdSource: "person", updatedAt: "2026-12-20T10:00:00Z",
});
const records = [
  rec("d1", "deals", "Big deal", { stage: "s2", value: 12000, seats: 25, probability: 0.5, vip: true, close_date: "2027-01-31", signed_at: "2026-07-01T23:30:00Z", owner: "u1", company: ["c1"], tags: ["r", "m"], budget_note: "around £1.2m", place: { city: "London", country: "GB" }, rating: 4 }),
  rec("d2", "deals", "Small", { value: 500 }), rec("d3", "deals", "Other", { value: 1500.25, stage: "s3" }),
  rec("c1", "companies", "Acme", { domains: ["acme.com", "acme.co.uk"], deals: ["d1", "d3", "d2"], head: ["c1"] }, { last: { at: "2026-12-24T09:00:00Z", userId: "u1", kind: "email" }, strength: 4 }),
];
const ctxOf = (extra: Attribute[] = [], more: Partial<EvalCtx> = {}): EvalCtx => ({
  attrs: new Map([...base, ...extra].map((a) => [a.id, a])), objects: new Map(), record: (id) => records.find((r) => r.id === id), me: "u1", now: new Date("2026-12-26T20:00:00Z"), tz: "Europe/London", currency: "GBP",
  memberName: (id) => ({ u1: "Ana Silva", u2: "Tom Reed" } as Record<string, string>)[id], ...more,
});
const run = (expr: string, o: { on?: string; output?: AttrConfig["output"]; more?: Partial<EvalCtx>; extra?: Attribute[] } = {}): Value | null => {
  const record = records.find((r) => r.id === (o.on ?? "d1"))!, f = A(record.objectId, "f", "formula", { expr, output: o.output }), ctx = ctxOf([...(o.extra ?? []), f], o.more);
  const checked = checkFormula(expr, [...ctx.attrs.values()].filter((a) => a.objectId === record.objectId && a.id !== f.id), ctx, f.id);
  if (!checked.ok) throw new Error(checked.error);
  return evaluateFormula(f, { record, entry: null }, ctx);
};
const check = (expr: string, extra: Attribute[] = [], self?: string) => checkFormula(expr, [...base, ...extra].filter((a) => a.objectId === "deals"), ctxOf(extra), self);
const wrong = (expr: string, extra: Attribute[] = [], self?: string) => { const c = check(expr, extra, self); if (c.ok) throw new Error(`${expr} passed`); return c; };

describe("the next time with somebody", () => {
  it("is nothing once it has begun, as in the column", () => {
    const next = A("companies", "next", "interaction", { comms: "next" }), f = A("companies", "f", "formula", { expr: "{next}", output: "timestamp" }), ctx = ctxOf([next, f]);
    const on = (iso: string) => evaluateFormula(f, { record: { ...records.find((r) => r.id === "c1")!, comms: { next: { at: iso, userId: "u1", kind: "meeting" } } }, entry: null }, ctx);
    expect([on("2026-12-26T19:59:00Z"), on("2026-12-26T20:30:00Z")]).toEqual([null, "2026-12-26T20:30:00.000Z"]);
  });
});

describe("reading the language", () => {
  it.each<[string, Value | null]>([
    ["1 + 2 * 3", 7], ["(1 + 2) * 3", 9], ["2 ^ 3 ^ 2", 512], ["-2 ^ 2", -4], ["2 ^ -1", 0.5], ["10 - 4 - 3", 3], ["100 / 10 / 2", 5], ["0.1 + 0.2", 0.3], ["20% * 50", 10], ["5 × 4 ÷ 2 − 1", 9], ["--3", 3], ["1 - -1", 2],
    ["1 + 1 = 2 and not 1 > 2", true], ["true or false and false", true], ["(true or false) and false", false], ["not true or true", true], ["1 < 2 = true", null as never],
  ].filter(([e]) => e !== "1 < 2 = true") as [string, Value | null][])("%s", (e, want) => expect(run(e)).toBe(want));
  it.each<[string, Value | null]>([
    ["\"a\" & \"b\" & 1 + 1", "ab2"], ["\"a\" + 1", "a1"], ["'it''s'".replace("''", "\\'"), "it's"], ["“curly” & \" ok\"", "curly ok"], ["\"line\\nbreak\"", "line\nbreak"], ["1 != 2 && 3 <> 4 || !true", true], ["IF(TRUE; \"y\"; \"n\")", "y"],
  ])("%s", (e, want) => expect(run(e)).toBe(want));
  it("gives ?? to the value beside it", () => {
    expect(run("{seats} + {value} ?? 5", { on: "d2" })).toBeNull();
    expect(run("{value} + {seats} ?? 5", { on: "d2" })).toBe(505);
    expect(run("{seats} ?? 2 * 10", { on: "d2" })).toBe(20);
    expect(run("{seats} ?? -1", { on: "d2" })).toBe(-1);
  });
});

describe("attributes", () => {
  it("reads each kind the way it shows", () => {
    expect(run("{stage}")).toBe("In progress");
    expect(run("{owner}")).toBe("Ana Silva");
    expect(run("{company}")).toBe("Acme");
    expect(run("{tags}")).toBe("Retail, Média");
    expect(run("{place}")).toBe("London, United Kingdom");
    expect(run("{value} * {probability}")).toBe(6000);
    expect(run("{rating} * 2")).toBe(8);
    expect(run("{$name} & \"!\"")).toBe("Big deal!");
    expect(run("{Close Date}")).toBe("2027-01-31");            // by title too
    expect(run("{created_by}")).toBe("Ana Silva");
    expect(run("not {vip}", { on: "d2" })).toBe(true);
  });
  it("follows relationships, one or many", () => {
    expect(run("{company.domains}")).toBe("acme.com, acme.co.uk");
    expect(run("{company.last}")).toBe("2026-12-24T09:00:00.000Z");
    expect(run("{company.strength} >= 4")).toBe(true);
    expect(run("sum({deals.value})", { on: "c1" })).toBe(14000.25);
    expect(run("count({deals})", { on: "c1" })).toBe(3);
    expect(run("max({deals.close_date})", { on: "c1" })).toBe("2027-01-31");
    expect(run("join({deals.name}, \" / \")", { on: "c1" })).toBe("Big deal / Other / Small");
    expect(run("{head.head.name}", { on: "c1" })).toBe("Acme");
    expect(run("{company.name}", { on: "d2" })).toBeNull();
    expect(run("count({company.deals.tags})")).toBe(2);
  });
  it("reads a list's own attributes first, then the record's", () => {
    const mine: Attribute = { ...A("x", "value", "number"), id: "l.value", objectId: null, listId: "l" }, f: Attribute = { ...A("x", "f", "formula", { expr: "{value} & \" \" & {name}" }), id: "l.f", objectId: null, listId: "l" };
    const row: Row = { record: records[0], entry: { id: "e", workspaceId: "w", listId: "l", recordId: "d1", values: { "l.value": 3 }, position: 0, createdAt: "", createdBy: null, updatedAt: "" } };
    expect(evaluateFormula(f, row, ctxOf([mine, f]))).toBe("3 Big deal");
  });
});

describe("empty in, empty out", () => {
  it("never makes up a number", () => {
    for (const e of ["{seats} + 1", "{seats} * {value}", "10 / 0", "{close_date} + 3", "sqrt(-1)", "0 ^ -1", "number(\"x\")", "{seats} / {seats}", "round({seats})", "daysUntil({close_date})", "dateAdd({close_date}, 1)", "upper({budget_note})"]) expect(run(e, { on: "d2" }), e).toBeNull();
  });
  it("skips empties where people expect it, and compares them only with empty", () => {
    expect(run("sum({seats}, 5, {value})", { on: "d2" })).toBe(505);
    expect(run("avg({seats}, 4)", { on: "d2" })).toBe(4);
    expect(run("\"[\" & {seats} & \"]\"", { on: "d2" })).toBe("[]");
    expect(run("{seats} = empty", { on: "d2" })).toBe(true);
    expect(run("{budget_note} = \"\"", { on: "d2" })).toBe(true);
    expect(run("{seats} != 3", { on: "d2" })).toBe(true);
    expect(run("{seats} < 3 or {seats} >= 3", { on: "d2" })).toBe(false);
    expect(run("if({seats}, 1, 2)", { on: "d2" })).toBe(2);
    expect(run("isEmpty({tags})", { on: "d2" })).toBe(true);
    expect(run("coalesce({seats}, {value}, 1)", { on: "d2" })).toBe(500);
  });
});

describe("functions", () => {
  it.each<[string, Value | null]>([
    ["if({value} > 10000, \"Large\", \"Small\")", "Large"], ["ifs({value} > 50000, \"A\", {value} > 10000, \"B\", \"C\")", "B"], ["ifs(false, 1)", null], ["switch({stage}, \"lead\", 10%, \"IN PROGRESS\", 50%, 0)", 0.5], ["switch(3, 1, \"a\", 2, \"b\")", null],
    ["and(1 = 1, {vip})", true], ["or(false, false)", false], ["not({vip}) = false", true],
    ["round(2.345, 2)", 2.35], ["round(-2.5)", -3], ["round(1234, -2)", 1200], ["floor(-1.1)", -2], ["ceil(1.01, 1)", 1.1], ["mod(-1, 3)", 2], ["abs(-4)", 4], ["min(3, 1, 2)", 1], ["max({value}, 20000)", 20000], ["power(2, 10)", 1024], ["sqrt(16)", 4],
    ["number(\"£1,200.50\")", 1200.5], ["number(\"20%\")", 0.2], ["upper(\"abc\")", "ABC"], ["proper(\"jean-luc o'neil\")", "Jean-Luc O'neil"], ["length(\"héllo\")", 5], ["left(\"hello\", 2) & right(\"hello\", 2)", "helo"], ["right(\"x\", 0)", null], ["mid(\"hello\", 2, 3)", "ell"],
    ["replace(\"a.b.c\", \".\", \"-\")", "a-b-c"], ["split(\"a@b.co\", \"@\", 2)", "b.co"], ["split(\"a,b,c\", \",\", -1)", "c"], ["contains({tags}, \"media\")", true], ["contains({name}, \"BIG\")", true], ["contains({tags}, \"\")", false], ["startsWith({name}, \"big\")", true], ["endsWith({name}, \"deal\")", true],
    ["\"Worth \" & text({value})", "Worth £12,000"], ["trim(\"  a   b \")", "a b"], ["first({tags})", "Retail"], ["last({tags})", "Média"], ["count({tags}, 1)", 3], ["{owner} = me()", true], ["concat({name}, 1, true)", "Big deal1Yes"],
  ])("%s", (e, want) => expect(run(e)).toEqual(want));
  it("knows its dates", () => {
    const cases: [string, Value | null][] = [
      ["today()", "2026-12-26"], ["{close_date} + 1", "2027-02-01"], ["{close_date} - today()", 36], ["dateAdd({close_date}, 1, \"month\")", "2027-02-28"], ["dateAdd({close_date}, -2, \"weeks\")", "2027-01-17"], ["dateAdd({close_date}, 9, \"hours\")", "2027-01-31T09:00:00.000Z"],
      ["dateDiff(\"2026-01-31\", \"2026-03-01\", \"months\")", 1], ["dateDiff(\"2026-03-01\", \"2026-01-31\", \"days\")", -29], ["dateDiff({$created_at}, now(), \"hours\")", 610], ["dateDiff(\"2025-12-27\", today(), \"years\")", 0], ["dateDiff(\"2025-12-26\", today(), \"years\")", 1],
      ["daysUntil({close_date})", 36], ["daysSince({$created_at})", 25], ["year({close_date}) * 100 + month({close_date})", 202701], ["quarter({close_date})", 1], ["weekday({close_date})", 7], ["day({signed_at})", 2], ["hour({signed_at})", 0],   // 00:30 on 2 July in London
      ["startOf({close_date}, \"quarter\")", "2027-01-01"], ["endOf(today(), \"month\")", "2026-12-31"], ["startOf(today(), \"week\")", "2026-12-21"], ["formatDate({close_date}, \"dddd D MMMM YYYY [at] HH:mm\")", "Sunday 31 January 2027 at 00:00"], ["formatDate({signed_at}, \"h:mm a\")", "12:30 am"],
      ["{close_date} > \"2027-01-01\"", true], ["{close_date} = \"31/01/2027\"", true], ["{signed_at} = \"2026-07-02\"", true], ["{$created_at} < now()", true], ["date(2026, 14, 1)", "2027-02-01"], ["date(\"3 Apr 2026\")", "2026-04-03"], ["workdays(\"2026-12-21\", \"2027-01-03\")", 10], ["min({close_date}, today())", "2026-12-26"], ["now() - {$created_at} > 25", true],
    ];
    for (const [e, want] of cases) expect(run(e), e).toEqual(want);
    expect(run("today()", { more: { tz: "Asia/Tokyo" } })).toBe("2026-12-27");
    expect(run("dateAdd({signed_at}, 1, \"day\")")).toBe("2026-07-02T23:30:00.000Z");
  });
  it("times stages, from history when there is some", () => {
    expect(run("timeSpentIn({stage}, \"In progress\")")).toBe(25.4);
    expect(run("timeSpentIn({stage}, \"In progress\")", { more: { stageSince: () => "2026-12-16T20:00:00Z" } })).toBe(10);
    expect(run("timeSpentIn({stage}, \"Lead\")")).toBeNull();
    expect(run("timeSpentIn({stage}, \"Lead\", \"won\")", { more: { stageTime: (_r, _a, ids) => (ids.join() === "s1,s3" ? 3 * 86_400_000 : null) } })).toBe(3);
    expect(run("daysSince(stageSince({stage}))", { more: { stageSince: () => "2026-12-16T20:00:00Z" } })).toBe(10);
    expect(run("sum({company.deals.value}) / 2", {})).toBe(7000.125);
  });
});

describe("types", () => {
  it.each<[string, AttrConfig["output"]]>([
    ["1", "number"], ["{value} * 1.2", "currency"], ["{value} / {value}", "number"], ["{value} / 12", "currency"], ["{value} + {seats}", "currency"], ["{name}", "text"], ["{tags}", "text"], ["{vip}", "checkbox"], ["{value} > 1", "checkbox"], ["{close_date} + 1", "date"], ["{signed_at} + 1", "timestamp"], ["{close_date} - today()", "number"],
    ["if(true, {close_date}, {signed_at})", "timestamp"], ["if(true, 1, \"none\")", "text"], ["if(true, empty, 3)", "number"], ["{value} ?? 0", "currency"], ["empty", "text"], ["sum({value}, 1)", "currency"], ["dateAdd({close_date}, 1, \"hours\")", "timestamp"], ["max({close_date}, now())", "timestamp"],
  ])("%s is %s", (e, output) => expect(check(e)).toEqual({ ok: true, output }));
  it("turns results into the kind the attribute was saved as", () => {
    expect(run("{value}", { output: "text" })).toBe("£12,000");
    expect(run("{close_date}", { output: "timestamp" })).toBe("2027-01-31T00:00:00.000Z");
    expect(run("{signed_at}", { output: "date" })).toBe("2026-07-02");
    expect(run("\"3 Apr 2026\"", { output: "date" })).toBe("2026-04-03");
    expect(run("{seats} > 3", { output: "checkbox", on: "d2" })).toBe(false);
    expect(run("if({value} > 1, {value}, \"None\")")).toBe("£12,000");
    expect(formulaOutput(A("deals", "f", "formula", { expr: "{value} * 2" }), ctxOf())).toBe("currency");
  });
});

describe("mistakes, said plainly, where they are", () => {
  it.each<[string, RegExp, number]>([
    ["", /Write a formula first/, 0], ["1 +", /stops too soon/, 3], ["(1 + 2", /isn’t closed/, 6], ["1 + 2)", /one \) too many/, 5], ["{stgae} = \"Won\"", /no attribute called \{stgae\}. Did you mean \{stage\}\?/, 0], ["iff(true, 1)", /no function called iff\(\). Did you mean if\(\)\?/, 0],
    ["\"open", /no closing quote/, 0], ["1 + {value", /no closing \}/, 4], ["{name} * 2", /\{name\} is text, so it can’t be used with \*/, 0], ["2 * {close_date}", /is a date/, 4], ["{value} = \"big\"", /can’t be compared/, 10], ["{tags} = \"Retail\"", /Use contains\(\{tags\}, "Retail"\)/, 0],
    ["value * 2", /curly brackets: \{value\}/, 0], ["if(1)", /is written if\(condition/, 0], ["today", /needs brackets: today\(\)/, 0], ["dateAdd({close_date}, 1, \"dayz\")", /“dayz” isn’t a unit/, 25], ["1 2", /something missing between/, 2], ["{value} {seats}", /something missing between/, 8], ["1 < 2 < 3", /two things at a time/, 6],
    ["10 % 3", /use mod/, 3], ["12abc", /isn’t a number/, 0], ["{name.first}", /doesn’t link to records/, 0], ["{company.nam}", /Did you mean \{name\}/, 0], ["timeSpentIn({stage}, \"Wun\")", /isn’t one of the options for stage. Did you mean “Won”/, 21], ["timeSpentIn({name}, \"Won\")", /starts with a stage/, 12], ["{company.deals.value} * 2", /can hold several values. Wrap it in sum/, 0],
    ["{close_date} + today()", /can’t be added/, 13], ["$5", /doesn’t mean anything/, 0], ["if(true, , 2)", /Something is missing here/, 9], ["* 2", /missing before “\*”/, 0], ["{}", /between the \{ and \}/, 0], ["{close_date} > \"whenever\"", /isn’t a date/, 15],
  ])("%s", (e, message, at) => { const w = wrong(e); expect(w.error).toMatch(message); expect(w.at).toBe(at); });
  it("survives nonsense without freezing", () => {
    expect(check("(".repeat(500) + "1").ok).toBe(false);
    expect(check("1" + "+1".repeat(2000)).ok).toBe(true);
    expect(check("x".repeat(6000)).ok).toBe(false);
    expect(run("power(10, 400)")).toBeNull();
    expect(evaluateFormula(A("deals", "bad", "formula", { expr: "{gone} + 1" }), { record: records[0], entry: null }, ctxOf())).toBeNull();
  });
});

describe("formulas on formulas", () => {
  const f = (slug: string, expr: string, output?: AttrConfig["output"]) => A("deals", slug, "formula", { expr, output });
  it("works three deep and no further", () => {
    const chain = [f("a", "{value} * 2"), f("b", "{a} + 1"), f("c", "{b} * 10")];
    expect(run("{b} * 10", { extra: chain })).toBe(240010);
    expect(check("{b} * 10", chain)).toEqual({ ok: true, output: "currency" });
    expect(wrong("{c} + 1", chain).error).toMatch(/up to 3 deep/);
  });
  it("finds circles, near and far, and leaves them empty", () => {
    const loop = [f("a", "{b} + 1"), f("b", "{a} + 1")];
    expect(wrong("{b} + 1", loop, "deals.a").error).toMatch(/comes back round/);
    expect(wrong("{a}", loop.slice(0, 1).concat(f("b", "1")), "a").error).toMatch(/can’t use itself/);
    const ctx = ctxOf(loop);
    expect(evaluateFormula(loop[0], { record: records[0], entry: null }, ctx)).toBeNull();
    expect(evaluateFormula(loop[1], { record: records[0], entry: null }, ctx)).toBeNull();
    expect(evaluateFormula(A("deals", "s", "formula", { expr: "{s} + 1" }), { record: records[0], entry: null }, ctxOf([A("deals", "s", "formula", { expr: "{s} + 1" })]))).toBeNull();
  });
  it("blames the formula with the mistake, and follows them across objects", () => {
    expect(wrong("{bad} + 1", [f("bad", "1 +")]).error).toMatch(/\{bad\} has a mistake of its own: The formula stops too soon/);
    const total = A("companies", "total", "formula", { expr: "sum({deals.value})", output: "currency" });
    expect(run("{value} / {company.total}", { extra: [total] })).toBeCloseTo(0.857128, 5);
  });
  it("notices a changed model", () => {
    const one = f("a", "1"), attrs = new Map(ctxOf([one]).attrs), ctx = { ...ctxOf(), attrs };
    expect(evaluateFormula(one, { record: records[0], entry: null }, ctx)).toBe(1);
    expect(evaluateFormula({ ...one, config: { expr: "2" } }, { record: records[0], entry: null }, ctx)).toBe(2);
  });
});

describe("the guide", () => {
  it("has an example that works for every function", () => {
    const extra = ["change", "area"].map((s) => A("deals", s, "number")).concat(["city", "description", "email", "phone", "postcode", "code"].map((s) => A("deals", s, "text")), A("deals", "associated_deals", "record", { objects: ["deals"] }, { multi: true }), A("deals", "email_addresses", "email", {}, { multi: true }), A("deals", "categories", "select", {}, { multi: true }), A("deals", "last_interaction", "interaction", { comms: "last" }));
    for (const d of FORMULA_DOCS) { const c = check(d.example, extra); expect(c.ok ? "ok" : `${d.name}: ${c.error}`).toBe("ok"); expect(d.signature.startsWith(d.name)).toBe(true); }
    expect(formulaReferences("{a.b} + {c} & \"{no}\"")).toEqual(["a", "b", "c"]);
  });
  it("is quick on a whole table", () => {
    const fa = f2("sum({company.deals.value}) + if({stage} = \"Won\", {value} * 1.2, {value} ?? 0)"), ctx = ctxOf([fa]), row: Row = { record: records[0], entry: null };
    const t = performance.now();
    for (let i = 0; i < 20_000; i++) evaluateFormula(fa, row, ctx);
    expect(performance.now() - t).toBeLessThan(400);
  });
});
function f2(expr: string) { return A("deals", "quick", "formula", { expr }); }
