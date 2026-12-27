import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OutboxItem } from "../../../../supabase/functions/_shared/crm/types";
import type { CrmBackend } from "../../data/backend";
import { dock, dropDraft, getDraft, saveDraft, useDock, type Draft } from "./drafts";
import { UNDO_HOLD_MS } from "./lib";
import { sendEach, sendOne, type SendDeps } from "./send";

const draft = (p: Partial<Draft> = {}): Draft => ({ id: "d1", key: "new", scope: "w:me", mailboxId: "box", mode: "one", to: [{ email: "ann@acme.com", name: "Ann", recordId: "r1" }], cc: [], bcc: [], recordIds: ["r1"], leftOut: [], subject: "Hello", body: "Hi Ann", threadId: null, updatedAt: 0, ...p });
const mail = { mailboxId: "box", to: ["ann@acme.com"], subject: "Hello", body: "Hi Ann" };
const settle = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };

function setup(over: Partial<CrmBackend> = {}) {
  let undo: (() => void) | undefined;
  const toast = { toast: vi.fn(), success: vi.fn(), error: vi.fn(), action: vi.fn((_m: string, _l: string, run: () => void) => { undo = run; return "t"; }) };
  const backend = { sendEmail: vi.fn(async () => ({ id: "o1" }) as OutboxItem), sendMass: vi.fn(async () => [{ id: "o1" }, { id: "o2" }] as OutboxItem[]), cancelEmail: vi.fn(async () => undefined), ...over } as unknown as CrmBackend;
  const compose = vi.fn();
  return { deps: { backend, toast, compose } as unknown as SendDeps, backend, toast, compose, undo: () => undo!() };
}
beforeEach(() => { vi.useFakeTimers({ now: new Date("2026-03-02T10:00:00Z") }); localStorage.clear(); dock.reset(); });
afterEach(() => { vi.useRealTimers(); });

describe("sending one", () => {
  it("queues it at once with a short hold, and forgets the draft when the server has it", async () => {
    const t = setup();
    sendOne(t.deps, draft(), mail, null, "Ann");
    expect(getDraft("d1")).toBeDefined(); // still safe until then
    await settle();
    expect(t.backend.sendEmail).toHaveBeenCalledWith({ ...mail, holdMs: UNDO_HOLD_MS });
    expect(getDraft("d1")).toBeUndefined();
  });
  it("Undo cancels it there and opens the draft again as it was", async () => {
    const t = setup();
    sendOne(t.deps, draft(), mail, null, "Ann");
    await settle(); t.undo(); await settle();
    expect(t.backend.cancelEmail).toHaveBeenCalledWith("o1");
    expect(getDraft("d1")).toMatchObject({ subject: "Hello", body: "Hi Ann" });
    expect(t.compose).toHaveBeenCalledTimes(1);
  });
  it("Undo pressed before the server has answered still stops it", async () => {
    let done!: (o: OutboxItem) => void;
    const t = setup({ sendEmail: vi.fn(() => new Promise<OutboxItem>((r) => { done = r; })) } as Partial<CrmBackend>);
    sendOne(t.deps, draft(), mail, null, "Ann");
    vi.advanceTimersByTime(600);
    t.undo(); await settle();
    expect(t.backend.cancelEmail).not.toHaveBeenCalled();
    done({ id: "late" } as OutboxItem); await settle();
    expect(t.backend.cancelEmail).toHaveBeenCalledWith("late");
    expect(getDraft("d1")).toBeDefined();
  });
  it("says so when it has already gone, and doesn't bring back something that was sent", async () => {
    const t = setup({ cancelEmail: vi.fn(async () => { throw new Error("It has already gone."); }) } as Partial<CrmBackend>);
    sendOne(t.deps, draft(), mail, null, "Ann");
    await settle(); t.undo(); await settle();
    expect(t.toast.error).toHaveBeenCalledWith("That email had already gone.");
    expect(t.compose).not.toHaveBeenCalled();
  });
  it("a refusal is never announced as on its way first", async () => {
    const t = setup({ sendEmail: vi.fn(async () => { throw new Error("No."); }) } as Partial<CrmBackend>);
    sendOne(t.deps, draft(), mail, null, "Ann");
    await settle(); vi.advanceTimersByTime(2000);
    expect(t.toast.action).not.toHaveBeenCalled();
    expect(t.toast.error).toHaveBeenCalledTimes(1);
  });
  it("a failed send opens the draft again with the reason", async () => {
    const t = setup({ sendEmail: vi.fn(async () => { throw new Error("Your mailbox needs connecting again."); }) } as Partial<CrmBackend>);
    sendOne(t.deps, draft(), mail, null, "Ann");
    await settle();
    expect(getDraft("d1")?.body).toBe("Hi Ann");
    expect(t.compose).toHaveBeenCalledTimes(1);
    expect(dock.takeError("d1")).toContain("needs connecting again");
  });
  it("keeps the time someone chose", async () => {
    const t = setup(), at = "2026-03-03T09:00:00.000Z";
    sendOne(t.deps, draft(), mail, at, "Ann");
    expect(t.backend.sendEmail).toHaveBeenCalledWith({ ...mail, sendAt: at });
  });
});

