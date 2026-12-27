/* ============================================================
   KANBO CRM — the import, without its screens. Pure except run():
     guessColumns()  which attribute each column belongs to (guess.ts)
     planOf()        the attributes, options and links the file adds
     check()         every row as it would be saved, with its problems
     run()           saves it in batches, can pause, and reports row by row
   New attributes have a stand-in id ("new:3") until run() makes them.
   ============================================================ */
import type {
  Attribute, AttrOption, AttrType, CrmEntry, CrmObject, CrmRecord, Id, Level, LocationValue, Member, NameValue, OptionColor, Rule, Value, Values,
} from "../../../../supabase/functions/_shared/crm/types";
import { OPTION_COLORS } from "../../../../supabase/functions/_shared/crm/types";
import { compileFilter, type EvalCtx } from "../../../../supabase/functions/_shared/crm/filter";
import { companyNameFrom, workDomain } from "../../../../supabase/functions/_shared/crm/sync";
import { countryCode, fold, normalizeValue, personName, slugify } from "../../../../supabase/functions/_shared/crm/values";
import { CrmError, type CrmBackend, type UpsertResult } from "../../data/backend";
import { inSlices, unguardCell } from "../../lib/csv";
import { cellOf, csvText, type ExportColumn } from "../settings/exportData";
import { currencyIn, currencyOf, inDoubt, isNothing, marksOf, moneyName, readBool, readDate, readNumber, readSerial, wallToIso, withoutMoney, type DateOrder, type Decimal, type Marks } from "./read";
import { amountText, moneyOf, mostlyIn, tallyOf, type Money } from "./amounts";
import { oldIdOf } from "./guess";
import { showFirst } from "./lists";
import { above, hostsOf, joinIds, oldIds, plainName, sameSite, unmistakable } from "./same";
export { goesThrough, guessColumns, guessObject, type GuessMore, readingOf, sampleOf, sharesOf, suggestNew } from "./guess";

export interface FileTable { name: string; headers: string[]; rows: string[][]; /** each row's number in the file, blank rows counted; without it they run on from firstRow */ nums?: number[] }

export interface ImportEnv {
  object: CrmObject;
  listId: Id | null;
  attrs: Attribute[];                        // the object's, live
  listAttrs: Attribute[];                    // the list's, when importing into one
  attrsOf(objectId: Id): Attribute[];
  objectOf(id: Id): CrmObject | undefined;
  members: Member[]; me: Id;
  currency: string; tz: string;
  /** what's asked of a record (a won deal needs a value), so a row that would be refused says so before it's sent */ rules?: Rule[]; ctx?: EvalCtx;
  /** what this person may do there (missing: everything): 2 to add and change records, 3 to add options and attributes */ levelOf?(of: { objectId?: Id | null; listId?: Id | null }): Level;
  /** what this workspace does for a new person with a work address: makes their company, unless it's one that's kept out */ addresses?: { make: boolean; keepOut: readonly string[] };
}
const levelFor = (env: ImportEnv, a: Pick<Attribute, "objectId" | "listId">): Level => env.levelOf?.(a.listId ? { listId: a.listId } : { objectId: a.objectId }) ?? 3;
/** May this person add options to it? */
export const canAddOptions = (env: ImportEnv, a: Pick<Attribute, "objectId" | "listId">): boolean => levelFor(env, a) >= 3;

export type Scope = "object" | "list";
/** outcome: a column that only says open, won or lost, beside the one with the stage */
export type Part = "full" | "first" | "last" | "line1" | "city" | "region" | "postcode" | "country" | "outcome";
export type Target =
  | { kind: "skip" }
  | { kind: "id" }                                                    // Kanbo's own record ID, from an export
  | { kind: "attr"; scope: Scope; attr: Id; part?: Part }
  | { kind: "link"; scope: Scope; attr: Id; by: "$name" | "$record_id" | Id; part?: "first" | "last" }   // a relationship, found by name, by the ID an export puts beside the name, or by an attribute of the other object
  | { kind: "through"; via: Id; attr: Id; part?: Part }                // a value of the record it links to: the company's industry, on a row about a person
  | { kind: "new"; scope: Scope; title: string; type: AttrType; multi: boolean; percent?: boolean };
/** What stands in for a value of the file, everywhere it's written: another value, nothing (null), or an option that's made on the way. */
export interface Replacement { value?: Value | null; option?: { title: string; color: OptionColor } }
export interface ColumnPlan {
  target: Target; order: DateOrder; orderSure: boolean;
  /** "1.234", where nothing else in the column says what the mark is for: the mark that comes before the decimals, as someone chose ("none": it's thousands either way) */ decimal?: Decimal | "none";
  /** what the column's other numbers say about them; planOf works it out, and an import that's under way keeps it */ marks?: Marks;
  /** amounts in another currency than the attribute's: go in as they are, or at this rate. Missing: left empty */ currencies?: Record<string, "same" | number>;
  /** the currency of amounts that don't say. Missing: the attribute's own */ bare?: string;
  /** make options the file has and the attribute doesn't */ addOptions: boolean;
  /** bare numbers in a percentage are shares: 0.5 is 50%, 1 is 100% */ share?: boolean;
  /** teammates by the name the file has for them (lower case) */ people?: Record<string, Id>;
  /** by the text in the cell (one of them, where it holds several), trimmed */ replacements?: Record<string, Replacement>;
  /** why the guess left it out */ why?: string;
}

export interface ImportOptions {
  /** an attribute with unique values, Kanbo's record ID, the name, or null: every row is new */
  match: Id | "$record_id" | "$name" | null;
  mode: "create" | "update" | "both";
  /** relationship attributes whose missing records are made (by attribute id) */
  createLinks: Record<Id, boolean>;
  /** a value that can't be read: leave it empty and keep the row, or fail the row */
  onBad: "blank" | "row";
  /** an empty cell on an existing record: keep what's there, or clear it */
  emptyCells: "keep" | "clear";
  /** attributes that hold several values, on an existing record: add the file's to them, or put the file's in their place */
  several?: "add" | "replace";
  /** records the rows link to that are here already: fill in what they don't have, put the file's values in place, or leave them */
  linked?: "fill" | "replace" | "leave";
  /** for new records, where the file has nothing */
  fixed: Values; fixedEntry: Values;
  /** list imports: a record already in the list has that entry updated, or is added again */
  already: "update" | "again";
  /** a new person's work address makes their company, when the file doesn't say which it is. Missing: yes, if the workspace does that */
  fromAddress?: boolean;
  /** rows that are word for word the same go in each time, not once */
  twins?: boolean;
}

/** Types a file can fill. */
export const IMPORTABLE = new Set<AttrType>(["text", "number", "currency", "checkbox", "date", "timestamp", "rating", "select", "status", "name", "email", "phone", "domain", "url", "location", "user", "record"]);
/** Types offered for a new attribute. */
export const NEW_TYPES: AttrType[] = ["text", "number", "currency", "date", "timestamp", "checkbox", "select", "status", "rating", "email", "phone", "url", "domain", "location", "user"];
export const PARTS: Partial<Record<AttrType, { part: Part; label: string }[]>> = {
  name: [{ part: "full", label: "Full name" }, { part: "first", label: "First name" }, { part: "last", label: "Last name" }],
  location: [{ part: "full", label: "Whole address" }, { part: "line1", label: "Street" }, { part: "city", label: "City" }, { part: "region", label: "County or state" }, { part: "postcode", label: "Postcode" }, { part: "country", label: "Country" }],
};

export const newId = (col: number): string => `new:${col}`;

/* ============================================================ the plan */

/** One attribute the file writes to, and the columns that feed it. */
export interface Lane {
  scope: Scope; attr: Attribute;
  cols: { col: number; part?: Part; by?: "$name" | "$record_id" | Id; plan: ColumnPlan; /** what every value ends with, such as " (Sales Pipeline)": it isn't part of the option */ tail?: string; /** which currencies its amounts are in */ money?: Money; /** numbers that go in as the size they fit ("32" in "11-50"): how many rows, and one of them */ sized?: { n: number; eg: string; as: string } }[];
  isNew: boolean;
  /** options made on the way: title (lower case) → option */
  newOptions: Map<string, AttrOption>;
}
/** An attribute of the records the rows link to, filled from the same file. */
export interface ThroughLane extends Lane { via: Attribute; object: CrmObject }
export interface Plan { lanes: Lane[]; through: ThroughLane[]; idCol: number | null; matchLane: Lane | null; /** the IDs its records had where they came from */ oldLane?: Lane | null; /** the IDs a list's places had there: one record can have several */ placeLane?: Lane | null; problems: string[] }
/** Which of a record's places in the list a row is about: the one with its ID, else one that has none. A row without an ID: the first. */
export function placeOf<T>(here: readonly T[], id: string, idOf: (x: T) => Value | null | undefined, taken?: ReadonlySet<T>): T | undefined {
  if (!id) return here[0];
  return here.find((x) => oldIds(idOf(x)).some((y) => key(y) === key(id))) ?? here.find((x) => !taken?.has(x) && !oldIds(idOf(x)).length);
}
/** The same, in the same order, whoever asks. */
export const inPlaces = <T extends Pick<CrmEntry, "recordId" | "position" | "createdAt">>(entries: readonly T[]): Map<Id, T[]> => {
  const out = new Map<Id, T[]>();
  for (const e of [...entries].sort((a, b) => a.position - b.position || (a.createdAt < b.createdAt ? -1 : 1))) { const had = out.get(e.recordId); if (had) had.push(e); else out.set(e.recordId, [e]); }
  return out;
};
/** The lane a column feeds, of the row's own or of what it links to. */
export const laneOf = (plan: Plan, col: number): Lane | ThroughLane | undefined => [...plan.lanes, ...plan.through].find((l) => l.cols.some((c) => c.col === col));
/** "Company › Industry", or just the attribute's own name. */
export const laneTitle = (l: Lane | ThroughLane): string => ("via" in l ? `${l.via.title} › ${l.attr.title}` : l.attr.title);

const splitter = /\s*[;|\n]\s*/;
/** The separate values in one cell of an attribute that takes several. */
export function pieces(attr: Pick<Attribute, "type" | "multi">, text: string): string[] {
  if (!attr.multi) return [text];
  const hard = text.split(splitter).map((p) => p.trim()).filter(Boolean);
  if (hard.length > 1) return hard;
  return text.split(/\s*,\s*/).map((p) => p.trim()).filter(Boolean);
}

export function planOf(table: FileTable, columns: ColumnPlan[], options: Pick<ImportOptions, "match">, env: ImportEnv): Plan {
  const lanes = new Map<string, Lane>(), through = new Map<string, ThroughLane>();
  let idCol: number | null = null;
  const byId = new Map([...env.attrs, ...env.listAttrs].map((a) => [a.id, a]));
  columns.forEach((plan, col) => {
    const t = plan.target;
    if (t.kind === "skip") return;
    if (t.kind === "id") { idCol ??= col; return; }
    if (t.kind === "new") {
      const attr: Attribute = {
        id: newId(col), workspaceId: env.object.workspaceId, objectId: t.scope === "object" ? env.object.id : null, listId: t.scope === "list" ? env.listId : null,
        slug: "", title: t.title.trim() || table.headers[col] || `Column ${col + 1}`, description: "", type: t.type,
        config: t.type === "select" || t.type === "status" ? { options: [] } : t.type === "currency" ? { currency: mostlyIn(table, col) ?? env.currency, display: "symbol" } : t.type === "number" && t.percent ? { percent: true } : {},
        multi: t.multi && MULTI_TYPES.has(t.type), required: false, unique: false, system: false, archived: false, defaultValue: null, position: 0,
      };
      lanes.set(attr.id, { scope: t.scope, attr, cols: [{ col, plan, ...(PARTS[t.type] ? { part: "full" as const } : {}) }], isNew: true, newOptions: new Map() });
      return;
    }
    if (t.kind === "through") {
      const via = env.attrs.find((a) => a.id === t.via), object = env.objectOf(via?.config.objects?.[0] ?? ""), attr = object && env.attrsOf(object.id).find((a) => a.id === t.attr);
      if (!via || !object || !attr) return;
      const k = `${via.id}/${attr.id}`, lane: ThroughLane = through.get(k) ?? { scope: "object", attr, cols: [], isNew: false, newOptions: new Map(), via, object };
      lane.cols.push({ col, plan, ...(t.part ? { part: t.part } : {}) });
      through.set(k, lane);
      return;
    }
    const attr = byId.get(t.attr);
    if (!attr) return;
    const lane: Lane = lanes.get(attr.id) ?? { scope: t.scope, attr, cols: [], isNew: false, newOptions: new Map() };
    lane.cols.push({ col, plan, ...(t.part ? { part: t.part } : {}), ...(t.kind === "link" ? { by: t.by } : {}) });
    lanes.set(attr.id, lane);
  });

  for (const lane of [...lanes.values(), ...through.values()]) {
    if (lane.attr.type === "currency" || lane.attr.type === "number") {
      for (const c of lane.cols) {
        if (lane.attr.type === "currency") c.money = moneyOf(table, c.col, lane.attr.config.currency ?? env.currency, undefined, c.plan.bare);
        c.plan = { ...c.plan, marks: c.plan.marks ?? marksOf([...tallyOf(table, c.col, c.money)].filter(([t]) => !swapOf(c.plan, t)), lane.attr.type === "currency") };
      }
      continue;
    }
    if (lane.attr.type !== "select" && lane.attr.type !== "status") continue;
    const known = optionIndex(lane.attr);
    // "$1M-$10M" is our "£1M-£10M" by its numbers, and the page says so. (Not where it's an option itself.)
    const asIs = new Set((lane.attr.config.options ?? []).map((o) => loose(o.title)));
    if (known.money) for (const c of lane.cols) { const { other } = moneyOf(table, c.col, known.money, (t) => known.of(t) !== undefined && !asIs.has(loose(t))); if (other.length) c.money = { own: known.money, other, ranges: true }; }
    if (known.sized) for (const c of lane.cols) for (const [t, n] of tallyOf(table, c.col)) {
      const id = asIs.has(loose(t)) || rangeOf(t) || readNumber(t) === null || swapOf(c.plan, t) ? undefined : known.of(t), o = id && lane.attr.config.options!.find((x) => x.id === id);
      if (o) c.sized = { n: (c.sized?.n ?? 0) + n, eg: c.sized?.eg ?? t, as: c.sized?.as ?? o.title };
    }
    const ids = new Set((lane.attr.config.options ?? []).map((o) => o.id));
    for (const c of lane.cols) {
      if (c.part === "outcome") continue;
      c.tail = tailOf(table, c.col, lane.attr.type === "status", (t) => pickPieces(lane.attr, t, known).some((p) => known.of(p)));
      const may = lane.isNew || canAddOptions(env, lane.attr);
      if (!may) continue;
      const add = c.plan.addOptions || lane.isNew;
      if (!add && !Object.values(c.plan.replacements ?? {}).some((x) => x.option)) continue;
      const seen = new Set<string>();
      for (const r of table.rows) {
        const cell = untail(clean(r[c.col]), c.tail);
        if (!cell || seen.has(cell) || isNothing(cell)) continue;
        seen.add(cell);
        for (const q of swapOf(c.plan, cell) ? [cell] : pickPieces(lane.attr, cell, known)) {
          const said = swapOf(c.plan, q);
          if (said ? !said.option : !add) continue;
          const p = said?.option?.title.trim() || q, k = loose(p);
          if (known.of(p) || lane.newOptions.has(k) || (!said && known.sized && !rangeOf(p))) continue;
          let id = slugify(p).replace(/_/g, "-") || "option";
          for (let n = 2; ids.has(id); n++) id = `${id.replace(/-\d+$/, "")}-${n}`;
          ids.add(id);
          const color: OptionColor = said?.option?.color ?? OPTION_COLORS[(ids.size - 1) % OPTION_COLORS.length];
          lane.newOptions.set(k, { id, title: p.slice(0, 200), color, ...(lane.attr.type === "status" ? { outcome: outcomeOf(p) } : {}) });
        }
      }
    }
  }

  // the name first, as everywhere else
  const own = nameAttr(env.attrs)?.id;
  const list = [...lanes.values()].sort((a, b) => Number(b.attr.id === own) - Number(a.attr.id === own));
  const problems: string[] = [];
  if (!list.length && idCol === null) problems.push("Choose where at least one column goes.");
  if (!list.some((l) => l.scope === "object") && idCol === null) problems.push(`Choose at least one column that belongs to the ${env.object.singular.toLowerCase()}, so Kanbo knows who or what each row is.`);
  for (const l of list) if (l.isNew && !l.attr.title.trim()) problems.push("Give each new attribute a name.");
  const adrift = [...through.values()].filter((l) => !list.some((x) => x.scope === "object" && x.attr.id === l.via.id));
  for (const via of new Set(adrift.map((l) => l.via))) { const mine = adrift.filter((l) => l.via === via), what = mine[0].object.singular.toLowerCase(); problems.push(`${mine.map((l) => laneTitle(l)).join(" and ")} ${mine.length === 1 ? "needs" : "need"} a column that says which ${what}: its name${env.attrsOf(mine[0].object.id).some((a) => a.type === "domain" && a.unique) ? " or website" : env.attrsOf(mine[0].object.id).some((a) => a.type === "email" && a.unique) ? " or email" : ""}.`); }
  const matchLane = options.match && options.match !== "$record_id" && options.match !== "$name" ? lanes.get(options.match) ?? null : null;
  return { lanes: list, through: [...through.values()], idCol, matchLane, oldLane: list.find((l) => l.scope === "object" && oldIdOf([l.attr], true)) ?? null, placeLane: list.find((l) => l.scope === "list" && oldIdOf([l.attr], true)) ?? null, problems };
}
export const MULTI_TYPES = new Set<AttrType>(["select", "email", "phone", "domain", "user", "record"]);

