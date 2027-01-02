// A pretend Supabase for the test phones, so they can really sign in with nobody's data: it answers what Kanbo asks when somebody
// signs in with Google, keeps what it's given in memory, and writes each step down. The app itself never holds any of this.
//   node app/ci/pretend.mjs <port> <log file> [a file: while it's there, nobody answers, as with no signal]
// Beside that last one, a file "asks" makes it a Kanbo that asks about the Terms and the AI, and "lowest" (with a number in it) one that wants newer apps;
// with "paid" there the CRM is the paid part (0069), and only the teams named in it, a line each, have it.
// With LASTS=60 a sign-in lasts a minute instead of an hour, so every time the app is opened it has run out.
import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";

const [port = "9977", log = "/dev/stdout", away] = process.argv.slice(2), lasts = +(process.env.LASTS ?? 3600), start = Date.now(), APP = "uk.co.kanbo.app://open";
const say = (what) => appendFileSync(log, `${((Date.now() - start) / 1000).toFixed(1).padStart(6)} s  ${what}\n`);
if (log !== "/dev/stdout") writeFileSync(log, "");

const ada = { id: "0a0a0a0a-0000-4000-8000-000000000001", aud: "authenticated", role: "authenticated", email: "ada@acme.example", email_confirmed_at: "2026-01-05T09:00:00Z", created_at: "2026-01-05T09:00:00Z",
  app_metadata: { provider: "google", providers: ["google"] }, user_metadata: { full_name: "Ada Park" }, identities: [] };
// a teammate, who says something on Ada's first task
const leo = { id: "0a0a0a0a-0000-4000-8000-000000000002", name: "Leo Grant", email: "leo@acme.example" };
const tables = { profiles: [{ id: ada.id, first_name: "Ada", last_name: "Park", pronouns: "", email: ada.email, avatar_url: null, approved: true, suspended: false, is_admin: false, photo_prompted_at: "2026-01-05T09:00:00Z" }] };
// Ada's team, with a small CRM in it (pretend-crm.gen.ts made it from the app's own sample)
const crm = JSON.parse(readFileSync(new URL("./pretend-crm.json", import.meta.url), "utf8")), { crm_interactions: meetings } = crm, WS = crm.crm_settings[0].workspace_id;
Object.assign(tables, crm, { workspaces: [{ id: WS, name: "Northwind Studio", logo_url: null, owner_id: ada.id, created_at: ada.created_at }],
  // (a team with no project puts a new task in "Personal", and it isn't on the team's own list)
  projects: [{ id: "0a0a0a0a-0000-4000-8000-0000000000b1", workspace_id: WS, name: "Shop refit", emoji: "🛠️", color: "oklch(0.74 0.14 230)", owner_id: ada.id, created_at: ada.created_at }],
  workspace_members: [{ id: randomUUID(), workspace_id: WS, user_id: ada.id, name: "Ada Park", email: ada.email, role: "owner", status: "active", joined_at: ada.created_at },
    { id: randomUUID(), workspace_id: WS, user_id: leo.id, name: leo.name, email: leo.email, role: "member", status: "active", joined_at: ada.created_at }] });
/** As its database does: by what its object calls a name. */
const named = (r) => { const a = tables.crm_attributes.find((x) => x.object_id === r.object_id && x.slug === "name"), v = a && r.values[a.id]; return (v && typeof v === "object" ? v.full : v) || r.name; };
// (STORE=1: a fuller week, for the store's pictures. The tests count on this empty one)
const meets = process.env.STORE ? (await import("./pretend-store.mjs")).fill(tables, { ada, leo, WS }) : null;
/** What the CRM asks by name. */
const CRM = {
  crm_my_mailboxes: () => [], crm_tasks: () => [], crm_forgotten_among: () => [], crm_search: ({ p_q, p_objects }) => tables.crm_records.filter((r) => (!p_objects || p_objects.includes(r.object_id)) && `${r.name} ${JSON.stringify(r.values)}`.toLowerCase().includes(String(p_q).toLowerCase())).slice(0, 20),
  crm_interactions: ({ p_records, p_kinds, p_before, p_limit = 50 }) => meetings.filter((i) => (!p_records || i.recordIds.some((id) => p_records.includes(id))) && (!p_kinds || p_kinds.includes(i.kind)) && (!p_before || i.at < p_before)).sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, p_limit),
  crm_save_records: ({ p_object, p_rows }) => ({ related: [], saved: p_rows.map(({ id, values }) => {
    let r = tables.crm_records.find((x) => x.id === id); if (!r) tables.crm_records.push(r = { ...tables.crm_records[0], id, object_id: p_object, comms: null, logo_url: null, created_at: new Date().toISOString(), values: {} });
    r.values = { ...r.values, ...values }; r.name = named(r); r.updated_at = new Date().toISOString(); say(`the CRM kept a change to ${r.name}`); return r;
  }) }),
  // a call that was logged: what happened, and (crm_calls, as any table) how long it took
  crm_log_activity: ({ p_activity: a }) => {
    const i = { ...meetings[0], title: a.title, body: a.body, outcome: a.outcome, kind: a.kind, at: a.at, endsAt: a.endsAt ?? null, recordIds: a.recordIds, participants: [], direction: null, threadId: null, mailboxId: null, userId: ada.id, id: randomUUID(), createdAt: new Date().toISOString() };
    meetings.push(i); say(`logged: ${i.kind}, "${i.title}", ${i.outcome}, ${i.endsAt ? Math.round((Date.parse(i.endsAt) - Date.parse(i.at)) / 60_000) : "?"} min, with ${tables.crm_records.filter((r) => i.recordIds.includes(r.id)).map((r) => r.name).join(", ") || "NOBODY"}`); return i;
  },
};
/** This phone, as Kanbo's server knows it (0065): its row, and the key it uses while Kanbo is closed. */
const PHONE = "0a0a0a0a-0000-4000-8000-0000000000d1", KEY = `kanbo_dk_${"p".repeat(43)}`;
Object.assign(CRM, { save_my_zone: () => true, app_device_key: () => KEY, remove_app_device: () => { say("this phone is taken off"); return null; },
  save_app_device: (o) => { say(`this phone: ${o.p_platform}, ${o.p_name}, ${o.p_handle ? "with an address" : "no address"}${o.p_details ? "" : ", no names"}`); return PHONE; } });
