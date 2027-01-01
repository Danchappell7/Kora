/* What was last read, kept on the phone: there at once, there without a signal, and never taken for what's there now. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CrmRecord } from "../../../supabase/functions/_shared/crm/types";
import { CrmError, notInCopy, type Boot, type CrmBackend, type LiveEvent } from "./backend";
import { copyPageTurned, copyShown, questionOf, QUICK_MS, SLOW_MS, withCopy } from "./copy";
import { KEEP_MS, MOST_ROWS, SAVE_MS, tidyCopies, type Shelf } from "./copyShelf";
import { createDemoBackend } from "./demoBackend";
import { CrmEngine, type Notify } from "./engine";
import { cantReach } from "./remoteRows";

const WS = "ws-foundrise", ME = `ada|${WS}`, MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;

function memory() {
  const all = new Map<string, unknown>(), written: string[] = [], same = <V,>(v: V): V => (v === undefined ? v : structuredClone(v));
  const shelf: Shelf = {
    read: async (keys) => keys.map((k) => same(all.get(k))),
    write: async (rows, gone = []) => { for (const k of gone) all.delete(k); for (const [k, v] of rows) { all.set(k, same(v)); written.push(k); } },
    clear: async (p) => { for (const k of [...all.keys()]) if (k.startsWith(p)) all.delete(k); },
    keys: async () => [...all.keys()],
  };
  return { shelf, all, written };
}
/** Kanbo, and the line to it: fine, silent (nothing ever comes back) or lost (every question fails). */
function server() {
  const demo = createDemoBackend({ quiet: true }), asked: string[] = [], waiting: (() => void)[] = [];
  const net = { line: "fine" as "fine" | "silent" | "lost", takes: 0, demo, asked, count: (name: string) => asked.filter((a) => a === name).length,
    /** the line is back, and what was asked meanwhile is answered */
    back() { net.line = "fine"; for (const go of waiting.splice(0)) go(); }, backend: null! as CrmBackend };
  net.backend = new Proxy(demo, { get: (t, name) => {
    const v = Reflect.get(t, name) as unknown;
    if (typeof v !== "function" || name === "subscribe" || typeof name !== "string") return v;
    return async (...a: unknown[]) => {
      asked.push(name);
      if (net.line === "lost") throw cantReach();
      if (net.line === "silent") await new Promise<void>((r) => { waiting.push(r); });
      if (net.takes) await new Promise((r) => setTimeout(r, net.takes));
      return (Reflect.get(t, name) as (...x: unknown[]) => Promise<unknown>).apply(t, a);
    };
  } });
  return net;
}
const later = (ms: number) => vi.advanceTimersByTimeAsync(ms);
let online = true;
const line = (on: boolean) => { online = on; window.dispatchEvent(new Event(on ? "online" : "offline")); };

let phone: ReturnType<typeof memory>, kanbo: ReturnType<typeof server>;
const open: (() => void)[] = [];
/** The CRM opened on this phone: again, or for the first time. */
function start(opts: { still?: () => boolean; who?: string } = {}) {
  const crm = withCopy(kanbo.backend, opts.who ?? ME, phone.shelf, opts.still), again = vi.fn(), heard: LiveEvent[] = [];
  const subscribe = crm.subscribe as (ws: string, cb: (e: LiveEvent) => void, o: { onReconnect(): void }) => () => void;
  const stop = subscribe(WS, (e) => heard.push(e), { onReconnect: again });
  open.push(stop);
  return { crm, again, heard, stop };
}
const companies = (b: Boot) => b.objects.find((o) => o.slug === "companies")!.id;
/** Yesterday's visit: opened, companies looked at, one company's notes read. */
async function visit() {
  const { crm, stop } = start(), boot = await crm.boot(WS), rows = await crm.records(companies(boot)), one = rows.find((r) => r.name === "Castleford Homes")!;
  const notes = await crm.notes({ recordId: one.id });
  await later(SAVE_MS + 2000);
  stop();
  kanbo.asked.length = 0;
  return { boot, rows, one, notes };
}
const names = (rows: CrmRecord[]) => rows.map((r) => r.name).sort();

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(2026, 11, 30, 14, 5) });
  online = true; vi.spyOn(navigator, "onLine", "get").mockImplementation(() => online);
  phone = memory(); kanbo = server();
});
afterEach(() => { for (const stop of open.splice(0)) stop(); vi.restoreAllMocks(); vi.useRealTimers(); });

