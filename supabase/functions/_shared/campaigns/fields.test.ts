// Merge fields: what a person's details may do to an email (be words in it, and nothing else), and what's said about a field that won't work.
import { describe, expect, it } from "vitest";
import { allFields, asHtml, asText, cut, emptyField, fieldTrouble, fillField, fromHtml, leftOpen, meantField, mergeHtml, mergeInHtml, mergeText, oneLine, pieces, scopeOf } from "./fields";
import type { ContactField, Person } from "./types";

const FIELDS: ContactField[] = [{ key: "city", label: "City", type: "text" }, { key: "visits", label: "Visits this year", type: "number" }, { key: "joined", label: "Joined on", type: "date" }, { key: "member", label: "Member", type: "checkbox" }];
const NOW = { now: new Date("2026-12-29T10:00:00Z"), timeZone: "Europe/London" }, person = (x: Partial<Person> = {}): Person => ({ email: "ada@acme.example", firstName: "Ada", lastName: "Lovelace", attrs: {}, ...x });
const say = (field: string, p: Person) => fillField(field, scopeOf(p, NOW));

describe("finding fields", () => {
  const found = (s: string) => pieces(s).filter((p) => p.field !== null).map((p) => p.field);
  it("reads one however it's spaced, and leaves the words round it as they are", () => {
    expect(pieces("Hi {{ first_name |  there }}, you")).toEqual([{ field: null, text: "Hi ", at: 0 }, { field: "{{first_name|there}}", text: "{{ first_name |  there }}", at: 3 }, { field: null, text: ", you", at: 28 }]);
    expect(found("{{city}}{{city}}")).toEqual(["{{city}}", "{{city}}"]);
    expect(found("{{joined | date:long | default:\"soon\"}}")).toEqual(["{{joined|date:long | default:\"soon\"}}"]);
  });
  it.each(["{{{first_name}}}", "{{{{first_name}}}}", "{{}}", "{{  |x}}", "{{first_name}", "{first_name}}", "{{first\n{name}}", `{{${"x".repeat(501)}}}`])("%s isn't one", (s) => { expect(found(s)).toEqual([]); expect(pieces(s).map((p) => p.text).join("")).toBe(s); });
  it("a page of nothing after two braces costs no more than its length", () => {
    const from = performance.now();
    for (const s of ["{{".repeat(200_000), `{{${" ".repeat(400_000)}`, "{{a|".repeat(100_000), "{{ first_name ".repeat(40_000)]) { pieces(s); fieldTrouble(s, FIELDS); mergeText(s, (f) => f); }
    expect(performance.now() - from).toBeLessThan(3_000);
  });
});

describe("what a person's details say", () => {
  it("their name, or the words for when there isn't one", () => {
    expect(say("{{first_name|there}}", person())).toEqual({ text: "Ada", missing: false });
    for (const firstName of ["", "   ", "\u200b\u2060", null as never, undefined as never]) expect(say("{{first_name|there}}", person({ firstName }))).toEqual({ text: "there", missing: false });
    expect(say("{{first_name}}", person({ firstName: "" }))).toEqual({ text: "", missing: true });
    expect(say("{{first_name|}}", person({ firstName: "" }))).toEqual({ text: "", missing: true });
  });
  it("days, numbers and money the way people say them", () => {
    const p = person({ attrs: { joined: "2026-10-03", visits: 12500, member: true, city: "Leeds" } });
    expect([say("{{joined}}", p).text, say("{{joined|date}}", p).text, say("{{visits}}", p).text, say("{{visits|number:2}}", p).text, say("{{visits|currency:GBP}}", p).text, say("{{city|upper}}", p).text, say("{{member}}", p).text]).toEqual(["3 Oct 2026", "3 Oct 2026", "12500", "12,500.00", "£12,500", "LEEDS", "Yes"]);
    expect(say("{{city|your town}}", person()).text).toBe("your town");
    expect(say('{{joined|date:long|default:"soon"}}', person()).text).toBe("soon");
  });
  it("only that person's own: not another field through theirs, nor anything every object has", () => {
    expect(say("{{city|x}}", person({ attrs: { city: "{{email}}" } })).text).toBe("{{email}}");       // (words: nothing reads them again)
    for (const f of ["{{constructor}}", "{{__proto__}}", "{{toString}}", "{{attrs.city}}", "{{first_name.length}}"]) expect(say(f, person({ attrs: { city: "Leeds" } })).text.replace(/[23]/, ""), f).toBe("");
  });
  it.each([
    ["Ada\r\nBcc: eve@evil.example", "Ada Bcc: eve@evil.example"], ["Ada\u2028Lovelace", "Ada Lovelace"], ["\u202eadA\u202c", "adA"], ["A\u200bd\u0000a", "Ada"], ["  Ada   L  ", "Ada L"],
    ["Win £500 at www.evil.example", "there"], ["https://evil.example/x", "there"], ["evil.example/win", "there"], ["J.R.", "J.R."], ["St. John", "St. John"], ["x".repeat(900), "x".repeat(500)], [`${"x".repeat(499)}👋`, "x".repeat(499)],
  ])("a name like %j comes out as %j: one line, nothing that hides, and never an advert", (firstName, words) => { expect(say("{{first_name|there}}", person({ firstName })).text).toBe(words); });
  it("with nobody chosen, the words for when it's empty, or its name in brackets", () => {
    expect([emptyField("{{first_name|there}}", FIELDS), emptyField("{{visits}}", FIELDS), emptyField("{{nothing_known}}", FIELDS)]).toEqual(["there", "[Visits this year]", "[nothing_known]"]);
  });
});

