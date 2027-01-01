// ============================================================
// KANBO — the phone's own door (0065): what a widget, a button on a notice, the
// share sheet and Siri do while Kanbo itself is asleep.
//
//   Authorization: Bearer kanbo_dk_…     made for one phone; it dies with the sign-in there
//   Idempotency-Key: <uuid>              on what adds something: a button that fires twice adds once
//
//   GET    /today?timezone=&place=       today and tomorrow, and how much is unread
//                                        (place: all · personal · a workspace's id)
//   GET    /places?first=                where a new task can go: ids and names (devicePlaces.ts)
//   POST   /task                         { text? · title?, note?, link?, date?, projectId?, timezone?, at? }
//                                        a day or a project that was chosen wins over the words;
//                                        `instead` says what became of it when that project can't take it,
//                                        or whoever the words name can't see it there.
//                                        Asked again under the same number, however late: that task, or 404
//                                        if it has been deleted since. It's never made a second time.
//                                        Words aren't refused: with nothing left for a title they are the
//                                        title, and a long one is cut, with all of it in the notes.
//                                        503: trouble here, or too much at once. The phone asks again
//   POST   /task/<id>/done               finished: 409 while it waits for another task
//   POST   /task/<id>/reopen             { was? }   the tick was a slip
//   POST   /task/<id>/move               { date }   its time of day stays
//   POST   /task/<id>/again              "In 1 Hour"
//   POST   /task/<id>/reply              { body, to? }
//   POST   /task/<id>/today              { date, timezone? }   "Add to Today", on the day it was pressed
//   POST   /approval/<id>/approve        { asked }   only while it's still what the notice was about
//   POST   /crm/<id>/reply               { body }   an answer to that comment in the CRM
//                                        (these three: devicePress.ts. A phone is sent notices with such a
//                                        button once its app knows them: phonepush.ts)
//   DELETE /me                           signed out here (when there was no connection to say so)
//
// That's all this key can do. It can't read comments, people, files or the CRM
// (an answer goes to a comment that the phone names, and nothing of it comes back),
// can't delete anything, and can't change a setting: each of these opens only
// the API routes it names, whatever is asked. And each goes through the API's own
// pipeline as the person, so row-level security, limits and kept answers are the
// same as everywhere else.
//
// Refusals are in words for the person holding the phone.
// Pure but for its database: device.db.test.ts. device/index.ts wires it up.
// ============================================================
import { sha256Hex } from "./api/auth.ts";
import { createTaskWith } from "./api/handlers.ts";
import type { Route, RouteContext } from "./api/router.ts";
import type { ApiPrincipal, Tx, UserDb } from "./api/types.ts";
import { API_LIMITS, isUuid } from "./api/validate.ts";
import { PLACE_ROUTE, PLACES_ROUTE, type Place } from "./devicePlaces.ts";
import { type Answerable, APPROVE_ROUTE, CRM_COMMENT_ROUTE, TODAY_ROUTE } from "./devicePress.ts";
import { MCP_ROUTES, toolEnv } from "./mcp/handler.ts";
import { readMentions } from "./mcp/names.ts";
import { rateHit } from "./mcp/oauth.ts";
import { label, pathId, readSentence, zoneOf, type ApiAnswer, type ToolEnv } from "./mcp/tools.ts";
import { addDays, isTimeZone } from "./notifyTiming.ts";
import type { TaskEvent } from "./taskNotices.ts";

export interface DeviceDeps {
  db: UserDb;
  service: Tx;
  appUrl: string;
  apiBase: string;
  now?: () => Date;
  log?: (level: "error" | "warn", message: string, extra?: Record<string, unknown>) => void;
  /** passed to the pipeline (tests) */
  rate?: { windowSec?: number; max?: number };
  /** tell whoever it concerns (taskNotices.ts). The answer to the phone doesn't wait for it */
  tell(userId: string, ev: TaskEvent, taskId: string): void;
  /** they've approved it: tell whoever asked (approvalSend.ts). The answer doesn't wait for this either */
  decided(userId: string, approvalId: string): void;
  /** "In 1 Hour" (dueAt.ts). False: it couldn't be kept */
  remind(userId: string, task: { id: string; title: string | null; workspaceId: string | null }, now: Date): Promise<boolean>;
}

