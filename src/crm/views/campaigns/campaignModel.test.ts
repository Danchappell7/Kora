/* The small things the campaign pages share: what a day is called, who may, what's the same. */
import { beforeEach, describe, expect, it } from "vitest";
import type { AudiencePick, Brand, CampaignSetup, SendingDomain } from "../../../../supabase/functions/_shared/campaigns/types";
import type { Member } from "../../../../supabase/functions/_shared/crm/types";
import { asRead, clockWords, countable, exactWhen, firstBrand, forWords, fullWhen, howLong, markOf, newName, pressKept, same, tooSoon, whenKept, whenWords, whoSends, zoneWords } from "./campaignModel";

const LONDON = "Europe/London", at = new Date("2026-12-29T21:00:00Z");
const setup = (p: Partial<CampaignSetup>): CampaignSetup => ({ can: "admin", oneCompany: true, writers: [], senders: [], brands: [], domains: [], fields: [], audiences: [], sources: [], month: { sent: 0, allowance: 0, stopsAt: 0, waiting: 0 }, contacts: 0, tickedAt: null, waitUntil: null, waitWhy: null, ...p }) as CampaignSetup;
const everyone: AudiencePick = { include: [{ everyone: true }], exclude: [] };

describe("when", () => {
  it("is a day anybody knows, in the CRM's own time", () => {
    expect(whenWords("2026-12-29T22:30:00Z", LONDON, at)).toBe("today at 22:30");
    expect(whenWords("2026-12-30T09:00:00Z", LONDON, at)).toBe("tomorrow at 09:00");
    expect(whenWords("2026-12-28T15:00:00Z", LONDON, at)).toBe("yesterday at 15:00");
    expect(whenWords("2027-01-05T09:00:00Z", LONDON, at)).toBe("Tue 5 Jan 2027 at 09:00");
    // half past midnight in London is still today in New York
    expect(whenWords("2026-12-30T00:30:00Z", "America/New_York", at)).toBe("today at 19:30");
    // the hour is the one on their clock, summer or winter
    expect(whenWords("2026-07-01T08:00:00Z", LONDON, new Date("2026-06-30T12:00:00Z"))).toBe("tomorrow at 09:00");
  });
  it("in the last step names the day even when it's tomorrow, and on a button is exact", () => {
    expect(fullWhen("2026-12-30T09:00:00Z", LONDON, at)).toBe("tomorrow at 09:00, Wed 30 Dec");
    expect(fullWhen("2027-01-05T09:00:00Z", LONDON, at)).toBe("Tue 5 Jan 2027 at 09:00");
    expect(exactWhen("2026-12-30T09:00:00Z", LONDON, at)).toBe("Wed 30 Dec, 09:00");
  });
  it("leaves time to press the button", () => {
    expect([tooSoon("2026-12-29T21:02:00Z", at), tooSoon("2026-12-29T21:03:00Z", at), tooSoon("2026-12-29T21:04:00Z", at), tooSoon("nonsense", at)]).toEqual([true, true, false, true]);
  });
  it("says how long, and whose time it is", () => {
    expect([0, 1, 2.4, 9, 23, 58, 85, 150, 1440].map(howLong)).toEqual(["about a minute", "about a minute", "about 2 minutes", "about 9 minutes", "about 25 minutes", "about an hour", "about 1½ hours", "about 2½ hours", "about 24 hours"]);
    expect([clockWords(120_000), clockWords(61_001), clockWords(9_000), clockWords(-5)]).toEqual(["2:00", "1:02", "0:09", "0:00"]);
    expect([zoneWords("Europe/London"), zoneWords("America/New_York")]).toEqual(["London time", "New York time"]);
    expect(newName("Newsletter", LONDON, at)).toBe("Newsletter, 29 Dec");
    // from one that has its day in its name already, there's only the new one
    expect([newName(newName("Newsletter", LONDON, at), LONDON, new Date("2027-01-05T12:00:00Z")), newName("Newsletter, 9 Sept", LONDON, at), newName("Open day, 10 June 2026", LONDON, at), newName("5 Nov", LONDON, at)]).toEqual(["Newsletter, 5 Jan", "Newsletter, 29 Dec", "Open day, 10 June 2026, 29 Dec", "5 Nov, 29 Dec"]);
  });
});

it("a subject reads as it does for somebody whose name isn't known: the words for when it's empty, or what it's called", () => {
  expect([asRead("For you, {{first_name|friend}} "), asRead("{{first_name}}, {{class}}?", [{ key: "class", label: "Usual class", type: "text" }]), asRead("")]).toEqual(["For you, friend", "[First name], [Usual class]?", ""]);
});

