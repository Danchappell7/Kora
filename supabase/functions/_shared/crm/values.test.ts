import { describe, expect, it } from "vitest";
import type { AttrConfig, Attribute, AttrType, ColumnFormat, Value } from "./types.ts";
import type { NormalizeCtx } from "./evalTypes.ts";
import {
  compareValues, COUNTRIES, countryCode, currencyLabel, flagOf, fold, formatMoney, formatNumber, formatPhone, formatValue, isEmpty, normalizeValue,
  parseDomain, parseEmail, parseLocation, parseNumber, parsePhone, parseUrl, personName, readWhen, slugify, sortText, splitMulti, withFormat,
} from "./values.ts";

const attr = (type: AttrType, config: AttrConfig = {}, more: Partial<Attribute> = {}): Attribute => ({
  id: "a", workspaceId: "w", objectId: "o", listId: null, slug: "a", title: "Field", description: "", type, config, multi: false, required: false, unique: false, system: false, archived: false, defaultValue: null, position: 0, ...more,
});
const ctx: NormalizeCtx = {
  now: new Date("2026-12-26T20:00:00Z"), tz: "Europe/London", me: "u1", currency: "GBP",
  memberName: (id) => ({ u1: "Daniel Chappell", u2: "Ana Silva", u3: "Ana Reed" } as Record<string, string>)[id],
  members: [{ id: "u1", name: "Daniel Chappell", email: "daniel@foundrise.example" }, { id: "u2", name: "Ana Silva", email: "ana@foundrise.example" }, { id: "u3", name: "Ana Reed", email: "reed@foundrise.example" }],
};
const val = (a: Attribute, raw: unknown, c: NormalizeCtx = ctx): Value | null | string => { const r = normalizeValue(a, raw, c); return r.ok ? r.value : `! ${r.error}`; };
const fails = (a: Attribute, raw: unknown) => expect(normalizeValue(a, raw, ctx).ok).toBe(false);

describe("empty", () => {
  it("knows nothing from something", () => {
    for (const v of [null, undefined, "", "  ", [], { first: "", last: "", full: "" }, {}, NaN]) expect(isEmpty(v)).toBe(true);
    for (const v of [0, false, "0", ["a"], { city: "Leeds" }, new Date()]) expect(isEmpty(v)).toBe(false);
  });
  it("makes empty of blank in every type", () => {
    for (const t of ["text", "number", "currency", "checkbox", "date", "timestamp", "rating", "select", "status", "name", "email", "phone", "domain", "url", "location", "user", "record"] as AttrType[])
      for (const raw of ["", "   ", null, undefined, []]) expect(normalizeValue(attr(t), raw, ctx)).toEqual({ ok: true, value: null });
  });
});

describe("numbers", () => {
  it.each([
    ["£1,200.50", 1200.5], ["1.2m", 1_200_000], ["(1,200)", -1200], ["-£3.5k", -3500], ["£-20", -20], ["−7", -7], ["1 200,50", 1200.5], ["1.234,56 €", 1234.56], ["1,234,567", 1234567], ["12,5", 12.5],
    ["1.234.567", 1234567], ["$2bn", 2e9], ["USD 1,000", 1000], ["1,000 GBP", 1000], ["US$45", 45], ["12,34,567", 1234567], ["+5", 5], [".5", 0.5], ["1,200-", -1200], ["(£1.5m)", -1500000], ["3 million", 3e6], ["1'200", 1200], ["0", 0], ["(0)", 0], ["1.15m", 1150000],
  ])("reads %s", (t, n) => expect(parseNumber(t)?.n).toBe(n));
  it.each(["abc", "12abc", "1,2,3", "--4", "£", "1.2.3", "12 apples", "", "5 mph", "abc 12"])("refuses %j", (t) => expect(parseNumber(t)).toBeNull());
  it("keeps numbers to what the database holds", () => {
    expect([val(attr("number"), "1.2E+06"), val(attr("number"), 0.1 + 0.2), val(attr("currency"), 1e-15)]).toEqual([1200000, 0.3, 0]);
    fails(attr("number"), 1e15); fails(attr("number"), "900bn bn"); fails(attr("number"), Infinity); fails(attr("text"), "x".repeat(50_001));
  });
  it("stores a percentage as a fraction, typed any way", () => {
    const pc = attr("number", { percent: true });
    expect([val(pc, "20%"), val(pc, "20"), val(pc, "0.2"), val(pc, 0.2), val(pc, "0.5%"), val(pc, "1"), val(pc, "-15%")]).toEqual([0.2, 0.2, 0.2, 0.2, 0.005, 0.01, -0.15]);
    expect(formatValue(pc, 0.2)).toBe("20%");
    expect(formatValue(attr("number", { percent: true, decimals: 1 }), 0.12345)).toBe("12.3%");
    expect(val(attr("number"), "20%")).toBe(20);
  });
  it("reads ratings and ticks", () => {
    expect([val(attr("rating"), "4/5"), val(attr("rating"), "★★★☆☆"), val(attr("rating"), 5), val(attr("rating"), "0")]).toEqual([4, 3, 5, null]);
    fails(attr("rating"), "6"); fails(attr("rating"), 3.5);
    expect(["yes", "Y", "TRUE", 1, "x", "✓", "on"].map((v) => val(attr("checkbox"), v))).toEqual(Array(7).fill(true));
    expect(["No", "false", 0, "off"].map((v) => val(attr("checkbox"), v))).toEqual(Array(4).fill(false));
    fails(attr("checkbox"), "maybe");
  });
});