export const DEVICE_KEY_RE = /^kanbo_dk_[A-Za-z0-9_-]{43}$/;
const MAX_BODY = 64 * 1024;
/** the most tasks of a day the widget gets: ticks empty the list before it asks again */
const MANY = 20;

/** `path`s of the API that one of these may use, and no other. */
const only = (...want: [string, string][]): Route[] => want.map(([method, path]) => {
  const r = MCP_ROUTES.find((x) => x.method === method && x.path === path);
  if (!r) throw new Error(`device: no route ${method} ${path}`);
  return r;
});
const OPEN = {
  today: only(["GET", "/my-day"], ["GET", "/tasks"], ["GET", "/projects"]),
  places: [PLACES_ROUTE],
  add: [PLACE_ROUTE, ...only(["POST", "/tasks"], ["GET", "/tasks/:id"], ["GET", "/projects"], ["GET", "/projects/:id"], ["GET", "/members"], ["GET", "/me/timezone"])],
  done: only(["GET", "/tasks/:id/blockers"], ["POST", "/tasks/:id/complete"]),
  change: only(["PATCH", "/tasks/:id"]),
  again: only(["GET", "/tasks/:id"]),
  reply: only(["POST", "/tasks/:id/comments/tool"]),
  plan: [TODAY_ROUTE],
  approve: [APPROVE_ROUTE],
  crm: [CRM_COMMENT_ROUTE, ...only(["POST", "/crm/records/:id/comments"])],
};

/** A refusal, in words for the phone's person. */
class No extends Error { constructor(readonly status: number, readonly code: string, message: string) { super(message); } }
const say = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers } });
const SIGNED_OUT = () => new No(401, "signed_out", "Open Kanbo to sign in again.");
const AWAY = () => new No(503, "unavailable", "Kanbo can't be reached right now.");
const GONE = () => new No(404, "gone", "That task isn't there any more.");

/** The API's answer, or its refusal in our words. `adding`: there's no task yet, so it's about where it should go. */
function got<T = Record<string, unknown>>(a: ApiAnswer, adding = false): T {
  if (a.status < 400) return a.body as T;
  const e = (a.body as { error?: { code?: string; message?: string } } | null)?.error;
  if (a.status === 404) throw new No(404, "gone", adding ? "That project isn't there any more." : GONE().message);
  if (a.status === 403) throw new No(403, "not_allowed", adding ? "You can't add tasks to that project." : "You can't change that task.");
  if (a.status === 429) throw new No(503, "slow_down", "That's a lot at once. Try again in a minute.");
  if (e?.code === "idempotency_in_progress") throw new No(409, "busy", "Still on it. Try again in a moment.");
  if (a.status >= 500 || a.status === 409 || a.status === 401) throw AWAY();
  throw new No(422, "refused", adding ? "Kanbo couldn't add that task." : "Kanbo couldn't take that. Open Kanbo to try again.");
}

/** The same for what devicePress.ts answers: its refusals are sentences already. */
function pressed<T = Record<string, unknown>>(a: ApiAnswer): T {
  const e = (a.body as { error?: { message?: string; details?: { told?: boolean } } } | null)?.error;
  if (a.status >= 400 && e?.details?.told) throw new No(a.status, a.status === 404 ? "gone" : a.status === 403 ? "not_allowed" : "refused", e.message ?? "");
  return got<T>(a);
}
/** And for a comment in the CRM, where "that task" would be wrong. */
function said<T = Record<string, unknown>>(a: ApiAnswer): T {
  if (a.status === 404 || a.status === 422) throw new No(404, "gone", "That comment isn't there any more.");
  if (a.status === 403) throw new No(403, "not_allowed", "You can't comment there.");
  return got<T>(a);
}

