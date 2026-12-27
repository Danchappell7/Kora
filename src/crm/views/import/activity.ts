/* ============================================================
   KANBO CRM — notes and tasks from another CRM, without the screens:
     guessActivity()  what each column of the file is
     checkActivity()  every row as it would come in, with its problems
     runActivity()    saves them in batches, and can pause
   Each one finds its record by email, website, record ID, name, or an
   attribute that holds the ID it had where it came from. The database keeps
   the date and the author, and tells nobody.
   ============================================================ */
import type { Attribute, CrmObject, CrmRecord, Id, Member } from "../../../../supabase/functions/_shared/crm/types";
import { CrmError, type CrmBackend, type UpsertResult } from "../../data/backend";
import { inSlices } from "../../lib/csv";
import type { ImportedNote, ImportedTask } from "../../data/wave3";
import { clean, cut, lookupOf, message, NAME_AND_EMAIL, nameAttr, pacer, passer, readValue, steadily, type ColumnPlan, type Failure, type FileTable, type ImportControl, type Lookup, type Problem, type RunProgress } from "./engine";
import { OLD_ID, oldIdOf, sampleOf, words } from "./guess";
import { dateOrder, detectType, isNothing, readBool, readDate, readSerial, wallToIso, type DateOrder } from "./read";

export type ActivityKindOf = "notes" | "tasks";
export type ActivityField = "title" | "text" | "at" | "author" | "due" | "done" | "assignee";
export type ActivityTarget = { kind: "skip" } | { kind: "field"; field: ActivityField } | { kind: "record"; /** null: a record ID says it itself */ objectId: Id | null; by: "$record_id" | "$name" | Id };
export interface ActivityColumn { target: ActivityTarget; order: DateOrder; orderSure: boolean; /** teammates by the name the file has for them (lower case) */ people?: Record<string, Id>; why?: string }
export interface ActivityOptions {
  /** tasks: one whose record isn't here comes in without it, or not at all. A note always needs its record. */ missing: "keep" | "leave";
  /** who gets a task that doesn't say */ assignee: Id;
  /** someone who isn't on the team here is named at the end of their note */ names: boolean;
}
export interface ActivityEnv {
  objects: CrmObject[]; attrsOf(objectId: Id): Attribute[]; members: Member[]; me: Id; tz: string;
  /** only an admin may bring something in under someone else's name */ mayName: boolean;
}
export const FIELDS: Record<ActivityKindOf, { field: ActivityField; label: string }[]> = {
  notes: [{ field: "title", label: "Title" }, { field: "text", label: "What it says" }, { field: "at", label: "Date written" }, { field: "author", label: "Who wrote it" }],
  tasks: [{ field: "title", label: "Task" }, { field: "due", label: "Due date" }, { field: "done", label: "Done or not" }, { field: "assignee", label: "Who it's for" }, { field: "at", label: "Date made" }, { field: "author", label: "Who made it" }],
};

/* ============================================================ guessing */

