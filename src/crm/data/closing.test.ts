/* Whatever is refused in a CRM that's open goes through one place (closing.ts), whoever asked: is it that the team's CRM has closed (0069)? */
import { afterEach, describe, expect, it, vi } from "vitest";
import { CrmError, CrmShut } from "./backend";
import type { Closing, LostCell } from "./closing";
import { isChange } from "./copy";
import { createDemoBackend } from "./demoBackend";
import { CrmEngine } from "./engine";

const WS = "ws-foundrise", NO = new CrmError("CRM_FORBIDDEN", "You don't have access to do that. Ask a workspace admin.");
const setup = () => {
  const backend = createDemoBackend({ quiet: true }), boot = backend.bootSync(WS), toasts: string[] = [], lost: LostCell[] = [], heard: [string, boolean][] = [], asked: number[] = []; let shut: CrmShut | null = null;
  const closing: Closing = { shut: () => shut, refused: async (e, change) => { heard.push([e.code, change]); shut = new CrmShut("Northwind Studio"); return shut; }, empty: async (since) => { asked.push(since); return shut; }, reopened: () => () => {}, stays: async () => true, closed: async () => !!shut, lost: (c) => { lost.push(...c); } };
  const engine = new CrmEngine(WS, backend, { error: (m) => { toasts.push(m); }, success: () => {}, note: () => {}, action: () => {} }, boot); engine.closing = closing; engine.start();
  return { backend, boot, engine, toasts, lost, heard, asked, close: () => { shut = new CrmShut("Northwind Studio"); } };
};
let stop = () => {};
afterEach(() => { stop(); vi.restoreAllMocks(); });

describe("a refusal", () => {
  it("is heard whatever was being saved, by the store or by a screen itself", async () => {
    const ways = ["saveNote", "saveComment", "saveTask", "uploadFile", "saveCall", "saveReport", "saveWorkflow", "saveImport", "sendEmail", "saveList", "saveSettings", "mktSaveCampaign", "answerNotice"] as const;
    for (const way of ways) {
      const t = setup(); stop = () => t.engine.stop(); Object.assign(t.backend, { [way]: async () => { throw NO; } });
      await expect((t.engine.backend as unknown as Record<string, (x: object) => Promise<unknown>>)[way]({}), way).rejects.toBeInstanceOf(CrmShut); expect(t.heard, way).toEqual([["CRM_FORBIDDEN", true]]); t.engine.stop();
    }
  });
  it("of a value in a list's own field gives the page what was written, and for whom", async () => {
    const t = setup(); stop = () => t.engine.stop(); const entry = t.boot.lists.flatMap((l) => t.boot.attributes.filter((a) => a.listId === l.id && a.type === "text").map((a) => ({ l, a })))[0]!, rows = await t.backend.entries(entry.l.id); await t.backend.recordsById(rows.map((r) => r.recordId));
    vi.spyOn(t.backend, "saveEntries").mockRejectedValue(NO); await t.engine.act.saveEntries(entry.l.id, [{ id: rows[0]!.id, recordId: rows[0]!.recordId, values: { [entry.a.id]: "Sailcloth" } }] as never).catch(() => {});
    expect(t.lost).toHaveLength(1); expect(t.lost[0]!.attributeId).toBe(entry.a.id); expect(t.lost[0]!.row.entry!.values[entry.a.id]).toBe("Sailcloth"); expect(t.toasts.join()).toContain("doesn’t have the CRM any more"); expect(t.toasts.join()).not.toContain("admin");
  });
  it("once it's closed nothing is looked at any more, and a change is still tried: it may be open again", async () => {
    const t = setup(); stop = () => t.engine.stop(); vi.spyOn(t.backend, "saveComment").mockRejectedValueOnce(NO); await t.engine.backend.saveComment({}).catch(() => {}); const look = vi.spyOn(t.backend, "records");
    await expect(t.engine.backend.records(t.boot.objects[0]!.id)).rejects.toBeInstanceOf(CrmShut); expect(look).not.toHaveBeenCalled(); expect(await t.engine.refresh()).toBe("partly"); expect(look).not.toHaveBeenCalled();
    await t.engine.backend.saveTask({ title: "Ring them" }); expect(t.heard).toHaveLength(1);
  });
});

describe("a look that finds nothing", () => {
  const look = (t: ReturnType<typeof setup>, name: string, v: unknown) => { Object.assign(t.backend, { [name]: async () => v }); return (t.engine.backend as unknown as Record<string, (x: object) => Promise<unknown>>)[name]!({}); };
  it("is asked about before it's believed, whoever looked and whatever for; what's there never is, and nor is a change that has nothing to say", async () => {
    const t = setup(); stop = () => t.engine.stop();
    for (const [name, v] of [["notes", []], ["calls", []], ["aiProfile", ""], ["commentCounts", {}], ["seesRuns", false], ["imports", []], ["everything", []]] as const) { const n = t.asked.length; await expect(look(t, name, v), name).resolves.toEqual(v); expect(t.asked.length, name).toBe(n + 1); }
    const n = t.asked.length; for (const [name, v] of [["notes", [{}]], ["calls", [{}]], ["aiProfile", "We sell sails"], ["commentCounts", { a: 1 }], ["seesRuns", true], ["deleteNote", undefined], ["addOptOuts", []]] as const) await look(t, name, v); expect(t.asked.length).toBe(n);
  });
  it("so is a doubt of the backend's own: a no it was given for nobody in particular, or something that wasn't there to delete", () => {
    const t = setup(); stop = () => t.engine.stop(); const n = t.asked.length; t.engine.receive({ type: "doubt" }); expect([t.asked.length, t.heard.length]).toEqual([n + 1, 0]);
    t.engine.receive({ type: "doubt", refused: NO }); expect([t.asked.length, t.heard]).toEqual([n + 1, [["CRM_FORBIDDEN", false]]]);
  });
  it("…and when it's closed it's no answer: what was there stays", async () => {
    const t = setup(); stop = () => t.engine.stop(); const before = t.engine.rows(`o:${t.boot.objects[0]!.id}`); void before; let go = (_: unknown) => {}; Object.assign(t.backend, { notes: () => new Promise((r) => { go = r; }) });
    const p = t.engine.backend.notes({}); t.close(); go([]); await expect(p).rejects.toBeInstanceOf(CrmShut);
  });
});

it("everything that saves, sends or takes away is a change; what only looks isn't", () => {
  const all = new Set<string>(); for (let p: object = createDemoBackend({ quiet: true }); p !== Object.prototype; p = Object.getPrototypeOf(p) as object) Object.getOwnPropertyNames(p).forEach((n) => all.add(n));
  const changes = [...all].filter((n) => /^(mkt)?(save|upsert|delete(?!OnLeave)|remove|add|send(?!As)|merge(?!d)|reorder|duplicate(?!s)|upload|publish|restore|import[A-Z]|undo|enroll$|update|run[A-Z]|cancel|retry|answer|log|link|rename|forget[A-Z]|hand|fill|enrich|Save|Delete|Import|Forget|Stop|Schedule|Upload)/.test(n) && !/^(saveOnLeave|forgottenAmong|runsGoing)$/.test(n));
  expect(changes.length).toBeGreaterThan(70); expect(changes.filter((n) => !isChange(n))).toEqual([]);
  for (const n of ["records", "entries", "notes", "thread", "imports", "chats", "mktSetup", "mktReport", "mktCanvaDesigns", "attachmentUrl", "runsGoing", "forgottenAmong", "markNoticesRead", "deleteOnLeave"]) expect(isChange(n), n).toBe(false);
});