/** All of it, however long. (The database can't hold a NUL) */
const whole = (v: unknown): string => (typeof v === "string" ? v.replaceAll("\u0000", "").trim() : "");
/** What can be said in a comment: on a task, and in the CRM (addComment, api/crmMore.ts). */
const SAID = { task: API_LIMITS.comment, crm: 20_000 };
const tooLong = (most: number) => new No(413, "too_long", `That's too long for a comment: Kanbo takes ${most.toLocaleString("en-GB")} characters.`);
/** A reply, all of it or a no: never cut in silence. The phone keeps it, and shows it. */
const reply = (v: unknown, most: number): string => {
  const all = whole(v);
  if (!all) throw new No(422, "empty", "Write something first.");
  if (all.length > most) throw tooLong(most);
  return all;
};
/** As much of it as a title holds: up to a word, where there is one. */
const headline = (all: string): string => {
  if (all.length <= API_LIMITS.title) return all;
  const most = all.slice(0, API_LIMITS.title - 1), at = most.search(/\s\S*$/u);
  return `${(at > API_LIMITS.title / 2 ? most.slice(0, at) : most).trim().replace(/[\uD800-\uDBFF]$/, "")}…`;
};
const day = (v: unknown): string | undefined => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().startsWith(v) ? v : undefined);

export interface WidgetTask { id: string; title: string; time: string | null; overdue: boolean; done: false; place: string | null; path: string }
interface Listed { id: string; title: string; status: string; priority: string; dueTime: string | null; projectId: string | null; workspaceId: string | null; url: string | null }
const RANK: Record<string, number> = { urgent: 0, high: 1, medium: 2, low: 3 };

async function today(env: ToolEnv, d: DeviceDeps, q: URLSearchParams): Promise<unknown> {
  const zone = q.get("timezone"), place = q.get("place");
  const mine = await env.api("GET", "/my-day", { query: { timezone: isTimeZone(zone) ? zone : undefined, place: place === "personal" ? place : undefined } });
  const now = got<{ date: string; timezone: string; counts: { overdue: number; dueToday: number; planned: number }; items: (Omit<Listed, "id"> & { kind: string; taskId: string })[] }>(mine);
  const next = addDays(now.date, 1);
  const [later, projects] = [
    got<{ data: Listed[] }>(await env.api("GET", "/tasks", { query: { assignee: "me", due_after: next, due_before: next, limit: "100" } })),
    await env.api("GET", "/projects", { query: { limit: "100" } }),   // (only their names: a list without them is still a list)
  ];
  const names = new Map(((projects.status < 400 ? (projects.body as { data?: { id: string; name: string }[] }).data : null) ?? []).map((p) => [p.id, label(p.name)]));
  const here = (t: { workspaceId: string | null }) => place !== "personal" || !t.workspaceId;
  const line = (t: Omit<Listed, "id">, id: string, overdue: boolean): WidgetTask => ({
    id, title: label(t.title), time: t.dueTime, overdue, done: false, place: (t.projectId && names.get(t.projectId)) || null,
    path: t.url?.startsWith(d.appUrl) ? t.url.slice(d.appUrl.length) || "/" : `/?task=${id}`,
  });
  const todays = now.items.filter((t) => t.kind === "overdue" || t.kind === "due_today" || t.kind === "planned");
  const then = later.data.filter((t) => t.status !== "done" && here(t))
    .sort((a, b) => (a.dueTime ?? "99").localeCompare(b.dueTime ?? "99") || (RANK[a.priority] ?? 2) - (RANK[b.priority] ?? 2));
  const unread = await d.service.query<{ n: number }>("select public.inbox_unread_for($1::uuid) as n", [env.principal.userId]);
  return {
    v: 1, tz: now.timezone, savedAt: (d.now?.() ?? new Date()).toISOString(), unread: Number(unread[0]?.n ?? 0),
    days: [
      { date: now.date, left: now.counts.overdue + now.counts.dueToday + now.counts.planned, overdue: now.counts.overdue, items: todays.slice(0, MANY).map((t) => line(t, t.taskId, t.kind === "overdue")) },
      { date: next, left: then.length, overdue: 0, items: then.slice(0, MANY).map((t) => line(t, t.id, false)) },
    ],
  };
}

interface Made { id: string; title: string; status: string; dueDate: string | null; dueTime: string | null; assigneeId: string | null; projectId: string | null; workspaceId: string | null; url: string | null }

