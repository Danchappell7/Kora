// What every rule means, how it reads, and that one nobody can answer is refused and never quietly "nobody" or "everybody".
// (That the database means the same is asked in src/crm/data/campaigns.pglite.test.ts.)
import { describe, expect, it } from "vitest";
import { matcher, matches, MOST_RULES, opsFor, pickProblem, pickWords, ruleFields, ruleProblem, rulesProblem, ruleWords, type MatchWith } from "./rules";
import type { ContactField, ContactRow, Rule, RuleOp, Rules } from "./types";

const FIELDS: ContactField[] = [{ key: "city", label: "City", type: "text" }, { key: "visits", label: "Visits", type: "number" }, { key: "joined", label: "Joined on", type: "date" }, { key: "member", label: "Member", type: "checkbox" }];
/** A quarter past midnight in London, in the summer: still the day before in UTC. */
const NOW = new Date("2026-06-30T23:15:00Z"), ago = (days: number, ms = 0) => new Date(NOW.getTime() - days * 86_400_000 + ms).toISOString();
const person = (id: number, x: Partial<ContactRow> = {}): ContactRow => ({ id, email: `p${id}@acme.example`, firstName: "", lastName: "", attrs: {}, state: "ok", brands: {}, stopped: false, noTracking: false, lastSentAt: null, lastOpenAt: null, lastClickAt: null, createdAt: ago(400), ...x });
const with_ = (o: Partial<MatchWith> = {}): MatchWith => ({ fields: FIELDS, now: NOW, got: () => undefined, ...o });
const one = (field: string, op: RuleOp, value?: string): Rules => ({ join: "and", items: [value === undefined ? { field, op } : { field, op, value }] });
/** Which of these people a rule finds. */
const finds = (people: ContactRow[], r: Rules, o?: Partial<MatchWith>) => people.filter(matcher(r, with_(o))).map((c) => c.id);

describe("text", () => {
  const people = [person(1, { firstName: "Zoë" }), person(2, { firstName: "zoe " }), person(3, { firstName: "Zoey" }), person(4, { firstName: "" }), person(5, { firstName: "O’Brien" })];
  it.each([
    ["is", "zoe", [1, 2]], ["is", " ZOË ", [1, 2]], ["is_not", "zoe", [3, 4, 5]], ["contains", "ZOE", [1, 2, 3]], ["not_contains", "zoe", [4, 5]], ["contains", "O’b", [5]],
    ["empty", undefined, [4]], ["not_empty", undefined, [1, 2, 3, 5]],
  ] as [RuleOp, string | undefined, number[]][])("first name %s %s: capitals, accents and spaces at the ends don't matter, and nothing there isn't “Zoë”", (op, value, ids) => { expect(finds(people, one("first_name", op, value))).toEqual(ids); });
  it("a field of their own is the same, whether it's missing, null or empty", () => {
    const some = [person(1, { attrs: { city: "Leeds" } }), person(2, { attrs: { city: "" } }), person(3, { attrs: { city: null } }), person(4)];
    expect(finds(some, one("city", "empty"))).toEqual([2, 3, 4]); expect(finds(some, one("city", "is_not", "leeds"))).toEqual([2, 3, 4]); expect(finds(some, one("city", "not_contains", "lee"))).toEqual([2, 3, 4]);
  });
  it("a field called like something every object has is only ever their own", () => {
    const f: ContactField[] = [{ key: "constructor", label: "Constructor", type: "text" }];
    expect(finds([person(1), person(2, { attrs: { constructor: "Ash" } as never })], one("constructor", "not_empty"), { fields: f })).toEqual([2]);
  });
  it("email and last name too", () => {
    expect(finds([person(1, { lastName: "Marsh" }), person(2)], one("last_name", "is", "marsh"))).toEqual([1]);
    expect(finds([person(1), person(12)], one("email", "contains", "p1@"))).toEqual([1]);
  });
});