export const clean = (raw: string | undefined): string => unguardCell((raw ?? "").trim());
/** What someone said this value of the file should be. */
export const swapOf = (plan: Pick<ColumnPlan, "replacements">, text: string): Replacement | undefined => (plan.replacements && Object.prototype.hasOwnProperty.call(plan.replacements, text) ? plan.replacements[text] : undefined);

/** "Won 🎉", "won" and "Won." are one option; so are "$1M–$10M" and "$1m-$10m". */
const loose = (t: string): string => fold(t).replace(/[\p{Extended_Pictographic}\ufe0f\u200d]/gu, "").replace(/[\u2010-\u2015]/g, "-").replace(/&/g, "and").replace(/\s*-\s*/g, "-").replace(/\s+/g, " ").replace(/^[\s.,:;!-]+|[\s.,:;!-]+$/g, "") || t.trim().toLowerCase();
const outcomeOf = (t: string): "open" | "won" | "lost" => (/^(?:closed |deal )*won\b|^signed$/i.test(loose(t)) ? "won" : /\blost\b|^(?:rejected|disqualified|unqualified|abandoned|dead|cancelled|canceled)$/i.test(loose(t)) ? "lost" : "open");
interface Options { of(text: string): string | undefined; /** its options are all sizes ("11-50", "51-250"): only another size makes a new one, never "soon" */ sized: boolean; /** what the sizes are in, when they're sums of money */ money: string | null }
function optionIndex(a: Attribute): Options {
  const m = new Map<string, string>(), near = new Map<string, string>();
  // live options win over archived ones of the same name
  const live = [...(a.config.options ?? [])].sort((x, y) => Number(!!y.archived) - Number(!!x.archived));
  for (const o of live) { m.set(o.id.toLowerCase(), o.id); m.set(o.title.trim().toLowerCase(), o.id); near.set(loose(o.title), o.id); }
  const ranges = a.type === "select" ? live.filter((o) => !o.archived).map((o) => ({ id: o.id, at: rangeOf(o.title) })) : [];
  const sized = ranges.length > 1 && ranges.every((x) => x.at);
  const near_ = (a: number, b: number) => a === b || Math.abs(a - b) <= 1;       // "1,001-5,000" is "1K-5K"
  return { sized, money: sized ? currencyOf(live.map((o) => o.title)) : null, of(text) {
    const hit = m.get(text.trim().toLowerCase()) ?? near.get(loose(text));
    if (hit) return hit;
    // "Closed won" is the one stage that means won
    if (a.type === "status") { const said = /^closed[ -](won|lost)$/.exec(loose(text))?.[1], ends = live.filter((o) => !o.archived && o.outcome === said); if (said && ends.length === 1) return ends[0].id; }
    if (!sized) return undefined;
    // the same size in other words or another currency; 32 employees go in "11-50"
    const size = rangeOf(text), n = size ? null : readNumber(text);
    return size ? ranges.find((x) => near_(x.at![0], size[0]) && near_(x.at![1], size[1]))?.id : n === null ? undefined : ranges.find((x) => n >= x.at![0] && n <= x.at![1])?.id;
  } };
}
/** "11-50" → 11 to 50, "10K+" → 10,000 and up, "Under £1M" → up to a million. Not a range: null. */
function rangeOf(text: string): [number, number] | null {
  const n = String.raw`\d[\d,.]*\s*(?:k|mn?|bn?)?`, title = withoutMoney(text);
  const span = new RegExp(`^(${n})\\s*(?:-|–|to)\\s*(${n})$`, "i").exec(title), up = new RegExp(`^(?:over |more than )?(${n})\\+?$`, "i").exec(title), under = new RegExp(`^(?:under|less than|<)\\s*(${n})$`, "i").exec(title);
  const num = (t: string) => readNumber(t) ?? NaN;
  const at: [number, number] | null = span ? [num(span[1]), num(span[2])] : under ? [0, num(under[1]) - 1] : up && /\+$|^over |^more /i.test(title) ? [num(up[1]), Infinity] : null;
  return at && !at.some(Number.isNaN) ? at : null;
}
/** The bracket every value in a column ends with: "Contract Sent (Sales Pipeline)" is the stage "Contract Sent". Unless it's an option as it is. */
function tailOf(table: FileTable, col: number, stage: boolean, isOption: (t: string) => boolean): string | undefined {
  let tail: string | undefined;
  const heads = new Set<string>();
  for (const r of table.rows) {
    const t = clean(r[col]);
    if (!t || isNothing(t)) continue;
    const m = /^(.+?)(\s\([^()]+\))$/.exec(t);
    if (!m || (tail !== undefined && tail !== m[2]) || (!heads.has(m[1]) && isOption(t))) return undefined;
    tail = m[2]; heads.add(m[1]);
  }
  return stage || heads.size > 1 ? tail : undefined;
}
const untail = (t: string, tail?: string) => (tail && t.endsWith(tail) ? t.slice(0, -tail.length).trim() : t);
/** "Food, drink" may be one option: the whole cell is tried before it's split at commas. */
function pickPieces(attr: Attribute, cell: string, known: Options): string[] {
  if (!attr.multi || known.of(cell)) return [cell];
  const hard = cell.split(splitter).map((p) => p.trim()).filter(Boolean);
  if (hard.length > 1) return hard;
  const soft = cell.split(/\s*,\s*/).filter(Boolean), whole = withCommas(soft, known);
  // ("Construction Contractors & Services, Sports & Fitness" are two; a sentence is one)
  return whole.length > 1 && (whole.some((p) => known.of(p)) || soft.every((p) => p.length <= 50 && p.split(/\s+/).length <= 6)) ? whole : [cell];
}
/** A comma can be in an option's own name: when one is called that here ("Retail, Food, Drink & Hospitality"), or when what follows can only go with
 *  the word before it: "Food, drink & hospitality", small letters throughout and an "and" in it. */
function withCommas(soft: string[], known: Options): string[] {
  const out: string[] = [], small = (p: string | undefined) => !!p && /^\p{Ll}/u.test(p) && !/\p{Lu}/u.test(p) && !known.of(p);
  for (let i = 0, n = 0; i < soft.length; i = n) {
    for (n = Math.min(soft.length, i + 6); n > i + 1 && !known.of(soft.slice(i, n).join(", "));) n--;
    if (n === i + 1 && /^\p{Lu}/u.test(soft[i]) && !known.of(soft[i])) for (let k = n; small(soft[k]); k++) if (/\s(?:&|and)\s/.test(soft[k])) { n = k + 1; break; }
    out.push(soft.slice(i, n).join(", "));
  }
  return out;
}

const COMPANY_END = /^(?:inc|ltd|llc|limited|plc|gmbh|co|corp|llp|lp|sa|sas|sarl|ag|bv|nv|ab|as|oy|srl|spa|pty|pte)\.?(?:\s|$)/i;
/** Several names in one cell: "Tom Okafor, Priya Nair". A comma inside one name ("Okafor, Tom", "Wexford & Sons, Ltd") doesn't split it. */
export function namesIn(cell: string, people: boolean, isHere: (name: string) => boolean): string[] {
  const hard = cell.split(splitter).map((p) => p.trim()).filter(Boolean);
  if (hard.length > 1 || !cell.includes(",") || isHere(cell)) return hard;
  const parts: string[] = [], soft = cell.split(/\s*,\s*/).filter(Boolean);
  for (let i = 0, n = 0; i < soft.length; i = n) {
    // "Birch, Oak and Ash" is one name when there's one like that here
    for (n = Math.min(soft.length, i + 6); n > i + 1 && !isHere(soft.slice(i, n).join(", "));) n--;
    const p = soft.slice(i, n).join(", ");
    if (n === i + 1 && parts.length && COMPANY_END.test(p)) parts[parts.length - 1] += `, ${p}`; else parts.push(p);
  }
  return people && !parts.every((p) => /\s/.test(p) || isHere(p)) ? hard : parts;
}
/** "Grace Mbeki (grace@northpeak.io)" or "Grace Mbeki <grace@northpeak.io>" */
export const NAME_AND_EMAIL = /^(.*?)\s*[(<]\s*([^\s()<>]+@[^\s()<>]+)\s*[)>]$/;

/* ============================================================ looking things up */

/** Records of one object by name and by unique attribute, for finding what a cell means. */
export interface Lookup { ids: Set<Id>; name: Map<string, Id>; twice: Set<string>; by: Map<Id, Map<string, Id>>; records: Map<Id, CrmRecord>; /** everyone of a name, oldest first */ all: Map<string, Id[]> }
const key = (v: unknown) => String(v).trim().toLowerCase();
export function lookupOf(records: readonly CrmRecord[], uniques: readonly Id[]): Lookup {
  const l: Lookup = { ids: new Set(), name: new Map(), twice: new Set(), by: new Map(uniques.map((u) => [u, new Map()])), records: new Map(), all: new Map() };
  // the oldest record of a name is the one a name means
  for (const r of [...records].sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))) {
    l.ids.add(r.id); l.records.set(r.id, r);
    const n = key(r.name);
    if (n) { const same = l.all.get(n); if (same) same.push(r.id); else l.all.set(n, [r.id]); if (l.name.has(n)) l.twice.add(n); else l.name.set(n, r.id); }
    for (const [attr, m] of l.by) {
      const v = r.values[attr];
      // (an old ID can be several: "a1b2; c3d4")
      for (const x of Array.isArray(v) ? v : v === null || v === undefined ? [] : typeof v === "string" ? new Set([v, ...oldIds(v)]) : [v]) if (!m.has(key(x))) m.set(key(x), r.id);
    }
  }
  return l;
}

/** What a missing linked record would be made from, keyed so the same company twice is made once. */
export interface NewLink { key: string; objectId: Id; attrId: Id; label: string; values: Values; matchBy: Id | null; rows: number; /** the first row that names it */ first: number; clashes: Clash[]; /** nothing in the file names it: it's a company from somebody's work address */ byAddress?: boolean; /** a person who works at a company that's made too */ worksAt?: { attr: Id; key: string } }
/** Rows that say different things about one linked record: the first one is used. */
export interface Clash { attr: Id; kept: Value; other: Value; /** the row that said otherwise */ n: number; times: number }
/** A linked record that's here already, and what the file fills in on it. */
export interface LinkFill { recordId: Id; objectId: Id; label: string; /** what will be saved */ values: Values; rows: number; first: number; clashes: Clash[]; /** the file says otherwise, and what's there stays */ differs: Id[] }

/* ============================================================ checking */

