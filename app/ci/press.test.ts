// "Approve", "Add to Today" and a reply in the CRM, as the two phones' own code has them (Notices.swift; Notices.java and Press.java). It can't be run here:
// this reads that they know the names the server sends, that they ask the addresses it answers, and the rules that would break without anybody seeing it.
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fcmRequest, type PhoneRow } from "../../supabase/functions/_shared/phonepush";
import type { PushMessage } from "../../supabase/functions/_shared/webpush";

const read = (p: string) => readFileSync(p, "utf8"), JAVA = "app/android/app/src/main/java/uk/co/kanbo/app/";
/** without what's only said about it */
const code = (p: string) => read(p).replace(/\/\*[\s\S]*?\*\/|(^|\s)\/\/.*$/gm, "");
const swift = code("app/ios/App/App/Notices.swift"), notices = code(`${JAVA}Notices.java`), press = code(`${JAVA}Press.java`), page = read("src/lib/phoneNotices.ts"), door = read("supabase/functions/_shared/device.ts");
const ID = "0a0a0a0a-0000-4000-8000-000000000001", row: PhoneRow = { id: "p", platform: "android", handle: "f", handle_kind: "fid", handle_env: "production", details: true, seen_at: "2027-01-01T09:00:00Z", badge: 1, press: true };
const sent = (m: Partial<PushMessage>) => (JSON.parse(fcmRequest(row, ID, { title: "T", body: "B", url: "/", tag: "x", ...m }, "p").body) as { message: { data: Record<string, string> } }).message.data;
const three = { approve: sent({ kind: "approval", task: ID, approval: { id: ID, asked: "f".repeat(32) } }), today: sent({ kind: "assigned", task: ID, buttons: "given" }), answer: sent({ crm: ID }) };

describe("the newer buttons, in the phones' code", () => {
  it("the page says that this app knows them, and the app does: by the names and the details that the server sends", () => {
    expect(page).toContain('const KNOWS = "+press";');
    expect(Object.values(three).map((d) => d.buttons)).toEqual(Object.keys(three));
    for (const name of Object.keys(three)) { expect(swift).toContain(`kind("${name}", [`); expect(notices).toContain(`"${name}".equals(buttons)`); }
    for (const [need, d] of [["approval", three.approve], ["asked", three.approve], ["crm", three.answer]] as const) { expect(d).toHaveProperty(need); expect(press).toMatch(new RegExp(`(getString|id)\\((said, )?"${need}"\\)`)); expect(swift).toMatch(new RegExp(`(id\\(|said\\[)"${need}"`)); }
  });
  it("what an older app was sent still has its buttons, and the kind it knows isn't given a new one", () => {
    expect(swift).toContain('kind("due", [done, hour, move], hidden: "A task is due"), kind("talk", [reply, hour]), kind("given", [hour])');
    for (const was of ['"due".equals(buttons)) notice.addAction(button(context, all, tag, "done"', '"talk".equals(buttons)) notice.addAction(button(context, all, tag, "reply"', '!buttons.isEmpty()) notice.addAction(button(context, all, tag, "hour"']) expect(notices).toContain(was);
  });
  it("they ask the addresses that the server answers, each with what was asked or the day it's pressed", () => {
    for (const [at, java] of [["/approval/\\(", '"/approval/" + approval'], ["/crm/\\(", '"/crm/" + crm'], ["/task/\\(", '"/task/" + task']]) { expect(swift).toContain(at); expect(press).toContain(java); }
    expect(door).toContain("/^\\/(approval|crm)\\/([^/]+)\\/(approve|reply)$/"); expect(door).toContain("(done|reopen|move|again|reply|today)$/");
    expect(swift).toMatch(/case "approve":\s+guard let asked = said\["asked"\] as\? String else \{ return ended\(\) \}\s+wish\.path \+= "approve"\s+wish\.body = \["asked": asked\]/);
    expect(swift).toMatch(/case "today":\s+wish\.path \+= "today"\s+wish\.body = \["date": day\(0\), "timezone": TimeZone\.current\.identifier\]/);
    expect(press).toMatch(/"today"\.equals\(what\)\) body\.put\("date", LocalDate\.now\(\)\.toString\(\)\)\.put\("timezone", ZoneId\.systemDefault\(\)\.getId\(\)\)/); expect(press).toMatch(/"approve"\.equals\(what\)\) body\.put\("asked"/);
  });
  it("Approve is only for an unlocked phone; where a phone can't be told that, it isn't there", () => {
    expect(swift).toMatch(/identifier: "approve", title: "Approve", options: \[\.authenticationRequired/);
    expect(notices).toMatch(/Build\.VERSION\.SDK_INT >= 31 && said\.get\("approval"\) != null && said\.get\("asked"\) != null\) notice\.addAction\(button\(context, all, tag, "approve", R\.string\.notices_approve, true\)\)/);
    expect(notices).toContain("setAuthenticationRequired(unlocked)");
    const first = press.slice(press.indexOf("public void onReceive"), press.indexOf("private static boolean locked")); expect(first).toMatch(/!"approve"\.equals\([^)]+\)\) \|\| !locked\(context\)/); expect(first).toContain("if (!locked(context)) take(context, press);"); expect(press).toContain("isDeviceLocked()");
  });
  it("signed out, an approval and a day's plan that still wait are gone; a reply is its writer's", () => {
    expect(swift).toContain('Waiting.keep(Waiting.all.filter { $0.path == "/task" || $0.body["body"] != nil })');   // (neither has a "body")
    expect(press).toContain('.addTag(path.endsWith("/reply") ? REPLY : ALL)'); expect(press).toMatch(/static void forget\(Context context\) \{\s+WorkManager\.getInstance\(context\)\.cancelAllWorkByTag\(ALL\)/);
  });
  it("the same words on both", () => {
    const words = read("app/android/app/src/main/res/values/strings.xml");
    for (const [name, said] of [["notices_approve", "Approve"], ["notices_add_today", "Add to Today"], ["notices_reply", "Reply"]]) { expect(words).toContain(`<string name="${name}">${said}</string>`); expect(notices).toContain(`R.string.${name},`); expect(swift).toContain(`title: "${said}"`); }
    expect(words).toContain('name="notices_locked"'); expect(press).toContain("R.string.notices_locked");
  });
});