describe("numbers", () => {
  const people = [person(1, { attrs: { visits: 12 } }), person(2, { attrs: { visits: 0 } }), person(3, { attrs: { visits: -3.5 } }), person(4), person(5, { attrs: { visits: "12" as never } })];
  it.each([["is", "12", [1]], ["is", "12.0", [1]], ["is", "0", [2]], ["gte", "0", [1, 2]], ["lte", "0", [2, 3]], ["lte", "-3.5", [3]], ["empty", undefined, [4]], ["not_empty", undefined, [1, 2, 3, 5]]] as [RuleOp, string | undefined, number[]][])("visits %s %s: nothing there isn't nought", (op, value, ids) => { expect(finds(people, one("visits", op, value))).toEqual(ids); });
});

describe("days", () => {
  // it's 1 July in London, though UTC says 30 June
  const people = [person(1, { attrs: { joined: "2026-07-01" } }), person(2, { attrs: { joined: "2026-06-24" } }), person(3, { attrs: { joined: "2026-06-23" } }), person(4, { attrs: { joined: "2026-07-08" } }), person(5, { attrs: { joined: "2026-07-09" } }), person(6), person(7, { attrs: { joined: "2026-02-30" } })];
  it.each([
    ["within", "7", [1, 2]], ["not_within", "7", [3, 4, 5, 6, 7]], ["next", "7", [1, 4]], ["is", "2026-07-01", [1]], ["gte", "2026-07-08", [4, 5]], ["lte", "2026-06-24", [2, 3]], ["empty", undefined, [6]],
  ] as [RuleOp, string | undefined, number[]][])("joined %s %s: London's days, both ends counted, and a day that doesn't exist is no day", (op, value, ids) => { expect(finds(people, one("joined", op, value))).toEqual(ids); });
  it("a tick box is yes only when it's ticked", () => {
    const some = [person(1, { attrs: { member: true } }), person(2, { attrs: { member: false } }), person(3)];
    expect(finds(some, one("member", "is", "true"))).toEqual([1]); expect(finds(some, one("member", "is", "false"))).toEqual([2, 3]);
  });
});

describe("what they've done", () => {
  it("opened, clicked and added count back from this moment, to the second; somebody who never has isn't in it", () => {
    const people = [person(1, { lastOpenAt: ago(30, 1000) }), person(2, { lastOpenAt: ago(30, -1000) }), person(3), person(4, { lastOpenAt: ago(30) })];       // (to the very moment, as the database has it: too long ago)
    expect(finds(people, one("$opened", "within", "30"))).toEqual([1]); expect(finds(people, one("$opened", "not_within", "30"))).toEqual([2, 3, 4]);
    const clicks = [person(1, { lastClickAt: ago(1, 1000) }), person(2, { lastOpenAt: ago(0) })];
    expect(finds(clicks, one("$clicked", "within", "1"))).toEqual([1]); expect(finds(clicks, one("$clicked", "not_within", "1"))).toEqual([2]);
    const added = [person(1, { createdAt: ago(3) }), person(2, { createdAt: ago(9) })];
    expect(finds(added, one("$added", "within", "7"))).toEqual([1]); expect(finds(added, one("$added", "not_within", "7"))).toEqual([2]);
  });
  it("one campaign: “got, didn’t open” is only who it reached and who can still be written to", () => {
    const got: Record<number, { opened: boolean; clicked: boolean; gone: boolean }> = { 1: { opened: true, clicked: true, gone: false }, 2: { opened: true, clicked: false, gone: false }, 3: { opened: false, clicked: false, gone: false }, 4: { opened: false, clicked: false, gone: true }, 5: { opened: false, clicked: true, gone: false } };
    const people = [1, 2, 3, 4, 5, 6].map((id) => person(id)), o = { got: (c: number, id: number) => (c === 7 ? got[id] : undefined) };
    const of = (op: RuleOp) => finds(people, one("$campaign", op, "7"), o);
    expect(of("got")).toEqual([1, 2, 3, 4, 5]); expect(of("not_got")).toEqual([6]); expect(of("opened")).toEqual([1, 2]); expect(of("clicked")).toEqual([1, 5]);
    expect(of("not_opened")).toEqual([3, 5]); expect(of("not_clicked")).toEqual([2, 3]);
  });
  it("one that isn't here any more is refused, or “didn’t get it” would be everybody", () => {
    expect(() => matcher(one("$campaign", "not_got", "7"), with_({ here: () => false }))).toThrow("A rule is about something that isn’t here any more.");
    expect(finds([person(1)], one("$campaign", "not_got", "7"), { here: () => true })).toEqual([1]);
  });
});

