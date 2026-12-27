import { describe, expect, it } from "vitest";
import type { Enrollment, Sequence, SequenceStep } from "../../../../supabase/functions/_shared/crm/types";
import { DEFAULT_SEQUENCE_SETTINGS, validateSequence } from "../../../../supabase/functions/_shared/crm/sequence";
import { listTokens } from "../../../../supabase/functions/_shared/crm/tokens";
import { endsAt, blanksIn, changesSince, mergeSteps, mergeWork, onList, resultsOf, sameWork, STARTERS, stateOf, subjectOf, waitLine, withIds, type Work } from "./model";

const step = (id: string, p: Partial<SequenceStep> = {}): SequenceStep => ({ id, delayDays: 2, subject: `S ${id}`, body: `B ${id}`, reply: false, ...p });
const seq = (steps: SequenceStep[], live: SequenceStep[] | null, settings = DEFAULT_SEQUENCE_SETTINGS): Pick<Sequence, "steps" | "settings" | "published" | "enabled"> => ({ steps, settings, enabled: true, published: live && { steps: live, settings: DEFAULT_SEQUENCE_SETTINGS, version: 1 } });
const e = (status: Enrollment["status"], at = 1) => ({ status, step: at });

describe("results", () => {
  it("counts replies out of the people who've had an email", () => {
    const r = resultsOf([e("active", 0), e("active"), e("paused"), e("replied"), e("meeting"), e("finished", 3), e("bounced"), e("unsubscribed")]);
    expect(r).toMatchObject({ enrolled: 8, active: 2, paused: 1, reached: 7, replied: 1, meetings: 1, finished: 1, stopped: 2 });
    expect(r.replyRate).toBeCloseTo(1 / 7);
  });
  it("has no rate before anything has gone", () => expect(resultsOf([e("active", 0)]).replyRate).toBeNull());
});

describe("what publishing would change", () => {
  const a = step("a", { delayDays: 0 }), b = step("b", { reply: true, subject: "" }), c = step("c");
  it("is nothing for the same emails, and nothing before the first publish", () => { expect(changesSince(seq([a, b, c], [a, b, c]))).toEqual([]); expect(changesSince(seq([a], null))).toEqual([]); });
  it("names wording, waits, new and removed emails", () => {
    const got = changesSince(seq([a, { ...b, body: "new", delayDays: 4 }, step("d")], [a, b, c]));
    expect(got).toEqual(["Email 2: new wording, 4 working days instead of 2 working days", "Email 3 is new", "Email 3 as it is now is removed"]);
  });
  it("sees a swap as a move, not as new emails", () => {
    const got = changesSince(seq([a, c, b], [a, b, c]));
    expect(got).toHaveLength(2);
    expect(got.every((x) => x.includes("was email"))).toBe(true);
  });
  it("names the sending hours", () => expect(changesSince(seq([a], [a], { ...DEFAULT_SEQUENCE_SETTINGS, from: "08:00", timezone: "America/New_York" }))).toEqual(["Sends between 08:00 and 17:00 instead of 09:00 and 17:00", "Uses New York time instead of London"]));
  it("is a draft until published, then live or paused", () => { expect(stateOf(seq([a], null) as Sequence)).toBe("draft"); expect(stateOf({ ...seq([a], [a]), enabled: false } as Sequence)).toBe("paused"); });
});

describe("the emails", () => {
  it("replies under the first subject above it", () => {
    const s = [step("a", { subject: "Re: Hello" }), step("b", { reply: true }), step("c"), step("d", { reply: true })];
    expect([0, 1, 2, 3].map((i) => subjectOf(s, i))).toEqual(["Re: Hello", "Re: Hello", "S c", "Re: S c"]);
  });
  it("says the wait in words", () => { expect(waitLine(step("a", { delayDays: 0 }), 0, DEFAULT_SEQUENCE_SETTINGS)).toBe("Goes as soon as they're added"); expect(waitLine(step("a", { delayDays: 1 }), 1, DEFAULT_SEQUENCE_SETTINGS)).toBe("Waits 1 working day"); });
  it("knows a blocked address, domain and subdomain", () => { expect(onList("ann@acme.com", ["@acme.com"])).toBe(true); expect(onList("ann@mail.acme.com", ["acme.com"])).toBe(true); expect(onList("ann@notacme.com", ["acme.com"])).toBe(false); expect(onList("ann@acme.com", ["bob@acme.com", " "])).toBe(false); });
});

describe("the starters", () => {
  it.each(STARTERS)("$name can be published as it is, with a stand-in for every value and its gaps called out", ({ steps }) => {
    const s = withIds(steps);
    expect(validateSequence(s, DEFAULT_SEQUENCE_SETTINGS)).toEqual([]);
    expect(new Set(s.map((x) => x.id)).size).toBe(s.length);
    for (const x of s) for (const t of listTokens(`${x.subject} ${x.body}`)) if (!t.path.startsWith("sender.")) expect(t.fallback, t.path).toBeTruthy();
    expect(s.some((x) => /[\u2013\u2014]/.test(x.subject + x.body))).toBe(false);
  });
  it("finds the gaps left for the writer", () => { expect(blanksIn([step("a", { body: "Hi [their name], see [the link]" })])).toEqual([{ step: 0, text: "[their name]" }, { step: 0, text: "[the link]" }]); });
});

