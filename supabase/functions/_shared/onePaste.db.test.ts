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

it.skipIf(!existsSync(pglitePath()))("new people (Step 31): all true, twice, and undone with its own paste; before Step 30 it stops and says so", async () => {
  const paste = readFileSync(new URL("../../deploy/0068-0068_one_paste.sql", import.meta.url), "utf8"), undo = readFileSync(new URL("../../rollback/0068_new_people_undo.sql", import.meta.url), "utf8");
  const early = await freshDatabase(migrationFiles().filter((f) => f.slice(0, 4) <= "0050" || /^006[12]/.test(f)));
  await early.exec("begin"); await expect(early.exec(paste)).rejects.toThrow(/^Do Step 30 first\. Nothing has changed\.$/); await early.exec("rollback");
  expect((await early.query("select 1 from public.schema_migrations where version = '0068' union all select 1 from pg_class where relname like 'door%'")).rows).toEqual([]);
  await early.close();
  for (const has of [/^006[124567]/, /./]) {
    const pg = await freshDatabase(migrationFiles().filter((f) => !f.startsWith("0068") && (f.slice(0, 4) <= "0050" || has.test(f))));
    for (let i = 0; i < 2; i++) {
      await pg.exec("begin"); const all = await pg.exec(paste) as { rows: Record<string, unknown>[] }[]; await pg.exec("commit");
      expect(all[all.length - 1].rows).toEqual([{ "0068": true, "not true": "none" }]);
    }
    await pg.exec(undo);
    expect((await pg.query("select 1 from public.schema_migrations where version = '0068'")).rows).toEqual([]);
    await pg.close();
  }
}, 120_000);
