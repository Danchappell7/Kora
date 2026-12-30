import { describe, expect, it } from "vitest";
import type { Campaign, Report, ReportPerson, Totals } from "../../../../supabase/functions/_shared/campaigns/types";
import { pickProblem } from "../../../../supabase/functions/_shared/campaigns/rules";
import sesSource from "../../../../supabase/functions/_shared/campaigns/ses.ts?raw";
import { labelsThatFit, textWidth } from "../reports/chartMath";
import { toCsv } from "../reports/exporting";
import { aboutFigures, advice, againFor, atMostAgain, canOpen, csvRows, detailWords, figures, groups, HOUR, hoursOf, plainAddress, reasonOf, whereItIs, type Figure } from "./CampaignReport.sums";

const START = "2026-12-13T10:00:00.000Z", at = (ms: number) => new Date(Date.parse(START) + ms), iso = (ms: number) => at(ms).toISOString(), TZ = "Europe/London";
const totals = (t: Partial<Totals> = {}): Totals => ({ people: 0, queued: 0, sending: 0, sent: 0, skipped: 0, failed: 0, unsure: 0, opened: 0, clicked: 0, unsubscribed: 0, complained: 0, dead: 0, refused: 0, soft: 0, held: 0, opens: 0, clicks: 0, ...t });
const campaign = (c: Partial<Campaign> = {}): Campaign => ({
  id: 7, kind: "once", name: "Bring a friend", brandId: 1, subject: "Bring a friend, on us", preview: "", status: "sent", sendAt: START, startedAt: START, finishedAt: iso(HOUR), pausedWhy: null, expected: null, totals: null, createdBy: null, createdAt: START, updatedAt: START,
  design: { v: 1, blocks: [] }, html: null, audience: { include: [{ everyone: true }], exclude: [] }, most: null, stopAt: null, waitUntil: null, letGo: 0, counts: {}, scheduledBy: null, ...c,
});
const report = (t: Partial<Totals> = {}, r: Partial<Report> = {}): Report => ({ campaign: campaign(), totals: totals(t), hours: [], links: [{ n: 1, url: "https://northwind.example/", people: 0, clicks: 0, offAt: null }], out: {}, ...r });
const fig = (t: Partial<Totals>, openTracking = true): Record<Figure["key"], Figure> => Object.fromEntries(figures(totals(t), { openTracking }).map((f) => [f.key, f])) as Record<Figure["key"], Figure>;

describe("the figures", () => {
  // 49,610 sent, of which 310 came back and 100 never left
  const T = { people: 50_000, sent: 49_610, dead: 200, refused: 10, soft: 100, held: 100, opened: 20_100, clicked: 3_026, unsubscribed: 12, complained: 1, opens: 40_000, clicks: 4_000 };
  it("are out of whoever it reached, and say so", () => {
    const f = fig(T);
    expect(f.delivered).toMatchObject({ value: "49,200", of: "of 49,610 sent" });
    expect(f.opened).toMatchObject({ value: "41%", of: "20,100 of 49,200" });
    expect(f.clicked).toMatchObject({ value: "6.2%", of: "3,026 of 49,200" });
    expect(f.unsubscribed).toMatchObject({ value: "under 0.1%", of: "12 of 49,200" });
    // (the hundred that never left aren't anybody's bounces)
    expect(f.bounced).toMatchObject({ value: "0.6%", of: "310 of 49,510" });
    expect([f.bounced.bad, f.complained.bad]).toEqual([false, false]);
  });
  it("never divide by nobody", () => {
    const f = fig({ people: 3, queued: 3 });
    for (const k of ["opened", "clicked", "unsubscribed", "complained"] as const) expect(f[k]).toMatchObject({ value: "–", of: "Nobody has got it yet" });
    expect(f.delivered).toMatchObject({ value: "0", of: "None sent yet" }); expect(f.bounced).toMatchObject({ value: "–", of: "None sent yet" });
    // everybody it was sent to came back
    expect(fig({ people: 2, sent: 2, dead: 2 })).toMatchObject({ delivered: { value: "0", of: "of 2 sent" }, clicked: { value: "–" }, bounced: { value: "100%", of: "2 of 2" } });
  });
  it("don't call it nought when opens aren't counted, but show the ones there are", () => {
    expect(fig({ people: 9, sent: 9 }, false).opened).toMatchObject({ value: "–", of: "This brand doesn’t count opens" });
    expect(fig({ people: 9, sent: 9, opened: 3 }, false).opened).toMatchObject({ value: "33%", of: "3 of 9" });     // counted when it went, switched off since
  });
  it("warn at the limits the sending stops at, and a full mailbox isn't one of them", () => {
    expect(fig({ sent: 1_000, dead: 15, refused: 6 }).bounced.bad).toBe(true);
    expect(fig({ sent: 1_000, dead: 10, soft: 60 }).bounced.bad).toBe(false);
    expect(fig({ sent: 100, dead: 19 }).bounced.bad).toBe(false);          // 19 in 100 is a lot, and too few to go by
    expect(fig({ sent: 4_000, complained: 5 }).complained.bad).toBe(true);
    expect(fig({ sent: 1_000, complained: 4 }).complained.bad).toBe(false);
    expect(fig({ sent: 5_000, complained: 5 }).complained.bad).toBe(false);          // 1 in 1,000 exactly is what's allowed
  });
});

