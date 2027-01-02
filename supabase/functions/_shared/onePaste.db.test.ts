// @vitest-environment node
// The one paste of DEPLOYMENT.md's Step 30 (0064 to 0067), run as the SQL editor runs it: in one go, on what the live
// database has. Its last line is the row the owner sees.
import { existsSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { freshDatabase, makeUser, migrationFiles, pglitePath } from "../../tests/pglite/harness.ts";

it.skipIf(!existsSync(pglitePath()))("the four updates in one paste: all true, and again when it's pasted twice", async () => {
  const pg = await freshDatabase(migrationFiles().filter((f) => f.slice(0, 4) <= "0050" || /^006[12]/.test(f)));
  // (somebody looks after Kanbo, as on the live site: 0064 asks whether anybody would hear of a report)
  const boss = await makeUser(pg, "boss@people.example", "Boss"); await pg.query("update public.profiles set is_admin = true, approved = true where id = $1", [boss]);
  const paste = readFileSync(new URL("../../deploy/0064-0067_one_paste.sql", import.meta.url), "utf8");
  for (let i = 0; i < 2; i++) {
    await pg.exec("begin"); const all = await pg.exec(paste) as { rows: Record<string, unknown>[] }[]; await pg.exec("commit");
    expect(all[all.length - 1].rows).toEqual([{ "0064": true, "0065": true, "0066": true, "0067": true, "not true": "none" }]);
  }
  await pg.close();
}, 120_000);

it.skipIf(!existsSync(pglitePath()))("new people, and the CRM as the paid part (Step 31): all true, twice, and undone with their own pastes; before Step 30 it stops and says so", async () => {
  const paste = readFileSync(new URL("../../deploy/0068-0069_one_paste.sql", import.meta.url), "utf8"), undo = ["0069_crm_paid_undo.sql", "0068_new_people_undo.sql"].map((f) => readFileSync(new URL(`../../rollback/${f}`, import.meta.url), "utf8"));
  const early = await freshDatabase(migrationFiles().filter((f) => f.slice(0, 4) <= "0050" || /^006[12]/.test(f)));
  await early.exec("begin"); await expect(early.exec(paste)).rejects.toThrow(/^Do Step 30 first\. Nothing has changed\.$/); await early.exec("rollback");
  expect((await early.query("select 1 from public.schema_migrations where version in ('0068', '0069') union all select 1 from pg_class where relname like 'door%' or relname like 'paid%'")).rows).toEqual([]);
  await early.close();
  for (const has of [/^006[124567]/, /./]) {
    const pg = await freshDatabase(migrationFiles().filter((f) => !/^006[89]/.test(f) && (f.slice(0, 4) <= "0050" || has.test(f))));
    for (let i = 0; i < 2; i++) {
      await pg.exec("begin"); const all = await pg.exec(paste) as { rows: Record<string, unknown>[] }[]; await pg.exec("commit");
      expect(all[all.length - 1].rows).toEqual([{ "0068": true, "0069": true, "not true": "none" }]);
    }
    for (const u of undo) await pg.exec(u);
    expect((await pg.query("select 1 from public.schema_migrations where version in ('0068', '0069')")).rows).toEqual([]);
    await pg.close();
  }
}, 120_000);

// (Step 33: whatever of it somebody has done already, on what the live database has)
const live = (f: string) => f.slice(0, 4) <= "0050" || /^006[12]/.test(f);
it.skipIf(!existsSync(pglitePath())).each([["nothing of it", live], ["Step 30", (f: string) => live(f) || /^006[4-7]/.test(f)], ["Steps 30 and 31", (f: string) => live(f) || /^006[4-9]/.test(f)], ["all of it, and campaigns", (f: string) => live(f) || /^00(6[3-9]|70)/.test(f)], ["every update there is", () => true]] as [string, (f: string) => boolean][])("everything that waits in one paste (Step 33), after %s: all true, twice", async (_, has) => {
  const pg = await freshDatabase(migrationFiles().filter(has)), paste = readFileSync(new URL("../../deploy/0064-0070_one_paste.sql", import.meta.url), "utf8");
  const boss = await makeUser(pg, "boss@people.example", "Boss"); await pg.query("update public.profiles set is_admin = true, approved = true where id = $1", [boss]);
  for (let i = 0; i < 2; i++) {
    await pg.exec("begin"); const all = await pg.exec(paste) as { rows: Record<string, unknown>[] }[]; await pg.exec("commit");
    expect(all[all.length - 1].rows).toEqual([{ "0064": true, "0065": true, "0066": true, "0067": true, "0068": true, "0069": true, "0070": true, "not true": "none" }]);
  }
  await pg.close();
}, 120_000);

it.skipIf(!existsSync(pglitePath()))("the lock's word in the Inbox's count stays, whichever of 0069 and 0070 comes last, is undone or is run again", async () => {
  const pg = await freshDatabase(migrationFiles()), run = (f: string) => pg.exec(readFileSync(new URL(`../../${f}`, import.meta.url), "utf8"));
  const has = async () => (await pg.query("select p.prosrc like '%crm_is_open(n.workspace_id)%' as lock, p.prosrc like '%''booking''%' as bookings from pg_proc p where p.oid = 'public.inbox_unread_for(uuid)'::regprocedure")).rows[0];
  expect(await has()).toEqual({ lock: true, bookings: true });
  await run("rollback/0070_booking_undo.sql"); expect(await has()).toEqual({ lock: true, bookings: false });
  await run("migrations/0070_booking.sql"); expect(await has()).toEqual({ lock: true, bookings: true });
  await run("rollback/0069_crm_paid_undo.sql"); expect(await has()).toEqual({ lock: false, bookings: true });
  await run("migrations/0070_booking.sql"); await run("migrations/0069_crm_paid.sql"); expect(await has()).toEqual({ lock: true, bookings: true });
  await pg.close();
}, 120_000);
