// The pretend service the phones' tests sign in with (pretend.mjs), where it's asked for things with files beside the one that silences it: the scripts
// give that folder by a path from where they were started ("out/pictures/away"), and nobody notices on the phone that a file was never looked at.
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const free = () => new Promise<number>((done) => { const s = createServer().listen(0, () => { const { port } = s.address() as AddressInfo; s.close(() => done(port)); }); });
let dir: string, at: string, service: ChildProcess;
const ask = async (path: string, body?: object) => { const r = await fetch(at + path, body && { method: "POST", body: JSON.stringify(body) }); return { status: r.status, said: await r.json() }; };
const until = async (is: () => Promise<boolean>) => { for (let i = 0; i < 100; i++) { if (await is().catch(() => false)) return true; await new Promise((r) => setTimeout(r, 100)); } return false; };

describe.each([["from where it was started, as pictures-android.sh gives it", () => "out/away"], ["in full, as pictures-ios.sh does", () => join(dir, "out/away")]])("a folder that's named %s", (_, away) => {
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "pretend-")); mkdirSync(join(dir, "out")); const port = await free(); at = `http://localhost:${port}`;
    service = spawn(process.execPath, [resolve("app/ci/pretend.mjs"), String(port), "out/log.txt", away()], { cwd: dir, stdio: "ignore" });
    expect(await until(async () => (await ask("/auth/v1/settings")).status === 200)).toBe(true);
  }, 20_000);
  afterEach(() => { service.kill(); rmSync(dir, { recursive: true, force: true }); });
  const put = (name: string, words = "") => writeFileSync(join(dir, "out", name), words);

  it("asks about the Terms and the AI once \"asks\" is there, and keeps both answers", async () => {
    const mine = async () => ((await ask("/rest/v1/user_agreements")).said as { what: string; version: string }[]).map((a) => `${a.what} ${a.version}`), ai = async () => (await ask("/functions/v1/crm?action=ping")).status;
    expect([await mine(), await ai()]).toEqual([["terms 9999-12-31"], 404]);
    put("asks"); expect([await mine(), await ai()]).toEqual([[], 200]);
    await ask("/rest/v1/rpc/agree_to", { p_what: "terms", p_version: "2026-12-31" }); expect(await mine()).toEqual(["terms 2026-12-31"]);
    expect(readFileSync(join(dir, "out/log.txt"), "utf8")).toContain("Ada agreed to the terms, 2026-12-31");
  });
  it("gives every team the CRM, and lets nobody new in, as it did before it was asked; only the teams in \"paid\" have it while that's there", async () => {
    const mine = async () => (await ask("/rest/v1/rpc/my_crm", {})).said as { paid: boolean; teams: { id: string; open: boolean; asked: string | null }[] }, [{ id }] = (await ask("/rest/v1/workspaces")).said as { id: string }[];
    expect(await mine()).toEqual({ paid: false, teams: [{ id, open: true, until: null, asked: null }] });
    for (const [fn, said] of [["door_open", false], ["door_knock", false], ["my_door", { new: false, asked: false }]] as const) expect((await ask(`/rest/v1/rpc/${fn}`, {})).said).toEqual(said);
    put("paid"); expect(await mine()).toMatchObject({ paid: true, teams: [{ open: false }] });
    const { asked } = (await ask("/rest/v1/rpc/crm_ask", { p_ws: id, p_words: "For our suppliers" })).said as { asked: string }; expect((await mine()).teams[0].asked).toBe(asked);
    put("paid", "Northwind Studio"); expect(await mine()).toMatchObject({ paid: true, teams: [{ open: true }] });
  });
  it("wants a newer app while \"lowest\" is there, and has many tasks after \"many\"", async () => {
    expect((await ask("/app-version.json")).status).toBe(404);
    put("lowest", "99"); expect((await ask("/app-version.json")).said).toEqual({ ios: "99", android: "99" });
    put("many", "50"); expect(await until(async () => ((await ask("/rest/v1/tasks")).said as unknown[]).length === 50)).toBe(true);
  }, 20_000);
});
