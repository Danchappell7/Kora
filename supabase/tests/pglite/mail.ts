// ============================================================
// KANBO — 0061 Mail in Kanbo against the real migrations (PGlite).
// The table that holds mailbox tokens: only the server reaches it;
// one row per address; runs twice; the undo takes it all away.
// ============================================================
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { applyFile, asPerson, makeUser, migrationSql, type Pg } from "./harness.ts";
import type { Checks } from "./projectAccess.ts";

type Row = Record<string, unknown>;

export async function mailSuite(pg: Pg, t: Checks): Promise<void> {
  const { test, eq } = t;
  const one = async <T = Row>(sql: string, p: unknown[] = []) => (await pg.query<T>(sql, p)).rows[0];
  const err = async (pr: Promise<unknown>): Promise<string> => { try { await pr; return "ok"; } catch (e) { return String((e as Error).message); } };
  const verify = (() => {
    const src = migrationSql("0061_mail.sql");
    const m = src.slice(src.lastIndexOf("-- VERIFY")).match(/\n(-- select\n(?:--[^\n]*\n)*?--[^\n]*;)\n?/);
    if (!m) throw new Error("no VERIFY block in 0061");
    return m[1].split("\n").map((l) => l.replace(/^-- ?/, "")).join("\n");
  })();
  const allTrue = async (what: string) => {
    const r = await one<Row>(verify);
    eq(Object.entries(r ?? {}).filter(([, v]) => v !== true).map(([k]) => k), [], what);
  };
  const has = !!(await one<{ ok: boolean }>(`select to_regclass('public.mail_accounts') is not null as ok`))!.ok;
  if (!has) {
    try { await applyFile(pg, "0061_mail.sql"); } catch (e) { throw new Error(`0061 didn't apply: ${(e as Error).message}`); }
  }

  await test("0061: VERIFY is all true, and stays so run twice (recorded once)", async () => {
    await allTrue("VERIFY");
    await applyFile(pg, "0061_mail.sql");
    await allTrue("VERIFY again");
    eq((await one<{ n: number }>(`select count(*)::int as n from public.schema_migrations where version = '0061'`))!.n, 1, "recorded once");
  });

  const me = await makeUser(pg, `mail.${Date.now() % 100000}@example.org`, "Mia");
  await test("0061: mailbox tokens are the server's alone: a signed-in person and anon can't read or write them", async () => {
    await pg.query(`insert into public.mail_accounts (user_id, provider, account_email, access_token, refresh_token) values ($1::uuid, 'google', 'Mia@Example.org', 'at', 'rt')`, [me]);
    const read = await err(asPerson(pg, me, `select access_token from public.mail_accounts`));
    eq(/permission denied/i.test(read), true, `a person reading their own tokens: ${read}`);
    const write = await err(asPerson(pg, me, `insert into public.mail_accounts (user_id, provider, account_email, access_token) values ($1::uuid, 'google', 'x@y.org', 'a')`, [me]));
    eq(/permission denied/i.test(write), true, `a person writing a row: ${write}`);
    const anon = await err(pg.transaction(async (tx) => { await tx.query(`set local role anon`); await tx.query(`select * from public.mail_accounts`); }));
    eq(/permission denied/i.test(anon), true, `anon: ${anon}`);
  });

  await test("0061: one row per address (any case, stray spaces), a real provider, a real address", async () => {
    const dup = await err(pg.query(`insert into public.mail_accounts (user_id, provider, account_email, access_token) values ($1::uuid, 'google', ' mia@example.ORG ', 'a2')`, [me]));
    eq(/duplicate key|unique/i.test(dup), true, `the same mailbox twice: ${dup}`);
    eq(await err(pg.query(`insert into public.mail_accounts (user_id, provider, account_email, access_token) values ($1::uuid, 'microsoft', 'mia@example.org', 'a3')`, [me])), "ok", "the same address at Outlook is another mailbox");
    const bad = await err(pg.query(`insert into public.mail_accounts (user_id, provider, account_email, access_token) values ($1::uuid, 'yahoo', 'z@y.org', 'a')`, [me]));
    eq(/check constraint/i.test(bad), true, `an unknown provider: ${bad}`);
    const blank = await err(pg.query(`insert into public.mail_accounts (user_id, provider, account_email, access_token) values ($1::uuid, 'google', '  ', 'a')`, [me]));
    eq(/check constraint/i.test(blank), true, `no address: ${blank}`);
  });

  await test("0061: a deleted account's mailboxes go with it", async () => {
    await pg.query(`delete from auth.users where id = $1::uuid`, [me]);
    eq((await one<{ n: number }>(`select count(*)::int as n from public.mail_accounts where user_id = $1::uuid`, [me]))!.n, 0, "rows left");
  });

  await test("0061: the undo removes the table and pending mail handshakes; putting it back is clean", async () => {
    const who = await makeUser(pg, `mail.undo.${Date.now() % 100000}@example.org`, "Uma");
    await pg.query(`insert into public.oauth_states (state, user_id, provider) values ('app.mail-undo', $1::uuid, 'mail:google'), ('cal-undo', $1::uuid, 'google')`, [who]);
    await pg.exec(readFileSync(join(process.cwd(), "supabase", "rollback", "0061_mail_undo.sql"), "utf8"));
    eq((await one<{ ok: boolean }>(`select to_regclass('public.mail_accounts') is null as ok`))!.ok, true, "table gone");
    eq((await one<{ n: number }>(`select count(*)::int as n from public.schema_migrations where version = '0061'`))!.n, 0, "not recorded");
    eq((await pg.query<{ state: string }>(`select state from public.oauth_states where user_id = $1::uuid order by state`, [who])).rows.map((r) => r.state), ["cal-undo"], "only the calendar's handshake stays");
    await applyFile(pg, "0061_mail.sql");
    await allTrue("VERIFY after putting it back");
  });
}
