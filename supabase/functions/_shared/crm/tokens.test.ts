import { describe, expect, it } from "vitest";
import type { AttrConfig, Attribute, AttrType, CrmObject, CrmRecord } from "./types.ts";
import { listTokens, renderTokens, renderTokensHtml, senderVars, wholeToken, type TokenCtx } from "./tokens.ts";

const A = (objectId: string, slug: string, type: AttrType, config: AttrConfig = {}, multi = false): Attribute => ({ id: `${objectId}.${slug}`, workspaceId: "w", objectId, listId: null, slug, title: slug, description: "", type, config, multi, required: false, unique: false, system: false, archived: false, position: 0, defaultValue: null } as Attribute);
const attrs = [A("people", "name", "name"), A("people", "email_addresses", "email", {}, true), A("people", "company", "record", { objects: ["companies"] }), A("people", "owner", "user"), A("people", "plan", "select", { options: [{ id: "p1", title: "Gold", color: "teal" }] }), A("companies", "name", "text"), A("companies", "worth", "currency", { currency: "GBP" })];
const rec = (id: string, objectId: string, name: string, values: Record<string, unknown>) => ({ id, workspaceId: "w", objectId, name, values, comms: null, logoUrl: null, createdAt: "2026-12-01T10:00:00Z", createdBy: null, createdSource: "person", updatedAt: "2026-12-01T10:00:00Z" } as CrmRecord);
const jane = rec("j", "people", "Jane Doe", { "people.name": { first: "Jane", last: "Doe", full: "Jane Doe" }, "people.email_addresses": ["jane@acme.com", "j@home.io"], "people.company": ["c"], "people.owner": "u1", "people.plan": "p1" });
const blank = rec("b", "people", "", {});
const acme = rec("c", "companies", "Acme", { "companies.name": "Acme", "companies.worth": 1200 });
const ctx: TokenCtx = { attrs: new Map(attrs.map((a) => [a.id, a])), objects: new Map([["people", { id: "people", slug: "people" } as CrmObject]]), record: (id) => [jane, blank, acme].find((r) => r.id === id), me: null, now: new Date("2026-12-28T09:00:00Z"), tz: "Europe/London", currency: "GBP", memberName: (id) => (id === "u1" ? "Ann Test" : undefined), members: [{ id: "u1", name: "Ann Test", email: "ann@studio.test" }] };
const fill = (text: string, record = jane, fallbacks?: Record<string, string>) => renderTokens(text, { ctx, row: { record, entry: null }, vars: senderVars({ name: "Bob Hill", email: "bob@studio.test" }) }, { fallbacks });

describe("tokens in text", () => {
  it("reads the record, its company, its owner and the sender", () => {
    expect(fill("Hi {{first_name}}, {{ company.name }} is worth {{company.worth}} on {{plan}}. {{owner.first_name}} <{{owner.email}}>, {{sender.first_name}}")).toEqual({ text: "Hi Jane, Acme is worth £1,200 on Gold. Ann <ann@studio.test>, Bob", missing: [] });
    expect(fill("{{email}} {{name.last}} {{url}}").text).toBe("jane@acme.com Doe /crm/o/people/j");
  });
  it("uses a fallback for what's missing, and lists each gap once", () => {
    expect(fill("Hi {{first_name|there}} from {{company.name|your team}}", blank)).toEqual({ text: "Hi there from your team", missing: [] });
    expect(fill("{{first_name}} {{first_name}} {{company.name}}", blank)).toEqual({ text: "  ", missing: ["first_name", "company.name"] });
    expect(fill("{{first_name}}", blank, { first_name: "friend" })).toEqual({ text: "friend", missing: [] });
    expect(fill("{{first_name|}}!", blank)).toEqual({ text: "!", missing: [] });
  });
  it("can't be used to reach anything that isn't a value, and doesn't fill what it has filled", () => {
    expect(fill("{{constructor}}{{__proto__}}{{sender.constructor.name}}").missing).toEqual(["constructor", "__proto__", "sender.constructor.name"]);
    const sly = rec("s", "people", "x", { "people.name": { first: "{{sender.email}}", last: "", full: "x" } });
    expect(fill("{{first_name}}", sly).text).toBe("{{sender.email}}");
    expect(fill("$& $1 {{first_name}} {not a token}").text).toBe("$& $1 Jane {not a token}");
  });
  it("fills an email's HTML with values as words, never as tags or links of their own", () => {
    const at = (record: CrmRecord) => ({ ctx, row: { record, entry: null }, vars: senderVars({ name: "Bob & Co", email: "bob@studio.test" }) });
    expect(renderTokensHtml('<p>Hi <b>{{first_name|there}}</b>, {{sender.name}}</p><p><a href="https://studio.test/?who={{full_name}}&amp;x=1">you</a> {{ email | upper }}</p>', at(jane)))
      .toEqual({ html: '<p>Hi <b>Jane</b>, Bob &amp; Co</p><p><a href="https://studio.test/?who=Jane%20Doe&amp;x=1">you</a> JANE@ACME.COM</p>', missing: [] });
    const sly = rec("s", "people", "x", { "people.name": { first: '<img src=x onerror=alert(1)>"', last: "javascript:alert(1)", full: "a\nb" } });
    expect(renderTokensHtml('<p>{{first_name}} {{full_name}} <a href="{{name.last}}">go</a> <a href="https://a.com/{{first_name}}">two</a></p>', at(sly)).html)
      .toBe('<p>&lt;img src=x onerror=alert(1)&gt;&quot; a<br>b go <a href="https://a.com/%3Cimg%20src%3Dx%20onerror%3Dalert(1)%3E%22">two</a></p>');
    expect(renderTokensHtml('<p>{{first_name | default:"you"}} {{company.name}}<a href="{{url}}">x</a></p>', at(blank))).toEqual({ html: "<p>you x</p>", missing: ["company.name"] });
  });
  it("finds the tokens in a text", () => {
    expect(listTokens("a {{b.c|d}} {{ e }}")).toEqual([{ path: "b.c", fallback: "d" }, { path: "e", fallback: null }]);
    expect(wholeToken(" {{trigger.record}} ")).toEqual({ path: "trigger.record", fallback: null });
    expect(wholeToken("{{a}}{{b}}")).toBeNull();
  });
});
