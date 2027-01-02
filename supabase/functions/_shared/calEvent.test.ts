// @vitest-environment node
/* What may be sent to Google and Outlook: lengths, dates, addresses, numbers of people; and time zones between the three. */
import { describe, expect, it } from "vitest";
import { checkEvent, LIMITS, refused, WriteError } from "./calEvent.ts";
import { graphZone, webZone } from "./calZones.ts";

const when = { start: "2027-01-04T09:00:00Z", end: "2027-01-04T09:30:00Z", tz: "Europe/London" };
const why = (e: unknown, whole = true): string => { try { checkEvent(e, whole); } catch (x) { expect(x).toBeInstanceOf(WriteError); expect((x as WriteError).reason).toBe("wrong"); return (x as Error).message; } return "fine"; };

describe("what an event is made of", () => {
  it("is tidied: a change says only what it changes", () => {
    expect(checkEvent({ title: " Weekly\u0007 catch-up\n", when, description: "One\r\nTwo\u0000", people: [{ email: " Ada@People.Example ", name: "Ada" }, { email: "ada@people.example" }, { email: "kit@people.example", optional: true }], reminders: [60, 10, 60] }, true)).toEqual({
      title: "Weekly catch-up", when: { allDay: false, start: Date.parse(when.start), end: Date.parse(when.end), tz: "Europe/London" }, description: "One\nTwo",
      people: [{ email: "ada@people.example", name: "Ada", optional: false }, { email: "kit@people.example", name: "", optional: true }], reminders: [10, 60] });
    expect(checkEvent({ location: "Room 2" }, false)).toEqual({ location: "Room 2" });
    expect(checkEvent({ repeat: null, color: "#AABBCC", reminders: null }, false)).toEqual({ repeat: null, color: "#aabbcc", reminders: null });
  });
  it("a time that can't be is refused, in words", () => {
    expect(why({ title: "x" })).toMatch(/isn't a time/);
    for (const w of [{ ...when, start: "tomorrow" }, { ...when, start: "2027-01-04T09:00:00" }, { ...when, end: "9999-01-01T00:00:00Z" }]) expect(why({ when: w })).toMatch(/isn't a time/);
    expect(why({ when: { ...when, end: when.start } })).toMatch(/no length/);
    expect(why({ when: { ...when, end: "2027-01-04T08:00:00Z" } })).toMatch(/ends before/);
    expect(why({ when: { ...when, end: "2028-03-04T08:00:00Z" } })).toMatch(/longer than a year/);
    expect(why({ when: { ...when, tz: "Mars/Base" } })).toMatch(/time zone/);
    expect(why({ when: { day: "2027-02-30", endDay: "2027-03-01" } })).toMatch(/isn't a day/);
    expect(why({ when: { day: "2027-02-03", endDay: "2027-02-01" } })).toMatch(/ends before/);
    expect(why({ when: { day: "2027-02-03", endDay: "2027-02-03" } })).toBe("fine");
  });
  it("lengths, addresses and numbers of people", () => {
    expect(why({ title: "x".repeat(LIMITS.title + 1) }, false)).toMatch(/The title can be up to 500/);
    expect(why({ description: "x".repeat(LIMITS.description + 1) }, false)).toMatch(/notes can be up to 8,000/);
    expect(why({ people: [{ email: "ada" }] }, false)).toMatch(/“ada” isn't an email address/);
    for (const email of ["a@b.example,c@d.example", "Ada <ada@people.example>", "x".repeat(250) + "@people.example"]) expect(why({ people: [{ email }] }, false)).toMatch(/isn't an email address/);
    expect(why({ people: [{}] }, false)).toMatch(/no email address/);
    expect(why({ people: Array.from({ length: LIMITS.people + 1 }, (_, i) => ({ email: `p${i}@people.example` })) }, false)).toMatch(/Up to 100 people/);
    expect(why({ reminders: [-1] }, false)).toMatch(/four weeks/);
    expect(why({ reminders: [1, 2, 3, 4, 5, 6] }, false)).toMatch(/up to 5 reminders/);
    expect(why({ repeat: "FREQ=SECONDLY" }, false)).toMatch(/can't make an event repeat/);
    for (const e of [null, [], "x", { meet: "yes" }, { privacy: "secret" }, { kind: "birthday" }, { color: "red" }, { title: 7 }]) expect(why(e, false), JSON.stringify(e)).not.toBe("fine");
  });
  it("focus time has hours, and nobody else in it", () => {
    expect(why({ kind: "focus", when: { day: "2027-01-04", endDay: "2027-01-04" } })).toMatch(/needs a start and an end/);
    expect(why({ kind: "away", when, people: [{ email: "ada@people.example" }] })).toMatch(/can't have guests/);
  });
});

it("a provider's refusal says what to do next", () => {
  const r = (s: number, w = "") => refused(s, w, "Google").reason;
  expect([r(401), r(403, "insufficientPermissions"), r(403, "ACCESS_TOKEN_SCOPE_INSUFFICIENT"), r(403, "forbiddenForNonOrganizer"), r(403, "forbidden"), r(403, "rateLimitExceeded"), r(404), r(410), r(412), r(429), r(500), r(400), r(400, "ErrorOccurrenceCrossingBoundary")])
    .toEqual(["reconnect", "reconnect", "reconnect", "no", "no", "unavailable", "gone", "gone", "changed", "unavailable", "unavailable", "wrong", "wrong"]);
});

describe("time zones between the three", () => {
  const now = Date.parse("2027-01-04T00:00:00Z");
  it("one Outlook doesn't know gets a neighbour's, whose clocks go the same way", () => {
    expect(graphZone("Europe/London", now)).toBe("Europe/London");
    expect(graphZone("Europe/Madrid", now)).toBe("Europe/Berlin");
    expect(graphZone("Europe/Dublin", now)).toBe("Europe/London");
    expect(graphZone("America/Toronto", now)).toBe("America/New_York");
    expect(graphZone("UTC", now)).toBe("UTC");
    expect(graphZone("Pacific/Chatham", now)).toBeNull();
  });
  it("its own names are understood", () => {
    expect(webZone("GMT Standard Time")).toBe("Europe/London");
    expect(webZone("tzone://Microsoft/Utc")).toBe("UTC");
    expect(webZone("Europe/Madrid")).toBe("Europe/Madrid");
    for (const z of ["Customized Time Zone", "tzone://Microsoft/Custom", "", undefined]) expect(webZone(z)).toBeUndefined();
  });
});
