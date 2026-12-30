import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ContactSource, ImportCounts, ImportRow, NewSource } from "../../../../supabase/functions/_shared/campaigns/types";
import { CrmError, type CrmBackend } from "../../data/backend";
import { makeTestCrm } from "../../data/testkit";
import { doneOf, imports, ImportStrip, isLive, makeImports as make, PIECE, totalOf, type Imports, type Keep, type Lock } from "./importJob";

/* A database that keeps count as 0063 does, and a connection to it that can go wrong in every way there is. */
type Fault = "lost" | "never" | "hangs" | /** it's done, and the answer says it took too long */ "late" | CrmError | null;
function database() {
  const sources = new Map<number, ContactSource & { got: ImportRow[]; undone?: boolean }>(), calls: string[] = [];
  const db = {
    sources, calls, faults: [] as Fault[], /** more rows than this take too long */ most: Infinity, /** another tab, or somebody else */ onImport: null as null | ((id: number) => void),
    backend: null as unknown as CrmBackend, setups: 0,
  };
  const wire = async <T,>(what: string, work: () => T): Promise<T> => {
    const f = db.faults.shift() ?? null;
    calls.push(what);
    if (f === "hangs") { work(); return new Promise<T>(() => {}); }
    if (f === "never") throw new CrmError("OFFLINE", "Can’t reach Kanbo.");
    if (f instanceof CrmError) throw f;
    const v = work();
    if (f === "lost") throw new CrmError("OFFLINE", "Can’t reach Kanbo.");
    if (f === "late") throw new CrmError("UNKNOWN", "That took too long. Try again in a moment.");
    return v;
  };
  const backend = {
    mktNewSource: (s: NewSource) => wire("new", () => {
      const id = sources.size + 1;
      sources.set(id, { id, kind: s.kind, means: s.means, brandId: s.brandId, audienceId: s.audienceId ?? null, name: s.name.replace(/\s+/g, " ").trim(), basis: s.basis, told: s.told.trim(), dated: s.dated, rowsTotal: s.rowsTotal, rowsDone: 0, counts: {}, offAt: null, lastAt: null, createdBy: "me", createdAt: new Date().toISOString(), got: [] });
      return id;
    }),
    mktImport: (id: number, from: number, rows: ImportRow[]) => wire(`import ${id} ${from}+${rows.length}`, () => {
      const s = sources.get(id);
      if (!s || s.offAt) throw new CrmError("CRM_NOT_FOUND", "That import isn’t here any more.");
      db.onImport?.(id);
      if (rows.length > db.most) throw new CrmError("UNKNOWN", "That took too long. Try again in a moment.");
      if (from !== s.rowsDone) return { goOnFrom: s.rowsDone };
      s.got.push(...structuredClone(rows)); s.rowsDone += rows.length;
      const n: ImportCounts = { added: rows.length, updated: 0, agreed: s.basis ? rows.length : 0, saidNo: s.means === "said_no" ? rows.length : 0, forgotten: 0, notAnAddressOrTwice: 0 };
      for (const k of Object.keys(n) as (keyof ImportCounts)[]) s.counts[k] = (s.counts[k] ?? 0) + n[k];
      return n;
    }),
    mktSetup: () => { db.setups++; return wire("setup", () => ({ sources: [...sources.values()].reverse().map(({ got: _, ...s }) => s) })); },
    mktUndoSource: (id: number) => wire(`undo ${id}`, () => { const s = sources.get(id); if (!s || s.offAt) throw new CrmError("CRM_NOT_FOUND", "That import isn’t here any more."); s.offAt = new Date().toISOString(); return s.basis ? s.got.length : 0; }),
  };
  db.backend = backend as unknown as CrmBackend;
  return db;
}
/** What this browser keeps, copied in and out as it would be. */
function browser(o: { room?: number } = {}): Keep & { map: Map<string, unknown> } {
  const map = new Map<string, unknown>();
  return {
    map,
    put: async (k, v) => { if (map.size >= (o.room ?? Infinity)) return false; map.set(k, structuredClone(v)); return true; },
    get: async <T,>(k: string) => structuredClone(map.get(k)) as T | undefined,
    all: async <T,>(p: string) => [...map].filter(([k]) => k.startsWith(p)).sort().map(([, v]) => structuredClone(v)) as T[],
    drop: async (p) => { for (const k of [...map.keys()]) if (k.startsWith(p)) map.delete(k); },
  };
}
const free: Lock = (_, work) => work();
/** One at a time, and a tab that closes lets go. */
function tabs() {
  let held: object | null = null;
  const line: (() => void)[] = [];
  const letGo = (by: object) => { if (held === by) { held = null; line.shift()?.(); } };
  return () => {
    const me = {};
    const lock: Lock = async (_, work, busy) => { if (held) { busy(); await new Promise<void>((r) => line.push(r)); } held = me; await work(); letGo(me); };
    return { lock, close: () => letGo(me) };
  };
}
const people = (n: number, at = 0): ImportRow[] => Array.from({ length: n }, (_, i) => ({ email: `p${at + i}@acme.example` }));
const source = (means: NewSource["means"], name: string, basis: NewSource["basis"] = null): NewSource => ({ kind: "file", means, brandId: 1, name, basis, told: "", dated: null, rowsTotal: null });
const crmOf = (db: ReturnType<typeof database>) => ({ backend: db.backend, workspaceId: "ws", me: { id: "me" } }) as unknown as Parameters<Imports["start"]>[0];
const emails = (rows: ImportRow[]) => rows.map((r) => r.email);
/** Lets it all happen, up to this long. */
const goes = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const until = async (is: () => boolean, ms = 600_000) => { for (let t = 0; t < ms && !is(); t += 1000) await goes(1000); expect(is()).toBe(true); };

