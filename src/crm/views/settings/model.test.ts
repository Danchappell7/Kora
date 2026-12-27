import { describe, expect, it } from "vitest";
import type { Access, Row } from "../../../../supabase/functions/_shared/crm/types";
import type { EvalCtx } from "../../../../supabase/functions/_shared/crm/filter";
import { makeTestCrm } from "../../data/testkit";
import { backName, clashes, fillFirstView, findKinds, freeTitle, guessKind, holdSeveral, KINDS, missing, outcomeOf, plainAttribute, readyAsNamed, usedIn, readableAttrs, recordsAsRows, relationEffect, relationSentence, selfSentence } from "./attributeModel";
import { tidyAddress } from "./AddressList";
import { goesWith } from "./Mailbox";
import { personLine } from "./Members";
import { pluralOf } from "./Objects";
import { breaks, neverFires, neverTrue, ruleSentence, whyNever } from "./rulesModel";

const crm = makeTestCrm(), boot = crm.backend.bootSync(crm.workspaceId);
const people = { singular: "Person", plural: "People" }, companies = { singular: "Company", plural: "Companies" };

describe("relationships in words", () => {
  it("say both sides, whichever way round", () => {
    expect(relationSentence(companies, people, true, false)).toBe("Each company has many people; each person has one company.");
    expect(relationSentence(people, companies, false, true)).toBe("Each person has one company; each company has many people.");
    expect(relationSentence(companies, people, true, true, false)).toBe("Each company has many people. People don't show the link.");
  });
  it("tell the two sides of a link between records of one kind apart by name", () => {
    expect(selfSentence(companies, "Parent company", "Child companies", false, true, true)).toBe("“Parent company” holds one company. On that one, “Child companies” shows the companies it was chosen on.");
    expect(selfSentence(companies, "Partners", "", true, true, false)).toBe("“Partners” holds many companies.");
    expect([backName("Parent company", companies, true), backName("parent Company", companies, false), backName("Partner", companies, true)]).toEqual(["Child companies", "Child company", "Companies"]);
  });
  it("warn when linking one thing takes it off another", () => {
    expect(relationEffect(companies, people, true, false)).toBe("Adding a person to one company takes it off any other.");
    expect(relationEffect(people, companies, true, true)).toBeNull();
  });
});

describe("what stands in the way of a change", () => {
  const email = crm.attr("people", "email_addresses");
  const row = (id: string, v: unknown): Row => ({ record: { id, name: id, values: { [email.id]: v } } as never, entry: null });
  it("finds values two records share, whatever their case", () => {
    const got = clashes([row("Ann", ["a@x.test", "b@x.test"]), row("Bo", ["A@x.test"]), row("Cy", ["c@x.test"]), row("Di", null)], email);
    expect(got).toEqual([{ value: "a@x.test", records: [{ id: "Ann", name: "Ann" }, { id: "Bo", name: "Bo" }] }]);
  });
  it("counts the empty ones and the ones that hold several", () => { const rows = [row("a", ["1", "2"]), row("b", undefined), row("c", ["1"])]; expect([missing(rows, email), holdSeveral(rows, email)]).toEqual([1, 1]); });
  it("lets a list's formula read the record's attributes too, its own first", () => {
    const l = boot.lists[0], got = readableAttrs({ listId: l.id }, (s) => boot.attributes.filter((a) => (s.listId ? a.listId === s.listId : a.objectId === s.objectId)), l.objectId);
    expect(got.some((a) => a.objectId === l.objectId)).toBe(true);
    expect(new Set(got.map((a) => a.slug)).size).toBe(got.length);
  });
  it("offers a kind for every type someone can add", () => {
    expect(new Set(KINDS.map((k) => k.id)).size).toBe(KINDS.length);
    for (const t of ["text", "number", "checkbox", "currency", "date", "timestamp", "rating", "status", "select", "record", "user", "location", "phone", "email", "domain", "url", "formula"]) expect(KINDS.some((k) => k.type === t), t).toBe(true);
    expect(JSON.stringify(KINDS)).not.toContain("\u2014");
  });
});