describe("sending to many", () => {
  const m = { mailboxId: "box", subject: "Hello", body: "Hi {{first_name}}" };
  it("sends the tokens as written, for the server to fill for each, and says who was left out", async () => {
    const t = setup();
    sendEach(t.deps, draft({ mode: "each" }), m, ["r1", "r2", "r3"], null);
    await settle();
    expect(t.backend.sendMass).toHaveBeenCalledWith(expect.objectContaining({ body: "Hi {{first_name}}" }), ["r1", "r2", "r3"]);
    expect(t.toast.toast).toHaveBeenCalledWith(expect.stringMatching(/^1 person was left out/));
  });
  it("Undo stops the ones still waiting and says how many had gone", async () => {
    let n = 0;
    const t = setup({ cancelEmail: vi.fn(async () => { if (n++ === 0) throw new Error("gone"); }) } as Partial<CrmBackend>);
    sendEach(t.deps, draft({ mode: "each" }), m, ["r1", "r2"], null);
    await settle(); t.undo(); await settle();
    expect(t.toast.error).toHaveBeenCalledWith("1 email had already gone. The rest are stopped.");
  });
});

describe("drafts on this device", () => {
  it("survive a damaged store, and keep the latest two hundred", () => {
    localStorage.setItem("kanbo-crm-drafts", "{not json"); dock.reset();
    expect(getDraft("x")).toBeUndefined();
    for (let i = 0; i < 205; i++) saveDraft(draft({ id: `n${i}` }));
    expect(getDraft("n204")).toBeDefined(); expect(getDraft("n0")).toBeUndefined();
    dropDraft("n204"); expect(getDraft("n204")).toBeUndefined();
  });
  it("opening the same person twice comes back to one window; another person gets their own; closing tells its opener", () => {
    const host = {}, other = {}, closed = vi.fn(); dock.mount(host, { close: closed }); dock.mount(other, { close: vi.fn() });
    const base = { scope: "w:me", mailboxId: "box" };
    const { result } = renderHook(() => useDock());
    act(() => { dock.open(host, { recordIds: ["r1"] }, base); dock.open(host, { recordIds: ["r1"] }, base); dock.open(other, { recordIds: ["r2"] }, base); });
    expect(result.current.windows.map((w) => w.draft.recordIds)).toEqual([["r1"], ["r2"]]);
    expect(result.current.windows[0].nudge).toBe(1); // brought back to the front, not doubled
    act(() => dock.close(result.current.windows[0].id));
    expect(closed).toHaveBeenCalledTimes(1);
    expect(result.current.windows).toHaveLength(1);
  });
  it("writing to the same person again brings back what was half written", () => {
    const host = {}; dock.mount(host, { close: vi.fn() });
    const base = { scope: "w:me", mailboxId: "box" };
    const { result } = renderHook(() => useDock());
    act(() => dock.open(host, { recordIds: ["r1"] }, base));
    const w = result.current.windows[0];
    act(() => { saveDraft({ ...w.draft, body: "Half a thought" }); dock.close(w.id); dock.open(host, { recordIds: ["r1"] }, base); });
    expect(result.current.windows[0]).toMatchObject({ restored: true, draft: { body: "Half a thought" } });
  });
});