describe("dates", () => {
  it("stores days and moments", () => {
    const d = attr("date"), t = attr("timestamp");
    expect(val(d, "03/04/2026")).toBe("2026-04-03");
    expect(val(d, "next friday")).toBe("2027-01-01");
    expect(val(d, 46115)).toBe("2026-04-03");
    expect(val(d, "46115")).toBe("2026-04-03");
    expect(val(d, "2015")).toBe("2015-01-01");
    expect(val(d, "2026-07-01T23:30:00Z")).toBe("2026-07-02");
    expect(val(t, "2026-07-01")).toBe("2026-06-30T23:00:00.000Z");
    expect(val(t, 46115.5)).toBe("2026-04-03T11:00:00.000Z");
    expect(val(t, 1782950400000)).toBe("2026-07-02T00:00:00.000Z");
    expect(val(t, "3 Jul 2026 2pm", { ...ctx, tz: "America/New_York" })).toBe("2026-07-03T18:00:00.000Z");
    fails(d, "2026-02-30"); fails(d, "soon"); fails(d, 12);
    expect(formatValue(d, "2026-04-03")).toBe("3 Apr 2026");
    expect(formatValue(attr("date", { relative: true }), "2026-12-29", ctx)).toBe("In 3 days");
    expect(formatValue(t, "2026-07-01T13:05:00Z", ctx)).toBe("1 Jul 2026, 14:05");
  });
});

describe("names", () => {
  it.each([
    ["Jane Smith", "Jane", "Smith", "Jane Smith"], ["  jane   smith ", "jane", "smith", "jane smith"], ["Dr Jane van der Berg", "Jane", "van der Berg", "Dr Jane van der Berg"],
    ["Ludwig van Beethoven", "Ludwig", "van Beethoven", "Ludwig van Beethoven"], ["Van Morrison", "Van", "Morrison", "Van Morrison"], ["Smith, Jane", "Jane", "Smith", "Jane Smith"],
    ["Berg, Jane, PhD", "Jane", "Berg", "Jane Berg PhD"], ["Jane Berg, PhD", "Jane", "Berg", "Jane Berg, PhD"], ["Mary Jane Watson", "Mary Jane", "Watson", "Mary Jane Watson"],
    ["Madonna", "Madonna", "", "Madonna"], ["Mr Smith", "", "Smith", "Mr Smith"], ["Prof. Sir Tim Berners-Lee OBE", "Tim", "Berners-Lee", "Prof. Sir Tim Berners-Lee OBE"],
    ["Robert \"Bob\" Jones", "Robert", "Jones", "Robert \"Bob\" Jones"], ["Ana Silva (Acme)", "Ana", "Silva", "Ana Silva (Acme)"], ["Jack Ma", "Jack", "Ma", "Jack Ma"], ["Tom Hill MA", "Tom", "Hill", "Tom Hill MA"],
    ["Juan de la Cruz", "Juan", "de la Cruz", "Juan de la Cruz"], ["Mary St John", "Mary", "St John", "Mary St John"], ["Al Pacino", "Al", "Pacino", "Al Pacino"], ["jane.smith@acme.com", "Jane", "Smith", "Jane Smith"], ["Sammy Davis Jr.", "Sammy", "Davis", "Sammy Davis Jr."],
  ])("takes %s apart", (t, first, last, full) => expect(personName(t)).toEqual({ first, last, full }));
  it("keeps a stored name, and builds a full one from its parts", () => {
    const n = { first: "Jane", last: "Smith", full: "Dr Jane Smith" };
    expect(val(attr("name"), n)).toEqual(n);
    expect(val(attr("name"), { first: "Jane ", last: "Smith" })).toEqual({ first: "Jane", last: "Smith", full: "Jane Smith" });
    expect(val(attr("name"), { full: "Smith, Jane" })).toEqual({ first: "Jane", last: "Smith", full: "Jane Smith" });
  });
});