export interface Problem { col: number | null; message: string; /** the row can't be saved at all */ fatal: boolean; /** a new row gets the value chosen for the ones that don't say */ stoodIn?: boolean; /** the value in the file it's about */ text?: string; /** an amount in this currency, which isn't the attribute's */ foreign?: string }
export interface CheckedRow {
  /** position in table.rows */
  n: number;
  label: string;
  values: Values; entry: Values;
  /** links waiting for records run() makes: attribute → keys into Checked.newLinks */
  pending: { scope: Scope; attr: Id; keys: string[] }[];
  matchValue: string | null;
  recordId: Id | null;                       // the existing record it updates, or "row:12": the one that row of the file makes
  /** found by its name or its old ID, so it's saved by its ID */
  byId?: boolean;
  /** it's here already, exactly as the file has it: nothing to save */
  same?: boolean;
  /** word for word the same as an earlier row */
  twin?: boolean;
  /** which of its record's places in the list it's about: the ID that place had where it came from */
  place?: string; /** ...and an earlier row is about another of them */ another?: boolean;
  outcome: "create" | "update" | "skip" | "problem";
  problems: Problem[];
}
export interface Checked {
  rows: CheckedRow[];
  counts: { create: number; update: number; skip: number; problem: number; blanked: number; /** among the skipped: here already, exactly as they are in the file */ same: number };
  newLinks: Map<string, NewLink>;
  /** linked records that are here already and gain something, by their ID */
  fills: Map<Id, LinkFill>;
  /** rows about a record an earlier row is about */
  repeats: number;
  /** rows that are another place in the list for somebody who's higher up in the file */
  again: number;
  /** ...and ones that are that row again, word for word */
  twins: number;
  /** how many of those could be records of their own: nothing in them, like an ID or an address, says they're the earlier row's */
  twinsFree: number;
  /** new records that share their name with an earlier row's */
  namesakes: number;
  /** how many new records get what was chosen for the ones that don't say, by attribute */
  stood: Map<Id, number>;
}
export interface Known {
  own: Lookup;                               // the object being imported into
  links: Map<Id, Lookup>;                    // by object id
  /** what each record has in the list already, when importing into one */ entries?: Map<Id, Values[]>;
}

/** The same value, whatever order several are in. */
export function alike(a: Value | null | undefined, b: Value | null | undefined): boolean {
  if (isBlank(a)) return isBlank(b);
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x) => b.includes(x));
  if (typeof a === "object" && a) return !!b && typeof b === "object" && !Array.isArray(b) && [...new Set([...Object.keys(a), ...Object.keys(b)])].every((k) => ((a as unknown as Record<string, unknown>)[k] ?? "") === ((b as unknown as Record<string, unknown>)[k] ?? ""));
  return a === b;
}

type Bad = (col: number | null, message: string, fatal?: boolean, text?: string, foreign?: string) => void;
/** Something a row links to: a record that's here, or one that will be made. */
interface Found { attr: Id; objectId: Id; id?: Id; key?: string; label?: string; matchBy?: Id | null; /** what it's known by */ identity: Values; /** what else the row says about it */ more: Values; /** several have this name, and nobody can tell yet which it is */ maybe?: Id[]; col?: number; byAddress?: boolean }
type Read = { value: Value | null } | { error: string; /** it reads, but it's in this currency, which isn't the attribute's */ foreign?: string };
export const cut = (t: string) => (t.length > 40 ? `${t.slice(0, 40)}…` : t);

/** One piece of a cell as a value of this attribute. */
export function readValue(attr: Attribute, text: string, plan: Pick<ColumnPlan, "order" | "decimal" | "marks" | "share" | "people" | "currencies">, env: Pick<ImportEnv, "members" | "me" | "tz"> & { currency?: string }): Read {
  switch (attr.type) {
    case "number": case "currency": case "rating": {
      if (attr.type === "rating") return norm(attr, text, text);
      let n = readNumber(text, plan.decimal, plan.marks);
      if (n === null) return { error: `“${cut(text)}” isn't a number` };
      if (attr.type === "currency") {
        if (/%/.test(text)) return { error: `“${cut(text)}” is a percentage, not an amount` };
        const own = attr.config.currency ?? env.currency, said = currencyIn(text, own), how = !own || !said || said === own ? "same" : plan.currencies?.[said];
        if (how === undefined) return { error: `“${cut(text)}” is in ${moneyName(said!)}, not ${moneyName(own!)}`, foreign: said! };
        if (typeof how === "number") n = Math.round(n * how * 100) / 100;
      }
      // percentages are kept as a share: "12.5%" and "12.5" are both 0.125, and 1 is 1%, as when it's typed (unless the column holds shares)
      return norm(attr, attr.type === "number" && attr.config.percent && (/%\s*$/.test(text) || !plan.share) ? +(n / 100).toFixed(12) : n, text);
    }
    case "checkbox": {
      const b = readBool(text);
      return b === null ? { error: `“${cut(text)}” isn't yes or no` } : { value: b };
    }
    case "date": case "timestamp": {
      const d = readDate(text, plan.order) ?? readSerial(text) ?? (/^\d{4}$/.test(text) && attr.type === "date" ? { day: `${text}-01-01`, time: null, zone: null } : null);
      if (!d) return { error: `“${cut(text)}” isn't a date Kanbo can read` };
      if (attr.type === "date") return { value: d.day };
      const time = d.time ?? "00:00";
      const at = d.zone ? new Date(`${d.day}T${time}:00${d.zone}`) : null;
      return { value: at && !Number.isNaN(+at) ? at.toISOString() : wallToIso(d.day, time, env.tz) };
    }
    case "user": {
      const t = text.toLowerCase();
      if (t === "me") return { value: env.me };
      const team = env.members.filter((m) => m.role !== "guest");
      const said = plan.people?.[t];
      if (said && team.some((m) => m.id === said)) return { value: said };
      const hit = team.find((m) => m.id === text || m.email.toLowerCase() === t) ?? team.find((m) => m.name.toLowerCase() === t);
      if (hit) return { value: hit.id };
      const first = team.filter((m) => m.name.toLowerCase().split(/\s+/)[0] === t);
      return first.length === 1 ? { value: first[0].id } : { error: `Nobody on the team ${text.includes("@") ? "has the email" : "is called"} “${cut(text)}”` };
    }
    default: return norm(attr, text, text);
  }
}
function norm(attr: Attribute, raw: unknown, text: string): Read {
  const r = normalizeValue(attr.multi ? { ...attr, multi: false } : attr, raw);
  // quoted as it is in the file, not the word of it that was tried first
  if (!r.ok) return { error: r.error.replace(/\.$/, "").replace(/^“[^”]*”/, () => `“${cut(text)}”`) || `“${cut(text)}” doesn't fit ${attr.title}` };
  const v = r.value;
  return { value: Array.isArray(v) ? v[0] ?? null : v };
}

const isBlank = (v: Value | null | undefined): boolean => v === null || v === undefined || v === "" || (Array.isArray(v) && !v.length);
export const nameAttr = (attrs: Attribute[]) => attrs.find((a) => a.slug === "name") ?? attrs.find((a) => a.type === "name") ?? attrs.find((a) => a.type === "text");
/** "acme-studio.co.uk" → "Acme Studio" */
export const nameFromDomain = (d: string): string => (d.replace(/^www\./, "").split(".")[0] ?? d).split(/[-_]+/).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
const nameFromEmail = (e: string): string => (e.split("@")[0] ?? e).split(/[._-]+/).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
const nameValue = (a: Attribute, text: string): Value => (a.type === "name" ? personName(text) : text);

export function labelOf(attr: Attribute | undefined, v: Value | null | undefined): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "object" && !Array.isArray(v) && "full" in v) return v.full || `${v.first} ${v.last}`.trim();
  return Array.isArray(v) ? v.join(", ") : String(v);
}

