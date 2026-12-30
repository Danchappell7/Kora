/* ============================================================
   KANBO CRM — Campaigns: rules about people. What can be asked of each
   kind of field, whether a rule is finished, how it reads in words, and
   (for the demo) who it matches. 0063's mkt_where means the same:
   src/crm/data/campaigns.pglite.test.ts asks both the same questions.
   Pure.
   ============================================================ */
import { addDays, formatDay, localDay, validDay } from "../crm/time.ts";
import { fold } from "../crm/values.ts";
import type { Audience, AudiencePick, CampaignRow, ContactField, ContactRow, FieldType, Picked, Rule, RuleOp, Rules } from "./types.ts";

export type RuleField = { key: string; label: string; type: FieldType | "days" | "campaign"; group: "about" | "did" };
export type RuleValue = "text" | "number" | "date" | "days" | "yesno" | "campaign" | null;
export interface RuleChoice { op: RuleOp; label: string; /** what goes after it */ value: RuleValue }
/** Days are London's: the database counts them there too. */
export const ZONE = "Europe/London";
export const MOST_RULES = 20;

const ABOUT: RuleField[] = [{ key: "email", label: "Email", type: "text", group: "about" }, { key: "first_name", label: "First name", type: "text", group: "about" }, { key: "last_name", label: "Last name", type: "text", group: "about" }];
const DID: RuleField[] = [{ key: "$opened", label: "Opened anything", type: "days", group: "did" }, { key: "$clicked", label: "Clicked anything", type: "days", group: "did" }, { key: "$campaign", label: "One campaign", type: "campaign", group: "did" }, { key: "$added", label: "Added to Kanbo", type: "days", group: "did" }];
/** Everything a rule can be about: email, names and the workspace's own fields, then what they've done ($opened, $clicked, $campaign, $added). */
export function ruleFields(fields: ContactField[]): RuleField[] {
  return [...ABOUT, ...fields.filter((f) => !ABOUT.some((a) => a.key === f.key)).map((f): RuleField => ({ key: f.key, label: f.label, type: f.type, group: "about" })), ...DID];
}

const EMPTY: RuleChoice[] = [{ op: "empty", label: "is empty", value: null }, { op: "not_empty", label: "isn’t empty", value: null }];
const OPS: Record<RuleField["type"], RuleChoice[]> = {
  text: [{ op: "contains", label: "contains", value: "text" }, { op: "not_contains", label: "doesn’t contain", value: "text" }, { op: "is", label: "is", value: "text" }, { op: "is_not", label: "isn’t", value: "text" }, ...EMPTY],
  number: [{ op: "is", label: "is", value: "number" }, { op: "gte", label: "is at least", value: "number" }, { op: "lte", label: "is at most", value: "number" }, ...EMPTY],
  date: [{ op: "within", label: "in the last", value: "days" }, { op: "not_within", label: "not in the last", value: "days" }, { op: "next", label: "in the next", value: "days" }, { op: "is", label: "on", value: "date" }, { op: "gte", label: "on or after", value: "date" }, { op: "lte", label: "on or before", value: "date" }, ...EMPTY],
  checkbox: [{ op: "is", label: "is", value: "yesno" }],
  days: [{ op: "within", label: "in the last", value: "days" }, { op: "not_within", label: "not in the last", value: "days" }],
  campaign: [{ op: "got", label: "got", value: "campaign" }, { op: "not_got", label: "didn’t get", value: "campaign" }, { op: "opened", label: "opened", value: "campaign" }, { op: "not_opened", label: "got, didn’t open", value: "campaign" }, { op: "clicked", label: "clicked in", value: "campaign" }, { op: "not_clicked", label: "got, didn’t click in", value: "campaign" }],
};
export function opsFor(type: RuleField["type"]): RuleChoice[] { return OPS[type] ?? []; }