describe("where it is", () => {
  const now = at(30 * 60_000), going = totals({ people: 50_000, sent: 18_010, queued: 31_440, sending: 500 });
  it("says when, to how many, and what it said on the outside", () => {
    expect(whereItIs(campaign(), totals({ people: 11_858, sent: 11_858 }), TZ, now)).toBe("Sent on 13 Dec 2026, 10:00 to 11,858 people. The subject was “Bring a friend, on us”.");
    expect(whereItIs(campaign({ subject: "For you, {{first_name|friend}}" }), totals({ people: 2, sent: 2 }), TZ, now)).toMatch(/The subject was “For you, friend”\.$/);
    expect(whereItIs(campaign({ subject: "  " }), totals({ people: 1, sent: 1 }), "Asia/Tokyo", now)).toBe("Sent on 13 Dec 2026, 19:00 to 1 person.");
    // over days, by the days of whoever's reading
    const long = campaign({ subject: "", startedAt: "2026-12-13T14:30:00Z", finishedAt: "2026-12-13T15:10:00Z" }); expect(whereItIs(long, totals({ people: 1, sent: 1 }), TZ, now)).toBe("Sent on 13 Dec 2026, 14:30 to 1 person."); expect(whereItIs(long, totals({ people: 1, sent: 1 }), "Asia/Tokyo", now)).toBe("Sent from 13 Dec 2026, 23:30 until 14 Dec 2026, 00:10, to 1 person.");
  });
  it("says what's still to go, what it waits for, and when it was stopped", () => {
    expect(whereItIs(campaign({ status: "sending", finishedAt: null }), going, TZ, now)).toBe("Still going out: 18,010 sent, 31,940 to go. These figures keep up by themselves.");
    expect(whereItIs(campaign({ status: "sending", waitUntil: "2026-12-14T00:00:00Z" }), going, TZ, now)).toBe("Today’s limit is used up: 18,010 sent, 31,940 to go. It goes on by itself on 14 Dec 2026, 00:00.");
    expect(whereItIs(campaign({ status: "sending", waitUntil: START }), going, TZ, now)).toMatch(/^Still going out/);          // that day has come
    expect(whereItIs(campaign({ status: "paused", pausedWhy: "BOUNCES" }), going, TZ, now)).toBe("It’s paused: 18,010 sent, 31,940 still to go.");
    expect(whereItIs(campaign({ status: "cancelled" }), going, TZ, now)).toBe("It was stopped after 18,010 people. The subject was “Bring a friend, on us”.");
  });
  it("doesn't promise a tomorrow that comes after it had to stop", () => {
    const say = (stopAt: string) => whereItIs(campaign({ status: "sending", stopAt, waitUntil: "2026-12-14T00:00:00Z" }), going, TZ, now);
    expect(say("2026-12-13T18:00:00Z")).toBe("Today’s limit is used up, and it was only to go out until 13 Dec 2026, 18:00: 18,010 sent, and the other 31,940 won’t get it.");
    expect(say("2026-12-14T00:00:00Z")).toMatch(/won’t get it\.$/); expect(say("2026-12-14T00:00:01Z")).toMatch(/It goes on by itself on 14 Dec 2026, 00:00\.$/);
  });
  it("says so when far fewer could still get it than whoever sent it was told, and not for a handful", () => {
    const say = (expected: number | null, n: number, c = {}) => whereItIs(campaign({ subject: "", expected, ...c }), totals({ people: n, sent: n }), TZ, now);
    expect(say(100, 12)).toBe("Sent on 13 Dec 2026, 10:00 to 12 people. It was for 100 people when it was scheduled, and 12 of them could still get it when it left.");
    expect(say(100, 12, { status: "cancelled" })).toMatch(/^It was stopped after 12 people\. It was for 100 people/);
    for (const [told, n] of [[100, 80], [10, 1], [null, 12], [100, 130]] as const) expect(say(told, n)).toMatch(/^Sent on 13 Dec 2026, 10:00 to \d+ (person|people)\.$/);
  });
});