it("rules together: all of them, or any of them", () => {
  const people = [person(1, { firstName: "Ada", attrs: { visits: 5 } }), person(2, { firstName: "Ada" }), person(3, { attrs: { visits: 9 } }), person(4)], items: Rule[] = [{ field: "first_name", op: "is", value: "ada" }, { field: "visits", op: "gte", value: "5" }];
  expect(finds(people, { join: "and", items })).toEqual([1]); expect(finds(people, { join: "or", items })).toEqual([1, 2, 3]);
  expect(matches({ join: "or", items }, people[3], with_())).toBe(false);
});

describe("a rule nobody can answer", () => {
  const bad: [Rule, RegExp][] = [
    [{ field: "town", op: "is", value: "x" }, /isn’t here any more/], [{ field: "$everything", op: "within", value: "3" }, /isn’t here any more/], [{ field: "", op: "is", value: "x" }, /isn’t here any more/], [{ field: "email') or true --", op: "is", value: "x" }, /isn’t here any more/],
    ...[...ruleFields(FIELDS)].flatMap((f) => opsFor(f.type).filter((o) => o.value).map((o): [Rule, RegExp] => [{ field: f.key, op: o.op }, /isn’t finished/])),
    ...["", " ", "0", "1000", "-1", "1.5", "x", "٣"].map((value): [Rule, RegExp] => [{ field: "$opened", op: "within", value }, /isn’t finished/]), ...["", "x", "1e5", "1,000", "--1", "1.1234567", "NaN", "Infinity"].map((value): [Rule, RegExp] => [{ field: "visits", op: "gte", value }, /isn’t finished/]),
    ...["2026-02-30", "29/12/2026", "2026-1-1", "today"].map((value): [Rule, RegExp] => [{ field: "joined", op: "is", value }, /isn’t finished/]), [{ field: "member", op: "is", value: "yes" }, /isn’t finished/], [{ field: "first_name", op: "is", value: "x".repeat(201) }, /isn’t finished/],
    [{ field: "first_name", op: "gte", value: "a" }, /isn’t finished/], [{ field: "visits", op: "contains", value: "1" }, /isn’t finished/], [{ field: "member", op: "empty" }, /isn’t finished/], [{ field: "$campaign", op: "is", value: "7" }, /isn’t finished/], [{ field: "first_name", op: "constructor" as never, value: "a" }, /isn’t finished/],
  ];
  it.each(bad)("%o is refused, and the page says what's missing", (rule, say) => {
    expect(() => matcher({ join: "or", items: [{ field: "email", op: "not_empty" }, rule] }, with_())).toThrow(say);
    expect(ruleProblem(rule, FIELDS)).toMatch(/\.$/); expect(rulesProblem({ join: "and", items: [rule] }, FIELDS)).toBe(ruleProblem(rule, FIELDS));
  });
  it("and so are no rules, too many, and what isn't rules at all", () => {
    const fine: Rule = { field: "email", op: "not_empty" };
    for (const r of [{ join: "and", items: [] }, { join: "and", items: Array(MOST_RULES + 1).fill(fine) }, { join: "xor", items: [fine] }, { items: [fine] }, {}, null, { join: "and", items: "x" }] as unknown as Rules[]) { expect(() => matcher(r, with_())).toThrow("Those rules can’t be read."); expect(rulesProblem(r, FIELDS)).toBeTruthy(); }
    expect(rulesProblem({ join: "and", items: Array(MOST_RULES).fill(fine) }, FIELDS)).toBeNull();
  });
  it("every comparison on the page can be finished", () => {
    const VALUES = { text: "a", number: "-1.5", date: "2026-06-30", days: "90", yesno: "false", campaign: "7" };
    for (const f of ruleFields(FIELDS)) for (const o of opsFor(f.type)) { const r: Rule = o.value ? { field: f.key, op: o.op, value: VALUES[o.value] } : { field: f.key, op: o.op }; expect(ruleProblem(r, FIELDS), `${f.key} ${o.op}`).toBeNull(); expect(() => matcher({ join: "and", items: [r] }, with_())).not.toThrow(); expect(ruleWords(r, { fields: FIELDS })).not.toMatch(/undefined|…|\$/); }
  });
});