export async function check(table: FileTable, plan: Plan, options: ImportOptions, known: Known, env: ImportEnv, opts: { signal?: AbortSignal; onProgress?: (done: number) => void } = {}): Promise<Checked> {
  const out: Checked = { rows: [], counts: { create: 0, update: 0, skip: 0, problem: 0, blanked: 0, same: 0 }, newLinks: new Map(), fills: new Map(), repeats: 0, again: 0, twins: 0, twinsFree: 0, namesakes: 0, stood: new Map() };
  // a record goes by its ID, or by "row:12" when that row of the file makes it
  const seen = new Map<string, string>();                                  // what tells records apart → the record an earlier row is about
  const so = new Map<string, { values: Values; keys: Map<Id, string[]>; stood: Set<Id> }>();   // each of them, as the rows so far leave it (`stood`: what only a stand-in says)
  const places = new Map<string, Map<string, { it?: Values; said: Values; stood: Set<Id> }>>(), adopted = new Set<Values>();   // ...and their places in the list
  const whole = new Map<string, number>(), names = new Set<string>();
  const options_ = new Map<Lane, Options>([...plan.lanes, ...plan.through].map((l) => [l, optionIndex(l.attr)]));
  const vias = new Map<Id, ThroughLane[]>();
  for (const l of plan.through) vias.set(l.via.id, [...(vias.get(l.via.id) ?? []), l]);
  const required = env.attrs.filter((a) => a.required && !a.archived && IMPORTABLE.has(a.type));
  const requiredEntry = env.listAttrs.filter((a) => a.required && !a.archived && IMPORTABLE.has(a.type));
  const rules = (env.ctx ? env.rules ?? [] : []).filter((x) => x.enabled && x.objectId === env.object.id).flatMap((rule) => { const attr = env.attrs.find((a) => a.id === rule.attributeId && !a.archived); return attr ? [{ rule, attr, when: compileFilter(rule.when, env.ctx!) }] : []; });
  const defaults = Object.fromEntries(env.attrs.filter((a) => a.defaultValue !== null && a.defaultValue !== undefined).map((a) => [a.id, a.defaultValue as Value]));
  const own = nameAttr(env.attrs);
  const ownLane = plan.lanes.find((l) => l.attr.id === own?.id);
  const several = options.several ?? (options.match === "$record_id" ? "replace" : "add");
  // the IDs rows had where they came from say which record it is before anything else does
  const old = options.match && options.match !== "$record_id" ? plan.oldLane ?? null : null, oldIndex = old && known.own.by.get(old.attr.id);
  const byValue = old !== plan.matchLane ? plan.matchLane : null;
  // names: how many rows have each one and nothing surer, and which records of that name a row has had already
  const rowsCalled = new Map<string, number>(), claimed = new Set<Id>();
  if (ownLane && (options.match === "$name" || byValue)) for (const cells of table.rows) { if (byValue && options.match !== "$name" && byValue.cols.some((c) => { const t = textIn(c, cells); return t && !isNothing(t); })) continue; const k = key(nameIn(cells)); if (k) rowsCalled.set(k, (rowsCalled.get(k) ?? 0) + 1); }
  if (old && oldIndex) for (const cells of table.rows) for (const c of old.cols) for (const x of oldIds(textIn(c, cells))) { const at = oldIndex.get(key(x)); if (at && unmistakable(x)) claimed.add(at); }
  // values first, then links: who an address belongs to helps to say which company is meant
  const inOrder = [...plan.lanes.filter((l) => l.attr.type !== "record"), ...plan.lanes.filter((l) => l.attr.type === "record")];
  const work = workplaces();
  const strongFirst = (l: Lane) => [...l.cols].sort((a, b) => Number(a.by === "$name") - Number(b.by === "$name"));
  const linkOrder = new Map(plan.lanes.filter((l) => l.attr.type === "record").map((l) => [l, strongFirst(l)]));
  const linkedRecord = (id: Id): CrmRecord | undefined => { for (const l of known.links.values()) { const r = l.records.get(id); if (r) return r; } return undefined; };
  const exporting = { tz: env.tz, memberName: (id: Id) => env.members.find((m) => m.id === id)?.name, record: linkedRecord };

  await inSlices(table.rows, (cells, n) => {
    const row: CheckedRow = { n, label: "", values: {}, entry: {}, pending: [], matchValue: null, recordId: null, outcome: "create", problems: [] };
    const bad: Bad = (col, message, fatal = options.onBad === "row", text, foreign) => { row.problems.push({ col, message, fatal, ...(text ? { text } : {}), ...(foreign ? { foreign } : {}) }); if (!fatal) out.counts.blanked++; };
    // word for word an earlier row, in every column: the same thing written down twice
    const text = cells.join("\u0000"), twin = options.twins || (env.listId && options.already === "again") ? undefined : whole.get(text);
    if (twin !== undefined) {
      const { label, values, entry, pending } = out.rows[twin];
      out.rows.push({ ...row, label, values, entry, pending, twin: true, outcome: "skip" });
      out.twins++; out.counts.skip++;
      if (!out.rows[twin].recordId && !(old && oldIds(values[old.attr.id]).length) && !(byValue && !isBlank(values[byValue.attr.id]))) out.twinsFree++;
      return;
    }
    const cleared: Lane[] = [], found: Found[] = [];
    let filled = 0;

    for (const lane of inOrder) {
      const into = lane.scope === "list" ? row.entry : row.values;
      if (lane.attr.type !== "record") { if (readInto(lane, cells, into, bad)) filled++; else cleared.push(lane); continue; }
      if (lane.cols.every((c) => { const t = textIn(c, cells); return !t || isNothing(t); })) { cleared.push(lane); continue; }
      filled++;
      const mine = links(lane, linkOrder.get(lane)!, cells, row, bad);
      put(lane, row, mine);
      found.push(...mine);
    }
    tell(row, found);
    // what the file says about the records this row links to
    for (const [viaId, lanes] of vias) {
      const values: Values = {}, blind: { col: number; message: string; text?: string; foreign?: string }[] = [];
      const hear: Bad = (col, message, _fatal, text, foreign) => { blind.push({ col: col!, message, text, foreign }); };
      const said = lanes.filter((l) => readInto(l, cells, values, hear));
      if (!said.length) continue;
      filled++;
      const mine = found.filter((f) => f.attr === viaId), col = said[0].cols.find((c) => clean(cells[c.col]))?.col ?? said[0].cols[0].col, what = said[0].object;
      if (mine.length === 1) { for (const x of blind) bad(x.col, x.message, false, x.text, x.foreign); mine[0].more = values; }
      else if (mine.length) bad(col, `This row names ${mine.length} ${what.plural.toLowerCase()}, so Kanbo can't tell which one this is about`, false);
      else if (plan.lanes.find((l) => l.attr.id === viaId)?.cols.every((c) => !clean(cells[c.col]))) bad(col, `This row doesn't say which ${what.singular.toLowerCase()} this is about`, false);
    }

    const called = labelOf(own, own && row.values[own.id]);
    row.label = called || labelOf(plan.matchLane?.attr, plan.matchLane && row.values[plan.matchLane.attr.id]);
    if (!filled && !(plan.idCol !== null && clean(cells[plan.idCol]))) bad(null, "Nothing to import in this row", true);

    // ---- which record is it? ----
    const keys = old ? oldIds(row.values[old.attr.id]).map((x) => `id|${key(x)}`) : [];
    if (old) { const at = keys.map((k) => { const x = k.slice(3), hit = oldIndex?.get(x); return hit && (unmistakable(x) || agrees(hit, row)) ? hit : undefined; }).find(Boolean) ?? (options.mode === "update" ? undefined : keys.map((k) => seen.get(k)).find(Boolean)); if (at) is(row, at); }
    if (options.match === "$record_id") {
      const id = plan.idCol === null ? "" : clean(cells[plan.idCol]);
      if (id && known.own.ids.has(id)) { row.recordId = id; row.matchValue = id; }
      else if (id) { if (options.mode !== "create") bad(plan.idCol, "No record has this ID", options.mode === "update"); }
      else if (options.mode === "update") bad(plan.idCol, "This row has no record ID", true);
    } else if (options.match && byValue) {
      const v = row.values[byValue.attr.id];
      const all = v === null || v === undefined ? [] : Array.isArray(v) ? v : [String(v)];
      const index = known.own.by.get(options.match);
      const hit = all.find((x) => index?.has(key(x)));
      if (hit) row.recordId ??= index!.get(key(hit))!;
      row.matchValue = hit ?? all[0] ?? null;
      const its = all.map((x) => `by|${key(x)}`);
      if (!row.recordId && options.mode !== "update") { const at = its.map((k) => seen.get(k)).find(Boolean); if (at) is(row, at); }
      keys.push(...its);
      // someone added by name alone, before anyone knew their email: the same one, as long as there's only one.
      // A row that has no email either is one of those of its name, when the file has as many
      if (!row.recordId && called) { const same = namesakes(row, called).filter((r) => isBlank(r.values[byValue.attr.id])); if (!all.length || same.length === 1) byName(row, called, same, all.length ? 1 : rowsCalled.get(key(called)) ?? 1, bad); }
      if (!all.length && !row.recordId && options.mode === "update") bad(byValue.cols[0].col, `No ${byValue.attr.title.toLowerCase()} to find the record by`, true);
    } else if (options.match === "$name") {
      row.matchValue = called || null;
      if (row.recordId) { /* by its old ID */ }
      else if (!called) { if (options.mode === "update") bad(ownLane?.cols[0].col ?? null, "No name to find the record by", true); }
      else byName(row, called, namesakes(row, called), rowsCalled.get(key(called)) ?? 1, bad);
    } else if (old && !keys.length && options.mode === "update") bad(old.cols[0].col, `No ${old.attr.title} to find the record by`, true);
    // now it's known whose links these are, a name two share may be the one it's linked to already
    if (found.some((f) => f.maybe)) tell(row, found, row.recordId, bad);

    row.outcome = row.recordId ? (options.mode === "create" ? "skip" : "update") : options.mode === "update" ? "skip" : "create";
    const stood: Id[] = [];
    if (row.outcome === "create") {
      const says = (l: Lane) => l.scope === "object" && l !== plan.oldLane && (!isBlank(row.values[l.attr.id]) || row.pending.some((p) => p.scope === "object" && p.attr === l.attr.id));
      if (filled && !plan.lanes.some(says)) bad(null, `There's nothing in this row to make a ${env.object.singular.toLowerCase()} from`, true);
      for (const [id, v] of Object.entries(options.fixed)) if (v !== undefined && row.values[id] === undefined && !row.pending.some((p) => p.attr === id)) {
        row.values[id] = v;                      // (null: nothing, though new ones usually get something)
        if (v === null) continue;
        stood.push(id);
        for (const c of plan.lanes.find((l) => l.attr.id === id)?.cols ?? []) for (const p of row.problems) if (p.col === c.col && !p.fatal) p.stoodIn = true;
      }
      for (const a of required) if (isBlank(row.values[a.id]) && (a.defaultValue === null || row.values[a.id] === null) && !row.pending.some((p) => p.attr === a.id)) bad(null, `${a.title} is required`, true);
      if (work && env.object.id === work.people.id && isBlank(row.values[work.company.id]) && !row.pending.some((p) => p.attr === work.company.id)) {
        // a new person at a company's address: its own company, unless the row names another that can't be linked
        const told = plan.lanes.some((l) => l.attr.id === work.company.id && row.problems.some((p) => l.cols.some((c) => c.col === p.col))), at = told ? null : work.of(row.values);
        if (at?.id) row.values[work.company.id] = [at.id];
        else if (at) { row.pending.push({ scope: "object", attr: work.company.id, keys: [at.key!] }); found.push(at); }
        else if (!isBlank(row.values[work.mail.id])) row.values[work.company.id] = null;      // (or the database would see to it, without a word)
      }
    } else if (row.outcome === "update") {
      const here = known.own.records.get(row.recordId!)?.values, had = so.get(row.recordId!), was = had?.values ?? here ?? {}, untouched = new Set<Lane>();
      for (const l of plan.lanes) {
        const id = l.attr.id;
        if (l.scope !== "object") continue;
        if (here && asExported(l, cells, here[id])) { untouched.add(l); stays(l, was[id], row, row.values, found); continue; }
        // an earlier row left it to what new ones get, and this one says
        if (had?.stood.has(id) && (!isBlank(row.values[id]) || row.pending.some((p) => p.attr === id))) { had.stood.delete(id); const n_ = (out.stood.get(id) ?? 1) - 1; if (n_) out.stood.set(id, n_); else out.stood.delete(id); continue; }
        // several rows about one record: the first to say something wins, starting with its name, and the rest only add to it
        const waiting = had?.keys.get(id) ?? [];
        if (had && options.match !== "$record_id" && !l.attr.multi && l !== old && (!isBlank(was[id]) || waiting.length)) {
          if (row.values[id] !== undefined || row.pending.some((p) => p.attr === id)) { if (isBlank(was[id])) delete row.values[id]; else row.values[id] = was[id]; }
          row.pending = row.pending.filter((p) => p.attr !== id);
          for (const f of found.filter((f) => f.attr === id && f.key)) found.splice(found.indexOf(f), 1);
          continue;
        }
        if (l === old) { if (!isBlank(row.values[id])) row.values[id] = joinIds(was[id], row.values[id]); continue; }
        if (waiting.length && (row.values[id] !== undefined || row.pending.some((p) => p.attr === id))) { const p = row.pending.find((x) => x.attr === id); if (p) p.keys = [...new Set([...waiting, ...p.keys])]; else row.pending.push({ scope: "object", attr: id, keys: waiting }); }
        if (l.attr.type === "record") sameLinks(row, id, was[id]);
        // the name was emptied, and only the ID of what it's linked to now is left beside it: an empty cell like any other
        if (l.attr.type === "record" && onlyIds(l, cells) && Array.isArray(was[id]) && was[id].some((x) => linkedRecord(x)?.name) && [row.values[id] ?? []].flat().every((x) => (was[id] as Id[]).includes(x as Id))) { delete row.values[id]; cleared.push(l); continue; }
        // what it already has stays, and the file's is added to it
        const wait = row.pending.some((p) => p.attr === id);
        if (l.attr.multi && (several === "add" || l === plan.matchLane || had) && Array.isArray(was[id]) && was[id].length && (Array.isArray(row.values[id]) || wait)) row.values[id] = [...new Set([...(was[id] as string[]), ...((row.values[id] as string[] | undefined) ?? [])])];
      }
      if (options.emptyCells === "clear" && (!had || options.match === "$record_id")) for (const l of cleared) if (l.scope === "object" && l !== plan.matchLane && l !== old && !l.attr.required && !untouched.has(l)) row.values[l.attr.id] = null;
    }
    let enter: (() => void) | null = null, listed = !env.listId, another = false;
    if (env.listId && row.outcome !== "skip") {
      const update = options.already === "update", here = update ? known.entries?.get(row.recordId ?? "") ?? [] : [], lanes = plan.lanes.filter((l) => l.scope === "list"), said = (v: Values) => lanes.filter((l) => asExported(l, cells, v[l.attr.id]));
      const ids = plan.placeLane?.attr.id, id_ = update && ids ? String(row.entry[ids] ?? "") : "", rec = row.recordId ?? `row:${n}`;
      const mine = places.get(rec) ?? places.set(rec, new Map()).get(rec)!, slot = update ? key(id_) : `#${n}`, had = mine.get(slot);
      if (id_) row.place = id_;
      const it = had ? had.it : id_ ? placeOf(here, id_, (v) => v[ids!], adopted) : here.find((v) => said(v).length === lanes.length) ?? here[0];
      if (it) for (const l of said(it)) stays(l, it[l.attr.id], row, row.entry, found);
      const stood = new Set<Id>(had?.stood);
      // several rows about one place: the first to say something wins, as it does for the record itself
      if (had) for (const l of lanes) { const id = l.attr.id; if (isBlank(row.entry[id])) continue; if (stood.delete(id) || isBlank(had.said[id])) continue; if (l.attr.multi && Array.isArray(had.said[id]) && Array.isArray(row.entry[id])) row.entry[id] = [...new Set([...(had.said[id] as string[]), ...(row.entry[id] as string[])])]; else delete row.entry[id]; }
      // what new ones get is for new places only
      else if (!it) for (const [id, v] of Object.entries(options.fixedEntry)) if (v !== null && v !== undefined && row.entry[id] === undefined) { row.entry[id] = v; stood.add(id); }
      for (const a of requiredEntry) if (isBlank(row.entry[a.id] ?? had?.said[a.id] ?? it?.[a.id]) && a.defaultValue === null && !row.pending.some((p) => p.attr === a.id)) bad(null, `${a.title} is required in this list`, true);
      const now_ = { ...it, ...had?.said };
      listed = (!!it || !!had) && !row.pending.some((p) => p.scope === "list") && Object.entries(row.entry).every(([id, x]) => alike(x, now_[id]));
      another = !!id_ && !had && mine.size > 0;
      if (another) row.another = true;
      enter = () => { if (it && id_) adopted.add(it); mine.set(slot, { it, said: { ...had?.said, ...row.entry }, stood }); };
    }
    if (row.outcome === "create" || row.outcome === "update") {
      const was = row.outcome === "update" ? so.get(row.recordId!)?.values ?? known.own.records.get(row.recordId!)?.values : undefined;
      for (const { rule, attr, when } of rules) {
        const broken = (v: Values, coming: boolean) => {
          if (!when({ record: { id: row.recordId ?? "new", objectId: env.object.id, name: called, values: v } as CrmRecord, entry: null })) return false;
          if (coming && row.pending.some((p) => p.attr === attr.id)) return rule.must === "empty";
          const x = v[attr.id];
          return rule.must === "filled" ? isBlank(x) : rule.must === "empty" ? !isBlank(x) && x !== false : isBlank(x) || !(Array.isArray(x) ? x : [String(x)]).every((y) => rule.values.includes(y as string));
        };
        if (!broken({ ...(was ?? defaults), ...row.values }, true) || (was && !(attr.id in row.values) && broken(was, false))) continue;
        const from = plan.lanes.find((l) => l.scope === "object" && l.attr.id === attr.id)?.cols[0]?.col ?? null, need = rule.must === "filled" ? "needs a value" : rule.must === "empty" ? "has to be empty" : "can't have this value";
        bad(from, `${from === null ? `${attr.title} ` : ""}${need}${rule.name.trim() ? ` (${rule.name.trim()})` : ""}`, true);
      }
    }
    if (row.problems.some((p) => p.fatal)) row.outcome = "problem";
    const at = row.recordId ?? `row:${n}`, before = so.get(at), here = known.own.records.get(at)?.values, now = row.outcome === "update" && listed && !row.pending.length ? before?.values ?? here : undefined;
    if (now && Object.entries(row.values).every(([id, v]) => alike(v, now[id]))) { row.outcome = "skip"; row.same = true; if (here) out.counts.same++; }
    out.counts[row.outcome]++;
    out.rows.push(row);
    if (row.outcome !== "create" && row.outcome !== "update" && !row.same) return;
    enter?.();
    keepLinks(row, found);
    if (before) { if (another) out.again++; else out.repeats++; }
    else if (row.outcome === "create" && called) { const k = key(called); if (names.has(k)) out.namesakes++; else names.add(k); }
    if (row.outcome === "create") for (const id of stood) out.stood.set(id, (out.stood.get(id) ?? 0) + 1);
    const waits = new Map(before?.keys);
    for (const p of row.pending) if (p.scope === "object") waits.set(p.attr, p.keys);
    so.set(at, { values: { ...(before?.values ?? here), ...row.values }, keys: waits, stood: before?.stood ?? new Set(row.outcome === "create" ? stood : []) });
    for (const k of keys) if (!seen.has(k)) seen.set(k, at);
    whole.set(text, n);
  }, opts);
  worksAt();
  // a company named on one row and given a website on another is one company
  const strong = new Map<string, string>(), renamed = new Map<string, string>();
  for (const l of out.newLinks.values()) if (l.matchBy) { const k = `${l.objectId}|$name|${key(l.label)}`; if (!strong.has(k)) strong.set(k, l.key); }
  for (const [k, l] of [...out.newLinks]) {
    const to = l.matchBy ? undefined : strong.get(k), into = to ? out.newLinks.get(to)! : undefined;
    if (!to || !into) continue;
    // whichever was first in the file says it first
    const [one_, two] = l.first < into.first ? [l, into] : [into, l], values: Values = {}, clashes = [...one_.clashes, ...two.clashes];
    gather(values, clashes, one_.values, one_.first, l.objectId); gather(values, clashes, two.values, two.first, l.objectId);
    Object.assign(into, { values, clashes, rows: into.rows + l.rows, first: one_.first });
    renamed.set(k, to); out.newLinks.delete(k);
  }
  if (renamed.size) for (const row of out.rows) for (const p of row.pending) p.keys = [...new Set(p.keys.map((k) => renamed.get(k) ?? k))];
  // one that can't be made for want of something it must have: the rows go in without it
  const short = new Map<string, string>();
  for (const l of out.newLinks.values()) { const need = env.attrsOf(l.objectId).filter((a) => a.required && !a.archived && a.defaultValue === null && isBlank(l.values[a.id])); if (need.length) short.set(l.key, `“${cut(l.label)}” can't be added: ${need.map((a) => a.title.toLowerCase()).join(" and ")} ${need.length === 1 ? "is" : "are"} missing`); }
  if (short.size) {
    for (const k of short.keys()) out.newLinks.delete(k);
    for (const row of out.rows) for (const p of row.pending) for (const k of p.keys.filter((x) => short.has(x))) {
      p.keys = p.keys.filter((x) => x !== k);
      if (row.outcome === "create" || row.outcome === "update") { row.problems.push({ col: plan.lanes.find((l) => l.attr.id === p.attr)?.cols[0].col ?? null, message: short.get(k)!, fatal: false }); out.counts.blanked++; }
    }
    for (const row of out.rows) if (row.pending.some((p) => !p.keys.length)) row.pending = row.pending.filter((p) => p.keys.length);
  }
  // the ones that are here: only what changes is saved
  for (const [id, f] of [...out.fills]) {
    const had = known.links.get(f.objectId)!.records.get(id)!.values, values: Values = {};
    for (const [a, v] of Object.entries(f.values)) {
      const was = had[a];
      if (isBlank(was)) values[a] = v;
      else if (alike(was, v) || (Array.isArray(was) && Array.isArray(v) && v.every((x) => was.includes(x)))) continue;
      else if (options.linked === "replace") values[a] = Array.isArray(was) && Array.isArray(v) && several === "add" ? [...new Set([...was, ...v])] : v;
      else f.differs.push(a);
    }
    f.values = values;
    if (!Object.keys(values).length && !f.differs.length && !f.clashes.length) out.fills.delete(id);
  }
  return out;

  /** The words in a cell, as someone may have put them right. Names and places are read from the words, so theirs are swapped here. */
  function textIn(c: Lane["cols"][number], cells: string[], attr?: Attribute): string {
    const t = amountText(cells, c.col, c.money), said = t ? swapOf(c.plan, t) : undefined;
    if (said?.value === null) return "";
    return said && (attr?.type === "name" || attr?.type === "location") && typeof said.value === "string" ? said.value : t;
  }
  /** Reads what a row says for one attribute. False: nothing. */
  function readInto(lane: Lane, cells: string[], into: Values, bad: Bad): boolean {
    const { attr } = lane;
    const texts = lane.cols.map((c) => { const t = textIn(c, cells, attr); return t && !(attr.type !== "text" && attr.type !== "name" && isNothing(t)) ? t : ""; });
    if (texts.every((t) => !t)) return false;

    if (attr.type === "name" && lane.cols.some((c) => c.part && c.part !== "full")) {
      const get = (p: Part) => { const i = lane.cols.findIndex((c) => c.part === p); return i < 0 ? "" : texts[i]; };
      const full = get("full");
      const guess: NameValue = full ? personName(full) : { first: "", last: "", full: "" };
      const first = get("first") || guess.first, last = get("last") || guess.last;
      into[attr.id] = { first, last, full: full || `${first} ${last}`.trim() };
      return true;
    }
    if (attr.type === "location") {
      const v: LocationValue = {};
      lane.cols.forEach((c, i) => {
        const t = texts[i];
        if (!t) return;
        if (!c.part || c.part === "full") {
          const r = norm(attr, t, t);
          if ("error" in r) bad(c.col, r.error, undefined, clean(cells[c.col])); else Object.assign(v, typeof r.value === "object" && r.value && !Array.isArray(r.value) ? r.value : { line1: t });
        } else if (c.part === "country") {
          const code = countryCode(t);
          if (code) v.country = code; else bad(c.col, `“${cut(t)}” isn't a country Kanbo knows`, undefined, clean(cells[c.col]));
        } else v[c.part as "line1" | "city" | "region" | "postcode"] = t;
      });
      if (Object.keys(v).length) into[attr.id] = v;
      return true;
    }

    const values: string[] = [];
    let single: Value | null = null;
    lane.cols.forEach((c, i) => {
      const t = texts[i];
      if (!t) return;
      if (attr.type === "select" || attr.type === "status") {
        const known_ = options_.get(lane)!;
        if (c.part === "outcome") {              // it only says won or lost: the stage that means that wins over the one it got to
          const end = /^(won|lost)$/i.exec(t)?.[1].toLowerCase(), ends = end ? [...(attr.config.options ?? []).filter((o) => !o.archived), ...lane.newOptions.values()].filter((o) => o.outcome === end) : [];
          if (ends.length) values.unshift(ends[0].id);
          return;
        }
        const whole = untail(t, c.tail);
        for (const p of swapOf(c.plan, whole) ? [whole] : pickPieces(attr, whole, known_)) {
          const said = swapOf(c.plan, p), to = said && standIn(lane, said);
          if (to !== undefined) { if (to !== null) values.push(String(to)); continue; }
          const id = known_.of(p) ?? lane.newOptions.get(loose(p))?.id;
          if (id) values.push(id); else bad(c.col, `“${cut(p)}” isn't an option in ${attr.title}`, undefined, p);
        }
        return;
      }
      const parts = swapOf(c.plan, t) ? [t] : pieces(attr, t);
      const read = parts.map((p): Read => { const said = swapOf(c.plan, p), to = said && standIn(lane, said); return to !== undefined ? { value: to } : readValue(attr, p, c.plan, env); });
      if (read.length > 1 && read.every((r) => "error" in r)) {      // none of it reads: say so once, about the whole cell
        const r = readValue(attr, t, c.plan, env);
        bad(c.col, "error" in r ? r.error : `“${cut(t)}” can't be read`, undefined, t);
        return;
      }
      for (const [k, r] of read.entries()) {
        // an amount in another currency reads well enough, so the row itself is never lost over it
        if ("error" in r) bad(c.col, r.error, r.foreign ? false : undefined, parts[k], r.foreign);
        else if (r.value !== null) { if (attr.multi) values.push(String(r.value)); else single ??= r.value; }
      }
    });
    if (attr.type === "select" || attr.type === "status" || attr.multi) { if (values.length) into[attr.id] = attr.multi ? [...new Set(values)] : values[0]; }
    else if (single !== null) into[attr.id] = single;
    return true;
  }
  /** What's to stand in for a value; undefined when that's no longer possible (its option or its record has gone). */
  function standIn(lane: Lane, r: Replacement): Value | null | undefined {
    const { attr } = lane;
    if (r.option) return options_.get(lane)!.of(r.option.title) ?? lane.newOptions.get(loose(r.option.title))?.id;
    const v = r.value;
    if (v === null || v === undefined) return v;
    if (attr.type === "select" || attr.type === "status") return (attr.config.options ?? []).some((o) => o.id === v) ? v : undefined;
    if (attr.type === "user") return env.members.some((m) => m.id === v && m.role !== "guest") ? v : undefined;
    if (attr.type === "number" || attr.type === "currency" || attr.type === "rating") return typeof v === "number" ? v : undefined;
    if (attr.type === "checkbox") return typeof v === "boolean" ? v : undefined;
    const n = norm(attr, v, String(v));
    return "error" in n ? undefined : n.value;
  }
  function nameIn(cells: string[]): string {
    const at = (p: Part) => { const c = ownLane!.cols.find((x) => (x.part ?? "full") === p); return c ? textIn(c, cells, own) : ""; };
    const full = at("full"), split = `${at("first")} ${at("last")}`.trim();
    return own!.type === "name" && full && !split ? personName(full).full : full || split;
  }
  /** The record a row is about: one that's here (saved by its ID), or the one an earlier row makes. */
  function is(row: CheckedRow, at: string): void { row.recordId = at; if (!at.startsWith("row:")) { row.byId = true; claimed.add(at); } }
  /** One of the records of this name, when there's nothing surer to go by: the one most like the row. More of them than rows: nobody can tell. */
  function byName(row: CheckedRow, name: string, same: CrmRecord[], rows: number, bad: Bad): void {
    if (same.length > 1 && same.length > rows && options.mode !== "create") bad(ownLane!.cols[0].col, `${same.length} ${env.object.plural.toLowerCase()} are called “${cut(name)}”, so Kanbo can't tell which one this is`, true);
    else if (same.length) is(row, same.map((r) => ({ r, like: likeness(r, row) })).sort((a, b) => b.like - a.like)[0].r.id);
  }
  /** Is a record also the row's by its name, or by an email or a website? */
  function agrees(id: Id, row: CheckedRow): boolean {
    const r = known.own.records.get(id)!;
    return (!!own && !isBlank(row.values[own.id]) && key(labelOf(own, row.values[own.id])) === key(r.name)) || plan.lanes.some((l) => l.scope === "object" && l.attr.unique && [row.values[l.attr.id] ?? []].flat().some((x) => [r.values[l.attr.id] ?? []].flat().map(key).includes(key(x))));
  }
  /** Records of this name that could be this row: not taken by an earlier row, and not plainly someone else's (another company, another email, another ID where they came from). */
  function namesakes(row: CheckedRow, name: string): CrmRecord[] {
    return (known.own.all.get(key(name)) ?? []).filter((id) => !claimed.has(id)).map((id) => known.own.records.get(id)!).filter((r) => plan.lanes.every((l) => {
      if (l === old) { const had = oldIds(r.values[l.attr.id]).map(key), now = oldIds(row.values[l.attr.id]).map(key); return !had.length || !now.length || now.some((x) => had.includes(x)); }
      if (l.scope !== "object" || (l.attr.type !== "record" && !l.attr.unique) || (l.attr.type === "record" && l.attr.multi)) return true;
      const had = r.values[l.attr.id], now = row.values[l.attr.id];
      if (isBlank(had)) return true;
      if (isBlank(now)) return !row.pending.some((p) => p.attr === l.attr.id);
      const mine = new Set([now].flat().map(key));
      return [had].flat().some((x) => mine.has(key(x)));
    }));
  }
  function likeness(r: CrmRecord, row: CheckedRow): number {
    let n = 0;
    for (const [id, v] of Object.entries(row.values)) if (JSON.stringify(v) === JSON.stringify(r.values[id])) n++;
    return n;
  }
  /** Does a row still say, word for word, what an export writes for this value? Then nobody changed it, and it stays as it is:
   *  a file can't say which of two people of one name is meant, where a name splits, or the seconds. */
  function asExported(l: Lane, cells: string[], v: Value | null | undefined): boolean {
    return l.cols.every((c) => {
      if (c.part === "outcome" || (l.attr.type === "record" && (c.part || (c.by !== "$name" && c.by !== "$record_id"))) || Object.keys({ ...c.plan.replacements, ...c.plan.people }).length) return false;
      const { attr } = l, info = { type: attr.type, title: attr.title, attr, readOnly: false, multi: attr.multi };
      const half = (c.part === "first" || c.part === "last") && v && typeof v === "object" && !Array.isArray(v) ? (v as NameValue)[c.part] ?? "" : null;
      return clean(cells[c.col]) === (half ?? csvText({ info }, cellOf({ info, ...(c.by === "$record_id" ? { ids: true } : c.part && c.part !== "full" ? { part: c.part as ExportColumn["part"] } : {}) }, v, exporting))).trim();
    });
  }
  /** What's here already stays, whatever was made of the cell: no value, no new record to link to, no problem. */
  function stays(l: Lane, v: Value | null | undefined, row: CheckedRow, into: Values, found: Found[]): void {
    const id = l.attr.id, mine = (p: Problem) => l.cols.some((c) => c.col === p.col), ids = Array.isArray(v) ? v : [];
    if (isBlank(v)) delete into[id]; else into[id] = v!;
    row.pending = row.pending.filter((p) => p.attr !== id);
    out.counts.blanked -= row.problems.filter((p) => mine(p) && !p.fatal).length;
    row.problems = row.problems.filter((p) => !mine(p));
    // what else the row says about the company goes on the one it's linked to, when there's one
    found.filter((f) => f.attr === id).forEach((f, i) => { if (ids.length === 1 && !i) { f.id = ids[0]; delete f.key; } else found.splice(found.indexOf(f), 1); });
  }
  /** A link with its name's cell empty and an ID still beside it. */
  function onlyIds(l: Lane, cells: string[]): boolean { return l.cols.some((c) => c.by === "$record_id") && l.cols.some((c) => c.by !== "$record_id") && l.cols.every((c) => { const t = c.by === "$record_id" ? "" : textIn(c, cells); return !t || isNothing(t); }); }
  /** Two companies of one name: a link that already goes to one of them isn't moved to the other. */
  function sameLinks(row: CheckedRow, attr: Id, was: Value | null | undefined) {
    const now = row.values[attr];
    if (!Array.isArray(now) || !Array.isArray(was)) return;
    const nameOf = (id: Id) => { for (const l of known.links.values()) { const r = l.records.get(id); if (r) return key(r.name); } return undefined; };
    // "ACME" is the Acme Ltd it's linked to when their address is at Acme Ltd's website, though another company is called just that by now.
    // (Not by the ID of Kanbo's own export: there somebody has changed the name.)
    const sites = options.match === "$record_id" ? [] : hostsOf(row.values, env.attrs);
    const nearly = (w: Id, n: string) => { const r = linkedRecord(w); return !!r && plainName(r.name) === plainName(n) && hostsOf(r.values, env.attrsOf(r.objectId)).some((h) => sites.some((s) => sameSite(h, s))); };
    row.values[attr] = [...new Set(now.map((id) => { if (was.includes(id)) return id; const n = nameOf(id); return (n && was.find((w) => nameOf(w) === n || nearly(w, n))) || id; }))];
  }

  /** Several records have the name a row gives. The one that belongs with something else the row says is meant (a person at the row's company, a company
   *  at the domain of the row's address), or the one it's linked to already. Asked again with `bad` once the row's own record is known: then nobody
   *  can tell, nobody is linked, and it says so. */
  function tell(row: CheckedRow, found: Found[], self?: Id | null, bad?: Bad): void {
    if (!found.some((f) => f.maybe)) return;
    const mine = self ? known.own.records.get(self) : undefined, sites = [...hostsOf(row.values, env.attrs), ...(mine ? hostsOf(mine.values, env.attrs) : []), ...found.flatMap((f) => (f.key ? hostsOf(f.identity, env.attrsOf(f.objectId)) : []))];
    const holds = (a: CrmRecord | undefined, b: Id) => !!a && Object.values(a.values).some((v) => Array.isArray(v) && v.includes(b)), record = (id: Id) => linkedRecord(id) ?? known.own.records.get(id);
    for (let again = true; again;) {
      again = false;
      for (const f of found) {
        if (!f.maybe) continue;
        const linked = [mine?.values[f.attr] ?? []].flat() as Id[], others = [...(self && mine ? [self] : []), ...found.flatMap((x) => (x === f ? [] : x.id ? [x.id] : x.maybe ?? []))];
        const near = f.maybe.filter((id) => linked.includes(id)), by = near.length ? near : f.maybe.filter((id) => { const r = record(id); return others.some((o) => holds(r, o) || holds(record(o), id)) || (!!r && hostsOf(r.values, env.attrsOf(r.objectId)).some((h) => sites.some((s) => sameSite(h, s)))); });
        if (by.length !== 1) continue;
        f.id = by[0]; delete f.maybe; again = true;
      }
    }
    if (bad) for (const f of found.filter((x) => x.maybe)) {
      bad(f.col ?? null, `${f.maybe!.length} ${(env.objectOf(f.objectId)?.plural ?? "records").toLowerCase()} are called “${cut(f.label ?? "")}”, so Kanbo can't tell which one this is`, undefined, f.label);
      found.splice(found.indexOf(f), 1);
    }
    for (const lane of plan.lanes) if (lane.attr.type === "record" && lane.cols.length) { const its = found.filter((f) => f.attr === lane.attr.id); if (its.length) put(lane, row, its); }
  }
  /** What a row's links come to: the records that are here go in at once, the ones to make wait for run(). */
  function put(lane: Lane, row: CheckedRow, mine: Found[]): void {
    const { attr } = lane, into = lane.scope === "list" ? row.entry : row.values;
    const ids = [...new Set(mine.flatMap((f) => (f.id ? [f.id] : [])))], keys = mine.flatMap((f) => (f.key ? [f.key] : []));
    row.pending = row.pending.filter((p) => p.attr !== attr.id);
    if (ids.length) into[attr.id] = attr.multi ? ids : ids.slice(0, 1); else delete into[attr.id];
    if (keys.length) row.pending.push({ scope: lane.scope, attr: attr.id, keys });
  }
  /** Where new people work, by their address, as the database would have it: worked out here, so it can be said first, counted, and left out. */
  function workplaces() {
    const objects = [env.object, ...plan.lanes.flatMap((l) => (l.attr.type === "record" ? (l.attr.config.objects ?? []).flatMap((id) => env.objectOf(id) ?? []) : []))];
    const people = objects.find((o) => o.slug === "people"), attrs = people ? env.attrsOf(people.id) : [];
    const company = attrs.find((a) => a.slug === "company" && a.type === "record" && !a.archived), mail = attrs.filter((a) => a.type === "email" && !a.archived).sort((a, b) => a.position - b.position)[0];
    const there = company && env.objectOf(company.config.objects?.[0] ?? ""), theirs = there ? env.attrsOf(there.id) : [], domain = theirs.find((a) => a.slug === "domains" && a.type === "domain" && a.unique && !a.archived), name = theirs.find((a) => a.slug === "name" && a.type === "text" && !a.archived);
    if (!people || !company || !mail || !there || !domain) return null;
    const make = options.fromAddress !== false && env.addresses?.make !== false && levelFor(env, domain) >= 2 && !theirs.some((a) => a.required && !a.archived && a.defaultValue === null && a !== domain && a !== name && !["name", "domains"].includes(a.slug));
    const index = known.links.get(there.id)?.by.get(domain.id);
    return { people, company, mail, of(values: Values): Found | null {
      const all = hostsOf(values, [mail]), base = { attr: company.id, objectId: there.id, more: {}, identity: {} };
      const id = all.flatMap(above).map((h) => index?.get(h)).find(Boolean);
      if (id) return { ...base, id };
      const host = make ? ([values[mail.id] ?? []].flat() as string[]).map(workDomain).find((h) => h && !env.addresses?.keepOut.some((x) => x === h || all.includes(x))) : undefined;
      if (!host) return null;
      const label = companyNameFrom(host);
      return { ...base, key: `${there.id}|${domain.id}|${host}`, label, matchBy: domain.id, byAddress: true, identity: { ...(name ? { [name.id]: label } : {}), [domain.id]: domain.multi ? [host] : host } };
    } };
  }
  /** New people the rows link to have addresses too. */
  function worksAt(): void {
    if (!work) return;
    for (const l of [...out.newLinks.values()]) {
      if (l.objectId !== work.people.id || !isBlank(l.values[work.company.id])) continue;
      // on a row about a company they join that one
      const inverse = env.attrsOf(env.object.id).some((a) => a.id === l.attrId && a.config.inverse === work.company.id), at = inverse ? null : work.of(l.values);
      if (at?.id) { l.values[work.company.id] = [at.id]; continue; }
      l.values[work.company.id] = null;
      if (!at?.key) continue;
      const co = out.newLinks.get(at.key) ?? { key: at.key, objectId: at.objectId, attrId: work.company.id, label: at.label!, values: at.identity, matchBy: at.matchBy ?? null, rows: 0, first: l.first, clashes: [], byAddress: true };
      co.rows += l.rows;
      out.newLinks.set(at.key, co);
      l.worksAt = { attr: work.company.id, key: at.key };
    }
  }

  /** Who or what a row links to: records that are here, ones that will be made, and names that several have. */
  function links(lane: Lane, cols: Lane["cols"], cells: string[], row: CheckedRow, bad: Bad): Found[] {
    const { attr } = lane;
    const objectIds = attr.config.objects ?? [];
    const target = objectIds[0];
    if (!target) return [];
    const other = env.attrsOf(target), na = nameAttr(other);
    const objName = (env.objectOf(target)?.singular ?? "record").toLowerCase();
    const people = na?.type === "name", mail = other.find((a) => a.type === "email" && a.unique && !a.archived);
    const isHere = (name: string) => firstHit(objectIds, (l) => l.name.get(key(name))) !== undefined;
    interface Piece { col: number; by?: Attribute; text: string; /** someone said which record this is */ to?: Id }
    // an export has the IDs beside the names. An ID says which one of a name is meant, for as long as the name is that record's:
    // where somebody has changed the name, the name goes. An ID that isn't here says nothing.
    const beside = cols.filter((c) => c.by === "$record_id"), given = beside.flatMap((c) => textIn(c, cells).split(/[\s;,|]+/)).filter((id) => objectIds.some((o) => known.links.get(o)?.ids.has(id)));
    const called = (id: Id) => key(linkedRecord(id)?.name ?? ""), theirs = (name: string): Id[] => { const i = given.findIndex((id) => called(id) === key(name)); return i < 0 ? [] : given.splice(i, 1); };
    // a first and a last name in columns of their own are one name
    const halves = cols.filter((c) => c.part), whole = halves.length ? ["first", "last"].map((p) => { const c = halves.find((x) => x.part === p), t = c ? textIn(c, cells) : ""; return isNothing(t) ? "" : t; }).filter(Boolean).join(" ") : "";
    const parts: Piece[][] = [...cols.filter((c) => !c.part && !beside.includes(c)).map((c): Piece[] => {
      const t = textIn(c, cells);
      const by = c.by && c.by !== "$name" ? other.find((a) => a.id === c.by) : undefined;
      // just as they were written, whatever is in the names ("Smith; Jones LLP")
      if (given.length && !by && !swapOf(c.plan, t) && given.map(called).filter(Boolean).join("; ") === key(t)) return given.splice(0).map((to) => ({ col: c.col, text: t, to }));
      const list = !t || isNothing(t) ? [] : !attr.multi || swapOf(c.plan, t) ? [t] : by ? t.split(/\s*[;,|\n]\s*/).filter(Boolean) : namesIn(t, people, isHere);
      return list.flatMap((text): Piece[] => {
        const v = swapOf(c.plan, text)?.value;
        if (v === null) return [];
        const to = Array.isArray(v) ? v.filter((id) => objectIds.some((o) => known.links.get(o)?.ids.has(id))) : by || v !== undefined ? [] : theirs(text);
        return to.length ? to.map((id) => ({ col: c.col, by, text, to: id })) : [{ col: c.col, by, text }];
      });
    }), ...(whole ? [[{ col: halves[0].col, text: whole }]] : [])].filter((p) => p.length);
    // IDs with no name to go by: a file that has nothing else, or a record without one among several
    const worded = cols.some((c) => !beside.includes(c) && clean(cells[c.col]));
    const alone = !worded ? given : attr.multi && parts.length ? given.filter((id) => !called(id)) : [];
    if (!parts.length && !alone.length) { if (!worded) bad(beside[0].col, `No ${objName} here has this ID`); return []; }
    // one company described by several columns (name and website) is one link; lists of several stand on their own
    const groups = !parts.length ? [] : parts.every((p) => p.length === 1) ? [parts.map((p) => p[0])] : parts.flatMap((p) => p.map((x) => [x]));
    const out_: Found[] = [];
    const hits = (id: Id) => { if (!out_.some((f) => f.id === id)) { const f: Found = { attr: attr.id, objectId: target, id, more: {}, identity: {} }; out_.push(f); return f; } return out_.find((f) => f.id === id)!; };
    alone.forEach(hits);
    for (const cells_ of groups) {
      const told = cells_.find((c) => c.to);
      if (told) { hits(told.to!); continue; }
      // "Grace Mbeki (grace@northpeak.io)" is a name and an email
      const g = cells_.flatMap((c) => { const m = mail && !c.by ? NAME_AND_EMAIL.exec(c.text) : null; return m ? [{ ...c, by: mail, text: m[2] }, ...(m[1] ? [{ ...c, by: undefined, text: m[1] }] : [])] : [c]; }).sort((a, b) => Number(!a.by) - Number(!b.by));
      let hit: Id | undefined;
      const values: Values = {};
      let matchBy: Id | null = null, k = "", label = "", shown = "";
      let broken = false, maybe: Id[] = [];
      for (const { col, by, text } of g) {
        if (by) {
          // one company with two domains in the cell is still one company
          const all = (by.multi ? text.split(/\s*[;,|\n]\s*/).filter(Boolean) : [text]).map((t) => readValue(by, by.type === "domain" && t.includes("@") && !t.includes("/") ? t.split("@")[1] : t, { order: "dmy", decimal: "." }, env));
          const wrong = all.find((r): r is { error: string } => "error" in r);
          const good = all.flatMap((r) => ("value" in r && r.value !== null ? [String(r.value)] : []));
          if (wrong && !good.length) { bad(col, wrong.error, undefined, text); broken = true; continue; }
          if (!good.length) continue;
          for (const v of good) hit ??= firstHit(objectIds, (l) => l.by.get(by.id)?.get(key(v)));
          values[by.id] = by.multi ? good : good[0];
          if (!k) { k = `${target}|${by.id}|${key(good[0])}`; matchBy = by.id; label = good[0]; }
        } else {
          // with a website or an email in hand, a name alone doesn't decide which company it is
          // (unless the only one of that name has none)
          if (!hit && matchBy) { const same = known.links.get(target)?.all.get(key(text)) ?? []; if (same.length === 1 && isBlank(known.links.get(target)!.records.get(same[0])?.values[matchBy])) hit = same[0]; }
          if (!hit && !matchBy) {
            const all = env.objectOf(target) && known.links.get(target)?.ids.has(text) ? [text] : objectIds.flatMap((o) => known.links.get(o)?.all.get(key(text)) ?? []);
            if (all.length > 1) maybe = all; else hit = all[0] ?? nearly(text);
          }
          if (na) values[na.id] = nameValue(na, text);
          if (k) shown = text;
          if (!k) k = `${target}|$name|${key(text)}`;
          if (!matchBy) label = text;
        }
      }
      if (hit) { const f = hits(hit); if (vias.has(attr.id)) for (const [a, v] of Object.entries(values)) if (a !== na?.id) f.identity[a] ??= v; continue; }
      if (maybe.length) { out_.push({ attr: attr.id, objectId: target, maybe, label, col: g[0].col, more: {}, identity: {} }); continue; }
      if (!k) { if (!broken) bad(g[0].col, "Nothing to link to"); continue; }
      if (!options.createLinks[attr.id]) { bad(g[0].col, `No ${objName} here is called “${cut(shown || label)}”`, undefined, cells_[0].text); continue; }
      if (na && values[na.id] === undefined) values[na.id] = nameValue(na, matchBy && other.find((a) => a.id === matchBy)?.type === "email" ? nameFromEmail(label) : matchBy ? nameFromDomain(label) : label);
      if (!out_.some((f) => f.key === k)) out_.push({ attr: attr.id, objectId: target, key: k, label: shown || label, matchBy, more: {}, identity: values });
    }
    return out_;

    /** "ACME", on a row whose address is at acme.co, where that's Acme Ltd's: the same company. */
    function nearly(text: string): Id | undefined {
      const site = other.find((a) => a.type === "domain" && a.unique && !a.archived), at = site && hostsOf(row.values, env.attrs).flatMap(above).map((h) => known.links.get(target)?.by.get(site.id)?.get(h)).find(Boolean);
      return at && plainName(linkedRecord(at)?.name ?? "") === plainName(text) ? at : undefined;
    }
  }
  /** The first row to say something wins; attributes that hold several gather them all. */
  function gather(values: Values, clashes: Clash[], more: Values, n: number, objectId: Id): void {
    for (const [id, v] of Object.entries(more)) {
      const had = values[id];
      if (isBlank(v)) continue;
      if (isBlank(had)) values[id] = v;
      else if (Array.isArray(had) && Array.isArray(v)) values[id] = [...new Set([...had, ...v])];
      else if (!alike(had, v) && env.attrsOf(objectId).find((a) => a.id === id)?.type !== "name") { const c = clashes.find((x) => x.attr === id); if (c) c.times++; else clashes.push({ attr: id, kept: had!, other: v!, n, times: 1 }); }
    }
  }
  /** What this row adds to the records it links to, once it's known that the row counts. */
  function keepLinks(row: CheckedRow, found: Found[]): void {
    for (const f of found) {
      if (f.key) {
        const link: NewLink = out.newLinks.get(f.key) ?? { key: f.key, objectId: f.objectId, attrId: f.attr, label: f.label!, values: {}, matchBy: f.matchBy ?? null, rows: 0, first: row.n, clashes: [], ...(f.byAddress ? { byAddress: true } : {}) };
        link.rows++;
        if (!f.byAddress && link.byAddress) { delete link.byAddress; link.label = f.label!; link.values = {}; }      // a row names it after all
        for (const [a, v] of Object.entries(f.identity)) link.values[a] ??= v;
        gather(link.values, link.clashes, f.more, row.n, f.objectId);
        out.newLinks.set(f.key, link);
      } else if (vias.has(f.attr) && options.linked !== "leave") {
        const had = known.links.get(f.objectId)?.records.get(f.id!);
        if (!had) continue;
        const fill = out.fills.get(f.id!) ?? { recordId: f.id!, objectId: f.objectId, label: had.name, values: {}, rows: 0, first: row.n, clashes: [], differs: [] };
        fill.rows++;
        for (const [a, v] of Object.entries(f.identity)) if (isBlank(had.values[a])) fill.values[a] ??= v;
        gather(fill.values, fill.clashes, f.more, row.n, f.objectId);
        out.fills.set(f.id!, fill);
      }
    }
  }
  function firstHit(objectIds: Id[], find: (l: Lookup) => Id | undefined): Id | undefined {
    for (const id of objectIds) { const l = known.links.get(id); const hit = l && find(l); if (hit) return hit; }
    return undefined;
  }
}