describe("the same", () => {
  it("is what's in it, whatever order it came back in", () => {
    expect(same({ a: 1, b: [{ x: 1, y: undefined }] }, { b: [{ x: 1 }], a: 1 })).toBe(true);
    expect([same([1, 2], [2, 1]), same("1", 1), same(null, undefined), same({ a: "" }, { a: null })]).toEqual([false, false, true, false]);
  });
  it("an email's mark changes with anything somebody would see, and not with its name or who gets it", () => {
    const w = { brandId: 1, subject: "Hello", preview: "", design: null, html: "<p>Hi</p>" };
    expect(markOf({ ...w })).toBe(markOf(w));
    for (const x of [{ brandId: 2 }, { subject: "Hello " }, { preview: "x" }, { html: "<p>Hi!</p>" }]) expect(markOf({ ...w, ...x }), JSON.stringify(x)).not.toBe(markOf(w));
  });
});

describe("who", () => {
  const m = (id: string, name: string, role: Member["role"]) => ({ id, name, email: `${name.toLowerCase()}@acme.example`, role }) as Member;
  const who = (ms: Member[], senders: string[] = []) => whoSends({ members: ms }, { senders });
  it("can send is said by name, whoever was chosen for it first", () => {
    expect(who([m("1", "Ada", "owner")])).toBe("Ada");
    expect(who([m("1", "Ada", "owner"), m("2", "Bo", "member"), m("3", "Cy", "member")], ["3"])).toBe("Cy or Ada");
    expect(who([m("1", "Ada", "owner"), m("2", "Bo", "admin"), m("3", "Cy", "member"), m("4", "Di", "member")], ["3", "4"])).toBe("Cy, Di or 2 others");
    expect(who([m("2", "Bo", "member")])).toBe("an owner or admin");
  });
  it("it's for is said in words: a rule is never just counted", () => {
    const s = setup({ audiences: [{ id: 4, name: "Members", kind: "list", rules: null, people: 3 }] as unknown as CampaignSetup["audiences"], fields: [{ key: "city", label: "City", type: "text" }] as CampaignSetup["fields"] });
    expect(forWords({ include: [{ rules: { join: "and", items: [{ field: "city", op: "is", value: "Leeds" }] } }], exclude: [{ audience: 4 }] }, s)).toMatch(/^City is .?Leeds.?, but not Members$/);
    expect(forWords({ include: [{ rules: { join: "and", items: [{ field: "city", op: "is", value: "Leeds" }] }, name: "People in Leeds" }], exclude: [] }, s)).toBe("People in Leeds");
    expect(forWords({ include: [{ everyone: true }], exclude: [{ rules: { join: "and", items: [{ field: "$campaign", op: "got", value: "8" }] }, name: "People who’ve had “Hello”" }] }, s)).toBe("Everyone, but not people who’ve had “Hello”");
    expect(forWords({ include: [], exclude: [] }, s)).toBe("Nobody yet");
  });
  it("is only counted once every rule is finished", () => {
    const s = setup({ fields: [{ key: "city", label: "City", type: "text" }] as CampaignSetup["fields"] });
    expect(countable(everyone, s)).toBe(true);
    expect(countable({ include: [], exclude: [] }, s)).toBe(false);
    expect(countable({ ...everyone, exclude: [{ rules: { join: "and", items: [{ field: "city", op: "is" }] } }] }, s)).toBe(false);
    expect(countable({ ...everyone, exclude: [{ rules: { join: "and", items: [] } }] }, s)).toBe(false);
  });
});

it("a new campaign starts from the first brand that can send", () => {
  const b = (id: number, p: Partial<Brand>) => ({ id, name: `B${id}`, fromEmail: "a@b.example", domainId: id, archivedAt: null, ...p }) as Brand, d = (id: number, state: SendingDomain["state"]) => ({ id, state, domain: "b.example" }) as SendingDomain;
  expect(firstBrand(setup({ brands: [b(1, {}), b(2, {}), b(3, {})], domains: [d(1, "waiting"), d(2, "ready"), d(3, "ready")] }))?.id).toBe(2);
  expect(firstBrand(setup({ brands: [b(1, { archivedAt: "2026-01-01" }), b(2, {})], domains: [d(1, "ready"), d(2, "waiting")] }))?.id).toBe(2);
  expect(firstBrand(setup({}))).toBeNull();
});

describe("what's kept on this computer", () => {
  beforeEach(() => localStorage.clear());
  it("is each person's own, for each campaign, and rubbish there is nothing", () => {
    whenKept.set("ada.8", "2027-01-05T09:00:00Z");
    expect([whenKept.get("ada.8"), whenKept.get("bo.8"), whenKept.get("ada.9")]).toEqual(["2027-01-05T09:00:00Z", null, null]);
    whenKept.set("ada.8", null); expect(whenKept.get("ada.8")).toBeNull(); expect(localStorage).toHaveLength(0);
    localStorage.setItem("kanbo.crm.campaign-sending.ada.8", "{not json"); expect(pressKept.get("ada.8")).toBeNull();
  });
});