describe("phones", () => {
  it.each([
    ["07700 900123", "+447700900123"], ["020 7946 0958", "+442079460958"], ["+44 (0)20 7946 0958", "+442079460958"], ["0044 7700 900123", "+447700900123"], ["7700900123", "+447700900123"], ["447700900123", "+447700900123"],
    ["+4407700900123", "+447700900123"], ["(415) 555-2671", "+14155552671"], ["415-555-2671", "+14155552671"], ["+1 415 555 2671", "+14155552671"], ["1 (415) 555-2671", "+14155552671"], ["+33 6 12 34 56 78", "+33612345678"], ["Tel: 01865 270000", "+441865270000"], ["020 7946 0958 ext. 12", "+442079460958"], ["+353 (0)1 234 5678", "+35312345678"],
  ])("reads %s", (t, e) => expect(parsePhone(t)).toBe(e));
  it.each(["12345", "hello", "+44 20", "0800", "+999 123 4567", "+1 111 555 2671", "4155552671234567"])("refuses %s", (t) => expect(parsePhone(t)).toBeNull());
  it("uses another country when told", () => {
    expect(parsePhone("(415) 555 2671", "US")).toBe("+14155552671");
    expect(parsePhone("06 12 34 56 78", "FR")).toBe("+33612345678");
    expect(parsePhone("02 1234 5678", "IT")).toBe("+390212345678");
  });
  it("shows them spaced, and reads its own spacing back", () => {
    expect(formatPhone("+447700900123")).toBe("+44 7700 900123");
    expect(formatPhone("+442079460958")).toBe("+44 20 7946 0958");
    expect(formatPhone("+14155552671")).toBe("+1 415 555 2671");
    expect(formatPhone("+33612345678")).toBe("+33 6 12 34 56 78");
    for (const p of ["+447700900123", "+442079460958", "+14155552671", "+35312345678", "+971501234567", "+6591234567"]) expect(parsePhone(formatPhone(p))).toBe(p);
  });
});

describe("web and email", () => {
  it("finds the domain in anything", () => {
    for (const s of ["acme.co.uk", "https://www.Acme.co.uk/about?x=1", "http://acme.co.uk:8080", "jane@acme.co.uk", "//acme.co.uk/", "ACME.CO.UK."]) expect(parseDomain(s)).toBe("acme.co.uk");
    expect(parseDomain("www.gov.uk")).toBe("gov.uk");
    expect(parseDomain("www.com")).toBe("www.com");
    expect(parseDomain("shop.acme.com")).toBe("shop.acme.com");
    expect(parseDomain("münchen.de")).toBe("xn--mnchen-3ya.de");
    for (const s of ["acme", "not a site", "http://", "-a.com", "1.2.3.4", "a..com"]) expect(parseDomain(s)).toBeNull();
  });
  it("completes web addresses and refuses unsafe ones", () => {
    expect(parseUrl("acme.com/about")).toBe("https://acme.com/about");
    expect(parseUrl("HTTP://Acme.com/A?b=C#d")).toBe("http://acme.com/A?b=C#d");
    expect(parseUrl("https://acme.com/")).toBe("https://acme.com");
    expect(parseUrl("acme.com:8080/x")).toBe("https://acme.com:8080/x");
    for (const s of ["javascript:alert(1)", "ftp://acme.com", "hello", "acme .com", "https://user:pw@acme.com", "data:text/html,x", "https://acme.com/<b>"]) expect(parseUrl(s)).toBeNull();
    expect(val(attr("url", { enrich: "twitter" }), "@acme")).toBe("https://x.com/acme");
    expect(val(attr("url", { enrich: "linkedin" }), "in/jane-smith")).toBe("https://www.linkedin.com/in/jane-smith");
    expect(val(attr("url", { enrich: "instagram" }), "instagram.com/acme")).toBe("https://instagram.com/acme");
  });
  it("reads addresses with names, and lists of them", () => {
    expect(parseEmail("Jane Smith <Jane.Smith@Acme.COM>")).toEqual({ email: "jane.smith@acme.com", name: "Jane Smith" });
    expect(parseEmail("mailto:j@acme.com?subject=Hi")?.email).toBe("j@acme.com");
    expect(parseEmail("\"Smith, Jane\" <j@acme.com>;")?.name ?? parseEmail("\"Smith, Jane\" <j@acme.com>")?.name).toBe("Smith, Jane");
    for (const s of ["jane", "jane@", "@acme.com", "jane@acme", "a b@acme.com", "jane..s@acme.com", "jane@acme..com"]) expect(parseEmail(s)).toBeNull();
    const many = attr("email", {}, { multi: true });
    expect(val(many, "\"Smith, Jane\" <J@acme.com>, tom@acme.com; j@acme.com\nana@x.io")).toEqual(["j@acme.com", "tom@acme.com", "ana@x.io"]);
    expect(val(many, "a@x.io b@x.io")).toEqual(["a@x.io", "b@x.io"]);
    expect(val(attr("email"), "a@x.io, b@x.io")).toMatch(/takes one email address, and this has 2/);
  });
});

