/* ============================================================
   KANBO CRM — the real backend: reads through row-level security,
   writes through the crm_* functions of 0062 (they keep the rules),
   and the `crm` edge function for email, AI and automations.
   Realtime brings everyone else's changes in as they happen.
   ============================================================ */
import type { RealtimeChannel, SupabaseClient } from "@supabase/supabase-js";
import type {
  Attribute, Change, CrmCall, CrmComment, CrmEntry, CrmFile, CrmList, CrmMailbox, CrmNote, CrmNotice, CrmObject, CrmRecord, CrmSettings, CrmTask, CrmView, Dashboard, EmailTemplate,
  Enrollment, Favorite, Id, Interaction, Member, NoteTemplate, OutboxItem, Report, Rule, Sequence, Workflow, WorkflowRun,
} from "../../../supabase/functions/_shared/crm/types";
import { supabase } from "../../lib/supabase";
import { CrmError, newUuid, NoteChanged, WorkflowChanged, type AskReply, type Boot, type CrmBackend, type LiveEvent, type ThreadMessage, type UpsertResult } from "./backend";
import { CrmFunction } from "./remoteFunction";
import { cantReach, COLS, fromRow, fromRows, isLost, toError, toRow, withOwn, type Table } from "./remoteRows";
import { remoteCampaigns, SENDING_NOT_READY } from "./remoteCampaigns";
import { remoteWave3 } from "./remoteWave3";
import type { Everything } from "./wave3";
import { recordsNamed, withBody, withNames } from "./noteText";
import { fileError } from "../../lib/newPeople";
import { pageGoing } from "../../lib/pageGoing";

const PAGE = 1000;
/** how many pages of one table are fetched at once */
const LANES = 6;
const IDS_PER_URL = 100;
/** the most crm_upsert_records takes at once */
const UPSERT_ROWS = 200;
const PUMP_MS = 2 * 60_000;
const DEAF_MS = 60_000;
const MAX_FILE = 25 * 1024 * 1024;
const RETRY_MS = 700;
/** the CRM opens without knowing whether email and AI are there, if finding out takes longer than this */
const READY_MS = 1500;

type Reply = { data: unknown; error: unknown; status?: number };
type Side = Extract<LiveEvent, { type: "record_side" }>["what"];
type Model = Record<string, unknown>;
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const chunk = <T,>(xs: T[], n: number): T[][] => { const out: T[][] = []; for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n)); return out; };
const cols = (t: Table): string => COLS[t];
const newer = (a: string, b: string): number => (a < b ? 1 : a > b ? -1 : 0);
const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/* the ids' space, for reading a big table in several places at once: ids are random, so a slice of it is a slice of the rows */
const SPACE = 2 ** 32;
const placeOf = (id: Id): number => parseInt(id.slice(0, 8), 16);
const idAt = (n: number): Id => `${Math.floor(n).toString(16).padStart(8, "0")}-0000-0000-0000-000000000000`;