/** An invitation from Leo's other team that went to another address of Ada's (0066). Whoever opens its link is asked, and may join with the account they're in. */
const RILL = "0a0a0a0a-0000-4000-8000-0000000000ab", inIt = () => tables.workspaces.some((w) => w.id === RILL), member = () => ({ status: "member", workspace_id: RILL, workspace: "Rillbrook", mine: false });
Object.assign(CRM, {
  invite_claim_info: ({ p_token }) => { const now = !/^I{43}$/.test(p_token) ? { status: "gone" } : inIt() ? member() : { status: "open", workspace: "Rillbrook", email: "ada@people.example", mine: false }; say(`an invitation is looked at: ${now.status}`); return now; },
  claim_invite: () => {
    if (inIt()) return member();
    tables.workspaces.push({ id: RILL, name: "Rillbrook", logo_url: null, owner_id: leo.id, created_at: ada.created_at });
    for (const [who, name, role] of [[leo, leo.name, "owner"], [ada, "Ada Park", "member"]]) tables.workspace_members.push({ id: randomUUID(), workspace_id: RILL, user_id: who.id, name, email: who.email, role, status: "active", joined_at: ada.created_at });
    tables.projects.push({ ...tables.projects[0], id: "0a0a0a0a-0000-4000-8000-0000000000b2", workspace_id: RILL, name: "Front of shop", emoji: "🪟", owner_id: leo.id });
    say("Ada has joined Rillbrook"); return { status: "joined", workspace_id: RILL, workspace: "Rillbrook" };
  },
});
/** What Ada agreed to (0064): the Terms long ago, until a test makes a file "asks" (they're to be asked for once; app-check.yml builds the app with their date). */
// (by its path, as the tests name their folder: "out/pictures/away" begins at where they were started)
const beside = (name) => away && join(dirname(away), name), asks = () => !!away && existsSync(beside("asks"));
let agreed = [{ user_id: ada.id, what: "terms", version: "9999-12-31" }], asksNow = false;
const hers = () => { if (asks() && !asksNow) { asksNow = true; agreed = []; } return agreed; };
Object.assign(CRM, { agree_to: ({ p_what, p_version }) => { agreed = hers().filter((a) => a.what !== p_what); if (p_version) agreed.push({ user_id: ada.id, what: p_what, version: p_version }); say(`Ada ${p_version ? `agreed to the ${p_what}, ${p_version}` : `took back her yes to the ${p_what}`}`); return new Date().toISOString(); } });
/** Which of her teams have the CRM (0069), and that nobody new comes in by themselves (0068): as it was before either, unless a test makes a file "paid". */
const askedOn = new Map();
Object.assign(CRM, {
  my_crm: () => { const paid = !!away && existsSync(beside("paid")), open = paid ? readFileSync(beside("paid"), "utf8").split("\n").map((l) => l.trim()) : []; return { paid, teams: tables.workspaces.map((w) => ({ id: w.id, open: !paid || open.includes(w.name), until: null, asked: askedOn.get(w.id) ?? null })) }; },
  crm_ask: ({ p_ws, p_words }) => { const asked = new Date().toISOString().slice(0, 10); askedOn.set(p_ws, asked); say(`asked for the CRM: "${p_words}"`); return { ok: true, asked }; },
  door_open: () => false, door_knock: () => false, my_door: () => ({ new: false, asked: false }),
});
/** The tasks that were made under a phone's number: asked again with it, it's that task, or gone once it has been deleted. Never a second one. */
const wishes = new Map();
/** What its widget and the buttons on its notices ask for (supabase/functions/device). */
function device(q, at, body, answer) {
  if (q.headers.authorization !== `Bearer ${KEY}`) { say(`the phone asks ${at} WITHOUT ITS KEY`); return answer(401, { error: "signed_out", message: "Open Kanbo to sign in again." }); }
  // where a task can go: her projects, as the real one names them (devicePlaces.ts). The phone asks whenever Kanbo opens, so it isn't among what somebody pressed
  if (at === "/places") {
    const first = new URL(q.url, "http://x").searchParams.get("first") ?? "", team = (id) => tables.workspaces.find((w) => w.id === id)?.name;
    const all = [...tables.projects.map((p) => ({ id: p.id, name: p.name, ws: p.workspace_id })), ...(inIt() ? [{ id: "0a0a0a0a-0000-4000-8000-0000000000b2", name: "Window display", ws: RILL }] : [])].sort((a, b) => Number(b.ws === first) - Number(a.ws === first));
    say(`where a task can go, asked with ${first || "no workspace"} first: ${all.map((p) => p.name).join(", ")}`);
    return answer(200, { v: 1, projects: all.map(({ ws, ...p }) => ({ ...p, ...(inIt() ? { team: team(ws) } : {}) })) });
  }
  say(`the phone asks: ${q.method} ${at.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/, "…")}${body && Object.keys(body).length ? ` ${JSON.stringify({ ...body, to: undefined })}` : ""}${q.method === "POST" && !q.headers["idempotency-key"] ? "  <- NO KEY TO TELL IT TWICE" : ""}`);
  const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
  // Siri, Shortcuts, Android's tile and what's shared with Kanbo. (Its real server reads any words; this one knows the end of the test's sentence)
  if (at === "/task") {
    const told = (t) => ({ id: t.id, title: t.title, date: t.due_date, time: t.due_time, path: `/?task=${t.id}`, said: [], notes: [] }), number = String(q.headers["idempotency-key"] ?? "").toLowerCase();
    if (wishes.has(number)) {
      const had = tables.tasks?.find((t) => t.id === wishes.get(number)); say(`  asked before under that number: ${had ? "the same task" : "gone"}`);
      return had ? answer(201, told(had)) : answer(404, { error: "gone", message: "That task isn't there any more." });
    }
    const said = String(body?.text ?? body?.title ?? ""), timed = said.endsWith(" tomorrow at 10");
    // (words that Kanbo won't have, whatever they are: the phone keeps them, and shows them with this)
    if (said.startsWith("Ask about everything")) { say("  refused"); return answer(413, { error: "too_long", message: "That's too long for one task." }); }
    const t = { ...tables.tasks?.at(-1), id: randomUUID(), title: said.replace(/ tomorrow at 10$/, ""), description: body?.note ?? body?.link ?? null, status: "todo", completed_at: null, due_date: body?.date ?? (timed ? day(1) : null), due_time: timed ? "10:00" : null, created_at: new Date().toISOString() };
    // (chosen in the phone's own window. This one's project was "archived" while the phone had no connection)
    const into = tables.projects.find((p) => p.id === body?.projectId), late = into && said === "Ask about the lamps";
    if (into && !late) Object.assign(t, { project_id: into.id, workspace_id: into.workspace_id });
    if (late) Object.assign(t, { project_id: "p-personal", workspace_id: null });
    (tables.tasks ??= []).push(t); if (number) wishes.set(number, t.id);
    return answer(201, { ...told(t), ...(late ? { instead: `“${into.name}” is archived, so the task is in Personal.` } : {}) });
  }
  if (at === "/today") {
    // (as the real one tells them apart: what's due tomorrow isn't in today's list)
    const open = (tables.tasks ?? []).filter((t) => t.status !== "done"), line = (t) => ({ id: t.id, title: t.title, time: t.due_time ?? null, overdue: false, done: false, place: "Shop refit", path: `/?task=${t.id}` });
    const on = (date, some) => ({ date, left: some.length, overdue: 0, items: some.map(line) });
    return answer(200, { v: 1, unread: 3, days: [on(day(0), open.filter((t) => !t.due_date || t.due_date <= day(0))), on(day(1), open.filter((t) => t.due_date === day(1)))] });
  }
  // an approval, and an answer in the CRM: "asked" is what the notice was about, as it was when it was written
  if (at === `/approval/${APPROVAL}/approve`) return body?.asked === ASKED ? answer(200, { id: APPROVAL }) : answer(422, { error: "refused", message: "It has changed since you were asked, so it wasn't approved. Open Kanbo to look at it again." });
  if (at === `/crm/${CRM_SAID}/reply`) return answer(201, { id: randomUUID() });
  const task = tables.tasks?.find((t) => at.includes(t.id));
  if (!task) return answer(404, { error: "gone", message: "That task isn't there any more." });
  if (at.endsWith("/done")) { task.status = "done"; task.completed_at = new Date().toISOString(); }
  if (at.endsWith("/reopen")) { task.status = "todo"; task.completed_at = null; }
  if (at.endsWith("/move")) task.due_date = body?.date;
  if (at.endsWith("/today")) task.plan_today = true;
  if (at.endsWith("/reply")) (tables.comments ??= []).push({ id: randomUUID(), task_id: task.id, user_id: ada.id, author_name: "Ada Park", body: body?.body, mentions: [], created_at: new Date().toISOString() });
  answer(at.endsWith("/reply") ? 201 : 200, { id: task.id, title: task.title, date: task.due_date ?? null, time: null });
}
/** Leo has gone on and on about a task: the comment that a notice is about has others above it and below. */
function longTalk(task) {
  const all = (tables.comments ??= []), one = all.find((c) => c.task_id === task.id && c.body === "This is the one");
  if (one) return one;
  for (let i = 1; i <= 16; i++) all.push({ id: randomUUID(), task_id: task.id, user_id: leo.id, author_name: leo.name, body: i === 9 ? "This is the one" : `Another thought, number ${i}: the letters could be a little larger, and the lamp above them warmer.`, mentions: [], created_at: new Date(Date.now() + i * 1000).toISOString() });
  return all.at(-8);
}
/** A task a teammate has just given her. Nothing tells the page (there's no live line here), so it's seen once the page is read again. */
function given(title) { const like = tables.tasks?.[0]; if (!like) return; tables.tasks.push({ ...like, id: randomUUID(), title, description: null, status: "todo", completed_at: null, due_date: null, due_time: null, created_at: new Date().toISOString() }); say(`a task from Leo: "${title}"`); }
const APPROVAL = "0a0a0a0a-0000-4000-8000-0000000000e1", CRM_SAID = "0a0a0a0a-0000-4000-8000-0000000000e2", ASKED = "a5".repeat(16);
/** A notice for Ada's phone, with everything Kanbo's server sends (phonepush.ts). `buttons`: due, talk, given, today, approve or answer; "comment", about one of
 *  many; or "changed", an approval that's no longer what it was. */
