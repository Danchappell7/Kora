// ============================================================
// KANBO CRM server — what the AI is told about a record, and the AI actions:
// summaries, filling attributes, enrichment, email drafts, call summaries.
//
// A summary is stored and shown to everyone who can open the record, so it's
// written only from what everyone who can open it may see: an email whose
// owner shares metadata adds a date, never its subject, and records from
// objects that aren't open to the whole team are left out. What it was made
// from is stored with it, and it's shown only to someone who can still open
// all of that (0062: crm_summary).
// ============================================================
import { AiError, callSummary, clip, emailDraft, fillValues, followUpEmail, recordSummary, valuesFrom, webAnswer, withoutContacts, type AiPorts, type FillTarget, type RecordFacts, type WebSource } from "./ai.ts";
import { betterName, enrichRecord, misnamed, nameOfHost, readSite } from "./enrich.ts";
import { cellText } from "./filter.ts";
import {
  attrOf, chunks, CrmFail, forbidden, invalid, isId, levelOf, LiveCtx, many, notFound, objectBySlug, one, run, sharedTasks, TeamCtx, unique, type Model, type RowPatch, type Sb, type Writer,
} from "./serverDb.ts";
import { aiFor, asKanbo, levelOn, mustRead, mustWrite, type Caller, type Deps } from "./server.ts";
import { workDomain } from "./sync.ts";
import { localDay } from "./time.ts";
import type { Attribute, CrmCall, CrmEntry, CrmNote, CrmRecord, Id, Interaction, ResearchReply, Row, Value, Values } from "./types.ts";
import { isEmpty } from "./values.ts";

const texts = (v: unknown): string[] => (Array.isArray(v) ? v : [v]).filter((x): x is string => typeof x === "string" && !!x);
/** What a note says. The records in it are kept as their ids and "a record": here by name, where `nameOf` may tell (0062: crm_note_says). */
export function noteSays(n: Pick<CrmNote, "body" | "text">, nameOf: (id: Id) => string | undefined): string {
  type Span = { text?: string; href?: string };
  const named = (s: Span) => /^\/crm\/o\/[^/]+\/([^/]+)$/.exec(String(s?.href ?? ""))?.[1], lines = (Array.isArray(n.body) ? n.body as { spans?: Span[] }[] : []).map((b) => (Array.isArray(b?.spans) ? b.spans : []));
  if (!lines.some((l) => l.some(named))) return n.text;
  return lines.map((l) => l.map((s) => { const id = named(s); return id ? nameOf(id) ?? "a record" : s?.text ?? ""; }).join("").replace(/\s+/g, " ").trim()).filter(Boolean).join("\n");
}