const DAYS = /^[1-9]\d{0,2}$/, NUMBER = /^-?\d{1,15}(\.\d{1,6})?$/, CAMPAIGN = /^[1-9]\d{0,8}$/;
const fieldOf = (key: string, fields: ContactField[]) => ruleFields(fields).find((f) => f.key === key);
/** Is there a value there, of the kind that comparison takes? */
function wrongValue(kind: RuleValue, v: string): string | null {
  switch (kind) {
    case null: return null;
    case "text": return !v.trim() ? "Say what to look for." : v.length > 200 ? "That’s too long to look for. Use 200 letters or fewer." : null;
    case "number": return NUMBER.test(v) ? null : "Write a number.";
    case "date": return validDay(v) ? null : "Choose a day.";
    case "days": return DAYS.test(v) ? null : "Write how many days, from 1 to 999.";
    case "yesno": return v === "true" || v === "false" ? null : "Choose yes or no.";
    case "campaign": return CAMPAIGN.test(v) ? null : "Choose a campaign.";
  }
}
const GONE = "This rule is about something that isn’t here any more. Choose another field, or take the rule out.";
/** Why it can't be used yet, in words; null when it's fine. */
export function ruleProblem(r: Rule, fields: ContactField[]): string | null {
  if (!r || typeof r.field !== "string" || !r.field) return "Choose what the rule is about.";
  const f = fieldOf(r.field, fields);
  if (!f) return GONE;
  const o = OPS[f.type].find((x) => x.op === r.op);
  return o ? wrongValue(o.value, typeof r.value === "string" ? r.value : "") : "Choose how to compare it.";
}
export function rulesProblem(r: Rules, fields: ContactField[]): string | null {
  if (!r || !Array.isArray(r.items) || (r.join !== "and" && r.join !== "or")) return "Those rules can’t be read. Make them again.";
  if (!r.items.length) return "Add a rule. For everybody, choose “Everyone” instead.";
  if (r.items.length > MOST_RULES) return `That’s ${r.items.length} rules, and ${MOST_RULES} is the most. Take some out.`;
  for (const x of r.items) { const p = ruleProblem(x, fields); if (p) return p; }
  return null;
}
export function pickProblem(p: AudiencePick, known: { fields: ContactField[]; audiences: Pick<Audience, "id">[] }): string | null {
  if (!Array.isArray(p?.include) || !p.include.length) return "Choose who gets it.";
  for (const x of [...p.include, ...(Array.isArray(p.exclude) ? p.exclude : [])]) {
    if (x && "everyone" in x && x.everyone === true) continue;
    if (x && "rules" in x) { const wrong = rulesProblem(x.rules, known.fields); if (wrong) return wrong; continue; }
    if (!x || !("audience" in x) || typeof x.audience !== "number") return "Choose again who gets it: one of the choices can’t be read.";
    if (!known.audiences.some((a) => a.id === x.audience)) return "One of the audiences you chose isn’t here any more. Take it off, or choose another.";
  }
  return null;
}

const lastDays = (n: string) => (n === "1" ? "the last day" : `the last ${n} days`);
/** "First name is Ada", "Clicked something in the last 90 days" */
export function ruleWords(r: Rule, known: { fields: ContactField[]; campaigns?: Pick<CampaignRow, "id" | "name">[] }): string {
  const f = fieldOf(r?.field ?? "", known.fields), v = r?.value ?? "";
  if (!f) return "Something that isn’t here any more";
  if (ruleProblem(r, known.fields)) return `${f.label} …`;
  if (r.field === "$added") return r.op === "within" ? `Added in ${lastDays(v)}` : `Added more than ${v === "1" ? "a day" : `${v} days`} ago`;
  if (f.type === "days") { const did = r.field === "$opened" ? "Opened" : "Clicked"; return `${did} ${r.op === "within" ? "something" : "nothing"} in ${lastDays(v)}`; }
  if (f.type === "campaign") {
    const c = known.campaigns?.find((x) => String(x.id) === v), it = c ? `“${c.name}”` : known.campaigns ? "a campaign that isn’t here any more" : "an earlier campaign";
    return { got: `Got ${it}`, not_got: `Didn’t get ${it}`, opened: `Opened ${it}`, not_opened: `Got ${it}, didn’t open it`, clicked: `Clicked in ${it}`, not_clicked: `Got ${it}, didn’t click in it` }[r.op as "got"];
  }
  if (r.op === "empty") return `${f.label} is empty`;
  if (r.op === "not_empty") return `${f.label} isn’t empty`;
  if (f.type === "checkbox") return `${f.label} is ${v === "true" ? "yes" : "no"}`;
  if (f.type === "date") {
    if (r.op === "within") return `${f.label} is in ${lastDays(v)}`;
    if (r.op === "not_within") return `${f.label} isn’t in ${lastDays(v)}`;
    if (r.op === "next") return `${f.label} is in the next ${v === "1" ? "day" : `${v} days`}`;
    return `${f.label} is ${r.op === "gte" ? "on or after " : r.op === "lte" ? "on or before " : ""}${formatDay(v)}`;
  }
  return `${f.label} ${OPS[f.type].find((x) => x.op === r.op)!.label} ${f.type === "number" ? Number(v).toLocaleString("en-GB", { maximumFractionDigits: 6 }) : v.trim()}`;
}
/** "Everyone", "Members, Trial week", "3 rules", "Nobody yet", "Everyone, but not Lapsed" */
export function pickWords(p: AudiencePick, known: { audiences: Pick<Audience, "id" | "name">[] }): string {
  const one = (x: Picked) => ("everyone" in x ? "Everyone" : "audience" in x ? known.audiences.find((a) => a.id === x.audience)?.name ?? "an audience that isn’t here any more" : x.name || (x.rules?.items?.length === 1 ? "1 rule" : `${x.rules?.items?.length ?? 0} rules`));
  const words = (xs: Picked[] | undefined) => (xs ?? []).filter(Boolean).map(one).join(", ");
  const get = words(p?.include), not = words(p?.exclude);
  return !get ? "Nobody yet" : not ? `${get}, but not ${not}` : get;
}