describe("keeping", () => {
  it("passes every answer on as it is, and writes it down a moment later", async () => {
    const { crm } = start(), boot = await crm.boot(WS), id = companies(boot), rows = await crm.records(id);
    expect(boot).toEqual(await kanbo.demo.boot(WS)); expect(rows).toEqual(await kanbo.demo.records(id));
    expect(phone.all.size).toBe(0);
    await later(SAVE_MS + 2000);
    expect([...phone.all.keys()].every((k) => k.startsWith(`${ME}|`))).toBe(true);
    expect(phone.all.has(`${ME}|a|boot|`)).toBe(true); expect(phone.all.get(`${ME}|t|r:${id}`)).toEqual({ at: new Date(2026, 11, 30, 14, 5).getTime() });
    expect(copyShown()).toBeNull();
  });
  it("writes down at once when the app is put away: the phone may close it any time after that", async () => {
    const { crm } = start(); await crm.boot(WS); await later(0);
    const seen = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange")); await later(0);
    expect(phone.all.has(`${ME}|a|boot|`)).toBe(true);
    seen.mockRestore();
  });
  it("writes only the part of a table that's different the next time", async () => {
    const { one } = await visit();
    await kanbo.demo.saveRecords(one.objectId, [{ id: one.id, values: { [(await kanbo.demo.boot(WS)).attributes.find((a) => a.objectId === one.objectId && a.slug === "description")!.id]: "New words" } }]);
    phone.written.length = 0;
    const { crm } = start(); await crm.boot(WS); await crm.records(one.objectId); await later(SAVE_MS + 2000);
    expect(phone.written.filter((k) => k.includes("|t|r:"))).toEqual([`${ME}|t|r:${one.objectId}|${one.id[0]}`, `${ME}|t|r:${one.objectId}`]); // (its time last)
  });
  it("writes nothing any more once they've signed out", async () => {
    let still = true;
    const { crm } = start({ still: () => still }); await crm.boot(WS);
    still = false; await later(SAVE_MS + 2000);
    expect(phone.all.size).toBe(0);
  });
  it("lets a table go that's too big for a phone, and still gives it", async () => {
    const { crm } = start(), boot = await crm.boot(WS), id = companies(boot), [row] = await kanbo.demo.records(id);
    const many = Array.from({ length: MOST_ROWS + 1 }, (_, i) => ({ ...row!, id: `${i}` }));
    vi.spyOn(kanbo.demo, "records").mockResolvedValue(many);
    expect(await crm.records(id)).toHaveLength(MOST_ROWS + 1);
    await later(SAVE_MS + 2000);
    expect([...phone.all.keys()].some((k) => k.includes("|t|"))).toBe(false);
  });
  it("a phone that can't keep anything stands in nobody's way", async () => {
    phone.shelf.read = () => new Promise(() => {}); phone.shelf.write = () => Promise.reject(new Error("full"));
    const { crm } = start(), opening = crm.boot(WS);
    await later(2100);
    expect((await opening).workspaceId).toBe(WS);
    kanbo.line = "lost";
    const notes = crm.notes({}).catch((e: CrmError) => e.code); await later(2100);
    expect(await notes).toBe("OFFLINE");
  });
});

