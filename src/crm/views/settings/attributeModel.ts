/* Attributes, as Settings thinks of them: the kinds on offer, what each may do, and what existing records say about a change. Pure. */
import type { Attribute, AttrConfig, AttrType, CrmRecord, Id, Row, Value, ViewColumn } from "../../../../supabase/functions/_shared/crm/types";
import type { Src } from "../../contracts";

export type KindId =
  | "text" | "number" | "percent" | "currency" | "rating" | "checkbox" | "date" | "timestamp" | "select" | "multiselect" | "status"
  | "record" | "user" | "email" | "phone" | "domain" | "url" | "location" | "formula" | "ai_summarize" | "ai_classify" | "ai_research" | "ai_prompt";
export interface Kind { id: KindId; type: AttrType; title: string; body: string; group: "Basics" | "Choices" | "Links" | "Contact details" | "Worked out for you"; words: string; make: { multi?: boolean; config?: AttrConfig } }
export const KINDS: Kind[] = [
  { id: "text", type: "text", title: "Text", body: "Words, short or long", group: "Basics", words: "string note", make: {} },
  { id: "number", type: "number", title: "Number", body: "Counts and quantities", group: "Basics", words: "integer decimal amount", make: { config: { decimals: 0, grouping: true } } },
  { id: "currency", type: "currency", title: "Currency", body: "An amount of money", group: "Basics", words: "money price cost value pounds", make: { config: { display: "symbol" } } },
  { id: "percent", type: "number", title: "Percentage", body: "A share, such as 25%", group: "Basics", words: "percent rate", make: { config: { percent: true, decimals: 0 } } },
  { id: "date", type: "date", title: "Date", body: "A day", group: "Basics", words: "day deadline birthday", make: {} },
  { id: "timestamp", type: "timestamp", title: "Date and time", body: "A moment, in each person's time zone", group: "Basics", words: "timestamp when", make: {} },
  { id: "checkbox", type: "checkbox", title: "Checkbox", body: "Yes or no", group: "Basics", words: "boolean tick true false", make: {} },
  { id: "rating", type: "rating", title: "Rating", body: "One to five stars", group: "Basics", words: "stars score", make: {} },
  { id: "select", type: "select", title: "Select", body: "One from a list you choose", group: "Choices", words: "dropdown option category", make: { config: { options: [] } } },
  { id: "multiselect", type: "select", title: "Multi-select", body: "Any number from a list", group: "Choices", words: "tags labels options", make: { multi: true, config: { options: [] } } },
  { id: "status", type: "status", title: "Status", body: "Stages in order, for boards, targets and win rates", group: "Choices", words: "stage pipeline board progress", make: { config: { options: [] } } },
  { id: "record", type: "record", title: "Relationship", body: "Link to people, companies or anything else", group: "Links", words: "record reference link connect", make: { config: { objects: [] } } },
  { id: "user", type: "user", title: "Teammate", body: "Someone in your workspace", group: "Links", words: "owner assignee member person actor", make: {} },
  { id: "url", type: "url", title: "Link", body: "A web address", group: "Links", words: "website url", make: {} },
  { id: "email", type: "email", title: "Email address", body: "Click to write to it", group: "Contact details", words: "mail", make: { multi: true } },
  { id: "phone", type: "phone", title: "Phone number", body: "Click to call it", group: "Contact details", words: "mobile telephone", make: { multi: true } },
  { id: "domain", type: "domain", title: "Domain", body: "A company's website, such as acme.com", group: "Contact details", words: "website", make: { multi: true } },
  { id: "location", type: "location", title: "Location", body: "An address, city or country", group: "Contact details", words: "address place city country", make: {} },
  { id: "formula", type: "formula", title: "Formula", body: "Worked out from other attributes", group: "Worked out for you", words: "calculate sum", make: { config: { expr: "" } } },
  { id: "ai_summarize", type: "text", title: "AI summary", body: "Reads a record's details and writes a short summary", group: "Worked out for you", words: "artificial intelligence", make: { config: { ai: { kind: "summarize", prompt: "", inputs: [] } } } },
  { id: "ai_classify", type: "select", title: "AI category", body: "Reads a record's details and picks an option", group: "Worked out for you", words: "artificial intelligence classify", make: { config: { options: [], ai: { kind: "classify", prompt: "", inputs: [] } } } },
  { id: "ai_research", type: "text", title: "AI research", body: "Looks for an answer about each record on the web", group: "Worked out for you", words: "artificial intelligence find", make: { config: { ai: { kind: "research", prompt: "", inputs: [] } } } },
  { id: "ai_prompt", type: "text", title: "AI answer", body: "Your own instruction, answered for each record", group: "Worked out for you", words: "artificial intelligence custom prompt", make: { config: { ai: { kind: "prompt", prompt: "", inputs: [] } } } },
];
export const kindOf = (a: Pick<Attribute, "type" | "multi" | "config">): Kind =>
  KINDS.find((k) => (a.config.ai ? k.id === `ai_${a.config.ai.kind}` : k.type === a.type && !k.make.config?.ai && (a.type === "number" ? !!k.make.config?.percent === !!a.config.percent : a.type === "select" ? !!k.make.multi === a.multi : true))) ?? KINDS[0];