describe("in words", () => {
  const known = { fields: FIELDS, campaigns: [{ id: 7, name: "June news" }] };
  it.each([
    [{ field: "first_name", op: "is", value: "Ada" }, "First name is Ada"], [{ field: "city", op: "not_contains", value: " lee " }, "City doesn’t contain lee"], [{ field: "city", op: "empty" }, "City is empty"], [{ field: "visits", op: "gte", value: "12000" }, "Visits is at least 12,000"],
    [{ field: "member", op: "is", value: "false" }, "Member is no"], [{ field: "joined", op: "within", value: "1" }, "Joined on is in the last day"], [{ field: "joined", op: "next", value: "30" }, "Joined on is in the next 30 days"], [{ field: "joined", op: "gte", value: "2026-06-30" }, "Joined on is on or after 30 Jun 2026"],
    [{ field: "$opened", op: "within", value: "90" }, "Opened something in the last 90 days"], [{ field: "$clicked", op: "not_within", value: "1" }, "Clicked nothing in the last day"], [{ field: "$added", op: "within", value: "7" }, "Added in the last 7 days"], [{ field: "$added", op: "not_within", value: "1" }, "Added more than a day ago"],
    [{ field: "$campaign", op: "not_opened", value: "7" }, "Got “June news”, didn’t open it"], [{ field: "$campaign", op: "got", value: "8" }, "Got a campaign that isn’t here any more"], [{ field: "city", op: "is" }, "City …"], [{ field: "town", op: "is", value: "x" }, "Something that isn’t here any more"],
  ] as [Rule, string][])("%o", (rule, words) => { expect(ruleWords(rule, known)).toBe(words); });
  it("who it's for, in a line", () => {
    const audiences = [{ id: 1, name: "Members" }, { id: 2, name: "Lapsed" }], r: Rules = { join: "and", items: [{ field: "email", op: "not_empty" }, { field: "city", op: "is", value: "Leeds" }] };
    expect(pickWords({ include: [{ everyone: true }], exclude: [{ audience: 2 }] }, { audiences })).toBe("Everyone, but not Lapsed");
    expect(pickWords({ include: [{ audience: 1 }, { rules: r }], exclude: [] }, { audiences })).toBe("Members, 2 rules");
    expect(pickWords({ include: [{ rules: { join: "and", items: r.items.slice(1) } }, { audience: 9 }], exclude: [] }, { audiences })).toBe("1 rule, an audience that isn’t here any more");
    expect(pickWords({ include: [{ rules: r, name: "Leeds" }], exclude: [] }, { audiences })).toBe("Leeds");
    expect(pickWords({ include: [], exclude: [{ audience: 1 }] }, { audiences })).toBe("Nobody yet");
  });
  it("what's wrong with who it's for", () => {
    const known = { fields: FIELDS, audiences: [{ id: 1 }] }, ok = { join: "and" as const, items: [{ field: "email", op: "not_empty" as const }] };
    expect(pickProblem({ include: [{ everyone: true }, { audience: 1 }, { rules: ok }], exclude: [{ audience: 1 }] }, known)).toBeNull();
    expect(pickProblem({ include: [], exclude: [] }, known)).toBe("Choose who gets it.");
    // somebody left out by an audience that's gone would get it after all
    expect(pickProblem({ include: [{ everyone: true }], exclude: [{ audience: 9 }] }, known)).toMatch(/isn’t here any more/);
    expect(pickProblem({ include: [{ everyone: true }], exclude: [{ rules: { join: "and", items: [{ field: "city", op: "is" }] } }] }, known)).toBe("Say what to look for.");
    for (const x of [null, {}, { include: null }, { include: [null], exclude: [] }, { include: [{ everyone: "yes" }], exclude: [] }, { include: [{ audience: "1" }], exclude: [] }]) expect(pickProblem(x as never, known)).toBeTruthy();
  });
});
it("offers a workspace's own fields, once, and never one that hides email or a name", () => {
  expect(ruleFields([...FIELDS, { key: "email", label: "Other email", type: "number" }]).map((f) => `${f.group} ${f.label}`)).toEqual(["about Email", "about First name", "about Last name", "about City", "about Visits", "about Joined on", "about Member", "did Opened anything", "did Clicked anything", "did One campaign", "did Added to Kanbo"]);
});