describe("putting words where they go", () => {
  it("in HTML a name can't be a tag, end a quote, or be a field of Amazon's", () => {
    expect(asHtml(`"><img src=x onerror='1'>{{k}}&`)).toBe("&quot;&gt;&lt;img src=x onerror=&#39;1&#39;&gt;&#123;&#123;k&#125;&#125;&amp;");
    expect(asHtml("&lt;b&gt;")).toBe("&amp;lt;b&amp;gt;");
  });
  it("in a subject and plain text two braces are always parted", () => { for (const s of ["{{k}}", "{{{k}}}", "}}}}", "{ {{", "a{{"]) expect(asText(s)).not.toMatch(/\{\{|\}\}/); expect(asText("a {b} c")).toBe("a {b} c"); });
  it("a brace beside a field doesn't make three", () => {
    const f = () => "{{t0}}";
    for (const s of ["{{{city}} x", "{ {{city}}}", "}{{city}}{", "{{city}}{{city}}", "{{city}}}}", "{{{{city}}}}", "}}{{city}}{{", "{{{city}}}"]) expect(mergeText(s, f).replace(/\{\{t0\}\}/g, "~"), s).not.toMatch(/\{\{|\}\}|\{~|~\}/);
    expect(mergeText("}{{city}}{ {a}", f)).toBe("}{{t0}}{ {a}");
  });
  it("words that are HTML already stay as they are, and a field in them is read as it was meant", () => {
    const seen: string[] = [];
    expect(mergeInHtml("Oak &amp; Ash {{first_name|O&#39;Brien &amp; co}} {", (f) => { seen.push(f); return "~"; })).toBe("Oak &amp; Ash ~ &#123;");
    expect(seen).toEqual(["{{first_name|O'Brien & co}}"]);
    expect(fromHtml("{{city|&#123;x&#125;}}")).toBe("{{city|x}}");
    expect(mergeHtml("Oak & <Ash> {{city}}", () => "~")).toBe("Oak &amp; &lt;Ash&gt; ~");
  });
  it("a subject is one line", () => { expect(oneLine(" New\r\n\ttimetable\u0000 \u200b here ")).toBe("New timetable here"); expect(cut("x".repeat(80), 10)).toBe("xxxxxxxxx…"); });
});