/* ------------------------------------------------------------ a name that says what it holds */

/** What a name usually means, first match wins. "Asking price" is money, "Start date" a day, "Bedrooms" a number. */
const NAMED: [KindId, RegExp][] = [
  ["percent", /%|\bpercent(age)?\b|\bdiscount\b|\bmargin\b|\bprobability\b|\blikelihood\b|\b(interest|conversion|tax|vat) rate\b/],
  ["number", /\b(number|no\.?) of\b|\bcount\b|\bqty\b|\bquantity\b|\b(bed|bath)(room)?s\b|\brooms\b|\bseats\b|\bheadcount\b|\bemployees\b|\bunits\b|\bsq\.? ?(ft|m)\b|\bsquare (feet|foot|met(re|er)s)\b|\bfloor area\b|\bage\b|\bheight\b|\bweight\b|\bcapacity\b/],
  ["checkbox", /\?$|^(is|has|have|can|does|did|was|are)\b|^vip$/],
  ["email", /\be-?mails?\b/],
  ["phone", /\b(tele)?phones?\b|\bmobiles?\b|\bwhatsapp\b/],
  ["timestamp", /\bdate and time\b/],
  ["date", /\bdates?\b|\bdeadline\b|\bbirthday\b|\bexpir(y|es)\b|\banniversary\b|\bdue by\b|\bavailable from\b|\b\w+(s|ed) on$|^on$/],
  ["currency", /[£$€]|\bprices?\b|\bcosts?\b|\bbudget\b|\bamount\b|\bfees?\b|\brent\b|\bsalary\b|\brevenue\b|\bspend\b|\bdeposit\b|\bincome\b|\bturnover\b|\bvalue\b|\b[am]rr\b/],
  ["url", /\blinks?\b|\burl\b|\bweb ?(site|page)\b|\blinkedin\b|\binstagram\b/],
  ["multiselect", /\btags\b|\blabels\b|\binterests\b|\bfeatures\b|\bamenities\b|\bskills\b|\blanguages\b/],
  ["status", /\bstages?\b|\bstatus\b|\bpipeline\b/],
  ["rating", /\brating\b|\bscore\b|\bstars\b/],
  ["user", /\bowner\b|\bassignee\b|\bmanager\b|\bteammate\b|\blooked after by\b/],
  ["location", /\baddress\b|\blocation\b|\bcity\b|\btown\b|\bcountry\b|\bpostcode\b/],
  ["select", /\btype\b|\bkind\b|\bcategory\b|\bsource\b|\breason\b|\bpriority\b|\btier\b|\bsegment\b|\bindustry\b/],
  ["ai_summarize", /\bsummary\b/],
];
export interface Guess { kind: Kind; /** the object it's named after, for a relationship */ target?: Id }
const byId = (id: KindId): Kind => KINDS.find((k) => k.id === id)!;
/** The kind a name points at, or null when it could be anything. `objects` are the ones it could link to. */
export function guessKind(name: string, objects: readonly { id: Id; singular: string; plural: string }[] = []): Guess | null {
  const t = name.trim().toLowerCase();
  if (!t) return null;
  const o = objects.find((x) => x.singular.toLowerCase() === t || x.plural.toLowerCase() === t);
  if (o) return { kind: byId("record"), target: o.id };
  const hit = NAMED.find(([, re]) => re.test(t));
  return hit ? { kind: byId(hit[0]) } : null;
}
/** What an attribute can be, here: without the ones AI fills in, where AI isn't shown. */
export const kindsFor = (ai: boolean): Kind[] => (ai ? KINDS : KINDS.filter((k) => !k.make.config?.ai));
/** Kinds for what was typed, best first: by their own name, then by what the words suggest. `named` when it could be the attribute's name, and not only the start of a kind's. */
export function findKinds(text: string, objects: readonly { id: Id; singular: string; plural: string }[] = [], ai = true): { kinds: Kind[]; target?: Id; named: boolean } {
  const t = text.trim().toLowerCase();
  if (!t) return { kinds: [], named: false };
  const all = kindsFor(ai), titled = all.filter((k) => k.title.toLowerCase().startsWith(t) || k.title.toLowerCase().split(/[ -]/).some((w) => t.length > 1 && w.startsWith(t)));
  const guess = guessKind(t, objects);
  const worded = all.filter((k) => k.words.split(" ").some((w) => w.startsWith(t)) || (t.length > 2 && k.body.toLowerCase().includes(t)));
  const kinds = [...new Set([...titled, ...(guess ? [guess.kind] : []), ...worded])];
  return { kinds: kinds.length ? kinds : [KINDS[0]], target: guess?.target, named: !KINDS.some((k) => k.title.toLowerCase().startsWith(t) && k.title.toLowerCase() !== t) };
}
/** These are ready once they have a name; the rest need something more first (options, a formula, what to link to). */
export const readyAsNamed = (k: Kind): boolean => !k.make.config?.options && !k.make.config?.objects && !k.make.config?.ai && k.type !== "formula";
/** A new attribute of a kind with everything else left alone, as it's saved. */
export const plainAttribute = (k: Kind, title: string, currency: string): Partial<Attribute> => ({
  title: title.trim(), type: k.type, description: "", multi: !!k.make.multi, required: false, unique: false, defaultValue: null,
  config: { ...structuredClone(k.make.config ?? {}), ...(k.type === "currency" ? { currency } : {}) },
});