function noticeFor(buttons, title) {
  if (buttons === "answer") {
    const r = tables.crm_records[0];
    return { title: `Leo Grant mentioned you on ${r.name}`, body: "Open the CRM to see it.", url: `/crm/o/companies/${r.id}/comments#${CRM_SAID}`, user: ada.id, tag: "crm-e2", count: "3", channel: "people", buttons, crm: CRM_SAID };
  }
  if (buttons === "approve" || buttons === "changed") {
    const task = tables.tasks?.find((t) => t.title === title) ?? tables.tasks?.at(-1) ?? { id: randomUUID(), title: "Order more chairs" };
    return { title: "Leo Grant asked for your approval", body: task.title, url: `/?task=${task.id}`, user: ada.id, kind: "approval", task: task.id, tag: `approval-${buttons}`, count: "3", channel: "people", buttons: "approve", approval: APPROVAL, asked: buttons === "approve" ? ASKED : "0".repeat(32) };
  }
  if (buttons === "comment") {
    const task = tables.tasks?.find((t) => t.title === title) ?? tables.tasks?.[0], one = task && longTalk(task);
    if (one) return { title: "Leo Grant commented", body: task.title, url: `/?task=${task.id}&comment=${one.id}`, user: ada.id, kind: "comment", task: task.id, tag: `task-${task.id}`, count: "4", channel: "tasks", buttons: "talk", comment: one.id };
  }
  const task = tables.tasks?.find((t) => t.title === title) ?? tables.tasks?.at(-1) ?? { id: randomUUID(), title: "Order more chairs" };
  const words = buttons === "due" ? [task.title, "Due now"] : buttons === "talk" ? ["Leo Grant mentioned you", task.title] : ["Leo Grant assigned you a task", task.title];
  return { title: words[0], body: words[1], url: `/?task=${task.id}${buttons === "talk" && tables.comments?.[0] ? `&comment=${tables.comments[0].id}` : ""}`, user: ada.id, kind: buttons === "due" ? "due" : buttons === "talk" ? "mention" : "assigned", task: task.id, tag: `${buttons}:${task.id}`, count: "3", channel: buttons === "due" ? "today" : buttons === "talk" ? "people" : "tasks", buttons, ...(buttons === "talk" ? { comment: tables.comments?.at(0)?.id } : {}) };
}

