// @vitest-environment node
/* The real backend against the real migration: 0062 and everything before it, in a Postgres inside this test (PGlite).
   Runs where PGlite is (see supabase/tests/pglite/README.md) and is skipped where it isn't. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Id, Values } from "../../../supabase/functions/_shared/crm/types";
import { describeCrmBackend } from "./backendSuite";
import type { LiveEvent } from "./backend";
import { CrmEngine } from "./engine";
import { havePglite, localDb, type LocalDb } from "./localPostgres";
import { onto } from "./several";
import { createSupabaseBackend } from "./supabaseBackend";

const ready = await havePglite();

describe.skipIf(!ready)("the database of 0062", () => {
  let db: LocalDb, owner: Id;
  beforeAll(async () => { vi.stubGlobal("fetch", async () => new Response("{}", { status: 404 })); db = await localDb(); owner = await db.person("Olive"); }, 120_000);
  afterAll(async () => { vi.unstubAllGlobals(); await db?.close(); });

  const open = async (who = owner, ws?: Id) => {
    const id = ws ?? await db.workspace(owner), backend = createSupabaseBackend(db.client(who)), boot = await backend.boot(id);
    const object = (slug: string) => boot.objects.find((o) => o.slug === slug)!, attr = (o: string, a: string) => boot.attributes.find((x) => x.objectId === object(o).id && x.slug === a)!;
    const company = async (name: string, values: Values = {}) => (await backend.saveRecords(object("companies").id, [{ values: { [attr("companies", "name").id]: name, ...values } }])).saved[0]!;
    return { b: backend, ws: id, boot, object, attr, company };
  };

  describe("reading a lot", () => {
    it("brings 5,000 records in pages, each once, the first page first, and tells the screen as they land", async () => {
      const { b, ws, object, attr } = await open(), o = object("companies").id;
      await db.sql(`insert into public.crm_records (workspace_id, object_id, name, values) select '${ws}', '${o}', 'Company ' || n, jsonb_build_object('${attr("companies", "name").id}', 'Company ' || n) from generate_series(1, 5000) n`);
      const sizes: number[] = [], seen = new Set<Id>();
      const all = await b.records(o, (rows) => { sizes.push(rows.length); rows.forEach((r) => seen.add(r.id)); });
      expect(all).toHaveLength(5000);
      expect(seen.size).toBe(5000);
      expect(sizes[0]).toBe(1000);
      expect(Math.max(...sizes)).toBeLessThanOrEqual(1000);
      expect(sizes.reduce((a, n) => a + n, 0)).toBe(5000); // nothing is fetched twice
    });
    it("a record with more than a thousand of a thing has them all, the latest among them", async () => {
      const { b, ws, object, attr } = await open(), o = object("companies").id;
      const { saved: [r] } = await b.saveRecords(o, [{ values: { [attr("companies", "name").id]: "Heavy" } }]), at = "now() - (1050 - n) * interval '1 minute'", of = "from generate_series(1, 1050) n";
      await db.sql(`insert into public.crm_comments (workspace_id, record_id, body, created_at) select '${ws}', '${r!.id}', 'Comment ' || n, ${at} ${of}`);
      await db.sql(`insert into public.crm_files (workspace_id, record_id, name, path, created_at) select '${ws}', '${r!.id}', 'File ' || n, '${ws}/${r!.id}/' || gen_random_uuid() || '-' || n, ${at} ${of}`);
      await db.sql(`insert into public.crm_calls (workspace_id, title, record_ids, at) select '${ws}', 'Call ' || n, array['${r!.id}'::uuid], ${at} ${of}`);
      const comments = await b.comments(r!.id), files = await b.files(r!.id), calls = await b.calls({ recordId: r!.id });
      expect([comments.length, comments[0]!.body, comments[1049]!.body]).toEqual([1050, "Comment 1", "Comment 1050"]);
      expect([files.length, files[0]!.name, files[1049]!.name]).toEqual([1050, "File 1050", "File 1"]);
      expect([calls.length, calls[0]!.title, calls[1049]!.title]).toEqual([1050, "Call 1050", "Call 1"]);
    });
    it("every note, finished task, comment, file and moment comes for a backup, in a few requests, and only what this person may see", async () => {
      const mate = await db.person("Mo"), id = await db.workspace(owner, { [mate]: "member" }), { b, ws, object, attr, company } = await open(owner, id), theirs = await open(mate, id), N = 2300;
      const co = await company("Acorn"), deals = object("deals"), [deal] = (await b.saveRecords(deals.id, [{ values: { [attr("deals", "name").id]: "Quiet", [attr("deals", "stage").id]: "lead", [attr("deals", "owner").id]: owner } }])).saved;
      await b.saveTask({ title: "Task 0", recordIds: [co.id] });
      await db.sql(`insert into public.tasks (user_id, assignee_id, workspace_id, project_id, title, status, completed_at) select user_id, assignee_id, workspace_id, project_id, 'Task ' || n, 'done', now() from public.tasks, generate_series(1, ${N - 1}) n where workspace_id = '${ws}'`, true);
      const on = `case when n % 2 = 0 then '${co.id}' else '${deal!.id}' end::uuid`;
      await db.sql(`insert into public.crm_notes (workspace_id, record_id, title, created_by) select '${ws}', ${on}, 'Note ' || n, '${owner}' from generate_series(1, ${N}) n`, true);
      await db.sql(`insert into public.crm_comments (workspace_id, record_id, body, created_by) select '${ws}', ${on}, 'Comment ' || n, '${owner}' from generate_series(1, ${N}) n`, true);
      await db.sql(`insert into public.crm_files (workspace_id, record_id, name, url, created_by) select '${ws}', ${on}, 'File ' || n, 'https://files.example/' || n, '${owner}' from generate_series(1, ${N}) n`, true);
      // (700 at one moment: more than a page of them)
      await db.sql(`with i as (insert into public.crm_interactions (workspace_id, kind, at, title, user_id, share) select '${ws}', 'meeting', timestamptz '2026-01-01' + case when n <= 700 then 0 else n end * interval '1 minute', 'Met ' || n, '${owner}', 'full' from generate_series(1, ${N}) n returning id)
        insert into public.crm_interaction_records (interaction_id, record_id) select id, '${co.id}' from i`, true);
      const from = db.log.length, sizes: number[] = [];
      for (const what of ["tasks", "notes", "comments", "files", "interactions"] as const) {
        const rows = await b.everything(what, (more) => { sizes.push(more); });
        expect(new Set(rows.map((x) => x.id)).size, what).toBe(N);
        expect(rows, what).toHaveLength(N);
      }
      expect(sizes.reduce((a, n) => a + n, 0)).toBe(5 * N);
      expect(db.log.length - from).toBeLessThan(40);
      // a teammate who can't open deals gets what's about the company, and not the rest
      await b.saveObject({ id: deals.id, access: { workspace: 0, members: {} } });
      for (const what of ["notes", "comments", "files"] as const) expect((await theirs.b.everything(what)).map((x) => x.recordId), what).toEqual(Array(N / 2).fill(co.id));
    });
  });

  it("puts one person's change on top of another's exactly as the screen does", async () => {
    // every way of three things being there now, having been there, and being chosen
    const some = ["{}", "{a}", "{b}", "{a,b}", "{b,a}", "{a,c}", "{c,a}", "{a,b,c}", "{c,b,a}", "{b,c}"], list = (x: string) => x.slice(1, -1).split(",").filter(Boolean);
    const said = await db.sql<{ n: string; f: string; t: string; v: string[] | null }>(`select n, f, t, public.crm_onto(to_jsonb(n::text[]), to_jsonb(f::text[]), to_jsonb(t::text[])) as v
      from unnest('{${some.map((s) => `"${s}"`).join(",")}}'::text[]) n, unnest('{${some.map((s) => `"${s}"`).join(",")}}'::text[]) f, unnest('{${some.map((s) => `"${s}"`).join(",")}}'::text[]) t`);
    expect(said).toHaveLength(1000);
    for (const { n, f, t, v } of said) expect([n, f, t, v ?? []]).toEqual([n, f, t, onto(list(n), list(f), list(t)) ?? []]);
  });

  describe("when an answer gets lost", () => {
    it("a new record is made once, and is what's returned", async () => {
      const { b, object, attr } = await open(), o = object("companies").id, n = attr("companies", "name").id, d = attr("companies", "domains").id;
      db.loseAnswer("rpc crm_save_records");
      const { saved } = await b.saveRecords(o, [{ values: { [n]: "Only one", [d]: ["only-one.example"] } }]);
      expect(saved).toMatchObject([{ name: "Only one", values: { [d]: ["only-one.example"] } }]);
      expect((await b.records(o)).map((r) => r.id)).toEqual([saved[0]!.id]);
    });
    it("a new record or entry is still made once when both answers are lost and someone presses Try again", async () => {
      const { b, ws, boot, object, attr } = await open(), o = object("companies").id, again: (() => void)[] = [];
      const engine = new CrmEngine(ws, b, { error: () => {}, success: () => {}, action: (_m, _l, run) => { again.push(run); } }, boot);
      engine.start();
      db.loseAnswer("rpc crm_save_records", 2);
      await engine.act.saveRecords(o, [{ values: { [attr("companies", "name").id]: "Acorn" } }]).catch(() => {});
      again[0]!();
      await engine.flush();
      const [acorn, ...others] = await b.records(o);
      expect(acorn).toMatchObject({ name: "Acorn" });
      expect(others).toEqual([]);
      const list = await b.saveList({ name: "Targets", objectId: o });
      db.loseAnswer("rpc crm_save_entries", 2);
      await engine.act.saveEntries(list.id, [{ recordId: acorn!.id }]).catch(() => {});
      again[1]!();
      await engine.flush();
      expect(again).toHaveLength(2); // neither retry failed
      expect(await b.entries(list.id)).toHaveLength(1);
      engine.stop();
    });
    it("an edit is safe to send again, and a lost connection says so", async () => {
      const { b, company, attr } = await open(), c = await company("Edited"), d = attr("companies", "description").id;
      db.loseAnswer("rpc crm_save_records");
      expect((await b.saveRecords(c.objectId, [{ id: c.id, values: { [d]: "Kept" } }])).saved[0]!.values[d]).toBe("Kept");
      db.loseAnswer("rpc crm_save_records", 2);
      await expect(b.saveRecords(c.objectId, [{ id: c.id, values: { [d]: "Unsure" } }])).rejects.toMatchObject({ code: "OFFLINE" });
    });
  });

  describe("who may do what", () => {
    it("holds for a member and a guest, in plain words", async () => {
      const mo = await db.person("Mo"), gus = await db.person("Gus"), ws = await db.workspace(owner, { [mo]: "member", [gus]: "guest" });
      const boss = await open(owner, ws), deals = boss.object("deals");
      const { saved: [deal] } = await boss.b.saveRecords(deals.id, [{ values: { [boss.attr("deals", "name").id]: "Secret", [boss.attr("deals", "stage").id]: "lead", [boss.attr("deals", "owner").id]: owner } }]);
      await expect(createSupabaseBackend(db.client(gus)).boot(ws)).rejects.toMatchObject({ code: "CRM_FORBIDDEN" });

      await boss.b.saveObject({ id: deals.id, access: { workspace: 1, members: {} } });
      const m = await open(mo, ws);
      expect(await m.b.recordsById([deal!.id])).toHaveLength(1);
      await expect(m.b.saveRecords(deals.id, [{ id: deal!.id, values: { [boss.attr("deals", "value").id]: 1 } }])).rejects.toMatchObject({ code: "CRM_FORBIDDEN" });
      await expect(m.b.saveSettings({ currency: "EUR" })).rejects.toMatchObject({ code: "CRM_FORBIDDEN" });

      // who was forgotten is only for someone who may write to People: anyone else learns nothing
      const people = boss.object("people").id, mail = "left@forgotten.example";
      const { saved: [left] } = await boss.b.saveRecords(people, [{ values: { [boss.attr("people", "name").id]: { first: "Left", last: "", full: "Left" }, [boss.attr("people", "email_addresses").id]: [mail] } }]);
      await db.sql(`select public.crm_forget('${ws}', '${left!.id}', 'Left', '${owner}')`);
      expect(await m.b.forgottenAmong([mail])).toEqual([mail]);
      await boss.b.saveObject({ id: people, access: { workspace: 1, members: {} } });
      expect(await m.b.forgottenAmong([mail])).toEqual([]);
      await expect(m.b.forgottenAmong(Array.from({ length: 501 }, (_, i) => `${i}@x.example`))).rejects.toMatchObject({ code: "CRM_LIMIT" });
      await expect(createSupabaseBackend(db.client(gus)).forgottenAmong([mail])).rejects.toBeTruthy();

      expect(await m.b.seesRuns()).toBe(true);
      await boss.b.saveObject({ id: deals.id, access: { workspace: 0, members: {} } });
      expect([await m.b.seesRuns(), await boss.b.seesRuns()]).toEqual([false, true]);      // a workflow's runs can hold anything it read
      expect((await m.b.boot(ws)).objects.some((o) => o.id === deals.id)).toBe(false);
      expect(await m.b.recordsById([deal!.id])).toEqual([]);
      expect(await m.b.search("Secret")).toEqual([]);

      const v = await boss.b.saveView({ objectId: boss.object("companies").id, name: "Shared", kind: "table" });
      await boss.b.saveObject({ id: boss.object("companies").id, access: { workspace: 1, members: {} } });
      await expect(m.b.deleteView(v.id)).rejects.toMatchObject({ code: "CRM_FORBIDDEN" });
    });
  });

  describe("mailboxes", () => {
    it("a teammate gets what the screens show of one, never its signatures, addresses, error or how far back it goes; one lent to them, the signature it's sent with", async () => {
      const mo = await db.person("Mo"), nia = await db.person("Nia"), ws = await db.workspace(owner, { [mo]: "member", [nia]: "admin" });
      const signed = JSON.stringify([{ id: "usual", name: "Usual", html: "<p>Olive</p>" }, { id: "private", name: "Home", html: "<p>Home address</p>" }]);
      const [{ id }] = await db.sql<{ id: Id }>(`insert into public.crm_mailboxes (workspace_id, user_id, address, share, signature, signatures, default_signature, send_as, block_list, older_to, error, senders, last_sync_at, progress)
        values ('${ws}', '${owner}', 'olive@studio.example', 'subject', 'Olive', '${signed}', 'usual', '[{"address": "olive@home.example", "name": "Olive"}]', '{secret@friend.example}', '2024-01-01', 'Google said 550: mailbox olive@home.example', '{${mo}}', now(), 40) returning id`) as [{ id: Id }];
      const box = async (who: Id) => (await open(who, ws)).boot.mailboxes.find((m) => m.id === id)!;
      const all = { address: "olive@studio.example", userId: owner, share: "subject", shareWith: [], enabled: true, progress: 40, senders: [mo], lastSyncAt: expect.any(String) };
      expect(await box(owner)).toMatchObject({ ...all, signature: "Olive", signatures: JSON.parse(signed), defaultSignature: "usual", sendAs: [{ address: "olive@home.example", name: "Olive" }], olderTo: "2024-01-01", error: expect.stringContaining("550") });
      const lent = await box(mo), other = await box(nia);
      expect(lent).toMatchObject({ ...all, signature: "Olive", signatures: [{ id: "usual", name: "Usual", html: "<p>Olive</p>" }], defaultSignature: "usual", error: null });
      expect(other).toMatchObject({ ...all, signature: "", error: null });
      for (const x of [lent, other]) expect(JSON.stringify(x)).not.toMatch(/home\.example|Home address|Google said|2024-01|friend/);
      expect(JSON.stringify(other)).not.toContain("<p>Olive");
      // nor by asking for it
      for (const c of ["signature", "signatures", "default_signature", "send_as", "older_to", "error", "block_list"]) for (const who of [owner, mo, nia])
        expect((await db.client(who).from("crm_mailboxes").select(c).eq("id", id)).error, c).toMatchObject({ code: "42501" });
    });
  });

  describe("files", () => {
    it("one a teammate adds, renames or takes away shows on the record that's open; a picture in a note, or one on something they can't open, doesn't ask for them", async () => {
      const mo = await db.person("Mo"), ws = await db.workspace(owner, { [mo]: "member" }), a = await open(owner, ws), z = await open(mo, ws), c = await a.company("Papers");
      expect(await z.b.files(c.id)).toEqual([]);
      const heard: LiveEvent[] = [], off = z.b.subscribe(ws, (e) => { if (e.type === "record_side" && e.what === "files") heard.push(e); });
      await vi.waitFor(() => expect(db.log.filter((x) => x === "select crm_entries").length).toBeGreaterThan(0));
      const told = async (n: number) => { await vi.waitFor(() => expect(heard).toHaveLength(n), 3000); expect(heard[n - 1]).toMatchObject({ recordIds: [c.id] }); };
      const f = await a.b.uploadFile(c.id, new File(["x"], "Plan.pdf", { type: "application/pdf" })); await told(1);
      expect((await z.b.files(c.id)).map((x) => x.name)).toEqual(["Plan.pdf"]);
      await a.b.renameFile(f.id, "The plan.pdf"); await told(2);
      const note = await a.b.saveNote({ recordId: c.id, title: "Drawn", body: { type: "doc", content: [] } as never });
      await a.b.uploadFile(c.id, new File(["x"], "Sketch.png", { type: "image/png" }), note.id);
      await a.b.deleteFile(f.id); await told(3);
      off();
    });
    it("go in the workspace's own place, open with a link, and leave with the row", async () => {
      const { b, ws, company } = await open(), c = await company("Papers");
      const f = await b.uploadFile(c.id, new File(["x"], "Budget Übersicht 2026.pdf", { type: "application/pdf" }));
      expect(f).toMatchObject({ name: "Budget Übersicht 2026.pdf", mime: "application/pdf", recordId: c.id });
      expect(f.path.startsWith(`${ws}/${c.id}/`)).toBe(true);
      expect(await b.fileUrl(f)).toContain(f.path);
      await b.deleteFile(f.id);
      await vi.waitFor(async () => expect(await db.sql(`select 1 from storage.objects where name = '${f.path}'`)).toEqual([]));
      await expect(b.uploadFile("00000000-0000-4000-a000-000000000000", new File(["x"], "a.txt"))).rejects.toMatchObject({ code: "CRM_FORBIDDEN" });
    });
  });

  describe("the store on top of it", () => {
    const store = async (who: Id, ws: Id) => {
      const o = await open(who, ws), toasts: string[] = [];
      const engine = new CrmEngine(ws, o.b, { error: (m) => { toasts.push(m); }, success: () => {}, action: (m) => { toasts.push(m); } }, o.boot);
      engine.start();
      const key = `o:${o.object("companies").id}`;
      engine.onRows(key, () => {});
      await vi.waitFor(() => expect(engine.rows(key).state).toBe("ready"));
      return { ...o, engine, key, toasts, value: (id: Id, a: string) => engine.peek(id)?.values[o.attr("companies", a).id] ?? null };
    };

    it("two people see each other's edits, new records and deletions", async () => {
      const mo = await db.person("Mo"), ws = await db.workspace(owner, { [mo]: "member" });
      const a = await store(owner, ws), z = await store(mo, ws), d = a.attr("companies", "description").id;
      const [made] = await a.engine.act.saveRecords(a.object("companies").id, [{ values: { [a.attr("companies", "name").id]: "Seen by both" } }]);
      await vi.waitFor(() => expect(z.engine.peek(made!.id)?.name).toBe("Seen by both"), 3000);
      await z.engine.act.setValue({ record: z.engine.peek(made!.id)!, entry: null }, d, "Mo was here");
      await vi.waitFor(() => expect(a.value(made!.id, "description")).toBe("Mo was here"), 3000);
      expect(a.engine.rows(a.key).rows.filter((r) => r.record.name === "Seen by both")).toHaveLength(1);
      await a.engine.act.deleteRecords([made!.id]);
      await a.engine.flush();
      await vi.waitFor(() => expect(z.engine.peek(made!.id)).toBeUndefined(), 3000);
      a.engine.stop(); z.engine.stop();
    });

    it("an object taken away while it's open leaves the other person's screen, and comes back when it's given back", async () => {
      const mo = await db.person("Mo"), ws = await db.workspace(owner, { [mo]: "member" });
      const a = await store(owner, ws), z = await store(mo, ws), o = a.object("companies");
      const [made] = await a.engine.act.saveRecords(o.id, [{ values: { [a.attr("companies", "name").id]: "Not for Mo" } }]);
      await vi.waitFor(() => expect(z.engine.peek(made!.id)?.name).toBe("Not for Mo"), 3000);
      await a.b.saveObject({ id: o.id, access: { workspace: 0, members: {} } });
      await vi.waitFor(() => expect(z.engine.peek(made!.id)).toBeUndefined(), 5000);
      expect(z.engine.crm().objects.some((x) => x.id === o.id)).toBe(false);
      await a.b.saveObject({ id: o.id, access: { workspace: 1, members: {} } });
      await vi.waitFor(() => expect(z.engine.crm().objects.some((x) => x.id === o.id)).toBe(true), 5000);
      a.engine.stop(); z.engine.stop();
    });

    it("made a guest while it's open: told at once, not at the next click", async () => {
      const mo = await db.person("Mo"), ws = await db.workspace(owner, { [mo]: "member" }), z = await store(mo, ws);
      await db.sql(`update public.workspace_members set role = 'guest' where workspace_id = '${ws}' and user_id = '${mo}'`);
      await vi.waitFor(() => expect(z.engine.status().state).toBe("error"), 5000);
      z.engine.stop();
    });

    it("a second tab keeps its unread count, and everyone sees a task change", async () => {
      const mo = await db.person("Mo"), ws = await db.workspace(owner, { [mo]: "member" });
      const a = await store(owner, ws), one = await store(mo, ws), two = await store(mo, ws), c = await a.company("Tasked");
      for (const n of [1, 2]) await db.sql(`insert into public.crm_notices (workspace_id, user_id, kind, title, body, link) values ('${ws}', '${mo}', 'workflow', 'Notice ${n}', '', '/crm')`);
      await vi.waitFor(() => { expect(one.engine.crm().unread).toBe(2); expect(two.engine.crm().unread).toBe(2); }, 5000);
      const [first] = await one.b.notices({});
      await one.b.markNoticesRead([first!.id]);
      await vi.waitFor(() => expect(two.engine.crm().unread).toBe(1), 5000);
      await one.b.deleteNotices((await one.b.notices({})).map((n) => n.id));
      await vi.waitFor(() => expect(two.engine.crm().unread).toBe(0), 5000);

      const t = await a.b.saveTask({ title: "Ring them", recordIds: [c.id] });
      two.engine.nextTaskOf(c.id);
      await vi.waitFor(() => expect(two.engine.nextTaskOf(c.id)?.title).toBe("Ring them"), 5000);
      await a.b.saveTask({ id: t.id, title: "Ring them twice" });
      await vi.waitFor(() => expect(two.engine.nextTaskOf(c.id)?.title).toBe("Ring them twice"), 5000);
      a.engine.stop(); one.engine.stop(); two.engine.stop();
    });

    it("someone switches workspace while the old one is still busy: what they write next stays in the new one", async () => {
      // (one backend for both, the worst case: the app gives each workspace its own)
      const a = await store(owner, await db.workspace(owner)), next = await db.workspace(owner);
      const slow = a.engine.act.model(async () => { await new Promise((r) => setTimeout(r, 400)); });
      a.engine.stop();
      await a.b.boot(next);
      await slow;
      expect((await a.b.saveNote({ title: "Private to the next one" })).workspaceId).toBe(next);
      const task = await a.b.saveTask({ title: "Private too" });
      expect(await db.sql(`select workspace_id::text as ws from public.projects where id::text = '${task.projectId}'`)).toEqual([{ ws: next }]);
      expect((await a.b.saveSettings({ currency: "USD" })).workspaceId).toBe(next);
      expect(await db.sql(`select currency from public.crm_settings where workspace_id = '${a.ws}'`)).toEqual([{ currency: "GBP" }]);
    });

    it("someone taken out while it's open is told so, rather than shown an empty CRM", async () => {
      const mo = await db.person("Mo"), ws = await db.workspace(owner, { [mo]: "member" }), m = await store(mo, ws);
      await db.sql(`delete from public.workspace_members where workspace_id = '${ws}' and user_id = '${mo}'`);
      await vi.waitFor(() => expect(m.engine.status()).toMatchObject({ state: "error", error: { code: "CRM_FORBIDDEN" } }), 5000); // told, without waiting for a gap
      m.engine.stop();
    });

    it("a refused save goes back to what it was, and says which field", async () => {
      const ws = await db.workspace(owner), a = await store(owner, ws), c = await a.company("Tidy"), d = a.attr("companies", "domains").id;
      await vi.waitFor(() => expect(a.engine.peek(c.id)).toBeDefined(), 3000);
      await a.engine.act.setValue({ record: a.engine.peek(c.id)!, entry: null }, d, ["not a domain"]).catch(() => {});
      expect(a.value(c.id, "domains")).toBeNull();
      expect(a.toasts[0]).toMatch(/^Domains: /);
      a.engine.stop();
    });

    it("catches up on what it missed while the connection was down", async () => {
      const ws = await db.workspace(owner), a = await store(owner, ws), c = await a.company("Drifted"), d = a.attr("companies", "description").id;
      await vi.waitFor(() => expect(a.engine.peek(c.id)).toBeDefined(), 3000);
      await new Promise((r) => setTimeout(r, 50));
      db.connection("CHANNEL_ERROR");
      // nobody hears about this one
      await db.sql(`update public.crm_records set values = values || jsonb_build_object('${d}', 'Changed elsewhere'), updated_at = clock_timestamp() where id = '${c.id}'`, true);
      await new Promise((r) => setTimeout(r, 100));
      expect(a.value(c.id, "description")).toBeNull();
      db.connection("SUBSCRIBED");
      await vi.waitFor(() => expect(a.value(c.id, "description")).toBe("Changed elsewhere"), 3000);
      a.engine.stop();
    });
  });

  describeCrmBackend("Supabase, against the migrations", async () => {
    const mate = await db.person("Theo"), ws = await db.workspace(owner, { [mate]: "member" });
    return {
      backend: createSupabaseBackend(db.client(owner)), workspaceId: ws, mate,
      told: (user) => db.sql(`select kind, title, body, link from public.crm_notices where user_id = '${user}' and workspace_id = '${ws}' order by created_at`),
      seenBy: async (user, read) => { const theirs = createSupabaseBackend(db.client(user)); await theirs.boot(ws); return read(theirs); },
      email: async (q) => {
        const [i] = await db.sql<{ id: Id }>(`insert into public.crm_interactions (workspace_id, kind, direction, at, title, user_id, share, external_id, thread_id, participants)
          values ('${ws}', 'email', 'in', now() - interval '1 hour', '${q.title}', '${q.userId}', '${q.share}', gen_random_uuid()::text, gen_random_uuid()::text, '[{"email": "${q.from}", "name": "", "role": "from"}]') returning id`);
        for (const r of q.recordIds) await db.sql(`insert into public.crm_interaction_records (interaction_id, record_id) values ('${i!.id}', '${r}')`);
        return i!.id;
      },
      asks: async (i, who) => { await db.sql(`insert into public.crm_notices (workspace_id, user_id, kind, title, actor, action) values ('${ws}', '${owner}', 'email_request', 'Asked', '${who}', '{"kind": "email_access", "state": "open", "interactionId": "${i}", "userId": "${who}"}')`); },
      forget: async (p) => { await db.sql(`select public.crm_forget('${ws}', '${p.id}', '${p.name}', '${owner}')`); },
    };
  });
});
