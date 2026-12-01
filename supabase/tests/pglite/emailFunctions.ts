// ============================================================
// KANBO — 0060's edge functions against the real migrations (PGlite).
//
// email-inbound's and email-send's handlers run end to end: the real Svix
// check, the real API handlers (createTaskWith, createCommentWith) as the
// person under RLS, the real database driver (driver.ts), with a fake Resend
// (received mail, attachments, sends) and a fake file store. Runs on the live
// database's shape (0001..0050 + 0060) and on 0001..0058 + 0060.
// ============================================================
import type { ApiDb } from "../../functions/_shared/api/db.ts";
import { handleInbound, type FileStore, type InboundDeps } from "../../functions/_shared/emailInbound.ts";
import { handleSend, type SendDeps } from "../../functions/_shared/emailSend.ts";
import { svixSignature } from "../../functions/_shared/emailIn/svix.ts";
import type { ResendApi } from "../../functions/_shared/resendApi.ts";
import { asPerson, type Pg } from "./harness.ts";
import { emailWorld } from "./email.ts";
import type { Checks } from "./projectAccess.ts";

type Row = Record<string, unknown>;
const SECRET = "whsec_" + btoa("pglite-email-functions-key-0123456789");
const D = "reply.kanbo.co.uk";
const PASS = { dkim: "pass", dmarc: "pass", spf: "pass" };
const FORGED = { dkim: "gray", dmarc: "gray", spf: "gray" };