// (as at Supabase: the one before still works until its successor has been used, or an app closed halfway would be signed out)
const codes = new Map(), refresh = new Map(); let apple = {};

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
function session(from) {
  const now = Math.floor(Date.now() / 1000), refresh_token = randomUUID();
  refresh.set(refresh_token, from);
  return { access_token: `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub: ada.id, email: ada.email, role: "authenticated", aud: "authenticated", iat: now, exp: now + lasts, session_id: randomUUID() })}.nobody`, token_type: "bearer", expires_in: lasts, expires_at: now + lasts, refresh_token, user: ada };
}

/** Files on tasks (Supabase's storage): kept here, and said what came and how big it was. */
const files = new Map();
/** What a PNG or a JPEG says of itself: how many dots, and whether somebody could read in it where and with what it was taken. */
function jpeg(b) {
  if (b.toString("latin1", 1, 4) === "PNG") return `${b.readUInt32BE(16)} x ${b.readUInt32BE(20)}${/eXIf|tEXt|iTXt|zTXt/.test(b.toString("latin1")) ? ", WITH SOMETHING WRITTEN IN IT" : ", no place or camera in it"}`;
  if (b.readUInt16BE(0) !== 0xffd8) return "not a JPEG";
  let size = "no size", more = "";
  for (let at = 2; at + 9 < b.length && b[at] === 0xff && b[at + 1] !== 0xda; at += 2 + b.readUInt16BE(at + 2)) {
    const kind = b[at + 1];
    if (kind >= 0xc0 && kind <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(kind)) size = `${b.readUInt16BE(at + 7)} x ${b.readUInt16BE(at + 5)}`;
    if (kind === 0xe1 && b.toString("latin1", at + 4, at + 8) === "Exif") {
      const x = b.subarray(at + 10, at + 2 + b.readUInt16BE(at + 2)), little = x[0] === 0x49, two = (o) => (little ? x.readUInt16LE(o) : x.readUInt16BE(o)), list = little ? x.readUInt32LE(4) : x.readUInt32BE(4);
      for (let i = 0; i < two(list); i++) if ([0x10f, 0x110, 0x8825].includes(two(list + 2 + i * 12))) more = ", WITH ITS PLACE OR ITS CAMERA IN IT";
    }
  }
  return size + (more || ", no place or camera in it");
}
function storage(q, url, whole, body, answer, send) {
  const [, signed, path = ""] = /^\/storage\/v1\/object\/(sign\/)?task-files\/?(.*)$/.exec(decodeURIComponent(url.pathname)) ?? [];
  const link = (p) => ({ path: p, signedURL: `/object/sign/task-files/${p}?token=nobody` });
  if (q.method === "GET") { const f = files.get(path); return f ? send(f) : answer(400, { statusCode: "404", error: "not_found", message: "Object not found" }); }
  if (q.method === "DELETE") { for (const p of body?.prefixes ?? [path]) files.delete(p); return answer(200, []); }
  if (signed) return answer(200, path ? link(path) : (body?.paths ?? []).map(link));
  // (what comes is a form with the file in it)
  const edge = /boundary=(.+)$/.exec(q.headers["content-type"] ?? "")?.[1], named = edge ? whole.indexOf("filename=") : -1;
  const file = named < 0 ? { data: whole, type: q.headers["content-type"] } : { data: whole.subarray(whole.indexOf("\r\n\r\n", named) + 4, whole.lastIndexOf(`\r\n--${edge}`)), type: /content-type: ([^\r\n]+)/i.exec(whole.toString("latin1", named, named + 300))?.[1] };
  const name = path.split("/").pop();
  if (files.has(path)) { say(`a file came A SECOND TIME: ${name}`); return answer(400, { statusCode: "409", error: "Duplicate", message: "The resource already exists" }); }
  files.set(path, file); say(`a file came: ${name.slice(37)}, ${file.type}, ${Math.round(file.data.length / 1024)} KB${/jpe?g|png/.test(file.type ?? "") ? `, ${jpeg(file.data)}` : ""}`);
  answer(200, { Key: `task-files/${path}`, Id: randomUUID(), path });
}