describe("what has to be known to read them", () => {
  const all = { people: 100, sent: 98, held: 2, unsure: 1, failed: 1 };
  it("is only said where it's true", () => {
    expect(aboutFigures(report({ people: 100, sent: 100, clicked: 3 }), { openTracking: false }, at(48 * HOUR))).toEqual(["Spam reports are only those that mail services tell us about, and Gmail doesn’t."]);
    expect(aboutFigures(report({ people: 9 }), { openTracking: true }, at(HOUR))).toEqual([]);
    const now = aboutFigures(report(all), { openTracking: true }, at(2 * HOUR));
    expect(now).toHaveLength(6);
    expect(now.join(" ")).toMatch(/Opens are an estimate.*Gmail doesn’t.*Delivered can still go down.*2 people are left out of the bounces.*For 1 person we never heard.*1 email couldn’t be sent at all/);
  });
  it("stops saying that it can still change once it can't", () => {
    const says = (ms: number, c: Partial<Campaign> = {}) => aboutFigures(report({ sent: 9, people: 9 }, { campaign: campaign(c) }), null, at(ms)).some((x) => /can still go down/.test(x));
    expect([says(HOUR + 13 * HOUR), says(HOUR + 14 * HOUR), says(400 * HOUR, { status: "paused", finishedAt: null })]).toEqual([true, false, true]);
  });
});