const made: Imports[] = [];
const makeImports = (keep: Keep, lock: Lock): Imports => { const im = make(keep, lock); made.push(im); return im; };
beforeEach(() => { vi.useFakeTimers({ now: Date.parse("2026-12-29T10:00:00Z") }); });
afterEach(() => { cleanup(); for (const im of made.splice(0)) im.all().filter(isLive).forEach((j) => im.stop(j.id)); vi.useRealTimers(); });

describe("a file on its way in", () => {
  it("goes in whole and in order, the noes first, every row once", async () => {
    const db = database(), keep = browser(), im = makeImports(keep, free);
    const id = await im.start(crmOf(db), "everyone.csv", [{ source: source("said_no", "everyone.csv: people who unsubscribed"), rows: people(2500) }, { source: source("people", "everyone.csv: people who agreed", "consent"), rows: people(7001, 2500) }]);
    await until(() => im.all()[0]!.state === "done");
    const [noes, yeses] = [...db.sources.values()];
    expect([noes!.means, yeses!.means]).toEqual(["said_no", "people"]);
    expect([emails(noes!.got), emails(yeses!.got)]).toEqual([emails(people(2500)), emails(people(7001, 2500))]);
    expect([noes!.rowsTotal, yeses!.rowsTotal]).toEqual([2500, 7001]);
    expect(db.calls).toEqual(["new", "import 1 0+2000", "import 1 2000+500", "new", "import 2 0+2000", "import 2 2000+2000", "import 2 4000+2000", "import 2 6000+1001", "setup"]);
    const j = im.all().find((x) => x.id === id)!;
    expect([doneOf(j), totalOf(j), j.parts[1]!.counts.agreed]).toEqual([9501, 9501, 7001]);
    expect([...keep.map.keys()].filter((k) => k.includes("/rows/"))).toEqual([]);                          // nobody's address stays in the browser once it's done
  });

  it("doesn't put a piece in twice when its answer was lost, and doesn't pass one over", async () => {
    const db = database(), im = makeImports(browser(), free);
    db.faults = [null, "lost", "never", null, "lost"];
    await im.start(crmOf(db), "a.csv", [{ source: source("people", "a.csv", "consent"), rows: people(9000) }]);
    await until(() => im.all()[0]!.state === "done");
    expect(emails(db.sources.get(1)!.got)).toEqual(emails(people(9000)));
    expect(im.all()[0]!.parts[0]!.counts.added).toBe(9000);                                                 // the lost answers' counts too
  });

  it("says when there's no connection, and goes on by itself the moment there is one", async () => {
    const db = database(), im = makeImports(browser(), free);
    db.faults = [null, null, "never", "never"];
    await im.start(crmOf(db), "a.csv", [{ source: source("people", "a.csv", "consent"), rows: people(5000) }]);
    await goes(10);
    expect(im.all()[0]).toMatchObject({ state: "running", why: "Kanbo can’t be reached. It goes on by itself once it can." });
    window.dispatchEvent(new Event("online")); await goes(10);
    expect(im.all()[0]!.why).not.toBeNull();                                                                 // still nothing
    window.dispatchEvent(new Event("online")); await goes(10);
    expect(im.all()[0]).toMatchObject({ state: "done", why: null });
    expect(emails(db.sources.get(1)!.got)).toEqual(emails(people(5000)));
  });
  it("tries again by itself when nothing says the connection is back", async () => {
    const db = database(), im = makeImports(browser(), free);
    db.faults = [null, "never"];
    await im.start(crmOf(db), "a.csv", [{ source: source("people", "a.csv", "consent"), rows: people(10) }]);
    await goes(14_000); expect(im.all()[0]!.state).toBe("running");
    await goes(2000); expect(im.all()[0]!.state).toBe("done");
  });
  it("treats an answer that never comes as a lost one", async () => {
    const db = database(), im = makeImports(browser(), free);
    db.faults = [null, "hangs"];
    await im.start(crmOf(db), "a.csv", [{ source: source("people", "a.csv", "consent"), rows: people(3000) }]);
    await until(() => im.all()[0]!.state === "done");
    expect(emails(db.sources.get(1)!.got)).toEqual(emails(people(3000)));
  });

  it("isn't thrown by a big piece that went in after all, though it was said to take too long", async () => {
    const db = database(), im = makeImports(browser(), free);
    db.faults = [null, null, "late"];
    await im.start(crmOf(db), "a.csv", [{ source: source("said_no", "a.csv"), rows: people(9000) }]);
    await until(() => !["running", "waiting"].includes(im.all()[0]!.state));
    expect([im.all()[0]!.state, im.all()[0]!.why, emails(db.sources.get(1)!.got)]).toEqual(["done", null, emails(people(9000))]);
    expect(db.calls.slice(1, 5)).toEqual(["import 1 0+2000", "import 1 2000+2000", "import 1 2000+1000", "import 1 4000+1000"]);
  });
  it("…nor when the smaller one after it is slow as well", async () => {
    const db = database(), im = makeImports(browser(), free);
    db.faults = [null, null, "late", new CrmError("UNKNOWN", "That took too long. Try again in a moment.")];
    await im.start(crmOf(db), "a.csv", [{ source: source("said_no", "a.csv"), rows: people(9000) }]);
    await until(() => !["running", "waiting"].includes(im.all()[0]!.state));
    expect([im.all()[0]!.state, im.all()[0]!.why, emails(db.sources.get(1)!.got)]).toEqual(["done", null, emails(people(9000))]);
    expect(db.calls.slice(2, 6)).toEqual(["import 1 2000+2000", "import 1 2000+1000", "import 1 2000+500", "import 1 4000+500"]);
  });
  it("sends fewer at a time when the database is slow, and more again once it isn't", async () => {
    const db = database(), im = makeImports(browser(), free);
    db.most = 300;
    await im.start(crmOf(db), "a.csv", [{ source: source("people", "a.csv", "consent"), rows: people(9000) }]);
    await until(() => (db.sources.get(1)?.got.length ?? 0) > 2500);
    db.most = Infinity;
    await until(() => im.all()[0]!.state === "done");
    expect(emails(db.sources.get(1)!.got)).toEqual(emails(people(9000)));
    const sizes = db.calls.filter((c) => c.startsWith("import")).map((c) => Number(c.split("+")[1]));
    expect(sizes.slice(0, 4)).toEqual([2000, 1000, 500, 250]);
    expect(Math.max(...sizes.slice(8))).toBeGreaterThan(300);
  });

  it("doesn't leave a second, empty source behind when the answer to the first was lost", async () => {
    const db = database(), im = makeImports(browser(), free);
    db.faults = ["lost", "never"];
    await im.start(crmOf(db), "a  (1).csv", [{ source: source("said_no", "a  (1).csv"), rows: people(10) }]);      // (the database tidies names)
    await until(() => im.all()[0]!.state === "done");
    expect([db.sources.size, emails(db.sources.get(1)!.got)]).toEqual([1, emails(people(10))]);
  });
  it("…nor when the page goes before that answer comes", async () => {
    const db = database(), keep = browser(), first = makeImports(keep, free);
    db.faults = ["hangs"];
    await first.start(crmOf(db), "a.csv", [{ source: source("said_no", "a.csv"), rows: people(10) }]); await goes(100);
    expect(db.sources.size).toBe(1);
    const second = makeImports(keep, free);
    await second.wake(crmOf(db)); await goes(1000);
    expect([second.all()[0]!.state, db.sources.size, emails(db.sources.get(1)!.got)]).toEqual(["done", 1, emails(people(10))]);
  });
  it.each<[string, Partial<NewSource>]>([["brand", { brandId: 2 }], ["reason they may be written to", { basis: "company" }], ["words they were told", { told: "Something else" }], ["day they agreed", { dated: "2026-12-01" }], ["list", { audienceId: 3 }], ["number of people", { rowsTotal: 11 }]])("never puts people in one that looks like it with another %s", async (_, other) => {
    const db = database(), im = makeImports(browser(), free), s: NewSource = { ...source("people", "a.csv", "consent"), told: "News and offers" };
    await db.backend.mktNewSource({ ...s, rowsTotal: 10, ...other });                                        // begun in another browser, and left there
    db.faults = ["never"];
    await im.start(crmOf(db), "a.csv", [{ source: s, rows: people(10) }]); await until(() => im.all()[0]!.state === "done");
    expect([...db.sources.values()].map((x) => x.got.length)).toEqual([0, 10]);
  });
  it("makes one of its own when the one that looks like it is somebody else's, finished, or taken back", async () => {
    const db = database(), im = makeImports(browser(), free), crm = crmOf(db), one = () => ({ source: source("said_no", "a.csv"), rows: people(10) });
    await im.start(crm, "a.csv", [one()]); await until(() => im.all()[0]!.state === "done");
    db.faults = ["never"];
    await im.start(crm, "a.csv", [one()]); await until(() => im.all()[1]!.state === "done");
    expect([...db.sources.values()].map((s) => s.got.length)).toEqual([10, 10]);
  });

  it("never passes rows over because the database says it has more than was ever sent", async () => {
    const db = database(), im = makeImports(browser(), free);
    db.onImport = (id) => { if (db.sources.get(id)!.rowsDone === 2000) db.sources.get(id)!.rowsDone = 6000; };
    await im.start(crmOf(db), "a.csv", [{ source: source("said_no", "a.csv"), rows: people(9000) }]);
    await until(() => im.all()[0]!.state === "stuck");
    expect(im.all()[0]!.why).toMatch(/don’t agree on how much of the file is in/);
  });
  it("goes back when the database has less than we thought", async () => {
    const db = database(), im = makeImports(browser(), free);
    let once = true;
    db.onImport = (id) => { const s = db.sources.get(id)!; if (once && s.rowsDone === 4000) { once = false; s.rowsDone = 2000; s.got.length = 2000; } };
    await im.start(crmOf(db), "a.csv", [{ source: source("said_no", "a.csv"), rows: people(9000) }]);
    await until(() => im.all()[0]!.state === "done");
    expect(emails(db.sources.get(1)!.got)).toEqual(emails(people(9000)));
  });

  it("gets every row in once whatever goes wrong", async () => {
    let seed = 7;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    for (let round = 0; round < 60; round++) {
      const db = database(), keep = browser();
      let im = makeImports(keep, free);
      const kinds: Fault[] = ["lost", "never", "hangs", "late", null, null, null, new CrmError("UNKNOWN", "That took too long. Try again in a moment."), new CrmError("CRM_LIMIT", "Slow down."), new CrmError("CRM_CONFLICT", "Again.")];
      db.faults = Array.from({ length: 25 }, () => kinds[Math.floor(random() * kinds.length)]!);
      await im.start(crmOf(db), "a.csv", [{ source: source("said_no", "a.csv: noes"), rows: people(2300) }, { source: source("people", "a.csv: people", "consent"), rows: people(5200, 2300) }]);
      for (let reloads = 0; im.all()[0]?.state !== "done" && reloads < 200; reloads++) {
        await goes(Math.floor(random() * 40_000));
        if (random() < 0.25 && im.all()[0]!.state !== "done") { im.stop(im.all()[0]!.id); await goes(0); keep.map.forEach((v, k) => { if (k.includes("/head/")) (v as { state: string }).state = "running"; }); im = makeImports(keep, free); await im.wake(crmOf(db)); }      // the page goes, halfway through anything
      }
      expect(im.all()[0]!.state, `round ${round}`).toBe("done");
      const live = [...db.sources.values()].filter((s) => s.rowsDone > 0);
      expect(live.map((s) => emails(s.got)), `round ${round}`).toEqual([emails(people(2300)), emails(people(5200, 2300))]);
    }
  }, 60_000);
});