describe("rules", () => {
  const ctx = { attrs: new Map(boot.attributes.map((a) => [a.id, a])), me: boot.me.id, members: new Map(boot.members.map((m) => [m.id, m])), tz: "UTC", now: new Date(), weekStart: 1, records: new Map() } as unknown as EvalCtx;
  const stage = crm.attr("deals", "stage"), value = crm.attr("deals", "value");
  const won = stage.config.options!.find((o) => o.outcome === "won")!, open = stage.config.options!.find((o) => o.id !== won.id)!;
  const deal = (values: Record<string, unknown>): Row => ({ record: { id: "d", name: "d", objectId: stage.objectId, values } as never, entry: null });
  const rule = { when: { join: "and" as const, items: [{ col: { attr: stage.id }, op: "any_of" as const, value: [won.id] }] }, attributeId: value.id, must: "filled" as const, values: [] };
  it("read as a sentence", () => {
    expect(ruleSentence(rule, ctx)).toMatch(new RegExp(`^When .*${won.title}.*, ${value.title} must be filled in\\.$`));
    expect(ruleSentence({ when: null, attributeId: stage.id, must: "one_of", values: [open.id, won.id] }, ctx)).toBe(`${stage.title} must be ${open.title} or ${won.title}, always.`);
  });
  it("catch only the records they're about", () => {
    expect(breaks(deal({ [stage.id]: won.id }), rule, ctx)).toBe(true);
    expect(breaks(deal({ [stage.id]: won.id, [value.id]: 5 }), rule, ctx)).toBe(false);
    expect(breaks(deal({ [stage.id]: open.id }), rule, ctx)).toBe(false);
    expect(breaks(deal({}), { when: null, attributeId: stage.id, must: "one_of", values: [won.id] }, ctx)).toBe(true);
  });
});

describe("a rule the database can't check", () => {
  const ctx = { attrs: new Map(boot.attributes.map((a) => [a.id, a])), me: boot.me.id, members: new Map(boot.members.map((m) => [m.id, m])), tz: "UTC", now: new Date(), weekStart: 1, records: new Map() } as unknown as EvalCtx;
  const value = crm.attr("deals", "value"), company = boot.attributes.find((a) => a.objectId === value.objectId && a.type === "record")!, name = crm.attr("companies", "name");
  const ok = { col: { attr: value.id }, op: "gt" as const, value: 5 };
  const dead = [{ col: { attr: "$created_at" as const }, op: "not_empty" as const }, { col: { attr: name.id, via: [company.id] }, op: "contains" as const, value: "a" }, { col: { attr: value.id }, op: "was" as const, value: 5 }, { col: { attr: "gone" }, op: "not_empty" as const }];
  it("says why, for each kind", () => {
    expect(whyNever(ok, ctx)).toBeNull();
    for (const c of dead) expect(whyNever(c, ctx), JSON.stringify(c)).toMatch(/never true/);
  });
  it("knows whether the rest can still set it off", () => {
    expect(neverTrue({ join: "and", items: [ok, ...dead] }, ctx)).toHaveLength(dead.length);
    expect(neverFires({ join: "and", items: [ok, dead[0]] }, ctx)).toBe(true);
    expect(neverFires({ join: "or", items: [ok, dead[0]] }, ctx)).toBe(false);
    expect(neverFires(null, ctx)).toBe(false);
  });
});

describe("a name that says what it holds", () => {
  const objects = [{ id: "p", ...people }, { id: "c", ...companies }];
  it.each([["Asking price", "currency"], ["Bedrooms", "number"], ["Address", "location"], ["Listed on", "date"], ["Move-in date", "date"], ["Owner", "user"], ["Sale agreed?", "checkbox"], ["Type", "select"], ["Stage", "status"], ["Work email", "email"],
    ["Commission rate", null], ["Notes", null], ["Updated", null], ["", null]])("%s", (name, kind) => { expect(guessKind(name, objects)?.kind.id ?? null).toBe(kind); });
  it("links to the object it's named after", () => { expect(guessKind("people", objects)).toMatchObject({ kind: { id: "record" }, target: "p" }); });
  it("finds a kind by its own name first, and offers text when nothing fits", () => {
    expect(findKinds("num").kinds[0].id).toBe("number");
    expect(findKinds("Asking price")).toMatchObject({ named: true, kinds: [{ id: "currency" }] });
    expect(["num", "Summary", "Status"].map((x) => [findKinds(x).kinds[0].id, findKinds(x).named])).toEqual([["number", false], ["ai_summarize", true], ["status", true]]);
    expect(findKinds("Zebra").kinds.map((k) => k.id)).toEqual(["text"]);
  });
  it("only asks for more when a kind needs it", () => {
    expect(KINDS.filter((k) => !readyAsNamed(k)).map((k) => k.id)).toEqual(["select", "multiselect", "status", "record", "formula", "ai_summarize", "ai_classify", "ai_research", "ai_prompt"]);
    expect(plainAttribute(KINDS.find((k) => k.id === "currency")!, " Rent ", "EUR")).toMatchObject({ title: "Rent", type: "currency", config: { currency: "EUR" } });
  });
  it("knows a stage that ends well or badly", () => { expect(["New", "Under offer", "Sold", "Won", "Lost", "Withdrawn", "Not interested", "Lost property"].map(outcomeOf)).toEqual(["open", "open", "won", "won", "lost", "lost", "lost", "lost"]); });
  it("never gives the other side a name it already has", () => { expect([freeTitle("Properties", ["Name"]), freeTitle("Properties", ["properties", "Properties 2"])]).toEqual(["Properties", "Properties 3"]); });
});