describe("the first 48 hours", () => {
  /** (one browser writes "Sun, 13 Dec" and the next "Sun 13 Dec") */
  const labels = (x: ReturnType<typeof hoursOf>) => x.data.categories.map((c) => c.label.replace("Sun, ", "Sun "));
  const h = (hours: [number, number, number][]) => hours.map(([n, opened, clicked]) => ({ at: iso(n * HOUR), opened, clicked }));
  it("are named under the line without one name on top of another, on a phone and a wide screen", () => {
    let nearest = 99, named = 99;
    for (let n = 3; n <= 48; n++) {
      const names = hoursOf(report({}, { hours: h([[0, 900, 9]]) }), TZ, at(n * HOUR), true).data.categories.map((c) => c.short!);
      // where charts.tsx puts them: centred on their hour, and pushed inside when that would run off an end
      for (let width = 300; width <= 1100; width += 4) for (const left of [19, 26, 33, 40]) for (const right of [12, 30]) {
        const slot = (width - left - right) / (n - 1), show = labelsThatFit(names, slot, 11, left, right), put = names.flatMap((name, i) => { const w = textWidth(name), x = left + i * slot; return show[i] && name ? [x - w / 2 < 0 ? [0, w] : x + w / 2 > width ? [width - w, width] : [x - w / 2, x + w / 2]] : []; });
        named = Math.min(named, put.length); for (let i = 1; i < put.length; i++) nearest = Math.min(nearest, put[i]![0]! - put[i - 1]![1]!);
      }
    }
    expect(nearest).toBeGreaterThan(2); expect(named).toBeGreaterThanOrEqual(2);
    // a few hours are all named there, and every hour is in the table and beside the pointer
    expect(hoursOf(report({}, { hours: h([[0, 900, 9]]) }), TZ, at(4 * HOUR), true).data.categories.map((c) => c.short)).toEqual(["Sun 10:00", "Sun 11:00", "Sun 12:00", "Sun 13:00"]); expect(labels(hoursOf(report({}, { hours: h([[0, 900, 9]]) }), TZ, at(100 * HOUR), true))[47]).toMatch(/^Tue,? 15 Dec, 09:00 to 10:00$/);
  });
  it("has every hour in it, the empty ones too, and stops at 48", () => {
    const x = hoursOf(report({}, { hours: h([[0, 40, 5], [3, 9, 0], [47, 1, 1], [60, 700, 70]]) }), TZ, at(100 * HOUR), true);
    expect(x.data.categories).toHaveLength(48);
    expect(x.data.values[0]!.slice(0, 5)).toEqual([40, 0, 0, 9, 0]);
    expect(x.data.values.map((v) => v.reduce((a, b) => a! + b!, 0))).toEqual([50, 6]);          // (what came on day three isn't put on the end)
    expect([x.line, x.data.incompleteLast, x.data.additive]).toEqual([true, false, false]);
    expect(x.some.map((s) => s.opened)).toEqual([40, 9, 1]);
  });
  it("goes up to now, and says that the last hour isn't over", () => {
    const x = hoursOf(report({}, { hours: h([[0, 30, 0]]) }), TZ, at(2 * HOUR + 600_000), true);
    expect(labels(x)).toEqual(["Sun 13 Dec, 10:00 to 11:00", "Sun 13 Dec, 11:00 to 12:00", "Sun 13 Dec, 12:00 until now"]);
    expect(x.data.incompleteLast).toBe(true);
  });
  it("is a list, not a line, while there's too little of it", () => {
    expect(hoursOf(report({}, { hours: h([[0, 7, 7]]) }), TZ, at(30 * HOUR), true).line).toBe(false);
    expect(hoursOf(report({}, { hours: h([[0, 8, 0]]) }), TZ, at(30 * HOUR), true).line).toBe(true);
    expect(hoursOf(report({}, { hours: h([[0, 900, 0]]) }), TZ, at(2 * HOUR), true).line).toBe(false);
    expect(hoursOf(report(), TZ, at(HOUR), true).some).toEqual([]);
  });
  it("leaves opens out when they aren't counted", () => {
    const x = hoursOf(report({}, { hours: h([[0, 0, 9]]) }), TZ, at(5 * HOUR), false);
    expect(x.data.segments.map((s) => s.key)).toEqual(["clicked"]); expect(x.data.values).toHaveLength(1);
  });
  it("tells the hours of the night the clocks change apart", () => {
    const from = "2026-10-25T00:00:00.000Z", r = report({}, { campaign: campaign({ startedAt: from }), hours: [{ at: "2026-10-25T01:00:00.000Z", opened: 12, clicked: 0 }] });
    expect(labels(hoursOf(r, TZ, new Date("2026-10-25T05:00:00Z"), true)).slice(0, 3)).toEqual(["Sun 25 Oct, 01:00 to 01:00", "Sun 25 Oct, 01:00 to 02:00", "Sun 25 Oct, 02:00 to 03:00"]);
  });
});

describe("an address, as a person would say it", () => {
  it("is without what's only there to be counted", () => {
    expect(plainAddress("https://www.northwind.example/autumn/?utm_source=kanbo&utm_medium=email&size=8#shoes")).toBe("northwind.example/autumn?size=8#shoes");
    expect(plainAddress("https://northwind.example/")).toBe("northwind.example");
    expect(plainAddress("https://northwind.example/caf%C3%A9")).toBe("northwind.example/café");
    expect(plainAddress("mailto:hello@northwind.example?subject=Hi")).toBe("hello@northwind.example"); expect(plainAddress("tel:+441130000000")).toBe("+441130000000");
    expect(plainAddress("https://northwind.example/%E0%A4%A")).toBe("northwind.example/%E0%A4%A"); expect(plainAddress("nonsense")).toBe("nonsense");
  });
  it("is only a link when a browser can go there safely", () => {
    expect(["https://a.example", "http://a.example", "mailto:a@a.example", "tel:+44"].every(canOpen)).toBe(true);
    expect(["javascript:alert(1)", "data:text/html,x", " https://a.example", "//a.example", ""].some(canOpen)).toBe(false);
  });
});