/** What a new record gets when nobody says: the attribute's own default, as the database fills it in. Undefined: it has none. */
export function usualValue(a: Attribute, env: Pick<ImportEnv, "me">): Value | undefined {
  const d = a.defaultValue;
  if (d === null || d === undefined || d === false) return undefined;
  if (typeof d !== "object" || Array.isArray(d) || !("token" in d)) return d as Value;
  if (d.token === "me") return a.multi ? [env.me] : env.me;
  return a.type === "timestamp" ? new Date().toISOString() : new Date().toLocaleDateString("en-CA");
}
/** Which records to load before check(): the object itself (to know new from existing) and the ones links point to. */
export function lookupsNeeded(plan: Plan, options: Pick<ImportOptions, "match">, env: ImportEnv): { own: boolean; uniques: Id[]; links: { objectId: Id; uniques: Id[] }[] } {
  const links = new Map<Id, Set<Id>>(), want = (o: Id) => links.get(o) ?? links.set(o, new Set()).get(o)!, told = (o: Id) => { for (const a of env.attrsOf(o)) if ((a.type === "email" || a.type === "domain") && a.unique && !a.archived) want(o).add(a.id); };
  for (const l of plan.lanes) if (l.attr.type === "record") for (const o of l.attr.config.objects ?? []) {
    want(o); told(o);
    for (const c of l.cols) if (c.by && c.by !== "$name" && c.by !== "$record_id") want(o).add(c.by);
  }
  // new people join the company their address belongs to: the ones being imported, and the ones rows link to
  for (const o of [env.object, ...[...links.keys()].flatMap((id) => env.objectOf(id) ?? [])]) if (o.slug === "people") for (const a of env.attrsOf(o.id)) if (a.slug === "company" && a.type === "record" && !a.archived) (a.config.objects ?? []).forEach(told);
  const old = options.match && options.match !== "$record_id" && plan.oldLane && !plan.oldLane.isNew ? [plan.oldLane.attr.id] : [];
  return {
    own: options.match !== null, uniques: [...new Set([...(options.match && options.match !== "$record_id" && options.match !== "$name" ? [options.match] : []), ...old])],
    links: [...links].map(([objectId, set]) => ({ objectId, uniques: [...set] })),
  };
}

