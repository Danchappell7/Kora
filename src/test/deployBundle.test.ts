// The owner's one-paste files for database updates 0051..0057 and 0051..0058 must be
// exactly what scripts/bundle-migrations.mjs makes from the migration files today: if a
// migration changes and a bundle isn't remade, this fails (remake it with
// `node scripts/bundle-migrations.mjs 0051 0057` / `... 0051 0058`).
import { describe, expect, it } from "vitest";
// @ts-ignore -- a plain Node script (no type declarations); vitest runs it as is
import { bundle, verifySelect } from "../../scripts/bundle-migrations.mjs";
import m0058 from "../../supabase/migrations/0058_project_access.sql?raw";
import upTo57 from "../../supabase/deploy/0051-0057_one_paste.sql?raw";
import upTo58 from "../../supabase/deploy/0051-0058_one_paste.sql?raw";
import crm from "../../supabase/deploy/crm_one_paste.sql?raw";
import campaigns from "../../supabase/deploy/0063-0063_one_paste.sql?raw";
import reports from "../../supabase/deploy/0064-0064_one_paste.sql?raw";
import phones from "../../supabase/deploy/0065-0065_one_paste.sql?raw";
import gettingIn from "../../supabase/deploy/0066-0066_one_paste.sql?raw";
import leaving from "../../supabase/deploy/0067-0067_one_paste.sql?raw";
import booking from "../../supabase/deploy/0070-0070_one_paste.sql?raw";
import mayWrite from "../../supabase/functions/_shared/calWrites.ts?raw";
import calendarSetup from "../../CALENDAR_SETUP.md?raw";
import newPeople from "../../supabase/deploy/0068-0069_one_paste.sql?raw";
import adminView from "../components/views/AdminView.tsx?raw";
import allFour from "../../supabase/deploy/0064-0067_one_paste.sql?raw";
import allSeven from "../../supabase/deploy/0064-0070_one_paste.sql?raw";
import renew from "../../scripts/renew-functions.sh?raw";
import clock from "../../supabase/schedules/campaigns.sql?raw";
import doc from "../../DEPLOYMENT.md?raw";
import config from "../../supabase/config.toml?raw";
import { APP_IDS } from "../../supabase/functions/_shared/appIds.ts";

const BUNDLES: Array<[string, string, string]> = [
  ["0051", "0057", upTo57],
  ["0051", "0058", upTo58],
  ["0064", "0067", allFour],
  ["0064", "0070", allSeven],
];