describe("places", () => {
  it.each([
    ["Shoreditch, London, UK", { line1: "Shoreditch", city: "London", country: "GB" }],
    ["London", { city: "London" }], ["London, England, United Kingdom", { city: "London", region: "England", country: "GB" }],
    ["10 High St, Shoreditch, London E1 6AN", { line1: "10 High St, Shoreditch", city: "London", postcode: "E1 6AN", country: "GB" }],
    ["San Francisco, CA", { city: "San Francisco", region: "CA", country: "US" }], ["Austin, Texas, United States", { city: "Austin", region: "Texas", country: "US" }],
    ["350 5th Ave, New York, NY 10118, USA", { line1: "350 5th Ave", city: "New York", region: "NY", postcode: "10118", country: "US" }],
    ["Paris, Île-de-France, France", { city: "Paris", region: "Île-de-France", country: "FR" }], ["Berlin, DE", { city: "Berlin", country: "DE" }], ["Germany", { country: "DE" }],
    ["12 Rue X, 75002 Paris, France", { line1: "12 Rue X", city: "Paris", postcode: "75002", country: "FR" }], ["Atlanta, Georgia", { city: "Atlanta", region: "Georgia", country: "US" }], ["Tbilisi, Georgia", { city: "Tbilisi", country: "GE" }],
    ["Guildford, Surrey", { city: "Guildford", region: "Surrey", country: "GB" }], ["New York", { city: "New York" }],
  ])("reads %s", (t, want) => expect(parseLocation(t)).toEqual(want));
  it("knows countries however they're written", () => {
    expect(["UK", "u.k.", "Great Britain", "USA", "the Netherlands", "Côte d'Ivoire", "Türkiye", "Deutschland", "gb"].map(countryCode)).toEqual(["GB", "GB", "GB", "US", "NL", "CI", "TR", "DE", "GB"]);
    expect(countryCode("Narnia")).toBeNull();
    expect(COUNTRIES).toHaveLength(243);   // all but the uninhabited territories
    expect(new Set(COUNTRIES.map((c) => c.code)).size).toBe(243);
    expect(flagOf("United Kingdom")).toBe("🇬🇧");
    expect(flagOf("")).toBe("");
  });
  it("tidies a stored place, and shows it", () => {
    expect(val(attr("location"), { city: " Leeds ", country: "uk", line1: "" })).toEqual({ city: "Leeds", country: "GB" });
    fails(attr("location"), { city: "Leeds", country: "Narnia" });
    expect(formatValue(attr("location"), { line1: "Shoreditch", city: "London", country: "GB" })).toBe("Shoreditch, London, United Kingdom");
  });
});

