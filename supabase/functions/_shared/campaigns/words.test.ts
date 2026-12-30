// The words and sums every page shares.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { LeftOut, Totals } from "./types";
import { leftOutWords, num, pausedWords, people, percent, rates, statusWords } from "./words";

const NONE: Totals = { people: 0, queued: 0, sending: 0, sent: 0, skipped: 0, failed: 0, unsure: 0, opened: 0, clicked: 0, unsubscribed: 0, complained: 0, dead: 0, refused: 0, soft: 0, held: 0, opens: 0, clicks: 0 };
const of = (t: Partial<Totals> = {}, letGo: 0 | 1 | 2 = 0, expected: number | null = 1000) => ({ totals: { ...NONE, ...t }, expected, letGo });

describe("numbers", () => {
  it("are grouped, and one is a person", () => {
    expect([num(0), num(999), num(12400), num(1234567)]).toEqual(["0", "999", "12,400", "1,234,567"]);
    expect([people(0), people(1), people(2), people(12400)]).toEqual(["0 people", "1 person", "2 people", "12,400 people"]);
  });
  it.each([[null, "–"], [NaN, "–"], [Infinity, "–"], [0, "0%"], [0.00004, "under 0.1%"], [0.001, "0.1%"], [0.0349, "3.5%"], [0.0994, "9.9%"], [0.0996, "10%"], [0.42, "42%"], [0.996, "99%"], [0.99999, "99%"], [1, "100%"]] as [number | null, string][])("a share of %s is %s: nought and everybody only when it really is", (share, words) => { expect(percent(share)).toBe(words); });
});

describe("how it's going", () => {
  it("divides by those it reached, and bounces by those it left for", () => {
    const r = rates({ ...NONE, people: 1000, sent: 990, skipped: 10, dead: 20, refused: 10, soft: 5, held: 40, opened: 457, clicked: 91, unsubscribed: 9, complained: 1 });
    expect(r.delivered).toBe(915);                                         // 990 − 20 − 10 − 5 − 40
    expect(r.opened).toBeCloseTo(457 / 915); expect(r.clicked).toBeCloseTo(91 / 915); expect(r.unsubscribed).toBeCloseTo(9 / 915); expect(r.complained).toBeCloseTo(1 / 915);
    expect(r.bounced).toBeCloseTo(35 / 950);                               // the 40 held back never left
  });
  it("says nothing before anybody has it, and never more than everybody", () => {
    expect(rates(NONE)).toEqual({ delivered: 0, opened: null, clicked: null, unsubscribed: null, bounced: null, complained: null });
    expect(rates({ ...NONE, sent: 3, dead: 3 })).toMatchObject({ delivered: 0, opened: null, bounced: 1 });
    // somebody can open it before the mail service says it bounced
    expect(rates({ ...NONE, sent: 2, soft: 1, opened: 2 }).opened).toBe(1);
  });
});