const SAYS: Record<ActivityKindOf, [ActivityField, RegExp][]> = {
  notes: [
    ["text", /^(?:(?:note|hs note|notes?) )?(?:body|content|contents|text|description|comment|comments)(?: preview)?$|^(?:plaintext |plain text )?content$|^notes?$/],
    ["title", /^(?:note |notes )?(?:title|subject|name|heading)$/],
    ["at", /^(?:(?:note |activity )?(?:created|create|creation|added|add|activity|written)(?: (?:at|on|date|time))?|(?:note )?date|time ?stamp|note time ?stamp)$/],
    ["author", /^(?:(?:note )?(?:created by|added by|written by|author|creator|user|owner)|note owner|activity (?:owner|created by|assigned to)|by)(?: name| email)?$/],
  ],
  tasks: [
    ["title", /^(?:(?:task|activity) )?(?:title|subject|name|summary|description)$|^(?:task|to ?do|activity)$/],
    ["due", /^(?:task )?(?:due|deadline)(?: (?:date|at|on|by))?$/],
    ["done", /^(?:task )?(?:is )?(?:done|completed?|status|completion status|completed (?:at|on|date)|marked as done(?: time)?)$/],
    ["assignee", /^(?:(?:task |activity )?(?:assigned to(?: user)?|assignee|assignees|owner|responsible)|for)(?: name| email)?$/],
    ["at", /^(?:(?:task |activity )?(?:created|create|creation|added|add)(?: (?:at|on|date|time))?)$/],
    ["author", /^(?:(?:task |activity )?(?:created by|added by|creator|author)(?: user)?)(?: name| email)?$/],
  ],
};
const CALLED: Record<string, string[]> = {
  people: ["contact", "contacts", "contact person", "person", "people", "lead", "attendee"],
  companies: ["company", "companies", "organisation", "organization", "account", "organisations", "organizations"],
  deals: ["deal", "deals", "opportunity"],
};
/** Attributes a row can be found by. */
export const findable = (attrs: Attribute[]): Attribute[] => attrs.filter((a) => !a.archived && a.slug !== "name" && (a.unique || a.type === "text" || a.type === "number") && ["text", "number", "email", "domain", "phone", "url"].includes(a.type));

export function guessActivity(table: FileTable, kind: ActivityKindOf, env: Pick<ActivityEnv, "objects" | "attrsOf">): ActivityColumn[] {
  const used = new Set<string>();
  return table.headers.map((raw, i): ActivityColumn => {
    const h = words(raw).replace(/^(?:associated|related|linked|parent) /, ""), sample = sampleOf(table, i, 200), found = detectType(sample).type, d = dateOrder(sample);
    const at = (target: ActivityTarget, why?: string): ActivityColumn => ({ target, order: d.order, orderSure: d.sure, ...(why ? { why } : {}) });
    const once = (k: string, target: ActivityTarget): ActivityColumn | null => { if (used.has(k)) return null; used.add(k); return at(target); };
    const uuids = sample.length > 0 && sample.every((v) => v.split(/\s*[;,|\n]\s*/).filter(Boolean).every((x) => /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(x)));
    if (/^record ids?$/.test(h) && (uuids || !sample.length || env.objects.some((o) => oldIdOf(env.attrsOf(o.id))))) return once("$record_id", { kind: "record", objectId: null, by: "$record_id" }) ?? at({ kind: "skip" });
    for (const o of env.objects) {
      const attrs = env.attrsOf(o.id), name = [...new Set([words(o.singular), words(o.plural), ...(CALLED[o.slug] ?? [])])].sort((a, b) => b.length - a.length).find((w) => h === w || h.startsWith(`${w} `));
      const rest = name === undefined ? h : h.slice(name.length).trim();
      const mail = attrs.find((a) => a.type === "email" && a.unique), site = attrs.find((a) => a.type === "domain" && a.unique);
      const by = (x: Id | "$name") => once(`${o.id}/${x}`, { kind: "record", objectId: o.id, by: x });
      if (name !== undefined && OLD_ID.test(rest)) {
        if (uuids) return once("$record_id", { kind: "record", objectId: null, by: "$record_id" }) ?? at({ kind: "skip" });
        const old = oldIdOf(attrs);
        return (old && by(old.id)) ?? at({ kind: "skip" }, `IDs from where the file came from. They work when ${o.plural.toLowerCase()} here have an attribute that holds them.`);
      }
      if (mail && found === "email" && (name !== undefined || /^e ?mails?(?: address(?:es)?)?$/.test(h))) { const c = by(mail.id); if (c) return c; }
      if (site && (found === "domain" || found === "url") && (name !== undefined || /^(?:website|domain|web ?site url|url)s?$/.test(h))) { const c = by(site.id); if (c) return c; }
      if (name !== undefined && (rest === "" || rest === "name" || rest === "names")) { const c = by("$name"); if (c) return c; }
    }
    const field = SAYS[kind].find(([f, re]) => re.test(h) && !used.has(f) && !(f === "at" && sample.length && found !== "date" && found !== "timestamp"))?.[0];
    if (field) { used.add(field); return at({ kind: "field", field }); }
    if (OLD_ID.test(h)) return at({ kind: "skip" }, "An ID from where the file came from. It means nothing here.");
    if (kind === "tasks" && /^(?:task |hs )?(?:notes?|note body|body|comments?|content)$/.test(h)) return at({ kind: "skip" }, "A task here is one line and a date. Bring longer text in as notes.");
    return at({ kind: "skip" });
  });
}
export const activityKey = (t: ActivityTarget): string => (t.kind === "skip" ? "skip" : t.kind === "field" ? `field/${t.field}` : `record/${t.objectId ?? ""}/${t.by}`);
/** What's missing before the rows can be checked. */
export function activityProblems(columns: ActivityColumn[], kind: ActivityKindOf): string[] {
  const has = (f: ActivityField) => columns.some((c) => c.target.kind === "field" && c.target.field === f), out: string[] = [];
  if (kind === "notes" && !has("text") && !has("title")) out.push("Choose the column that has what the notes say.");
  if (kind === "tasks" && !has("title")) out.push("Choose the column that has what each task is.");
  if (kind === "notes" && !columns.some((c) => c.target.kind === "record")) out.push("Choose a column that says who or what each note is about: an email, a website, a name or an ID.");
  return out;
}

