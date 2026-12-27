// @vitest-environment node
/* Values in and out, filters, sorts and cursors, without a database (crm.db.test.ts runs them on one). */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Attribute } from "../crm/types.ts";
import { ApiFail, Sql } from "./core.ts";
import { attrField, decodePage, encodePage, type Field, filterSql, pageSql, parseSort, RECORD_FIELDS } from "./crmFilter.ts";
import { crmFailure } from "./crmHandlers.ts";
import { type Lookups, type Names, valuesIn, valuesOut } from "./crmValues.ts";

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const attr = (n: number, slug: string, type: Attribute["type"], o: Partial<Attribute> = {}): Attribute =>
  ({ id: U(n), workspaceId: U(0), objectId: U(1), listId: null, slug, title: slug[0].toUpperCase() + slug.slice(1), description: "", type, config: {}, multi: false, required: false, unique: false, system: false, archived: false, defaultValue: null, position: n, ...o });
const options = [{ id: "a", title: "Lead", color: "blue" as const }, { id: "b", title: "Won", color: "green" as const }, { id: "z", title: "Old", color: "grey" as const, archived: true }];
const A = [
  attr(10, "name", "name"), attr(11, "emails", "email", { multi: true, unique: true }), attr(12, "stage", "status", { config: { options } }), attr(13, "tags", "select", { multi: true, config: { options } }),
  attr(14, "owner", "user"), attr(15, "company", "record", { config: { objects: [U(2)] } }), attr(16, "deals", "record", { multi: true, config: { objects: [U(3)] } }), attr(17, "value", "currency"), attr(18, "due", "date"),
  attr(19, "seen", "timestamp"), attr(20, "vip", "checkbox"), attr(21, "place", "location"), attr(22, "score", "formula"), attr(23, "gone", "text", { archived: true }), attr(24, "stars", "rating"), attr(25, "site", "url"), attr(26, "last", "interaction", { config: { comms: "last" } }),
];
const look: Lookups = {
  person: (r) => Promise.resolve(["me", "ann@x.test", U(90)].includes(r) ? { id: U(90) } : null),
  record: (r) => Promise.resolve(r === "acme.com" || r === U(50) ? { id: U(50) } : { error: `nothing matches ${r}` }),
};
const into = (v: unknown, current: Record<string, unknown> | null = {}) => valuesIn(A, v, look, { current });

describe("values coming in", () => {
  it("are stored the way the database keeps them", async () => {
    const r = await into({ name: "Ada Lovelace", emails: "Ada <ADA@X.test>", stage: "won", tags: ["Lead", "b"], owner: "me", company: "acme.com", deals: [U(50)], value: 12.5, due: "2026-02-28", seen: "2026-01-01T10:00:00+01:00", vip: false, place: { city: "Leeds", country: "United Kingdom" }, stars: 4, site: "example.com" });
    expect(r.fields).toEqual({});
    expect(r.values).toMatchObject({ [U(10)]: { first: "Ada", last: "Lovelace", full: "Ada Lovelace" }, [U(11)]: ["ada@x.test"], [U(12)]: "b", [U(13)]: ["a", "b"], [U(14)]: U(90), [U(15)]: [U(50)], [U(16)]: [U(50)], [U(17)]: 12.5, [U(18)]: "2026-02-28", [U(19)]: "2026-01-01T09:00:00.000Z", [U(20)]: false, [U(21)]: { city: "Leeds", country: "GB" }, [U(24)]: 4 });
  });
  it("null, an empty text and an empty list clear; add and remove change some", async () => {
    expect((await into({ stage: null, emails: [], value: "" })).values).toEqual({ [U(12)]: null, [U(11)]: null, [U(17)]: null });
    const now = { [U(11)]: ["a@x.test", "b@x.test"], [U(13)]: ["a"] };
    expect((await into({ emails: { add: ["c@x.test"], remove: ["A@x.test"] }, tags: { add: [], remove: [] } }, now)).values).toEqual({ [U(11)]: ["b@x.test", "c@x.test"], [U(13)]: ["a"] });
    expect((await into({ tags: { remove: ["Lead"] } }, now)).values).toEqual({ [U(13)]: null });
    expect((await into({ emails: { add: ["c@x.test"] } }, null)).fields["values.emails"]).toContain("Send the whole list");
    expect((await into({ stage: { add: ["Lead"] } })).fields["values.stage"]).toContain("takes one value");
  });
  it("say what's wrong, all at once", async () => {
    const { fields } = await into({ stage: "Old", tags: ["Nope"], owner: "bob", company: "x.com", value: true, due: "2026-02-30", seen: "2026-01-01 10:00", vip: "perhaps", place: { town: "Leeds" }, name: { given: "A" }, score: 1, gone: "x", stars: 9, emails: ["nope"], deals: [U(50), 3] });
    expect(Object.keys(fields)).toHaveLength(15);
    expect(fields["values.stage"]).toContain("Use one of: Lead, Won.");
    expect(fields["values.place"]).toBe("Place has line1, city, region, postcode, country, not town.");
    expect(fields["values.due"]).toBe('Due takes a date, like "2026-12-31". "2026-02-30" isn\'t one.');
    expect(fields["values.gone"]).toContain("no attribute called");
    expect((await into("x")).fields).toEqual({ values: "Send an object of attribute slugs and values." });
  });
});