describe("the pretend service that the phones' tests press them against", () => {
  let dir = "", at = "", service: ChildProcess | null = null;
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "press-")); const port = await new Promise<number>((done) => { const s = createServer().listen(0, () => { const { port: p } = s.address() as AddressInfo; s.close(() => done(p)); }); });
    at = `http://localhost:${port}`; service = spawn(process.execPath, ["app/ci/pretend.mjs", String(port), join(dir, "log.txt"), join(dir, "away")], { stdio: "ignore" });
    for (let i = 0; i < 100; i++) { if (await fetch(`${at}/auth/v1/settings`).then((r) => r.ok, () => false)) return; await new Promise((r) => setTimeout(r, 100)); }
  }, 20_000);
  afterAll(() => { service?.kill(); rmSync(dir, { recursive: true, force: true }); });
  it("its notices have what the server's have, and it answers each button as the server does", async () => {
    const notice = async (kind: string) => await (await fetch(`${at}/notice?buttons=${kind}&title=x`)).json() as Record<string, string>;
    for (const [kind, real] of Object.entries(three)) { const n = await notice(kind); expect(n.buttons).toBe(kind); for (const k of Object.keys(real)) if (k !== "pile") expect(n, `${kind}: ${k}`).toHaveProperty(k); }
    const ask = async (path: string, body: object) => { const r = await fetch(`${at}/functions/v1/device${path}`, { method: "POST", headers: { authorization: `Bearer kanbo_dk_${"p".repeat(43)}`, "idempotency-key": "press-1" }, body: JSON.stringify(body) }); return [r.status, ((await r.json()) as { message?: string }).message]; };
    const yes = await notice("approve"), old = await notice("changed"), crm = await notice("answer");
    expect(await ask(`/approval/${yes.approval}/approve`, { asked: yes.asked })).toEqual([200, undefined]); expect(await ask(`/crm/${crm.crm}/reply`, { body: "Yes" })).toEqual([201, undefined]);
    const [status, said] = await ask(`/approval/${old.approval}/approve`, { asked: old.asked }); expect(status).toBe(422); expect(read("supabase/functions/_shared/devicePress.ts")).toContain(JSON.stringify(said));
  });
});