describe("without a signal", () => {
  it("what was read is there as it was, with its time, and nobody is asked", async () => {
    const was = await visit();
    vi.setSystemTime(new Date(2026, 11, 31, 9, 0)); online = false;
    const { crm } = start(), boot = await crm.boot(WS);
    expect(boot).toEqual(was.boot);
    expect(names(await crm.records(was.one.objectId))).toEqual(names(was.rows));
    expect(await crm.notes({ recordId: was.one.id })).toEqual(was.notes);
    expect(await crm.recordsById([was.one.id])).toEqual([was.one]);
    expect(copyShown()).toBe(new Date(2026, 11, 30, 14, 5).getTime());
    expect(kanbo.asked).toEqual([]);
  });
  it("what was never opened, a search and every change say at once that they need a connection", async () => {
    const { one } = await visit(); online = false;
    const { crm } = start(); await crm.boot(WS);
    for (const ask of [() => crm.notes({ recordId: "somebody-else" }), () => crm.search("castle"), () => crm.deleteRecords([one.id]), () => crm.saveComment({ recordId: one.id, body: "Hello", mentions: [] })])
      await expect(ask()).rejects.toMatchObject({ code: "OFFLINE", message: "You're offline. Check your connection and try again." });
    expect(kanbo.asked).toEqual([]);
  });
  it("on a phone that has never opened it, it says that it can't be reached", async () => {
    online = false;
    await expect(start().crm.boot(WS)).rejects.toMatchObject({ code: "OFFLINE" });
    expect(copyShown()).toBeNull();
  });
  it("some of what's asked for may not be in it: those aren't gone, nobody knows", async () => {
    const { one } = await visit(); online = false;
    const { crm } = start(); await crm.boot(WS);
    const rows = await crm.recordsById([one.id, "unseen"]);
    expect(rows).toHaveLength(1); expect(notInCopy.get(rows)).toEqual(["unseen"]);
  });
  it("back with a signal, Kanbo is asked at once, everything on the screen is read afresh and the line goes", async () => {
    const { one } = await visit(); line(false);
    const { crm, again } = start(); await crm.boot(WS); await crm.records(one.objectId);
    expect(copyShown()).not.toBeNull();
    line(true); await later(1);
    expect(kanbo.asked).toEqual(["boot"]); expect(again).toHaveBeenCalledTimes(1); expect(copyShown()).toBeNull();
    await crm.records(one.objectId);
    expect(kanbo.count("records")).toBe(1);
  });
  it("a phone that's wrong about having no connection is found out by the first answer", async () => {
    const { crm } = start(); await crm.boot(WS);
    const slow = kanbo.demo.hold("search"), found = crm.search("castle");
    line(false); slow.release(); await found;
    await crm.notes({});
    expect(kanbo.count("notes")).toBe(1);
  });
});

describe("on a slow line", () => {
  it("opens with what was kept, and reads it afresh behind it, once", async () => {
    const { one } = await visit(); kanbo.line = "silent";
    const { crm, again } = start(), opening = crm.boot(WS);
    await later(QUICK_MS + 1);
    await opening;
    expect(names(await crm.records(one.objectId))).toContain("Castleford Homes"); // (at once: the opening isn't over)
    expect(copyShown()).toBeNull(); // (it's only a moment: nothing to say)
    expect(kanbo.asked).toEqual(["boot"]);
    again.mockImplementation(() => { void crm.boot(WS); void crm.records(one.objectId); });
    kanbo.back(); await later(1);
    expect(again).toHaveBeenCalledTimes(1);
    expect(kanbo.asked).toEqual(["boot", "records"]); // (Kanbo has just said how it's set up: that isn't asked again)
  });
  it("a quick answer is simply the answer", async () => {
    await visit(); kanbo.takes = 100;
    const { crm, again } = start(), opening = crm.boot(WS);
    await later(101); await opening; await later(5000);
    expect(again).not.toHaveBeenCalled(); expect(copyShown()).toBeNull();
  });
  it("when nothing comes at all it says from when it is, tries again by itself, and stops saying it when Kanbo answers", async () => {
    const { boot } = await visit(); kanbo.line = "silent";
    const { crm, again } = start(), opening = crm.boot(WS);
    await later(QUICK_MS); expect(await opening).toEqual(boot);
    await later(SLOW_MS); expect(copyShown()).toBe(new Date(2026, 11, 30, 14, 5).getTime());
    await later(3 * MINUTE);
    const tried = kanbo.count("boot"); expect(tried).toBeGreaterThan(3); expect(tried).toBeLessThan(12);
    kanbo.back(); await later(1);
    expect(copyShown()).toBeNull(); expect(again).toHaveBeenCalled();
    await later(10 * MINUTE); expect(kanbo.count("boot")).toBe(tried); // (and that's the end of trying)
  });
  it("notes get longer before the kept ones go up: they're what's asked for, not the way in", async () => {
    const { one, notes } = await visit();
    const { crm, again } = start(); await crm.boot(WS);
    kanbo.line = "silent";
    let up: unknown = null; void crm.notes({ recordId: one.id }).then((n) => { up = n; });
    await later(SLOW_MS - 100); expect(up).toBeNull();
    await later(200); expect(up).toEqual(notes); expect(copyShown()).not.toBeNull();
    kanbo.back(); await later(1);
    expect(again).toHaveBeenCalled(); expect(copyShown()).toBeNull();
  });
  it("on a line that's always slow, they get twice as long as an answer usually takes", async () => {
    const { one } = await visit(); kanbo.takes = 2500;
    const { crm, again } = start(), opening = crm.boot(WS); await later(3000); await opening; again.mockClear();
    kanbo.takes = 4500;
    void crm.notes({ recordId: one.id }); await later(4600);
    expect(again).not.toHaveBeenCalled(); expect(copyShown()).toBeNull();
  });
  it("a big table that keeps coming, page after page, isn't given up", async () => {
    const { one, rows } = await visit(), { crm } = start(); await crm.boot(WS); await crm.records(one.objectId); // (it's on the screen)
    vi.spyOn(kanbo.demo, "records").mockImplementation(async (_, onPage) => { for (const r of rows.slice(0, 6)) { await new Promise((x) => setTimeout(x, 2000)); onPage?.([r]); } return rows; });
    const pages: number[] = []; let done = false;
    void crm.records(one.objectId, (p) => pages.push(p.length)).then(() => { done = true; });
    await later(11_900); expect(done).toBe(false); expect(copyShown()).toBeNull();
    await later(200); expect(done).toBe(true); expect(pages).toHaveLength(6);
  });
  it("just after something was saved, the old copy doesn't go up in place of what was saved", async () => {
    const { one } = await visit(), { crm } = start(); await crm.boot(WS); await crm.notes({ recordId: one.id });
    await crm.saveComment({ recordId: one.id, body: "Hello", mentions: [] });
    kanbo.line = "silent"; let up = false; void crm.notes({ recordId: one.id }).then(() => { up = true; });
    await later(14_000); expect(up).toBe(false);
    await later(2000); expect(up).toBe(true);
  });
  it("an answer that gets lost is made up for from what was kept; without any, it's an error like always", async () => {
    const { one, notes } = await visit(), { crm } = start(); await crm.boot(WS);
    kanbo.line = "lost";
    expect(await crm.notes({ recordId: one.id })).toEqual(notes);
    await expect(crm.notes({ recordId: "somebody-else" })).rejects.toMatchObject({ code: "OFFLINE" });
    expect(copyShown()).not.toBeNull();
  });
  it("Kanbo being unwell at the opening counts as no answer too", async () => {
    const { boot } = await visit(); kanbo.demo.failNext("boot");
    expect(await start().crm.boot(WS)).toEqual(boot);
    expect(copyShown()).not.toBeNull();
  });
});