describe("what's wrong with a field", () => {
  const all = (s: string, o = {}) => fieldTrouble(s, FIELDS, o).map((t) => `${t.kind}: ${t.say()}`);
  it("nothing, when it's one of theirs with words for when it's empty (everybody has an email)", () => { expect(all("Hi {{first_name|there}}, {{city|your town}} {{email}} {{joined|date:long|default:\"soon\"}} 50% off% {Jerry} [1] {a} {1} $5 {}")).toEqual([]); });
  it.each([
    ["{{first_name}}", "blank: “First name” leaves a gap for anybody who hasn’t got one. Press it, and say what to write instead."],
    ["{{city|upper}}", "blank: “City” leaves a gap for anybody who hasn’t got one. Press it, and say what to write instead."],
    ["{{firstname|x}}", "unknown: “{{firstname|x}}” isn’t one of your fields. Take it out, and choose “First name” from the menu."], ["{{Visits this year}}", "unknown: “{{Visits this year}}” isn’t one of your fields. Take it out, and choose “Visits this year” from the menu."],
    ["{{shoe_size|x}}", "unknown: “{{shoe_size|x}}” isn’t one of your fields. Take it out, or choose one from the menu."], ["{{now}}", "unknown: “{{now}}” isn’t one of your fields. Write the year itself."], ["{{sender.first_name|x}}", "unknown: “{{sender.first_name|x}}” isn’t one of your fields. Take it out, or choose one from the menu."],
    ["*|FNAME|*", "foreign: “*|FNAME|*” is how another tool writes a field, and people would see it just like that. Take it out, and choose “First name” from the menu."], ["%%city%%", "foreign: “%%city%%” is how another tool writes a field, and people would see it just like that. Take it out, and choose “City” from the menu."],
    ["{city}", "foreign: “{city}” is how another tool writes a field, and people would see it just like that. Take it out, and choose “City” from the menu."], ["{$name}", "foreign: “{$name}” is how another tool writes a field, and people would see it just like that. Take it out, and choose “First name” from the menu."],
    ["*|CURRENT_YEAR|*", "foreign: “*|CURRENT_YEAR|*” is how another tool writes a field, and people would see it just like that. Write the year itself."], ["{{{first_name}}}", "foreign: “{{{first_name}}}” is how another tool writes a field, and people would see it just like that. Take it out, and choose “First name” from the menu."],
    ["{% if vip %}Hi{% else %}Yo{% endif %}", "logic: “{% if vip %}” is how another tool decides who sees what, and nothing here does that. Keep the words that suit everybody, and take the rest of it out."],
    ["{{#if city}}Hi{{/if}}", "logic: “{{#if city}}” is how another tool decides who sees what, and nothing here does that. Keep the words that suit everybody, and take the rest of it out."],
    ["Hi {{first_name", "braces: There’s a field that isn’t finished by “Hi {{first_name”. Take it out, and choose it from the menu again."], ["Hi {{{city}}", "braces: There are three braces by “Hi {{{city}}”. A field has two on each side, as in {{first_name|there}}."], ["Hi {{city|x}}}", "braces: There are three braces by “Hi {{city|x}}}”. A field has two on each side, as in {{first_name|there}}."],
  ])("%s", (s, words) => { expect(all(s)).toEqual([words]); });
  it.each(["{{first_name}}", "{{ contact.first_name }}", "%FNAME%", "[[first_name]]", "<%first_name%>", "${first_name}", "{first_name}"])("whoever typed %s as code is told what to type", (s) => { expect(all(s, { code: true })[0]).toMatch(/\{\{first_name\|there\}\}/); });
  it("in HTML it's read as people see it", () => { expect(all("&lt;%first_name%&gt; Oak &amp; Ash", { html: true, code: true })).toEqual(["foreign: “<%first_name%>” is how another tool writes a field, and people would see it just like that. Write {{first_name|there}} instead."]); });
  it("knows whose name it is", () => {
    expect(["FNAME", "First Name", "contact.firstName", "$first", "customer.last_name", "Email Address", "visits this year", "data.city"].map((x) => meantField(x, FIELDS))).toEqual(["first_name", "first_name", "first_name", "first_name", "last_name", "email", "visits", "city"]);
    expect(["sender.first_name", "company.name", "constructor", "toString", "", "nickname"].map((x) => meantField(x, FIELDS))).toEqual([null, null, null, null, null, null]);
  });
  it("a workspace's own field can't take the place of a name", () => { expect(allFields([{ key: "email", label: "Mine", type: "text" }, ...FIELDS]).map((f) => f.label)).toEqual(["First name", "Last name", "Email", "City", "Visits this year", "Joined on", "Member"]); });
});

describe("spaces still to be filled in", () => {
  it.each([["Hi [Name],", "“[Name]”", /choose “First name” from the menu/], ["Hi [First name],", "“[First name]”", /choose “First name”/], ["In [city] on [insert date]", "“[city]”", /choose “City”/], ["Doors at [time]", "“[time]”", /Write what goes there/], ["Go to [your website here]", "“[your website here]”", /Write what goes there/], ["[Link goes here]", "“[Link goes here]”", /Write what/]] as [string, string, RegExp][])("%s", (s, what, then) => { const said = leftOpen(s, FIELDS); expect(said).toContain(what); expect(said).toMatch(then); });
  it.each(["See [1] and [sic]", "[Applause]", "Nothing here", "An array[0]", "[Dated]", "[Names have been changed]"])("%s is only words", (s) => { expect(leftOpen(s, FIELDS)).toBeNull(); });
  it("says what to type to whoever types", () => { expect(leftOpen("Hi [name]", FIELDS, true)).toContain("write {{first_name|there}}."); });
});