describe("a reload, another tab, another day", () => {
  it("goes on where it was, with nothing twice, and not before somebody's here", async () => {
    const db = database(), keep = browser(), first = makeImports(keep, free);
    db.faults = [null, null, null, "lost", "hangs"];
    await first.start(crmOf(db), "a.csv", [{ source: source("people", "a.csv", "consent"), rows: people(9000) }], ["2 lines were left out."]);
    await goes(16_000);                                                                                     // and the page goes, with a piece on its way
    const second = makeImports(keep, free);
    expect(second.all()).toEqual([]);
    await second.wake(crmOf(db));
    await until(() => second.all()[0]!.state === "done");
    expect(emails(db.sources.get(1)!.got)).toEqual(emails(people(9000))); expect(second.all()[0]!.left).toEqual(["2 lines were left out."]);
  });
  it("asks first when it stopped more than a day ago, and lets go of it after a week", async () => {
    const db = database(), keep = browser(), first = makeImports(keep, free);
    db.faults = [null, null, "hangs"];
    await first.start(crmOf(db), "a.csv", [{ source: source("said_no", "a.csv"), rows: people(5000) }]);
    await goes(100);
    vi.setSystemTime(Date.now() + 2 * 86_400_000);
    const second = makeImports(keep, free);
    await second.wake(crmOf(db)); await goes(1000);
    expect(second.all()[0]).toMatchObject({ state: "asleep" });
    await second.carryOn(second.all()[0]!.id);
    await until(() => second.all()[0]!.state === "done");
    expect(emails(db.sources.get(1)!.got)).toEqual(emails(people(5000)));
    db.faults = [null, "hangs"];
    await second.start(crmOf(db), "b.csv", [{ source: source("said_no", "b.csv"), rows: people(5000) }]);
    await goes(100);
    vi.setSystemTime(Date.now() + 8 * 86_400_000);
    const third = makeImports(keep, free);
    await third.wake(crmOf(db)); await goes(1000);
    expect([third.all(), keep.map.size]).toEqual([[], 0]);
  });
  it("is one tab's work at a time: the other shows it, and takes it over when that one closes", async () => {
    const db = database(), keep = browser(), tab = tabs(), a = tab(), b = tab(), one = makeImports(keep, a.lock), two = makeImports(keep, b.lock);
    db.faults = [null, null, null, "hangs"];
    await one.start(crmOf(db), "a.csv", [{ source: source("people", "a.csv", "consent"), rows: people(9000) }]);
    await goes(100);
    await two.wake(crmOf(db)); await goes(3000);
    expect(two.all()[0]).toMatchObject({ state: "running", elsewhere: true });
    expect(doneOf(two.all()[0]!)).toBe(4000);
    const before = db.calls.length;
    await goes(20_000);
    expect(db.calls.length).toBe(before);                                                                    // it leaves it alone
    a.close();
    await until(() => two.all()[0]!.state === "done");
    expect(two.all()[0]!.elsewhere).toBe(false);
    expect(emails(db.sources.get(1)!.got)).toEqual(emails(people(9000)));
  });
  it("picks up what was put in line in a tab that has closed since, and only once", async () => {
    const db = database(), keep = browser(), tab = tabs(), a = tab(), b = tab(), one = makeImports(keep, a.lock), two = makeImports(keep, b.lock);
    db.faults = [null, "never"];
    await one.start(crmOf(db), "a.csv", [{ source: source("people", "a.csv", "consent"), rows: people(5000) }]);
    await goes(100);
    await two.start(crmOf(db), "noes.csv", [{ source: source("said_no", "noes.csv"), rows: people(2500, 5000) }]);
    await goes(100);                                                                                         // and that tab goes: it never gets its turn
    expect(one.all().map((j) => j.file)).toEqual(["a.csv"]);
    await until(() => one.all().length === 2 && one.all().every((j) => j.state === "done"));
    expect([...db.sources.values()].map((s) => [s.name, emails(s.got)])).toEqual([["a.csv", emails(people(5000))], ["noes.csv", emails(people(2500, 5000))]]);
    await goes(100_000);
    expect([db.sources.size, two.all().map((j) => j.state)]).toEqual([2, ["done", "done"]]);
  });
  it("doesn't wake one that's stopped or can't go on when it looks for more to do", async () => {
    const db = database(), keep = browser(), im = makeImports(keep, free), crm = crmOf(db);
    db.faults = [null, new CrmError("CRM_FORBIDDEN", "You can’t do that here.")];
    await im.start(crm, "a.csv", [{ source: source("said_no", "a.csv"), rows: people(10) }]);
    await goes(100); expect(im.all()[0]!.state).toBe("stuck");
    db.faults = [null, "never"];
    const id = await im.start(crm, "b.csv", [{ source: source("said_no", "b.csv"), rows: people(10) }]);
    await goes(100); im.stop(id);
    await goes(200_000);
    expect(im.all().map((j) => j.state)).toEqual(["stuck", "stopped"]);
    expect(db.calls.filter((c) => c.startsWith("import"))).toHaveLength(2);
  });
  /** Stopped here with 2,000 in; and there's another tab, which has just been opened. */
  const twoTabs = async () => {
    const db = database(), keep = browser(), tab = tabs(), one = makeImports(keep, tab().lock), two = makeImports(keep, tab().lock), crm = crmOf(db);
    db.faults = [null, null, "never"];
    const id = await one.start(crm, "a.csv", [{ source: source("said_no", "a.csv: people who unsubscribed"), rows: people(9000) }, { source: source("people", "a.csv: people who agreed", "consent"), rows: people(3000, 9000) }]);
    await goes(100); one.stop(id); await goes(100); await two.wake(crm); await goes(100);
    return { db, one, two, crm, id };
  };
  it("carries on from where another tab has got to since, not from what this one last heard", async () => {
    const { db, one, two, crm, id } = await twoTabs();
    void two.carryOn(id); await until(() => two.all()[0]!.state === "done");
    expect([one.all()[0]!.state, doneOf(one.all()[0]!)]).toEqual(["stopped", 2000]);
    await one.carryOn(id); await goes(100_000);
    expect([one.all()[0]!.state, doneOf(one.all()[0]!)]).toEqual(["done", 12_000]);
    expect([...db.sources.values()].map((s) => emails(s.got))).toEqual([emails(people(9000)), emails(people(3000, 9000))]);
    void crm;
  });
  it("…and shows it, once it has looked", async () => {
    const { one, two, crm, id } = await twoTabs();
    void two.carryOn(id); await until(() => two.all()[0]!.state === "done");
    await one.start(crm, "b.csv", [{ source: source("said_no", "b.csv"), rows: people(10) }]); await goes(1000);
    expect(one.all().map((j) => [j.file, j.state])).toEqual([["a.csv", "done"], ["b.csv", "done"]]);
  });
  it("takes back what another tab brought in as well, though not from under it", async () => {
    const { db, one, two, id } = await twoTabs();
    db.faults = [null, "never"]; void two.carryOn(id); await goes(100);
    const why = await one.takeBack(id).catch((e: Error) => e.message);
    expect([why, db.calls.filter((c) => c.startsWith("undo"))]).toEqual(["Another tab is importing. Do it there, or once that tab has finished.", []]);
    await until(() => two.all()[0]!.state === "done");
    expect(one.all()[0]!.parts[1]!.id).toBeNull();                                                           // it never heard of the second part
    expect([await one.takeBack(id), db.calls.slice(-2), [...db.sources.values()].every((s) => s.offAt)]).toEqual([3000, ["undo 1", "undo 2"], true]);
  });
  it("takes one back while the next is on its way in the same tab", async () => {
    const { db, one, crm, id } = await twoTabs();
    db.faults = [null, "never"]; await one.start(crm, "b.csv", [{ source: source("said_no", "b.csv"), rows: people(10) }]); await goes(100);
    expect(one.all()[1]!.state).toBe("running");
    expect([await one.takeBack(id), one.all().map((j) => j.state)]).toEqual([0, ["back", "running"]]);
  });
  it("still works in a browser whose storage never answers", async () => {
    vi.stubGlobal("indexedDB", { open: () => ({}) });
    try {
      const db = database();
      void imports.start(crmOf(db), "a.csv", [{ source: source("people", "a.csv", "consent"), rows: people(5000) }]);
      await until(() => imports.all()[0]?.state === "done", 60_000);
      expect([imports.all()[0]!.kept, db.sources.get(1)!.got.length]).toEqual([false, 5000]);
      void imports.start(crmOf(db), "b.csv", [{ source: source("said_no", "b.csv"), rows: people(10) }]);       // and so does the next one
      await until(() => imports.all()[1]?.state === "done", 60_000);
    } finally { imports.all().forEach((j) => imports.forget(j.id)); vi.unstubAllGlobals(); }
  });
  it("still works in a browser with no room, and doesn't say it's kept", async () => {
    const db = database(), keep = browser({ room: 1 }), im = makeImports(keep, free);
    await im.start(crmOf(db), "a.csv", [{ source: source("people", "a.csv", "consent"), rows: people(5000) }]);
    expect(im.all()[0]!.kept).toBe(false);
    await until(() => im.all()[0]!.state === "done");
    expect([db.sources.get(1)!.got.length, keep.map.size]).toEqual([5000, 0]);
  });
  it("asks before the tab is closed only while something is on its way", async () => {
    const db = database(), im = makeImports(browser(), free), leave = () => { const e = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; };
    expect(leave()).toBe(false);
    db.faults = [null, "hangs"];
    await im.start(crmOf(db), "a.csv", [{ source: source("people", "a.csv", "consent"), rows: people(5000) }]);
    await goes(10); expect(leave()).toBe(true);
    await until(() => im.all()[0]!.state === "done");
    expect(leave()).toBe(false);
  });
});