describe("options, people and records", () => {
  const stage = attr("status", { options: [{ id: "lead", title: "Lead", color: "grey" }, { id: "in-progress", title: "In progress", color: "blue" }, { id: "old", title: "Old", color: "red", archived: true }] }, { title: "Stage" });
  const cats = attr("select", { options: [{ id: "hf", title: "Health, fitness", color: "green" }, { id: "r", title: "Retail", color: "blue" }, { id: "m", title: "Média", color: "blue" }] }, { multi: true });
  it("finds options by title in any case, or by id", () => {
    expect([val(stage, "LEAD"), val(stage, "in  Progress"), val(stage, "In-Progress"), val(stage, "in-progress"), val(stage, "old")]).toEqual(["lead", "in-progress", "in-progress", "in-progress", "old"]);
    expect(val(stage, "Won")).toBe("! “Won” isn’t one of the options for Stage.");
    expect(val(stage, "Old")).toMatch(/archived/);
    expect(val(cats, "health, Fitness, retail; media")).toEqual(["hf", "r", "m"]);
    expect(splitMulti(cats, "New one, Retail")).toEqual(["New one", "Retail"]);
    expect(formatValue(cats, ["hf", "gone", "r"])).toBe("Health, fitness, Retail");
    expect(val(attr("select", cats.config), ["hf", "r"])).toMatch(/takes one option/);
  });
  it("finds teammates by name, address, or me", () => {
    const u = attr("user"), many = attr("user", {}, { multi: true });
    expect([val(u, "$me"), val(u, "me"), val(u, "u2"), val(u, "ana silva"), val(u, "ANA@foundrise.example"), val(u, "Daniel")]).toEqual(["u1", "u1", "u2", "u2", "u2", "u1"]);
    expect(val(u, "Ana")).toMatch(/More than one/);
    expect(val(u, "Zed")).toMatch(/Nobody/);
    expect(val(many, "Daniel, Ana Silva")).toEqual(["u1", "u2"]);
    expect(formatValue(many, ["u1", "zz"], ctx)).toBe("Daniel Chappell, Former member");
  });
  it("always stores links as a list, and finds records by name when it can", () => {
    const c: NormalizeCtx = { ...ctx, record: (id) => (id === "r1" ? { id: "r1", name: "Acme" } as never : undefined), findRecord: (t) => (t.toLowerCase() === "acme, inc" ? "r1" : null) };
    const r = attr("record", { objects: ["companies"] }), many = attr("record", {}, { multi: true });
    expect([val(r, "r1", c), val(r, ["r1", "r1"], c), val(many, "Acme, Inc", c)]).toEqual([["r1"], ["r1"], ["r1"]]);
    expect(val(r, "Nobody", c)).toMatch(/no record called/);
    expect(val(r, ["11111111-1111-4111-8111-111111111111", "r1"], c)).toMatch(/takes one record/);
    expect(formatValue(many, ["r1", "r2", "r3"], c)).toBe("Acme +2");
    expect(formatValue(many, ["r2", "r3"], c)).toBe("2 records");
  });
  it("won't edit what Kanbo works out", () => { for (const t of ["formula", "interaction", "strength"] as AttrType[]) fails(attr(t), "x"); });
});

describe("round trips", () => {
  it("leaves every stored value as it is, and reads back what it shows", () => {
    const opts = { options: [{ id: "x", title: "Ex", color: "grey" as const }, { id: "y", title: "Why", color: "blue" as const }] };
    const cases: [Attribute, Value][] = [
      [attr("text"), "Hello, world"], [attr("number"), 1234.5], [attr("number", { percent: true }), 0.125], [attr("currency", { currency: "GBP" }), -1200.5], [attr("checkbox"), false], [attr("date"), "2026-04-03"],
      [attr("rating"), 3], [attr("select", opts, { multi: true }), ["y", "x"]], [attr("status", opts), "x"], [attr("name"), { first: "Jane", last: "van Dyke", full: "Jane van Dyke" }],
      [attr("email", {}, { multi: true }), ["a@b.co", "c@d.co"]], [attr("phone", {}, { multi: true }), ["+447700900123", "+14155552671"]], [attr("domain"), "acme.com"],
      [attr("url"), "https://acme.com/x"], [attr("location"), { city: "Paris", region: "Île-de-France", country: "FR" }], [attr("user"), "u2"],
    ];
    for (const [a, v] of cases) {
      expect(val(a, v), a.type).toEqual(v);
      expect(val(a, formatValue(a, v, ctx)), `${a.type} from words`).toEqual(v);
    }
  });
});