describe("supabase/deploy one-paste bundles", () => {
  for (const [from, to, committed] of BUNDLES) {
    it(`${from}-${to} matches its migration files`, () => {
      const made: string = bundle(from, to);
      expect(committed === made).toBe(true);
    });

    it(`${from}-${to} ends with one check that covers every file in it`, () => {
      const sql = committed;
      for (let n = Number(from); n <= Number(to); n++) {
        const v = String(n).padStart(4, "0");
        expect(sql).toContain(`-- >>>>>>>>>> ${v}_`);
        expect(sql).toContain(`as "${v}"`);
      }
      expect(sql.trimEnd().endsWith(`) m) as "not true";`)).toBe(true);
      // nothing in the paste manages its own transaction: the editor runs it as one, so a failure changes nothing
      expect(/^\s*(begin|commit|rollback)\s*;/im.test(sql)).toBe(false);
    });
  }

  it("the CRM's paste is 0062 and its every-minute job, made from today's files, in one go with one check", () => {
    expect(crm === bundle("0062", "0062", "crm")).toBe(true);
    expect(crm).toContain("-- >>>>>>>>>> 0062_crm.sql");
    expect(crm).toContain("functions/v1/crm?action=tick");
    expect(crm.trimEnd().endsWith(`) m) as "not true";`)).toBe(true);
    expect(/^\s*(begin|commit|rollback)\s*;/im.test(crm)).toBe(false);
    // the dashboard refuses a paste of about a megabyte
    expect(crm.length).toBeLessThan(900_000);
    expect(doc).toContain("pbcopy < ~/Downloads/kora-app/supabase/deploy/crm_one_paste.sql");
  });

  it("the CRM's step deploys every function whose code knows about the CRM, each checking sign-ins as it does already", () => {
    const code = import.meta.glob("../../supabase/functions/**/*.ts", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
    /** a function's own file and everything it's built from */
    const parts = (file: string, seen = new Set<string>()): Set<string> => {
      if (seen.has(file) || code[file] === undefined) return seen;
      seen.add(file);
      for (const m of code[file].matchAll(/(?:from|import)\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g)) parts(join(file, m[1]), seen);
      return seen;
    };
    const join = (from: string, to: string) => {
      const at = from.replace("../../", "").split("/").slice(0, -1);
      for (const p of to.split("/")) { if (p === "..") at.pop(); else if (p !== ".") at.push(p); }
      return `../../${at.join("/")}`;
    };
    const names = Object.keys(code).map((f) => /functions\/([a-z-]+)\/index\.ts$/.exec(f)?.[1]).filter((f): f is string => !!f);
    const knows = names.filter((f) => [...parts(`../../supabase/functions/${f}/index.ts`)].some((p) => /\bcrm_/.test(code[p])))
      .filter((f) => !/^(email|campaign|device$|calendar$)/.test(f));   // (Email in Kanbo's two, Campaigns' two and the phone's are first deployed by steps of their own, and the calendar only borrows the CRM's way of reading an event: it touches none of its tables)
    expect(knows.length).toBeGreaterThan(5);
    const step = doc.slice(doc.indexOf("\n### Step 24:")).split("\n---")[0], done = [...step.matchAll(/supabase functions deploy ([a-z-]+)( --no-verify-jwt)?/g)];
    expect(done.map((m) => m[1]).sort()).toEqual(knows.sort());
    for (const [, f, open] of done) expect([f, !open]).toEqual([f, new RegExp(`\\[functions\\.${f}\\]\\s+verify_jwt = true`).test(config)]);
    expect(step).toContain(`**Deploy ${["six", "seven", "eight", "nine", "ten"][done.length - 6]} functions**`);
  });

  // Campaigns: the database first, then its two functions, and its every-minute job last and by itself.
  // (A change to pg_cron's list makes it read every job again, and it isn't taken back when the rest of a paste fails.)
  it("Campaigns' paste is 0063 alone, made from today's file, and its every-minute job is a paste of its own", () => {
    expect(campaigns === bundle("0063", "0063"), "run: node scripts/bundle-migrations.mjs 0063 0063").toBe(true);
    expect(campaigns).toContain("-- >>>>>>>>>> 0063_campaigns.sql");
    expect(campaigns.trimEnd().endsWith(`) m) as "not true";`)).toBe(true);
    expect(/^\s*(begin|commit|rollback)\s*;/im.test(campaigns)).toBe(false);
    expect(campaigns.length).toBeLessThan(900_000);
    expect(campaigns).not.toMatch(/cron\.(un)?schedule\(/);
    expect(clock).toContain("cron.schedule('kanbo-campaigns', '* * * * *', 'select public.mkt_svc_clock_tick()')");
    expect(campaigns).toContain("functions/v1/campaigns?action=tick");
    expect(verifySelect(clock, "campaigns.sql")).toContain("as every_minute_job");
  });

  it("Campaigns' two functions are open to whoever isn't signed in, because Amazon, the job and the people who get the emails aren't", () => {
    const there = Object.keys(import.meta.glob("../../supabase/functions/campaign*/index.ts", { query: "?raw", import: "default" }));
    expect(there.map((f) => f.split("/").slice(-2)[0]).sort()).toEqual(["campaign-events", "campaigns"]);
    for (const f of ["campaigns", "campaign-events"]) expect(config, f).toMatch(new RegExp(`\\[functions\\.${f}\\]\\s+verify_jwt = false`));
  });
  // (crm and mail send people's own email: what they're built from was changed so that a line that drops halfway never sends one twice)
  it("Campaigns' step pastes the database first and the job last, and deploys its two functions open, and the two that send people's own email again", () => {
    const step = /\n### Step \d+: [^\n]*Campaigns[\s\S]*?(?=\n### Step |\n## |\n---|$)/.exec(doc)?.[0] ?? "", at = (what: string) => { const i = step.indexOf(what); expect(i, what).toBeGreaterThan(0); return i; };
    const paste = at("pbcopy < ~/Downloads/kora-app/supabase/deploy/0063-0063_one_paste.sql"), job = at("pbcopy < ~/Downloads/kora-app/supabase/schedules/campaigns.sql");
    const all = ["campaigns", "campaign-events", "crm", "mail"], done = all.map((f) => at(`supabase functions deploy ${f} --no-verify-jwt`));
    expect(paste).toBeLessThan(Math.min(...done)); expect(Math.max(...done)).toBeLessThan(job);
    for (const f of all) expect(config, f).toMatch(new RegExp(`\\[functions\\.${f}\\]\\s+verify_jwt = false`));
  });

  it("Report and Block's paste is 0064 alone, made from today's file; its step fetches and copies that, and the two functions come after it", () => {
    expect(reports === bundle("0064", "0064"), "run: node scripts/bundle-migrations.mjs 0064 0064").toBe(true);
    expect(reports).toContain("-- >>>>>>>>>> 0064_report_block.sql");
    expect(reports.trimEnd().endsWith(`) m) as "not true";`)).toBe(true);
    expect(/^\s*(begin|commit|rollback)\s*;/im.test(reports)).toBe(false);
    const step = /\n### Step \d+: Report and Block[\s\S]*?(?=\n### Step |\n## )/.exec(doc)?.[0] ?? "";
    expect(step).toContain("cd ~/Downloads/kora-app && git pull -q && pbcopy < ~/Downloads/kora-app/supabase/deploy/0064-0064_one_paste.sql");
    expect(step).toContain("pbcopy < ~/Downloads/kora-app/supabase/rollback/0064_report_block_undo.sql");
    // notify is called with the person's own sign-in, daily-reminders by the clock (supabase/config.toml says so too)
    const done = [...step.matchAll(/supabase functions deploy ([a-z-]+)( --no-verify-jwt)?/g)].map((m) => [m[1], !!m[2]]);
    expect(done).toEqual([["notify", false], ["daily-reminders", true]]);
    expect(step.indexOf("functions deploy")).toBeGreaterThan(step.indexOf("0064-0064_one_paste.sql"));
    expect(step).toContain('echo "Both are in"; unset SUPABASE_ACCESS_TOKEN');
  });

  it("the phone app's paste is 0065 alone, made from today's file; the functions come after it, each checking sign-ins as it does already", () => {
    expect(phones === bundle("0065", "0065"), "run: node scripts/bundle-migrations.mjs 0065 0065").toBe(true);
    expect(phones).toContain("-- >>>>>>>>>> 0065_phone_app.sql");
    expect(phones.trimEnd().endsWith(`) m) as "not true";`)).toBe(true);
    expect(/^\s*(begin|commit|rollback)\s*;/im.test(phones)).toBe(false);
    const step = /\n### Step \d+: What the phone app needs[\s\S]*?(?=\n### Step |\n## )/.exec(doc)?.[0] ?? "";
    expect(step).toContain("cd ~/Downloads/kora-app && git pull -q && pbcopy < ~/Downloads/kora-app/supabase/deploy/0065-0065_one_paste.sql");
    expect(step).toContain("pbcopy < ~/Downloads/kora-app/supabase/rollback/0065_phone_app_undo.sql");
    const done = [...step.matchAll(/supabase functions deploy ([a-z-]+)( --no-verify-jwt)?/g)].map((m) => [m[1], !!m[2]] as const);
    expect(done.map((d) => d[0])).toEqual(["notify", "daily-reminders", "device", "calendar", "mail", "profile-photo"]);
    for (const [f, open] of done) expect([f, open]).toEqual([f, new RegExp(`\\[functions\\.${f}\\]\\s+verify_jwt = false`).test(config)]);
    expect(step.indexOf("functions deploy")).toBeGreaterThan(step.indexOf("0065-0065_one_paste.sql"));
    expect(step).toContain('echo "All six are in"; unset SUPABASE_ACCESS_TOKEN');
  });

  it("getting in: the paste is 0066 alone, made from today's file; the functions come after it, and Apple is switched on last", () => {
    expect(gettingIn === bundle("0066", "0066"), "run: node scripts/bundle-migrations.mjs 0066 0066").toBe(true);
    expect(gettingIn).toContain("-- >>>>>>>>>> 0066_getting_in.sql");
    expect(gettingIn.trimEnd().endsWith(`) m) as "not true";`)).toBe(true);
    expect(/^\s*(begin|commit|rollback)\s*;/im.test(gettingIn)).toBe(false);
    const step = /\n### Step \d+: Sign in with Apple[\s\S]*?(?=\n### Step |\n## )/.exec(doc)?.[0] ?? "";
    expect(step).toContain("cd ~/Downloads/kora-app && git pull -q && pbcopy < ~/Downloads/kora-app/supabase/deploy/0066-0066_one_paste.sql");
    expect(step).toContain("pbcopy < ~/Downloads/kora-app/supabase/rollback/0066_getting_in_undo.sql");
    const done = [...step.matchAll(/supabase functions deploy ([a-z-]+)( --no-verify-jwt)?/g)].map((m) => [m[1], !!m[2]] as const);
    expect(done.map((d) => d[0])).toEqual(["invite-member", "api", "mcp", "slack-app", "notion", "apple", "delete-account", "daily-reminders"]);
    for (const [f, open] of done) expect([f, open]).toEqual([f, new RegExp(`\\[functions\\.${f}\\]\\s+verify_jwt = false`).test(config)]);
    const order = ["0066-0066_one_paste.sql", "functions deploy invite-member", "`APPLE_SIGNIN_KEY`", "functions deploy apple", '"website":"right"', `${APP_IDS.services},${APP_IDS.bundle}`].map((x) => step.indexOf(x));
    expect(order.every((at, i) => at > (order[i - 1] ?? 0))).toBe(true);
    // Apple is told exactly the address the function says it was called at
    expect(step).toContain("`https://htnchiljplrnjkwimgla.supabase.co/functions/v1/apple/callback`");
    expect(step).toContain(`Identifier \`${APP_IDS.services}\``);
    for (const end of ['echo "All five are in"; unset SUPABASE_ACCESS_TOKEN', 'echo "All three are in"; unset SUPABASE_ACCESS_TOKEN']) expect(step).toContain(end);
  });

  it("the four that wait in one go: every function those steps renew is in the one command, and the guide gives that and the one paste", () => {
    const step = (n: number) => new RegExp(`\\n### Step ${n}:[\\s\\S]*?(?=\\n### Step |\\n## )`).exec(doc)?.[0] ?? "";
    const listed = /^WAITING="([^"]+)"/m.exec(renew)![1].split(" "), until = step(28).split("**B. Once the Apple developer account is open**")[0];
    const named = [step(26), step(27), until, step(29)].flatMap((t) => [...t.matchAll(/supabase functions deploy ([a-z-]+)/g)].map((m) => m[1]));
    expect(named.filter((f) => !listed.includes(f))).toEqual([]); expect(new Set(listed).size).toBe(listed.length);
    expect(step(30)).toContain("cd ~/Downloads/kora-app && git pull -q && pbcopy < ~/Downloads/kora-app/supabase/deploy/0064-0067_one_paste.sql");
    expect(step(30)).toContain("cd ~/Downloads/kora-app && git pull -q && bash scripts/renew-functions.sh\n"); expect(step(30)).toContain(`**All ${listed.length} are in.**`);
  });

  it("the seven that wait in one go: the one command takes every function that Steps 30, 31 and 32 renew, and Step 33 gives that and the one paste", () => {
    const step = (n: number) => new RegExp(`\\n### Step ${n}:[\\s\\S]*?(?=\\n### Step |\\n---|\\n## )`).exec(doc)?.[0] ?? "", list = (t: string) => /renew-functions\.sh ([a-z -]+)\n/.exec(t)![1].split(" ");
    const waiting = /^WAITING="([^"]+)"/m.exec(renew)![1], all = /"\$names" = all \] && names="([^"]+)"/.exec(renew)![1].replace("$WAITING", waiting).split(" ");
    expect([...waiting.split(" "), ...list(step(31)), ...list(step(32))].filter((f) => !all.includes(f))).toEqual([]); expect(new Set(all).size).toBe(all.length);
    // (/admin asks invite-member whether the new code is in)
    expect(all[all.length - 1]).toBe("invite-member"); expect(waiting.split(" ").pop()).toBe("invite-member");
    const paste = "cd ~/Downloads/kora-app && git pull -q && pbcopy < ~/Downloads/kora-app/supabase/deploy/0064-0070_one_paste.sql", run = "cd ~/Downloads/kora-app && git pull -q && bash scripts/renew-functions.sh all\n";
    expect(step(33).indexOf(paste)).toBeGreaterThan(0); expect(step(33).indexOf(run)).toBeGreaterThan(step(33).indexOf(paste)); expect(step(33)).toContain(`**All ${all.length} are in.**`);
    expect(allSeven.length).toBeLessThan(900_000);   // (the dashboard refuses a paste of about a megabyte)
    for (const n of [30, 32]) expect(step(n)).toContain("*(Steps 30, 31 and 32 can be done in one go: Step 33.)*");
  });

  it("leaving: the paste is 0067 alone, made from today's file; the two functions come after it, both open to whoever isn't signed in", () => {
    expect(leaving === bundle("0067", "0067"), "run: node scripts/bundle-migrations.mjs 0067 0067").toBe(true);
    expect(leaving).toContain("-- >>>>>>>>>> 0067_leaving.sql");
    expect(leaving.trimEnd().endsWith(`) m) as "not true";`)).toBe(true);
    expect(/^\s*(begin|commit|rollback)\s*;/im.test(leaving)).toBe(false);
    const step = /\n### Step \d+: What stays when somebody deletes[\s\S]*?(?=\n### Step |\n## )/.exec(doc)?.[0] ?? "";
    expect(step).toContain("cd ~/Downloads/kora-app && git pull -q && pbcopy < ~/Downloads/kora-app/supabase/deploy/0067-0067_one_paste.sql");
    expect(step).toContain("pbcopy < ~/Downloads/kora-app/supabase/rollback/0067_leaving_undo.sql");
    const done = [...step.matchAll(/supabase functions deploy ([a-z-]+)( --no-verify-jwt)?/g)].map((m) => [m[1], !!m[2]] as const);
    expect(done).toEqual([["delete-account", true], ["daily-reminders", true]]);
    for (const [f] of done) expect(config, f).toMatch(new RegExp(`\\[functions\\.${f}\\]\\s+verify_jwt = false`));
    expect(step.indexOf("functions deploy")).toBeGreaterThan(step.indexOf("0067-0067_one_paste.sql"));
    expect(step).toContain('echo "Both are in"; unset SUPABASE_ACCESS_TOKEN');
    // wherever else it's deployed, it's deployed the same way: with the check on, nobody could ask it anything before signing in
    for (const m of doc.matchAll(/supabase functions deploy delete-account( --no-verify-jwt)?/g)) expect(m[1]).toBe(" --no-verify-jwt");
  });

  it("new people, and the CRM as the paid part: the paste is 0068 and 0069, made from today's files; the functions come after it, and the switch after them", () => {
    expect(newPeople === bundle("0068", "0069"), "run: node scripts/bundle-migrations.mjs 0068 0069").toBe(true);
    const parts = ["-- >>>>>>>>>> 0068_new_people.sql", "-- >>>>>>>>>> 0069_crm_paid.sql"].map((x) => newPeople.indexOf(x));
    expect(parts[0]).toBeGreaterThan(0); expect(parts[1]).toBeGreaterThan(parts[0]);
    expect(newPeople.trimEnd().endsWith(`) m) as "not true";`)).toBe(true);
    expect(/^\s*(begin|commit|rollback)\s*;/im.test(newPeople)).toBe(false);
    const step = /\n### Step 31: New people can start straight away[\s\S]*?(?=\n### Step |\n## )/.exec(doc)?.[0] ?? "";
    const paste = "cd ~/Downloads/kora-app && git pull -q && pbcopy < ~/Downloads/kora-app/supabase/deploy/0068-0069_one_paste.sql";
    expect(step).toContain(paste);
    // (the first thing it says is what the paste itself says where Step 30 isn't done; and what the brake doesn't do)
    expect(step.split("\n").filter(Boolean)[1]).toBe('**Do Step 30 first:** without it this update stops with "Do Step 30 first. Nothing has changed."'); expect(newPeople).toContain("raise exception 'Do Step 30 first. Nothing has changed.'");
    expect(step.replace(/\s+/g, " ")).toContain("Somebody with four domains of their own can still use up a day");
    // (who is asked first: what door_before_joined does, newPeople.db.test.ts)
    expect(step.replace(/\s+/g, " ")).toContain("Nobody who had an account before a new person invited them is put in that person's team, whether you've approved them or they're still waiting");
    // (undone in the other order)
    const undone = ["0069_crm_paid_undo.sql", "0068_new_people_undo.sql"].map((x) => step.indexOf(`pbcopy < ~/Downloads/kora-app/supabase/rollback/${x}`));
    expect(undone[0]).toBeGreaterThan(0); expect(undone[1]).toBeGreaterThan(undone[0]);
    // the second switch: where it is, that nothing changes until it's turned, who keeps the CRM, and what takes the lock out
    for (const said of ["Nothing changes for anybody you've approved until you turn one.", "**/admin › CRM**", "Teams that have a CRM on the day you turn it keep it", "only those with records in it, or with Campaigns, keep it", "Closing a team deletes nothing.", "**If you run the CRM's own paste again (Step 24), run this step's paste again straight after it:**"])
      expect(step.replace(/\s+/g, " "), said).toContain(said);
    expect(step).not.toMatch(/[£€]/);
    // what the guide names if the files' table ever takes no trigger is what the paste would answer; and both places where
    // somebody would think of deleting a person say that it keeps nobody out
    expect(step).toContain("**0068 every_upload**"); expect(newPeople).toContain("as every_upload,"); expect(newPeople).toContain("select '0068 ' || e.key as k");
    expect(step).toContain("To keep somebody out, suspend them: a deleted address can sign up again.");
    expect(adminView).toContain("To keep somebody out, suspend them: a deleted address can sign up again.");
    const names = /bash scripts\/renew-functions\.sh ([a-z -]+)\n/.exec(step)?.[1]?.split(" ") ?? [];
    // (/admin asks invite-member whether the new code is in, so it goes last: once it's there, so are the others)
    expect(names).toEqual(["ai-assist", "calendar", "mail", "crm", "api", "mcp", "device", "daily-reminders", "invite-member"]);
    expect(step).toContain(`**All ${names.length} are in.**`);
    const order = [paste, "renew-functions.sh", "auth/rate-limits", "press **Start straight away**", "**Only the teams I choose**. Look down"].map((x) => step.indexOf(x));
    expect(order).toEqual([...order].sort((x, y) => x - y)); expect(order[0]).toBeGreaterThan(0);
  });

  it("booking links: the paste is 0070 alone, made from today's file, and the functions come after it", () => {
    expect(booking === bundle("0070", "0070"), "run: node scripts/bundle-migrations.mjs 0070 0070").toBe(true);
    expect(booking.trimEnd().endsWith(`) m) as "not true";`)).toBe(true); expect(/^\s*(begin|commit|rollback)\s*;/im.test(booking)).toBe(false);
    const step = /\n### Step 32: Booking links[\s\S]*?(?=\n### Step |\n---|\n## )/.exec(doc)?.[0] ?? "";
    const paste = "git pull -q && pbcopy < ~/Downloads/kora-app/supabase/deploy/0070-0070_one_paste.sql", names = "renew-functions.sh calendar book daily-reminders\n";
    expect(step.indexOf(paste)).toBeGreaterThan(0); expect(step.indexOf(names)).toBeGreaterThan(step.indexOf(paste)); expect(step).toContain("**All 3 are in.**");
    expect(step).toContain("supabase/rollback/0070_booking_undo.sql");
    // (first of all: is this the version that may change calendars? The line that's looked for is the one in the file)
    const look = 'grep -c "CAL_WRITES: boolean = true" supabase/functions/_shared/calWrites.ts', about = "/functions/v1/calendar?action=about"; expect(mayWrite).toMatch(/^export const CAL_WRITES: boolean = (true|false);$/m);
    expect(step.indexOf(look)).toBeGreaterThan(0); expect(step.indexOf(look)).toBeLessThan(step.indexOf(paste)); expect(step.indexOf(about)).toBeGreaterThan(step.indexOf(names));
    const changing = calendarSetup.split("## Changing events from Kanbo")[1]; expect(changing.indexOf(look)).toBeGreaterThan(0); expect(changing.indexOf(look)).toBeLessThan(changing.indexOf("1. **Google:**")); expect(changing).toContain(about);
  });

  it("a VERIFY select ends at its semicolon, so notes written after it (as in 0058) don't break the final check", () => {
    const sel: string = verifySelect(m0058, "0058_project_access.sql");
    expect(sel.startsWith("select")).toBe(true);
    expect(sel.trimEnd().endsWith("as notion_contained")).toBe(true);
    expect(sel).not.toContain("everyone_still_off is true right after");
    expect(sel).not.toContain(";");
  });

  it("the shortest way in DEPLOYMENT.md copies the 0051-0058 file and deploys every function Steps 17, 18 and 19 name", () => {
    // a heading's section runs to the next "### Step" or "## " heading
    const section = (heading: string) => {
      const s = doc.indexOf(heading);
      expect(s, heading).toBeGreaterThan(0);
      const ends = [doc.indexOf("\n### Step ", s + 10), doc.indexOf("\n## ", s + 10)].filter((i) => i > 0);
      return doc.slice(s, ends.length ? Math.min(...ends) : undefined);
    };
    const short = section("\n### Step 17–19 in one go");
    expect(short).toContain("pbcopy < ~/Downloads/kora-app/supabase/deploy/0051-0058_one_paste.sql");
    const steps = ["17", "18", "19"].map((n) => section(`\n### Step ${n}:`));
    const deployed = (s: string) => new Set([...s.matchAll(/supabase functions deploy ([a-z-]+)/g)].map((m) => m[1]));
    const want = new Set(steps.flatMap((s) => [...deployed(s)]));
    expect([...deployed(short)].sort()).toEqual([...want].sort());
    // each function keeps the JWT setting it has in its own step
    const noJwt = (s: string, f: string) => new RegExp(`supabase functions deploy ${f} --no-verify-jwt`).test(s);
    for (const f of want) {
      for (const s of steps.filter((x) => deployed(x).has(f))) expect(noJwt(short, f), f).toBe(noJwt(s, f));
    }
  });
});