export interface MatchWith { fields: ContactField[]; now: Date; /** is that campaign still here, with who got it? (left out: they all are) */ here?(campaignId: number): boolean; /** what they did with a campaign (undefined: they didn't get it); `gone`: it bounced, or they've unsubscribed since */ got(campaignId: number, contactId: number): { opened: boolean; clicked: boolean; gone: boolean } | undefined }
/** One rule as a question. Throws, with the database's own words, for one that's unfinished or about something that's gone: never quietly nobody or everybody. */
function asked(r: Rule, o: MatchWith): (c: ContactRow) => boolean {
  const f = fieldOf(r?.field ?? "", o.fields);
  if (!f) throw new Error("A rule is about something that isn’t here any more.");
  if (ruleProblem(r, o.fields)) throw new Error("One of the rules isn’t finished.");
  const v = r.value ?? "", op = r.op;
  if (f.type === "campaign") {
    const id = Number(v);
    if (o.here && !o.here(id)) throw new Error("A rule is about something that isn’t here any more.");
    return (c) => { const g = o.got(id, c.id); return op === "got" ? !!g : op === "not_got" ? !g : op === "opened" ? !!g?.opened : op === "clicked" ? !!g?.clicked : !!g && !g.gone && !(op === "not_opened" ? g.opened : g.clicked); };
  }
  if (f.type === "days") {
    const since = o.now.getTime() - Number(v) * 86_400_000;
    return (c) => { const at = r.field === "$opened" ? c.lastOpenAt : r.field === "$clicked" ? c.lastClickAt : c.createdAt; return (!!at && Date.parse(at) > since) === (op === "within"); };
  }
  const valueOf = (c: ContactRow) => (r.field === "email" ? c.email : r.field === "first_name" ? c.firstName : r.field === "last_name" ? c.lastName : Object.prototype.hasOwnProperty.call(c.attrs, r.field) ? c.attrs[r.field] : null) ?? "";
  if (op === "empty" || op === "not_empty") return (c) => (valueOf(c) === "") === (op === "empty");
  if (f.type === "checkbox") return (c) => (String(valueOf(c)) === "true") === (v === "true");
  if (f.type === "number") { const n = Number(v); return (c) => { const x = valueOf(c); return typeof x === "number" && (op === "is" ? x === n : op === "gte" ? x >= n : x <= n); }; }
  if (f.type === "date") {
    const today = localDay(o.now, ZONE), within = (d: string, from: string, to: string) => d !== "" && d >= from && d <= to;
    return (c) => {
      const x = String(valueOf(c)), d = validDay(x) ? x : "";
      return op === "within" ? within(d, addDays(today, -Number(v)), today) : op === "not_within" ? !within(d, addDays(today, -Number(v)), today) : op === "next" ? within(d, today, addDays(today, Number(v))) : d !== "" && (op === "is" ? d === v : op === "gte" ? d >= v : d <= v);
    };
  }
  const want = fold(v.trim());
  return (c) => { const x = fold(String(valueOf(c)).trim()); return op === "is" ? x === want : op === "is_not" ? x !== want : x.includes(want) === (op === "contains"); };
}
/** Who the rules match, read once for many people. Throws for rules that can't be used. */
export function matcher(r: Rules, o: MatchWith): (c: ContactRow) => boolean {
  if (!Array.isArray(r?.items) || !r.items.length || r.items.length > MOST_RULES || (r.join !== "and" && r.join !== "or")) throw new Error("Those rules can’t be read.");
  const all = r.items.map((x) => asked(x, o));
  return r.join === "or" ? (c) => all.some((q) => q(c)) : (c) => all.every((q) => q(c));
}
/** Does this person match? For the demo. */
export function matches(r: Rules, c: ContactRow, o: MatchWith): boolean { return matcher(r, o)(c); }