// ---------- what a record says ----------
export interface FactsOptions {
  /** the answer will be kept and shown to the team: only what the whole team may see */
  shared?: boolean;
  entryId?: Id | null;
  /** values only: no timeline, notes, tasks or lists */
  brief?: boolean;
  /** only these attributes (none: all of them) */
  only?: Id[];
  /** filled in with what was used of the record's own: its lists, notes, tasks, emails, meetings and calls */
  from?: MadeFrom;
}
/** What a kept answer was made from, by id; an email, meeting or call under how much of it was used (0062: crm_opens_all). */
export type MadeFrom = Record<"objects" | "records" | "lists" | "notes" | "tasks" | "metadata" | "subject" | "full", Id[]>;
/** a total over thousands of records doesn't tell of any one of them: beyond this many, their objects are enough */
const NAMED_MAX = 1000;
/** Everything worth telling the model about a record, as words. `ctx` decides which records can be read. */
export async function recordFacts(admin: Sb, ctx: LiveCtx, record: CrmRecord, o: FactsOptions = {}): Promise<RecordFacts> {
  const model = ctx.model, object = model.objects.find((x) => x.id === record.objectId);
  const team = ctx instanceof TeamCtx;
  const open = (access: { workspace: number } | undefined, id: Id) => (o.shared && !team ? (access?.workspace ?? 0) >= 1 : ctx.canRead(id));
  const entries = o.brief && !o.entryId ? [] : await many<CrmEntry>("crm_entries", admin.from("crm_entries").select("*").eq("workspace_id", model.workspaceId).eq("record_id", record.id).limit(50));
  const lists = entries.flatMap((e) => {
    const l = model.lists.find((x) => x.id === e.listId);
    if (!l || l.archived || (e.id !== o.entryId && (o.brief || (team ? !ctx.canReadList(l.id) : o.shared ? l.access.workspace < 1 : ctx.me !== null && levelOf(model, ctx.me, l.access) < 1)))) return [];
    return [{ entry: e, list: l }];
  });
  const attrs = model.attributes.filter((a) => !a.archived && a.objectId === record.objectId && (!o.only?.length || o.only.includes(a.id)));
  const facts = await ctx.read((c) => {
    const words = (row: Row, a: Attribute) => (a.type === "record"
      ? texts(row.record.values[a.id] ?? row.entry?.values[a.id]).slice(0, 10).flatMap((id) => { const r = c.record(id); return r && open(model.objects.find((x) => x.id === r.objectId)?.access, r.objectId) ? [r.name] : []; }).join(", ")
      : clip(cellText(row, { attr: a.id }, c), 1000));
    const row: Row = { record, entry: null };
    const values = attrs.flatMap((a) => { const value = words(row, a); return value ? [{ title: a.title, value }] : []; }).slice(0, 80);
    const inLists = lists.map(({ entry, list }) => ({
      list: list.name,
      values: Object.fromEntries(model.attributes.filter((a) => a.listId === list.id && !a.archived && (!o.only?.length || o.only.includes(a.id) || a.objectId !== null)).map((a) => [a.title, words({ record, entry }, a)]).filter(([, v]) => v)) as Record<string, string>,
    }));
    return { values, inLists };
  });
  const out: RecordFacts = {
    kind: object?.singular ?? "Record", name: record.name, today: localDay(ctx.now, ctx.tz), values: facts.values,
    ...(facts.inLists.length ? { lists: facts.inLists } : {}),
  };
  o.from?.lists.push(...lists.map((l) => l.list.id));
  if (o.brief) return out;

  const name = (id: Id | null) => ctx.memberName(id ?? "") ?? "A teammate";
  const links = await run<{ interaction_id: Id }[]>(admin.from("crm_interaction_records").select("interaction_id").eq("record_id", record.id).eq("removed", false).limit(500)) ?? [];
  const seen: Interaction[] = [];
  for (const ids of chunks(links.map((l) => l.interaction_id), 100)) {
    seen.push(...await many<Interaction>("crm_interactions", admin.from("crm_interactions").select("*").in("id", ids).order("at", { ascending: false }).limit(25)));
  }
  const [notes, tasks] = await Promise.all([
    many<CrmNote>("crm_notes", admin.from("crm_notes").select("id,title,body,text,created_by,created_at,record_id").eq("workspace_id", model.workspaceId).eq("record_id", record.id).order("created_at", { ascending: false }).limit(8)),
    openTasks(ctx.db, model, record.id),
  ]);
  const latest = seen.sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, 25);
  const day = (at: string) => localDay(at, ctx.tz), timeline = latest.map((i) => ({ at: day(i.at), what: describe(i, name(i.userId), ctx.now, !o.shared && ctx.me !== null && i.userId === ctx.me) }));
  if (o.from) {
    for (const i of latest) o.from[i.protected ? "metadata" : i.share].push(i.id);
    o.from.notes.push(...notes.map((n) => n.id)); o.from.tasks.push(...tasks.map((t) => t.id));
  }
  if (timeline.length) out.timeline = timeline;
  if (notes.length) out.notes = await ctx.read((c) => notes.map((n) => ({
    at: day(n.createdAt), by: name(n.createdBy), title: n.title,
    text: clip(noteSays(n, (id) => { const r = c.record(id); return r && open(model.objects.find((x) => x.id === r.objectId)?.access, r.objectId) ? r.name : undefined; }), 2000),
  })));
  if (tasks.length) out.tasks = tasks.map((t) => ({ title: t.title, due: t.dueDate, done: t.done, who: t.assigneeId ? name(t.assigneeId) : "Nobody yet" }));
  return out;
}
function describe(i: Interaction, who: string, now: Date, own: boolean): string {
  // with a protected address, only its owner may know what it was about, whatever the mailbox shares
  const share = i.protected && !own ? "metadata" : i.share, title = i.title && (own || share !== "metadata") ? `: "${clip(i.title, 200)}"` : "";
  if (i.kind === "email") return `${i.direction === "in" ? `Email to ${who}` : `Email from ${who}`}${title}`;
  if (i.kind === "meeting") return `${Date.parse(i.at) > now.getTime() ? "Upcoming meeting" : "Meeting"} with ${who}${title}`;
  return `${i.kind === "call" ? "Call" : "Activity"} logged by ${who}${title}${i.outcome && (own || share !== "metadata") ? ` (${i.outcome})` : ""}${i.body && (own || share === "full") ? `. ${clip(i.body, 1500)}` : ""}`;
}
export type OpenTask = { id: Id; title: string; dueDate: string | null; assigneeId: Id | null; done: boolean };
/** Open tasks on a record, whichever of Kanbo's projects they're in, but for a private one's (sharedTasks). */
export async function openTasks(admin: Sb, model: Model, recordId: Id): Promise<OpenTask[]> {
  const ids = (await run<{ task_id: Id }[]>(admin.from("crm_task_links").select("task_id").eq("record_id", recordId).limit(200)) ?? []).map((x) => x.task_id);
  if (!ids.length) return [];
  const rows = (await Promise.all(chunks(ids, 100).map((part) => run<Record<string, unknown>[]>(admin.from("tasks").select("id,title,status,due_date,assignee_id,project_id").eq("workspace_id", model.workspaceId).is("archived_at", null).neq("status", "done").in("id", part))))).flatMap((x) => x ?? []);
  return (await sharedTasks(admin, model, rows)).map((t) => ({ id: String(t.id), title: String(t.title ?? ""), dueDate: (t.due_date as string | null) ?? null, assigneeId: isId(t.assignee_id) ? t.assignee_id : null, done: t.status === "done" }))
    .sort((a, b) => ((a.dueDate ?? "9999") < (b.dueDate ?? "9999") ? -1 : 1));
}