/** What else would lose something if an attribute went: "2 views, the Send brochure workflow and 1 rule", or null. */
export function usedIn(id: Id, by: { views: readonly object[]; rules: readonly object[]; workflows: readonly { name: string }[] }): string | null {
  // ids are unique, so holding one anywhere is using it
  const uses = <T,>(xs: readonly T[]) => xs.filter((x) => JSON.stringify(x).includes(id));
  const n = (k: number, one: string) => `${k} ${one}${k === 1 ? "" : "s"}`;
  const views = uses(by.views).length, rules = uses(by.rules).length, flows = uses(by.workflows);
  const parts = [views ? n(views, "view") : "", rules ? n(rules, "rule") : "", flows.length === 1 ? `the ${flows[0].name} workflow` : flows.length ? n(flows.length, "workflow") : ""].filter(Boolean);
  return parts.length ? (parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}` : parts[0]) : null;
}

const VIEW_FILL = 8;
/** An object's first table starts with a name and a date. Until someone has set it up themselves, what they add to the object shows in it:
 *  the columns with the new attribute in, or null when the view is theirs to decide. `before` are the attributes there were. */
export function fillFirstView(columns: readonly ViewColumn[], before: readonly Pick<Attribute, "id" | "slug" | "archived">[], added: Id): ViewColumn[] | null {
  const ids = columns.map((c) => c.col.attr), own = before.filter((a) => a.slug !== "name" && !a.archived).map((a) => a.id);
  if (ids.length < 2 || ids[0] !== "$name" || ids[ids.length - 1] !== "$created_at" || own.length >= VIEW_FILL || own.includes(added)) return null;
  const mid = columns.slice(1, -1);
  if (mid.length !== own.length || mid.some((c, i) => c.col.attr !== own[i] || !!c.col.via?.length || !!c.hidden)) return null;
  return [columns[0], ...mid, { col: { attr: added } }, columns[columns.length - 1]];
}

/** What a stage's name says about it, for ones nobody has decided on yet. */
export function outcomeOf(title: string): "open" | "won" | "lost" {
  const t = title.trim().toLowerCase();
  if (/^(closed )?lost$|^(lost|withdrawn|rejected|declined|cancelled|canceled|disqualified|fell through|not (now|interested|going ahead))\b/.test(t)) return "lost";
  if (/^(closed )?won$|^(won|sold|signed|completed?|done|hired|paid|let agreed|committed)$/.test(t)) return "won";
  return "open";
}
/** A name nobody on the other side has yet: "Properties", then "Properties 2". */
export function freeTitle(title: string, taken: readonly string[]): string {
  const used = new Set(taken.map((x) => x.trim().toLowerCase()));
  if (!used.has(title.trim().toLowerCase())) return title;
  for (let n = 2; ; n++) if (!used.has(`${title} ${n}`.toLowerCase())) return `${title} ${n}`;
}

export const CAN_MULTI = new Set<AttrType>(["email", "phone", "domain", "user", "select"]);
export const CAN_UNIQUE = new Set<AttrType>(["text", "number", "email", "phone", "domain", "url"]);
export const CAN_DEFAULT = new Set<AttrType>(["text", "number", "currency", "checkbox", "date", "timestamp", "rating", "select", "status", "user", "url", "location"]);
/** Kanbo fills these itself: nothing to require or default. */
export const isDerived = (a: Pick<Attribute, "type" | "config">): boolean => a.type === "formula" || a.type === "interaction" || a.type === "strength" || !!a.config.ai;

/* ------------------------------------------------------------ what records say */

export const valueIn = (row: Row, a: Pick<Attribute, "id" | "listId">): Value | null | undefined => (a.listId ? row.entry?.values[a.id] : row.record.values[a.id]);
export const recordsAsRows = (records: readonly CrmRecord[]): Row[] => records.map((record) => ({ record, entry: null }));

/** Values more than one record holds, so "unique" can't be switched on yet. */
export function clashes(rows: readonly Row[], a: Pick<Attribute, "id" | "listId">): { value: string; records: { id: Id; name: string }[] }[] {
  const by = new Map<string, { value: string; records: Map<Id, string> }>();
  for (const r of rows) {
    const v = valueIn(r, a);
    for (const x of Array.isArray(v) ? v : v === null || v === undefined || typeof v === "object" ? [] : [String(v)]) {
      const k = x.trim().toLowerCase();
      const hit = by.get(k) ?? by.set(k, { value: x, records: new Map() }).get(k)!;
      hit.records.set(r.record.id, r.record.name);
    }
  }
  return [...by.values()].filter((x) => x.records.size > 1).sort((x, y) => y.records.size - x.records.size)
    .map((x) => ({ value: x.value, records: [...x.records].map(([id, name]) => ({ id, name: name || "No name" })) }));
}
export const missing = (rows: readonly Row[], a: Pick<Attribute, "id" | "listId">): number => rows.reduce((n, r) => { const v = valueIn(r, a); return n + (v === null || v === undefined ? 1 : 0); }, 0);
export const holdSeveral = (rows: readonly Row[], a: Pick<Attribute, "id" | "listId">): number => rows.reduce((n, r) => { const v = valueIn(r, a); return n + (Array.isArray(v) && v.length > 1 ? 1 : 0); }, 0);

/* ------------------------------------------------------------ relationships in words */

export interface Noun { singular: string; plural: string }
const low = (t: string) => (/^[A-Z][a-z]/.test(t) ? t.charAt(0).toLowerCase() + t.slice(1) : t);
/** "Each company has many people; each person has one company." */
export function relationSentence(from: Noun, to: Noun, fromHasMany: boolean, toHasMany: boolean, twoWay = true): string {
  const side = (a: Noun, b: Noun, many: boolean) => `ach ${low(a.singular)} has ${many ? `many ${low(b.plural)}` : `one ${low(b.singular)}`}`;
  return twoWay ? `E${side(from, to, fromHasMany)}; e${side(to, from, toHasMany)}.` : `E${side(from, to, fromHasMany)}. ${to.plural} don't show the link.`;
}
/** The same, for a link between records of one kind, where only the two names tell the sides apart. */
export function selfSentence(of: Noun, title: string, back: string, many: boolean, backMany: boolean, twoWay: boolean): string {
  const some = (m: boolean) => (m ? `many ${low(of.plural)}` : `one ${low(of.singular)}`);
  const first = `“${title.trim() || "This"}” holds ${some(many)}.`;
  return twoWay ? `${first} On ${many ? "each of those" : "that one"}, “${back.trim() || "the other side"}” shows ${backMany ? `the ${low(of.plural)}` : `the ${low(of.singular)}`} it was chosen on.` : first;
}
/** What to call the other side of a link: "Parent company" is answered by "Child companies". */
export const backName = (title: string, from: Noun, many: boolean): string => { const m = /^parent (\S.*)$/i.exec(title.trim()); return m ? (many ? `Child ${low(from.plural)}` : `Child ${low(from.singular)}`) : many ? from.plural : from.singular; };
/** What happens when a "one" side is filled again. */
export function relationEffect(from: Noun, to: Noun, fromHasMany: boolean, toHasMany: boolean): string | null {
  if (!toHasMany) return `Adding a ${low(to.singular)} to one ${low(from.singular)} takes it off any other.`;
  if (!fromHasMany) return `Choosing a new ${low(to.singular)} replaces the one before.`;
  return null;
}

/** The attributes an attribute of `src` can read: the object's, and in a list the list's own as well. */
export function readableAttrs(src: Src, attrsOf: (s: Src) => Attribute[], listObject?: Id): Attribute[] {
  if (!src.listId) return attrsOf(src);
  const own = attrsOf(src);
  const taken = new Set(own.map((a) => a.slug));
  // a list's attribute hides the object's of the same name
  return [...own, ...(listObject ? attrsOf({ objectId: listObject }).filter((a) => !taken.has(a.slug)) : [])];
}