/** A little of PostgREST: rows by "column=eq.value", and what's sent is kept. */
function rest(q, url, body, answer) {
  const name = url.pathname.slice("/rest/v1/".length), one = /vnd\.pgrst\.object/.test(q.headers.accept ?? "");
  // what a new person answered (the tour, the first questions) is remembered, or they'd be asked for ever
  if (name === "rpc/merge_onboarding" && body?.p_patch?.phone) say(`her record says what this phone offered: ${Object.keys(body.p_patch.phone).join(" and ")}`);
  if (name === "rpc/merge_onboarding") return answer(200, tables.profiles[0].onboarding = { ...tables.profiles[0].onboarding, ...body?.p_patch });
  if (name === "rpc/report_content") {
    say(`reported: ${body?.p_type}, ${body?.p_reason}${body?.p_only_kanbo ? ", to Kanbo only" : ""}`);
    return answer(200, { id: randomUUID(), team: body?.p_only_kanbo ? 0 : 1 });
  }
  if (name === "rpc/report_reaches") return answer(200, false);          // (Leo doesn't look after Kanbo)
  if (name.startsWith("rpc/")) return answer(200, CRM[name.slice(4)]?.(body ?? {}) ?? null);
  if (name === "user_agreements") return answer(200, hers());
  const all = (tables[name] ??= []), about = /record_id\.eq\.([\w-]+)/.exec(url.searchParams.get("or") ?? "")?.[1];
  const wanted = [...url.searchParams].flatMap(([k, v]) => (v.startsWith("eq.") ? [[k, [v.slice(3)]]] : v.startsWith("in.(") ? [[k, v.slice(4, -1).split(",").map((x) => x.replaceAll('"', ""))]] : []));
  let rows = all.filter((r) => wanted.every(([k, v]) => r[k] === undefined || v.includes(String(r[k]))) && (!about || r.record_id === about));
  if (q.method === "POST") {
    rows = [].concat(body ?? []).map((r) => ({ id: randomUUID(), created_at: new Date().toISOString(), ...r }));
    if (name === "tasks") say(`kept: ${rows.map((r) => `"${r.title}"`).join(", ")}`);
    if (name === "tasks" && !tables.comments?.length) (tables.comments ??= []).push({ id: randomUUID(), task_id: rows[0].id, user_id: leo.id, author_name: leo.name, body: "Which size do we need?", mentions: [], created_at: rows[0].created_at });
    if (name === "attachments") say(`on ${rows.map((r) => `"${tables.tasks?.find((t) => t.id === r.task_id)?.title ?? "NO SUCH TASK"}": ${r.name}`).join(", ")}`);
    if (name === "comments") say(`kept a comment: ${rows.map((r) => `"${r.body}"`).join(", ")}`);
    for (const r of rows) { const had = all.findIndex((x) => x.id === r.id); if (had < 0) all.push(r); else all[had] = { ...all[had], ...r }; }
  } else if (q.method === "PATCH") rows.forEach((r) => Object.assign(r, body));
  else if (q.method === "DELETE") tables[name] = all.filter((r) => !rows.includes(r));
  // (a list that's too long for one answer is asked for a page at a time, by id)
  const most = +(url.searchParams.get("limit") ?? 0), after = /^gt\.(.+)/.exec(url.searchParams.get("id") ?? "")?.[1];
  if (q.method === "GET" && most && (after || rows.length > most) && /^id\b/.test(url.searchParams.get("order") ?? "")) rows = rows.filter((r) => !after || r.id > after).sort((a, b) => (a.id < b.id ? -1 : 1)).slice(0, most);
  if (one && !rows.length) return answer(406, { code: "PGRST116", message: "no rows" });
  answer(q.method === "POST" ? 201 : 200, one ? rows[0] : rows);
}