describe("who did what", () => {
  const names = (t: Partial<Totals>, opens = true, links = true) => groups(totals(t), opens, links).map((g) => `${g.label}${g.n === null ? "" : ` ${g.n}`}`);
  it("offers what can be asked, and the rare ones only when there's somebody", () => {
    expect(names({ people: 5, sent: 5, clicked: 1, opened: 2 })).toEqual(["Clicked 1", "Didn’t click", "Opened it 2", "Didn’t open it", "Unsubscribed 0", "Didn’t arrive 0", "Everybody it went to 5"]);
    expect(names({ people: 9, sent: 5, complained: 1, failed: 1, unsure: 1, skipped: 1, held: 2, soft: 1 })).toEqual(expect.arrayContaining(["Reported as spam 1", "Couldn’t be sent 1", "Not sure 1", "Left out on the way 1", "Didn’t arrive 3"]));
  });
  it("doesn't ask about opens or clicks that nobody counts", () => {
    expect(names({ people: 5, sent: 5 }, false, false)).toEqual(["Unsubscribed 0", "Didn’t arrive 0", "Everybody it went to 5"]);
    expect(names({ people: 5, sent: 5, opened: 1 }, false, true)).toContain("Opened it 1");
  });
  it("is only who was left out, when nobody had it", () => {
    expect(names({ people: 4, skipped: 3, failed: 1 })).toEqual(["Couldn’t be sent 1", "Left out on the way 3"]);
  });
  it("says in words why it came back, with what their mail service said itself beside it", () => {
    // exactly what sns.ts and send.ts write down
    expect(reasonOf("bounced", "NoEmail 5.1.1 smtp; 550 5.1.1 <(address)>: user unknown")).toEqual({ words: "There’s no such address", own: "550 5.1.1 <(address)>: user unknown" });
    expect(reasonOf("bounced", "General 5.1.1 smtp; 550 5.1.1 nobody here")).toEqual({ words: "There’s no such address", own: "550 5.1.1 nobody here" });
    expect(reasonOf("bounced", "General 5.7.26 smtp; 550-5.7.26 unauthenticated")).toEqual({ words: "Their mail service turned it away because of how it’s sent", own: "550-5.7.26 unauthenticated" });
    expect(reasonOf("bounced", "General")).toEqual({ words: "Their mail service didn’t take it", own: "" });
    expect(reasonOf("bounced", "MailboxFull 4.2.2 smtp; 452 4.2.2 over quota")).toEqual({ words: "Their mailbox is full", own: "452 4.2.2 over quota" });
    expect(detailWords("bounced", "OnTenantSuppressionList")).toBe("An earlier email came back or was reported as spam, so this one wasn’t sent");
    expect(detailWords("failed", "INVALID_PARAMETER: Missing final '@domain'")).toBe("The sending service wouldn’t take this address (Missing final '@domain')");
    expect([detailWords("failed", "RENDER"), detailWords("failed", "Attribute 't0' is not present in the rendering data."), detailWords("failed", "Bad content"), detailWords("failed", "TRANSIENT_FAILURE")]).toEqual([
      "Their details wouldn’t go into the email", "Their details wouldn’t go into the email ('t0' is not present in the rendering data.)", "The sending service found something in it that it won’t send", "It was tried three times, and the sending service couldn’t send it"]);
    // a word that only looks like one of ours, and one nobody has seen before
    expect(["Bad luck", "NoEmails 5.1.1", "constructor", "BRAND_NEW: words"].map((d) => detailWords("bounced", d))).toEqual(["Bad luck", "NoEmails 5.1.1", "constructor", "BRAND_NEW: words"]);
  });
  it("has words for everything the sending can write against somebody", () => {
    const codes = [...sesSource.matchAll(/\b([A-Z_]+): \["(?:person|content|later)"/g)].map((m) => m[1]!).concat("BAD_REQUEST"); expect(codes.length).toBeGreaterThan(4);
    for (const c of codes) { expect(reasonOf("failed", c).words, c).toMatch(/^(The sending service|It was tried)/); expect(reasonOf("failed", `${c}: what they said`), c).toEqual({ words: reasonOf("failed", c).words, own: "what they said" }); }
  });
  it("puts the sending's codes into words, and leaves what a mail service said as it is", () => {
    expect(["cancelled", "gone", null].map((d) => detailWords("skipped", d))).toEqual(["It was stopped before their turn", "They’d been removed", "They’d been removed"]);
    expect(detailWords("skipped", "too_late")).toBe("It had to stop before their turn"); expect(detailWords("unsure", "no_answer")).toMatch(/can’t tell/);
    expect(detailWords("bounced", "550 5.1.1 No such user")).toBe("550 5.1.1 No such user"); expect(detailWords("bounced", null)).toBe("");
    expect(detailWords("clicked", "https://northwind.example/a?utm_source=k https://www.northwind.example/b")).toBe("northwind.example/a, northwind.example/b");
    expect(detailWords("clicked", "https://northwind.example/a https://northwind.example/a")).toBe("northwind.example/a"); expect(detailWords("clicked", null)).toBe("");       // two buttons to one page
  });
});

describe("the list as a file", () => {
  const p = (x: Partial<ReportPerson>): ReportPerson => ({ contactId: 1, email: "ada@acme.example", firstName: "Ada", lastName: "Lovelace", at: "2026-12-13T18:30:00Z", detail: null, ...x });
  const g = groups(totals({ sent: 2, clicked: 2 }), true, true)[0]!;
  it("has the time here, and what they pressed", () => {
    expect(csvRows(g, [p({ detail: "https://northwind.example/x" })], "Europe/Paris")).toEqual({ gone: 0, rows: [["Email", "First name", "Last name", "When", "What they pressed"], ["ada@acme.example", "Ada", "Lovelace", "2026-12-13 19:30", "northwind.example/x"]] });
  });
  it("counts who's been removed since, and doesn't write them down", () => {
    const { rows, gone } = csvRows(g, [p({}), p({ contactId: 2, email: null, firstName: "", lastName: "" })], TZ);
    expect([gone, rows.length]).toEqual([1, 2]);
  });
  it("can't be a formula in a spreadsheet, whatever somebody is called", () => {
    expect(toCsv(csvRows(g, [p({ firstName: "=HYPERLINK(\"https://evil.example\",\"Ada\")" })], TZ).rows)).toContain("\"'=HYPERLINK(");
  });
});

describe("what to do next", () => {
  const says = (t: Partial<Totals>, r: Partial<Report> = {}, ms = 48 * HOUR) => advice(report(t, r), at(ms)).map((a) => a.text).join(" ");
  it("points at the domain when mail services refuse it, and at the people when addresses don't work", () => {
    expect(says({ sent: 1_000, refused: 20, dead: 20, clicked: 5 })).toMatch(/Check the sending domain/);
    expect(says({ sent: 1_000, dead: 25, soft: 100, clicked: 5 })).toMatch(/^2\.5% of it came back/);
    expect(says({ sent: 1_000, dead: 20, clicked: 5 })).toBe("");
  });
  it("warns about spam from more than 1 in 1,000", () => {
    expect(says({ sent: 1_000, complained: 5, clicked: 5 })).toMatch(/More than 1 in 1,000/); expect(says({ sent: 10_000, complained: 5, clicked: 5 })).toBe("");
  });
  it("says why nobody clicked, once they've had a day", () => {
    expect(says({ sent: 60 }, { links: [] })).toMatch(/There’s no link in it/); expect(says({ sent: 60 })).toMatch(/Nobody has clicked/); expect(says({ sent: 60 }, {}, 3 * HOUR)).toBe(""); expect(says({ sent: 5 })).toBe("");
  });
});

describe("sending it again", () => {
  it("is for no more than those it reached who didn't", () => {
    const t = totals({ sent: 100, dead: 4, held: 1, opened: 40, clicked: 10 });
    expect([atMostAgain(t, "not_clicked"), atMostAgain(t, "not_opened")]).toEqual([85, 55]);
    expect(atMostAgain(totals({ sent: 1, opened: 3 }), "not_opened")).toBe(0);
  });
  it("chooses them by rules the rest of Campaigns understands, and whoever clicked did open it", () => {
    for (const which of ["not_clicked", "not_opened"] as const) {
      const d = againFor(campaign(), which);
      expect(pickProblem(d.audience, { fields: [], audiences: [] })).toBeNull();
      expect(d.audience.include[0]!.rules.items).toEqual((which === "not_clicked" ? ["not_clicked"] : ["not_opened", "not_clicked"]).map((op) => ({ field: "$campaign", op, value: "7" })));
      expect(d).toMatchObject({ kind: "once", brandId: 1, subject: "Bring a friend, on us" });
    }
  });
  it("still says what it is when the name was as long as a name can be", () => {
    const d = againFor(campaign({ name: "N".repeat(200) }), "not_opened");
    expect(d.name).toHaveLength(200); expect(d.name).toMatch(/N, again for people who didn’t open$/); expect(d.audience.include[0]!.name.length).toBeLessThanOrEqual(200);
  });
});