describe("what isn't true any more goes", () => {
  it("saved here: what Kanbo gives back is in the copy", async () => {
    const { one, boot } = await visit(), { crm, stop } = start(), about = boot.attributes.find((a) => a.objectId === one.objectId && a.slug === "description")!;
    await crm.boot(WS); await crm.saveRecords(one.objectId, [{ id: one.id, values: { [about.id]: "Builds houses" } }]);
    await later(SAVE_MS + 2000); stop(); online = false;
    const next = start().crm; await next.boot(WS);
    expect((await next.records(one.objectId)).find((r) => r.id === one.id)!.values[about.id]).toBe("Builds houses");
    expect((await next.recordsById([one.id]))[0]!.values[about.id]).toBe("Builds houses");
    expect((await next.records(one.objectId))[0]).not.toHaveProperty("keptAt");
  });
  it("deleted here or by somebody else: it isn't in the copy", async () => {
    const { one, rows } = await visit(), other = rows.find((r) => r.id !== one.id)!, { crm, stop, heard } = start();
    await crm.boot(WS); await crm.deleteRecords([one.id]);
    kanbo.demo.emitLive({ type: "records", objectId: one.objectId, upserted: [], deleted: [other.id] });
    await later(1); expect(heard.length).toBeGreaterThan(0);
    await later(SAVE_MS + 2000); stop(); online = false;
    const next = start().crm; await next.boot(WS);
    expect(names(await next.records(one.objectId))).toEqual(names(rows.filter((r) => r !== one && r !== other)));
    await expect(next.recordsById([one.id])).rejects.toMatchObject({ code: "OFFLINE" });
  });
  it("changed by somebody else: the copy follows, and an older word never goes over a newer one", async () => {
    const { one } = await visit(), { crm, stop } = start(); await crm.boot(WS); await crm.records(one.objectId);
    const newer = { ...one, name: "Castleford Group", updatedAt: "2099-01-01T00:00:00Z" };
    kanbo.demo.emitLive({ type: "records", objectId: one.objectId, upserted: [newer], deleted: [] });
    kanbo.demo.emitLive({ type: "records", objectId: one.objectId, upserted: [one], deleted: [] });
    await later(SAVE_MS + 2000); stop(); online = false;
    const next = start().crm; await next.boot(WS);
    expect(names(await next.records(one.objectId))).toContain("Castleford Group");
  });
  it("deleted, or made, while the table it's in is being read: the copy has it as it is now, not as the answer began", async () => {
    const { boot, one } = await visit(), { crm, stop } = start(), id = companies(boot), real = kanbo.demo.records.bind(kanbo.demo); let go = () => {}; await crm.boot(WS);
    vi.spyOn(kanbo.demo, "records").mockImplementation(async (o) => { const rows = structuredClone(await real(o)); await new Promise<void>((r) => { go = r; }); return rows; });
    const reading = crm.records(id); reading.catch(() => {}); await later(50);
    await crm.deleteRecords([one.id]); const { saved: [made] } = await crm.saveRecords(id, [{ values: { [boot.attributes.find((a) => a.objectId === id && a.slug === "name")!.id]: "Gantry Works" } }]);
    await later(50); go(); await later(SAVE_MS + 2000); stop(); vi.mocked(kanbo.demo.records).mockRestore();
    line(false); const kept = (await (async () => { const b = start(); await b.crm.boot(WS); return b.crm.records(id); })()).map((r) => r.id);
    expect([kept.includes(one.id), kept.includes(made!.id)]).toEqual([false, true]);
  });
  it("no longer theirs to open: nothing of it stays, and an open page hears it", async () => {
    await visit();
    kanbo.line = "silent";
    const { crm, again } = start(), opening = crm.boot(WS); await later(QUICK_MS); await opening;
    vi.spyOn(kanbo.demo, "boot").mockRejectedValue(new CrmError("CRM_FORBIDDEN", "You don't have access to do that. Ask a workspace admin."));
    kanbo.back(); await later(1);
    expect(again).toHaveBeenCalledTimes(1); expect(phone.all.size).toBe(0);
    await expect(crm.boot(WS)).rejects.toMatchObject({ code: "CRM_FORBIDDEN" });
    online = false;
    await expect(start().crm.boot(WS)).rejects.toMatchObject({ code: "OFFLINE" });
  });
  it("one question that isn't theirs to ask wipes nothing", async () => {
    await visit(); const { crm } = start(); await crm.boot(WS);
    kanbo.demo.failNext("notes", new CrmError("CRM_FORBIDDEN", "You don't have access to do that. Ask a workspace admin."));
    await expect(crm.notes({})).rejects.toMatchObject({ code: "CRM_FORBIDDEN" });
    expect(phone.all.size).toBeGreaterThan(0);
  });
  it("an object that isn't open to them any more takes its rows with it, and the notes that may be about them", async () => {
    const { boot, one } = await visit(), { crm, stop } = start();
    vi.spyOn(kanbo.demo, "boot").mockResolvedValue({ ...boot, objects: boot.objects.filter((o) => o.id !== one.objectId) });
    await crm.boot(WS); await later(SAVE_MS + 2000); stop(); online = false;
    const next = start().crm; expect((await next.boot(WS)).objects.some((o) => o.id === one.objectId)).toBe(false);
    for (const ask of [next.records(one.objectId), next.notes({ recordId: one.id }), next.recordsById([one.id])]) await expect(ask).rejects.toMatchObject({ code: "OFFLINE" });
  });
  it("something deleted that's asked for again isn't kept either", async () => {
    const { one } = await visit(), { crm, stop } = start(); await crm.boot(WS);
    kanbo.demo.failNext("notes", new CrmError("CRM_NOT_FOUND", "That isn't there any more. Someone may have deleted it."));
    await expect(crm.notes({ recordId: one.id })).rejects.toMatchObject({ code: "CRM_NOT_FOUND" });
    await later(SAVE_MS + 2000); stop(); online = false;
    const next = start().crm; await next.boot(WS);
    await expect(next.notes({ recordId: one.id })).rejects.toMatchObject({ code: "OFFLINE" });
  });
  it("a month old, nobody is shown it: they may have left since", async () => {
    await visit(); vi.setSystemTime(Date.now() + KEEP_MS + DAY); online = false;
    await expect(start().crm.boot(WS)).rejects.toMatchObject({ code: "OFFLINE" });
  });
  it("one kept by an older app, without something this one reads, isn't used", async () => {
    await visit(); const kept = phone.all.get(`${ME}|a|boot|`) as { v: Partial<Boot> }; delete kept.v.sequences; online = false;
    await expect(start().crm.boot(WS)).rejects.toMatchObject({ code: "OFFLINE" });
  });
  it("somebody else on the same phone sees none of it", async () => {
    await visit(); online = false;
    await expect(start({ who: `bo|${WS}` }).crm.boot(WS)).rejects.toMatchObject({ code: "OFFLINE" });
  });
  it("tidying: only the workspaces they're in stay, and only while somebody opens them", async () => {
    await visit();
    for (const who of ["ada|ws-left", `bo|${WS}`]) { await phone.shelf.write([[`${who}|i`, { answers: { "boot|": Date.now() }, gone: [] }], [`${who}|a|boot|`, 1]]); }
    await tidyCopies(phone.shelf, "ada", [WS]);
    expect([...new Set([...phone.all.keys()].map((k) => k.split("|").slice(0, 2).join("|")))]).toEqual([ME]);
    vi.setSystemTime(Date.now() + KEEP_MS + DAY); await tidyCopies(phone.shelf, "ada", [WS]);
    expect(phone.all.size).toBe(0);
  });
});