// ---------- reading as the caller ----------
export const ctxFor = (d: Deps, c: Caller) => new LiveCtx(c.db, c.model, c.userId, d.now(), c.tz);
export async function callerRecord(c: Caller, id: unknown): Promise<CrmRecord> {
  const r = isId(id) ? await one<CrmRecord>("crm_records", c.db.from("crm_records").select("*").eq("workspace_id", c.model.workspaceId).eq("id", id).maybeSingle()) : null;
  mustRead(c, r);
  return r;
}
/** Records the caller can read, in the order asked. */
export async function callerRecords(c: Caller, ids: unknown, max: number, what = "records"): Promise<CrmRecord[]> {
  const list = unique((Array.isArray(ids) ? ids : []).filter(isId));
  if (!list.length) throw invalid(`Choose some ${what} first.`);
  if (list.length > max) throw new CrmFail("CRM_LIMIT", `Choose up to ${max} ${what} at a time.`);
  const got = (await Promise.all(chunks(list, 100).map((part) => many<CrmRecord>("crm_records", c.db.from("crm_records").select("*").eq("workspace_id", c.model.workspaceId).in("id", part))))).flat();
  const by = new Map(got.filter((r) => levelOn(c, r.objectId) >= 1).map((r) => [r.id, r]));
  return list.map((id) => by.get(id)).filter((r): r is CrmRecord => !!r);
}

// ---------- what the team told the AI about itself ----------
export const aboutTeam = (model: Model): string => model.settings.aiBackground?.trim() ?? "";
/** The team's words about its business, then this person's own about themselves. Only for an answer that's theirs alone: what's kept for the team
 *  (a column, a call's summary) and what a workflow does take the team's words and not theirs, which nobody else sees. */
export async function aboutUs(c: Caller): Promise<string> {
  const own = await run<{ text: string } | null>(c.db.from("crm_ai_profiles").select("text").eq("workspace_id", c.model.workspaceId).eq("user_id", c.userId).maybeSingle());
  return [aboutTeam(c.model), own?.text?.trim() ? `About ${c.member.name}, who is asking: ${own.text.trim()}` : ""].filter(Boolean).join("\n\n");
}
const aiForMe = async (d: Deps, c: Caller): Promise<AiPorts> => ({ ...aiFor(d, c.userId), about: await aboutUs(c) });

