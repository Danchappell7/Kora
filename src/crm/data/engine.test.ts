/* The store: optimistic changes, the save queue, putting things back, and races with everyone else's changes. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearUndo, undoLast } from "../../lib/undoStack";
import { columnInfo, filterRows, forView, matches } from "../../../supabase/functions/_shared/crm/filter";
import type { Attribute, Value, Values } from "../../../supabase/functions/_shared/crm/types";
import { CrmError, type Boot } from "./backend";
import { createDemoBackend } from "./demoBackend";
import { AWAY_MS, CrmEngine, LOOK_AGAIN_MS, type Notify } from "./engine";
import { fromBoth, onto } from "./several";

const WS = "ws-foundrise";
interface Toast { kind: "error" | "success" | "note" | "action"; message: string; label?: string; run?: () => void; expire?: () => void }

function setup() {
  const backend = createDemoBackend({ quiet: true });
  const boot = backend.bootSync(WS);
  const toasts: Toast[] = [];
  const notify: Notify = {
    error: (message) => { toasts.push({ kind: "error", message }); }, success: (message) => { toasts.push({ kind: "success", message }); }, note: (message) => { toasts.push({ kind: "note", message }); },
    action: (message, label, run, opts) => { toasts.push({ kind: "action", message, label, run, expire: opts?.onExpire }); },
  };
  const engine = new CrmEngine(WS, backend, notify, boot);
  engine.start();
  const object = (slug: string) => boot.objects.find((o) => o.slug === slug)!;
  const attr = (o: string, a: string) => boot.attributes.find((x) => x.objectId === object(o).id && x.slug === a)!;
  const key = (slug: string) => `o:${object(slug).id}`;
  const load = async (k: string) => { const off = engine.onRows(k, () => {}); await vi.waitFor(() => expect(engine.rows(k).state).toBe("ready")); return off; };
  const row = (k: string, id: string) => engine.rows(k).rows.find((r) => (r.entry ?? r.record).id === id);
  const value = (id: string, a: string) => engine.peek(id)?.values[a] ?? null;
  return { backend, boot, engine, toasts, object, attr, key, load, row, value, act: engine.act, rec: (n: string) => backend.recordByName(n) };
}
type T = ReturnType<typeof setup>;
let t: T;
beforeEach(() => { t = setup(); });
afterEach(() => { t.engine.stop(); clearUndo(); vi.restoreAllMocks(); vi.useRealTimers(); localStorage.clear(); });
const settle = () => new Promise((r) => setTimeout(r, 5));

describe("editing a cell", () => {
  it("shows the new value at once, then keeps the server's row", async () => {
    await t.load(t.key("companies"));
    const c = t.rec("Castleford Homes"), a = t.attr("companies", "description"), gate = t.backend.hold("saveRecords");
    const saving = t.act.setValue({ record: c, entry: null }, a.id, "Builds houses");
    expect(t.value(c.id, a.id)).toBe("Builds houses");
    expect(t.rec("Castleford Homes").values[a.id]).not.toBe("Builds houses");
    gate.release();
    await saving;
    expect(t.rec("Castleford Homes").values[a.id]).toBe("Builds houses");
    expect(t.value(c.id, a.id)).toBe("Builds houses");
    expect(t.toasts).toEqual([]);
  });

  it("changes that row and nothing else", async () => {
    await t.load(t.key("companies"));
    const c = t.rec("Castleford Homes"), before = t.engine.rows(t.key("companies")).rows;
    const saving = t.act.setValue({ record: c, entry: null }, t.attr("companies", "description").id, "New words");
    const after = t.engine.rows(t.key("companies")).rows;
    expect(after.filter((r, i) => r !== before[i]).map((r) => r.record.id)).toEqual([c.id]);
    await saving;
  });

  it("puts the old value back and says why when the save is refused", async () => {
    await t.load(t.key("companies"));
    const c = t.rec("Castleford Homes"), a = t.attr("companies", "description"), old = t.value(c.id, a.id);
    t.backend.failNext("saveRecords", new CrmError("CRM_FORBIDDEN", "You can look at Companies but not change them."));
    await expect(t.act.setValue({ record: c, entry: null }, a.id, "No chance")).rejects.toMatchObject({ code: "CRM_FORBIDDEN" });
    expect(t.value(c.id, a.id)).toBe(old);
    expect(t.toasts).toEqual([{ kind: "error", message: "You can look at Companies but not change them." }]);
  });

  it("offers to try again when the connection was the problem, and that works", async () => {
    await t.load(t.key("companies"));
    const c = t.rec("Castleford Homes"), a = t.attr("companies", "description");
    t.backend.failNext("saveRecords", new CrmError("OFFLINE", "Offline."));
    await t.act.setValue({ record: c, entry: null }, a.id, "Second time lucky").catch(() => {});
    expect(t.toasts[0]).toMatchObject({ kind: "action", label: "Try again" });
    t.toasts[0]!.run!();
    await vi.waitFor(() => expect(t.rec("Castleford Homes").values[a.id]).toBe("Second time lucky"));
  });

  it("one that was made again since, and saved, isn't offered: it would put the older one back", async () => {
    await t.load(t.key("companies"));
    const c = t.rec("Castleford Homes"), a = t.attr("companies", "description"), put = (v: string) => t.act.setValue({ record: t.engine.peek(c.id)!, entry: null }, a.id, v);
    t.backend.failNext("saveRecords", new CrmError("OFFLINE", "Offline."));
    await put("First try").catch(() => {});
    await put("Typed again");
    window.dispatchEvent(new Event("online"));
    expect(t.toasts).toHaveLength(1);
    t.toasts[0]!.run!(); await settle(); await t.engine.flush();   // "Try again", still up
    expect(t.rec("Castleford Homes").values[a.id]).toBe("Typed again");
  });
  it("what couldn't be saved offline is offered again when the connection is back, once", async () => {
    await t.load(t.key("companies"));
    const c = t.rec("Castleford Homes"), a = t.attr("companies", "description"), b = t.attr("companies", "employee_range"), old = c.values[b.id] ?? null;
    const lost = async (attr: string, v: string | null) => { t.backend.failNext("saveRecords", new CrmError("OFFLINE", "Offline.")); await t.act.setValue({ record: t.engine.peek(c.id)!, entry: null }, attr, v).catch(() => {}); };
    await lost(a.id, "On the train"); await lost(b.id, null);
    window.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(t.toasts[t.toasts.length - 1]).toMatchObject({ kind: "action", message: "You're back online. 2 changes you made weren't saved.", label: "Save them now" }));
    const offer = t.toasts[t.toasts.length - 1]!;
    expect(t.rec("Castleford Homes").values[a.id]).not.toBe("On the train");
    offer.run!();
    await vi.waitFor(() => { const now = t.rec("Castleford Homes").values; expect(now[a.id]).toBe("On the train"); expect(now[b.id] ?? null).toBeNull(); });
    expect(old).not.toBeNull();
    // the first message's own button has nothing left to do, and nothing is offered twice
    const n = t.toasts.length, save = vi.spyOn(t.backend, "saveRecords");
    t.toasts[0]!.run!(); window.dispatchEvent(new Event("online"));
    await settle();
    expect(save).not.toHaveBeenCalled(); expect(t.toasts).toHaveLength(n);
  });

  /* What somebody else has put in a cell between the change that failed and the click stays theirs. */
  describe("trying again leaves alone what a teammate has changed since", () => {
    const offline = () => new CrmError("OFFLINE", "Offline.");
    const online = () => window.dispatchEvent(new Event("online"));
    /** a teammate's change that this browser hasn't heard of: the connection was gone */
    const unheard = async (what: () => Promise<unknown>) => { const e = t.engine as unknown as { receive: unknown; unsubscribe: (() => void) | null }; e.unsubscribe?.(); e.unsubscribe = null; await what(); };
    const lose = async (id: string, values: Values) => { t.backend.failNext("saveRecords", offline()); await t.act.saveRecords(t.engine.peek(id)!.objectId, [{ id, values }]).catch(() => {}); };
    const last = () => t.toasts[t.toasts.length - 1]!;
    const now = (id: string) => t.backend.space.records.get(id)!.values;

    it("“Try again” saves the other cells, asks the database first, and says so", async () => {
      await t.load(t.key("companies"));
      const c = t.rec("Castleford Homes"), a = t.attr("companies", "description"), b = t.attr("companies", "employee_range"), other = b.config.options!.find((o) => o.id !== c.values[b.id])!.id;
      await lose(c.id, { [a.id]: "Mine", [b.id]: other });
      await unheard(() => t.backend.saveRecords(c.objectId, [{ id: c.id, values: { [a.id]: "Theirs" } }]));
      expect(t.value(c.id, a.id)).not.toBe("Theirs");
      const save = vi.spyOn(t.backend, "saveRecords");
      t.toasts[0]!.run!(); await t.engine.flush();
      expect(save.mock.calls.map((x) => x[1])).toEqual([[{ id: c.id, values: { [b.id]: other } }]]);
      expect(now(c.id)).toMatchObject({ [a.id]: "Theirs", [b.id]: other });
      expect(t.value(c.id, a.id)).toBe("Theirs");
      await vi.waitFor(() => expect(last()).toEqual({ kind: "note", message: "Description has changed since, so it was left alone." }));
      expect(t.toasts).toHaveLength(2);
    });

    it("on return only what's still theirs to save is offered, and nothing is when others have changed all of it", async () => {
      await t.load(t.key("companies"));
      const [c, d] = [t.rec("Castleford Homes"), t.rec("Stratum Software")], a = t.attr("companies", "description"), theirs = (id: string, v: string) => t.backend.saveRecords(c.objectId, [{ id, values: { [a.id]: v } }]);
      await lose(c.id, { [a.id]: "Mine" }); await lose(d.id, { [a.id]: "Mine" });
      await unheard(() => theirs(c.id, "Theirs"));
      online();
      await vi.waitFor(() => expect(last()).toMatchObject({ message: "You're back online. A change you made wasn't saved.", label: "Save it now" }));
      last().run!(); await t.engine.flush();
      expect([c, d].map((r) => now(r.id)[a.id])).toEqual(["Theirs", "Mine"]);
      await vi.waitFor(() => expect(last().message).toBe("Description on Castleford Homes has changed since, so it was left alone."));

      await lose(c.id, { [a.id]: "Mine again" });
      await theirs(c.id, "Theirs again");
      const n = t.toasts.length;
      online(); await settle(); await settle();
      expect(t.toasts).toHaveLength(n);
      // the first message may still be up: its button says why nothing comes of it
      last().run!(); await t.engine.flush();
      await vi.waitFor(() => expect(last()).toEqual({ kind: "note", message: "Description has changed since, so it was left alone." }));
      expect(now(c.id)[a.id]).toBe("Theirs again");
    });

    it("changed between the offer and the click: left alone, and it says why", async () => {
      await t.load(t.key("companies"));
      const c = t.rec("Castleford Homes"), a = t.attr("companies", "description");
      await lose(c.id, { [a.id]: "Mine" });
      online(); await vi.waitFor(() => expect(last().label).toBe("Save it now"));
      await unheard(() => t.backend.saveRecords(c.objectId, [{ id: c.id, values: { [a.id]: "Theirs" } }]));
      last().run!(); await t.engine.flush();
      expect(now(c.id)[a.id]).toBe("Theirs");
      await vi.waitFor(() => expect(last().message).toBe("Description has changed since, so it was left alone."));
    });

    it("a cell that holds several takes both", async () => {
      await t.load(t.key("companies"));
      const a = t.attr("companies", "domains"), c = t.rec("Castleford Homes"), had = c.values[a.id] as string[];
      await lose(c.id, { [a.id]: [...had, "mine.co.uk"] });
      await unheard(() => t.backend.saveRecords(c.objectId, [{ id: c.id, values: { [a.id]: [...had, "theirs.co.uk"] } }]));
      online(); await vi.waitFor(() => expect(last().label).toBe("Save it now"));
      last().run!(); await t.engine.flush();
      expect(now(c.id)[a.id]).toEqual([...had, "theirs.co.uk", "mine.co.uk"]);
      expect(last().kind).toBe("action");
    });

    it("what this person saved themselves just before isn't somebody else's", async () => {
      await t.load(t.key("companies"));
      const c = t.rec("Castleford Homes"), a = t.attr("companies", "description"), put = (v: string) => t.act.setValue({ record: t.engine.peek(c.id)!, entry: null }, a.id, v).catch(() => {});
      const gate = t.backend.hold("saveRecords"), first = put("One"), second = put("Two"), third = put("Three");
      const real = t.backend.saveRecords.bind(t.backend);
      gate.release(); vi.spyOn(t.backend, "saveRecords").mockImplementation((o, rows, s) => (rows[0]!.values[a.id] === "One" ? real(o, rows, s) : Promise.reject(offline())));
      await Promise.all([first, second, third]);
      vi.restoreAllMocks();
      expect(now(c.id)[a.id]).toBe("One");
      online(); await vi.waitFor(() => expect(last().message).toBe("You're back online. 2 changes you made weren't saved."));
      last().run!(); await t.engine.flush();
      expect(now(c.id)[a.id]).toBe("Three");
      expect(last().kind).toBe("action");
    });

    it("the same for an entry in a list; a move goes again as it was", async () => {
      const l = t.boot.lists[0]!, k = `l:${l.id}`, own = t.boot.attributes.find((x) => x.listId === l.id && x.type === "status")!;
      await t.load(k);
      const [x, y, z] = t.engine.rows(k).rows.map((r) => r.entry!), [one, two] = own.config.options!.filter((o) => !o.archived && ![x, y, z].some((e) => e!.values[own.id] === o.id)).map((o) => o.id), at = (e: typeof x) => t.backend.space.entries.get(e!.id)!;
      const put = async (rows: Parameters<typeof t.act.saveEntries>[1]) => { t.backend.failNext("saveEntries", offline()); await t.act.saveEntries(l.id, rows).catch(() => {}); };
      await put([{ id: x!.id, values: { [own.id]: one! } }, { id: y!.id, values: { [own.id]: one! } }]);
      await put([{ id: z!.id, position: 7 }]);
      await unheard(() => t.backend.saveEntries(l.id, [{ id: x!.id, values: { [own.id]: two! } }, { id: z!.id, position: 99 }]));
      online(); await vi.waitFor(() => expect(last().message).toBe("You're back online. 2 changes you made weren't saved."));
      last().run!(); await t.engine.flush();
      expect([at(x).values[own.id], at(y).values[own.id], at(z).position]).toEqual([two, one, 7]);
      await vi.waitFor(() => expect(last().message).toBe(`${own.title} on ${t.engine.peek(x!.recordId)!.name} has changed since, so it was left alone.`));
    });

    it("a card dragged to another stage goes there again with its place, but not once somebody else has moved it", async () => {
      const l = t.boot.lists[0]!, k = `l:${l.id}`, own = t.boot.attributes.find((x) => x.listId === l.id && x.type === "status")!;
      await t.load(k);
      const [x, y] = t.engine.rows(k).rows.map((r) => r.entry!), [one, two] = own.config.options!.filter((o) => !o.archived && ![x, y].some((e) => e!.values[own.id] === o.id)).map((o) => o.id), at = (e: typeof x) => t.backend.space.entries.get(e!.id)!;
      const place = at(x).position, drag = async (e: typeof x, position: number) => { t.backend.failNext("saveEntries", offline()); await t.act.saveEntries(l.id, [{ id: e!.id, position, values: { [own.id]: one! } }]).catch(() => {}); };
      await drag(x, 7); await drag(y, 8);
      await unheard(() => t.backend.saveEntries(l.id, [{ id: x!.id, values: { [own.id]: two! } }]));
      online(); await vi.waitFor(() => expect(last().message).toBe("You're back online. A change you made wasn't saved."));
      last().run!(); await t.engine.flush();
      expect([at(x).values[own.id], at(x).position, at(y).values[own.id], at(y).position]).toEqual([two, place, one, 8]);
      await vi.waitFor(() => expect(last().message).toBe(`${own.title} on ${t.engine.peek(x!.recordId)!.name} has changed since, so it was left alone.`));
    });

    it("a change that got there though its answer was lost is theirs as well: the next one to that cell is still offered", async () => {
      await t.load(t.key("companies"));
      const c = t.rec("Castleford Homes"), a = t.attr("companies", "description"), real = t.backend.saveRecords.bind(t.backend);
      vi.spyOn(t.backend, "saveRecords").mockImplementationOnce(async (o, rows, s) => { await real(o, rows, s); throw offline(); });
      await unheard(async () => {});
      await t.act.saveRecords(c.objectId, [{ id: c.id, values: { [a.id]: "One" } }]).catch(() => {});
      await lose(c.id, { [a.id]: "Two" });
      expect(now(c.id)[a.id]).toBe("One");
      online(); await vi.waitFor(() => expect(last()).toMatchObject({ message: "You're back online. A change you made wasn't saved." }));
      last().run!(); await t.engine.flush(); await settle();
      expect(now(c.id)[a.id]).toBe("Two");
      expect(last().kind).toBe("action");
    });

    it("one cell tried twice is one cell, and isn't said to be left alone when the later one is saved", async () => {
      await t.load(t.key("companies"));
      const c = t.rec("Castleford Homes"), a = t.attr("companies", "description"), theirs = (v: string) => t.backend.saveRecords(c.objectId, [{ id: c.id, values: { [a.id]: v } }]);
      await lose(c.id, { [a.id]: "One" });
      await theirs("Theirs"); await vi.waitFor(() => expect(t.value(c.id, a.id)).toBe("Theirs"));
      await lose(c.id, { [a.id]: "Two" }); // (seen theirs, and changed it all the same)
      online(); await vi.waitFor(() => expect(last().label).toBe("Save it now"));
      last().run!(); await t.engine.flush(); await settle();
      expect(now(c.id)[a.id]).toBe("Two");
      expect(last().kind).toBe("action");

      await lose(c.id, { [a.id]: "Three" }); await lose(c.id, { [a.id]: "Four" });
      online(); await vi.waitFor(() => expect(last().label).toBe("Save them now"));
      await unheard(() => theirs("Theirs again"));
      last().run!(); await t.engine.flush();
      await vi.waitFor(() => expect(last().message).toBe("Description on Castleford Homes has changed since, so it was left alone."));
      expect(now(c.id)[a.id]).toBe("Theirs again");
    });

    it("a name is the same one whatever order the database keeps its parts in", async () => {
      await t.load(t.key("people"));
      const p = t.engine.rows(t.key("people")).rows[0]!.record, a = t.boot.attributes.find((x) => x.objectId === p.objectId && x.type === "name")!, real = t.backend.saveRecords.bind(t.backend);
      vi.spyOn(t.backend, "saveRecords").mockImplementationOnce(async (o, rows, s) => { await real(o, rows, s); now(p.id)[a.id] = { full: "Ana Reed", last: "Reed", first: "Ana" }; throw offline(); });
      await unheard(async () => {});
      await t.act.saveRecords(p.objectId, [{ id: p.id, values: { [a.id]: { first: "Ana", last: "Reed", full: "Ana Reed" } } }]).catch(() => {});
      t.toasts[0]!.run!(); await t.engine.flush(); await settle();
      expect(t.toasts).toHaveLength(1); // it's there: nothing to save, and nobody has changed it
    });

    it("no longer theirs to see: it says so, rather than that Kanbo can't be reached", async () => {
      await t.load(t.key("companies"));
      const c = t.rec("Castleford Homes"), a = t.attr("companies", "description");
      await lose(c.id, { [a.id]: "Mine" });
      t.backend.failNext("recordsById", new CrmError("CRM_FORBIDDEN", "You don't have access to do that. Ask a workspace admin."));
      t.toasts[0]!.run!(); await t.engine.flush();
      expect(last()).toEqual({ kind: "error", message: "You don't have access to do that. Ask a workspace admin." });
      expect(now(c.id)[a.id]).not.toBe("Mine");
    });

    it("when the database can't be asked, nothing is saved blind and it can be tried again", async () => {
      await t.load(t.key("companies"));
      const c = t.rec("Castleford Homes"), a = t.attr("companies", "description"), was = now(c.id)[a.id];
      await lose(c.id, { [a.id]: "Mine" });
      t.backend.failNext("recordsById", offline());
      t.toasts[0]!.run!(); await t.engine.flush();
      expect(now(c.id)[a.id]).toBe(was);
      expect(t.toasts).toHaveLength(2); expect(last()).toMatchObject({ message: "Kanbo couldn't be reached, so that wasn't saved.", label: "Try again" });
      last().run!(); await t.engine.flush();
      expect(now(c.id)[a.id]).toBe("Mine");
    });
  });

  it("can be taken back with ⌘Z, unless someone has changed it since", async () => {
    await t.load(t.key("companies"));
    const c = t.rec("Castleford Homes"), a = t.attr("companies", "description"), old = t.value(c.id, a.id);
    await t.act.setValue({ record: c, entry: null }, a.id, "One");
    undoLast();
    await vi.waitFor(() => expect(t.rec("Castleford Homes").values[a.id] ?? null).toBe(old));
    await t.act.setValue({ record: t.engine.peek(c.id)!, entry: null }, a.id, "Two");
    await t.backend.saveRecords(c.objectId, [{ id: c.id, values: { [a.id]: "Theirs" } }]);
    await vi.waitFor(() => expect(t.value(c.id, a.id)).toBe("Theirs"));
    expect(undoLast()).toBe(false); // so nobody is told it was undone
    await settle();
    expect(t.rec("Castleford Homes").values[a.id]).toBe("Theirs");
    expect(t.toasts).toEqual([{ kind: "note", message: "Description has changed since, so it was left alone." }]);
  });

  it("⌘Z says whose change it left alone", async () => {
    await t.load(t.key("companies"));
    const c = t.rec("Castleford Homes"), a = t.attr("companies", "description"), sam = t.boot.members.find((m) => m.id !== t.boot.me.id)!;
    await t.act.setValue({ record: c, entry: null }, a.id, "Mine");
    await t.backend.saveRecords(c.objectId, [{ id: c.id, values: { [a.id]: "Theirs" } }]);
    await vi.waitFor(() => expect(t.value(c.id, a.id)).toBe("Theirs"));
    const said = t.backend.space.changes; said[said.length - 1]!.actor = sam.id;
    expect(undoLast()).toBe(false);
    await vi.waitFor(() => expect(t.toasts).toEqual([{ kind: "note", message: `${sam.name.split(" ")[0]} has changed Description since, so it was left alone.` }]));
  });

  it("⌘Z before the save has come back takes back that change, not the one before it; a second one takes back the first", async () => {
    await t.load(t.key("companies"));
    const [c, d] = [t.rec("Castleford Homes"), t.rec("Stratum Software")], a = t.attr("companies", "description"), was = [c, d].map((r) => t.value(r.id, a.id));
    const now = () => [c, d].map((r) => t.value(r.id, a.id)), saved = () => [c, d].map((r) => t.backend.space.records.get(r.id)!.values[a.id] ?? null);
    await t.act.setValue({ record: c, entry: null }, a.id, "First");
    const gate = t.backend.hold("saveRecords"), saving = t.act.setValue({ record: d, entry: null }, a.id, "Second");
    expect(undoLast()).toBe("Description");
    expect(now()).toEqual(["First", was[1]]);           // at once, though the server hasn't answered
    expect(undoLast()).toBe("Description");
    expect(now()).toEqual(was);
    gate.release();
    await saving;
    await t.engine.flush();
    expect(now()).toEqual(was);
    expect(saved()).toEqual(was);
    expect(undoLast()).toBeNull();
    expect(t.toasts).toEqual([]);
  });

  it("a change that isn't saved leaves nothing for ⌘Z, and one taken back meanwhile isn't sent at all", async () => {
    await t.load(t.key("companies"));
    const c = t.rec("Castleford Homes"), a = t.attr("companies", "description"), old = t.value(c.id, a.id);
    t.backend.failNext("saveRecords", new CrmError("CRM_INVALID", "No."));
    await t.act.setValue({ record: c, entry: null }, a.id, "Refused").catch(() => {});
    expect(undoLast()).toBeNull();
    const gate = t.backend.hold("saveRecords"), sent = vi.spyOn(t.backend, "saveRecords"), saving = t.act.setValue({ record: c, entry: null }, a.id, "Refused too").catch(() => {});
    expect(undoLast()).toBe("Description");
    gate.fail(new CrmError("CRM_INVALID", "No."));
    await saving;
    await t.engine.flush();
    expect(t.value(c.id, a.id)).toBe(old);
    expect(sent.mock.calls.length).toBeLessThanOrEqual(1);
    expect(t.toasts.map((x) => x.message)).toEqual(["No.", "No."]);   // told once for each, and not about the taking back
  });

  it("⌘Z after the page has gone still works", async () => {
    await t.load(t.key("companies"));
    const c = t.rec("Castleford Homes"), a = t.attr("companies", "description"), old = t.value(c.id, a.id), gate = t.backend.hold("saveRecords"), saving = t.act.setValue({ record: c, entry: null }, a.id, "On my way out");
    t.engine.stop();
    expect(undoLast()).toBe("Description");
    gate.release();
    await saving;
    await t.engine.flush();
    expect(t.rec("Castleford Homes").values[a.id] ?? null).toBe(old);
  });

  it("⌘Z takes back a value the database tidied up", async () => {
    await t.load(t.key("companies"));
    const c = t.rec("Castleford Homes"), d = t.attr("companies", "domains"), had = t.value(c.id, d.id);
    await t.act.setValue({ record: t.engine.peek(c.id)!, entry: null }, d.id, ["https://CASTLEFORD-two.example/about"]);
    expect(t.value(c.id, d.id)).toEqual(["castleford-two.example"]);
    expect(undoLast()).toBe("Domains");
    await t.engine.flush();
    expect(t.rec("Castleford Homes").values[d.id] ?? null).toEqual(had);
    expect(t.toasts).toEqual([]);
  });

  it("does nothing when the value is the same", async () => {
    await t.load(t.key("companies"));
    const c = t.rec("Castleford Homes"), a = t.attr("companies", "description"), spy = vi.spyOn(t.backend, "saveRecords");
    await t.act.setValue({ record: c, entry: null }, a.id, c.values[a.id] ?? null);
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("the save queue", () => {
  it("saves changes to one record in the order they were made", async () => {
    await t.load(t.key("companies"));
    const c = t.rec("Castleford Homes"), a = t.attr("companies", "description"), sent: unknown[] = [];
    const real = t.backend.saveRecords; let answer = () => {}; const first = new Promise<void>((r) => { answer = r; });
    vi.spyOn(t.backend, "saveRecords").mockImplementation(async (o, rows, s) => { sent.push(rows[0]!.values[a.id]); if (sent.length === 1) await first; return real(o, rows, s); });
    const row = { record: c, entry: null };
    const all = [t.act.setValue(row, a.id, "1"), t.act.setValue(row, a.id, "2"), t.act.setValue(row, a.id, "3")];
    expect(t.value(c.id, a.id)).toBe("3");
    await settle();
    expect(sent).toEqual(["1"]); // the others wait their turn
    answer();
    await Promise.all(all);
    expect(sent).toEqual(["1", "2", "3"]);
    expect(t.rec("Castleford Homes").values[a.id]).toBe("3");
  });

  it("doesn't hold one record up for another", async () => {
    await t.load(t.key("companies"));
    const [one, two] = t.engine.rows(t.key("companies")).rows, a = t.attr("companies", "description"), gate = t.backend.hold("saveRecords");
    const slow = t.act.setValue(one!, a.id, "slow");
    await t.act.setValue(two!, a.id, "quick");
    expect(t.value(two!.record.id, a.id)).toBe("quick");
    gate.release();
    await slow;
  });

  it("a failed save lifts only its own change off", async () => {
    await t.load(t.key("companies"));
    const c = t.rec("Castleford Homes"), d = t.attr("companies", "description"), l = t.attr("companies", "linkedin"), row = { record: c, entry: null };
    const gate = t.backend.hold("saveRecords");
    const bad = t.act.setValue(row, d.id, "bad").catch(() => {}), good = t.act.setValue(row, l.id, "https://links.example/castleford");
    gate.fail(new CrmError("UNKNOWN", "No."));
    await Promise.all([bad, good]);
    expect(t.value(c.id, d.id)).toBe(c.values[d.id] ?? null);
    expect(t.value(c.id, l.id)).toBe("https://links.example/castleford");
  });

  it("sends a big save in pieces of 500, and says how far it got", async () => {
    const o = t.object("companies"), a = t.attr("companies", "name");
    const spy = vi.spyOn(t.backend, "saveRecords");
    const rows = Array.from({ length: 1100 }, (_, i) => ({ values: { [a.id]: `Batch ${i}` } }));
    const saved = await t.act.saveRecords(o.id, rows);
    expect(spy.mock.calls.map((c) => c[1].length)).toEqual([500, 500, 100]);
    expect(saved).toHaveLength(1100);
    let n = 0;
    spy.mockImplementation(async (_o, part) => { if (++n === 2) throw new CrmError("CRM_LIMIT", "Companies is full."); return { saved: part.map((r, i) => ({ ...saved[i]!, id: r.id! })), related: [] }; });
    await expect(t.act.saveRecords(o.id, saved.map((r) => ({ id: r.id, values: { [a.id]: "x" } })))).rejects.toMatchObject({ code: "CRM_LIMIT" });
    expect(n).toBe(2); // the third piece isn't sent after the second fails
    expect(t.toasts[t.toasts.length - 1]!.message).toBe("500 of 1,100 saved. Companies is full.");
  }, 20_000);
});

describe("new records", () => {
  it("appear at once, take their real id when saved, and answer to both", async () => {
    await t.load(t.key("companies"));
    const o = t.object("companies"), name = t.attr("companies", "name"), gate = t.backend.hold("saveRecords");
    const making = t.act.saveRecords(o.id, [{ values: { [name.id]: "Fernhill Studio" } }]);
    const temp = t.engine.rows(t.key("companies")).rows.find((r) => r.record.name === "Fernhill Studio")!.record;
    expect(temp.id).toMatch(/^tmp-/);
    gate.release();
    const [saved] = await making;
    expect(saved!.id).not.toMatch(/^tmp-/);
    expect(t.engine.peek(temp.id)).toBe(t.engine.peek(saved!.id));
    expect(t.engine.rows(t.key("companies")).rows.filter((r) => r.record.name === "Fernhill Studio")).toHaveLength(1);
  });

  it("can be edited before they're saved, without a flicker", async () => {
    await t.load(t.key("companies"));
    const o = t.object("companies"), name = t.attr("companies", "name"), d = t.attr("companies", "description");
    const first = t.backend.hold("saveRecords"), second = t.backend.hold("saveRecords");
    const making = t.act.saveRecords(o.id, [{ values: { [name.id]: "Fernhill Studio" } }]);
    const temp = t.engine.rows(t.key("companies")).rows.find((r) => r.record.name === "Fernhill Studio")!;
    const editing = t.act.setValue(temp, d.id, "Typed straight away");
    const seen: unknown[] = [];
    t.engine.onRows(t.key("companies"), () => { const r = t.engine.rows(t.key("companies")).rows.find((x) => x.record.name === "Fernhill Studio"); seen.push(r?.record.values[d.id] ?? null); });
    first.release();
    await making;
    expect(t.value(temp.record.id, d.id)).toBe("Typed straight away");
    second.release();
    await editing;
    expect(new Set(seen)).toEqual(new Set(["Typed straight away"]));
    expect(t.rec("Fernhill Studio").values[d.id]).toBe("Typed straight away");
  });

  it("stay deleted if they're deleted before they're saved", async () => {
    await t.load(t.key("companies"));
    const o = t.object("companies"), name = t.attr("companies", "name"), gate = t.backend.hold("saveRecords");
    const making = t.act.saveRecords(o.id, [{ values: { [name.id]: "Fernhill Studio" } }]);
    const temp = t.engine.rows(t.key("companies")).rows.find((r) => r.record.name === "Fernhill Studio")!.record;
    await t.act.deleteRecords([temp.id]);
    gate.release();
    await making;
    expect(t.engine.rows(t.key("companies")).rows.some((r) => r.record.name === "Fernhill Studio")).toBe(false);
    await t.engine.flush();
    expect(() => t.rec("Fernhill Studio")).toThrow();
  });

  it("vanish again when they can't be saved, and what was built on them says so", async () => {
    await t.load(t.key("deals"));
    const o = t.object("deals"), name = t.attr("deals", "name"), v = t.attr("deals", "value"), gate = t.backend.hold("saveRecords");
    const making = t.act.saveRecords(o.id, [{ values: { [name.id]: "Half a deal", [t.attr("deals", "stage").id]: null } }]).catch((e: unknown) => e);
    const temp = t.engine.rows(t.key("deals")).rows.find((r) => r.record.name === "Half a deal")!;
    const editing = t.act.setValue(temp, v.id, 100).catch((e: unknown) => e);
    gate.release();
    expect(await making).toMatchObject({ code: "CRM_REQUIRED", message: "Stage is required." });
    expect(await editing).toMatchObject({ code: "CRM_NOT_FOUND" });
    expect(t.engine.rows(t.key("deals")).rows.some((r) => r.record.name === "Half a deal")).toBe(false);
  });

  it("can be linked to before they're saved", async () => {
    await Promise.all([t.load(t.key("companies")), t.load(t.key("people"))]);
    const name = t.attr("companies", "name"), company = t.attr("people", "company"), gate = t.backend.hold("saveRecords");
    const making = t.act.saveRecords(t.object("companies").id, [{ values: { [name.id]: "Fernhill Studio" } }]);
    const temp = t.engine.rows(t.key("companies")).rows.find((r) => r.record.name === "Fernhill Studio")!.record;
    const person = t.engine.rows(t.key("people")).rows[0]!;
    const linking = t.act.setValue(person, company.id, [temp.id]);
    gate.release();
    const [saved] = await making;
    await linking;
    expect(t.value(person.record.id, company.id)).toEqual([saved!.id]);
  });
});

describe("relationships", () => {
  it("shows both sides at once, and a person moves from one company to another", async () => {
    await Promise.all([t.load(t.key("companies")), t.load(t.key("people"))]);
    const company = t.attr("people", "company"), team = t.attr("companies", "team");
    const person = t.engine.rows(t.key("people")).rows.find((r) => (r.record.values[company.id] as string[] | undefined)?.length)!;
    const from = (person.record.values[company.id] as string[])[0]!, to = t.engine.rows(t.key("companies")).rows.find((r) => r.record.id !== from)!.record.id;
    const gate = t.backend.hold("saveRecords");
    const saving = t.act.setValue(person, company.id, [to]);
    expect(t.value(to, team.id)).toContain(person.record.id);
    expect(t.value(from, team.id) ?? []).not.toContain(person.record.id);
    gate.release();
    await saving;
    expect(t.value(to, team.id)).toContain(person.record.id);
    expect((t.backend.space.records.get(from)!.values[team.id] as string[] | undefined) ?? []).not.toContain(person.record.id);
  });

  it("puts both sides back when the save fails", async () => {
    await Promise.all([t.load(t.key("companies")), t.load(t.key("people"))]);
    const company = t.attr("people", "company"), team = t.attr("companies", "team");
    const person = t.engine.rows(t.key("people")).rows.find((r) => (r.record.values[company.id] as string[] | undefined)?.length)!;
    const from = (person.record.values[company.id] as string[])[0]!, to = t.engine.rows(t.key("companies")).rows.find((r) => r.record.id !== from)!.record.id;
    const was = [t.value(from, team.id), t.value(to, team.id)];
    t.backend.failNext("saveRecords");
    await t.act.setValue(person, company.id, [to]).catch(() => {});
    expect([t.value(from, team.id), t.value(to, team.id)]).toEqual(was);
    expect(t.value(person.record.id, company.id)).toEqual([from]);
  });
});

describe("a cell that holds several", () => {
  /** a company with the first of its categories chosen, on a screen that hears nothing more from anybody else */
  const deaf = async () => {
    await t.load(t.key("companies"));
    const c = t.rec("Castleford Homes"), a = t.attr("companies", "categories"), ids = a.config.options!.map((o) => o.id);
    await t.backend.saveRecords(c.objectId, [{ id: c.id, values: { [a.id]: [ids[0]!] } }]);
    await vi.waitFor(() => expect(t.value(c.id, a.id)).toEqual([ids[0]]));
    t.engine.stop();
    return { c, a, ids, theirs: (v: string[]) => t.backend.saveRecords(c.objectId, [{ id: c.id, values: { [a.id]: v } }]), mine: (v: string[] | null) => t.act.setValue({ record: t.engine.peek(c.id)!, entry: null }, a.id, v), now: () => t.rec("Castleford Homes").values[a.id] ?? null };
  };

  it("keeps what a teammate added a moment before, though it hadn't arrived here", async () => {
    const { c, a, ids: [one, two, three], theirs, mine, now } = await deaf();
    await theirs([one!, two!]);
    await mine([one!, three!]);
    expect(now()).toEqual([one, two, three]);
    expect(t.value(c.id, a.id)).toEqual([one, two, three]);
  });

  it("takes off only what was taken off here", async () => {
    const { ids: [one, two], theirs, mine, now } = await deaf();
    await theirs([one!, two!]);
    await mine(null);
    expect(now()).toEqual([two]);
  });

  it("shows a teammate's addition under a change that's still being saved", async () => {
    await t.load(t.key("companies"));
    const c = t.rec("Castleford Homes"), a = t.attr("companies", "categories"), [one, two, three] = a.config.options!.map((o) => o.id);
    await t.backend.saveRecords(c.objectId, [{ id: c.id, values: { [a.id]: [one!] } }]);
    await vi.waitFor(() => expect(t.value(c.id, a.id)).toEqual([one]));
    const gate = t.backend.hold("saveRecords"), was = t.engine.peek(c.id)!, saving = t.act.setValue({ record: was, entry: null }, a.id, [one!, three!]);
    t.engine.receive({ type: "records", objectId: c.objectId, deleted: [], upserted: [{ ...was, values: { ...was.values, [a.id]: [one!, two!] }, updatedAt: new Date(Date.now() + 5).toISOString() }] });
    expect(t.value(c.id, a.id)).toEqual([one, two, three]);
    gate.fail(new CrmError("UNKNOWN", "No."));
    await saving.catch(() => {});
    expect(t.value(c.id, a.id)).toEqual([one, two]);
  });

  it("⌘Z takes back what was added here, and leaves a teammate's", async () => {
    const { ids: [one, two, three], theirs, mine, now } = await deaf();
    await theirs([one!, two!]);
    await mine([one!, three!]);
    undoLast();
    await vi.waitFor(() => expect(now()).toEqual([one, two]));
  });

  it("trying again after a lost connection says what it began from the first time", async () => {
    const { ids: [one, two, three], theirs, mine, now } = await deaf();
    t.backend.failNext("saveRecords", new CrmError("OFFLINE", "Offline."));
    await mine([one!, three!]).catch(() => {});
    await theirs([one!, two!]);
    t.toasts[0]!.run!();
    await t.engine.flush();
    expect(now()).toEqual([one, two, three]);
  });

  it("the main address stays the one that was made main, with a teammate's new one after it", async () => {
    await t.load(t.key("people"));
    const p = t.engine.rows(t.key("people")).rows[0]!.record, a = t.attr("people", "email_addresses");
    await t.backend.saveRecords(p.objectId, [{ id: p.id, values: { [a.id]: ["a@acorn.example", "b@acorn.example"] } }]);
    await vi.waitFor(() => expect(t.value(p.id, a.id)).toEqual(["a@acorn.example", "b@acorn.example"]));
    t.engine.stop();
    await t.backend.saveRecords(p.objectId, [{ id: p.id, values: { [a.id]: ["a@acorn.example", "b@acorn.example", "c@acorn.example"] } }]);
    await t.act.setValue({ record: t.engine.peek(p.id)!, entry: null }, a.id, ["b@acorn.example", "a@acorn.example"]);
    expect(t.value(p.id, a.id)).toEqual(["b@acorn.example", "a@acorn.example", "c@acorn.example"]);
  });

  it("the people linked to a company: two teammates link one each, and both stay", async () => {
    await Promise.all([t.load(t.key("companies")), t.load(t.key("people"))]);
    const c = t.rec("Castleford Homes"), team = t.attr("companies", "team"), had = (t.value(c.id, team.id) as string[] | null) ?? [];
    const [ann, bob] = t.engine.rows(t.key("people")).rows.map((r) => r.record.id).filter((id) => !had.includes(id));
    t.engine.stop();
    await t.backend.saveRecords(c.objectId, [{ id: c.id, values: { [team.id]: [...had, ann!] } }]);
    await t.act.setValue({ record: t.engine.peek(c.id)!, entry: null }, team.id, [...had, bob!]);
    expect(t.rec("Castleford Homes").values[team.id]).toEqual([...had, ann, bob]);
    expect(t.backend.space.records.get(ann!)!.values[t.attr("people", "company").id]).toEqual([c.id]);
  });

  it("in a list's own details too", async () => {
    const list = t.boot.lists.find((l) => t.boot.attributes.some((a) => a.listId === l.id && a.type === "select"))!;
    const [made] = await t.backend.saveAttribute({ listId: list.id, title: "Tags", type: "select", multi: true, config: { options: ["One", "Two", "Three"].map((title) => ({ id: title.toLowerCase(), title, color: "teal" as const })) } }) as [Attribute];
    await t.engine.reloadModel();
    await t.load(`l:${list.id}`);
    const row = t.engine.rows(`l:${list.id}`).rows[0]!;
    t.engine.stop();
    await t.backend.saveEntries(list.id, [{ id: row.entry!.id, values: { [made.id]: ["one"] } }]);
    await t.act.setValue(row, made.id, ["two"]);
    expect(t.backend.space.entries.get(row.entry!.id)!.values[made.id]).toEqual(["one", "two"]);
    expect(t.engine.rows(`l:${list.id}`).rows[0]!.entry!.values[made.id]).toEqual(["one", "two"]);
    undoLast();
    await vi.waitFor(() => expect(t.backend.space.entries.get(row.entry!.id)!.values[made.id]).toEqual(["one"]));
  });
});

describe("other people's changes", () => {
  it("land on the screen as they happen", async () => {
    await t.load(t.key("companies"));
    const c = t.rec("Castleford Homes"), a = t.attr("companies", "description");
    await t.backend.saveRecords(c.objectId, [{ id: c.id, values: { [a.id]: "From Maya" } }]);
    await vi.waitFor(() => expect(t.row(t.key("companies"), c.id)!.record.values[a.id]).toBe("From Maya"));
  });

  it("never overwrite a cell whose own save is still on its way", async () => {
    await t.load(t.key("companies"));
    const c = t.rec("Castleford Homes"), d = t.attr("companies", "description"), l = t.attr("companies", "linkedin"), gate = t.backend.hold("saveRecords");
    const saving = t.act.setValue({ record: c, entry: null }, d.id, "Mine");
    t.engine.receive({ type: "records", objectId: c.objectId, deleted: [], upserted: [{ ...c, values: { ...c.values, [d.id]: "Theirs", [l.id]: "https://links.example/x" }, updatedAt: new Date(Date.now() + 5).toISOString() }] });
    expect(t.value(c.id, d.id)).toBe("Mine");
    expect(t.value(c.id, l.id)).toBe("https://links.example/x"); // the cell beside it does change
    gate.fail(new CrmError("UNKNOWN", "No."));
    await saving.catch(() => {});
    expect(t.value(c.id, d.id)).toBe("Theirs"); // and once ours is lifted off, theirs is what's true
  });

  it("arriving late don't undo a newer save", async () => {
    await t.load(t.key("companies"));
    const c = t.rec("Castleford Homes"), a = t.attr("companies", "description");
    await t.act.setValue({ record: c, entry: null }, a.id, "Newest");
    t.engine.receive({ type: "records", objectId: c.objectId, deleted: [], upserted: [{ ...c, values: { ...c.values, [a.id]: "Old echo" } }] });
    expect(t.value(c.id, a.id)).toBe("Newest");
  });

  it("tell versions apart by the microsecond", async () => {
    await t.load(t.key("companies"));
    const c = t.rec("Castleford Homes"), a = t.attr("companies", "description"), at = "2031-01-01T10:00:00.123";
    const send = (v: string, us: string) => t.engine.receive({ type: "records", objectId: c.objectId, deleted: [], upserted: [{ ...c, values: { [a.id]: v }, updatedAt: `${at}${us}Z` }] });
    send("later", "456"); send("earlier", "455");
    expect(t.value(c.id, a.id)).toBe("later");
  });

  it("a deleted record doesn't come back with a late update", async () => {
    await t.load(t.key("companies"));
    const c = t.rec("Castleford Homes");
    t.backend.space.records.delete(c.id);
    t.engine.receive({ type: "records", objectId: c.objectId, deleted: [c.id], upserted: [] });
    t.engine.receive({ type: "records", objectId: c.objectId, deleted: [], upserted: [{ ...c, updatedAt: new Date(Date.now() + 1000).toISOString() }] });
    expect(t.engine.peek(c.id)).toBeUndefined();
    open(c.id);
    await vi.waitFor(() => expect(t.engine.recordState(c.id).state).toBe("error"));
  });

  it("one that was deleted and put back is there when it's opened", async () => {
    await t.load(t.key("companies"));
    const c = t.rec("Castleford Homes");
    t.engine.receive({ type: "records", objectId: c.objectId, deleted: [c.id], upserted: [] });
    const page = open(c.id);
    await vi.waitFor(() => expect(page.name()).toBe("Castleford Homes"));
    expect(page.states).not.toContain("error");
  });

  it("a new notice counts as unread", async () => {
    const was = t.engine.crm().unread;
    t.engine.receive({ type: "notice", notice: { id: "n", workspaceId: WS, userId: t.boot.me.id, kind: "workflow", title: "Hello", body: "", link: "/crm", actor: null, readAt: null, createdAt: new Date().toISOString() } });
    expect(t.engine.crm().unread).toBe(was + 1);
    await t.engine.crm().backend.markNoticesRead("all");
    expect(t.engine.crm().unread).toBe(0);
  });
});

/** what a page open on it does: listens, asks for it, and hears each state in turn */
function open(id: string) {
  const states: string[] = [t.engine.recordState(id).state], look = () => { const s = t.engine.recordState(id); states.push(s.record ? s.record.name : s.state); };
  const close = t.engine.onRecord(id, look); t.engine.want([id]);
  return { states, close, name: () => t.engine.recordState(id).record?.name };
}

describe("a record somebody else merges into another", () => {
  const two = async () => { const id = t.object("companies").id; const [a, b] = (await t.backend.saveRecords(id, ["Kept Ltd", "Dropped Ltd"].map((n) => ({ values: { [t.attr("companies", "name").id]: n } })))).saved; return [a!, b!] as const; };

  it("turns into the one that was kept where it's open, without ever saying it's gone; and so does whatever is merged after it", async () => {
    await t.load(t.key("companies"));
    const [kept, dropped] = await two(), page = open(dropped.id), last = (await two())[0];
    expect(page.name()).toBe("Dropped Ltd"); page.states.length = 0;
    await t.backend.mergeRecords(kept.id, dropped.id, {});
    await vi.waitFor(() => expect(page.name()).toBe("Kept Ltd"));
    expect(new Set(page.states)).toEqual(new Set(["Kept Ltd"])); // straight from one to the other
    expect(t.row(t.key("companies"), dropped.id)).toBeUndefined();
    await t.backend.saveRecords(kept.objectId, [{ id: last.id, values: { [t.attr("companies", "name").id]: "Last Ltd" } }]);
    await t.backend.mergeRecords(last.id, kept.id, {});
    await vi.waitFor(() => expect(page.name()).toBe("Last Ltd"));
    expect(t.engine.peek(kept.id)?.id).toBe(last.id);
  });

  it("keeps its places in lists, with the one that was kept", async () => {
    const list = t.boot.lists.find((l) => l.objectId === t.object("companies").id)!, key = `l:${list.id}`;
    await t.load(t.key("companies")); await t.load(key);
    const [kept, dropped] = await two(), [entry] = await t.backend.saveEntries(list.id, [{ recordId: dropped.id }]);
    await vi.waitFor(() => expect(t.row(key, entry!.id)?.record.id).toBe(dropped.id));
    await t.backend.mergeRecords(kept.id, dropped.id, {});
    await vi.waitFor(() => expect(t.row(key, entry!.id)?.record.id).toBe(kept.id));
    // and the news in the other order: the record goes first, its place in the list says where it is now a moment later
    const [k2, d2] = await two(), [e2] = await t.backend.saveEntries(list.id, [{ recordId: d2.id }]); await vi.waitFor(() => expect(t.row(key, e2!.id)).toBeDefined());
    t.engine.receive({ type: "records", objectId: k2.objectId, upserted: [], deleted: [d2.id] });
    t.engine.receive({ type: "entries", listId: list.id, upserted: [{ ...e2!, recordId: k2.id, updatedAt: new Date(Date.now() + 1000).toISOString() }], deleted: [] });
    expect(t.row(key, e2!.id)?.record.id).toBe(k2.id);
  });

  it("brings what had been read around it, so nothing that's open on it blinks", async () => {
    await t.load(t.key("companies"));
    const [kept, dropped] = await two(), page = open(dropped.id), key = (id: string) => `rec:notes:${id}:`;
    const read = (id: string) => t.engine.onSide(key(id), () => {}, (b) => b.notes({ recordId: id }), { recordId: id, what: "notes" });
    const titles = (id: string) => (t.engine.side(key(id)).data as { title: string }[] | undefined)?.map((n) => n.title);
    await t.backend.saveNote({ recordId: kept.id, title: "On Kept" }); await t.backend.saveNote({ recordId: dropped.id, title: "On Dropped" });
    const offs = [read(kept.id), read(dropped.id)]; await vi.waitFor(() => expect([titles(kept.id), titles(dropped.id)]).toEqual([["On Kept"], ["On Dropped"]])); offs.forEach((off) => off());
    await t.backend.mergeRecords(kept.id, dropped.id, {}); await vi.waitFor(() => expect(page.name()).toBe("Kept Ltd"));
    expect([...titles(kept.id)!].sort()).toEqual(["On Dropped", "On Kept"]); // (read again already on a slow day, and then it's the latest first)
    await t.backend.saveNote({ recordId: kept.id, title: "Since" }); read(kept.id);
    await vi.waitFor(() => expect(titles(kept.id)).toHaveLength(3)); // and read again when it's next looked at
    const [other, last] = await two(), before = open(last.id); read(last.id); await t.backend.saveNote({ recordId: last.id, title: "First here" });
    await vi.waitFor(() => expect(titles(last.id)).toEqual(["First here"]));
    await t.backend.mergeRecords(other.id, last.id, {}); await vi.waitFor(() => expect(before.name()).toBe("Kept Ltd"));
    expect(t.engine.side(key(other.id))).toMatchObject({ state: "ready", data: [{ title: "First here" }] }); // never read before: these will do meanwhile
  });

  it("is looked for when it's opened later: from a link, or an address from before", async () => {
    await t.load(t.key("companies"));
    const [kept, dropped] = await two(); await vi.waitFor(() => expect(t.row(t.key("companies"), dropped.id)).toBeDefined());
    await t.backend.mergeRecords(kept.id, dropped.id, {});
    await vi.waitFor(() => expect(t.row(t.key("companies"), dropped.id)).toBeUndefined());
    const later = open(dropped.id); await vi.waitFor(() => expect(later.name()).toBe("Kept Ltd"));
    expect(later.states).not.toContain("error");
    // a tab that was never here before
    const fresh = new CrmEngine(WS, t.backend, { error: () => {}, success: () => {}, action: () => {} }, t.boot), was = t.engine; t.engine = fresh;
    const page = open(dropped.id); await vi.waitFor(() => expect(page.name()).toBe("Kept Ltd"));
    expect(page.states).not.toContain("error");
    t.engine = was; fresh.stop();
  });

  it("says it isn't there when it was deleted, when the one that was kept isn't theirs to see, and when the server can't say", async () => {
    await t.load(t.key("companies"));
    const [kept, dropped] = await two(), [a, b] = await two(), ask = vi.spyOn(t.backend, "mergedInto"), page = open(b.id);
    await t.backend.deleteRecords([b.id]); await vi.waitFor(() => expect(page.states.slice(-1)[0]).toBe("error"));
    ask.mockResolvedValueOnce({}); await t.backend.mergeRecords(kept.id, dropped.id, {});
    const shut = open(dropped.id); await vi.waitFor(() => expect(shut.states.slice(-1)[0]).toBe("error"));
    ask.mockRejectedValueOnce(new CrmError("NOT_READY", "Not yet.")); const old = open(a.id); await t.backend.mergeRecords(kept.id, a.id, {}); await vi.waitFor(() => expect(old.states.slice(-1)[0]).toBe("error"));
    expect(t.toasts).toEqual([]);
    // back online: it's asked again, and found
    t.engine.resync(); await vi.waitFor(() => expect(old.name()).toBe("Kept Ltd"));
  });

  it("what was being written on it is about the one that was kept; a delete that was meant for it isn't", async () => {
    await t.load(t.key("companies"));
    const [kept, dropped] = await two(), page = open(dropped.id), b = t.engine.crm().backend;
    await t.backend.mergeRecords(kept.id, dropped.id, {}); await vi.waitFor(() => expect(page.name()).toBe("Kept Ltd"));
    const note = await b.saveNote({ recordId: dropped.id, linkedIds: [dropped.id, kept.id], title: "Begun before", body: [], text: "" });
    expect([note.recordId, note.linkedIds]).toEqual([kept.id, [kept.id]]);
    expect((await b.saveComment({ recordId: dropped.id, body: "Me too" })).recordId).toBe(kept.id);
    await t.act.deleteRecords([dropped.id]); await b.deleteRecords([dropped.id]); await t.engine.flush();
    expect(t.toasts).toEqual([]);
    expect((await t.backend.recordsById([kept.id])).map((r) => r.name)).toEqual(["Kept Ltd"]);
    await t.act.deleteRecords([kept.id]); await t.engine.flush();
    expect(t.toasts.map((x) => x.message)).toEqual(["Deleted Kept Ltd"]);
  });
});

describe("deleting", () => {
  it("hides at once, and Undo brings it back without the server ever knowing", async () => {
    await t.load(t.key("companies"));
    const c = t.rec("Castleford Homes"), spy = vi.spyOn(t.backend, "deleteRecords");
    await t.act.deleteRecords([c.id]);
    expect(t.row(t.key("companies"), c.id)).toBeUndefined();
    expect(t.toasts[0]).toMatchObject({ message: "Deleted Castleford Homes", label: "Undo" });
    t.toasts[0]!.run!();
    expect(t.row(t.key("companies"), c.id)).toBeDefined();
    t.toasts[0]!.expire!(); // the toast going away afterwards changes nothing
    await t.engine.flush();
    expect(spy).not.toHaveBeenCalled();
  });

  it("happens for real once the toast has gone, or when the CRM is left", async () => {
    await t.load(t.key("companies"));
    await t.act.deleteRecords([t.rec("Castleford Homes").id]);
    t.toasts[0]!.expire!();
    await t.engine.flush();
    expect(() => t.rec("Castleford Homes")).toThrow();
    const other = t.engine.rows(t.key("companies")).rows[0]!.record;
    await t.act.deleteRecords([other.id]);
    t.engine.stop();
    await t.engine.flush();
    expect(t.backend.space.records.has(other.id)).toBe(false);
  });

  it("comes back if it's refused", async () => {
    await t.load(t.key("companies"));
    const c = t.rec("Castleford Homes");
    t.backend.failNext("deleteRecords", new CrmError("CRM_FORBIDDEN", "You can see these records but not delete them."));
    await t.act.deleteRecords([c.id]);
    await t.engine.flush();
    expect(t.row(t.key("companies"), c.id)).toBeDefined();
    expect(t.toasts[t.toasts.length - 1]).toEqual({ kind: "error", message: "You can see these records but not delete them." });
  });

  it("takes entries out of a list but leaves the records", async () => {
    const l = t.boot.lists[0]!, k = `l:${l.id}`;
    await t.load(k);
    const row = t.engine.rows(k).rows[0]!;
    await t.act.deleteEntries(l.id, [row.entry!.id]);
    expect(t.row(k, row.entry!.id)).toBeUndefined();
    await t.engine.flush();
    expect(t.backend.space.entries.has(row.entry!.id)).toBe(false);
    expect(t.engine.peek(row.record.id)).toBeDefined();
  });
});

describe("bulk edits", () => {
  it("say what they did, and Undo puts every record back as it was", async () => {
    await t.load(t.key("deals"));
    const rows = t.engine.rows(t.key("deals")).rows.slice(0, 3), a = t.attr("deals", "value"), was = rows.map((r) => r.record.values[a.id] ?? null);
    await t.act.saveRecords(t.object("deals").id, rows.map((r) => ({ id: r.record.id, values: { [a.id]: 123456 } })), { undo: true });
    expect(t.toasts[0]).toMatchObject({ message: "Updated 3 deals", label: "Undo" });
    t.toasts[0]!.run!();
    await t.engine.flush();
    expect(rows.map((r) => t.value(r.record.id, a.id))).toEqual(was);
  });

  it("Undo leaves alone what a teammate has changed since, and says how many", async () => {
    await t.load(t.key("deals"));
    const rows = t.engine.rows(t.key("deals")).rows.slice(0, 3), a = t.attr("deals", "value"), was = rows.map((r) => r.record.values[a.id] ?? null);
    await t.act.saveRecords(t.object("deals").id, rows.map((r) => ({ id: r.record.id, values: { [a.id]: 123456 } })), { undo: true });
    await t.backend.saveRecords(t.object("deals").id, [{ id: rows[1]!.record.id, values: { [a.id]: 777 } }]);
    await vi.waitFor(() => expect(t.value(rows[1]!.record.id, a.id)).toBe(777));
    t.toasts[0]!.run!();
    await t.engine.flush();
    expect(rows.map((r) => t.value(r.record.id, a.id))).toEqual([was[0], 777, was[2]]);
    await vi.waitFor(() => expect(t.toasts[1]).toEqual({ kind: "note", message: `Value on ${rows[1]!.record.name} has changed since, so it was left alone.` }));
  });

  it("⌘Z takes a bulk edit back before it's saved, and then nothing says it was done", async () => {
    await t.load(t.key("deals"));
    const rows = t.engine.rows(t.key("deals")).rows.slice(0, 3), a = t.attr("deals", "value"), was = rows.map((r) => r.record.values[a.id] ?? null), gate = t.backend.hold("saveRecords");
    const saving = t.act.saveRecords(t.object("deals").id, rows.map((r) => ({ id: r.record.id, values: { [a.id]: 123456 } })), { undo: true });
    expect(undoLast()).toBe("Updated 3 deals");
    expect(rows.map((r) => t.value(r.record.id, a.id))).toEqual(was);
    gate.release();
    await saving;
    await t.engine.flush();
    expect(rows.map((r) => t.backend.space.records.get(r.record.id)!.values[a.id] ?? null)).toEqual(was);
    expect(t.toasts).toEqual([]);
  });

  it("⌘Z takes a new record away again, before it's there and after", async () => {
    const o = t.object("companies"), name = t.attr("companies", "name");
    await t.load(t.key("companies"));
    const n = t.backend.space.records.size, gate = t.backend.hold("saveRecords"), saving = t.act.saveRecords(o.id, [{ values: { [name.id]: "Too soon Ltd" } }], { undo: true });
    expect(undoLast()).toBe("Added Too soon Ltd");
    gate.release();
    await saving;
    await t.engine.flush();
    expect(t.backend.space.records.size).toBe(n);
    expect(t.toasts).toEqual([]);
    await t.act.saveRecords(o.id, [{ values: { [name.id]: "Second thoughts Ltd" } }], { undo: true });
    expect(t.toasts).toMatchObject([{ message: "Added Second thoughts Ltd", label: "Undo" }]);
    expect(undoLast()).toBe("Added Second thoughts Ltd");
    await t.engine.flush();
    expect(t.backend.space.records.size).toBe(n);
  });

  it("several saves as one change: one ⌘Z for all of it, places in a list too, and what a teammate moved on stays", async () => {
    const l = t.boot.lists[0]!, k = `l:${l.id}`, own = t.boot.attributes.find((a) => a.listId === l.id && a.type === "status")!, d = t.boot.attributes.find((a) => a.objectId === l.objectId && a.slug === "description")!;
    await t.load(k);
    const [x, y] = t.engine.rows(k).rows, stages = own.config.options!.filter((o) => !o.archived).map((o) => o.id), at = (r: typeof x) => t.engine.rows(k).rows.find((q) => q.entry!.id === r!.entry!.id)!;
    const was = [x!, y!].map((r) => ({ stage: r.entry!.values[own.id], position: r.entry!.position, words: r.record.values[d.id] ?? null })), to = stages.find((s) => s !== was[0]!.stage && s !== was[1]!.stage)!;
    const move = () => t.act.asOne("Moved two", { entries: [{ listId: l.id, rows: [{ id: x!.entry!.id, position: 7, values: { [own.id]: to } }, { id: y!.entry!.id, position: 8, values: { [own.id]: to } }] }], records: [{ objectId: l.objectId, rows: [{ id: x!.record.id, values: { [d.id]: "Moved" } }] }] });
    const one = move();
    expect(await one.saved).toBe("all");
    expect([at(x).entry!.position, at(x).entry!.values[own.id], at(x).record.values[d.id]]).toEqual([7, to, "Moved"]);
    expect(undoLast()).toBe("Moved two");
    await t.engine.flush();
    const now = () => [x!, y!].map((r) => ({ stage: at(r).entry!.values[own.id], position: at(r).entry!.position, words: at(r).record.values[d.id] ?? null }));
    expect(now()).toEqual(was);
    await move().saved;
    await t.backend.saveEntries(l.id, [{ id: y!.entry!.id, position: 99, values: { [own.id]: stages.find((s) => s !== to)! } }]);
    await vi.waitFor(() => expect(at(y).entry!.position).toBe(99));
    expect(undoLast()).toBe("Moved two");
    await t.engine.flush();
    expect(now()).toEqual([was[0], { ...was[1], position: 99, stage: stages.find((s) => s !== to)! }]);
    await vi.waitFor(() => expect(t.toasts.map((m) => m.message)).toEqual([`${own.title} on ${y!.record.name} has changed since, so it was left alone.`]));
  });

  it("none of it saved: nothing to take back, and `saved` says so", async () => {
    await t.load(t.key("deals"));
    const r = t.engine.rows(t.key("deals")).rows[0]!, a = t.attr("deals", "value");
    t.backend.failNext("saveRecords");
    expect(await t.act.asOne("Changed 1 cell", { records: [{ objectId: r.record.objectId, rows: [{ id: r.record.id, values: { [a.id]: 1 } }] }] }).saved).toBe("none");
    expect(undoLast()).toBeNull();
  });

  it("Undo also returns people to the company they were taken from", async () => {
    await Promise.all([t.load(t.key("companies")), t.load(t.key("people"))]);
    const company = t.attr("people", "company"), team = t.attr("companies", "team");
    const person = t.engine.rows(t.key("people")).rows.find((r) => (r.record.values[company.id] as string[] | undefined)?.length)!.record;
    const from = (person.values[company.id] as string[])[0]!, to = t.engine.rows(t.key("companies")).rows.find((r) => r.record.id !== from)!.record;
    await t.act.saveRecords(to.objectId, [{ id: to.id, values: { [team.id]: [...((to.values[team.id] as string[]) ?? []), person.id] } }], { undo: true });
    expect(t.value(person.id, company.id)).toEqual([to.id]);
    t.toasts[0]!.run!();
    await t.engine.flush();
    await vi.waitFor(() => expect(t.backend.space.records.get(person.id)!.values[company.id]).toEqual([from]));
  });
});

describe("closing the tab with an Undo still on offer", () => {
  const KEY = () => `kanbo-crm-deletes:${WS}:${t.boot.me.id}`;
  it("writes the delete down and sends it in a way that outlives the page; the next opening finishes it if that failed", async () => {
    await t.load(t.key("companies"));
    const c = t.rec("Castleford Homes"), sent = vi.fn();
    t.backend.deleteOnLeave = sent;
    await t.act.deleteRecords([c.id]);
    expect(localStorage.getItem(KEY())).toBeNull(); // another tab opening now mustn't take the Undo away
    const gate = t.backend.hold("deleteRecords");
    window.dispatchEvent(new Event("pagehide"));
    expect(sent).toHaveBeenCalledWith("record", null, [c.id]);
    expect(JSON.parse(localStorage.getItem(KEY())!)).toMatchObject([{ kind: "record", ids: [c.id] }]);
    gate.fail(new CrmError("OFFLINE", "The page went before it was sent."));
    await t.engine.flush();
    expect(localStorage.getItem(KEY())).not.toBeNull();
    const next = new CrmEngine(WS, t.backend, { error: () => {}, success: () => {}, action: () => {} }, t.boot);
    next.start();
    await next.flush();
    expect(t.backend.space.records.has(c.id)).toBe(false);
    expect(localStorage.getItem(KEY())).toBeNull();
    next.stop();
  });
  it("covers one already on its way, whose toast has gone, and forgets it once it's done or undone", async () => {
    const c = t.rec("Castleford Homes"), d = t.rec("Stratum Software"), sent = vi.fn();
    t.backend.deleteOnLeave = sent;
    const gate = t.backend.hold("deleteRecords");
    await t.act.deleteRecords([c.id]);
    t.toasts[t.toasts.length - 1]!.expire!();            // sent the ordinary way, not answered
    await t.act.deleteRecords([d.id]);
    t.toasts[t.toasts.length - 1]!.run!();               // taken back
    window.dispatchEvent(new Event("pagehide"));
    expect(sent.mock.calls).toEqual([["record", null, [c.id]]]);
    gate.release();
    await t.engine.flush();
    expect(localStorage.getItem(KEY())).toBeNull();
    sent.mockClear();
    window.dispatchEvent(new Event("pagehide"));
    expect(sent).not.toHaveBeenCalled();
    expect(t.backend.space.records.has(d.id)).toBe(true);
  });
  it("lets go of one from days ago", async () => {
    const c = t.rec("Castleford Homes");
    localStorage.setItem(KEY(), JSON.stringify([{ kind: "record", listId: null, ids: [c.id], at: Date.now() - 3 * 86_400_000 }]));
    t.engine.stop(); t.engine.start();
    await t.engine.flush();
    expect(t.backend.space.records.has(c.id)).toBe(true);
    expect(localStorage.getItem(KEY())).toBeNull();
  });
});

describe("a change still being saved as the page closes", () => {
  it("is sent once more in a way that outlives the page: each record once, with the last that was said of it", async () => {
    await t.load(t.key("companies"));
    const [c, d] = [t.rec("Castleford Homes"), t.rec("Stratum Software")], a = t.attr("companies", "description"), sent = vi.fn();
    t.backend.saveOnLeave = sent;
    const gate = t.backend.hold("saveRecords");
    const all = [t.act.setValue({ record: c, entry: null }, a.id, "First"), t.act.setValue({ record: c, entry: null }, a.id, "Second"), t.act.saveRecords(d.objectId, [{ id: d.id, values: { [a.id]: "Other" } }], { source: "import" })];
    window.dispatchEvent(new Event("pagehide"));
    expect(sent.mock.calls).toEqual([
      ["record", c.objectId, [{ id: c.id, values: { [a.id]: "Second" } }], undefined],
      ["record", d.objectId, [{ id: d.id, values: { [a.id]: "Other" } }], "import"],
    ]);
    gate.release(); await Promise.all(all);
    sent.mockClear(); window.dispatchEvent(new Event("pagehide"));
    expect(sent).not.toHaveBeenCalled();                 // answered: nothing left to send
  });
  it("one thing added and taken off again: it's off, whether the first of the two got there or not", async () => {
    await t.load(t.key("people"));
    const p = t.engine.rows(t.key("people")).rows[0]!.record, a = t.boot.attributes.find((x) => x.objectId === p.objectId && x.type === "email" && x.multi)!, had = (p.values[a.id] as string[] | null) ?? [];
    const sent = vi.fn<(k: string, o: string, rows: { values: Values; from?: Values }[]) => void>(); t.backend.saveOnLeave = sent as never;
    const gate = t.backend.hold("saveRecords");
    void t.act.setValue({ record: p, entry: null }, a.id, [...had, "new@acorn.example"]);
    undoLast();
    window.dispatchEvent(new Event("pagehide"));
    const [row] = sent.mock.calls[0]![2], goes = (now: string[]) => onto(now, row!.from![a.id], row!.values[a.id] ?? null) ?? [];
    expect(goes([...had, "new@acorn.example"])).toEqual(had);
    expect(goes(had)).toEqual(had);
    gate.release(); await t.engine.flush();
  });
  it("two changes to one cell sent as one come out as both would have, whichever of them is in already", () => {
    const sets = [null, ["a"], ["b"], ["a", "b"], ["b", "c"], ["a", "b", "c"]], sorted = (v: Value | null) => [...((v as string[] | null) ?? [])].sort();
    for (const f of sets) for (const mid of sets) for (const to of sets) for (const theirs of [[], ["z"]]) {
      const now = [...(f ?? []), ...theirs], first = onto(now, f, mid), both = sorted(onto(first, mid, to)), from = fromBoth(f, mid, mid, to);
      expect([sorted(onto(now, from, to)), sorted(onto(first, from, to))]).toEqual([both, both]);
    }
  });
  it("covers a new record that's changed again before it's there, and a place in a list; not a change that was refused", async () => {
    const list = t.boot.lists[0]!, o = t.object("companies"), name = t.attr("companies", "name"), a = t.attr("companies", "description"), sent = vi.fn();
    await t.load(t.key("companies")); await t.load(`l:${list.id}`);
    t.backend.saveOnLeave = sent;
    const gate = t.backend.hold("saveRecords"), places = t.backend.hold("saveEntries"), e = t.engine.rows(`l:${list.id}`).rows[0]!.entry!;
    const making = t.act.saveRecords(o.id, [{ values: { [name.id]: "Brand New Ltd" } }]);
    const fresh = t.engine.rows(t.key("companies")).rows.find((r) => r.record.name === "Brand New Ltd")!.record;
    const more = t.act.saveRecords(o.id, [{ id: fresh.id, values: { [a.id]: "Just opened" } }]), moved = t.act.saveEntries(list.id, [{ id: e.id, position: 5 }]);
    window.dispatchEvent(new Event("pagehide"));
    expect(sent.mock.calls).toEqual([
      ["record", o.id, [{ id: expect.stringMatching(/^[0-9a-f-]{36}$/), create: true, values: { [name.id]: "Brand New Ltd", [a.id]: "Just opened" } }], undefined],
      ["entry", list.id, [{ id: e.id, position: 5 }], undefined],
    ]);
    gate.release(); places.fail(new CrmError("CRM_FORBIDDEN", "Not yours to change.")); await Promise.all([making, more, moved.catch(() => {})]);
    sent.mockClear(); window.dispatchEvent(new Event("pagehide"));
    expect(sent).not.toHaveBeenCalled();
  });
});

describe("a big list", () => {
  const big = (n: number) => {
    const l = t.boot.lists[0]!, one = t.boot.objects.find((o) => o.id === l.objectId)!;
    const id = (i: number) => `r-${String(i).padStart(6, "0")}`, at = "2026-01-01T00:00:00.000000Z";
    const rec = (i: number) => ({ id: id(i), workspaceId: WS, objectId: one.id, name: `R${i}`, values: {}, comms: null, logoUrl: null, createdAt: at, createdBy: null, createdSource: "import" as const, updatedAt: at });
    let now = 0, most = 0;
    const byId = vi.spyOn(t.backend, "recordsById").mockImplementation(async (ids) => { most = Math.max(most, ++now); await new Promise((r) => setTimeout(r, 1)); now--; return ids.map((x) => rec(Number(x.slice(2)))); });
    const whole = vi.spyOn(t.backend, "records").mockImplementation(async (_o, page) => { const rows = Array.from({ length: n }, (_, i) => rec(i)); page?.(rows); return rows; });
    vi.spyOn(t.backend, "entries").mockImplementation(async (_l, page) => {
      const rows = Array.from({ length: n }, (_, i) => ({ id: `e-${i}`, workspaceId: WS, listId: l.id, recordId: id(i), values: {}, position: i, createdAt: at, createdBy: null, updatedAt: at }));
      for (let i = 0; i < n; i += 1000) page?.(rows.slice(i, i + 1000));
      return rows;
    });
    return { key: `l:${l.id}`, byId, whole, most: () => most };
  };
  it("asks for its records four requests at a time", async () => {
    const b = big(1500);
    await t.load(b.key);
    expect(t.engine.rows(b.key).rows).toHaveLength(1500);
    expect(b.byId).toHaveBeenCalledTimes(15);
    expect(b.most()).toBe(4);
    expect(b.whole).not.toHaveBeenCalled();
  });
  it("past a couple of thousand, reads the object's pages instead", async () => {
    const b = big(20_000);
    await t.load(b.key);
    expect(t.engine.rows(b.key).rows).toHaveLength(20_000);
    expect(b.whole).toHaveBeenCalledTimes(1);
    expect(b.byId.mock.calls.length).toBeLessThanOrEqual(20);
  });
});

describe("what a filter goes by in other records", () => {
  const people = () => t.key("people");
  const filter = () => ({ join: "and" as const, items: [{ col: { attr: t.attr("companies", "name").id, via: [t.attr("people", "company").id] }, op: "not_empty" as const }] });
  /** the filter as a screen works it out: the rows that match so far, and whether that's all of them */
  const look = () => { const l = t.engine.lookups(t.engine.evalCtx()); return { shown: filterRows(t.engine.rows(people()).rows, filter(), l.ctx).length, state: l.state(), again: l.retry }; };
  const linked = () => t.engine.rows(people()).rows.flatMap((r) => (r.record.values[t.attr("people", "company").id] as string[] | null) ?? []);

  it("is on its way until all of it is here, and only then is the answer whole", async () => {
    await t.load(people());
    const gate = t.backend.hold("recordsById");
    expect(look()).toMatchObject({ shown: 0, state: "loading" });
    gate.release();
    await vi.waitFor(() => expect(look().state).toBe("ready"));
    expect(look().shown).toBe(linked().length);
  });
  it("one they can't open isn't waited for, and stays one they can't open", async () => {
    await t.load(people());
    const real = t.backend.recordsById.bind(t.backend), shut = linked()[0]!;
    vi.spyOn(t.backend, "recordsById").mockImplementation(async (ids) => (await real(ids)).filter((r) => r.id !== shut));
    expect(look().state).toBe("loading");
    await vi.waitFor(() => expect(look().state).toBe("ready"));
    expect(look().shown).toBe(linked().filter((id) => id !== shut).length);
    expect(t.engine.recordState(shut)).toEqual({ record: undefined, state: "error" }); // (what's drawn as "a record you can't open")
  });
  it("says so when no answer came, and looks again when asked", async () => {
    await t.load(people());
    t.backend.failNext("recordsById", new CrmError("OFFLINE", "Offline."));
    const l = t.engine.lookups(t.engine.evalCtx());
    expect(filterRows(t.engine.rows(people()).rows, filter(), l.ctx)).toEqual([]);
    await vi.waitFor(() => expect(l.state()).toBe("error"));
    l.retry();
    expect(look().state).toBe("loading");
    await vi.waitFor(() => expect(look().state).toBe("ready"));
    expect(look().shown).toBe(linked().length);
  });
  it("tells every table when one of them changes", async () => {
    await t.load(people());
    look();
    await vi.waitFor(() => expect(look().state).toBe("ready"));
    const told = vi.fn(), ctx = t.engine.evalCtx(), c = t.engine.peek(linked()[0]!)!;
    t.engine.onRows(people(), told);
    t.engine.receive({ type: "records", objectId: c.objectId, upserted: [{ ...c, name: "Zanzibar Works", updatedAt: new Date(Date.now() + 1000).toISOString() }], deleted: [] });
    expect(told).toHaveBeenCalled();
    expect(t.engine.evalCtx()).not.toBe(ctx);
    expect(t.engine.evalCtx().record(c.id)?.name).toBe("Zanzibar Works");
  });

  /** `n` people, each at a company of their own */
  const big = (n: number) => {
    const at = "2026-01-01T00:00:00.000000Z", P = t.object("people").id, C = t.object("companies").id, link = t.attr("people", "company").id, name = t.attr("companies", "name").id;
    const rec = (objectId: string, id: string, values: Record<string, never>) => ({ id, workspaceId: WS, objectId, name: id, values, comms: null, logoUrl: null, createdAt: at, createdBy: null, createdSource: "import" as const, updatedAt: at });
    const co = (i: number) => rec(C, `c-${i}`, { [name]: `Company ${i}` } as never), one = (i: number) => rec(P, `p-${i}`, { [link]: [`c-${i}`] } as never);
    const byId = vi.spyOn(t.backend, "recordsById").mockImplementation(async (ids) => { await new Promise((r) => setTimeout(r, 2)); return ids.map((x) => co(Number(x.slice(2)))); });
    const whole = vi.spyOn(t.backend, "records").mockImplementation(async (o, page) => {
      const make = o === P ? one : co, rows = Array.from({ length: n }, (_, i) => make(i));
      for (let i = 0; i < n; i += 1000) { await new Promise((r) => setTimeout(r, 2)); page?.(rows.slice(i, i + 1000)); }
      return rows;
    });
    return { byId, whole, C, co };
  };
  it("a great many are read as that object's pages, and the table is worked out a few times in all", async () => {
    const b = big(12_000), told = vi.fn(look);
    t.engine.onRows(people(), told);
    await vi.waitFor(() => expect(look()).toMatchObject({ shown: 12_000, state: "ready" }), { timeout: 8000 });
    expect(b.whole.mock.calls.filter(([o]) => o === b.C)).toHaveLength(1);
    expect(b.byId.mock.calls.length).toBeLessThanOrEqual(20); // (the first of them, before there were many: it was 120)
    expect(told.mock.calls.length).toBeLessThan(40);          // (it was once for every answer and every page: 132)
  }, 20_000);
  it("your own change to one of them never waits for the others, however big the table; nor does taking it back", async () => {
    const b = big(3000), name = t.attr("companies", "name").id;
    await t.load(people());
    await vi.waitFor(() => expect(look()).toMatchObject({ shown: 3000, state: "ready" }), { timeout: 8000 });
    const told = vi.fn(), was = { record: t.engine.peek("c-5")!, entry: null }, gate = t.backend.hold("saveRecords");
    t.engine.onRows(people(), told);
    t.engine.receive({ type: "records", objectId: b.C, upserted: [{ ...b.co(6), name: "Theirs", updatedAt: new Date(Date.now() + 1000).toISOString() }], deleted: [] });
    told.mockClear();
    const saving = t.act.setValue(was, name, "Mine");
    expect(told).toHaveBeenCalled();
    expect(t.engine.evalCtx().record("c-5")?.name).toBe("Mine");
    told.mockClear();
    undoLast();
    expect(told).toHaveBeenCalled();
    expect(t.engine.evalCtx().record("c-5")?.values[name]).toBe("Company 5");
    gate.release(); await saving.catch(() => {});
  }, 20_000);
  it("a notice, or a workflow being edited, doesn't have everything worked out again; a change to an attribute does", async () => {
    await t.load(people());
    const ctx = t.engine.evalCtx(), w = t.engine.crm().workflows[0]!;
    t.engine.receive({ type: "unread", unread: 42 });
    t.engine.receive({ type: "workflow", workflow: { ...w, name: "Another name", updatedAt: new Date(Date.now() + 1000).toISOString() } });
    expect(t.engine.crm().workflows.some((x) => x.name === "Another name")).toBe(true);
    expect(t.engine.evalCtx()).toBe(ctx);
    await t.act.model((x) => x.saveAttribute({ id: t.attr("companies", "description").id, title: "About" }));
    expect(t.engine.evalCtx()).not.toBe(ctx);
  });
  it("two thousand people put in one company change that company once", async () => {
    big(2000); await t.load(people());
    const link = t.attr("people", "company").id, team = t.attr("companies", "team").id, rows = t.engine.rows(people()).rows.map((r) => ({ id: r.record.id, values: { [link]: ["c-1"] } }));
    t.engine.want(["c-1", "c-2"]); await vi.waitFor(() => expect(t.engine.peek("c-2")).toBeDefined());
    const gate = t.backend.hold("saveRecords"), seen = vi.fn(); t.engine.onRecord("c-1", seen);
    const { saved, undo } = t.act.asOne("All in one", { records: [{ objectId: t.object("people").id, rows }] });
    expect(t.value("c-1", team)).toHaveLength(1999); // (its own one said so on their side already)
    expect(t.value("c-2", team)).toBeNull();
    undo();
    expect(t.value("c-1", team)).toBeNull();
    gate.release(); await saved; await t.engine.flush();
  }, 20_000);
  it("a stream of changes to them is told of together when the table is a big one, and nothing is lost", async () => {
    const b = big(3000), at = new Date(Date.now() + 1000).toISOString();
    await t.load(people());
    await vi.waitFor(() => expect(look()).toMatchObject({ shown: 3000, state: "ready" }), { timeout: 8000 });
    const told = vi.fn();
    t.engine.onRows(people(), told);
    for (let i = 0; i < 40; i++) { t.engine.receive({ type: "records", objectId: b.C, upserted: [{ ...b.co(i), name: `New ${i}`, updatedAt: at }], deleted: [] }); await settle(); }
    await vi.waitFor(() => expect(told).toHaveBeenCalled(), { timeout: 3000 });
    expect(told.mock.calls.length).toBeLessThan(6);
    expect([0, 20, 39].map((i) => t.engine.evalCtx().record(`c-${i}`)?.name)).toEqual(["New 0", "New 20", "New 39"]);
  }, 20_000);
});

describe("no longer theirs", () => {
  it("someone taken out of the workspace is told, and nothing of it stays", async () => {
    await t.load(t.key("companies"));
    const c = t.rec("Castleford Homes"), out = new CrmError("CRM_FORBIDDEN", "The CRM is for the team in this workspace, not for guests.");
    const boot = vi.spyOn(t.backend, "boot").mockRejectedValue(out);
    t.backend.failNext("saveRecords", new CrmError("CRM_FORBIDDEN", "The CRM is for this workspace's own team."));
    await t.act.setValue({ record: c, entry: null }, t.attr("companies", "description").id, "x").catch(() => {}); // a refused change is enough to look
    await vi.waitFor(() => expect(t.engine.status()).toEqual({ state: "error", error: out }));
    expect(t.engine.peek(c.id)).toBeUndefined();
    expect(() => t.engine.crm()).toThrow();
    boot.mockRestore();
    await t.engine.reloadModel(); // let back in
    expect(t.engine.status().state).toBe("ready");
    await t.load(t.key("companies"));
    expect(t.row(t.key("companies"), c.id)).toBeDefined();
  });
  it("any other trouble reading the model leaves the screen alone", async () => {
    vi.spyOn(t.backend, "boot").mockRejectedValue(new CrmError("OFFLINE", "No."));
    await t.engine.reloadModel();
    expect(t.engine.status().state).toBe("ready");
  });
  it("a workspace they've switched away from is never opened again by what was still finishing", async () => {
    const gate = t.backend.hold("syncMailbox"), boot = vi.spyOn(t.backend, "boot");
    const slow = t.engine.crm().backend.syncMailbox(t.boot.mailboxes[0]!.id), saving = t.act.model((b) => b.saveSettings({ currency: "GBP" }));
    t.engine.stop();
    gate.release();
    await Promise.all([slow, saving]);
    t.engine.receive({ type: "schema" });
    await new Promise((r) => setTimeout(r, 300));
    expect(boot).not.toHaveBeenCalled();
  });
});

describe("lists", () => {
  it("adds to the end, moves, and puts a refused move back", async () => {
    const l = t.boot.lists[0]!, k = `l:${l.id}`;
    await t.load(k);
    const rows = t.engine.rows(k).rows, inList = new Set(rows.map((r) => r.record.id));
    const o = t.boot.objects.find((x) => x.id === l.objectId)!;
    await t.load(`o:${o.id}`);
    const fresh = t.engine.rows(`o:${o.id}`).rows.find((r) => !inList.has(r.record.id))!.record;
    const gate = t.backend.hold("saveEntries"), adding = t.act.saveEntries(l.id, [{ recordId: fresh.id }]);
    const atOnce = t.engine.rows(k).rows;
    expect(atOnce[atOnce.length - 1]!.record.id).toBe(fresh.id);
    gate.release();
    const [saved] = await adding;
    const now = t.engine.rows(k).rows;
    expect(now[now.length - 1]!.entry!.id).toBe(saved!.id);
    expect(now).toHaveLength(rows.length + 1);
    t.backend.failNext("saveEntries");
    await t.act.saveEntries(l.id, [{ id: saved!.id, position: -5 }]).catch(() => {});
    const back = t.engine.rows(k).rows;
    expect(back[back.length - 1]!.entry!.id).toBe(saved!.id);
  });
});

describe("coming back", () => {
  it("reads everything again after a long time in another tab, not after a short one", async () => {
    await t.load(t.key("companies"));
    const spy = vi.spyOn(t.backend, "records"), seen = vi.spyOn(document, "visibilityState", "get");
    const go = (state: "hidden" | "visible") => { seen.mockReturnValue(state); document.dispatchEvent(new Event("visibilitychange")); };
    let now = Date.now();
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    go("hidden"); now += 1000; go("visible");
    expect(spy).not.toHaveBeenCalled();
    go("hidden"); now += AWAY_MS; go("visible");
    expect(spy).toHaveBeenCalledTimes(1);
    clock.mockRestore(); seen.mockRestore();
  });

  it("after a minute away, sees what was taken from them meanwhile, without reading every table again", async () => {
    await t.load(t.key("companies")); await t.load(t.key("deals"));
    const spy = vi.spyOn(t.backend, "records"), seen = vi.spyOn(document, "visibilityState", "get"), boot = t.backend.bootSync(WS), deals = t.object("deals").id;
    const go = (state: "hidden" | "visible") => { seen.mockReturnValue(state); document.dispatchEvent(new Event("visibilitychange")); };
    let now = Date.now();
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    vi.spyOn(t.backend, "boot").mockResolvedValue({ ...boot, objects: boot.objects.filter((o) => o.id !== deals), lists: boot.lists.filter((l) => l.objectId !== deals), attributes: boot.attributes.filter((a) => a.objectId !== deals) });
    go("hidden"); now += LOOK_AGAIN_MS; go("visible");
    await vi.waitFor(() => expect(t.engine.crm().object("deals")).toBeUndefined());
    expect(t.engine.rows(t.key("companies")).rows.length).toBeGreaterThan(0);
    expect(spy).not.toHaveBeenCalled();
    clock.mockRestore(); seen.mockRestore();
  });

  it("drops what was deleted meanwhile, takes what's new, and keeps an edit that's still saving", async () => {
    await t.load(t.key("companies"));
    const c = t.rec("Castleford Homes"), a = t.attr("companies", "description"), name = t.attr("companies", "name");
    const gone = t.engine.rows(t.key("companies")).rows.find((r) => r.record.id !== c.id)!.record;
    // while the connection is down
    t.engine.stop();
    await t.backend.deleteRecords([gone.id]);
    await t.backend.saveRecords(c.objectId, [{ values: { [name.id]: "Made meanwhile" } }]);
    await settle();
    expect(t.engine.peek(gone.id)).toBeDefined();
    t.engine.start();
    const gate = t.backend.hold("saveRecords"), saving = t.act.setValue({ record: c, entry: null }, a.id, "Still saving");
    t.engine.resync();
    await vi.waitFor(() => expect(t.engine.peek(gone.id)).toBeUndefined());
    expect(t.engine.rows(t.key("companies")).rows.some((r) => r.record.name === "Made meanwhile")).toBe(true);
    expect(t.value(c.id, a.id)).toBe("Still saving");
    gate.release();
    await saving;
  });
});

describe("the model", () => {
  it("is read again after act.model and after a direct write", async () => {
    const o = t.object("companies"), fn = vi.fn();
    t.engine.onModel(fn);
    await t.act.model((b) => b.saveAttribute({ objectId: o.id, title: "Region", type: "text" }));
    expect(t.engine.crm().attrsOf({ objectId: o.id }).some((a) => a.title === "Region")).toBe(true);
    await t.engine.crm().backend.saveView({ objectId: o.id, name: "Mine", kind: "table" });
    await vi.waitFor(() => expect(t.engine.crm().viewsOf({ objectId: o.id }).some((v) => v.name === "Mine")).toBe(true));
    expect(fn).toHaveBeenCalled();
  });

  it("stars and unstars at once", async () => {
    const id = t.rec("Castleford Homes").id, had = () => t.engine.crm().favorites.some((f) => f.refId === id);
    const was = had(), going = t.act.toggleFavorite("record", id);
    expect(had()).toBe(!was);
    await going;
    t.backend.failNext(was ? "saveFavorite" : "deleteFavorite");
    await t.act.toggleFavorite("record", id).catch(() => {});
    expect(had()).toBe(!was);
  });
});

describe("a relationship with nowhere to lead", () => {
  const of = (slug: string) => t.engine.crm().attrsOf({ objectId: t.object(slug).id }).map((a) => a.slug);
  const drawn = (id: string) => !!columnInfo({ attr: id }, forView(t.engine.evalCtx()));
  /** as somebody who can't open deals */
  const without = (slug: string, boot: Boot = t.backend.bootSync(WS)): Boot => { const o = t.object(slug).id; return { ...boot, objects: boot.objects.filter((x) => x.id !== o), attributes: boot.attributes.filter((a) => a.objectId !== o) }; };

  it("to something switched off, it goes wherever an archived attribute goes, and comes back with it", async () => {
    const link = t.attr("companies", "associated_deals");
    expect(of("companies")).toContain("associated_deals"); expect(drawn(link.id)).toBe(true);
    await t.act.model((b) => b.saveObject({ id: t.object("deals").id, enabled: false }));
    expect(of("companies")).not.toContain("associated_deals"); expect(of("people")).not.toContain("associated_deals"); expect(of("companies")).toContain("team");
    expect(drawn(link.id)).toBe(false); expect(drawn(t.attr("companies", "team").id)).toBe(true);
    // settings still shows it as it is
    expect(t.engine.crm().attr(link.id)).toMatchObject({ archived: false }); expect(t.engine.crm().attributes.some((a) => a.id === link.id)).toBe(true);
    await t.act.model((b) => b.saveObject({ id: t.object("deals").id, enabled: true }));
    expect(of("companies")).toContain("associated_deals"); expect(drawn(link.id)).toBe(true);
  });

  it("to what this person can't open, it's in no list either, while a shared view's filter goes on giving them everyone's rows", async () => {
    const link = t.attr("companies", "associated_deals"), c = t.rec("Castleford Homes");
    vi.spyOn(t.backend, "boot").mockResolvedValue(without("deals"));
    await t.engine.reloadModel();
    expect(of("companies")).not.toContain("associated_deals"); expect(of("companies")).toContain("team");
    const has = { join: "and" as const, items: [{ col: { attr: link.id }, op: "not_empty" as const }] }, row = (ids: string[] | null) => ({ record: { ...c, values: { ...c.values, [link.id]: ids } }, entry: null });
    expect([row(["d1"]), row(null)].map((r) => matches(r, has, forView(t.engine.evalCtx())))).toEqual([true, false]);
  });

  it("stays while there's anything it can lead to: another kind of record, or any kind at all", async () => {
    const o = t.object("companies").id, add = async (title: string, objects: string[]) => (await t.act.model((b) => b.saveAttribute({ objectId: o, title, type: "record", multi: true, config: { objects } })))[0]!.id;
    const both = await add("Both", [t.object("deals").id, t.object("people").id]), any = await add("Any", []);
    await t.act.model((b) => b.saveObject({ id: t.object("deals").id, enabled: false }));
    const ids = () => t.engine.crm().attrsOf({ objectId: o }).map((a) => a.id);
    expect(ids()).toEqual(expect.arrayContaining([both, any])); expect(drawn(both)).toBe(true);
    // the other one isn't theirs to open: nothing's left, though not everything is switched off
    vi.spyOn(t.backend, "boot").mockResolvedValue(without("people"));
    await t.engine.reloadModel();
    expect(ids()).not.toContain(both); expect(ids()).toContain(any); expect(drawn(both)).toBe(true);
  });

  it("isn't asked for while nobody can fill it in, though it's required", async () => {
    const co = t.object("companies").id, name = t.attr("companies", "name").id;
    await t.backend.saveAttribute({ id: t.attr("companies", "associated_deals").id, required: true });
    await expect(t.backend.saveRecords(co, [{ values: { [name]: "Wren" } }])).rejects.toMatchObject({ code: "CRM_REQUIRED" });
    await t.backend.saveObject({ id: t.object("deals").id, enabled: false });
    await expect(t.backend.saveRecords(co, [{ values: { [name]: "Wren" } }])).resolves.toMatchObject({ saved: [{ name: "Wren" }] });
  });
});

describe("what filters and formulas ask", () => {
  it("knows how long a deal has spent in a stage, with a move that's still saving", async () => {
    await t.load(t.key("deals"));
    const stage = t.attr("deals", "stage"), row = t.engine.rows(t.key("deals")).rows.find((r) => t.backend.space.changes.filter((c) => c.recordId === r.record.id && c.attributeId === stage.id).length > 1)!;
    const ctx = () => t.engine.evalCtx() as ReturnType<CrmEngine["evalCtx"]> & { stageTime(r: typeof row, a: string, o: string[]): number | null };
    const past = t.backend.space.changes.filter((c) => c.recordId === row.record.id && c.attributeId === stage.id);
    expect(ctx().stageTime(row, stage.id, [String(past[0]!.old ?? past[0]!.new)])).toBeNull(); // the history is on its way
    await vi.waitFor(() => expect(ctx().stageTime(row, stage.id, [String(past[0]!.new)])).not.toBeNull());
    const first = String(past[0]!.new), next = past[1]!;
    expect(ctx().stageTime(row, stage.id, [first])).toBeGreaterThanOrEqual(Date.parse(next.at) - Date.parse(past[0]!.at));
    expect(ctx().was!(row, stage.id, [first], null, null)).toBe(true);
    const last = past[past.length - 1]!;
    expect(ctx().stageSince!(row, stage.id)).toBe(last.at);
  });

  it("doesn't guess a stage's time while its history loads, and has everyone look again when it's in", async () => {
    await t.load(t.key("deals"));
    const stage = t.attr("deals", "stage"), row = t.engine.rows(t.key("deals")).rows.find((r) => r.record.values[stage.id])!;
    const gate = t.backend.hold("changes"), told = vi.fn(), was = t.engine.crm();
    t.engine.onModel(told);
    expect(t.engine.evalCtx().stageSince!(row, stage.id)).toBeNull();
    expect(t.engine.evalCtx().stageTime!(row, stage.id, [String(row.record.values[stage.id])])).toBeNull();
    gate.release();
    await vi.waitFor(() => expect(told).toHaveBeenCalled());
    expect(t.engine.crm()).not.toBe(was);
    expect(t.engine.evalCtx().stageSince!(row, stage.id)).toMatch(/^20/);
    // and reading it again later doesn't take the answer away meanwhile
    t.backend.hold("changes");
    t.engine.resync();
    expect(t.engine.evalCtx().stageSince!(row, stage.id)).toMatch(/^20/);
  });
  it("a move taken straight back leaves the time in the stage as it was", async () => {
    await t.load(t.key("deals"));
    const stage = t.attr("deals", "stage"), all = () => t.engine.rows(t.key("deals")).rows, since = (id: string) => t.engine.evalCtx().stageSince!(all().find((r) => r.record.id === id)!, stage.id);
    since(all()[0]!.record.id);
    await vi.waitFor(() => expect(all().some((r) => since(r.record.id))).toBe(true));
    const row = all().find((r) => { const s = since(r.record.id); return s && Date.now() - Date.parse(s) > 5 * 86_400_000; })!, id = row.record.id, before = since(id);
    const other = stage.config.options!.find((o) => o.id !== row.record.values[stage.id])!.id;
    await t.act.setValue(row, stage.id, other);
    expect(since(id)).not.toBe(before);
    undoLast();
    await vi.waitFor(() => expect(t.rec(row.record.name).values[stage.id]).toBe(row.record.values[stage.id]));
    await t.engine.flush();
    expect(since(id)).toBe(before);
    // the same after reading the whole history again
    t.engine.resync();
    await vi.waitFor(() => expect(since(id)).toBe(before));
    await settle(); await settle();
    expect(since(id)).toBe(before);
  });
  it("gives a record's next task as its day and its title", async () => {
    const c = t.rec("Castleford Homes");
    for (const x of await t.backend.tasks({ recordId: c.id })) await t.backend.saveTask({ id: x.id, done: true });
    await t.backend.saveTask({ title: "Ring them", dueDate: "2020-01-02", recordIds: [c.id] });
    t.engine.evalCtx().nextTask!(c.id);
    await vi.waitFor(() => expect(t.engine.evalCtx().nextTask!(c.id)).toBe("2020-01-02"));
    expect(t.engine.evalCtx().nextTaskOf!(c.id)).toEqual({ title: "Ring them", dueDate: "2020-01-02" });
  });
  it("finds a record by the name, address or domain someone types", async () => {
    await t.load(t.key("companies"));
    const c = t.rec("Castleford Homes"), ctx = t.engine.evalCtx() as ReturnType<CrmEngine["evalCtx"]> & { findRecord(x: string, o: string[]): string | undefined; listName(id: string): string | undefined };
    expect(ctx.findRecord("castleford homes ", [c.objectId])).toBe(c.id);
    expect(ctx.findRecord(String((c.values[t.attr("companies", "domains").id] as string[])[0]), [c.objectId])).toBe(c.id);
    expect(ctx.findRecord("Nobody at all", [c.objectId])).toBeUndefined();
    expect(ctx.listName(t.boot.lists[0]!.id)).toBe(t.boot.lists[0]!.name);
  });
});

describe("side data", () => {
  it("is read again when something around its record changes, once for a burst", async () => {
    const c = t.rec("Castleford Homes"), load = vi.fn((b: { notes(q: { recordId: string }): Promise<unknown> }) => b.notes({ recordId: c.id }));
    const off = t.engine.onSide("notes:c", () => {}, load as never, { recordId: c.id, what: "notes" });
    await vi.waitFor(() => expect(t.engine.side("notes:c").state).toBe("ready"));
    const n = (t.engine.side("notes:c").data as unknown[]).length;
    await t.backend.saveNote({ recordId: c.id, title: "One" });
    await t.backend.saveNote({ recordId: c.id, title: "Two" });
    await t.backend.saveTask({ title: "Not a note", recordIds: [c.id] });
    await vi.waitFor(() => expect((t.engine.side("notes:c").data as unknown[]).length).toBe(n + 2));
    expect(load).toHaveBeenCalledTimes(2);
    off();
  });
  it("a look that failed says so until the next one works, though that finds just what was there", async () => {
    let down = false;
    const load = vi.fn(async () => { if (down) throw new CrmError("UNKNOWN", "Kanbo can't be reached."); return ["Acme"]; }), seen = vi.fn(), off = t.engine.onSide("names", seen, load);
    await vi.waitFor(() => expect(t.engine.side("names").state).toBe("ready"));
    const was = t.engine.side("names").data, again = async () => { t.engine.reloadSide("names"); await new Promise((r) => setTimeout(r, 5)); return t.engine.side("names"); };
    down = true; expect(await again()).toEqual({ data: ["Acme"], state: "ready", error: "Kanbo can't be reached." });
    down = false; seen.mockClear(); expect(await again()).toEqual({ data: ["Acme"], state: "ready", error: null });
    expect(seen).toHaveBeenCalledTimes(1); expect(t.engine.side("names").data).toBe(was);
    // and one that finds the same after one that worked draws nothing again
    seen.mockClear(); await again(); expect(seen).not.toHaveBeenCalled();
    off();
  });
  it("what changed is read again when a record comes or goes, and not because a table was opened", async () => {
    const load = vi.fn(async () => []), watch = { what: "changes" };
    const off = t.engine.onSide("latest", () => {}, load, watch);
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    await t.load(t.key("companies"));
    await new Promise((r) => setTimeout(r, 180));
    expect(load).toHaveBeenCalledTimes(1);
    const [made] = await t.act.saveRecords(t.object("companies").id, [{ values: { [t.attr("companies", "name").id]: "Fresh Ltd" } }]);
    await vi.waitFor(() => expect(load.mock.calls.length).toBeGreaterThan(1));
    await new Promise((r) => setTimeout(r, 180));
    const had = load.mock.calls.length;
    await t.backend.deleteRecords([made!.id]);
    await vi.waitFor(() => expect(load.mock.calls.length).toBeGreaterThan(had));
    off();
  });
});

describe("a page without https, or a save that can't be put together", () => {
  it("still gives new records an id", async () => {
    vi.stubGlobal("crypto", { getRandomValues: (b: Uint8Array) => { for (let i = 0; i < b.length; i++) b[i] = (i * 37 + 1) & 255; return b; } });
    try {
      const [made] = await t.act.saveRecords(t.object("companies").id, [{ values: { [t.attr("companies", "name").id]: "Plain Ltd" } }]);
      expect(made!.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    } finally { vi.unstubAllGlobals(); }
  });
  it("says so, and leaves the screen as it was", async () => {
    await t.load(t.key("companies"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const c = t.rec("Castleford Homes"), a = t.attr("companies", "description"), old = t.value(c.id, a.id);
    const bad = { id: c.id, get values(): Record<string, never> { if (bad.n++) throw new TypeError("no"); return {}; }, n: 0 };
    await expect(t.act.saveRecords(c.objectId, [{ id: c.id, values: { [a.id]: "New" } }, bad])).rejects.toMatchObject({ code: "UNKNOWN" });
    expect(t.toasts).toMatchObject([{ kind: "error" }]);
    expect(t.value(c.id, a.id)).toBe(old);
  });
});

describe("what a record goes by", () => {
  it("another attribute names them from now on: the names on screen follow, without a reload", async () => {
    const o = await t.backend.saveObject({ singular: "Project", plural: "Projects", slug: "projects" });
    const [code] = await t.backend.saveAttribute({ objectId: o.id, title: "Code", type: "text" });
    await t.engine.reloadModel();
    const name = t.engine.crm().attrsOf({ objectId: o.id }).find((a) => a.slug === "name")!;
    const { saved: [r] } = await t.backend.saveRecords(o.id, [{ values: { [name.id]: "Riverside", [code!.id]: "RV-1" } }]);
    await t.load(`o:${o.id}`);
    expect(t.engine.peek(r!.id)?.name).toBe("Riverside");
    const read = vi.spyOn(t.backend, "records");
    await t.engine.crm().backend.saveObject({ id: o.id, nameAttribute: code!.id });
    await vi.waitFor(() => expect(t.engine.peek(r!.id)?.name).toBe("RV-1"), 3000);
    await vi.waitFor(() => expect(read.mock.calls.some(([id]) => id === o.id)).toBe(true), 3000); // not left to live updates, which may be down
  });
});

describe("while it's open", () => {
  it("what somebody loses access to leaves the screen, wherever it was linked", async () => {
    await t.load(t.key("companies")); await t.load(t.key("people"));
    const list = t.boot.lists.find((l) => l.objectId === t.object("people").id) ?? t.boot.lists[0]!;
    await t.load(`l:${list.id}`);
    const person = t.engine.rows(t.key("people")).rows[0]!.record, company = t.rec("Castleford Homes");
    const boot = t.backend.bootSync(WS), people = t.object("people").id;
    vi.spyOn(t.backend, "boot").mockResolvedValue({ ...boot, objects: boot.objects.filter((o) => o.id !== people), lists: boot.lists.filter((l) => l.objectId !== people), attributes: boot.attributes.filter((a) => a.objectId !== people) });
    await t.engine.reloadModel();
    expect(t.engine.peek(person.id)).toBeUndefined();
    expect(t.engine.recordState(person.id).state).toBe("error"); // "not there", rather than loading for ever
    expect(t.engine.peek(company.id)?.name).toBe("Castleford Homes");
    // and given back, the page that said "not there" finds it again by itself
    t.engine.onRecord(person.id, () => {});
    vi.mocked(t.backend.boot).mockResolvedValue(boot);
    await t.engine.reloadModel();
    await vi.waitFor(() => expect(t.engine.peek(person.id)?.name).toBe(person.name));
  });

  it("and what was worked out from it goes too: asked for again where it's on screen, forgotten where it isn't", async () => {
    const boot = t.backend.bootSync(WS), deals = t.object("deals").id, less = { ...boot, objects: boot.objects.filter((o) => o.id !== deals) };
    let may = true;
    const total = vi.fn(async () => { if (!may) throw new CrmError("CRM_FORBIDDEN", "You can't see deals."); return "£1.2m"; }), count = vi.fn(async () => 7), names = vi.fn(async () => (may ? ["Acme", "Beta"] : ["Acme"]));
    const seen = vi.fn(), off = t.engine.onSide("total", seen, total);
    t.engine.onSide("names", () => {}, names);
    t.engine.onSide("count", () => {}, count)();
    await vi.waitFor(() => expect([t.engine.side("total").data, t.engine.side("names").data, t.engine.side("count").data]).toEqual(["£1.2m", ["Acme", "Beta"], 7]));
    may = false;
    vi.spyOn(t.backend, "boot").mockResolvedValue(less);
    await t.engine.reloadModel();
    await vi.waitFor(() => expect([t.engine.side("total"), t.engine.side("names").data]).toEqual([{ data: undefined, state: "error", error: "You can't see deals." }, ["Acme"]]));
    expect([t.engine.side("count").data, count.mock.calls.length]).toEqual([undefined, 1]);   // read again if it's ever opened again
    // a model that has lost nothing asks for nothing
    const asked = total.mock.calls.length;
    vi.mocked(t.backend.boot).mockResolvedValue({ ...less, unread: 9 });
    await t.engine.reloadModel();
    expect(total.mock.calls.length).toBe(asked);
    off();
  });

  it("a table still loading when the connection comes back is read once more, so nothing from the gap is missed", async () => {
    const real = t.backend.records, k = t.key("companies"), name = t.attr("companies", "name").id;
    let first = true, go = () => {};
    vi.spyOn(t.backend, "records").mockImplementation(async (id, onPage) => {
      const rows = await real(id, onPage);
      if (first) { first = false; await new Promise<void>((r) => { go = r; }); }
      return rows;
    });
    t.engine.onRows(k, () => {});
    await settle();
    const live = t.engine.receive;
    t.engine.receive = () => {}; // the live connection is down while somebody else adds one
    const { saved: [made] } = await t.backend.saveRecords(t.object("companies").id, [{ values: { [name]: "Made in the gap" } }]);
    t.engine.receive = live;
    t.engine.resync();
    go();
    await vi.waitFor(() => expect(t.engine.rows(k).rows.some((r) => r.record.id === made!.id)).toBe(true));
  });

  it("pulled down: it's over when all that's on the screen has been read again, and it says whether Kanbo answered", async () => {
    const k = t.key("companies"), side = vi.fn(async () => 1); await t.load(k); const off = t.engine.onSide("count", () => {}, side); await settle();
    const gate = t.backend.hold("records"), done = vi.fn(), going = t.engine.refresh().then(done);
    await settle(); expect(done).not.toHaveBeenCalled(); expect(side).toHaveBeenCalledTimes(2);
    gate.release(); await going; expect(done).toHaveBeenCalledWith(true);
    vi.spyOn(t.backend, "boot").mockRejectedValue(new CrmError("OFFLINE", "no")); expect(await t.engine.refresh()).toBe(false);
    expect(t.engine.rows(k).rows.length).toBeGreaterThan(0); off();                       // (what was there stays)
  });

  it("asked for twice at once, both are told when the later one is in, and whoever asked first is told first", async () => {
    const real = t.backend.boot.bind(t.backend), go: (() => void)[] = [], told: string[] = [];
    vi.spyOn(t.backend, "boot").mockImplementation((id) => new Promise((done) => { go.push(() => done(real(id))); }));
    const both = [t.engine.reloadModel().then(() => told.push("first")), t.engine.reloadModel().then(() => told.push("second"))];
    await settle(); go[0](); await settle(); expect(told).toEqual([]);
    go[1](); await Promise.all(both); expect(told).toEqual(["first", "second"]);
  });
  it("…and only “yes” when all of it came: one part that went wrong, or that nobody answered, is said", async () => {
    const k = t.key("companies"); await t.load(k); t.engine.onSide("count", () => {}, side); await settle(); let went: (() => Promise<unknown>) | null = null;
    async function side(): Promise<unknown> { return went ? went() : 1; }
    const wrong = async () => { throw new CrmError("UNKNOWN", "no"); }, none = async () => { throw new CrmError("OFFLINE", "no"); };
    expect(await t.engine.refresh()).toBe(true);
    went = wrong; expect(await t.engine.refresh()).toBe("partly"); went = none; expect(await t.engine.refresh()).toBe(false); went = null;
    for (const what of ["boot", "records", "tasks"] as const) {
      const read = async () => { if (what === "tasks") { t.engine.nextTaskOf(t.rec("Castleford Homes").id); await settle(); } return t.backend[what]; }, real = (await read()).bind(t.backend) as never;
      const spy = vi.spyOn(t.backend, what).mockImplementation(wrong as never); expect([what, await t.engine.refresh()]).toEqual([what, "partly"]);
      spy.mockImplementation(real); await read(); spy.mockImplementation(none as never); expect([what, await t.engine.refresh()]).toEqual([what, false]); spy.mockImplementation(real);
    }
    expect(await t.engine.refresh()).toBe(true); expect(t.engine.rows(k).rows.length).toBeGreaterThan(0);
  });

  /** the next answer to this is as things are when it's asked, and comes when it's let go */
  const held = <K extends "boot" | "records" | "changes">(what: K) => {
    const real = t.backend[what].bind(t.backend) as (...a: unknown[]) => Promise<unknown>, go: (() => void)[] = [];
    const spy = vi.spyOn(t.backend, what).mockImplementation((async (...a: unknown[]) => { const v = structuredClone(await real(...(what === "records" ? [a[0]] : a))); await new Promise<void>((r) => { go.push(r); }); return v; }) as never);
    return { go: async (from = 0) => { go.splice(from).forEach((f) => f()); await settle(); }, over: () => spy.mockRestore() };
  };
  it("a star put on or taken off, and notices read, while the model is being read: as they are here, not as it was before", async () => {
    const [a, b] = t.boot.lists.map((l) => l.id), on = (id: string) => t.engine.crm().favorites.some((f) => f.kind === "list" && f.refId === id);
    if (!on(a!)) await t.act.toggleFavorite("list", a!); if (on(b!)) await t.act.toggleFavorite("list", b!);
    const model = held("boot"), going = t.engine.reloadModel(); await settle();
    const saving = t.backend.hold("saveFavorite"), star = t.act.toggleFavorite("list", b!); await t.act.toggleFavorite("list", a!); await t.engine.crm().backend.markNoticesRead("all");
    await model.go(); await going; expect([on(a), on(b), t.engine.crm().unread]).toEqual([false, true, 0]);
    saving.release(); await star; expect([on(a), on(b)]).toEqual([false, true]);
    model.over(); await t.engine.reloadModel(); expect([on(a), on(b), t.engine.crm().favorites.filter((f) => f.refId === b).length]).toEqual([false, true, 1]);
    // (and what the next one says counts: it was asked for after)
    await t.backend.deleteFavorite(t.engine.crm().favorites.find((f) => f.refId === b)!.id); await t.engine.reloadModel(); expect(on(b)).toBe(false);
  });
  it("a stage that was changed while its history is being read has that move in it", async () => {
    const d = t.attr("deals", "stage"); await t.load(t.key("deals")); const r = t.engine.rows(t.key("deals")).rows.find((x) => x.record.values[d.id])!, to = d.config.options!.find((o) => o.id !== r.record.values[d.id])!.id;
    const past = held("changes"); t.engine.evalCtx().stageSince!(r, d.id); await settle();
    await t.act.setValue(r, d.id, to); await past.go(); await past.go();
    const now = t.engine.rows(t.key("deals")).rows.find((x) => x.record.id === r.record.id)!, since = t.engine.evalCtx().stageSince!(now, d.id);
    expect(since).toBeTruthy(); await new Promise((x) => setTimeout(x, 15)); expect(t.engine.evalCtx().stageSince!(now, d.id)).toBe(since);
  });
  it("a record deleted while its table is being read stays away, also when another table begins to be read meanwhile", async () => {
    const k = t.key("companies"); await t.load(k); await t.load(t.key("people")); const c = t.rec("Castleford Homes"), rows = held("records"); (t.engine as never as { unsubscribe(): void }).unsubscribe(); // (word of it from the live connection is late)
    const off = t.engine.onRows(k, () => {}); t.engine.resync(); await settle();
    await t.engine.crm().backend.deleteRecords([c.id]); expect(t.row(k, c.id)).toBeUndefined();
    t.engine.resync(); await rows.go(1); await settle(); await rows.go(1);            // (the people are read, and read again from after it went)
    await rows.go(); expect(t.row(k, c.id)).toBeUndefined();
    await rows.go(); expect(t.row(k, c.id)).toBeUndefined(); off();
  });
  it("an answer that can't be made sense of ends the reading too: whoever pulled the page down isn't left waiting", async () => {
    t.engine.nextTaskOf(t.rec("Castleford Homes").id); await settle();
    vi.spyOn(t.backend, "tasks").mockResolvedValue(null as never); expect(await t.engine.refresh()).toBe("partly"); vi.mocked(t.backend.tasks).mockRestore();
    const c = t.rec("Castleford Homes").id, off = t.engine.onEntriesOf(c, () => {}); t.engine.wantEntriesOf(c); await settle();
    vi.spyOn(t.backend, "entriesOfRecord").mockResolvedValue(null as never); expect(await t.engine.refresh()).toBe("partly"); off();
  });

  it("an older answer about tasks doesn't cover a newer one", async () => {
    await t.load(t.key("companies"));
    const c = t.rec("Castleford Homes"), real = t.backend.tasks, waits: (() => void)[] = [];
    for (const x of await real({ recordId: c.id })) await t.backend.deleteTask(x.id);
    vi.spyOn(t.backend, "tasks").mockImplementation(async (q) => { const rows = await real(q); await new Promise<void>((r) => { waits.push(r); }); return rows; });
    t.engine.nextTaskOf(c.id);
    await settle();
    await t.backend.saveTask({ title: "Ring them", recordIds: [c.id] });
    t.engine.receive({ type: "record_side", recordIds: [], what: "tasks" });
    await vi.waitFor(() => expect(waits.length).toBeGreaterThan(1)); await settle();
    waits.slice(1).forEach((f) => f()); await settle(); waits[0]!(); await settle();
    expect(t.engine.nextTaskOf(c.id)?.title).toBe("Ring them");
  });

  it("a record's lists are read again after a gap, and what was taken off them goes", async () => {
    const list = t.boot.lists[0]!, e = [...t.backend.space.entries.values()].find((x) => x.listId === list.id)!;
    t.engine.onEntriesOf(e.recordId, () => {}); t.engine.wantEntriesOf(e.recordId);
    await vi.waitFor(() => expect(t.engine.entriesOf(e.recordId).entries.map((x) => x.id)).toContain(e.id));
    t.backend.space.entries.delete(e.id); // nobody told this page
    t.engine.resync();
    await vi.waitFor(() => expect(t.engine.entriesOf(e.recordId).entries.map((x) => x.id)).not.toContain(e.id));
  });

  it("the unread count follows another tab", () => {
    t.engine.receive({ type: "unread", unread: 7 });
    expect(t.engine.crm().unread).toBe(7);
  });

  it("a record named by another attribute shows that name at once", async () => {
    const o = await t.backend.saveObject({ singular: "Site", plural: "Sites", slug: "sites" });
    const [code] = await t.backend.saveAttribute({ objectId: o.id, title: "Code", type: "text" });
    await t.backend.saveObject({ id: o.id, nameAttribute: code!.id });
    await t.engine.reloadModel();
    const { saved: [r] } = await t.backend.saveRecords(o.id, [{ values: { [code!.id]: "A-1" } }]);
    await t.load(`o:${o.id}`);
    const gate = t.backend.hold("saveRecords"), saving = t.act.saveRecords(o.id, [{ id: r!.id, values: { [code!.id]: "A-2" } }]);
    expect(t.engine.peek(r!.id)?.name).toBe("A-2");
    gate.release(); await saving;
  });
});