/** Good attributes to recognise existing records by, best first. */
export function matchChoices(plan: Plan): (Attribute | "$record_id" | "$name")[] {
  const rank: Partial<Record<AttrType, number>> = { email: 0, domain: 0, phone: 2 };
  const attrs = plan.lanes.filter((l) => l.scope === "object" && l.attr.unique).map((l) => l.attr).sort((a, b) => (rank[a.type] ?? 1) - (rank[b.type] ?? 1));
  const named = plan.lanes.some((l) => l.scope === "object" && !l.attr.unique && (l.attr.slug === "name" || l.attr.type === "name"));
  // the old ID is looked at first whichever of these is chosen; alone, it's for files where nothing else can be relied on
  const old = plan.oldLane && !plan.oldLane.attr.unique ? [plan.oldLane.attr] : [];
  return [...(plan.idCol !== null ? ["$record_id" as const] : []), ...attrs, ...(named ? ["$name" as const] : []), ...old];
}

/* ============================================================ running */

export class ImportControl {
  private waiting: (() => void)[] = [];
  paused = false; stopped = false;
  onChange: (() => void) | null = null;
  pause() { if (this.stopped) return; this.paused = true; this.onChange?.(); }
  resume() { this.paused = false; this.release(); this.onChange?.(); }
  stop() { this.stopped = true; this.paused = false; this.release(); this.onChange?.(); }
  private release() { const w = this.waiting; this.waiting = []; w.forEach((f) => f()); }
  /** waits while paused; false once stopped */
  async gate(): Promise<boolean> {
    while (this.paused && !this.stopped) await new Promise<void>((r) => this.waiting.push(r));
    return !this.stopped;
  }
}