// ---------- the actions ----------
/** The stored summary, or a new one when there's none or it's asked for. */
export async function summarizeRecord(d: Deps, c: Caller, recordId: unknown, refresh: boolean): Promise<{ text: string; at: string }> {
  const r = await callerRecord(c, recordId);
  // asked as them: one made from something they can't open now isn't given, and a new one takes its place
  const kept = () => run<{ text: string; at: string } | null>(c.db.rpc("crm_summary", { p_record: r.id }));
  const had = refresh ? null : await kept();
  if (had) return had;
  const at = d.now(), team = await TeamCtx.of(d.admin, c.model, at, r);
  const from: MadeFrom = { objects: [], records: [], lists: [], notes: [], tasks: [], metadata: [], subject: [], full: [] };
  const facts = await recordFacts(d.admin, team, r, { shared: true, from });
  for (const k of ["objects", "records", "lists", "tasks"] as const) from[k] = unique([...from[k], ...team.used[k]]).slice(0, k === "records" ? NAMED_MAX : undefined);
  const text = await recordSummary(facts, aiFor(d, c.userId));
  await run(d.admin.rpc("crm_save_summary", { p_record: r.id, p_text: text, p_from: from, p_at: at.toISOString() }));
  const now = await kept();
  if (!now) throw new CrmFail("UNAVAILABLE", "Something on this record changed while its summary was being written. Try again.");
  return now;
}

/** Records nobody got to, and why: they can be tried again. Not the same as ones there was nothing to say about. */
export interface LeftOver { left?: number; why?: "allowance" | "time" | "busy" }
const leftOver = (left: number, why: LeftOver["why"]): LeftOver => (left ? { left, why } : {});