export function createSupabaseBackend(client: SupabaseClient | null = supabase): CrmBackend {
  if (!client) throw new Error("Supabase isn't configured.");
  const db: SupabaseClient = client;
  const fn = new CrmFunction(db, () => tell({ type: "schema" }));
  const campaignsFn = new CrmFunction(db, undefined, "campaigns", SENDING_NOT_READY);
  let ws: Id | null = null, me: Id | null = null, token: string | null = null;
  const started = new Set<Id>();
  // a deletion arrives as an id alone: these say where it was
  const objectOf = new Map<Id, Id>(), listOf = new Map<Id, Id>(), aboutOf = new Map<Id, Id[]>();
  /** object or list → its workspace: a save still finishing after someone switches workspace goes where it belongs */
  const homeOf = new Map<Id, Id>();
  const titles = new Map<Id, string>();
  let tell: (e: LiveEvent) => void = () => {};
  let pumpSoon: () => void = () => {};
  /** did the `crm` function answer, the last time it was asked? null: nobody knows yet */
  let extrasThere: boolean | null = null;
  /** workspace → is Campaigns on there, the last time that could be read */
  const campaignsIn = new Map<Id, boolean>();
  let automated = false; // is any workflow switched on? (if not, a change has nothing to set off)

  const here = (): Id => { if (!ws) throw new CrmError("NOT_READY", "Open a workspace first."); return ws; };
  const home = (id: Id | undefined): Id => (id && homeOf.get(id)) || here();
  const from = (t: string) => db.from(t);

  /* ------------------------------ asking ------------------------------ */
  async function ask<T>(q: PromiseLike<Reply>): Promise<T> {
    let r: Reply;
    try { r = await q; } catch (e) { throw toError(e); }
    if (r.error) throw toError(r.error, r.status);
    return r.data as T;
  }
  /** A read: asked once more if the answer got lost on the way. */
  async function read<T>(q: () => PromiseLike<Reply>): Promise<T> {
    try { return await ask<T>(q()); } catch (e) { if (!isLost(e)) throw e; await wait(RETRY_MS); return ask<T>(q()); }
  }
  /** The database says what was wrong with a value; which field it was in comes beside it, and belongs in the sentence. */
  const naming = (e: unknown): unknown => {
    const title = e instanceof CrmError ? titles.get(e.detail?.attributeId ?? "") : undefined;
    return title && !(e as CrmError).message.includes(title) ? new CrmError((e as CrmError).code, `${title}: ${(e as CrmError).message}`, (e as CrmError).detail) : e;
  };
  /** As the page closes. The client's own requests ask who's signed in before they go, and end with the page; one of these goes at once, and the browser finishes it. */
  const lasting = (method: "POST" | "DELETE", path: string, body?: object): Promise<Reply> => fetch(`${import.meta.env.VITE_SUPABASE_URL as string | undefined || ""}/rest/v1/${path}`, {
    method, keepalive: true,
    headers: { apikey: (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined) || "", Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(method === "DELETE" ? { Prefer: "return=representation" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  }).then(async (r) => { const said = await r.json().catch(() => null) as unknown; return { data: r.ok ? said : null, error: r.ok ? null : said ?? { message: "" }, status: r.status }; });
  const closing = () => pageGoing() && !!token;
  const rpc = async <T,>(name: string, args: Record<string, unknown>): Promise<T> => { try { return await ask<T>(closing() ? lasting("POST", `rpc/${name}`, args) : db.rpc(name, args)); } catch (e) { throw naming(e); } };
  /** Every row, however many (the API gives 1,000 at a time). */
  async function all<T>(t: Table, narrow: (q: Query) => Query, order = "id"): Promise<T[]> {
    const out: T[] = [];
    for (let at = 0; ; at += PAGE) {
      const rows = await read<object[]>(() => { const q = narrow(from(t).select(cols(t)) as unknown as Query).order(order); return (order === "id" ? q : q.order("id")).range(at, at + PAGE - 1); });
      out.push(...fromRows<T>(rows));
      if (rows.length < PAGE) return out;
    }
  }

  const record = (row: object): CrmRecord => { const r = fromRow<CrmRecord>(row); objectOf.set(r.id, r.objectId); return r; };
  const entry = (row: object): CrmEntry => { const e = fromRow<CrmEntry>(row); listOf.set(e.id, e.listId); return e; };
  const records = (rows: unknown): CrmRecord[] => (Array.isArray(rows) ? rows.map((r) => record(r as object)) : []);
  const entries = (rows: unknown): CrmEntry[] => (Array.isArray(rows) ? rows.map((r) => entry(r as object)) : []);
  const note = (n: CrmNote): CrmNote => { aboutOf.set(n.id, [n.recordId, ...n.linkedIds].filter((x): x is Id => !!x)); return withBody(n); };
  /** Notes with the records in them called by name: row-level security gives only the names this person may know, and the rest stay "a record". */
  async function called(list: CrmNote[]): Promise<CrmNote[]> {
    const names = new Map<Id, string>(), ids = [...new Set(list.flatMap((n) => recordsNamed(n.body)))];
    const look = async (want: Id[]) => { for (const l of chunk(chunk(want, IDS_PER_URL), LANES)) for (const rows of await Promise.all(l.map((part) => read<{ id: Id; name: string }[]>(() => from("crm_records").select("id, name").in("id", part))))) for (const r of rows) names.set(r.id, r.name || "No name"); };
    try {
      await look(ids);
      // one that was merged into another goes by that one's name
      for (const part of chunk(ids.filter((id) => !names.has(id)), 500)) {
        const into = await read<Record<Id, Id> | null>(() => db.rpc("crm_merged_into", { p_ws: here(), p_ids: part })) ?? {};
        await look([...new Set(Object.values(into))].filter((id) => !names.has(id)));
        for (const [old, kept] of Object.entries(into)) if (names.has(kept)) names.set(old, names.get(kept)!);
      }
    } catch { /* the notes are there, only not every name in them */ }
    return list.map((n) => withNames(n, (id) => names.get(id)));
  }
  const known = <T extends { id: Id }>(ids: Set<Id>, rows: T[]): T[] => { for (const x of rows) ids.add(x.id); return rows; };
  /** a value inside or(): in quotes, so its commas, dots and brackets are only text */
  const quoted = (v: string): string => `"${v.replace(/[\\"]/g, "\\$&")}"`;
  const comment = (c: CrmComment): CrmComment => { aboutOf.set(c.id, [c.recordId]); return c; };
  /** Every word of a search, wherever in these columns it was said (each has its word index). */
  const saying = (x: Query, q: string | undefined, columns: string[]): Query => {
    for (const w of (q ?? "").trim().slice(0, 200).split(/\s+/).filter(Boolean).slice(0, 12)) { const like = quoted(`%${w.replace(/[\\%_]/g, "\\$&")}%`); x = x.or(columns.map((c) => `${c}.ilike.${like}`).join(",")); }
    return x;
  };
  /** Notes or calls, of which a workspace has any number: just these, however old; all there are on a record; or the latest of them. */
  async function latest<T>(t: "crm_notes" | "crm_calls", at: string, q: { ids?: Id[]; recordId?: Id; limit?: number }, narrow: (x: Query) => Query): Promise<T[]> {
    const mine = (x: Query) => narrow(x.eq("workspace_id", here())), start = () => mine(from(t).select(cols(t)) as unknown as Query);
    // (an address can name anything, and the database takes only ids)
    if (q.ids) return (await Promise.all(chunk(q.ids.filter((id) => ID.test(id)), IDS_PER_URL).map((ids) => read<object[]>(() => start().in("id", ids))))).flatMap((rows) => fromRows<T>(rows));
    if (q.recordId && !q.limit) return all<T>(t, mine);
    return fromRows<T>(await read(() => start().order(at, { ascending: false }).limit(q.limit ?? 200)));
  }

  /** A whole table in pages of 1,000 by id. The first page says how thickly the ids lie; the rest of the space is then
   *  shared out and read side by side, each page going to the screen as it lands. */
  async function pages<T extends { id: Id }>(t: "crm_records" | "crm_entries" | "crm_notes" | "crm_comments" | "crm_files" | "crm_calls" | "crm_enrollments", column: string, id: Id, map: (rows: unknown) => T[], onPage?: (rows: T[]) => void): Promise<T[]> {
    const out: T[] = [];
    const page = async (after: Id | null, start: Id | null, end: Id | null): Promise<T[]> => {
      const rows = map(await read<object[]>(() => {
        let q = from(t).select(cols(t)).eq(column, id);
        if (after) q = q.gt("id", after); else if (start) q = q.gte("id", start);
        if (end) q = q.lt("id", end);
        return q.order("id").limit(PAGE);
      }));
      out.push(...rows);
      if (rows.length) onPage?.(rows);
      return rows;
    };
    const first = await page(null, null, null);
    if (first.length < PAGE) return out;
    const reached = placeOf(first[first.length - 1]!.id);
    const left = Math.max(1, Math.ceil((((SPACE - reached) / Math.max(1, reached)) * PAGE) / (PAGE * 0.85)));
    const parts = Math.min(left, 60), width = (SPACE - reached) / parts;
    const jobs = Array.from({ length: parts }, (_, i) => ({ after: i ? null : first[first.length - 1]!.id, start: i ? idAt(reached + width * i) : null, end: i === parts - 1 ? null : idAt(reached + width * (i + 1)) }));
    const lane = async () => {
      for (let job = jobs.shift(); job; job = jobs.shift()) {
        let rows = await page(job.after, job.start, job.end);
        while (rows.length === PAGE) rows = await page(rows[rows.length - 1]!.id, null, job.end);
      }
    };
    await Promise.all(Array.from({ length: Math.min(LANES, parts) }, () => lane().catch((e: unknown) => { jobs.length = 0; throw e; })));
    return out;
  }
  /** Page after page from a function that gives `size` at a time: `next` asks for what comes after the last one. */
  async function inTurn<T>(size: number, next: (last: T | undefined) => Promise<T[]>, onPage: (rows: T[]) => void): Promise<T[]> {
    const out: T[] = [];
    for (;;) {
      const rows = await next(out[out.length - 1]);
      for (const x of rows) out.push(x);
      if (rows.length) onPage(rows);
      if (rows.length < size) return out;
    }
  }
  /** Each kind whole, for everything(). */
  const whole: { [K in keyof Everything]: (onPage: (rows: readonly unknown[]) => void) => Promise<Everything[K][]> } = {
    notes: async (on) => called(await pages("crm_notes", "workspace_id", here(), (rows) => fromRows<CrmNote>(rows).map(note), on)),
    comments: (on) => pages("crm_comments", "workspace_id", here(), (rows) => fromRows<CrmComment>(rows).map(comment), on),
    files: (on) => pages("crm_files", "workspace_id", here(), (rows) => fromRows<CrmFile>(rows), on),
    calls: (on) => pages("crm_calls", "workspace_id", here(), (rows) => fromRows<CrmCall>(rows), on),
    enrollments: (on) => pages("crm_enrollments", "workspace_id", here(), (rows) => fromRows<Enrollment>(rows), on),
    tasks: (on) => inTurn<CrmTask>(PAGE, async (last) => known(taskIds, fromRows<CrmTask>(await read(() => db.rpc("crm_tasks", { p_ws: here(), p_done: true, p_after: last?.id ?? idAt(0) })))), on),
    interactions: (on) => inTurn<Interaction>(500, (last) => backend.interactions({ limit: 500, before: last?.at }), on),
    optOuts: (on) => inTurn<Everything["optOuts"]>(500, (last) => backend.optOuts({ limit: 500, before: last?.at }), on),
  };

  /* ------------------------------ writing plain rows ------------------------------ */
  const named = (x: { name?: string; id?: Id }, what: string): void => { if ((!x.id || x.name !== undefined) && !(x.name ?? "").trim()) throw new CrmError("CRM_REQUIRED", `Give the ${what} a name.`); };
  async function put<T>(t: Table, x: Partial<T> & { id?: Id }, what: string, fresh: Model = {}, not: string[] = []): Promise<T> {
    const row = toRow(x, not);
    if (!x.id) return fromRow<T>(await ask<object>(from(t).insert({ ...fresh, ...row, workspace_id: here() }).select(cols(t)).single()));
    const got = await ask<object[]>(Object.keys(row).length ? from(t).update(row).eq("id", x.id).select(cols(t)) : from(t).select(cols(t)).eq("id", x.id));
    if (!got[0]) throw new CrmError("CRM_NOT_FOUND", `That ${what} isn't there any more, or you can't change it.`);
    return fromRow<T>(got[0]);
  }
  /** Row-level security refuses a delete by finding nothing to delete. */
  async function drop(t: Table, id: Id, what: string): Promise<void> {
    const gone = await ask<object[]>(closing() ? lasting("DELETE", `${t}?id=eq.${encodeURIComponent(id)}&select=id`) : from(t).delete().eq("id", id).select("id"));
    if (gone.length) return;
    const still = await read<object[]>(() => from(t).select("id").eq("id", id));
    if (still.length) throw new CrmError("CRM_FORBIDDEN", `You can't delete this ${what}. Ask whoever made it, or a workspace admin.`);
    tell({ type: "doubt" });
  }
  const side = (recordIds: (Id | null | undefined)[], what: Side) => tell({ type: "record_side", recordIds: recordIds.filter((x): x is Id => !!x), what });
  const changed = () => { if (automated) pumpSoon(); };
  const automation = () => { tell({ type: "automation" }); pumpSoon(); };
  const call = async <T,>(action: string, args: object = {}): Promise<T> => { try { return await fn.call<T>(here(), action, args); } catch (e) { throw naming(e); } };

  /** Saves that make something are sent with ids chosen here. If the answer gets lost, the same save goes again: were it
   *  in after all, the database says "already there", and what's there is the answer. */
  async function onceOnly<T extends { id: Id }>(sent: { id?: Id; create?: boolean }[], send: () => Promise<T[]>, look: (ids: Id[]) => Promise<T[]>): Promise<T[]> {
    try {
      try { return await send(); } catch (e) { if (!isLost(e)) throw e; await wait(RETRY_MS); return await send(); }
    } catch (e) {
      // (refused at the first go too: someone pressed "Try again" after both answers were lost)
      const ids = sent.map((r) => r.id!), made = sent.filter((r) => r.create).map((r) => r.id!);
      if (!made.length || isLost(e)) throw e;
      const there = new Map((await look(ids).catch(() => [])).map((r) => [r.id, r]));
      if (!made.every((id) => there.has(id))) throw e;
      return ids.map((id) => there.get(id)).filter((r): r is T => !!r);
    }
  }

  /** Something for the database as the page closes, and nobody waiting to hear how it went. */
  const parting = (fn: string, args: () => object) => { if (token && ws) lasting("POST", `rpc/${fn}`, args()).catch(() => {}); };

  /** everyone's rows in the workspace, so a deletion in another one isn't taken for somebody leaving this one */
  const seats = new Set<string>();
  /** the "CRM tasks" project its tasks live in, and every other task shown here: which of Kanbo's own task changes matter to it */
  /** the CRM's own project, and the ones its workflows put tasks in */
  let taskProjects = new Set<unknown>();
  const taskIds = new Set<Id>(), noticeIds = new Set<Id>();
  const unreadCount = (workspaceId: Id, uid: Id) => read<number>(() => { const q = from("crm_notices").select("id", { count: "exact", head: true }).eq("workspace_id", workspaceId).eq("user_id", uid).is("read_at", null); return q.then((r) => ({ data: r.count ?? 0, error: r.error, status: r.status })); });
  async function membersOf(workspace: Id): Promise<Member[]> {
    type M = { id?: string; user_id: string | null; name: string | null; email: string | null; role: Member["role"]; joined_at?: string | null };
    type P = { id: string; first_name: string | null; last_name: string | null; email: string | null; avatar_url: string | null };
    const [rows, spaces] = await Promise.all([
      read<M[]>(() => db.from("workspace_members").select("id,user_id,name,email,role").eq("workspace_id", workspace).eq("status", "active")),
      read<{ owner_id: string | null }[]>(() => db.from("workspaces").select("owner_id").eq("id", workspace)),
    ]);
    seats.clear();
    for (const m of rows) if (m.id) seats.add(m.id);
    const by = new Map<Id, Member>();
    const owner = spaces[0]?.owner_id;
    for (const m of rows) if (m.user_id) by.set(m.user_id, { id: m.user_id, name: m.name || "", email: m.email || "", avatarUrl: null, role: m.role });
    if (owner && !by.has(owner)) by.set(owner, { id: owner, name: "", email: "", avatarUrl: null, role: "owner" });
    // names and photos are a nicety: without them people go by their addresses
    // (the account's, not the row's: that's the one they were invited at, and they may have joined with another, 0066)
    const profiles = await Promise.all(chunk([...by.keys()], IDS_PER_URL).map((ids) => read<P[]>(() => db.from("profiles").select("id,first_name,last_name,email,avatar_url").in("id", ids)).catch(() => [] as P[])));
    for (const p of profiles.flat()) {
      const m = by.get(p.id)!;
      by.set(p.id, { ...m, name: [p.first_name, p.last_name].filter(Boolean).join(" ").trim() || m.name, email: p.email || m.email, avatarUrl: p.avatar_url });
    }
    return [...by.values()].map((m) => ({ ...m, name: m.name || m.email.split("@")[0] || "Teammate" })).sort((a, b) => a.name.localeCompare(b.name));
  }

  async function boot(workspaceId: Id): Promise<Boot> {
    ws = workspaceId;
    const { data, error } = await db.auth.getSession();
    // (a sign-in that couldn't be renewed for want of a connection is still a sign-in)
    if (!data.session && error && /fetch|network|retryable/i.test(`${error.name} ${error.message}`)) throw cantReach();
    me = data.session?.user.id ?? null; token = data.session?.access_token ?? null;
    if (!me) throw new CrmError("CRM_FORBIDDEN", "You've been signed out. Reload the page and sign in again.");
    const uid = me;
    if (!started.has(workspaceId)) { await read(() => db.rpc("crm_start", { p_ws: workspaceId })); started.add(workspaceId); }
    const mine = (q: Query) => q.eq("workspace_id", workspaceId);
    // (whole: whether Campaigns is on is marked on them, and a database from before 0063 has no such column to ask for by name)
    const setup = read<Model[]>(() => from("crm_settings").select("*").eq("workspace_id", workspaceId));
    // email and AI are extras: slow to wake, they don't hold up the companies. When they do answer, the app looks again.
    // Only the first opening waits for them at all: every change to the setup reads all this again, and goes by the last answer.
    const extras = fn.ready();
    void extras.then((yes) => { const said = extrasThere; extrasThere = yes; if (yes && said === false) tell({ type: "schema" }); });
    const [members, settings, objects, attributes, lists, shown, rules, favorites, dashboards, sequences, workflows, mailboxes, own, unread, functions, campaigns] = await Promise.all([
      membersOf(workspaceId), setup,
      all<CrmObject>("crm_objects", mine), all<Attribute>("crm_attributes", mine), all<CrmList>("crm_lists", mine), all<CrmView>("crm_views", mine), all<Rule>("crm_rules", mine),
      all<Favorite>("crm_favorites", (q) => mine(q).eq("user_id", uid)), all<Dashboard>("crm_dashboards", mine), all<Sequence>("crm_sequences", mine), all<Workflow>("crm_workflows", mine),
      all<CrmMailbox>("crm_mailboxes", mine), read<object[]>(() => db.rpc("crm_my_mailboxes", { p_ws: workspaceId })),
      unreadCount(workspaceId, uid),
      extrasThere ?? Promise.race([extras, wait(READY_MS).then(() => extrasThere ??= false)]),
      setup.then(([row]) => campaignsOn(workspaceId, row?.campaigns)),
    ]);
    const self = members.find((m) => m.id === uid);
    if (!self || self.role === "guest" || !settings[0]) throw new CrmError("CRM_FORBIDDEN", "The CRM is for the team in this workspace, not for guests.");
    automated = functions && workflows.some((w) => w.enabled && w.published);
    const row = settings[0], named = Object.fromEntries(cols("crm_settings").split(",").map((c) => [c, row[c]]));
    taskProjects = new Set([row.tasks_project_id, ...workflows.flatMap((w) => Object.values(w.published?.blocks ?? {}).map((b) => b.config?.projectId))].filter(Boolean));
    const position = <T extends { position: number }>(xs: T[]) => xs.sort((a, b) => a.position - b.position);
    const newest = <T extends { createdAt: string }>(xs: T[]) => xs.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    return {
      workspaceId, me: self, members, settings: fromRow<CrmSettings>(named), objects: position(objects), attributes: position(attributes), lists: position(lists), views: position(shown), rules,
      favorites: position(favorites), dashboards: position(dashboards), sequences: newest(sequences), workflows: newest(workflows), mailboxes: withOwn(mailboxes, own), unread: Number(unread ?? 0), functions, ai: functions && fn.ai, campaigns,
    };
  }
  /** Is Campaigns on here, and theirs to use? Only asked where the settings are marked (0063 keeps the mark): everywhere else, and in a database
   *  from before it, nobody makes a request more. It's one more thing in the sidebar and no more, so whatever happens to the question (a slow
   *  answer, none) the CRM opens: by the last answer, or without it. An answer that comes too late for this opening is told once it's there. */
  async function campaignsOn(workspaceId: Id, marked: unknown): Promise<boolean> {
    if (!marked) { campaignsIn.delete(workspaceId); return false; }
    let late = false;
    const last = () => campaignsIn.get(workspaceId) ?? false;
    const asked = read<{ enabled: boolean }[] | null>(() => from("mkt_settings").select("enabled").eq("workspace_id", workspaceId))
      .then((r) => r?.[0]?.enabled === true, last)
      .then((on) => { const said = last(); campaignsIn.set(workspaceId, on); if (late && on !== said) tell({ type: "schema" }); return on; });
    return Promise.race([asked, wait(READY_MS).then(() => { late = true; return last(); })]);
  }

  /* ------------------------------ everyone else's changes ------------------------------ */
  function subscribe(workspaceId: Id, cb: (e: LiveEvent) => void, opts: { onReconnect?: () => void } = {}): () => void {
    let over = false, dropped = false, first = true, reopen: ReturnType<typeof setTimeout> | undefined, delay = 2000;
    let channel: RealtimeChannel | null = null;
    const since = new Date(Date.now() - 2 * 60_000).toISOString();
    tell = (e) => { if (!over) cb(e); };

    // a burst (an import, a bulk edit) reaches the store as one event
    const up = { records: new Map<Id, CrmRecord>(), entries: new Map<Id, CrmEntry>() }, gone = { records: new Set<Id>(), entries: new Set<Id>() }, again = { records: new Set<Id>(), entries: new Set<Id>() };
    let timer: ReturnType<typeof setTimeout> | null = null, tasksSoon: ReturnType<typeof setTimeout> | null = null, unreadSoon: ReturnType<typeof setTimeout> | null = null, flowsSoon: ReturnType<typeof setTimeout> | null = null;
    const flowsMoved = new Set<Id>();
    const later = () => { timer ??= setTimeout(() => { timer = null; void flush(); }, 50); };
    const flush = async () => {
      const ids = { records: [...again.records], entries: [...again.entries] };
      again.records.clear(); again.entries.clear();
      const emit = () => {
        if (over) return;
        const of = <T extends { id: Id }>(rows: Map<Id, T>, lost: Set<Id>, where: (r: T) => Id, home: Map<Id, Id>) => {
          const groups = new Map<Id, { upserted: T[]; deleted: Id[] }>();
          const at = (k: Id) => { let g = groups.get(k); if (!g) groups.set(k, g = { upserted: [], deleted: [] }); return g; };
          for (const r of rows.values()) at(where(r)).upserted.push(r);
          for (const id of lost) { const k = home.get(id); if (k) { at(k).deleted.push(id); home.delete(id); } } // (one we never saw needs no telling)
          rows.clear(); lost.clear();
          return groups;
        };
        for (const [objectId, g] of of(up.records, gone.records, (r) => r.objectId, objectOf)) cb({ type: "records", objectId, ...g });
        for (const [listId, g] of of(up.entries, gone.entries, (e) => e.listId, listOf)) cb({ type: "entries", listId, ...g });
      };
      emit();
      if (!ids.records.length && !ids.entries.length) return;
      try {
        const [r, e] = await Promise.all([byIds("crm_records", ids.records, records), byIds("crm_entries", ids.entries, entries)]);
        r.forEach((x) => up.records.set(x.id, x)); e.forEach((x) => up.entries.set(x.id, x));
        emit();
      } catch { /* the next look at them reads them again */ }
    };
    type Payload = { eventType?: string; new?: Model; old?: Model; errors?: unknown[] | null };
    const row = (kind: "records" | "entries") => (p: Payload) => {
      if (over) return;
      const id = String((p.eventType === "DELETE" ? p.old?.id : p.new?.id) ?? "");
      if (!id) return;
      if (p.eventType === "DELETE") { up[kind].delete(id); gone[kind].add(id); }
      else {
        gone[kind].delete(id);
        // a message leaves out big columns that didn't change, and everything when it's too long
        if (p.errors?.length || !p.new || !("values" in p.new) || p.new.values === null || p.new.updated_at === undefined || (kind === "records" && !("comms" in p.new))) again[kind].add(id);
        else if (kind === "records") { const r = record(p.new); up.records.set(id, r); } else { const e = entry(p.new); up.entries.set(id, e); }
      }
      later();
    };
    const about = (what: "notes" | "comments" | "files") => (p: Payload) => {
      const id = String((p.new?.id ?? p.old?.id) ?? "");
      if (p.eventType === "DELETE" ? !aboutOf.has(id) : p.new?.note_id) return;         // (a picture in a note comes with the note)
      const before = aboutOf.get(id) ?? [];
      const n = p.eventType !== "DELETE" && p.new;
      const now = n ? [n.record_id, ...(Array.isArray(n.linked_ids) ? n.linked_ids : [])].filter((x): x is Id => typeof x === "string") : [];
      if (n) aboutOf.set(id, now); else aboutOf.delete(id);
      tell({ type: "record_side", recordIds: [...new Set([...before, ...now])], what });
    };
    const catchUp = async () => {
      // what changed while the connection was being made
      const q = (t: "crm_records" | "crm_entries") => read<object[]>(() => from(t).select(cols(t)).eq("workspace_id", workspaceId).gt("updated_at", since).order("updated_at", { ascending: false }).limit(PAGE));
      try {
        const [r, e] = await Promise.all([q("crm_records"), q("crm_entries")]);
        records(r).forEach((x) => { if (!up.records.has(x.id)) up.records.set(x.id, x); });
        entries(e).forEach((x) => { if (!up.entries.has(x.id)) up.entries.set(x.id, x); });
        later();
      } catch { /* the pages being read now have most of it */ }
    };
    const open = (uid: Id) => {
      const filter = `workspace_id=eq.${workspaceId}`, schema = "public";
      let ch = db.channel(`crm-${workspaceId}-${++channelSeq}`);
      // deletions can't be filtered: they're matched to what's been read here instead
      const on = (table: string, handle: (p: Payload) => void, where = filter) => {
        for (const event of ["INSERT", "UPDATE"] as const) ch = ch.on("postgres_changes", { event: event as "INSERT", schema, table, filter: where }, handle as (p: unknown) => void);
        ch = ch.on("postgres_changes", { event: "DELETE", schema, table }, handle as (p: unknown) => void);
      };
      on("crm_records", row("records")); on("crm_entries", row("entries"));
      on("crm_notes", about("notes")); on("crm_comments", about("comments")); on("crm_files", about("files"));
      // Kanbo's own tasks: a burst of them (an import, a plan moved a week) is one look, not one each
      const task = (p: Payload) => {
        const id = String((p.new?.id ?? p.old?.id) ?? "");
        if (!taskIds.has(id) && !(p.eventType !== "DELETE" && taskProjects.has(p.new?.project_id))) return;
        tasksSoon ??= setTimeout(() => { tasksSoon = null; tell({ type: "record_side", recordIds: [], what: "tasks" }); }, 700);
      };
      // read, put back or removed in another tab
      const notices = (p: Payload) => {
        if (p.eventType === "DELETE" && !noticeIds.has(String(p.old?.id ?? ""))) return;
        unreadSoon ??= setTimeout(() => { unreadSoon = null; void unreadCount(workspaceId, uid).then((unread) => tell({ type: "unread", unread }), () => {}); }, 300);
      };
      const model = (p: Payload) => { if (p.eventType !== "DELETE" || modelIds.has(String(p.old?.id ?? ""))) tell({ type: "schema" }); };
      for (const t of ["crm_objects", "crm_attributes", "crm_lists", "crm_views"]) on(t, model);
      // somebody at work on a workflow saves it every second or so: only that one is read, and not again after saving it here
      on("crm_workflows", (p) => {
        if (p.eventType === "DELETE") return model(p);
        const id = String(p.new?.id ?? ""), at = String(p.new?.updated_at ?? "");
        if (!id || (at && Date.parse(at) <= Date.parse(flowAt.get(id) ?? ""))) return;
        flowsMoved.add(id);
        flowsSoon ??= setTimeout(() => {
          flowsSoon = null;
          const ids = [...flowsMoved]; flowsMoved.clear();
          read<object[]>(() => from("crm_workflows").select(cols("crm_workflows")).in("id", ids)).then((rows) => {
            for (const w of rows.map((r) => fromRow<Workflow>(r))) { const on = flowRuns.get(w.id); mineNow(w); modelIds.add(w.id); tell(on === liveOf(w) ? { type: "workflow", workflow: w } : { type: "schema" }); }
          }, () => { /* the next look at it reads it again */ });
        }, 400);
      });
      // what someone has just lost access to can't be sent to them; that the setup moved can (0062, crm_trg_access_moved)
      ch = ch.on("postgres_changes", { event: "UPDATE", schema, table: "crm_settings", filter }, (() => tell({ type: "schema" })) as (p: unknown) => void);
      // somebody joined, left, or may do more or less than before: perhaps the person looking
      on("workspace_members", (p) => { if (p.eventType !== "DELETE" || seats.has(String(p.old?.id ?? ""))) tell({ type: "schema" }); });
      on("tasks", task);
      ch = ch.on("postgres_changes", { event: "UPDATE", schema, table: "crm_notices", filter: `user_id=eq.${uid}` }, notices as (p: unknown) => void);
      ch = ch.on("postgres_changes", { event: "DELETE", schema, table: "crm_notices" }, notices as (p: unknown) => void);
      ch = ch.on("postgres_changes", { event: "INSERT", schema, table: "crm_notices", filter: `user_id=eq.${uid}` }, ((p: Payload) => { if (p.new?.workspace_id !== workspaceId) return; noticeIds.add(String(p.new.id)); tell({ type: "notice", notice: fromRow<CrmNotice>(p.new) }); }) as (p: unknown) => void);
      channel = ch;
      ch.subscribe((status) => {
        if (over || channel !== ch) return;
        if (status === "SUBSCRIBED") {
          delay = 2000;
          if (first) { first = false; void catchUp(); } else if (dropped) opts.onReconnect?.();
          dropped = false;
        } else {
          dropped = true; // the client rejoins by itself after an error; one the server closed has to be opened again
          if (status === "CLOSED" && !reopen) reopen = setTimeout(() => { reopen = undefined; void db.removeChannel(ch); if (!over) open(uid); }, delay = Math.min(delay * 2, 60_000));
        }
      });
    };
    // once, as whoever is signed in: now, or when that's known again (out of reach for a moment, nobody can say who it is)
    let opened = false;
    const openAs = (uid: Id | undefined) => { if (!uid || over || opened) return; opened = true; open(uid); };
    void db.auth.getSession().then(({ data }) => openAs(data.session?.user.id), () => {});

    // whatever is due (workflows, sequence steps, emails) runs while the app is open, without waiting for the scheduler
    let soon: ReturnType<typeof setTimeout> | null = null, last = 0, running = false;
    const pump = async () => {
      if (over || running || (typeof document !== "undefined" && document.visibilityState === "hidden") || !(await fn.ready())) return;
      running = true; last = Date.now();
      try { await fn.call(workspaceId, "pump"); tell({ type: "automation" }); }
      catch (e) { if (e instanceof CrmError && e.code === "CRM_FORBIDDEN") tell({ type: "doubt", refused: e }); /* (the scheduler does the work) */ }
      running = false;
    };
    pumpSoon = () => { if (over || soon) return; soon = setTimeout(() => { soon = null; void pump(); }, Math.max(1500, last + 6000 - Date.now())); };
    const opening = setTimeout(() => void pump(), 3000);
    const every = setInterval(() => void pump(), PUMP_MS);
    // with no live connection nothing says that something was taken away from them, or given: looked at once a minute until there is one
    const deaf = setInterval(() => { if ((first || dropped) && (typeof document === "undefined" || document.visibilityState !== "hidden")) tell({ type: "schema" }); }, DEAF_MS);

    const signIn = db.auth.onAuthStateChange?.((_event, session) => {
      token = session?.access_token ?? null;
      if (session && !opened) setTimeout(() => openAs(session.user.id)); // (never from inside: the sign-in is held until this is done)
    });
    return () => {
      signIn?.data.subscription.unsubscribe();
      over = true; tell = () => {}; pumpSoon = () => {};
      clearTimeout(opening); clearInterval(every); clearInterval(deaf); clearTimeout(reopen);
      if (soon) clearTimeout(soon);
      for (const t of [timer, tasksSoon, unreadSoon, flowsSoon]) if (t) clearTimeout(t);
      if (channel) void db.removeChannel(channel);
      channel = null;
    };
  }
  /** what the model holds, so a deletion in someone else's workspace isn't mistaken for one here */
  const modelIds = new Set<string>();
  /** each workflow as last seen here: when it was saved, and what of it runs (that decides what a change sets off, so it takes the whole model) */
  const flowAt = new Map<Id, string>(), flowRuns = new Map<Id, string>();
  const liveOf = (w: Workflow): string => `${w.enabled} ${w.version}`;
  const mineNow = (w: Workflow): Workflow => { flowAt.set(w.id, w.updatedAt); flowRuns.set(w.id, liveOf(w)); return w; };
  let views: CrmView[] = [];

  async function byIds<T>(t: "crm_records" | "crm_entries", ids: Id[], map: (rows: unknown) => T[]): Promise<T[]> {
    return (await Promise.all(chunk([...new Set(ids)], IDS_PER_URL).map((part) => read<object[]>(() => from(t).select(cols(t)).in("id", part)).then(map)))).flat();
  }

  const backend: CrmBackend = {
    ...remoteWave3({ db, here, me: () => me!, ask, read, rpc, call, put, drop, lasting: (path) => (closing() ? lasting("DELETE", path) : undefined), side, automation }),
    ...remoteCampaigns({ db, here, read, rpc, call: (action, args) => campaignsFn.call(here(), action, args), file: (action, args, half) => campaignsFn.file(here(), action, args, half) }),
    kind: "supabase",
    async boot(workspaceId) {
      const b = await boot(workspaceId);
      modelIds.clear();
      for (const x of [...b.objects, ...b.attributes, ...b.lists, ...b.views, ...b.workflows]) modelIds.add(x.id);
      b.workflows.forEach(mineNow);
      for (const x of [...b.objects, ...b.lists]) homeOf.set(x.id, workspaceId);
      for (const a of b.attributes) titles.set(a.id, a.title);
      views = b.views;
      return b;
    },
    subscribe,

    /* ---------- records and entries ---------- */
    records: (objectId, onPage) => pages("crm_records", "object_id", objectId, records, onPage),
    recordsById: (ids) => byIds("crm_records", ids, records),
    entries: (listId, onPage) => pages("crm_entries", "list_id", listId, entries, onPage),
    async entriesOfRecord(recordId) { return entries(await read(() => from("crm_entries").select(cols("crm_entries")).eq("record_id", recordId).order("created_at"))); },
    async saveRecords(objectId, rows, source = "person") {
      const sent: (typeof rows[number] & { create?: boolean })[] = rows.map((r) => (r.id ? r : { ...r, id: newUuid(), create: true }));
      let related: CrmRecord[] = [];
      const saved = await onceOnly(sent, async () => {
        const out = await rpc<{ saved: unknown; related: unknown }>("crm_save_records", { p_ws: home(objectId), p_object: objectId, p_rows: sent, p_source: source });
        related = records(out.related);
        return records(out.saved);
      }, (ids) => byIds("crm_records", ids, records));
      changed();
      return { saved, related };
    },
    async upsertRecords(objectId, match, mode, rows, source = "import", importId) {
      const out: UpsertResult[] = [];
      for (const part of chunk(rows, UPSERT_ROWS)) {
        const at = out.length;
        out.push(...(await rpc<UpsertResult[]>("crm_upsert_records", { p_ws: home(objectId), p_object: objectId, p_match: match, p_mode: mode, p_rows: part, p_source: source, ...(importId ? { p_import: importId } : {}) })).map((r) => ({ ...r, row: r.row + at })));
      }
      changed();
      return out;
    },
    async deleteRecords(ids) {
      const by = new Map<Id, Id[]>();
      for (const id of ids) { const w = home(objectOf.get(id)); by.set(w, [...(by.get(w) ?? []), id]); }
      for (const [w, mine] of by) for (const part of chunk(mine, 500)) await rpc("crm_delete_records", { p_ws: w, p_ids: part });
    },
    async mergeRecords(keepId, dropId, values) { const r = record(await rpc<object>("crm_merge_records", { p_keep: keepId, p_drop: dropId, p_values: values })); changed(); return r; },
    async saveEntries(listId, rows, source = "person") {
      const sent: (typeof rows[number] & { create?: boolean })[] = rows.map((r) => (r.id ? r : { ...r, id: newUuid(), create: true }));
      const saved = await onceOnly(sent, async () => entries(await rpc("crm_save_entries", { p_list: listId, p_rows: sent, p_source: source })), (ids) => byIds("crm_entries", ids, entries));
      changed();
      return saved;
    },
    async deleteEntries(ids) {
      const unknown = ids.filter((id) => !listOf.has(id));
      if (unknown.length) await byIds("crm_entries", unknown, entries);
      const by = new Map<Id, Id[]>();
      for (const id of ids) { const l = listOf.get(id); if (l) by.set(l, [...(by.get(l) ?? []), id]); }
      for (const [list, mine] of by) for (const part of chunk(mine, 500)) await rpc("crm_delete_entries", { p_list: list, p_ids: part });
    },
    deleteOnLeave(kind, listId, ids) {
      if (kind === "entry" && !listId) return;
      for (const part of chunk(ids, 500)) parting(kind === "record" ? "crm_delete_records" : "crm_delete_entries", () => (kind === "record" ? { p_ws: ws, p_ids: part } : { p_list: listId, p_ids: part }));
    },
    saveOnLeave(kind, of, rows, source = "person") {
      parting(kind === "record" ? "crm_save_records" : "crm_save_entries", () => (kind === "record" ? { p_ws: home(of), p_object: of, p_rows: rows, p_source: source } : { p_list: of, p_rows: rows, p_source: source }));
    },
    async search(q, opts = {}) { return records(await read(() => db.rpc("crm_search", { p_ws: here(), p_q: q, p_objects: opts.objectIds?.length ? opts.objectIds : null, p_limit: opts.limit ?? 20, ...(opts.near ? { p_near: true } : {}) }))); },

    /* ---------- the model ---------- */
    async saveObject(o) { return fromRow<CrmObject>(await rpc<object>("crm_save_object", { p_ws: here(), p_object: o })); },
    async deleteObject(id) { await rpc("crm_delete_object", { p_id: id }); },
    async saveAttribute(a, inverse) { return fromRows<Attribute>(await rpc("crm_save_attribute", { p_ws: here(), p_attribute: a, p_inverse: inverse ?? null })); },
    async deleteAttribute(id) { await rpc("crm_delete_attribute", { p_id: id }); },
    async reorderAttributes(ids) { if (ids.length) await rpc("crm_reorder_attributes", { p_ids: ids }); },
    async saveList(l, attributes) { return fromRow<CrmList>(await rpc<object>("crm_save_list", { p_ws: here(), p_list: l, p_attributes: attributes ?? null })); },
    async duplicateList(id, name) { return fromRow<CrmList>(await rpc<object>("crm_duplicate_list", { p_id: id, p_name: name })); },
    async deleteList(id) { await rpc("crm_delete_list", { p_id: id }); },
    async saveView(v) {
      named(v, "view");
      // a new one goes after the others on its object or list
      const last = v.id ? 0 : Math.max(-1, ...views.filter((x) => (v.listId ? x.listId === v.listId : x.objectId === v.objectId)).map((x) => x.position)) + 1;
      return put<CrmView>("crm_views", v, "view", { position: last }, v.id ? ["objectId", "listId"] : []);
    },
    async deleteView(id) {
      // a table with no view for everyone has nothing to open with
      const v = (await ask<{ object_id: Id | null; list_id: Id | null; personal: boolean }[]>(from("crm_views").select("object_id,list_id,personal").eq("id", id)))[0];
      if (v && !v.personal) {
        const on = v.list_id ? ["list_id", v.list_id] as const : ["object_id", v.object_id!] as const;
        const others = await ask<object[]>(from("crm_views").select("id").eq(on[0], on[1]).eq("personal", false).neq("id", id).limit(1));
        if (!others.length) throw new CrmError("CRM_INVALID", "Keep at least one view for everyone. Create another, then delete this one.");
      }
      await drop("crm_views", id, "view");
    },
    async saveRule(r) { named(r, "rule"); return put<Rule>("crm_rules", r, "rule", {}, r.id ? ["objectId"] : []); },
    deleteRule: (id) => drop("crm_rules", id, "rule"),
    async saveSettings(s) {
      const rows = await ask<object[]>(from("crm_settings").update(toRow(s)).eq("workspace_id", here()).select(cols("crm_settings")));
      if (!rows[0]) throw new CrmError("CRM_FORBIDDEN", "Only workspace admins can change these settings.");
      return fromRow<CrmSettings>(rows[0]);
    },

    /* ---------- around a record ---------- */
    everything: (what, told) => whole[what]((rows) => { told?.(rows.length); }),
    async changes(q) {
      return fromRows<Change>(await read(() => {
        let x = from("crm_changes").select(cols("crm_changes")).eq("workspace_id", here());
        if (q.recordId) x = x.eq("record_id", q.recordId);
        if (q.listId) x = x.eq("list_id", q.listId);
        if (q.objectId) x = x.eq("object_id", q.objectId);
        if (q.attributeId) x = x.eq("attribute_id", q.attributeId);
        if (q.since) x = x.gte("at", q.since);
        if (q.before) x = x.lt("id", q.before);
        return x.order("id", { ascending: false }).limit(Math.min(q.limit ?? 200, PAGE));
      }));
    },
    async interactions(q) {
      return fromRows<Interaction>(await read(() => db.rpc("crm_interactions", { p_ws: here(), p_records: q.recordIds ?? null, p_kinds: q.kinds?.length ? q.kinds : null, p_before: q.before ?? null, p_limit: q.limit ?? 50 })));
    },
    async logActivity(a) { const i = fromRow<Interaction>(await rpc<object>("crm_log_activity", { p_ws: here(), p_activity: a })); side(i.recordIds ?? a.recordIds, "interactions"); changed(); return i; },
    async notes(q) {
      const those = (x: Query) => {
        if (q.recordId) x = x.or(`record_id.eq.${q.recordId},linked_ids.cs.{${q.recordId}}`).order("pinned", { ascending: false });
        if (q.pinned) x = x.eq("pinned", true);
        if (q.interactionId) x = x.eq("interaction_id", q.interactionId);
        if (q.userId) x = x.eq("created_by", q.userId);
        return q.before ? x.lt("updated_at", q.before) : x;
      };
      const rows = await latest<CrmNote>("crm_notes", "updated_at", q, (x) => saying(those(x), q.q, ["title", "text"]));
      // and by the name of a record in it, which isn't in what's kept (on the last page: one that's full has to end where it ends)
      if (q.q?.trim() && !q.ids && rows.length < (q.limit ?? 200)) {
        const hits = await read<{ id: Id }[] | null>(() => db.rpc("crm_search_activity", { p_ws: here(), p_q: q.q, p_what: ["note"], p_record: q.recordId ?? null, p_limit: 50 })) ?? [];
        const more = hits.map((h) => h.id).filter((id) => !rows.some((r) => r.id === id));
        if (more.length) rows.push(...await latest<CrmNote>("crm_notes", "updated_at", { ids: more }, those));
      }
      const first = (n: CrmNote) => Number(!!q.recordId && n.pinned);
      return called(rows.sort((a, b) => first(b) - first(a) || newer(a.updatedAt, b.updatedAt)).map(note));
    },
    async saveNote({ basedOn, newId, ...n }) {
      const t = "crm_notes" as const, there = async (id: Id) => (await read<object[]>(() => from(t).select(cols(t)).eq("id", id)))[0];
      const now = async (id: Id, e: CrmError) => { const row = await there(id); if (!row) throw e; return (await called([note(fromRow<CrmNote>(row))]))[0]!; };
      let row: object | undefined;
      if (n.id && basedOn) {
        // the check is part of the update, so of two saves at once the second always finds out. It never looks first and writes after
        row = (await ask<object[]>(from(t).update(toRow(n)).eq("id", n.id).eq("updated_at", basedOn).select(cols(t))))[0];
        if (!row) {
          const kept = await now(n.id, new CrmError("CRM_NOT_FOUND", "That note isn't there any more, or you can't change it."));
          throw kept.updatedAt === basedOn ? new CrmError("CRM_FORBIDDEN", "You can read this note but not change it.") : new NoteChanged(kept);
        }
      } else if (!n.id && newId) {
        try { row = await ask<object>(from(t).insert({ ...toRow(n), id: newId, workspace_id: here() }).select(cols(t)).single()); }
        catch (e) { throw e instanceof CrmError && e.code === "CRM_UNIQUE" ? new NoteChanged(await now(newId, e)) : e; }
      }
      const [out] = await called([note(row ? fromRow<CrmNote>(row) : await put<CrmNote>(t, n, "note"))]) as [CrmNote];
      side([out.recordId, ...out.linkedIds], "notes");
      if (!n.id) changed();
      return out;
    },
    async deleteNote(id) { const about = aboutOf.get(id) ?? []; await drop("crm_notes", id, "note"); side(about, "notes"); },
    async comments(recordId) { return (await all<CrmComment>("crm_comments", (x) => x.eq("record_id", recordId), "created_at")).map(comment); },
    async saveComment(c) {
      if ((!c.id || c.body !== undefined) && !(c.body ?? "").trim()) throw new CrmError("CRM_REQUIRED", "Write something first.");
      const out = comment(await put<CrmComment>("crm_comments", c, "comment", {}, ["editedAt", ...(c.id ? ["recordId", "threadId"] : [])]));
      side([out.recordId], "comments");
      return out;
    },
    async deleteComment(id) { const about = aboutOf.get(id) ?? []; await drop("crm_comments", id, "comment"); side(about, "comments"); },
    async tasks(q) { return known(taskIds, fromRows<CrmTask>(await read(() => db.rpc("crm_tasks", { p_ws: here(), p_record: q.recordId ?? null, p_mine: !!q.mine, p_done: !!q.includeDone, ...(q.assigneeId ? { p_assignee: q.assigneeId } : {}), ...(q.due ? { p_due: q.due } : {}), ...(q.ids ? { p_ids: q.ids } : {}) })))); },
    async saveTask(t) { const out = fromRow<CrmTask>(await rpc<object>("crm_save_task", { p_ws: here(), p_task: t })); taskIds.add(out.id); side(out.recordIds, "tasks"); if (!t.id) changed(); return out; },
    async deleteTask(id) { await rpc("crm_delete_task", { p_ws: here(), p_id: id }); side([], "tasks"); },
    async files(recordId) { return (await all<CrmFile>("crm_files", (x) => x.eq("record_id", recordId), "created_at")).map((f) => { if (!f.noteId) aboutOf.set(f.id, [f.recordId]); return f; }).reverse(); },
    async uploadFile(recordId, file, noteId) {
      if (file.size > MAX_FILE) throw new CrmError("CRM_LIMIT", `${file.name} is over 25 MB, the most a file can be.`);
      // the store takes plain characters only; the file keeps its own name in the CRM
      const safe = file.name.normalize("NFKD").replace(/[^A-Za-z0-9._-]+/g, "_").slice(-120) || "file";
      const path = `${here()}/${recordId}/${newUuid()}-${safe}`, mime = file.type || "application/octet-stream";
      const { error } = await db.storage.from("crm-files").upload(path, file, { contentType: mime }).catch((e: unknown) => ({ error: e as { message?: string; statusCode?: string } }));
      if (error) {
        const e = error as { message?: string; statusCode?: string };
        if (/fetch|network/i.test(e.message ?? "")) throw toError({ message: e.message });
        if (/exceeded|too large/i.test(e.message ?? "")) throw new CrmError("CRM_LIMIT", `${file.name} is too big to upload.`);
        if (/bucket not found/i.test(e.message ?? "")) throw new CrmError("NOT_READY", "Files switch on once setup is finished.");
        const full = await fileError(e);
        if (full instanceof Error && full !== e) throw new CrmError("CRM_LIMIT", full.message);
        throw new CrmError(/security|unauthorized/i.test(e.message ?? "") ? "CRM_FORBIDDEN" : "UNKNOWN", /security|unauthorized/i.test(e.message ?? "") ? "You can look at this record but not add files to it." : `${file.name} didn't upload. Try again.`);
      }
      try {
        const out = await put<CrmFile>("crm_files", { recordId, name: file.name.slice(0, 300) || "File", path, mime, size: file.size, ...(noteId ? { noteId } : {}) }, "file");
        side([recordId], "files");
        return out;
      } catch (e) { void db.storage.from("crm-files").remove([path]).catch(() => {}); throw e; }
    },
    async fileUrl(f) {
      if (f.url) return f.url; // a link
      const { data, error } = await db.storage.from("crm-files").createSignedUrl(f.path, 60 * 60).catch((e: unknown) => ({ data: null, error: e }));
      if (error || !data?.signedUrl) throw /fetch|network/i.test(String((error as { message?: string } | null)?.message)) ? toError(error) : new CrmError("CRM_NOT_FOUND", `${f.name} couldn't be opened. It may have been deleted.`);
      return data.signedUrl;
    },
    async deleteFile(id) {
      if (closing()) return drop("crm_files", id, "file");      // (what was stored is on the database's own list of things to clear away)
      const [f] = fromRows<CrmFile>(await read(() => from("crm_files").select(cols("crm_files")).eq("id", id)));
      if (!f) return tell({ type: "doubt" });
      await drop("crm_files", id, "file");
      if (f.path) void db.storage.from("crm-files").remove([f.path]).catch(() => {});
      side([f.recordId], "files");
    },
    async calls(q) {
      const rows = await latest<CrmCall>("crm_calls", "at", q, (x) => {
        if (q.recordId) x = x.contains("record_ids", [q.recordId]);
        if (q.userId) x = x.eq("created_by", q.userId);
        if (q.since) x = x.gte("at", q.since);
        if (q.before) x = x.lt("at", q.before);
        return saying(x, q.q, ["title", "notes", "summary", "transcript"]);
      });
      return rows.sort((a, b) => newer(a.at, b.at));
    },
    async saveCall(c) { if ((!c.id || c.title !== undefined) && !(c.title ?? "").trim()) throw new CrmError("CRM_REQUIRED", "Give the call a title."); const out = await put<CrmCall>("crm_calls", c, "call"); side(out.recordIds, "calls"); return out; },
    async deleteCall(id) { await drop("crm_calls", id, "call"); side([], "calls"); },

    /* ---------- personal ---------- */
    async saveFavorite(f) {
      if (f.id) return put<Favorite>("crm_favorites", f, "favourite", {}, ["kind", "refId"]);
      return fromRow<Favorite>(await ask<object>(from("crm_favorites").upsert({ ...toRow(f), workspace_id: here(), user_id: me }, { onConflict: "user_id,kind,ref_id" }).select(cols("crm_favorites")).single()));
    },
    deleteFavorite: (id) => drop("crm_favorites", id, "favourite"),
    async notices(q = {}) { return known(noticeIds, fromRows<CrmNotice>(await read(() => from("crm_notices").select(cols("crm_notices")).eq("workspace_id", here()).eq("user_id", me!).order("created_at", { ascending: false }).limit(q.limit ?? 100)))); },
    async markNoticesRead(ids) {
      const stamp = { read_at: new Date().toISOString() };
      const q = () => from("crm_notices").update(stamp).eq("workspace_id", here()).eq("user_id", me!).is("read_at", null);
      if (ids === "all") await ask(q()); else for (const part of chunk(ids, IDS_PER_URL)) await ask(q().in("id", part));
    },

    /* ---------- reports ---------- */
    async saveDashboard(d) { named(d, "dashboard"); return put<Dashboard>("crm_dashboards", d, "dashboard"); },
    deleteDashboard: (id) => drop("crm_dashboards", id, "dashboard"),
    async reports(dashboardId) { return (await all<Report>("crm_reports", (q) => q.eq("dashboard_id", dashboardId))).sort((a, b) => a.layout.position - b.layout.position); },
    async saveReport(r) { named(r, "report"); return put<Report>("crm_reports", r, "report"); },
    deleteReport: (id) => drop("crm_reports", id, "report"),

    /* ---------- templates ---------- */
    emailTemplates: () => all<EmailTemplate>("crm_email_templates", (q) => q.eq("workspace_id", here()), "name"),
    async saveEmailTemplate(t) { named(t, "template"); return put<EmailTemplate>("crm_email_templates", t, "template"); },
    deleteEmailTemplate: (id) => drop("crm_email_templates", id, "template"),
    noteTemplates: () => all<NoteTemplate>("crm_note_templates", (q) => q.eq("workspace_id", here()), "name"),
    async saveNoteTemplate(t) { named(t, "template"); return put<NoteTemplate>("crm_note_templates", t, "template"); },
    deleteNoteTemplate: (id) => drop("crm_note_templates", id, "template"),

    /* ---------- email ---------- */
    mailAccounts: () => call("mailAccounts"),
    saveMailbox: (m) => call<CrmMailbox>("saveMailbox", m),
    removeMailbox: (id, deleteHistory) => call("removeMailbox", { id, deleteHistory }),
    syncMailbox: (id) => call<CrmMailbox>("syncMailbox", { id }),
    thread: (interactionId) => call<ThreadMessage[]>("thread", { interactionId }),
    async shareInteraction(id, share, shareWith) { await call("shareInteraction", { id, share, ...(shareWith ? { shareWith } : {}) }); side([], "interactions"); },
    requestAccess: (interactionId) => call("requestAccess", { interactionId }),
    async sendEmail(m) { const o = await call<OutboxItem>("sendEmail", m); automation(); return o; },
    async sendMass(m, recordIds) { const o = await call<OutboxItem[]>("sendMass", { ...m, recordIds }); automation(); return o; },
    async outbox(q = {}) {
      if (q.ids) return (await Promise.all(chunk(q.ids, IDS_PER_URL).map((ids) => read(() => from("crm_outbox").select(cols("crm_outbox")).eq("workspace_id", here()).in("id", ids))))).flatMap((rows) => fromRows<OutboxItem>(rows));
      return fromRows<OutboxItem>(await read(() => {
        let x = from("crm_outbox").select(cols("crm_outbox")).eq("workspace_id", here());
        if (q.mine) x = x.eq("user_id", me!);
        if (q.recordId) x = x.eq("record_id", q.recordId);
        return x.order("send_at", { ascending: false }).limit(q.limit ?? 100);
      }));
    },
    async cancelEmail(id) { await call("cancelEmail", { id }); tell({ type: "automation" }); },
    async retryEmail(id) { await call("retryEmail", { id }); automation(); },

    /* ---------- sequences ---------- */
    async saveSequence(s) { named(s, "sequence"); return put<Sequence>("crm_sequences", s, "sequence", {}, ["published"]); },
    async publishSequence(id) { return fromRow<Sequence>(await rpc<object>("crm_publish_sequence", { p_id: id })); },
    deleteSequence: (id) => drop("crm_sequences", id, "sequence"),
    /** newest first, and all of them: what a sequence has come to is counted from these */
    async enrollments(q) {
      return (await all<Enrollment>("crm_enrollments", (x) => {
        let y = x.eq("workspace_id", here());
        if (q.sequenceId) y = y.eq("sequence_id", q.sequenceId);
        if (q.recordId) y = y.eq("record_id", q.recordId);
        return y;
      }, "created_at")).reverse();
    },
    async enroll(sequenceId, recordIds, mailboxId) { const out = await call<{ enrolled: Enrollment[]; skipped: { recordId: Id; reason: string }[] }>("enroll", { sequenceId, recordIds, mailboxId }); automation(); return out; },
    async updateEnrollment(id, to) { const e = await call<Enrollment>("updateEnrollment", { id, to }); tell({ type: "automation" }); return e; },

    /* ---------- workflows ---------- */
    async saveWorkflow({ basedOn, ...w }) {
      named(w, "workflow");
      const t = "crm_workflows" as const, not = ["published", "version"];
      if (!w.id || !basedOn) return mineNow(await put<Workflow>(t, w, "workflow", {}, not));
      // (as a note is: the check is part of the update, so of two saves at once the second always finds out)
      const row = (await ask<object[]>(from(t).update(toRow(w, not)).eq("id", w.id).eq("updated_at", basedOn).select(cols(t))))[0];
      if (row) return mineNow(fromRow<Workflow>(row));
      const kept = await put<Workflow>(t, { id: w.id }, "workflow");
      throw kept.updatedAt === basedOn ? new CrmError("CRM_FORBIDDEN", "You can look at this workflow but not change it.") : new WorkflowChanged(kept);
    },
    async publishWorkflow(id) { return mineNow(fromRow<Workflow>(await rpc<object>("crm_publish_workflow", { p_id: id }))); },
    deleteWorkflow: (id) => drop("crm_workflows", id, "workflow"),
    async runs(workflowId, limit = 50) { return fromRows<WorkflowRun>(await read(() => from("crm_workflow_runs").select(cols("crm_workflow_runs")).eq("workflow_id", workflowId).order("started_at", { ascending: false }).limit(limit))); },
    async seesRuns() { return (await read<Id[]>(() => db.rpc("crm_open_workspaces"))).includes(here()); },
    async runWorkflow(id, on) { const out = await call<{ started: number }>("runWorkflow", { id, on, ...on }); automation(); return out; },
    async cancelRun(id) { await call("cancelRun", { id }); tell({ type: "automation" }); },
    runsGoing: async (workflowId) => (await call<{ runs: number }>("cancelRuns", { id: workflowId, count: true })).runs,
    async cancelRuns(workflowId) { const { runs } = await call<{ runs: number }>("cancelRuns", { id: workflowId }); tell({ type: "automation" }); return runs; },
    webhookUrl: (workflowId, rotate) => call<string>("webhookUrl", { workflowId, rotate: !!rotate }),

    /* ---------- AI and enrichment ---------- */
    summarizeRecord: (recordId, refresh) => call("summarizeRecord", { recordId, refresh: !!refresh }),
    fillAttribute: (attributeId, targets) => call("fillAttribute", { attributeId, targets }),
    enrich: (recordIds) => call("enrich", { recordIds }),
    draftEmail: (q) => call("draftEmail", q),
    async summarizeCall(callId, templateId) { const c = await call<CrmCall>("summarizeCall", { callId, ...(templateId ? { templateId } : {}) }); side(c.recordIds, "calls"); return c; },
    ask: (messages, opts) => call<AskReply>("ask", { messages, ...(opts?.context ? { context: opts.context } : {}) }),
  };
  return backend;
}
let channelSeq = 0;
/** The parts of a query these helpers chain. */
interface Query extends PromiseLike<Reply> {
  eq(c: string, v: unknown): Query; gte(c: string, v: unknown): Query; lt(c: string, v: unknown): Query; in(c: string, v: unknown[]): Query; contains(c: string, v: unknown[]): Query; or(q: string): Query;
  order(c: string, o?: { ascending?: boolean }): Query; range(a: number, b: number): Query; limit(n: number): Query;
}
