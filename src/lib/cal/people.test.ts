import { describe, expect, it } from "vitest";
import type { ExternalEvent } from "../../data/types";
import { answersWords, findPeople, isEmail, namedIn, onlyMeans, othersIn, peopleOf, readPeople, staysWords, writeTo } from "./people";

const team = [{ id: "1", name: "Ada Park", email: "ada@people.example" }, { id: "2", name: "Ben Osei", email: "ben@people.example" }, { id: "3", name: "Adam Roe", email: "adam@people.example" }];

describe("addresses somebody types or pastes", () => {
  it("one, or a whole line of them", () => {
    expect(readPeople("ada@people.example")).toEqual({ people: [{ email: "ada@people.example" }], rest: "" });
    expect(readPeople("Ada Park <Ada@People.example>, ben@people.example; x")).toEqual({ people: [{ email: "ada@people.example", name: "Ada Park" }, { email: "ben@people.example" }], rest: "x" });
    expect(readPeople('"Park, Ada" <ada@people.example>\nben@people.example ben@people.example').people).toEqual([{ email: "ada@people.example", name: "Park, Ada" }, { email: "ben@people.example" }]);
    expect(readPeople("Ada")).toEqual({ people: [], rest: "Ada" });
  });
  it.each(["a@b", "a b@c.example", "@x.example", "a@x.example.", "a@@x.example", "a@-x.example", ""])("“%s” isn't one", (s) => expect(isEmail(s)).toBe(false));
});

it("people Kanbo knows: by the start of any of their names, or their address; without the ones already there", () => {
  expect(findPeople("ad", team, []).map((p) => p.name)).toEqual(["Ada Park", "Adam Roe"]); expect(findPeople("park", team, []).map((p) => p.id)).toEqual(["1"]);
  expect(findPeople("ad", team, ["ADA@people.example"]).map((p) => p.name)).toEqual(["Adam Roe"]); expect(findPeople("zz", team, [])).toEqual([]); expect(findPeople("", team, []).length).toBe(3);
});
it("somebody named in a title, when there's only one they can be", () => {
  expect(namedIn("lunch with Ada", team, []).map((p) => p.id)).toEqual(["1"]); expect(namedIn("1:1 with ben osei", team, []).map((p) => p.id)).toEqual(["2"]); expect(namedIn("call Ada", team, [])).toEqual([]);
  expect(namedIn("lunch with Ada and Ben", team, []).map((p) => p.id)).toEqual(["1", "2"]); expect(namedIn("lunch with Ada", [...team, { id: "4", name: "Ada Byron", email: "b@people.example" }], [])).toEqual([]);
  expect(namedIn("lunch with Ada", team, ["ada@people.example"])).toEqual([]);
});

it("why an event stays as it is", () => {
  const by = (provider: string, self?: true) => ({ provider, attendees: [{ email: "ada@people.example", name: "Ada Park", organizer: true, self }] }) as unknown as ExternalEvent;
  expect(staysWords(by("google"), { writes: false })).toBe("Kanbo only reads your calendars for now. To change this, open Google Calendar."); expect(staysWords(by("microsoft"), { writes: false })).toMatch(/open Outlook\.$/);
  expect(staysWords(by("google"), { writes: true, mayAsk: true })).toMatch(/let Kanbo change it/); expect(staysWords(by("google"), { writes: true, mayAsk: true, open: true })).toBe("Kanbo can only read this account. Press “Let Kanbo change this calendar” first."); expect(staysWords(by("google"), { writes: true })).toBe("Only Ada Park can change this."); expect(staysWords(by("google"), { writes: true, people: [{ name: "Ada", email: "Ada@People.example" }] })).toBe("Only Ada can change this."); expect(staysWords(by("google", true), { writes: true })).toBe("This calendar can only be read.");
});

describe("who's in an event", () => {
  const e = { attendees: [{ email: "ben@people.example", name: "Ben", rsvp: "maybe" }, { email: "me@people.example", name: "Me", self: true, rsvp: "asked" }, { email: "ada@people.example", name: "Ada", organizer: true, rsvp: "yes" }, { email: "x@people.example", name: "", declined: true }] } as unknown as ExternalEvent;
  it("whoever asked first, then you, then by their answer", () => expect(peopleOf(e).map((p) => p.email)).toEqual(["ada@people.example", "me@people.example", "ben@people.example", "x@people.example"]));
  it("an old server says only who said no", () => expect(peopleOf(e).find((p) => p.email === "x@people.example")?.rsvp).toBe("no"));
  it("answers in words", () => { expect(answersWords(peopleOf(e))).toBe("1 yes, 1 maybe, 1 no, 1 hasn't answered"); expect(answersWords(peopleOf({ attendees: [{ email: "a@x.example", name: "A" }] } as unknown as ExternalEvent))).toBe(""); });
  it("the others: who would hear of a change", () => { expect(othersIn(e).length).toBe(3); expect(othersIn({} as ExternalEvent)).toEqual([]); expect(othersIn({ attendees: [{ email: "a@x.example", name: "", self: true }] } as unknown as ExternalEvent)).toEqual([]); });
  it("writing to them: an address is put in as itself, whatever is in it", () => expect(writeTo(["a&b@x.example", "c@x.example"], "Q&A?")).toBe("mailto:a%26b@x.example,c@x.example?subject=Q%26A%3F"));
  it("half an emoji in a title, left where it was cut, doesn't stop it", () => expect(writeTo(["c@x.example"], "Tea \ud83d \ud83c\udf75")).toBe("mailto:c@x.example?subject=Tea%20%20%F0%9F%8D%B5"));
});

describe("a name that was typed and not picked", () => {
  const all = [{ id: "1", name: "Ada Park", email: "ada@people.example" }, { id: "2", name: "Ben Osei", email: "ben@people.example" }, { id: "3", name: "Maya Osei", email: "maya@people.example" }, { id: "4", name: "Ben", email: "ben@gantry.example" }], who = (t: string) => onlyMeans(t, all)?.map((p) => p.email) ?? null;
  it("is whoever it can only mean", () => { expect(who("ada")).toEqual(["ada@people.example"]); expect(who("ada park")).toEqual(["ada@people.example"]); expect(who("Ada and maya")).toEqual(["ada@people.example", "maya@people.example"]); expect(who("Ben")).toEqual(["ben@gantry.example"]); });
  it("and nobody, where it's part of a name, two people's, or nobody's", () => { expect(who("ad")).toBeNull(); expect(who("osei")).toBeNull(); expect(who("Sam")).toBeNull(); expect(who("Ada, Sam")).toBeNull(); });
});