describe("stopping, and taking it back", () => {
  it("stops, stays stopped after a reload, and goes on from there", async () => {
    const db = database(), keep = browser(), im = makeImports(keep, free);
    db.faults = [null, null, "never"];
    const id = await im.start(crmOf(db), "a.csv", [{ source: source("people", "a.csv", "consent"), rows: people(5000) }]);
    await goes(100); im.stop(id); await goes(100_000);
    expect([im.all()[0]!.state, db.sources.get(1)!.got.length]).toEqual(["stopped", 2000]);
    const again = makeImports(keep, free);
    await again.wake(crmOf(db)); await goes(100_000);
    expect([again.all()[0]!.state, db.sources.get(1)!.got.length]).toEqual(["stopped", 2000]);
    await again.carryOn(id); await until(() => again.all()[0]!.state === "done");
    expect(emails(db.sources.get(1)!.got)).toEqual(emails(people(5000)));
  });
  it("somebody who isn't an admin takes back what isn't all in, and the parts that are stay: those hold nothing up", async () => {
    const db = database(), im = makeImports(browser(), free), real = db.backend.mktUndoSource.bind(db.backend), no = new CrmError("CRM_FORBIDDEN", "Only an owner or admin can do that.");
    vi.spyOn(db.backend, "mktUndoSource").mockImplementation(async (id) => { const s = db.sources.get(id)!; if (s.rowsDone >= s.rowsTotal!) throw no; return real(id); });
    const parts = [{ source: { ...source("said_no", "a.csv: noes"), rowsTotal: 10 }, rows: people(10) }, { source: source("people", "a.csv: people", "consent"), rows: people(5000, 10) }];
    db.faults = [null, null, null, null, "never"]; const id = await im.start(crmOf(db), "a.csv", parts); await goes(100); im.stop(id);
    expect([await im.takeBack(id), im.all()[0]!.state, [...db.sources.values()].map((s) => !!s.offAt)]).toEqual([2000, "back", [false, true]]);
    // and one that's all in isn't theirs to take back
    const all = await im.start(crmOf(db), "b.csv", [{ source: source("people", "b.csv", "consent"), rows: people(10) }]); await until(() => im.all()[1]!.state === "done");
    expect([await im.takeBack(all).catch((e: Error) => e.message), im.all()[1]!.state]).toEqual([no.message, "done"]);
  });
  it("takes back every part, once the piece on its way has landed", async () => {
    const db = database(), keep = browser(), im = makeImports(keep, free);
    let land = () => {};
    const id = await im.start(crmOf(db), "a.csv", [{ source: source("said_no", "a.csv: noes"), rows: people(10) }, { source: source("people", "a.csv: people", "consent"), rows: people(5000, 10) }]);
    const real = db.backend.mktImport.bind(db.backend);
    vi.spyOn(db.backend, "mktImport").mockImplementation(async (...a) => { const v = await real(...a); if (a[0] === 2) await new Promise<void>((r) => { land = r; }); return v; });
    await until(() => db.sources.size === 2 && db.sources.get(2)!.got.length === 2000);
    const back = im.takeBack(id);
    await goes(50); expect(db.calls.some((c) => c.startsWith("undo"))).toBe(false);
    land(); await goes(50);
    expect(await back).toBe(2000);
    expect(db.calls.slice(-2)).toEqual(["undo 1", "undo 2"]);
    expect(im.all()[0]).toMatchObject({ state: "back" });
    expect([...keep.map.keys()].filter((k) => k.includes("/rows/"))).toEqual([]);
  });
  it("stops for good when somebody else took it back", async () => {
    const db = database(), im = makeImports(browser(), free);
    db.onImport = (id) => { if (db.sources.get(id)!.rowsDone === 2000) { db.sources.get(id)!.offAt = "2026-12-29"; throw new CrmError("CRM_NOT_FOUND", "That import isn’t here any more."); } };
    await im.start(crmOf(db), "a.csv", [{ source: source("people", "a.csv", "consent"), rows: people(9000) }]);
    await until(() => im.all()[0]!.state === "back");
    expect(im.all()[0]!.why).toBe("Somebody took it back, so the rest didn’t come in.");
  });
  it("says why it can't go on, and goes on when that's put right", async () => {
    const db = database(), im = makeImports(browser(), free);
    db.faults = [null, null, new CrmError("CRM_FORBIDDEN", "You've been signed out. Reload the page and sign in again.")];
    const id = await im.start(crmOf(db), "a.csv", [{ source: source("people", "a.csv", "consent"), rows: people(5000) }]);
    await until(() => im.all()[0]!.state === "stuck");
    expect(im.all()[0]!.why).toMatch(/signed out/);
    await im.carryOn(id); await until(() => im.all()[0]!.state === "done");
    expect(emails(db.sources.get(1)!.got)).toEqual(emails(people(5000)));
  });
  it("sends a file of noes before the people who are waiting", async () => {
    const db = database(), im = makeImports(browser(), free), crm = crmOf(db);
    db.faults = [null, "never"];
    await im.start(crm, "one.csv", [{ source: source("people", "one.csv", "consent"), rows: people(10) }]);
    await im.start(crm, "two.csv", [{ source: source("people", "two.csv", "consent"), rows: people(10) }]);
    await im.start(crm, "noes.csv", [{ source: source("said_no", "noes.csv"), rows: people(10) }]);
    await until(() => im.all().every((j) => j.state === "done"));
    expect([...db.sources.values()].map((s) => s.name)).toEqual(["one.csv", "noes.csv", "two.csv"]);
  });
});