it("values going out: slugs, names beside ids, and a count where links were left out", () => {
  const names: Names = { person: (id) => (id === U(90) ? { id, name: "Ann", email: "ann@x.test" } : undefined), record: (id) => (id === U(50) ? { id, objectSlug: "companies", name: "Acme" } : undefined) };
  const { values, moreLinks } = valuesOut(A, { [U(12)]: "z", [U(13)]: ["a", "lost"], [U(14)]: U(91), [U(15)]: [U(50)], [U(16)]: [U(51), U(52), U(53)], [U(23)]: "x" }, { last: { at: "2026-01-01T00:00:00.000Z", kind: "email", userId: U(90) } }, names, 2);
  expect(values).toMatchObject({ stage: { id: "z", title: "Old" }, tags: [{ id: "a", title: "Lead" }, { id: "lost", title: null }], owner: { id: U(91), name: null, email: null }, company: { name: "Acme" }, deals: [{ id: U(51), objectSlug: null, name: null }, { id: U(52) }], emails: [], value: null, last: { kind: "email", person: { name: "Ann" } } });
  expect(moreLinks).toEqual({ deals: 3 });
  expect(values).not.toHaveProperty("gone");
});

describe("filters, sorts and cursors", () => {
  const fields = new Map<string, Field>([...RECORD_FIELDS.map((f): [string, Field] => [f.name, f]), ...A.flatMap((a): [string, Field][] => { const f = attrField(a, a.slug, 'r."values"'); return f ? [[a.slug, f]] : []; })]);
  const find = (n: string) => fields.get(n) ?? `no ${n}`;
  const run = async (f: unknown) => { const q = new Sql(), errors: Record<string, string> = {}; return { sql: await filterSql(q, f, find, { ...look, list: () => Promise.resolve(null) }, errors), params: q.params, errors }; };

  it("nothing a caller sends is ever SQL text", async () => {
    const evil = "'); drop table crm_records; --";
    const r = await run({ $name: { contains: evil }, stage: "Lead", $or: [{ emails: { contains: evil } }, { place: { contains: evil } }] });
    expect(r.errors).toEqual({});
    expect(r.sql).not.toContain("drop");
    expect(r.params.filter((p) => String(p).includes("drop"))).toHaveLength(3);
    expect((await run({ [evil]: 1 })).errors).toHaveProperty([`filter.${evil}`]);
    expect(parseSort(evil, find)).toBe(`no ${evil}`);
  });
  it("matches ids by containment, so the index is used", async () => {
    const r = await run({ company: "acme.com", stage: "Won" });
    expect(r.sql.match(/@>/g)).toHaveLength(2);
    expect(r.params).toEqual([JSON.stringify({ [U(15)]: [U(50)] }), JSON.stringify({ [U(12)]: "b" })]);
  });
  it("is limited, and says so", async () => {
    expect((await run({ $and: Array.from({ length: 21 }, () => ({ vip: true })) })).errors["filter.$and"]).toContain("up to 20");
    expect((await run({ $and: [{ $or: [{ $and: [{ vip: true }] }] }] })).errors).not.toEqual({});
    expect((await run({ stage: { in: Array.from({ length: 51 }, () => "Lead") } })).errors["filter.stage"]).toContain("up to 50");
    expect((await run({ $list: "nope" })).errors["filter.$list"]).toContain("no list");
    expect((await run([])).errors.filter).toContain("Use an object");
  });
  it("a cursor holds any text, and nothing else is taken for one", () => {
    const c = { s: "-$name", k: "zoë “q” 🙂".repeat(5), i: U(7), f: "abc" };
    expect(decodePage(encodePage(c))).toEqual(c);
    expect(encodePage({ ...c, k: "ë".repeat(60) }).length).toBeLessThan(1000);
    for (const bad of ["", "%%%", "e30", encodePage({ ...c, i: "x" }), "a".repeat(2000)]) expect(decodePage(bad)).toBeNull();
    const s = parseSort("value", find);
    if (typeof s === "string") throw new Error(s);
    expect(pageSql(new Sql(), s, "r.id", { ...c, k: "1; drop" })).toBeNull();
    expect(pageSql(new Sql(), s, "r.id", { ...c, k: "12.50" })?.after).toContain("is null");
  });
});

it("the database's refusals, by field", () => {
  const f = (message: string, detail?: object) => crmFailure({ message, detail: detail && JSON.stringify(detail) }, (id) => (id === U(11) ? "emails" : undefined));
  expect(f("CRM_UNIQUE Emails “a@x.test” is already used by Ann’s.", { attributeId: U(11), recordId: U(5) })).toMatchObject({ status: 409, code: "conflict", message: "Emails “a@x.test” is already used by Ann's.", details: { fields: { "values.emails": expect.any(String) }, recordId: U(5) } });
  expect(f("CRM_REQUIRED Give it a name.")).toMatchObject({ status: 422, details: { fields: { values: "Give it a name." } } });
  expect(f("CRM_FORBIDDEN No.")).toMatchObject({ status: 403, details: undefined });
  expect(f("CRM_NOT_FOUND Gone.")).toMatchObject({ status: 404, code: "not_found", message: "Gone." });
  // every code the migration raises has an answer
  const raised = new Set(readFileSync("supabase/migrations/0062_crm.sql", "utf8").match(/'CRM_[A-Z_]+(?=')/g));
  expect(raised.size).toBeGreaterThan(5);
  for (const c of raised) expect(f(`${c.slice(1)} Words.`), c).toBeInstanceOf(ApiFail);
  expect(f("something else")).toBeNull();
});