export const FILL_MAX = 200;
/** reading websites takes longer */
export const RESEARCH_MAX = 40;
const BATCH = 8, AT_ONCE = 5;
/** Fill an AI attribute on some records. Each batch counts once against the day's allowance. */
export async function fillAttribute(d: Deps, c: Caller, attributeId: unknown, targets: unknown, deadline: Date): Promise<{ done: number; failed: number } & LeftOver> {
  const attr = c.model.attributes.find((a) => a.id === attributeId);
  if (!attr || attr.archived) throw notFound("That attribute isn't there any more.");
  if (!attr.config.ai) throw invalid("Set up AI for this attribute first.");
  const wanted = (Array.isArray(targets) ? targets : []).filter((t): t is { recordId: Id; entryId?: Id } => isId((t as { recordId?: unknown } | null)?.recordId));
  if (!wanted.length) throw invalid("Choose some records first.");
  const research = attr.config.ai.kind === "research", most = research ? RESEARCH_MAX : FILL_MAX;
  if (wanted.length > most) throw new CrmFail("CRM_LIMIT", `Fill up to ${most} at a time.`);
  const list = attr.listId ? c.model.lists.find((l) => l.id === attr.listId) : null;
  if (attr.listId && (!list || levelOf(c.model, c.userId, list.access) < 2)) throw forbidden("You can see this list but not change it.");
  if (attr.objectId) mustWrite(c, attr.objectId);
  const records = new Map((await callerRecords(c, wanted.map((t) => t.recordId), FILL_MAX)).map((r) => [r.id, r]));
  // (the answers are kept where everyone who can open the record, or the list, reads them)
  const object = attr.objectId ?? list?.objectId;
  const ctx = object ? await TeamCtx.of(d.admin, c.model, d.now(), { objectId: object, listId: list?.id }) : ctxFor(d, c);
  ctx.put(...records.values());
  const people = objectBySlug(c.model, "people")?.id;
  const ai: AiPorts = { ...aiFor(d, c.userId), about: aboutTeam(c.model) };
  const jobs = wanted.flatMap((t) => { const record = records.get(t.recordId); return record && (!attr.listId || isId(t.entryId)) ? [{ key: attr.listId ? t.entryId! : t.recordId, record, entryId: t.entryId ?? null }] : []; });
  let done = 0, failed = wanted.length - jobs.length;
  let left = 0, why: LeftOver["why"];
  let stop: AiError | null = null as AiError | null;
  const inputs = attr.config.ai.inputs ?? [];
  const fill = async (batch: typeof jobs) => {
    if (stop || d.now() >= deadline) { left += batch.length; why = stop ? "allowance" : why ?? "time"; return; }
    try {
      const asked: FillTarget[] = [];
      for (const [i, j] of batch.entries()) {
        const facts = await recordFacts(d.admin, ctx, j.record, { shared: true, entryId: j.entryId, only: inputs.length ? inputs : undefined, brief: inputs.length > 0 });
        const domain = research ? await domainOfRecord(d.admin, c.model, j.record, (id) => levelOn(c, id) >= 1) : null;
        const pages = domain ? await readSite(domain, d.net, j.record.objectId === people ? "person" : "company", 3).catch(() => null) : null;
        // the web as well, when an admin lets it; when the day's are used up, its own website will have to do
        const web = research && c.model.settings.aiWeb ? await researchFor(d, c.model, j.record, attr.config.ai!.prompt?.trim() || attr.title, ai, (id) => levelOn(c, id) >= 1).catch((e) => { if (e instanceof CrmFail) return null; throw e; }) : null;
        asked.push({ key: `r${i + 1}`, facts, ...(web?.text ? { web: `${web.text}\nFrom: ${web.sources.map((s) => s.url).join(", ")}` } : {}), ...(pages ? { website: clip(pages.map((p) => `${p.url}\n${p.text}`).join("\n\n"), 40_000) } : {}) });
      }
      const got = await fillValues(attr, asked, ai, { now: d.now(), currency: c.model.settings.currency });
      const rows = batch.flatMap((j, i) => { const v = got.get(`r${i + 1}`); return v === undefined ? [] : [{ job: j, value: v }]; });
      failed += batch.length - rows.length;
      const full = rows.filter((x) => x.value !== null);
      done += rows.length - full.length;                       // "nothing to say" is an answer; what's there stays
      if (full.length) {
        const w = asKanboFor(d, c);
        if (attr.listId) await w.saveEntries(attr.listId, full.map((x) => ({ id: x.job.entryId!, values: { [attr.id]: x.value } })), "ai");
        else await w.saveRecords(attr.objectId!, full.map((x) => ({ id: x.job.record.id, values: { [attr.id]: x.value } })), "ai");
        done += full.length;
      }
    } catch (e) {
      if (e instanceof AiError && (e.reason === "no_key" || e.reason === "daily_limit" || e.reason === "unavailable")) {
        left += batch.length;
        if (e.reason === "unavailable") why ??= d.now() >= deadline ? "time" : "busy"; else { stop = e; why = "allowance"; }
        return;
      }
      failed += batch.length;
      if (!(e instanceof AiError) && !(e instanceof CrmFail)) throw e;
    }
  };
  const queue = chunks(jobs, research ? 1 : BATCH);
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, queue.length) }, async () => { for (let b = queue.shift(); b; b = queue.shift()) await fill(b); }));
  if (stop && !done) throw stop;
  if (left === jobs.length && why === "busy") throw new AiError("unavailable");
  return { done, failed, ...leftOver(left, why) };
}
/** Kanbo writing in the caller's name: the database still checks their access (source "ai" and depth 0 aren't trusted). */
const asKanboFor = (d: Deps, c: Caller): Writer => asKanbo(d, c.model.workspaceId, c.userId);