describe("the line that says so", () => {
  const { Wrapper, workspaceId, backend } = makeTestCrm();
  const mine = (db: ReturnType<typeof database>) => ({ backend: db.backend, workspaceId, me: { id: backend.bootSync(workspaceId).me.id } }) as unknown as Parameters<Imports["start"]>[0];
  beforeEach(() => { window.history.replaceState(null, "", "/crm/campaigns"); });
  it("says how far it is, what's in its way, and that it's in; and the lists are read again", async () => {
    const db = database(), im = makeImports(browser(), free), reload = vi.fn(), wake = vi.spyOn(im, "wake").mockResolvedValue();
    render(<main id="main" tabIndex={-1}><ImportStrip reload={reload} of={im} /></main>, { wrapper: Wrapper });
    expect(screen.queryByText(/everyone\.csv/)).toBeNull();
    db.faults = [null, null, "never"];
    await act(async () => { await im.start(mine(db), "everyone.csv", [{ source: source("people", "everyone.csv", "consent"), rows: people(PIECE + 500) }]); await goes(10); });
    expect(screen.getByText("everyone.csv: 2,000 of 2,500 are in. Kanbo can’t be reached. It goes on by itself once it can.")).toBeTruthy();
    expect(screen.getAllByRole("status")[0]!.textContent).toBe("Importing everyone.csv. Kanbo can’t be reached. It goes on by itself once it can.");
    expect(screen.getByRole("link", { name: "See it" }).getAttribute("href")).toBe("/crm/campaigns/contacts/import");
    expect(reload).not.toHaveBeenCalled();
    await act(async () => { await goes(20_000); });
    expect(screen.getAllByRole("status")[0]!.textContent).toBe("everyone.csv is in.");
    expect(reload).toHaveBeenCalledTimes(1);
    const close = screen.getByRole("button", { name: "Close" }); close.focus(); fireEvent.click(close);
    expect(screen.queryByText(/everyone\.csv/)).toBeNull(); await act(async () => { await goes(200); }); expect(document.activeElement).toBe(screen.getByRole("main"));      // not lost with its button
    expect(wake).toHaveBeenCalled();
  });
  it("is quiet on the page that says it all, and shouts when it can't go on", async () => {
    const db = database(), im = makeImports(browser(), free);
    vi.spyOn(im, "wake").mockResolvedValue();
    db.faults = [new CrmError("CRM_FORBIDDEN", "You can’t bring people in here.")];
    await im.start(mine(db), "everyone.csv", [{ source: source("people", "everyone.csv", "consent"), rows: people(5) }]); await goes(10);
    const { unmount } = render(<ImportStrip reload={() => {}} of={im} />, { wrapper: Wrapper });
    expect(screen.getByRole("alert").textContent).toBe("everyone.csv stopped, with 0 of 5 in. You can’t bring people in here.");
    unmount();
    window.history.replaceState(null, "", "/crm/campaigns/contacts/import"); window.dispatchEvent(new PopStateEvent("popstate"));
    render(<ImportStrip reload={() => {}} of={im} />, { wrapper: Wrapper });
    expect(screen.queryByText(/everyone\.csv/)).toBeNull();
  });
  it("is there once, however many parts of the page have one, and each part still reads its lists again", async () => {
    const db = database(), im = makeImports(browser(), free), top = vi.fn(), below = vi.fn();
    vi.spyOn(im, "wake").mockResolvedValue();
    const page = render(<><ImportStrip reload={top} of={im} /><ImportStrip reload={below} of={im} /></>, { wrapper: Wrapper });
    await act(async () => { await im.start(mine(db), "a.csv", [{ source: source("said_no", "a.csv"), rows: people(10) }]); await until(() => im.all()[0]!.state === "done"); });
    expect(screen.getAllByRole("link", { name: "See what happened" })).toHaveLength(1);
    expect([top, below].map((f) => f.mock.calls.length)).toEqual([1, 1]);
    page.rerender(<ImportStrip key="other" reload={below} of={im} />);                                      // the first one goes: the next says it
    expect(screen.getAllByRole("link", { name: "See what happened" })).toHaveLength(1);
  });
});