describe("what the page says", () => {
  it("goes by the oldest thing on it, and forgets the last page's notes", async () => {
    const { one } = await visit(), noon = new Date(2026, 11, 31, 12, 0).getTime();
    vi.setSystemTime(noon); const first = start(); await first.crm.boot(WS); await first.crm.records(one.objectId); await later(SAVE_MS + 2000); first.stop();
    online = false; const { crm } = start(); await crm.boot(WS); await crm.records(one.objectId);
    expect(copyShown()).toBe(noon);
    await crm.notes({ recordId: one.id }); expect(copyShown()).toBe(new Date(2026, 11, 30, 14, 5).getTime());
    copyPageTurned(); expect(copyShown()).toBe(noon);
  });
  it("the week's meetings, asked for again tomorrow, are the same question", () => {
    const at = (d: number, h: number) => new Date(2026, 11, d, h).getTime(), ask = (now: number, to: number) => questionOf("interactions", [{ kinds: ["meeting"], after: new Date(now).toISOString(), before: new Date(to).toISOString() }], now);
    expect(ask(at(30, 9), at(37, 0))).toBe(ask(at(31, 15), at(38, 0)));
    expect(ask(at(30, 9), at(37, 0))).not.toBe(ask(at(30, 9), at(38, 0)));
    // (the next page of a history goes on from a time that's over: that one means exactly itself)
    const page = (t: number) => questionOf("interactions", [{ before: new Date(t).toISOString() }], at(31, 15));
    expect(page(at(2, 9))).not.toBe(page(at(2, 10)));
  });
});