describe("what ended after each email", () => {
  it("counts a meeting, a bounce and an unsubscribe against the last email they got", () => {
    const list = [{ status: "meeting", step: 2 }, { status: "bounced", step: 1 }, { status: "bounced", step: 0 }, { status: "unsubscribed", step: 1 }, { status: "active", step: 1 }] as const;
    expect(endsAt([...list], 0)).toEqual({ meetings: 0, bounced: 2, unsubscribed: 1 });
    expect(endsAt([...list], 1)).toEqual({ meetings: 1, bounced: 0, unsubscribed: 0 });
  });
});

describe("two people in one sequence", () => {
  const e = (id: string, p: Partial<SequenceStep> = {}): SequenceStep => ({ id, delayDays: 3, subject: `S ${id}`, body: `B ${id}`, reply: false, ...p });
  const was: Work = { name: "Win back", steps: [e("a", { delayDays: 0 }), e("b"), e("c")], settings: DEFAULT_SEQUENCE_SETTINGS };
  const ids = (w: { steps: SequenceStep[] }) => w.steps.map((s) => s.id).join("");
  const change = (w: Work, id: string, p: Partial<SequenceStep>): Work => ({ ...w, steps: w.steps.map((s) => (s.id === id ? { ...s, ...p } : s)) });

  it("keeps what each of them did, down to two parts of one email", () => {
    const mine = change({ ...was, settings: { ...was.settings, to: "18:00" } }, "b", { body: "Mine" });
    const theirs = change(change({ ...was, name: "Win them back", settings: { ...was.settings, businessDays: false } }, "a", { subject: "Theirs" }), "b", { delayDays: 5 });
    const { work, clash } = mergeWork(was, mine, theirs);
    expect(clash).toBeNull();
    expect(work.name).toBe("Win them back");
    expect(work.steps[0]).toMatchObject({ subject: "Theirs", body: "B a" });
    expect(work.steps[1]).toMatchObject({ body: "Mine", delayDays: 5 });
    expect(work.settings).toMatchObject({ to: "18:00", businessDays: false });
  });
  it("says what both changed, and has either one's by choice, with everything else of both", () => {
    const mine = change(change(was, "b", { body: "Mine" }), "c", { subject: "Mine too" }), theirs = change(change(was, "b", { body: "Theirs", html: "<p>Theirs</p>" }), "a", { subject: "New" });
    expect(mergeWork(was, mine, theirs).clash).toBe("email 2");
    expect(mergeWork(was, mine, theirs).work.steps.map((s) => s.subject)).toEqual(["New", "S b", "Mine too"]);
    expect(mergeWork(was, mine, theirs).work.steps[1]).toMatchObject({ body: "Mine" });
    expect(mergeWork(was, mine, theirs, "theirs").work.steps[1]).toMatchObject({ body: "Theirs", html: "<p>Theirs</p>" });
    expect(mergeWork(was, { ...mine, name: "One" }, { ...theirs, name: "Two" }).clash).toBe("the name and email 2");
    expect(mergeWork(was, mine, mine).clash).toBeNull();                                  // the same change twice is no choice
  });
  it("has the emails each of them added, moved or deleted, and never loses one that was being written", () => {
    const added = { ...was, steps: [was.steps[0], e("m"), ...was.steps.slice(1)] }, theirs = { ...was, steps: [...was.steps, e("t")] };
    expect(ids(mergeWork(was, added, theirs).work)).toBe("ambct");
    const moved = { ...was, steps: [was.steps[1], was.steps[0], was.steps[2]] };
    expect(ids(mergeWork(was, moved, theirs).work)).toBe("bact");
    expect(ids(mergeWork(was, theirs, moved).work)).toBe("bact");
    const fewer = { ...was, steps: [was.steps[0], was.steps[2]] };
    expect(ids(mergeWork(was, change(was, "a", { body: "Mine" }), fewer).work)).toBe("ac");
    expect(ids(mergeWork(was, fewer, change(was, "a", { body: "Theirs" })).work)).toBe("ac");
    expect(mergeWork(was, change(was, "b", { body: "Mine" }), fewer)).toMatchObject({ clash: null, work: { steps: [{ id: "a" }, { id: "b", body: "Mine" }, { id: "c" }] } });
    expect(ids(mergeWork(was, fewer, change(was, "b", { body: "Theirs" })).work)).toBe("abc");
    // whichever comes first starts the conversation
    expect(mergeSteps(was.steps, was.steps.slice(1), change(was, "b", { reply: true }).steps)[0]).toMatchObject({ id: "b", reply: false });
  });
  it("isn't put off by the order the database keeps things in, or a space being typed after the name", () => {
    const { settings } = was, turned = Object.fromEntries(Object.entries(settings).reverse()) as unknown as typeof settings;
    const back: Work = { name: "Win back", steps: was.steps.map(({ reply, body, subject, delayDays, id }) => ({ reply, html: null, body, subject, delayDays, id })), settings: turned };
    expect(JSON.stringify(back.steps)).not.toBe(JSON.stringify(was.steps));
    expect(sameWork(was, back)).toBe(true);
    expect(mergeWork(was, { ...was, name: "Win back " }, { ...back, name: "Win back" })).toMatchObject({ clash: null, work: { name: "Win back " } });
    expect(mergeWork(was, { ...was, name: "Win back " }, { ...back, name: "Win them back" })).toMatchObject({ clash: null, work: { name: "Win them back" } });
  });
});