export async function emailFunctionsSuite(pg: Pg, db: ApiDb, t: Checks, label: string): Promise<void> {
  const { test, ok } = t;
  const canon = (v: unknown): unknown => Array.isArray(v) ? v.map(canon)
    : v && typeof v === "object" ? Object.fromEntries(Object.keys(v as Row).sort().map((k) => [k, canon((v as Row)[k])])) : v;
  const eq = (a: unknown, b: unknown, what?: string) => t.eq(canon(a), canon(b), what);
  const q = async <T = Row>(sql: string, p: unknown[] = []) => (await pg.query<T>(sql, p)).rows;
  const one = async <T = Row>(sql: string, p: unknown[] = []) => (await pg.query<T>(sql, p)).rows[0];
  const has0058 = (await one<{ ok: boolean }>(`select to_regprocedure('public.user_can_see_task(uuid,uuid)') is not null as ok`))!.ok;
  await q(`update public.email_config set enabled = true, outbound_enabled = true, ready_at = coalesce(ready_at, now()), daily_send_cap = 90`);
  await q(`delete from public.rate_limits where key like 'kanbo:email:%'`);
  const w = await emailWorld(pg, `f${label}${Date.now().toString(36)}`);
  const login = async (u: string) => (await one<{ e: string }>(`select email as e from auth.users where id = $1::uuid`, [u]))!.e;
  const M = { id: w.M, email: await login(w.M) }, O = { id: w.O, email: await login(w.O) }, G = { id: w.G, email: await login(w.G) };
  const X = { id: w.X, email: await login(w.X) }, S = { id: w.S, email: await login(w.S) };
  await asPerson(pg, w.O, `select public.email_set_outbound($1::uuid, true)`, [w.W]);

  // ---------------------------------------------------------------- fakes
  const inbox = new Map<string, Row>();
  const files = new Map<string, Row[]>();
  const uploads: string[] = [];
  const removed: string[] = [];
  const sent: { payload: Row; key?: string }[] = [];
  const resend: ResendApi = {
    async getReceived(id) { const m = inbox.get(id); return m ? { ok: true, status: 200, data: m } : { ok: false, status: 404, error: "not found" }; },
    async listReceivedAttachments(id) { return { ok: true, status: 200, data: { data: files.get(id) ?? [] } }; },
    async send(payload, key) { sent.push({ payload, key }); return { ok: true, status: 200, data: { id: `rs_${sent.length}` } }; },
    async download(url) { return { ok: true, status: 200, data: new TextEncoder().encode(`bytes of ${url}`) }; },
  };
  const store: FileStore = { async upload(p) { uploads.push(p); return true; }, async remove(ps) { removed.push(...ps); return true; } };
  let jobs: Promise<unknown>[] = [];
  const deps: InboundDeps = {
    db, resend, webhookSecret: SECRET, appUrl: "https://app.test", apiBase: "https://fn.test/functions/v1/api/v1", files: store,
    now: () => Date.now(), waitUntil: (p) => { jobs.push(p); }, log: () => undefined, newId: () => crypto.randomUUID(),
  };
  const sendDeps = (u: string): SendDeps => ({
    db, resend, files: store, userFor: async () => u, appUrl: "https://app.test", supportEmail: null,
    waitUntil: (p) => { jobs.push(p); }, log: () => undefined, newId: () => crypto.randomUUID(),
  });
  let n = 0;
  type Mail = { from: string; to: string[]; cc?: string[]; subject?: string; text?: string; html?: string; auth?: Row; headers?: Row; attachments?: Row[]; message_id?: string };
  async function deliver(m: Mail, id = `rx_${label}_${++n}`): Promise<{ status: number; id: string }> {
    const { auth, ...rest } = m;
    const email = { cc: [], subject: "Hello", text: "Body text", headers: {}, ...rest, authentication: auth ?? PASS };
    inbox.set(id, email);
    if (m.attachments) files.set(id, m.attachments);
    const raw = JSON.stringify({ type: "email.received", data: { email_id: id, from: email.from, to: email.to, cc: email.cc, subject: email.subject, attachments: m.attachments ?? [] } });
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = await svixSignature(SECRET, `msg_${id}`, ts, raw);
    const res = await handleInbound(new Request("https://fn.test/email-inbound", { method: "POST", body: raw,
      headers: { "svix-id": `msg_${id}`, "svix-timestamp": ts, "svix-signature": `v1,${sig}` } }), deps);
    await Promise.all(jobs); jobs = [];
    return { status: res.status, id };
  }
  const settings = async (u: string) => (await asPerson<{ r: Row }>(pg, u, `select public.email_my_settings() as r`))[0].r;
  const taskAddr = async (u: string) => String((await settings(u)).address);
  const replyAddr = async (u: string, task: string) => (await one<{ a: string | null }>(`select public.email_reply_address($1::uuid, $2::uuid) as a`, [u, task]))!.a;
  const log = async (id: string) => (await q<{ s: string; r: string | null }>(`select status as s, reason as r from public.email_inbound_log where resend_email_id = $1 order by id`, [id])).map((x) => `${x.s}:${x.r ?? ""}`);
  const lastNote = async (u: string) => one<{ d: string; t: string; m: Row }>(`select detail as d, task_title as t, meta as m from public.activity where user_id = $1::uuid and kind = 'email_dropped' order by created_at desc limit 1`, [u]);
  const P = `[${label}] `;

  // ---------------------------------------------------------------- forwarding
  await test(`${P}email-inbound: forwarding makes a task as the person, in Personal and then in their project`, async () => {
    const a = await taskAddr(M.id);
    const r = await deliver({ from: `Meg <${M.email}>`, to: [a], subject: "Fwd: Quote for March", text: "---------- Forwarded message ---------\nFrom: client\n\nCan you quote?" });
    eq([r.status, await log(r.id)], [200, ["done:task"]], "logged done");
    const task = (await one<{ id: string; u: string; ws: string | null; p: string; ti: string; d: string; a: string }>(
      `select t.id::text as id, t.user_id::text as u, t.workspace_id::text as ws, t.project_id as p, t.title as ti, t.description as d, t.assignee_id as a
         from public.task_emails e join public.tasks t on t.id = e.task_id where e.resend_id = $1 and e.kind = 'original'`, [r.id]))!;
    eq([task.u, task.ws, task.p, task.ti, task.a], [M.id, null, "p-personal", "Quote for March", M.id], "a Personal task by Meg, assigned to her");
    ok(task.d.includes("Can you quote?"), "the forwarded text is the description");
    await asPerson(pg, M.id, `select public.email_set_place($1::uuid, $2)`, [w.W, w.PW]);
    const r2 = await deliver({ from: M.email, to: [a], subject: "Into the project", text: "x" });
    const t2 = (await one<{ ws: string; p: string; v: boolean }>(`select t.workspace_id::text as ws, t.project_id as p, e.verified as v from public.task_emails e join public.tasks t on t.id = e.task_id where e.resend_id = $1`, [r2.id]))!;
    eq([t2.ws, t2.p, t2.v], [w.W, w.PW, true], "in the chosen project, confirmed");
  });

  await test(`${P}email-inbound: a forged sender (gray DKIM and DMARC) lands in Personal without files; a stranger is dropped with a note that never quotes the email`, async () => {
    const a = await taskAddr(M.id);
    const r = await deliver({ from: M.email, to: [a], subject: "Pay this invoice", text: "x", auth: FORGED, attachments: [{ id: "f1", filename: "invoice.pdf", size: 1000, download_url: "https://files/f1" }] });
    const t1 = (await one<{ ws: string | null; v: boolean; s: Row[]; ids: string[] }>(`select t.workspace_id::text as ws, e.verified as v, e.skipped_attachments as s, e.attachment_ids::text[] as ids from public.task_emails e join public.tasks t on t.id = e.task_id where e.resend_id = $1`, [r.id]))!;
    eq([t1.ws, t1.v, t1.ids, (t1.s as Row[]).map((x) => x.reason)], [null, false, [], ["unconfirmed"]], "Personal, unconfirmed, the file skipped");
    const s = await deliver({ from: "Spammer <boss@evil.example>", to: [a], subject: "Secret subject", text: "x", auth: { dkim: "fail", dmarc: "fail" } });
    eq(await log(s.id), ["dropped:not_your_address"], "dropped");
    const note = (await lastNote(M.id))!;
    eq([note.d, note.t, note.m.from ?? null], ["not_your_address", "", null], "a note: no subject, and no sender without DKIM");
    await q(`update public.profiles set suspended = true where id = $1::uuid`, [M.id]);
    const before = (await one<{ n: number }>(`select count(*)::int as n from public.activity where user_id = $1::uuid`, [M.id]))!.n;
    const sus = await deliver({ from: M.email, to: [a], text: "x" });
    await q(`update public.profiles set suspended = false where id = $1::uuid`, [M.id]);
    eq(await log(sus.id), ["dropped:owner_cant_act"], "a suspended owner: dropped");
    eq((await one<{ n: number }>(`select count(*)::int as n from public.activity where user_id = $1::uuid`, [M.id]))!.n, before, "silently");
  });

  if (has0058) {
    await test(`${P}email-inbound (0058 on): a project made Private without the person sends their mail to Personal, with a note`, async () => {
      await asPerson(pg, M.id, `select public.email_set_place($1::uuid, $2)`, [w.W, w.PW]);
      await q(`update public.workspaces set project_access = true where id = $1::uuid`, [w.W]);
      await q(`update public.projects set visibility = 'private' where id = $1::uuid`, [w.PW]);
      try {
        const r = await deliver({ from: M.email, to: [await taskAddr(M.id)], subject: "After the change", text: "x" });
        eq((await one<{ ws: string | null }>(`select t.workspace_id::text as ws from public.task_emails e join public.tasks t on t.id = e.task_id where e.resend_id = $1`, [r.id]))!.ws, null, "Personal");
        eq((await lastNote(M.id))!.d, "place_unavailable", "noted");
        eq((await settings(M.id)).place, { workspaceId: null, projectId: "p-personal" }, "the place reset");
      } finally {
        await q(`update public.projects set visibility = 'workspace' where id = $1::uuid`, [w.PW]);
        await q(`update public.workspaces set project_access = false where id = $1::uuid`, [w.W]);
      }
    });
  }

  // ---------------------------------------------------------------- replies to notices
  await test(`${P}email-inbound: a reply to a notice is a comment by the person (a guest too); unconfirmed waits; someone else's is dropped; limits and repeats`, async () => {
    await q(`delete from public.rate_limits where key like 'kanbo:email:%'`);
    const ra = (await replyAddr(M.id, w.TW))!;
    const r = await deliver({ from: M.email, to: [ra], subject: "Re: Mail task", text: "Looks good to me.\n\nOn Mon, 1 Dec 2026, Kanbo <re-x@reply.kanbo.co.uk> wrote:\n> Ann commented" });
    const c = (await one<{ b: string; u: string }>(`select c.body as b, c.user_id::text as u from public.task_emails e join public.comments c on c.id = e.comment_id where e.resend_id = $1`, [r.id]))!;
    eq([c.b, c.u], ["Looks good to me.", M.id], "Meg's comment, without the quote");
    const g = await deliver({ from: G.email, to: [(await replyAddr(G.id, w.TW))!], text: "Guest here" });
    eq(await log(g.id), ["done:comment"], "a guest comments by email");
    const other = await deliver({ from: X.email, to: [ra], text: "I'm not Meg" });
    eq(await log(other.id), ["dropped:not_yours"], "a forwarded notice answered by someone else");
    const held = await deliver({ from: M.email, to: [ra], text: "Unconfirmed reply", auth: FORGED });
    const h = (await one<{ k: string; s: string; c: string | null }>(`select kind as k, status as s, comment_id::text as c from public.task_emails where resend_id = $1`, [held.id]))!;
    eq([h.k, h.s, h.c], ["reply", "held", null], "held for Meg to post, not a comment");
    eq((await one<{ n: number }>(`select count(*)::int as n from public.activity where user_id = $1::uuid and kind = 'email_reply_held'`, [M.id]))!.n >= 1, true, "in her Inbox");
    const dup = await deliver({ from: M.email, to: [ra], text: "Looks good to me." });
    eq(await log(dup.id), ["dropped:duplicate"], "the same text again");
    await q(`update public.rate_limits set count = 10 where key = $1`, [`kanbo:email:replies:${M.id}:${w.TW}`]);
    const many = await deliver({ from: M.email, to: [ra], text: "One more" });
    eq(await log(many.id), ["dropped:too_many"], "the 11th in a day");
    const removed = await deliver({ from: S.email, to: [ra], text: "x" });
    eq(await log(removed.id), ["dropped:not_yours"], "nobody else posts through Meg's address");
  });

  await test(`${P}email-inbound: a reply-all to a forwarded email (cc'd to the task- address) comments on its task; an outsider's is dropped`, async () => {
    await q(`delete from public.rate_limits where key like 'kanbo:email:%'`);
    const a = await taskAddr(M.id);
    const first = await deliver({ from: M.email, to: ["client@example.com"], cc: [a], subject: "Kickoff", text: "Let's start", message_id: `<kick.${label}@mail.example.com>` });
    const task = (await one<{ t: string }>(`select task_id::text as t from public.task_emails where resend_id = $1`, [first.id]))!.t;
    const hdr = { "In-Reply-To": `<kick.${label}@mail.example.com>`, References: `<kick.${label}@mail.example.com>` };
    const mine = await deliver({ from: M.email, to: ["client@example.com"], cc: [a], subject: "Re: Kickoff", text: "Agreed", headers: hdr });
    eq((await one<{ t: string; k: string }>(`select task_id::text as t, kind as k from public.task_emails where resend_id = $1`, [mine.id])), { t: task, k: "reply" }, "a comment on the first task");
    const theirs = await deliver({ from: "client@example.com", to: [M.email], cc: [a], subject: "Re: Kickoff", text: "Great", headers: hdr });
    eq(await log(theirs.id), ["dropped:known_thread"], "the client's reply-all is dropped silently");
  });

  // ---------------------------------------------------------------- conversations
  let conv = "";
  await test(`${P}email-send + email-inbound: a conversation with someone outside Kanbo`, async () => {
    await q(`delete from public.rate_limits where key like 'kanbo:email:%'`);
    const req = (u: string, body: Row) => handleSend(new Request("https://fn.test/email-send", { method: "POST", body: JSON.stringify(body), headers: { Authorization: "Bearer x" } }), sendDeps(u));
    const res = await req(M.id, { action: "send", taskId: w.TW, conversationId: null, to: ["client@example.com"], cc: [], subject: "Your quote", body: "Hello from Meg", requestId: crypto.randomUUID() });
    const b = await res.json() as Row;
    eq([res.status, b.status], [200, "sent"], "sent");
    conv = String(b.conversationId);
    const p = sent[sent.length - 1].payload;
    ok(/^"Meg via Kanbo" <conv-[0-9a-f]{32}@reply\.kanbo\.co\.uk>$/.test(String(p.from)), "From: Meg via Kanbo");
    ok(!String(p.text).includes("Mail task"), "the task's title isn't in it");
    eq((await req(G.id, { action: "send", taskId: w.TW, conversationId: null, to: ["a@example.com"], cc: [], subject: "x", body: "x", requestId: crypto.randomUUID() })).status, 403, "a guest can't");
    eq((await req(O.id, { action: "send", taskId: w.TP, conversationId: null, to: ["a@example.com"], cc: [], subject: "x", body: "x", requestId: crypto.randomUUID() })).status, 403, "nor from a Personal task");
    const ca = (await one<{ a: string }>(`select from_address as a from public.task_emails where id = $1::uuid`, [b.messageId]))!.a;
    const reply = await deliver({ from: "Client <client@example.com>", to: [ca], cc: ["colleague@example.com", M.email], subject: "Re: Your quote", text: "Thanks!\n\nOn Mon, Meg wrote:\n> Hello" });
    const r1 = (await one<{ s: string; v: boolean; b: string }>(`select status as s, verified as v, body_text as b from public.task_emails where resend_id = $1`, [reply.id]))!;
    eq([r1.s, r1.v, r1.b], ["shown", true, "Thanks!"], "shown, confirmed, without the quote");
    eq((await one<{ a: string[] }>(`select auto_participants as a from public.email_conversations where id = $1::uuid`, [conv]))!.a, ["colleague@example.com"], "a confirmed cc joins (a Kanbo account doesn't)");
    ok((await one<{ n: number }>(`select count(*)::int as n from public.activity where user_id = $1::uuid and kind = 'email' and meta ->> 'conversation_id' = $2`, [M.id, conv]))!.n >= 1, "Meg hears about it");
    const kinds: [Mail, string][] = [
      [{ from: "stranger@example.org", to: [ca], text: "Hi", attachments: [{ id: "s1", filename: "a.pdf", size: 10, download_url: "https://files/s1" }] }, "held:stranger"],
      [{ from: "client@example.com", to: [ca], text: "x", auth: { dkim: "fail", dmarc: "fail" } }, "held:failed_checks"],
      [{ from: "client@example.com", to: [ca], text: "Newsletter", headers: { "List-Id": "<news.example.com>" } }, "held:looks_automated"],
      [{ from: "client@example.com", to: [ca], text: "unsure", auth: FORGED }, "shown:"],
      [{ from: O.email, to: [ca], text: "Owner here" }, "shown:"],
      [{ from: X.email, to: [ca], text: "Outsider with an account" }, "held:no_access"],
    ];
    const got: string[] = [];
    for (const [m] of kinds) {
      const r = await deliver(m);
      const row = await one<{ s: string; h: string | null }>(`select status as s, held_reason as h from public.task_emails where resend_id = $1`, [r.id]);
      got.push(row ? `${row.s}:${row.h ?? ""}` : (await log(r.id)).join(","));
    }
    eq(got, kinds.map((k) => k[1]), "each sender");
    eq((await one<{ u: string }>(`select sender_user_id::text as u from public.task_emails where conversation_id = $1::uuid and from_address = $2`, [conv, O.email.toLowerCase()]))!.u, O.id, "a teammate who can see the task is shown as them");
    eq((await one<{ a: string[] }>(`select auto_participants as a from public.email_conversations where id = $1::uuid`, [conv]))!.a, ["colleague@example.com"], "unconfirmed mail adds nobody");
  });

  await test(`${P}held mail: accepted, then its files are fetched and copied`, async () => {
    const h = (await one<{ id: string }>(`select id::text as id from public.task_emails where conversation_id = $1::uuid and held_reason = 'stranger'`, [conv]))!.id;
    const acc = (await asPerson<{ r: Row }>(pg, M.id, `select public.email_decide_held($1::uuid, true) as r`, [h]))[0].r;
    eq(acc.attachmentsPending, true, "files wait");
    const res = await handleSend(new Request("https://fn.test/email-send", { method: "POST", body: JSON.stringify({ action: "fetch_attachments", messageId: h }) }), sendDeps(M.id));
    eq(res.status, 202, "accepted");
    await Promise.all(jobs); jobs = [];
    const row = (await one<{ ids: string[]; p: boolean }>(`select attachment_ids::text[] as ids, attachments_pending as p from public.task_emails where id = $1::uuid`, [h]))!;
    eq([row.ids.length, row.p], [1, false], "copied");
    const a = (await one<{ u: string; m: string }>(`select user_id::text as u, mime as m from public.attachments where id = $1::uuid`, [row.ids[0]]))!;
    eq([a.u, a.m], [M.id, "application/pdf"], "uploaded as the conversation's starter, our content type");
    eq((await handleSend(new Request("https://fn.test/email-send", { method: "POST", body: JSON.stringify({ action: "fetch_attachments", messageId: h }) }), sendDeps(M.id))).status, 404, "only once");
  });

  // ---------------------------------------------------------------- idempotency, switch, spam
  await test(`${P}email-inbound: the same delivery twice makes one task; to two of our addresses, a row each; auto-replies dropped`, async () => {
    await q(`delete from public.rate_limits where key like 'kanbo:email:%'`);
    const a = await taskAddr(M.id);
    const id = `rx_${label}_twice`;
    await deliver({ from: M.email, to: [a], subject: "Once only", text: "x" }, id);
    await deliver({ from: M.email, to: [a], subject: "Once only", text: "x" }, id);
    eq((await one<{ n: number }>(`select count(*)::int as n from public.tasks where user_id = $1::uuid and title = 'Once only'`, [M.id]))!.n, 1, "one task");
    const both = await deliver({ from: M.email, to: [a, (await replyAddr(M.id, w.TW))!], subject: "Both", text: "To both" });
    eq((await log(both.id)).sort(), ["done:comment", "done:task"], "both addresses");
    const ooo = await deliver({ from: M.email, to: [a], subject: "Automatic reply: away", text: "Away", headers: { "Auto-Submitted": "auto-replied" } });
    eq(await log(ooo.id), ["dropped:auto_reply"], "an auto-reply");
  });

  await test(`${P}email-inbound: switched off, mail is only logged; spam to addresses that don't exist doesn't use up the hour's cap [C12][C17]`, async () => {
    const a = await taskAddr(M.id);
    await q(`update public.email_config set enabled = false`);
    const off = await deliver({ from: M.email, to: [a], subject: "While off", text: "x" });
    await q(`update public.email_config set enabled = true`);
    eq(await log(off.id), ["dropped:off"], "logged dropped/off");
    eq((await one<{ n: number }>(`select count(*)::int as n from public.tasks where title = 'While off'`))!.n, 0, "no task");
    await q(`delete from public.rate_limits where key like 'kanbo:email:%'`);
    await deliver({ from: "spam@example.org", to: [`task-${"0".repeat(32)}@${D}`, `re-${"1".repeat(32)}@${D}`, `nobody@${D}`], text: "spam" });
    eq((await q(`select 1 from public.rate_limits where key = 'kanbo:email:inbound'`)).length, 0, "unresolved addresses don't count");
    await q(`insert into public.rate_limits (key, last_at, count) values ('kanbo:email:inbound', now(), 2000) on conflict (key) do update set count = 2000, last_at = now()`);
    const capped = await deliver({ from: M.email, to: [a], text: "later" });
    eq([capped.status, await log(capped.id)], [503, []], "over the hour's cap: 503, not claimed, so Resend retries");
    await q(`delete from public.rate_limits where key like 'kanbo:email:%'`);
  });
}