it("with the real store: opens without a signal, and what changed meanwhile comes in by itself", async () => {
  const { one, boot } = await visit(), about = boot.attributes.find((a) => a.objectId === one.objectId && a.slug === "description")!;
  await kanbo.demo.saveRecords(one.objectId, [{ id: one.id, values: { [about.id]: "Written while the phone was away" } }]);
  line(false);
  const say: string[] = [], notify = { error: (m: string) => say.push(m), success: () => {}, note: () => {}, action: () => {} } as unknown as Notify;
  const engine = new CrmEngine(WS, withCopy(kanbo.backend, ME, phone.shelf), notify); engine.start(); open.push(() => engine.stop());
  await later(1); expect(engine.status().state).toBe("ready");
  const off = engine.onRows(`o:${one.objectId}`, () => {}); await later(1);
  expect(engine.rows(`o:${one.objectId}`).state).toBe("ready"); expect(engine.peek(one.id)?.values[about.id]).toBe(one.values[about.id]);
  engine.want(["00000000-0000-4000-8000-000000000000"]); await later(1);
  expect(engine.recordState("00000000-0000-4000-8000-000000000000")).toMatchObject({ state: "error" });
  const pulled = async () => { const going = engine.refresh(); await later(50); return going; }; expect(await pulled()).toBe(false);   // (what the phone has is no answer)
  line(true); await later(50); expect(await pulled()).toBe(true);
  expect(engine.peek(one.id)?.values[about.id]).toBe("Written while the phone was away"); expect(copyShown()).toBeNull(); expect(say).toEqual([]);
  off();
});