export type RunPhase = "setup" | "links" | "rows" | "done";
export interface RunProgress {
  phase: RunPhase; done: number; total: number;
  created: number; updated: number; skipped: number; failed: number;
  /** records made to link to */ links?: number;
  /** why it paused itself (the connection dropped) */
  trouble: string | null; /** ...and only a person can say it's right to go on: it may have saved */ unsure?: boolean;
  /** the last row of the file dealt with, and the attributes made so far */
  through: number; made: ReadonlyMap<string, Id>;
}
export interface Failure { n: number; col: number | null; message: string; /** the row went in without this value */ leftOut?: boolean; /** ...but with the one chosen for rows that don't say */ stoodIn?: boolean }
export interface ImportResult {
  created: Id[]; updated: Id[]; skipped: number;
  failures: Failure[];
  linksCreated: number; /** linked records that were here and gained something */ linksUpdated: number; entries: number;
  stopped: boolean; /** rows never reached (stopped, or a problem that would hit every row) */ left: number;
  fatal: string | null;
  /** the attributes it made: stand-in id → real id */
  made: Map<string, Id>;
}

/** New stages go in with the open ones: before the ones that end a deal. */
export function withNew(lane: Pick<Lane, "attr" | "newOptions">): AttrOption[] {
  const had = lane.attr.config.options ?? [], fresh = [...lane.newOptions.values()];
  const end = lane.attr.type === "status" ? had.findIndex((o) => o.outcome === "won" || o.outcome === "lost") : -1;
  return end < 0 ? [...had, ...fresh] : [...had.slice(0, end), ...fresh.filter((o) => o.outcome === "open"), ...had.slice(end), ...fresh.filter((o) => o.outcome !== "open")];
}
export const BATCH = 200;
export const transient = (e: unknown) => !(e instanceof CrmError) || e.code === "OFFLINE" || e.code === "UNKNOWN";
export const message = (e: unknown) => (e instanceof Error && e.message ? e.message : "That didn't save");

/** The database gave up on it, and undid it: fewer rows at a time will go in, the same ones again won't. */
export const tookTooLong = (e: unknown) => e instanceof CrmError && e.code === "UNKNOWN" && /too long/.test(e.message);
/** How many rows go at once: half as many each time that's more than the database can do in one go. */
export function pacer() {
  let size = BATCH;
  return { take: <T>(rows: readonly T[], from: number): T[] => rows.slice(from, from + size), slower: (e: unknown, n: number): boolean => { if (n < 2 || !tookTooLong(e)) return false; size = n >> 1; return true; } };
}

/** Tries again after the connection comes back; null when stopped meanwhile. With `many`, work that took too long is thrown back to be sent in smaller pieces. */
export const steadily = (control: ImportControl, trouble: () => string | null, say: (trouble: string | null, unsure: boolean) => void) => async <T>(work: () => Promise<T>, note = "", many = false): Promise<T | null> => {
  for (;;) {
    if (!(await control.gate())) return null;
    try { const v = await work(); if (trouble()) say(null, false); return v; }
    catch (e) {
      if (!transient(e) || (many && tookTooLong(e))) throw e;
      say(`${message(e)}${note}`, !!note);
      control.pause();
    }
  }
};