let renewed = 0;
const server = createServer(async (q, r) => {
  const url = new URL(q.url, `http://localhost:${port}`), at = url.pathname;
  const parts = []; for await (const part of q) parts.push(part);
  const whole = Buffer.concat(parts), raw = whole.toString();
  let body = null; try { body = raw ? JSON.parse(raw) : null; } catch { /* not JSON */ }
  const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": q.headers["access-control-request-headers"] ?? "*", "access-control-allow-methods": "*", "access-control-expose-headers": "*" };
  const answer = (status, what) => { r.writeHead(status, { ...cors, "content-type": "application/json" }); r.end(status === 204 ? undefined : JSON.stringify(what)); };
  if (q.method === "OPTIONS") return answer(204);

  if (at === "/auth/v1/settings") return answer(200, { external: { google: true, apple: true, email: true }, disable_signup: false, mailer_autoconfirm: false });
  if (at === "/auth/v1/authorize") {
    const p = url.searchParams, code = randomUUID();
    codes.set(code, p.get("code_challenge"));
    say(`the sign-in window is open: ${p.get("provider")}, secret ${p.get("code_challenge_method")}, back to ${p.get("redirect_to")}`);
    // the whole page is the button, so a test can press anywhere. (Google's own page ends in the same two steps: a press, then an address that sends you on)
    r.writeHead(200, { "content-type": "text/html" });
    return r.end(`<!doctype html><meta name="viewport" content="width=device-width"><title>Pretend Google</title><a href="/auth/v1/callback?code=${code}&to=${encodeURIComponent(p.get("redirect_to") ?? "")}" style="position:fixed;inset:0;display:grid;place-items:center;font:600 24px system-ui;text-decoration:none;color:#232529;background:#fff"><span>Pretend Google<br><small style="font-weight:400">Continue as Ada Park</small></span></a>`);
  }
  // Apple's page and what our function "apple" makes of its answer, in one. (An iPhone shows Apple's own sheet instead, and needs neither.)
  if (at === "/functions/v1/apple") return answer(200, { ok: true, ready: true });
  if (at === "/apple/authorize") {
    const p = url.searchParams; apple = { state: p.get("state") ?? "", nonce: p.get("nonce") ?? "" };
    say(`Apple's page is open: ${p.get("scope")}, ${p.get("response_mode")}, state ${/^(web|app)\.[\w-]{43}$/.test(apple.state) ? "as agreed" : "NOT AS AGREED"}, back to ${p.get("redirect_uri")}`);
    r.writeHead(200, { "content-type": "text/html" });
    return r.end(`<!doctype html><meta name="viewport" content="width=device-width"><title>Pretend Apple</title><a href="/apple/back" style="position:fixed;inset:0;display:grid;place-items:center;font:600 24px system-ui;text-decoration:none;color:#232529;background:#fff">Pretend Apple: press to continue</a>`);
  }
  if (at === "/apple/back") {
    r.writeHead(303, { location: `${apple.state.startsWith("app.") ? APP : "http://localhost:5190/"}#apple=1&state=${encodeURIComponent(apple.state)}&id_token=${encodeURIComponent("eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIwMDEucHJldGVuZCJ9.c2lnbmVk")}&name=Ada%20Park` });
    return r.end();
  }
  // a page in the phone's browser, to be shared into Kanbo
  // (words are selected on it, as somebody who holds a finger on them does)
  if (at === "/lamps") { r.writeHead(200, { "content-type": "text/html; charset=utf-8" }); return r.end(`<!doctype html><meta name="viewport" content="width=device-width"><title>Shop lamps</title><body style="font:17px system-ui;margin:24px"><h1>Lamps</h1><p>Steel, 30 cm<p id="one">The brass one, 42 cm<script>getSelection().selectAllChildren(document.getElementById("one"))</script>`); }
  if (at === "/prices") { r.writeHead(200, { "content-type": "text/html; charset=utf-8" }); return r.end(`<!doctype html><meta name="viewport" content="width=device-width"><title>Shop signs, prices</title><body style="font:17px system-ui;margin:24px"><h1>Shop signs</h1><p>Small 60 × 40 cm<p>Medium 90 × 60 cm<p>Large 120 × 80 cm`); }
  if (at === "/auth/v1/callback") {
    const to = url.searchParams.get("to") ?? "";
    say(`pressed; on to ${to}${to.startsWith(APP) ? "" : "  <- NOT the app"}`);
    r.writeHead(302, { location: `${to}${to.includes("?") ? "&" : "?"}code=${url.searchParams.get("code")}` });
    return r.end();
  }
  if (at === "/auth/v1/token") {
    if (url.searchParams.get("grant_type") === "refresh_token") {
      const mine = body?.refresh_token, known = refresh.has(mine);
      if (known) { refresh.delete(refresh.get(mine)); refresh.set(mine, undefined); renewed++; } else say("a sign-in to renew: NOT KNOWN");
      return known ? answer(200, session(mine)) : answer(400, { code: "refresh_token_not_found", msg: "Invalid Refresh Token" });
    }
    if (url.searchParams.get("grant_type") === "id_token") {
      const right = body?.provider === "apple" && createHash("sha256").update(String(body?.nonce ?? "")).digest("hex") === apple.nonce; apple = {};
      say(`Apple's token came, ${right ? "with the number that belongs to it" : "WITH THE WRONG NUMBER"}`);
      return right ? answer(200, session()) : answer(400, { code: "bad_nonce", msg: "Nonces mismatch" });
    }
    const asked = codes.get(body?.auth_code), secret = String(body?.code_verifier ?? "");
    const right = !!asked && (createHash("sha256").update(secret).digest("base64url") === asked || secret === asked);
    codes.delete(body?.auth_code);
    say(`the code came back ${asked ? "once" : "UNKNOWN OR TWICE"}, with ${right ? "the right secret" : "THE WRONG SECRET"}`);
    return right ? answer(200, session()) : answer(400, { code: "bad_code_verifier", msg: "code challenge does not match" });
  }
  if (at === "/auth/v1/user") return answer(200, ada);
  if (at === "/auth/v1/logout") { say("signed out"); refresh.clear(); return answer(204); }
  if (at.startsWith("/rest/v1/")) { if (at.endsWith("/profiles") && q.method === "GET") say(`Ada's profile asked for, ${/nobody$/.test(q.headers.authorization ?? "") ? "signed in" : "NOT signed in"}`); return rest(q, url, body, answer); }
  if (at.startsWith("/storage/v1/object/")) return storage(q, url, whole, body, answer, (f) => { r.writeHead(200, { ...cors, "content-type": f.type ?? "application/octet-stream" }); r.end(f.data); });
  // (an AI that's there, once the test is that far; before, this door doesn't exist, as when the function isn't put in yet)
  if (at === "/functions/v1/crm" && url.searchParams.get("action") === "ping" && asks()) return answer(200, { ok: true, ai: true });
  // the website's file with the lowest version that still works
  if (at === "/app-version.json") { const low = away && existsSync(beside("lowest")) ? readFileSync(beside("lowest"), "utf8").trim() : null; if (low) say(`asked for the lowest version: ${low}`); return low ? answer(200, { ios: low, android: low }) : answer(404, { message: "no such file" }); }
  // (Ada's calendar: the store pictures have one from the start, the phones' test only once it has written when her meeting begins. Beside it lies one she declined)
  const starts = away && existsSync(beside("meeting")) ? +readFileSync(beside("meeting"), "utf8") : 0;
  const due = starts ? ["Design review", "A meeting she declined"].map((title, i) => ({ id: `m${i}`, title, start: new Date(starts).toISOString(), end: new Date(starts + 1_800_000).toISOString(), allDay: false, provider: "google", connectionId: "c1", calendarId: "w", ...(i ? { remind: false } : { joinUrl: "https://meet.example/design-review" }) })) : null;
  // (…and a week of it for the Calendar page, while the file "calendar" is there. Only to be read: that's all Kanbo does with it yet, supabase/functions/_shared/calWrites.ts)
  const week = !due && away && existsSync(beside("calendar")) ? herWeek() : null;
  if (week && at === "/functions/v1/calendar") return answer(200, url.searchParams.get("action") === "events" ? { events: week, warnings: [] } : { multi: true, connections: [{ id: "c1", provider: "google", accountEmail: ada.email, selectedCalendars: [{ id: "ada", name: "Ada's calendar", color: "#3f7de0", primary: true }] }] });
  if ((due ?? meets) && at === "/functions/v1/calendar") return answer(200, url.searchParams.get("action") === "events" ? { events: due ?? meets, warnings: [] } : { multi: true, connections: [{ id: "c1", provider: "google", accountEmail: ada.email, canWrite: true, selectedCalendars: [{ id: "ada", name: "Ada's calendar", color: "#3f7de0", primary: true, canWrite: true }] }] });
  if (at === "/functions/v1/notify") return answer(200, body?.kind === "push_status" ? { ok: true, web: false, ios: true, iosSandbox: true, android: true } : { ok: true });
  if (at.startsWith("/functions/v1/device/")) return device(q, at.slice("/functions/v1/device".length), body, answer);
  // what Kanbo's server would send this phone: Android's test hands it over itself
  if (at === "/notice") return answer(200, noticeFor(url.searchParams.get("buttons") ?? "due", url.searchParams.get("title")));
  if (at === "/given") { given(url.searchParams.get("title") ?? "Ring the electrician"); return answer(200, {}); }
  // what comes in while she's away: a task from Leo and two comments on it, in her Inbox (the team's that she joined last)
  if (at === "/since") {
    const was = tables.tasks?.at(-1); if (!was) return answer(404, { message: "no task yet" });
    const t = { ...was, id: randomUUID(), title: "Choose the new lamps", user_id: leo.id, assignee_id: ada.id, workspace_id: inIt() ? RILL : WS, project_id: null, status: "todo", completed_at: null, due_date: null, due_time: null, created_at: new Date().toISOString() };
    tables.tasks.push(t);
    (tables.activity ??= []).push(...["comment", "comment", "assigned"].map((kind) => ({ id: randomUUID(), user_id: ada.id, task_id: t.id, task_title: t.title, kind, detail: leo.name, actor_id: leo.id, read_at: null, archived_at: null, created_at: new Date().toISOString() })));
    say("Leo writes twice, and gives her a task"); return answer(200, {});
  }
  if (at === "/said") { say(raw); return answer(200, {}); }
  answer(404, { message: "nothing here" });
});
server.listen(+port, () => say(`ready on ${port}`));
// (asked for with a file, because the phones' tests can write one here whatever their own connection is doing)
let gone = false;
if (away) setInterval(() => {
  if (existsSync(away) === gone) return;
  gone = !gone; say(gone ? `nobody answers from here on (sign-ins renewed so far: ${renewed})` : "it answers again");
  if (gone) { server.close(); server.closeAllConnections(); } else server.listen(+port);
}, 200);
/** Ada's meetings from today on, some of them with Leo. */
const herWeek = () => [[0, 10, 30, "Team catch-up", leo], [0, 14, 45, "Launch plan"], [1, 9, 60, "Harbour & Vale, first ideas", leo], [2, 11, 45, "New website, how it looks"]].map(([n, hour, long, title, with_], i) => {
  const time = (minute) => { const d = new Date(); d.setDate(d.getDate() + n); d.setHours(hour, minute, 0, 0); return d.toISOString(); };
  return { id: `w${i}`, title, start: time(0), end: time(long), allDay: false, provider: "google", connectionId: "c1", calendarId: "ada", calendarName: "Ada's calendar", color: "#3f7de0", attendees: [{ email: ada.email, name: "Ada Park", organizer: true }, ...(with_ ? [{ email: with_.email, name: with_.name }] : [])] };
});
// a great many tasks, asked for with a file as well ("20000"): a team's, in the workspace that came last. The last of them is Ada's, and due today
const many = away ? beside("many") : null;
if (many) setInterval(() => {
  if (!existsSync(many)) return;
  const n = +readFileSync(many, "utf8"); if (!n) return; rmSync(many, { force: true });
  const ws = tables.workspaces.at(-1).id, project = randomUUID(), at = new Date().toISOString();
  tables.projects.push({ id: project, workspace_id: ws, name: "Stock take", emoji: "📦", color: "oklch(0.74 0.14 230)", owner_id: ada.id, created_at: at });
  const task = (i, own) => ({ id: randomUUID(), workspace_id: ws, project_id: project, user_id: ada.id, created_by: ada.id, assignee_id: leo.id, title: `Count shelf ${i}`, description: "What's on it, what's missing, and what it cost. ".repeat(4), status: i % 2 ? "done" : "todo", priority: "medium", due_date: null, due_time: null, tags: [], created_at: at, updated_at: at, ...own });
  (tables.tasks ??= []).push(...Array.from({ length: n - 1 }, (_, i) => task(i + 1)), task(n, { title: `The last of ${n} shelves`, assignee_id: ada.id, status: "todo", due_date: at.slice(0, 10) }));
  say(`${n} tasks are there`);
}, 200);
// the iPhone's test asks for a notice with a file, "due|Order the new sign", and Apple's own tool brings it to that phone ("new|…": a task from Leo, without a notice)
const wanted = away && process.env.IPHONE ? beside("notice") : null;
if (wanted) setInterval(() => {
  if (!existsSync(wanted)) return;
  const [kind, about] = readFileSync(wanted, "utf8").split("|"); rmSync(wanted, { force: true }); if (!about) return;
  if (kind === "new") return given(about.trim());
  const { title, body, count, buttons, tag, channel: _, ...rest } = noticeFor(kind, about.trim());
  execFile("xcrun", ["simctl", "push", process.env.IPHONE, "uk.co.kanbo.app", "-"], (no) => say(no ? `THE NOTICE COULDN'T BE BROUGHT: ${no.message.slice(0, 200)}` : `a notice came in: ${title}`))
    .stdin.end(JSON.stringify({ aps: { alert: { title, body }, badge: +count, sound: "default", "thread-id": tag, category: buttons }, ...rest }));
}, 200);