describe("words for values", () => {
  it("shows money and numbers", () => {
    expect(formatMoney(1200, "GBP")).toBe("£1,200");
    expect(formatMoney(1200.5, "GBP")).toBe("£1,200.50");
    expect(formatMoney(1200.5, "GBP", "symbol", 0)).toBe("£1,201");
    expect(formatMoney(-0.001, "GBP")).toBe("£0");
    expect(formatMoney(5, "USD")).toBe("US$5");
    expect(formatMoney(5, "USD", "narrow")).toBe("$5");
    expect(formatMoney(1200, "GBP", "code")).toBe("GBP 1,200");
    expect(formatMoney(5, "NOPE")).toBe("5");
    expect(formatNumber(1234567.891)).toBe("1,234,567.89");
    expect(formatNumber(1234, { grouping: false })).toBe("1234");
    expect(formatNumber(2, { decimals: 2 })).toBe("2.00");
    expect(formatNumber(-0.00001)).toBe("0");
    expect(formatValue(attr("strength"), 4)).toBe("Strong");
    expect(currencyLabel("gbp")).toBe("British Pound (GBP, £)");
  });
  it("makes slugs", () => {
    expect(slugify("Deal value (£)")).toBe("deal_value");
    expect(slugify("Café & Bar's", [])).toBe("cafe_and_bars");
    expect(slugify("Name", ["name", "name_2"])).toBe("name_3");
    expect(slugify("2nd email")).toBe("n_2nd_email");
    expect(slugify("日本")).toBe("field");
  });
});

describe("order", () => {
  it("sorts text as people do", () => {
    const words = ["item 10", "Éclair", "item 9", "eclairs", "Zoë", "apple", "item 09b", "Ångström"];
    expect([...words].sort((a, b) => (sortText(a) < sortText(b) ? -1 : 1))).toEqual(["Ångström", "apple", "Éclair", "eclairs", "item 9", "item 09b", "item 10", "Zoë"]);
    expect(fold("Straße Łódź")).toBe("strasse lodz");
  });
  it("puts options in their own order and empties last", () => {
    const s = attr("status", { options: [{ id: "b", title: "B", color: "grey" }, { id: "a", title: "A", color: "grey" }] });
    expect(["a", null, "b"].sort((x, y) => compareValues(s, x, y))).toEqual(["b", "a", null]);
    expect(compareValues(attr("timestamp"), "2026-07-01T10:00:00+02:00", "2026-07-01T09:00:00Z")).toBe(-1);
    expect(compareValues(attr("name"), { first: "Ana", last: "Z", full: "Dr Ana Z" }, { first: "Bo", last: "A", full: "Bo A" })).toBe(-1);
    expect(compareValues(attr("checkbox"), null, false)).toBe(0);
  });
});