/** The website a record is about: its own domain, its company's, or its email's when that's a firm's. */
export async function domainOfRecord(db: Sb, model: Model, r: CrmRecord, may: (objectId: Id) => boolean = () => true): Promise<string | null> {
  const own = attrOf(model, r.objectId, "domain", "domains");
  const mine = own ? texts(r.values[own.id])[0] : undefined;
  if (mine) return mine;
  const link = model.attributes.find((a) => a.objectId === r.objectId && a.type === "record" && !a.archived && a.slug === "company");
  const companyId = link ? texts(r.values[link.id])[0] : undefined;
  if (companyId) {
    const co = await one<CrmRecord>("crm_records", db.from("crm_records").select("*").eq("workspace_id", model.workspaceId).eq("id", companyId).maybeSingle());
    const theirs = co && may(co.objectId) && attrOf(model, co.objectId, "domain", "domains");
    const d = theirs ? texts(co.values[theirs.id])[0] : undefined;
    if (d) return d;
  }
  const email = attrOf(model, r.objectId, "email", "email_addresses");
  for (const e of email ? texts(r.values[email.id]) : []) { const d = workDomain(e); if (d) return d; }
  return null;
}
/** Fill one record's empty details from its company's website. False: nothing to read, or nothing new. */
export async function enrichOne(d: Deps, model: Model, r: CrmRecord, w: Writer, ai: ReturnType<typeof aiFor> | null, may?: (objectId: Id) => boolean): Promise<CrmRecord | null> {
  const domain = await domainOfRecord(d.admin, model, r, may);
  if (!domain) return null;
  const person = r.objectId === objectBySlug(model, "people")?.id;
  // a company made from an email address was named after it ("Wongarchitects"): its own website knows better, unless a person has renamed it
  const name = person ? undefined : model.attributes.find((a) => a.objectId === r.objectId && a.type === "text" && a.config.enrich === "name" && !a.archived);
  const guessed = (x: CrmRecord) => !!name && (x.name === nameOfHost(domain) || misnamed(x.name, domain));
  const found = await enrichRecord({
    domain, person: person ? r.name : null, attributes: model.attributes.filter((a) => a.objectId === r.objectId), current: name && guessed(r) ? { ...r.values, [name.id]: null } : r.values, hasLogo: !!r.logoUrl,
    ctx: { now: d.now(), currency: model.settings.currency },
  }, { net: d.net, ai: ai?.key ? ai : null });
  if (!found || (!Object.keys(found.values).length && !found.logoUrl)) return null;
  // what was filled in while the site was being read stays
  const now = await one<CrmRecord>("crm_records", d.admin.from("crm_records").select("*").eq("id", r.id).maybeSingle());
  if (!now) return null;
  const values: Values = Object.fromEntries(Object.entries(found.values).filter(([id]) => isEmpty(now.values[id]))) as Record<Id, Value>;
  const better = name && guessed(now) ? betterName(found.values[name.id], domain) : null;
  if (name && better && better !== now.name) values[name.id] = better;
  const patch: RowPatch = { id: r.id, values, ...(found.logoUrl && !now.logoUrl ? { logoUrl: found.logoUrl } : {}) };
  if (!Object.keys(values).length && !patch.logoUrl) return null;
  return (await w.saveRecords(r.objectId, [patch], "enrichment")).saved[0] ?? null;
}
export const ENRICH_MAX = 50;
export async function enrichRecords(d: Deps, c: Caller, ids: unknown, deadline: Date): Promise<{ done: number; skipped: number } & LeftOver> {
  const records = await callerRecords(c, ids, ENRICH_MAX);
  for (const o of unique(records.map((r) => r.objectId))) mustWrite(c, o);
  const w = asKanbo(d, c.model.workspaceId, c.userId), ai = aiFor(d, c.userId);
  let done = 0, left = 0, skipped = (Array.isArray(ids) ? unique(ids).length : 0) - records.length;
  const queue = [...records];
  const worker = async () => {
    for (let r = queue.shift(); r; r = queue.shift()) {
      if (d.now() >= deadline) { left++; continue; }
      try { if (await enrichOne(d, c.model, r, w, ai, (id) => levelOn(c, id) >= 1)) done++; else skipped++; }
      catch (e) { skipped++; d.warn("enrich", e instanceof CrmFail ? e.code : e instanceof Error ? e.name : undefined); }
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  return { done, skipped, ...leftOver(left, "time") };
}

export async function draftEmail(d: Deps, c: Caller, q: Record<string, unknown>): Promise<{ subject: string; body: string }> {
  const instruction = String(q.instruction ?? "").trim();
  if (!instruction) throw invalid("Say what the email should do.");
  const r = q.recordId ? await callerRecord(c, q.recordId) : null;
  // the caller's own view, still leaving out subjects their teammates keep to themselves
  const facts = r ? await recordFacts(d.admin, ctxFor(d, c), r) : null;
  return await emailDraft({ instruction, subject: String(q.subject ?? ""), body: String(q.body ?? ""), from: c.member.name, facts }, await aiForMe(d, c));
}

const callerCall = async (c: Caller, id: unknown): Promise<CrmCall> => {
  const call = isId(id) ? await one<CrmCall>("crm_calls", c.db.from("crm_calls").select("*").eq("workspace_id", c.model.workspaceId).eq("id", id).maybeSingle()) : null;
  if (!call) throw notFound("That call isn't there any more.");
  return call;
};
export async function summarizeCall(d: Deps, c: Caller, callId: unknown, templateId?: unknown): Promise<CrmCall> {
  const call = await callerCall(c, callId);
  const template = templateId ? (isId(templateId) ? await run<{ prompt: string } | null>(c.db.from("crm_call_templates").select("prompt").eq("workspace_id", c.model.workspaceId).eq("id", templateId).maybeSingle()) : null) : undefined;
  if (template === null) throw notFound("That template isn't there any more.");
  if (!call.transcript.trim()) throw invalid("Add the call's transcript or notes first.");
  const records = call.recordIds.length ? await callerRecords(c, call.recordIds, 100) : [];
  if (call.createdBy !== c.userId && !records.some((r) => levelOn(c, r.objectId) >= 2)) throw forbidden("You can see this call but not change it.");
  // everyone who can open any of its records reads the summary: names only from what the whole team can open, unless it's all one kind
  const shown = records.length === call.recordIds.length && unique(records.map((r) => r.objectId)).length === 1 ? records : records.filter((r) => (c.model.objects.find((x) => x.id === r.objectId)?.access.workspace ?? 0) >= 1);
  const { summary, actions } = await callSummary({ title: call.title, at: call.at, people: shown.map((r) => r.name), transcript: call.transcript, template: template?.prompt }, { ...aiFor(d, c.userId), about: aboutTeam(c.model) });
  const rows = await many<CrmCall>("crm_calls", d.admin.from("crm_calls").update({ summary, actions }).eq("id", call.id).select("*"));
  if (!rows[0]) throw notFound("That call isn't there any more.");
  return rows[0];
}
/** The email to send after a call. It goes to the people on it whom the caller can open, by their first address; nothing is sent or kept here. */
export async function followUp(d: Deps, c: Caller, callId: unknown): Promise<{ to: string[]; subject: string; body: string }> {
  const call = await callerCall(c, callId);
  if (!call.transcript.trim() && !call.summary.trim()) throw invalid("Add the call's transcript or notes first.");
  const people = objectBySlug(c.model, "people"), email = people && attrOf(c.model, people.id, "email", "email_addresses");
  const on = (call.recordIds.length ? await callerRecords(c, call.recordIds, 100) : []).filter((r) => r.objectId === people?.id);
  const to = unique(on.flatMap((r) => (email ? texts(r.values[email.id]).slice(0, 1) : []))).slice(0, 20);
  const { subject, body } = await followUpEmail({ title: call.title, at: localDay(call.at, ctxFor(d, c).tz), people: on.map((r) => r.name), summary: call.summary, actions: call.actions ?? [], transcript: call.transcript, from: c.member.name }, await aiForMe(d, c));
  return { to, subject, body };
}

// ---------- research on the web ----------
const WEB_OFF = "Web research is off. An admin can turn it on in Settings.", WEB_DONE = "That's all of today's web research. It starts again tomorrow.";
const NO_WEB_TYPES = new Set(["record", "user", "interaction", "strength", "formula"]);
/** The one door to the web search. What leaves is a person's or company's name, its website and the question; a record that's neither (a deal's name
 *  can say a lot) is looked up by its company. `may`: which objects whoever asks can open. Counted for the workspace before it asks. */
export async function researchFor(d: Deps, model: Model, r: CrmRecord, question: string, ai: AiPorts, may: (objectId: Id) => boolean): Promise<{ text: string; sources: WebSource[]; left: number }> {
  if (!model.settings.aiWeb) throw forbidden(WEB_OFF);
  const objects = [objectBySlug(model, "people")?.id, objectBySlug(model, "companies")?.id];
  let about = r;
  if (!objects.includes(r.objectId)) {
    const links = model.attributes.filter((a) => a.objectId === r.objectId && a.type === "record" && !a.archived && !!objects[1] && a.config.objects?.includes(objects[1])).sort((a, b) => Number(!!a.multi) - Number(!!b.multi) || a.position - b.position);
    const id = links.flatMap((a) => texts(r.values[a.id]))[0];
    const co = id ? await one<CrmRecord>("crm_records", d.admin.from("crm_records").select("*").eq("workspace_id", model.workspaceId).eq("id", id).maybeSingle()) : null;
    if (!co || !may(co.objectId)) throw invalid("Kanbo can look up a person or a company. Link this to its company first.");
    about = co;
  }
  if (!withoutContacts(about.name)) throw invalid("Give this a name first, so there's something to look up.");
  return await lookUp(d, model, { name: about.name, domain: await domainOfRecord(d.admin, model, about, may), question }, ai);
}
export async function lookUp(d: Deps, model: Model, q: { name: string; domain: string | null; question: string }, ai: AiPorts): Promise<{ text: string; sources: WebSource[]; left: number }> {
  if (!model.settings.aiWeb) throw forbidden(WEB_OFF);
  if (!ai.key) throw new AiError("no_key");
  if (!(await ai.spend())) throw new AiError("daily_limit");
  const left = await run<number | null>(d.admin.rpc("crm_use_research", { p_ws: model.workspaceId }));
  if (left === null || left === undefined) throw new CrmFail("CRM_LIMIT", WEB_DONE);
  const got = await webAnswer(q, ai);
  return { text: got?.text ?? "", sources: got?.sources ?? [], left };
}
/** "Research on the web", for one record. The values are suggestions: nothing is saved. */
export async function research(d: Deps, c: Caller, q: { recordId?: unknown; question?: unknown; attributeIds?: unknown }): Promise<ResearchReply> {
  if (!c.model.settings.aiWeb) throw forbidden(WEB_OFF);
  const r = await callerRecord(c, q.recordId), wanted = unique((Array.isArray(q.attributeIds) ? q.attributeIds : []).filter(isId)).slice(0, 20);
  const attrs = c.model.attributes.filter((a) => wanted.includes(a.id) && a.objectId === r.objectId && !a.archived && !NO_WEB_TYPES.has(a.type));
  const typed = String(q.question ?? "").trim().slice(0, 1000);
  // without a question, the names of the details asked for are the question
  const question = [typed, attrs.length ? `${typed ? "Also find" : "Find"} their: ${attrs.map((a) => a.title.toLowerCase()).join(", ")}.` : ""].filter(Boolean).join(" ");
  const ai = aiFor(d, c.userId), got = await researchFor(d, c.model, r, question, ai, (id) => levelOn(c, id) >= 1);
  if (!got.sources.length) return { ...got, values: {} };
  // what it found is worth showing, even when picking values out of it doesn't work
  const values = await valuesFrom(got.text, attrs, { ...ai, async spend() { return true; } }, { now: d.now(), currency: c.model.settings.currency }).catch((e) => { if (e instanceof AiError) return {}; throw e; });
  return { ...got, values };
}

// ---------- forgetting ----------
export async function forgetPerson(d: Deps, c: Caller, q: { recordId?: unknown; typed?: unknown }): Promise<{ emails: number; notes: number; files: number }> {
  const r = await callerRecord(c, q.recordId);
  const { emails, notes, files, paths } = (await run<{ emails: number; notes: number; files: number; paths: string[] }>(d.admin.rpc("crm_forget", { p_ws: c.model.workspaceId, p_record: r.id, p_typed: String(q.typed ?? "").slice(0, 500), p_actor: c.userId })))!;
  // the database queues each stored file as its row goes: one that can't be deleted now is tried again every minute
  if (paths?.length && d.admin.storage) {
    for (const part of chunks(paths, 100)) { const { error } = await d.admin.storage.from("crm-files").remove(part); if (error) d.warn("forgetting files", "remove"); }
  }
  return { emails, notes, files };
}