export async function run(q: {
  backend: CrmBackend; env: ImportEnv; plan: Plan; checked: Checked; options: ImportOptions; control: ImportControl;
  /** marks what it makes, so it can be undone later */ importId?: Id;
  /** wraps model changes so every screen hears about them (crm.act.model) */
  model<T>(fn: (b: CrmBackend) => Promise<T>): Promise<T>;
  onProgress(p: RunProgress): void;
}): Promise<ImportResult> {
  const { backend, env, plan, checked, options, control } = q;
  const { importId } = q;
  const rows = checked.rows.filter((r) => r.outcome === "create" || r.outcome === "update");
  const result: ImportResult = { created: [], updated: [], skipped: 0, failures: [], linksCreated: 0, linksUpdated: 0, entries: 0, stopped: false, left: 0, fatal: null, made: new Map() };
  for (const r of checked.rows) for (const p of r.problems) if (r.outcome === "problem" ? p.fatal : !p.fatal) if (r.outcome !== "skip") result.failures.push({ n: r.n, col: p.col, message: p.message, ...(p.fatal ? {} : { leftOut: true, ...(p.stoodIn ? { stoodIn: true } : {}) }) });
  const progress: RunProgress = { phase: "setup", done: 0, total: rows.length, created: 0, updated: 0, skipped: 0, failed: 0, trouble: null, through: -1, made: result.made };
  // rows it skips, or can't save, count once it's past them: the ones after are the next part's, when it's stopped and carried on
  const pass = passer(checked.rows);
  const tell = (more: Partial<RunProgress> = {}) => { Object.assign(progress, more); q.onProgress({ ...progress }); };
  tell();

  const steady = steadily(control, () => progress.trouble, (trouble, unsure) => tell({ trouble, unsure }));

  // ---- 1. attributes and options ----
  const realId = result.made;
  try {
    for (const lane of [...plan.lanes, ...plan.through]) {
      const { id, slug: _slug, workspaceId: _w, position: _p, ...a } = lane.attr;
      if (lane.isNew) {
        const saved = await steady(() => q.model((b) => b.saveAttribute({ ...a, config: { ...a.config, ...(lane.newOptions.size ? { options: [...lane.newOptions.values()] } : {}) } })));
        if (!saved) return finish(rows.length);
        realId.set(id, saved[0].id);
      } else if (lane.newOptions.size) {
        const saved = await steady(() => q.model((b) => b.saveAttribute({ id, config: { ...lane.attr.config, options: withNew(lane) } })));
        if (!saved) return finish(rows.length);
      }
    }
  } catch (e) { result.fatal = message(e); return finish(rows.length); }
  // (their columns in a list that has none: the import is what matters, so it goes on without them if need be)
  const shown = plan.lanes.filter((l) => l.scope === "list" && l.isNew && l !== plan.placeLane).map((l) => realId.get(l.attr.id)!);
  if (env.listId && shown.length) await q.model((b) => showFirst(b, env.object.workspaceId, env.listId!, shown)).catch(() => {});

  // ---- 2. linked records that don't exist yet ----
  const linkId = new Map<string, Id>(), linkError = new Map<string, string>();
  // companies first: people made for the same rows may work at them
  const links = [...checked.newLinks.values()].sort((a, b) => Number(!!a.worksAt) - Number(!!b.worksAt)), fills = [...checked.fills.values()].filter((f) => Object.keys(f.values).length);
  tell({ phase: "links", done: 0, total: links.length + fills.length });
  const groups = new Map<string, NewLink[]>();
  for (const l of links) { const k = `${l.objectId}|${l.matchBy ?? ""}|${l.worksAt ? "after" : ""}`; (groups.get(k) ?? groups.set(k, []).get(k)!).push(l); }
  const made = (l: NewLink): Values => { const co = l.worksAt && linkId.get(l.worksAt.key); return co ? { ...l.values, [l.worksAt!.attr]: [co] } : l.values; };
  let linked = 0;
  const pace = pacer();
  for (const [, group] of groups) for (let i = 0; i < group.length;) {
    const batch = pace.take(group, i);
    try {
      const res = await steady(() => backend.upsertRecords(batch[0].objectId, batch[0].matchBy, batch[0].matchBy ? "both" : "create", batch.map((l) => ({ values: made(l), ...(l.matchBy ? { matchValue: one(l.values[l.matchBy]) } : {}) })), "import", importId), "", batch.length > 1);
      if (!res) return finish(rows.length);
      batch.forEach((l, j) => { const r = at(res, j); if (r?.id && r.outcome !== "failed") { linkId.set(l.key, r.id); if (r.outcome === "created") result.linksCreated++; } else linkError.set(l.key, `“${cut(l.label)}” couldn't be added: ${r?.error ?? "it didn't save"}`); });
    } catch (e) { if (pace.slower(e, batch.length)) continue; batch.forEach((l) => linkError.set(l.key, `“${cut(l.label)}” couldn't be added: ${message(e)}`)); }
    linked += batch.length; i += batch.length;
    tell({ done: linked, links: result.linksCreated });
  }
  // ...and what the file fills in on the ones that are here
  const byObject = new Map<Id, LinkFill[]>();
  for (const f of fills) byObject.set(f.objectId, [...(byObject.get(f.objectId) ?? []), f]);
  for (const [objectId, all] of byObject) for (let i = 0; i < all.length;) {
    const batch = pace.take(all, i), lost = (f: LinkFill, why: string) => result.failures.push({ n: f.first, col: null, message: `${f.label} wasn't updated: ${why}`, leftOut: true });
    try {
      const res = await steady(() => backend.upsertRecords(objectId, "$record_id", "update", batch.map((f) => ({ values: f.values, matchValue: f.recordId })), "import", importId), "", batch.length > 1);
      if (!res) return finish(rows.length);
      batch.forEach((f, j) => { const r = at(res, j); if (r?.outcome === "updated") result.linksUpdated++; else lost(f, r?.error ?? "it didn't save"); });
    } catch (e) { if (pace.slower(e, batch.length)) continue; batch.forEach((f) => lost(f, message(e))); }
    linked += batch.length; i += batch.length;
    tell({ done: linked });
  }

  // ---- 3. the rows, and their places in the list ----
  tell({ phase: "rows", done: 0, total: rows.length });
  const entriesOf = new Map<Id, CrmEntry[]>(), placeAttr = plan.placeLane ? realId.get(plan.placeLane.attr.id) ?? plan.placeLane.attr.id : null;
  if (env.listId && options.already === "update") {
    try { const list = await steady(() => backend.entries(env.listId!)); if (!list) return finish(rows.length); for (const [id, all] of inPlaces(list)) entriesOf.set(id, all); }
    catch (e) { result.fatal = message(e); return finish(rows.length); }
  }
  const ready = (row: CheckedRow, scope: Scope): Values => {
    const out: Values = {};
    for (const [k, v] of Object.entries(scope === "list" ? row.entry : row.values)) out[realId.get(k) ?? k] = v;
    for (const p of row.pending) if (p.scope === scope) {
      const ids = p.keys.map((k) => linkId.get(k)).filter((x): x is Id => !!x);
      for (const k of p.keys) { const err = linkError.get(k); if (err) result.failures.push({ n: row.n, col: colOf(p.attr), message: err, leftOut: true }); }
      if (ids.length) out[p.attr] = [...new Set([...((out[p.attr] as string[] | undefined) ?? []), ...ids])];
    }
    return out;
  };
  const colOf = (attr: Id) => plan.lanes.find((l) => l.attr.id === attr)?.cols[0].col ?? null;
  const match = options.match;
  // names and old IDs aren't unique, so they're looked up here (check) and saved by ID; the rest of the rows are new
  const byKey = match === null || match === "$record_id" || plan.matchLane?.attr.unique ? match : null, mode = byKey ? options.mode : "create";
  // what became of each row, for the later ones about the same record
  const went = new Map<number, UpsertResult>(), kind = (r: CheckedRow) => (r.recordId?.startsWith("row:") ? "after" : r.byId ? "id" : "");

  for (let i = 0, next = 0; i < rows.length; i = next) {
    if (!(await control.gate())) return finish(rows.length - i);
    const batch = pace.take(rows, i);
    next = i + batch.length;
    const sent = batch.map((r): { values: Values; matchValue?: string } => ({ values: ready(r, "object"), ...(r.byId ? { matchValue: r.recordId! } : r.matchValue !== null && byKey ? { matchValue: r.matchValue } : {}) }));
    let res: UpsertResult[] | null = [];
    try {
      for (const [which, on, how] of [["id", "$record_id", "update"], ["", byKey, mode], ["after", "$record_id", "update"]] as const) {
        const at_ = batch.flatMap((r, j) => {
          if (kind(r) !== which) return [];
          const had = went.get(r.n);           // it's in: only the rest of its batch was too much in one go
          if (had) { res!.push({ ...had, row: j }); return []; }
          if (which !== "after") return [j];
          const id = went.get(Number(r.recordId!.slice(4)))?.id;
          if (id) { sent[j].matchValue = id; return [j]; }
          res!.push({ row: j, id: null, outcome: "failed", error: `An earlier row about the same ${env.object.singular.toLowerCase()} didn't go in, so this one didn't either` });
          return [];
        });
        if (!at_.length) continue;
        const got = await steady(() => backend.upsertRecords(env.object.id, on, how, at_.map((j) => sent[j]), "import", importId), on ? "" : ` Rows ${i + 1} to ${i + batch.length} may already be in: check before carrying on.`, batch.length > 1);
        if (!got) { res = null; break; }
        at_.forEach((j, k) => { const one_ = at(got, k); if (!one_) return; res!.push({ ...one_, row: j }); if (one_.id && one_.outcome !== "failed") went.set(batch[j].n, one_); });
      }
    }
    catch (e) {
      if (pace.slower(e, batch.length)) { next = i; continue; }
      // the same answer waits for every row: stop here rather than fail thousands one by one
      if (e instanceof CrmError && (e.code === "CRM_FORBIDDEN" || e.code === "CRM_NOT_FOUND" || e.code === "CRM_LIMIT")) { result.fatal = message(e); return finish(rows.length - i); }
      batch.forEach((r) => result.failures.push({ n: r.n, col: null, message: message(e) }));
      const by = pass(batch[batch.length - 1].n);
      tell({ done: i + batch.length, through: batch[batch.length - 1].n, skipped: progress.skipped + by.skipped, failed: progress.failed + by.failed + batch.length });
      continue;
    }
    if (!res) return finish(rows.length - i);
    const landed: { row: CheckedRow; id: Id }[] = [];
    let created = 0, updated = 0, skipped = 0, failed = 0;
    batch.forEach((row, j) => {
      const r = res!.find((x) => x.row === j);
      if (!r || r.outcome === "failed") { failed++; result.failures.push({ n: row.n, col: null, message: r?.error ?? "This row didn't save" }); return; }
      if (r.outcome === "skipped") { skipped++; return; }
      if (r.outcome === "created") { created++; if (r.id) result.created.push(r.id); } else { updated++; if (r.id) result.updated.push(r.id); }
      if (r.id) landed.push({ row, id: r.id });
    });
    if (env.listId && landed.length) failed += await placeIn(env.listId, landed);
    const by = pass(batch[batch.length - 1].n);
    skipped += by.skipped; failed += by.failed;
    tell({ done: i + batch.length, through: batch[batch.length - 1].n, created: progress.created + created, updated: progress.updated + updated, skipped: progress.skipped + skipped, failed: progress.failed + failed });
  }
  return finish(0);

  async function placeIn(listId: Id, landed: { row: CheckedRow; id: Id }[]): Promise<number> {
    let lost = 0;
    // one patch per place when updating: the same person on two rows is one entry, unless the file gives each its own ID
    const patches = new Map<string, { row: CheckedRow; patch: { id?: Id; recordId?: Id; values: Values } }>(), taken = new Set<CrmEntry>();
    landed.forEach(({ row, id }, k) => {
      const values = ready(row, "list"), update = options.already === "update";
      const slot = update ? `${id}#${key(row.place ?? "")}` : `${id}#${k}`, before = patches.get(slot);
      const had = !update || before ? undefined : placeOf(entriesOf.get(id) ?? [], row.place ?? "", (e) => (placeAttr ? e.values[placeAttr] : null), taken);
      if (had && row.place) taken.add(had);
      patches.set(slot, { row, patch: { ...(before ? (before.patch.id ? { id: before.patch.id } : { recordId: id }) : had ? { id: had.id } : { recordId: id }), values: { ...before?.patch.values, ...values } } });
    });
    const save = async (list: { row: CheckedRow; patch: { id?: Id; recordId?: Id; values: Values } }[]): Promise<void> => {
      if (!list.length) return;
      try {
        const saved = await steady(() => backend.saveEntries(listId, list.map((x) => x.patch), "import"), "", list.length > 1);
        if (!saved) return;
        result.entries += saved.length;
        for (const e of saved) { const all = entriesOf.get(e.recordId) ?? [], i = all.findIndex((x) => x.id === e.id); entriesOf.set(e.recordId, i < 0 ? [...all, e] : all.map((x, j) => (j === i ? e : x))); }
      } catch (e) {
        // all or nothing: halve it until the row that won't save is alone
        if (list.length === 1) { lost++; result.failures.push({ n: list[0].row.n, col: null, message: `Saved, but not added to the list: ${message(e)}` }); return; }
        const mid = list.length >> 1;
        await save(list.slice(0, mid)); await save(list.slice(mid));
      }
    };
    await save([...patches.values()]);
    return lost;
  }
  function finish(left: number): ImportResult {
    result.left = left; result.stopped = control.stopped;
    // what's wrong with rows it never got to is for when they're imported
    if (left) result.failures = result.failures.filter((f) => f.n <= progress.through);
    const by = left ? { skipped: 0, failed: 0 } : pass(Infinity);
    result.skipped = progress.skipped + by.skipped;
    tell({ phase: "done", skipped: result.skipped, failed: progress.failed + by.failed });
    return result;
  }
}
/** Rows that are skipped, or can't be saved, up to row n of the file, each counted once. */
export function passer(rows: readonly { n: number; outcome: string }[]): (n: number) => { skipped: number; failed: number } {
  let at_ = 0;
  return (n) => { const out = { skipped: 0, failed: 0 }; for (; at_ < rows.length && rows[at_].n <= n; at_++) if (rows[at_].outcome === "skip") out.skipped++; else if (rows[at_].outcome === "problem") out.failed++; return out; };
}
const one = (v: Value | null | undefined): string => (Array.isArray(v) ? v[0] ?? "" : String(v ?? ""));
/** results come back in the order the rows went, and say which row they are */
const at = (res: UpsertResult[], j: number): UpsertResult | undefined => (res[j]?.row === j ? res[j] : res.find((r) => r.row === j) ?? (res[j]?.row === j + 1 ? res[j] : res[j]));

/** The rows that failed (and the ones that went in without a value), as they were in the file, with what went wrong. */
export function problemRows(table: FileTable, failures: readonly Failure[]): string[][] {
  const by = new Map<number, string[]>();
  for (const f of failures) {
    const where = f.col === null ? "" : `${table.headers[f.col] || `Column ${f.col + 1}`}: `;
    (by.get(f.n) ?? by.set(f.n, []).get(f.n)!).push(`${where}${f.message}${f.stoodIn ? " (your choice for new rows was used)" : f.leftOut ? " (left empty)" : ""}`);
  }
  return [[...table.headers, "Problem"], ...[...by].sort((a, b) => a[0] - b[0]).map(([n, why]) => [...table.headers.map((_, i) => table.rows[n][i] ?? ""), why.join(". ")])];
}

/* ============================================================ one column's values */

/** One thing a column says, however many rows say it. */
export interface FileValue { text: string; count: number; /** why it can't be used as it is */ error: string | null; /** what it's read as */ value: Value | null; /** an option made for it on the way */ fresh?: AttrOption; /** it could be read another way too */ doubt?: boolean }
/** Everything a column says, the ones that can't be used first, then the ones said most. `said`: what the check found out about them (which companies aren't here). */
export function valuesOf(table: FileTable, col: number, lane: Lane, env: ImportEnv, said?: ReadonlyMap<string, string>): FileValue[] {
  const { attr } = lane, c = lane.cols.find((x) => x.col === col);
  if (!c) return [];
  const tally = new Map<string, number>(), cells = new Map<string, number>(), words = attr.type === "text" || attr.type === "name" || attr.type === "location";
  for (const r of table.rows) { const t = amountText(r, col, c.money); if (t && (words || !isNothing(t))) cells.set(t, (cells.get(t) ?? 0) + 1); }
  const known = optionIndex(attr), choice = attr.type === "select" || attr.type === "status", put = (t: string, n: number) => tally.set(t, (tally.get(t) ?? 0) + n);
  const other = attr.type === "record" ? env.attrsOf(attr.config.objects?.[0] ?? "") : [], by = other.find((a) => a.id === c.by);
  for (const [cell, n] of cells) {
    if (choice) { const t = untail(cell, c.tail); (swapOf(c.plan, t) ? [t] : pickPieces(attr, t, known)).forEach((p) => put(p, n)); continue; }
    if (words || swapOf(c.plan, cell)) { put(cell, n); continue; }
    if (attr.type === "record") { (!attr.multi ? [cell] : by ? cell.split(/\s*[;,|\n]\s*/).filter(Boolean) : namesIn(cell, nameAttr(other)?.type === "name", () => false)).forEach((p) => put(p, n)); continue; }
    const parts = pieces(attr, cell);
    // none of it reads: it's put right as a whole
    if (parts.length > 1 && parts.every((p) => "error" in readValue(attr, p, c.plan, env))) put(cell, n); else parts.forEach((p) => put(p, n));
  }
  const out = [...tally].map(([text, count]): FileValue => {
    const told = said?.get(text);
    if (choice) {
      const id = known.of(text), fresh = id ? undefined : lane.newOptions.get(loose(text));
      return { text, count, value: id ?? fresh?.id ?? null, error: id || fresh ? null : `Not an option in ${attr.title}`, ...(fresh ? { fresh } : {}) };
    }
    if (attr.type === "record") return { text, count, value: null, error: told ?? null };
    if (attr.type === "name") return { text, count, value: c.part && c.part !== "full" ? text : personName(text), error: null };
    if (attr.type === "location" && c.part && c.part !== "full") return { text, count, value: text, error: c.part === "country" && !countryCode(text) ? "Not a country Kanbo knows" : null };
    const r = readValue(attr, text, c.plan, env);
    return "error" in r ? { text, count, value: null, error: r.error } : { text, count, value: r.value, error: null, ...(c.plan.marks && inDoubt(text, c.plan.decimal, c.plan.marks) ? { doubt: true } : {}) };
  });
  return out.sort((a, b) => Number(!!b.error) - Number(!!a.error) || Number(!!b.doubt) - Number(!!a.doubt) || b.count - a.count || a.text.localeCompare(b.text, undefined, { numeric: true }));
}
/** Changes only make sense for the attribute they were made for. */
export function sameKind(a: Target, b: Target): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "new" && b.kind === "new") return a.type === b.type;
  if (a.kind === "attr" && b.kind === "attr") return a.attr === b.attr && a.part === b.part;
  if (a.kind === "link" && b.kind === "link") return a.attr === b.attr;
  return a.kind === "through" && b.kind === "through" && a.via === b.via && a.attr === b.attr && a.part === b.part;
}