/** Why it isn't where they chose, and where it is. Said once, by the phone: in two lines, so a long name is cut. */
const instead = (p: Place, now: string | null) => {
  const called = (name: string) => { const all = [...name]; return `“${all.length > 40 ? `${all.slice(0, 39).join("").trim()}…` : name}”`; };
  const why = !p.name ? "That project isn't there any more" : p.state === "archived" ? `${called(p.name)} is archived` : `You can't add tasks to ${called(p.name)}`;
  return `${why}, so the task is in ${now ? called(now) : "Personal"}.`;
};

/**
 * The id of the task that's made for a phone's wish. A phone that was put away on Friday asks again on Monday: the task itself has to say that
 * it's there, and two that ask at the same moment can't both have it. It's made from the person and the phone's number, not the number itself,
 * so whatever number is sent, nobody can find out from the answer whether somebody else's task exists, nor take its id while it's in the bin.
 */
async function wishId(userId: string, key: string): Promise<string> {
  const h = await sha256Hex(`kanbo:wish:${userId.toLowerCase()}:${key.toLowerCase()}`);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-${((parseInt(h[16], 16) & 3) | 8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
/** A wish that was granted leaves a mark for a year (in rate_limits, as Slack's stand-ups do): a task that was deleted for good leaves nothing else. */
const GRANTED = "kanbo:wish:";

/**
 * The task a phone wants, under the id `wish`. It may have waited for days, and nobody is there to put it right: what can't be had is left out, and
 * said, and words are never refused. Trouble in the database, or too many questions at once, isn't a no: the phone asks again (503).
 */
async function add(from: ToolEnv, d: DeviceDeps, b: Record<string, unknown>, wish: string): Promise<unknown> {
  const env: ToolEnv = { ...from, api: async (...ask) => { const a = await from.api(...ask); if (a.status === 429 || a.status >= 500) got(a, true); return a; } };
  const words = whole(b.text), title = whole(b.title), note = whole(b.note), link = whole(b.link).slice(0, 2000);
  if (!words && !title) throw new No(422, "empty", "Write what needs doing first.");
  const placeOf = async (id: string) => ({ id, ...got<Place>(await env.api("GET", `/places/${id}`)) });
  const nameOf = async (id: string | null) => (id && isUuid(id) ? (await placeOf(id)).name : null);
  const chosen = isUuid(String(b.projectId ?? "")) ? String(b.projectId).toLowerCase() : null;
  // asked before? (first of all: the project it names may be gone by now, and the words may mean something else)
  const [was] = await d.service.query<{ there: boolean; gone: boolean }>(
    `select exists (select 1 from public.tasks where id = $1::uuid) as there,
            exists (select 1 from public.trash_ids where id = $1::uuid) or exists (select 1 from public.rate_limits where key = $2) as gone`, [wish, GRANTED + wish]);
  if (was?.there) {
    const t = got<Made>(await env.api("GET", `/tasks/${wish}`));   // (as them: one they can't see any more is gone)
    // (the first answer may have been lost, and with it the word that it isn't where they chose)
    const p = chosen && t.projectId !== chosen ? await placeOf(chosen) : null;
    return { id: t.id, title: t.title, date: t.dueDate, time: t.dueTime, path: `/?task=${t.id}`, said: [], notes: [], ...(p && p.state !== "open" ? { instead: instead(p, await nameOf(t.projectId)) } : {}) };
  }
  if (was?.gone) throw GONE();
  const wanted = chosen ? await placeOf(chosen) : null;
  // `into`: the project they chose. `shut`: the one that can't have it. `but`: what the words can't have
  let into = wanted?.state === "open" ? wanted : null, shut = into ? null : wanted, theirs = "";
  const but = { projects: true, people: true }; let plain = false;
  // "tomorrow", typed on Friday night and sent on Saturday, is Saturday
  const typed = Date.parse(String(b.at ?? "")), now = (d.now?.() ?? new Date()).getTime();
  const then: ToolEnv = typed <= now && typed > now - 7 * 86_400_000 ? { ...env, now: () => new Date(typed) } : env;
  const zone = words ? isTimeZone(b.timezone) ? b.timezone : await zoneOf(env) : "";
  /** What's to be written. */
  const plan = async () => {
    const read: Awaited<ReturnType<typeof readSentence>> = words && !plain ? await readSentence(words, zone, into?.id, then, { ...but, workspace: into?.workspace }) : { fields: {}, read: [], notes: [] };
    // (where all of it was a day, a project or a name, "Tomorrow 10am", it's called what they wrote)
    const called = title || String(read.fields.title ?? "").trim() || words, long = called.length > API_LIMITS.title;
    const fields: Record<string, unknown> = { ...read.fields, title: headline(called) }; let said = read.read;
    const more = [long ? title || words : "", note, /^https?:\/\//i.test(link) && !note.includes(link) && !words.includes(link) ? link : ""].filter(Boolean).join("\n\n");
    // (never cut in silence: the phone keeps it, and shows it)
    if (more.length > API_LIMITS.description) throw new No(413, "too_long", "That's too long for one task.");
    if (more) fields.description = more;
    // what was chosen wins over what was typed ("fri 3pm" with Tomorrow chosen: tomorrow, at 3)
    const date = day(b.date);
    if (date) { fields.dueDate = date; if (String(fields.startDate ?? "") > date) delete fields.startDate; said = said.filter((w) => !/” read as due /.test(w)); }
    if (into) { fields.projectId = into.id; said = said.filter((w) => !/” read as project /.test(w)); }
    // whose it is when the words name nobody: the project's owner's, or their own, as in Kanbo
    if (!fields.assigneeId) {
      const p = but.people && !into && isUuid(String(fields.projectId ?? "")) ? await env.api("GET", `/projects/${pathId(fields.projectId)}`) : null;
      fields.assigneeId = (but.people && (into?.owner || (p && p.status < 400 && (p.body as { ownerId?: string | null }).ownerId))) || "me";
    }
    return { fields, said, notes: read.notes, named: read.named };
  };
  const post = () => env.api("POST", "/tasks", { body: at.fields });   // (its id sees to it that there's only one: routes, below)
  let at = await plan(), answer = await post();
  const no = (field: string) => answer.status === 422 && !!(answer.body as { error?: { details?: { fields?: Record<string, unknown> } } } | null)?.error?.details?.fields?.[field];
  for (let tries = 0; tries < 3; tries++) {
    if ((answer.status === 403 || no("projectId")) && isUuid(String(at.fields.projectId ?? ""))) {
      // it closed between the look and the writing, or it's one they can only look at: without it, then
      const p = await placeOf(String(at.fields.projectId));
      shut ??= p.state === "open" ? { ...p, state: "closed" } : p;
      if (into) into = null; else but.projects = false;
    } else if (no("assigneeId") && but.people) {
      // somebody who doesn't see that project, or has just left: their name stays in the title, as in Kanbo
      but.people = false;
      if (at.named) theirs = `${at.named} can't see that project, so the task is yours.`;
    } else break;
    at = await plan(); answer = await post();
  }
  // something in the words that Kanbo read, and then won't have: they're only words, then
  if (answer.status === 422 && words) { plain = true; at = await plan(); answer = await post(); }
  const made = got<Made>(answer, true);
  await d.service.query(`insert into public.rate_limits (key, last_at, count) values ($1, now(), 0) on conflict (key) do nothing`, [GRANTED + wish])
    .then(() => d.service.query(`delete from public.rate_limits where key like '${GRANTED}%' and last_at < now() - interval '1 year'`))
    .catch((x) => (d.log ?? ((l, m, o) => console[l](m, o ?? "")))("warn", "[device] a wish left no mark", { message: String((x as Error)?.message ?? x).slice(0, 300) }));
  if (made.assigneeId && made.assigneeId !== env.principal.userId) d.tell(env.principal.userId, "assigned", made.id);
  const elsewhere = shut ? instead(shut, await nameOf(made.projectId)) : theirs;
  return { id: made.id, title: made.title, date: made.dueDate, time: made.dueTime, path: `/?task=${made.id}`, said: at.said, notes: at.notes, ...(elsewhere ? { instead: elsewhere } : {}) };
}

const short = (t: Made) => ({ id: t.id, title: label(t.title), date: t.dueDate, time: t.dueTime });
const STATUSES = new Set(["todo", "progress", "review", "blocked"]);

/** What a person's phone asks for, as that person. */
export async function handleDeviceRequest(req: Request, d: DeviceDeps): Promise<Response> {
  const log = d.log ?? ((level, message, extra) => console[level](message, extra ?? ""));
  try {
    const url = new URL(req.url), path = url.pathname.replace(/^\/functions\/v1/, "").replace(/^\/device(?=\/|$)/, "").replace(/\/+$/, "") || "/";
    const key = /^bearer\s+(\S+)$/i.exec((req.headers.get("authorization") ?? "").trim())?.[1] ?? "";
    if (!DEVICE_KEY_RE.test(key)) throw SIGNED_OUT();
    if (path === "/me" && req.method === "DELETE") {
      await d.service.query("select public.forget_device_key($1)", [key]);
      return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
    }
    const [who] = await d.service.query<{ key_id: string; user_id: string }>("select key_id::text as key_id, user_id::text as user_id from public.verify_device_key($1)", [key]);
    if (!who) throw SIGNED_OUT();
    const place = req.method === "GET" ? url.searchParams.get("place") : null;
    const principal: ApiPrincipal = { keyId: who.key_id, userId: who.user_id, workspaceId: place && isUuid(place) ? place.toLowerCase() : null, access: "write" };
    const env = (routes: readonly Route[]) => toolEnv({ principal, via: "api_key", clientName: null }, d, routes);

    if (req.method === "GET") {
      if (path === "/today") return say(200, await today(env(OPEN.today), d, url.searchParams));
      if (path === "/places") return say(200, { v: 1, ...got<{ projects: unknown[] }>(await env(OPEN.places).api("GET", "/places", { query: { first: (url.searchParams.get("first") ?? "").slice(0, 40) } })) });
      throw new No(404, "not_found", "There's nothing here.");
    }
    if (req.method !== "POST") return say(405, { error: "method", message: "Use GET, POST or DELETE." }, { Allow: "GET, POST, DELETE" });
    const raw = await req.text();
    if (raw.length > MAX_BODY) throw path.endsWith("/reply") ? tooLong(path.startsWith("/crm/") ? SAID.crm : SAID.task) : new No(413, "too_long", "That's too long for one task.");
    let body: Record<string, unknown>;
    try { const v = raw ? JSON.parse(raw) : {}; if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("shape"); body = v; } catch { throw new No(400, "bad_request", "Kanbo couldn't read that."); }
    const once = () => { const k = req.headers.get("idempotency-key") ?? ""; if (!/^[\x21-\x7e]{8,200}$/.test(k)) throw new No(400, "bad_request", "An Idempotency-Key is needed here."); return k; };
    // what lands with other people has a limit of its own, as for an AI app (WRITE_BUDGETS)
    const reach = async () => { if (!(await rateHit(d.service, `kanbo:mcp:w:reach:m:${principal.keyId}`, 60, 20)).allowed) throw new No(429, "slow_down", "That's a lot at once. Try again in a minute."); };

    if (path === "/task") {
      const wish = await wishId(principal.userId, once());
      await reach();
      // (the id goes along inside, for this one request: there's no way to send one)
      const routes = OPEN.add.map((r) => (r.method === "POST" ? { ...r, handler: (c: RouteContext) => createTaskWith(c, { id: wish }) } : r));
      return say(201, await add(env(routes), d, body, wish));
    }
    const other = /^\/(approval|crm)\/([^/]+)\/(approve|reply)$/.exec(path);
    if (other && (other[1] === "crm") === (other[3] === "reply") && isUuid(other[2])) {
      const id = other[2].toLowerCase(), k = once();
      if (other[1] === "approval") {
        await reach();
        pressed(await env(OPEN.approve).api("POST", `/approvals/${id}/approve`, { body: { asked: body.asked }, idempotencyKey: k }));
        // (told again when it's asked again: whoever asked hears of each decision once, approvalSend.ts)
        d.decided(principal.userId, id);
        return say(200, { id });
      }
      const words = reply(body.body, SAID.crm), a = env(OPEN.crm);
      await reach();
      const about = said<Answerable>(await a.api("GET", `/crm/comments/${id}`));
      const named = readMentions(words, about.people).people.map((p) => p.id).slice(0, 50);
      // (never said anywhere else when that comment has gone: it may have been about something fewer people see. The database tells who it concerns)
      const c = said<{ id: string }>(await a.api("POST", `/crm/records/${about.recordId}/comments`, { body: { text: words, replyTo: id, ...(named.length ? { mentions: named } : {}) }, idempotencyKey: k }));
      return say(201, { id: c.id });
    }
    const m = /^\/task\/([^/]+)\/(done|reopen|move|again|reply|today)$/.exec(path);
    if (!m || !isUuid(m[1])) throw new No(404, "not_found", "There's nothing here.");
    const id = m[1].toLowerCase();
    switch (m[2]) {
      case "done": {
        const a = env(OPEN.done), b = got<{ status: string; data: { title: string }[] }>(await a.api("GET", `/tasks/${id}/blockers`));
        if (b.status !== "done" && b.data.length) return say(409, { error: "blocked", message: `It's waiting for “${label(b.data[0].title)}”${b.data.length > 1 ? ` and ${b.data.length - 1} more` : ""}. Open Kanbo to finish it anyway.` });
        const t = got<Made & { nextOccurrence?: { dueDate: string } }>(await a.api("POST", `/tasks/${id}/complete`));
        return say(200, { ...short(t), was: b.status, ...(t.nextOccurrence ? { next: t.nextOccurrence.dueDate } : {}) });
      }
      case "reopen": return say(200, short(got<Made>(await env(OPEN.change).api("PATCH", `/tasks/${id}`, { body: { status: STATUSES.has(String(body.was)) ? body.was : "todo" } }))));
      case "move": {
        const date = day(body.date);
        if (!date) throw new No(400, "bad_request", "Kanbo couldn't read that date.");
        return say(200, short(got<Made>(await env(OPEN.change).api("PATCH", `/tasks/${id}`, { body: { dueDate: date } }))));
      }
      case "today": {
        const date = day(body.date), k = once();
        if (!date) throw new No(400, "bad_request", "Kanbo couldn't read that date.");
        const t = pressed<{ title: string }>(await env(OPEN.plan).api("POST", `/tasks/${id}/today`, { body: { date, timezone: body.timezone }, idempotencyKey: k }));
        return say(200, { id, title: label(t.title), date });
      }
      case "again": {
        const t = got<Made>(await env(OPEN.again).api("GET", `/tasks/${id}`));
        if (t.status !== "done" && !(await d.remind(principal.userId, { id, title: t.title, workspaceId: t.workspaceId }, d.now?.() ?? new Date()))) throw AWAY();
        return say(200, { ...short(t), done: t.status === "done" });
      }
      default: {
        const words = reply(body.body, SAID.task), k = once(), a = env(OPEN.reply);
        await reach();
        const post = (to: unknown, kk: string) => a.api("POST", `/tasks/${id}/comments/tool`, { body: { body: words, ...(isUuid(String(to ?? "")) ? { parentId: to } : {}) }, idempotencyKey: kk });
        let r = await post(body.to, k);
        // (the comment it answers was deleted meanwhile: it's said on the task all the same)
        if (body.to && (r.status === 422 || r.status === 400)) r = await post(null, `${k}:t`);
        const c = got<{ id: string; mentioned?: string[] }>(r);
        if (c.mentioned?.length) d.tell(principal.userId, "mention", id);
        d.tell(principal.userId, "comment", id);
        return say(201, { id: c.id });
      }
    }
  } catch (e) {
    if (e instanceof No) return say(e.status, { error: e.code, message: e.message });
    // before 0065 there are no phones; and a database that can't be asked is never "signed out"
    // (a ToolFault: the projects couldn't be read just now, readSentence)
    log("error", "[device]", { message: String((e as Error)?.message ?? e).slice(0, 300) });
    const no = AWAY();
    return say(no.status, { error: no.code, message: no.message }, { "Retry-After": "30" });
  }
}