describe("why it stopped", () => {
  /** Every reason that the database and the function that sends can write down, read out of their own code. */
  const REASONS = (() => {
    const sql = readFileSync("supabase/migrations/0063_campaigns.sql", "utf8"), send = readFileSync("supabase/functions/_shared/campaigns/send.ts", "utf8"), found = new Set<string>();
    for (const m of sql.matchAll(/(?:paused_why =|why_ :=) '([A-Z_]+)'/g)) found.add(m[1]);
    for (const m of sql.matchAll(/(?:paused_why =|why_ :=) case[^;]*/g)) for (const x of m[0].matchAll(/(?:then|else) '([A-Z_]+)'/g)) found.add(x[1]);
    for (const m of send.matchAll(/about: "campaign", code: ([^}]+)\}/g)) for (const x of m[1].matchAll(/"([A-Z_]+)"/g)) found.add(x[1]);
    for (const m of send.matchAll(/pause\(id, "([A-Z_]+)"\)/g)) found.add(m[1]);
    for (const m of send.matchAll(/\/\^\(([A-Z_|]+)\)\$\/\.test\(bad\.code\)/g)) for (const x of m[1].split("|")) found.add(x);
    return [...found, "TOO_BIG", "MAIL_FROM_DOMAIN_NOT_VERIFIED", "INVALID_PARAMETER", "FAILED"];
  })();
  it("has words for every reason there is", () => {
    for (const x of ["LATE", "AUDIENCE", "NOBODY", "MORE_PEOPLE", "MONTHLY_CAP", "EVENTS_DOWN", "BOUNCES", "REFUSED", "COMPLAINTS", "RENDER", "SETUP", "TENANT_PAUSED", "MESSAGE_REJECTED", "NOT_FOUND"]) expect(REASONS).toContain(x);       // (or this reads the wrong lines)
    for (const why of REASONS) {
      const w = pausedWords(why, of({ people: 1400, sent: 200, queued: 800, dead: 12, refused: 4, complained: 6 }));
      expect(w.title, why).not.toBe("It stopped by itself");
      for (const s of [w.title, w.body, w.go]) { expect(s, why).toBeTruthy(); expect(s, why).not.toMatch(/undefined|NaN|null|[A-Z]{3,}_|['"!—]|\bplease\b|\busers?\b|recipient/i); }
      expect(w.body, why).toMatch(/[.?]$/);
    }
  });
  it("lets the right person carry on", () => {
    const needs = (why: string | null, letGo: 0 | 1 = 0) => pausedWords(why, of({}, letGo)).needs;
    for (const why of [null, "LATE", "AUDIENCE", "NOBODY", "MORE_PEOPLE", "MONTHLY_CAP"]) expect(needs(why), String(why)).toBe("send");
    // about a brand's good name: an admin the first time, and Kanbo itself after that
    for (const why of ["BOUNCES", "REFUSED", "COMPLAINTS"]) { expect(needs(why), why).toBe("admin"); expect(needs(why, 1), why).toBe("kanbo"); expect(pausedWords(why, of({}, 1)).body).toMatch(/Kanbo has to let it go on\.$/); }
    for (const why of ["TOO_BIG", "DOMAIN", "MAIL_FROM_DOMAIN_NOT_VERIFIED", "MESSAGE_REJECTED", "INVALID_PARAMETER", "FAILED", "SOMETHING_NEW"]) expect(needs(why), why).toBe("admin");
    // nothing anybody here can put right
    for (const why of ["EVENTS_DOWN", "RENDER", "TENANT_PAUSED", "SETUP", "NOT_FOUND", "CONFIGURATION_SET_NOT_FOUND", "TEMPLATE_NOT_FOUND", "INVALID_SENDING_POOL_NAME"]) expect(needs(why), why).toBe("kanbo");
  });
  it("says how many, when it knows", () => {
    expect(pausedWords("BOUNCES", of({ sent: 1000, dead: 25, refused: 5 })).body).toContain("More than 2 in 100 came back. So far that’s 30 of 1,000, 3%.");
    expect(pausedWords("BOUNCES", { totals: null, expected: null }).body).toContain("came back. Mail services");
    expect(pausedWords("COMPLAINTS", of({ complained: 1 })).body).toContain("So far that’s 1 person.");
    expect(pausedWords("MONTHLY_CAP", of({ queued: 4200 })).body).toMatch(/^4,200 people still to go\. /);
    const more = pausedWords("MORE_PEOPLE", of({ people: 4100 }, 0, 2000));
    expect(more.body).toBe("You were told 2,000 people and it’s now 4,100 people. Look at who it’s for before it goes."); expect(more.go).toBe("Send to 4,100 people");
    expect(pausedWords("MORE_PEOPLE", { totals: null, expected: null })).toMatchObject({ body: "It has grown since you scheduled it. Look at who it’s for before it goes.", go: "Send to all of them" });
    // (a draft again only while nobody has had it)
    expect(pausedWords("TOO_BIG", of({ queued: 9 })).body).toMatch(/Take it back to a draft and make it shorter\.$/); expect(pausedWords("TOO_BIG", of({ sent: 50 })).body).toMatch(/then make a draft for the rest and shorten that\.$/);
    expect(pausedWords("SOMETHING_NEW", of()).body).toContain("(SOMETHING_NEW)");   // whoever they ask can look it up
  });
});

it("says who was left out, one or many", () => {
  const all: (LeftOut | "too_late" | "gone")[] = ["unsubscribed", "never_agreed", "bounced", "complained", "blocked", "moved", "too_late", "gone"];
  expect(all.map((w) => leftOutWords(w, 1))).toEqual(["1 person has unsubscribed", "1 person has never agreed to hear from this brand", "1 person can’t be reached: their address doesn’t work", "1 person reported an earlier email as spam", "1 person is never to be emailed", "1 old address, of somebody who’s changed theirs", "1 person wasn’t reached before it had to stop", "1 person has been deleted since"]);
  expect(all.map((w) => leftOutWords(w, 1204))).toEqual(["1,204 people have unsubscribed", "1,204 people have never agreed to hear from this brand", "1,204 people can’t be reached: their address doesn’t work", "1,204 people reported an earlier email as spam", "1,204 people are never to be emailed", "1,204 old addresses, of people who’ve changed theirs", "1,204 people weren’t reached before it had to stop", "1,204 people have been deleted since"]);
});
it("names every state", () => { expect((["draft", "scheduled", "sending", "paused", "sent", "cancelled"] as const).map(statusWords)).toEqual(["Draft", "Scheduled", "Sending", "Paused", "Sent", "Cancelled"]); });