describe("the way people really type it", () => {
  it("days in short", () => {
    const now = ctx.now, say = (t: string, loose = false) => { const w = readWhen(t, now, "Europe/London", loose); return w?.date ?? w?.at ?? null; };
    for (const [typed, day] of [
      ["next fri", "2027-01-01"], ["12/3", "2027-03-12"], ["12.3", "2027-03-12"], ["12-3", "2027-03-12"], ["2w", "2027-01-09"], ["2 weeks", "2027-01-09"], ["+3d", "2026-12-29"], ["fortnight", "2027-01-09"], ["tom", "2026-12-27"],
      ["28th", "2026-12-28"], ["the 3rd", "2027-01-03"], ["31st", "2026-12-31"], ["jan", "2027-01-01"], ["mid jan", "2027-01-15"], ["end of jan", "2027-01-31"], ["q1", "2027-01-01"], ["end of q1", "2027-03-31"], ["friday week", "2027-01-08"], ["a week on friday", "2027-01-08"], ["two weeks today", "2027-01-09"], ["boxing day", "2026-12-26"], ["new year’s day", "2027-01-01"],
    ]) expect([typed, say(typed)]).toEqual([typed, day]);
    expect(say("28th 3pm")).toBe("2026-12-28T15:00:00.000Z");
    // a bare number is a day only in a date field
    expect(say("28")).toBeNull(); expect(say("28", true)).toBe("2026-12-28");
    for (const t of ["31 feb", "30/2", "13.13", "lorem", "a", "32nd", "call jane"]) expect([t, say(t, true)]).toEqual([t, null]);
  });
  it("a shared profile link is the profile; a plain one is left alone", () => {
    const at = (enrich: AttrConfig["enrich"], t: string) => val(attr("url", { enrich }), t);
    expect(at("linkedin", "https://uk.linkedin.com/in/jane-smith/?utm_source=share&utm_medium=ios")).toBe("https://www.linkedin.com/in/jane-smith");
    expect(at("linkedin", "https://www.linkedin.com/company/acme/about/")).toBe("https://www.linkedin.com/company/acme");
    expect(at("twitter", "https://twitter.com/acme?s=20")).toBe("https://twitter.com/acme");
    expect(at("linkedin", "https://linkedin.com.evil.example/in/jane?x=1")).toBe("https://linkedin.com.evil.example/in/jane?x=1");
    expect(at("facebook", "https://www.facebook.com/profile.php?id=42")).toBe("https://www.facebook.com/profile.php?id=42");
    for (const u of ["https://linkedin.com/in/jane", "https://www.linkedin.com/in/jane", "https://x.com/acme"]) expect(at(u.includes("x.com") ? "twitter" : "linkedin", u)).toBe(u);
    expect(val(attr("url"), "https://acme.com/page?ref=1")).toBe("https://acme.com/page?ref=1");
  });
  it("phones with a label, and a mobile that's a digit short", () => {
    expect(val(attr("phone"), "mob 07700 900123")).toBe("+447700900123");
    fails(attr("phone"), "07700 900 12");
    expect([formatPhone("+35312345678"), formatPhone("+447700900123")]).toEqual(["+353 1 234 5678", "+44 7700 900123"]);
  });
  it("places in small letters, and a country without its comma", () => {
    expect(parseLocation("bristol")).toEqual({ city: "Bristol" });
    expect(parseLocation("newcastle upon tyne")).toEqual({ city: "Newcastle upon Tyne" });
    expect(parseLocation("Bristol UK")).toEqual({ city: "Bristol", country: "GB" });
    expect(parseLocation("leeds uk")).toEqual({ city: "Leeds", country: "GB" });
  });
});

describe("a view's own number and date style", () => {
  const say = (a: Attribute, f: ColumnFormat, v: Value) => formatValue(withFormat(a, f), v, { now: new Date("2026-12-26T12:00:00Z"), tz: "Europe/London", currency: "GBP" });
  it("changes how a value reads and nothing else", () => {
    const n = attr("number", { decimals: 2 }), m = attr("currency", { currency: "GBP" }), d = attr("date"), t = attr("timestamp");
    expect([say(n, {}, 1234.5), say(n, { decimals: 0 }, 1234.5), say(n, { grouping: false }, 1234.5), say(n, { percent: true, decimals: 1 }, 0.256)]).toEqual(["1,234.50", "1,235", "1234.50", "25.6%"]);
    expect(say(n, { compact: true, decimals: 1 }, 1_260_000)).toMatch(/^1\.3M$/i);
    expect([say(m, { compact: true }, 12_000), say(m, { compact: true }, 950), say(m, { compact: true }, -1500), say(m, { display: "code", decimals: 2 }, 5)].map((x) => x.toUpperCase())).toEqual(["£12K", "£950", "-£1.5K", "GBP 5.00"]);
    expect(say(m, { compact: true, decimals: 0 }, 12_500).toUpperCase()).toBe("£12.5K");
    expect([say(d, { date: "short" }, "2026-04-03"), say(d, { date: "long" }, "2026-04-03"), say(d, { date: "iso" }, "2026-04-03"), say(d, { relative: true }, "2026-12-25")]).toEqual(["03/04/2026", "3 April 2026", "2026-04-03", "Yesterday"]);
    expect([say(t, { date: "iso" }, "2026-07-01T23:30:00Z"), say(t, {}, "2026-07-01T23:30:00Z")]).toEqual(["2026-07-02, 00:30", "2 Jul 2026, 00:30"]);
    expect(n.config).toEqual({ decimals: 2 });
  });
  it("leaves alone what it says nothing about", () => {
    const text = attr("text"), n = attr("number");
    expect([withFormat(text, { compact: true, date: "iso" }), withFormat(n, { date: "iso" }), withFormat(n, null)]).toEqual([text, n, n]);
    expect(withFormat(n, { date: "iso" })).toBe(n);
  });
});