/* ============================================================ checking */

export interface ActivityRow {
  n: number; outcome: "create" | "problem"; problems: Problem[];
  records: Id[]; title: string; text: string; at: string | null; author: Id | null; /** written by someone who isn't here */ byline: string;
  due: string | null; done: boolean; assignee: Id | null;
}
export interface ActivityChecked { rows: ActivityRow[]; counts: { create: number; problem: number; blanked: number; /** tasks that come in without a record */ loose: number }; /** names on the team here have never heard of: how many rows */ strangers: Map<string, number>; names: Map<Id, CrmRecord> }

const TAG = /<\/?(?:p|div|br|li|ul|ol|span|a|strong|b|em|i|u|h[1-6]|table|tr|td|blockquote|font|img|hr)\b[^>]*>/i;
const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " ", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", ndash: "–", mdash: "—", hellip: "…", pound: "£", euro: "€", bull: "•" };
/** ...and some as Markdown: the words without its marks. Only what's surely a mark goes: "2 * 3", snake_case and #tags are left as they are. */
function unmarked(t: string): string {
  if (!/[*_`~[#\\]/.test(t)) return t;
  // a pair of marks round some words, with nothing but space or punctuation outside them
  const pair = (mark: string, not: string) => { const near = "*_~".replace(not, ""); return new RegExp(`(^|[\\s("'“‘\\[${near}])${mark}(?=\\S)([^\\n${not}]*?[^\\s${not}])${mark}(?=$|[\\s),;:!?"'”’\\]${near}]|\\.(?:\\s|$))`, "gm"); };
  return t.replace(/^[ \t]*```.*\n?/gm, "").replace(/!?\[([^\]\n]+)\]\((\S+?)(?:\s+"[^"\n]*")?\)/g, (_, words: string, url: string) => (words === url || `mailto:${words}` === url ? words : `${words} (${url.replace(/^mailto:/, "")})`))
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/gm, "$1").replace(/^([ \t]*)[*+][ \t]+(?=\S)/gm, "$1- ")
    .replace(/\*\*\*(?=\S)(.+?\S|\S)\*\*\*/g, "$1").replace(/\*\*(?=\S)(.+?\S|\S)\*\*/g, "$1").replace(pair("__", "_"), "$1$2").replace(pair("~~", "~"), "$1$2").replace(pair("\\*", "*"), "$1$2").replace(pair("_", "_"), "$1$2").replace(/`([^`\n]+)`/g, "$1")
    .replace(/\\([\\*_[\]()#+.!`~>-])/g, "$1");
}
/** Some CRMs export notes as web pages: the words, one line for each paragraph. */
export function plainText(t: string): string {
  if (!TAG.test(t)) return unmarked(t).trim();
  return t.replace(/<(style|script)\b[\s\S]*?<\/\1>/gi, "").replace(/[\t ]*\r?\n[\t ]*/g, " ").replace(/<li\b[^>]*>/gi, "\n- ").replace(/<br\b[^>]*>|<\/(?:p|div|h[1-6]|tr|blockquote|ul|ol)>/gi, "\n").replace(/<[a-z/][^>]*>/gi, "")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => { if (e[0] !== "#") return NAMED[e.toLowerCase()] ?? m; const n = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : Number(e.slice(1)); return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m; })
    .replace(/[ \t]+/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}
export function readDone(text: string): boolean | null {
  const b = readBool(text);
  if (b !== null) return b;
  if (/\b(?:not|un|in)[ -]?(?:done|started|complete|finished)|\b(?:open|to ?do|pending|progress|waiting|deferred|overdue|planned|scheduled|next)\b|^incomplete/i.test(text)) return false;
  if (/\b(?:completed?|done|closed|finished)\b/i.test(text) || readDate(text)) return true;      // "Completed at" with a date in it
  return null;
}

/** Which records to look through: by object, and what each is found by. */
export function activityLookups(columns: ActivityColumn[], env: Pick<ActivityEnv, "objects" | "attrsOf">): Map<Id, Set<Id>> {
  const out = new Map<Id, Set<Id>>(), of = (o: Id) => out.get(o) ?? out.set(o, new Set()).get(o)!;
  for (const { target: t } of columns) {
    if (t.kind !== "record") continue;
    if (!t.objectId) { env.objects.forEach((o) => { const s = of(o.id), old = oldIdOf(env.attrsOf(o.id)); if (old) s.add(old.id); }); continue; }
    const s = of(t.objectId);
    if (t.by !== "$name" && t.by !== "$record_id") s.add(t.by);
    else for (const a of env.attrsOf(t.objectId)) if (a.type === "email" && a.unique && !a.archived) s.add(a.id);
  }
  return out;
}
/** A note goes on one record: the most particular one its row names. */
const RANK: Record<string, number> = { deals: 0, people: 1, companies: 3 };

export async function checkActivity(table: FileTable, columns: ActivityColumn[], kind: ActivityKindOf, options: ActivityOptions, known: ReadonlyMap<Id, Lookup>, env: ActivityEnv, opts: { signal?: AbortSignal; onProgress?: (done: number) => void; now?: Date } = {}): Promise<ActivityChecked> {
  const out: ActivityChecked = { rows: [], counts: { create: 0, problem: 0, blanked: 0, loose: 0 }, strangers: new Map(), names: new Map() };
  const at = (f: ActivityField) => columns.findIndex((c) => c.target.kind === "field" && c.target.field === f), cols = { title: at("title"), text: at("text"), at: at("at"), author: at("author"), due: at("due"), done: at("done"), assignee: at("assignee") };
  const rank = (id: Id | null) => (id === null ? -1 : RANK[env.objects.find((o) => o.id === id)?.slug ?? ""] ?? 2);
  const refs = columns.flatMap((c, col) => (c.target.kind === "record" ? [{ col, t: c.target }] : [])).sort((a, b) => rank(a.t.objectId) - rank(b.t.objectId));
  const now = opts.now ?? new Date(), who = { type: "user", multi: false, config: {} } as unknown as Attribute, plain: Pick<ColumnPlan, "order" | "decimal"> = { order: "dmy", decimal: "." };
  const single = (o: Id) => (env.objects.find((x) => x.id === o)?.singular ?? "record").toLowerCase(), several = (o: Id) => (env.objects.find((x) => x.id === o)?.plural ?? "records").toLowerCase();

  await inSlices(table.rows, (cells, n) => {
    const cell = (col: number) => { const t = col < 0 ? "" : clean(cells[col]); return t && !isNothing(t) ? t : ""; };
    const row: ActivityRow = { n, outcome: "create", problems: [], records: [], title: "", text: "", at: null, author: null, byline: "", due: null, done: false, assignee: null };
    const bad = (col: number | null, message: string, fatal = false) => { row.problems.push({ col, message, fatal }); if (!fatal) out.counts.blanked++; };
    const when = (col: number): { day: string; iso: string } | null => {
      const t = cell(col), d = t ? readDate(t, columns[col].order) ?? readSerial(t) : null;
      if (!d) return null;
      const on = d.zone && d.time ? new Date(`${d.day}T${d.time}:00${d.zone}`) : null;
      return { day: d.day, iso: on && !Number.isNaN(+on) ? on.toISOString() : wallToIso(d.day, d.time ?? "09:00", env.tz) };
    };
    const person = (col: number): Id | null => { const t = cell(col).split(/\s*;\s*/)[0]; if (!t) return null; const m = NAME_AND_EMAIL.exec(t); for (const x of m ? [m[2], m[1]] : [t]) { const r = readValue(who, x, { ...plain, people: columns[col].people }, env); if ("value" in r) return r.value as Id; } return null; };

    // ---- what it says ----
    const text = plainText(cell(cols.text)), title = plainText(cell(cols.title)).replace(/\s+/g, " ");
    row.text = text;
    row.title = (title || (kind === "notes" ? firstLine(text) : "")).slice(0, 300);
    if (kind === "tasks" ? !title : !text && !title) bad(kind === "tasks" ? cols.title : null, kind === "tasks" ? "There's no task in this row" : "There's nothing written in this row", true);

    // ---- when, and who by ----
    if (cell(cols.at)) { const w = when(cols.at); if (!w) bad(cols.at, `“${cut(cell(cols.at))}” isn't a date Kanbo can read, so today's is used`); else if (+new Date(w.iso) > +now) bad(cols.at, "This hasn't happened yet, so today's date is used"); else if (w.day < "1970-01-02") bad(cols.at, "That's too long ago to be right, so today's date is used"); else row.at = w.iso; }
    const by = cell(cols.author);
    if (by) {
      const id = person(cols.author);
      if (id && (env.mayName || id === env.me)) row.author = id;
      else { if (!id) out.strangers.set(by, (out.strangers.get(by) ?? 0) + 1); if (options.names && kind === "notes") row.byline = id ? env.members.find((m) => m.id === id)?.name ?? by : by.replace(NAME_AND_EMAIL, "$1") || by; }
    }
    if (kind === "tasks") {
      if (cell(cols.due)) { const w = when(cols.due); if (w) row.due = w.day; else bad(cols.due, `“${cut(cell(cols.due))}” isn't a date Kanbo can read`); }
      if (cell(cols.done)) { const d = readDone(cell(cols.done)); if (d === null) bad(cols.done, `“${cut(cell(cols.done))}” doesn't say whether it's done, so it's open`); else row.done = d; }
      const forWhom = cell(cols.assignee), id = forWhom ? person(cols.assignee) : null;
      if (forWhom && !id) out.strangers.set(forWhom, (out.strangers.get(forWhom) ?? 0) + 1);
      row.assignee = id ?? options.assignee;
    }

    // ---- whose it is ----
    const missed: { col: number; message: string }[] = [];
    for (const { col, t } of refs) {
      if (kind === "notes" && row.records.length) break;
      const said = cell(col);
      if (!said) continue;
      const lost: string[] = [];
      for (const one of said.split(/\s*[;|\n]\s*/).filter(Boolean)) {
        // several with commas between them, unless that's what one is called ("Reed, Una", "Smith, Jones & Co")
        const whole = find(t, one), each = typeof whole === "string" && one.includes(",") && !(t.objectId && env.attrsOf(t.objectId).some((a) => a.id === t.by && a.type === "number")) ? one.split(/\s*,\s*/).filter(Boolean).map((x) => find(t, x)) : [];
        for (const r of each.length > 1 && (t.by !== "$name" || each.some((x) => typeof x !== "string")) ? each : [whole]) if (typeof r === "string") lost.push(r); else for (const x of r) if (!row.records.includes(x.id)) { row.records.push(x.id); out.names.set(x.id, x); }
      }
      if (lost.length) missed.push({ col, message: lost[0] });
    }
    if (kind === "notes" && row.records.length > 1) row.records = row.records.slice(0, 1);
    if (!row.records.length) {
      const must = kind === "notes" || options.missing === "leave";
      if (missed.length) { for (const m of missed) bad(m.col, m.message, must); if (!must) out.counts.loose++; }
      else if (kind === "notes") bad(null, "This row doesn't say who or what the note is about", true);
      else out.counts.loose++;
    } else if (kind === "tasks") for (const m of missed) bad(m.col, m.message);

    if (row.problems.some((p) => p.fatal)) row.outcome = "problem";
    out.counts[row.outcome]++;
    out.rows.push(row);
  }, opts);
  return out;

  /** The record a cell means, or why there isn't one. */
  function find(t: Extract<ActivityTarget, { kind: "record" }>, text: string): CrmRecord[] | string {
    if (t.by === "$record_id" || !t.objectId) { for (const l of known.values()) { const r = l.records.get(text); if (r) return [r]; }
      // or the one it had where it came from, kept when the records were imported
      const was = env.objects.flatMap((o) => { const old = oldIdOf(env.attrsOf(o.id)), l = known.get(o.id), r = old && l?.records.get(l.by.get(old.id)?.get(text.toLowerCase()) ?? ""); return r ? [r] : []; });
      return was.length === 1 ? was : was.length ? `${was.length} records had the ID “${cut(text)}”, so Kanbo can't tell which one this is` : `No record here has the ID “${cut(text)}”`;
    }
    const l = known.get(t.objectId), attrs = env.attrsOf(t.objectId), got = (id: Id | undefined) => { const r = id ? l?.records.get(id) : undefined; return r ? [r] : null; };
    if (!l) return `No ${single(t.objectId)} here matches “${cut(text)}”`;
    if (t.by === "$name") {
      const m = NAME_AND_EMAIL.exec(text), mail = attrs.find((a) => a.type === "email" && a.unique && !a.archived);
      const hit = got(m && mail ? l.by.get(mail.id)?.get(m[2].toLowerCase()) : undefined);
      if (hit) return hit;
      const name = (m?.[1] || text).trim().toLowerCase(), all = l.all.get(name) ?? (nameAttr(attrs)?.type === "name" && /^[^,]+, [^,]+$/.test(name) ? l.all.get(name.split(", ").reverse().join(" ")) : undefined) ?? [];
      if (all.length > 1) return `${all.length} ${several(t.objectId)} are called “${cut(m?.[1] || text)}”, so Kanbo can't tell which one this is`;
      return got(all[0]) ?? `No ${single(t.objectId)} here is called “${cut(m?.[1] || text)}”`;
    }
    const a = attrs.find((x) => x.id === t.by);
    if (!a) return `No ${single(t.objectId)} here matches “${cut(text)}”`;
    const read = a.type === "email" || a.type === "domain" || a.type === "phone" ? readValue(a, a.type === "domain" && text.includes("@") && !text.includes("/") ? text.split("@")[1] : text, plain, env) : { value: text };
    if ("error" in read) return read.error;
    const m = l.by.get(a.id), v = String(read.value).toLowerCase();
    return got(m?.get(v) ?? (a.type === "number" ? m?.get(String(Number(v.replace(/,/g, "")))) : undefined)) ?? `No ${single(t.objectId)} here has the ${a.type === "email" ? "email" : a.type === "domain" ? "website" : a.type === "phone" ? "phone number" : a.title} “${cut(text)}”`;
  }
}
const firstLine = (t: string): string => { const l = t.split("\n").find((x) => x.trim())?.trim() ?? ""; return l.length > 80 ? `${l.slice(0, 80).replace(/\s+\S*$/, "")}…` : l; };

/* ============================================================ running */

export interface ActivityJob { kind: ActivityKindOf; env: ActivityEnv; table: FileTable; columns: ActivityColumn[]; options: ActivityOptions; checked: ActivityChecked; firstRow: number }
export interface ActivityResult { created: number; skipped: number; failures: Failure[]; stopped: boolean; left: number; fatal: string | null }

const noteOf = (r: ActivityRow): ImportedNote => ({ recordId: r.records[0], title: r.title, text: r.byline ? `${r.text}${r.text ? "\n\n" : ""}Written by ${r.byline}` : r.text, at: r.at, authorId: r.author });
const taskOf = (r: ActivityRow): ImportedTask => ({ recordIds: r.records, title: r.title, dueDate: r.due, done: r.done, assigneeId: r.assignee, at: r.at, authorId: r.author });

export async function runActivity(q: { backend: Pick<CrmBackend, "importNotes" | "importTasks">; job: ActivityJob; importId: Id; control: ImportControl; onProgress(p: RunProgress): void }): Promise<ActivityResult> {
  const { backend, job, control } = q, { checked, kind } = job, rows = checked.rows.filter((r) => r.outcome === "create");
  const result: ActivityResult = { created: 0, skipped: 0, failures: [], stopped: false, left: 0, fatal: null };
  for (const r of checked.rows) for (const p of r.problems) if ((r.outcome === "problem") === p.fatal) result.failures.push({ n: r.n, col: p.col, message: p.message, ...(p.fatal ? {} : { leftOut: true }) });
  const progress: RunProgress = { phase: "rows", done: 0, total: rows.length, created: 0, updated: 0, skipped: 0, failed: 0, trouble: null, through: -1, made: new Map() }, pass = passer(checked.rows);
  const tell = (more: Partial<RunProgress> = {}) => { Object.assign(progress, more); q.onProgress({ ...progress }); };
  tell();
  const steady = steadily(control, () => progress.trouble, (trouble, unsure) => tell({ trouble, unsure }));
  const finish = (left: number): ActivityResult => {
    Object.assign(result, { left, stopped: control.stopped });
    if (left) result.failures = result.failures.filter((f) => f.n <= progress.through);
    tell({ phase: "done", failed: progress.failed + (left ? 0 : pass(Infinity).failed) });
    return result;
  };
  const pace = pacer();
  for (let i = 0, next = 0; i < rows.length; i = next) {
    const batch = pace.take(rows, i);
    next = i + batch.length;
    let res: UpsertResult[] | null;
    try {
      // there's nothing to recognise a note by, so sending a batch twice adds it twice: say so rather than guess
      res = await steady(() => (kind === "notes" ? backend.importNotes(q.importId, batch.map(noteOf)) : backend.importTasks(q.importId, batch.map(taskOf))), ` Rows ${i + 1} to ${i + batch.length} may already be in: check before carrying on.`, batch.length > 1);
    } catch (e) {
      if (pace.slower(e, batch.length)) { next = i; continue; }
      if (e instanceof CrmError && (e.code === "CRM_FORBIDDEN" || e.code === "CRM_NOT_FOUND" || e.code === "CRM_LIMIT" || e.code === "NOT_READY")) { result.fatal = message(e); return finish(rows.length - i); }
      batch.forEach((r) => result.failures.push({ n: r.n, col: null, message: message(e) }));
      tell({ done: i + batch.length, through: batch[batch.length - 1].n, failed: progress.failed + batch.length + pass(batch[batch.length - 1].n).failed });
      continue;
    }
    if (!res) return finish(rows.length - i);
    let failed = 0;
    batch.forEach((r, j) => { const x = res!.find((y) => y.row === j); if (x?.outcome === "created") result.created++; else { failed++; result.failures.push({ n: r.n, col: null, message: x?.error ?? "This row didn't save" }); } });
    tell({ done: i + batch.length, through: batch[batch.length - 1].n, created: result.created, failed: progress.failed + failed + pass(batch[batch.length - 1].n).failed });
  }
  return finish(0);
}