describe("a new object's first table", () => {
  const col = (attr: string) => ({ col: { attr } }), a = (id: string, slug = id) => ({ id, slug, archived: false });
  const base = [col("$name"), col("$created_at")];
  it("shows each attribute as it's added", () => {
    const one = fillFirstView(base, [a("n", "name")], "price")!;
    expect(one).toEqual([col("$name"), col("price"), col("$created_at")]);
    expect(fillFirstView(one, [a("n", "name"), a("price")], "beds")).toEqual([col("$name"), col("price"), col("beds"), col("$created_at")]);
  });
  it("is left alone once someone has set it up, or it's wide enough", () => {
    expect(fillFirstView([col("$name"), col("$created_at"), col("price")], [a("n", "name"), a("price")], "beds")).toBeNull();
    expect(fillFirstView(base, [a("n", "name"), a("price")], "beds")).toBeNull();
    const many = Array.from({ length: 8 }, (_, i) => `a${i}`);
    expect(fillFirstView([base[0], ...many.map(col), base[1]], many.map((x) => a(x)), "beds")).toBeNull();
  });
});

describe("what goes with it", () => {
  it("names what else uses an attribute", () => {
    expect(usedIn("x1", { views: [{ a: "x1" }, { a: "x1" }, {}], rules: [{ attributeId: "x1" }], workflows: [{ name: "Send brochure", g: "x1" } as { name: string }] })).toBe("2 views, 1 rule and the Send brochure workflow");
    expect(usedIn("x1", { views: [], rules: [], workflows: [] })).toBeNull();
  });
  it("says who a mailbox leaves stranded", () => {
    expect(goesWith({ sequences: [], people: 0, waiting: 0 })).toBeNull();
    expect(goesWith({ sequences: ["Welcome"], people: 1, waiting: 2 })).toBe("1 person part-way through Welcome stops there, for good: it's the mailbox sending to them. 2 emails waiting to go from it are deleted.");
  });
});

describe("small words", () => {
  it("guess a plural", () => { expect(["Venue", "Agency", "Branch", "Salesperson", "Key", ""].map(pluralOf)).toEqual(["Venues", "Agencies", "Branches", "Salespeople", "Keys", ""]); });
  it("tidy an address for the blocklist, or turn it down", () => {
    expect(tidyAddress("  Mailto:News@Shop.Example ")).toBe("news@shop.example");
    expect(tidyAddress("https://www.shop.example/a")).toBe("shop.example");
    expect(tidyAddress("nonsense")).toBeNull();
  });
  it("say in one line what someone can reach", () => {
    const m = { ...boot.members[0], id: "m", role: "member" as const }, at = (workspace: 0 | 1 | 2 | 3, own?: 0 | 1 | 2 | 3) => ({ access: { workspace, members: (own === undefined ? {} : { m: own }) as Access["members"] } });
    expect(personLine({ ...m, role: "admin" }, [at(0)])).toBe("Full access to everything");
    expect(personLine({ ...m, role: "guest" }, [at(3)])).toBe("Doesn't see the CRM");
    expect(personLine(m, [at(2), at(2)])).toBe("Adds and edits everything");
    expect(personLine(m, [at(0, 3), at(1), at(0)])).toBe("Full access to 1, views 1, can't see 1");
  });
});
