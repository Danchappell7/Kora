/* Whose data is cached on this device — shared desks, several tabs, full storage. */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { Task } from "../data/types";

const task = (id: string) => ({ id, title: `Task ${id}` } as unknown as Task);

/** a fresh page: new module state (this tab's queue is read from storage once, at import) */
async function freshTab() {
  vi.resetModules();
  const ld = await import("./localData");
  const { offlineQueue } = await import("../lib/offlineQueue");
  return { ...ld, offlineQueue };
}

beforeEach(() => { localStorage.clear(); sessionStorage.clear(); });
afterEach(() => { vi.restoreAllMocks(); });

describe("local data belongs to one account at a time", () => {
  it("never replays another account's queued edits; parks and restores them instead", async () => {
    const { claimLocalData, offlineQueue, SNAPSHOT_KEY, OWNER_KEY, STASH_PREFIX } = await freshTab();
    expect(claimLocalData("user-a")).toBe(false);
    offlineQueue.enqueueCreate(task("t1"), "user-a");
    offlineQueue.enqueueUpdate("t9", { title: "renamed" });
    localStorage.setItem(SNAPSHOT_KEY, JSON.stringify({ uid: "user-a", boot: {} }));

    expect(claimLocalData("user-b")).toBe(true); // this page showed user-a → reload
    expect(offlineQueue.size()).toBe(0);
    expect(localStorage.getItem(SNAPSHOT_KEY)).toBeNull();
    expect(localStorage.getItem(OWNER_KEY)).toBe("user-b");
    expect(JSON.parse(localStorage.getItem(STASH_PREFIX + "user-a") || "[]")).toHaveLength(2);

    claimLocalData("user-a");
    expect(offlineQueue.all().map((m) => m.kind)).toEqual(["create", "update"]);
    expect(localStorage.getItem(STASH_PREFIX + "user-a")).toBeNull();
  });

  it("infers the owner of data cached before owner tracking existed", async () => {
    let t = await freshTab();
    localStorage.setItem(t.SNAPSHOT_KEY, JSON.stringify({ uid: "old-user", boot: {} }));
    expect(t.claimLocalData("new-user")).toBe(true);
    expect(localStorage.getItem(t.SNAPSHOT_KEY)).toBeNull();

    localStorage.clear();
    t = await freshTab();
    localStorage.setItem(t.SNAPSHOT_KEY, JSON.stringify({ uid: "same", boot: {} }));
    expect(t.claimLocalData("same")).toBe(false);
    expect(localStorage.getItem(t.SNAPSHOT_KEY)).not.toBeNull();
  });

  it("sign-out drops the snapshot and queue but keeps the owner and view state for the same person", async () => {
    let t = await freshTab();
    t.claimLocalData("user-a");
    t.offlineQueue.enqueueCreate(task("t1"), "user-a");
    localStorage.setItem(t.SNAPSHOT_KEY, "{}");
    localStorage.setItem("kanbo-filters:my", '{"priority":"high"}');
    localStorage.setItem("kanbo-filters:p-secret", '{"hideDone":true}');
    localStorage.setItem("kanbo-inbox-seen", "123");
    localStorage.setItem("kanbo-templates", '[{"id":"tpl-1","name":"Theirs"}]');
    // (a project template holds a project's name, its task titles and notes)
    localStorage.setItem("kanbo-project-templates", '[{"id":"ptpl-1","name":"Acquisition of Target Co","emoji":"🔒","color":"#000","tasks":[{"title":"Draft SPA for Target Co","description":"Price £4.2m"}]}]');
    localStorage.setItem("kanbo-app-theme", "light");
    sessionStorage.setItem("kanbo-needs-password", "invite");
    t.clearLocalUserData();
    expect(t.offlineQueue.size()).toBe(0);
    expect(localStorage.getItem(t.SNAPSHOT_KEY)).toBeNull();
    expect(sessionStorage.getItem("kanbo-needs-password")).toBeNull();
    expect(localStorage.getItem(t.OWNER_KEY)).toBe("user-a");
    expect(localStorage.getItem("kanbo-app-theme")).toBe("light");

    // the same person signs back in (after the sign-out reload): nothing to reset
    t = await freshTab();
    expect(t.claimLocalData("user-a")).toBe(false);
    expect(localStorage.getItem("kanbo-filters:my")).toBe('{"priority":"high"}');
    expect(localStorage.getItem("kanbo-inbox-seen")).toBe("123");
    expect(localStorage.getItem("kanbo-templates")).not.toBeNull();
    expect(localStorage.getItem("kanbo-project-templates")).not.toBeNull();

    // someone else signs in: their view state goes, and the page must reload
    localStorage.setItem("kanbo-onboarded", "1");
    t = await freshTab();
    expect(t.claimLocalData("user-b")).toBe(true);
    // (every list's filters: another account's can hide user-b's tasks)
    expect(localStorage.getItem("kanbo-filters:my")).toBeNull();
    expect(localStorage.getItem("kanbo-filters:p-secret")).toBeNull();
    expect(localStorage.getItem("kanbo-inbox-seen")).toBeNull();
    expect(localStorage.getItem("kanbo-onboarded")).toBeNull();
    // (their per-browser templates never move up into user-b's library)
    expect(localStorage.getItem("kanbo-templates")).toBeNull();
    // (nor are user-a's project templates offered in user-b's New project)
    expect(localStorage.getItem("kanbo-project-templates")).toBeNull();
    expect(localStorage.getItem("kanbo-app-theme")).toBe("light");
    // …and after that reload, no loop
    t = await freshTab();
    expect(t.claimLocalData("user-b")).toBe(false);
  });

  it("what waits comes back whole after a session that ran out, a cleared field, who's to be told and a checklist with it; and only for them", async () => {
    let t = await freshTab(); t.claimLocalData("user-a"); const q = t.offlineQueue; q.setUser("user-a");
    q.enqueueUpdate("t1", { assigneeId: "user-c", dueDate: undefined }, "user-a", { moves: { tags: { put: { Press: true }, off: [] } } }); q.tellLater("t1", { who: ["user-c"], title: "Row 1" });
    q.enqueueItem("t2", { id: "i1", title: "Ring the printer", done: false, position: 0 }, "user-a");
    const but = (ops: readonly object[]) => ops.map((m) => ({ ...m, id: 0, ts: 0 })), was = but(q.all()); t.parkLocalData("user-a");
    t = await freshTab(); t.claimLocalData("user-b"); t.offlineQueue.setUser("user-b"); expect(t.offlineQueue.all()).toEqual([]);
    t = await freshTab(); t.claimLocalData("user-a"); t.offlineQueue.setUser("user-a"); const now = but(t.offlineQueue.all());
    expect(now).toEqual(was); expect("dueDate" in (now[0] as unknown as { patch: object }).patch).toBe(true);
  });

  it("the phone app, out of sight as the session ends: a sign-out takes all of its copy, a session that ran out only the invitation", async () => {
    const t = await freshTab(), copy = JSON.stringify({ at: Date.now(), path: "/inbox", kept: { "kanbo-claim": "{}", "kanbo-draft:user-a:t1": "They open in" } });
    t.claimLocalData("user-a");
    localStorage.setItem("kanbo-app-away", copy); t.parkLocalData("user-a");
    expect(JSON.parse(localStorage.getItem("kanbo-app-away")!)).toMatchObject({ path: "/inbox", kept: { "kanbo-draft:user-a:t1": "They open in" } });
    expect(localStorage.getItem("kanbo-app-away")).not.toContain("kanbo-claim");
    localStorage.setItem("kanbo-app-away", copy); t.clearLocalUserData(null);
    expect(localStorage.getItem("kanbo-app-away")).toBeNull();
  });

  it("a project template saved on this device (a project's name, task titles and notes) isn't offered to the next account", async () => {
    const t = await freshTab();
    const tpl = await import("../lib/templates");
    const { filtersKey, readFilters } = await import("../lib/taskOps");
    t.claimLocalData("user-a");
    expect(tpl.storeProjectTemplate({ name: "Acquisition of Target Co", emoji: "🔒", color: "#64748B",
      tasks: [{ title: "Draft SPA for Target Co", description: "Price £4.2m, earn-out 18 months" }] })).not.toBeNull();
    localStorage.setItem(filtersKey("my"), JSON.stringify({ priority: "urgent", hideDone: true }));
    t.clearLocalUserData();                       // user-a signs out…
    expect(t.claimLocalData("user-a")).toBe(false); // …and back in: still theirs
    expect(tpl.getUserProjectTemplates().map((x) => x.name)).toEqual(["Acquisition of Target Co"]);
    t.clearLocalUserData();
    t.claimLocalData("user-b");                   // someone else signs in at the same desk
    expect(tpl.getUserProjectTemplates()).toEqual([]);
    expect(tpl.getProjectTemplates().some((x) => /Target Co/.test(x.name))).toBe(false);
    expect(readFilters("my")).toMatchObject({ priority: "all", hideDone: false });
  });

  it("clears another tab's in-memory edits when a different account signs in elsewhere", async () => {
    // tab Y: user-a with queued update/delete edits (no create to infer an owner from)
    const y = await freshTab();
    y.claimLocalData("user-a");
    y.offlineQueue.enqueueUpdate("t1", { title: "A's edit" });
    y.offlineQueue.enqueueDelete("t2");
    // tab X signed user-a out (empty stored queue) and user-b signed in there
    localStorage.setItem(y.QUEUE_KEY, "[]");
    localStorage.setItem(y.OWNER_KEY, "user-b");

    // SIGNED_IN(user-b) reaches tab Y
    expect(y.claimLocalData("user-b")).toBe(true);
    expect(y.offlineQueue.size()).toBe(0);
    const parked = JSON.parse(localStorage.getItem(y.STASH_PREFIX + "user-a") || "[]") as { kind: string }[];
    expect(parked.map((m) => m.kind)).toEqual(["update", "delete"]);
  });

  it("leaves the new account's stored queue alone when clearing another tab's memory", async () => {
    const y = await freshTab();
    y.claimLocalData("user-a");
    y.offlineQueue.enqueueUpdate("t1", { title: "A's edit" });
    const bQueue = JSON.stringify([{ id: "q-b", ts: 1, kind: "delete", taskId: "tb" }]);
    localStorage.setItem(y.QUEUE_KEY, bQueue);
    localStorage.setItem(y.OWNER_KEY, "user-b");
    y.claimLocalData("user-b");
    expect(y.offlineQueue.size()).toBe(0);
    expect(localStorage.getItem(y.QUEUE_KEY)).toBe(bQueue);
  });

  it("fails closed when storage is full: the queue is still emptied and the owner switched", async () => {
    const t = await freshTab();
    t.claimLocalData("user-a");
    t.offlineQueue.enqueueUpdate("t1", { title: "offline" });
    t.offlineQueue.enqueueDelete("t2");
    localStorage.setItem(t.SNAPSHOT_KEY, JSON.stringify({ uid: "user-a", big: "x".repeat(1000) }));
    const real = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, k: string, v: string) {
      if (k.startsWith(t.STASH_PREFIX)) throw new DOMException("quota", "QuotaExceededError");
      return real.call(this, k, v);
    });
    vi.spyOn(console, "error").mockImplementation(() => {});

    t.claimLocalData("user-b");
    expect(t.offlineQueue.size()).toBe(0);
    expect(localStorage.getItem(t.OWNER_KEY)).toBe("user-b");
    expect(localStorage.getItem(t.SNAPSHOT_KEY)).toBeNull();
  });

  it("parks this tab's edits when the session ends elsewhere, and restores them for the same person", async () => {
    const t = await freshTab();
    t.claimLocalData("user-a");
    t.offlineQueue.enqueueUpdate("t1", { title: "offline" }, "user-a");
    t.offlineQueue.enqueueComment({ id: "c1", taskId: "t1", authorId: "user-a", authorName: "Ada", body: "On it", createdAt: "2026-12-30T10:00:00Z" }, "Call the printer", "user-a");
    t.parkLocalData("user-a");
    expect(t.offlineQueue.size()).toBe(0);
    // parked twice (two tabs holding the same queued op) → still one copy
    const op = JSON.parse(localStorage.getItem(t.STASH_PREFIX + "user-a") || "[]");
    t.offlineQueue.clear();
    localStorage.setItem(t.QUEUE_KEY, JSON.stringify(op));
    const other = await freshTab();
    other.parkLocalData("user-a");
    expect(JSON.parse(localStorage.getItem(t.STASH_PREFIX + "user-a") || "[]")).toHaveLength(2);

    const back = await freshTab();
    back.claimLocalData("user-a");
    expect(back.offlineQueue.all().map((m) => m.kind)).toEqual(["update", "comment"]);
    expect(back.offlineQueue.all()[1]).toMatchObject({ taskId: "t1", title: "Call the printer", userId: "user-a", comment: { id: "c1", body: "On it" } });
  });

  const said = (id: string, by: string) => ({ id, taskId: "t1", authorId: by, authorName: by, body: `From ${by}`, createdAt: "2026-12-30T10:00:00Z" });

  it("what someone wrote stays theirs when somebody else was here in between and the store heard of the sign-in first", async () => {
    const t = await freshTab();
    t.claimLocalData("user-a");
    t.offlineQueue.enqueueComment(said("c1", "user-a"), "Call the printer", "user-a");
    t.offlineQueue.setUser(null); // the sign-in ran out
    const other = await freshTab();
    other.offlineQueue.setUser("user-b"); other.claimLocalData("user-b"); other.offlineQueue.setUser(null);
    const back = await freshTab();
    back.offlineQueue.setUser("user-a"); // (what the store does as it hears of it)
    back.claimLocalData("user-a");
    expect(back.offlineQueue.all()).toEqual([expect.objectContaining({ kind: "comment", userId: "user-a", title: "Call the printer" })]);
    expect(localStorage.getItem(back.STASH_PREFIX + "user-b")).toBeNull();
  });

  it("what was set aside under the wrong name goes to whoever made it, never out under that name", async () => {
    localStorage.setItem("kanbo-offline-stash-user-b", JSON.stringify([
      { id: "q-1", ts: 1, kind: "comment", taskId: "t1", title: "Call the printer", userId: "user-a", comment: said("c1", "user-a"), tried: true },
      { id: "q-2", ts: 2, kind: "comment", taskId: "t1", title: "Call the printer", userId: "user-b", comment: said("c2", "user-b") },
    ]));
    const b = await freshTab();
    b.claimLocalData("user-b");
    expect(b.offlineQueue.all().map((m) => m.kind === "comment" && [m.userId, m.comment.id, !!m.tried])).toEqual([["user-b", "c2", false]]);
    const a = await freshTab();
    a.claimLocalData("user-a");
    expect(a.offlineQueue.all().map((m) => m.kind === "comment" && [m.userId, m.comment.id, !!m.tried])).toEqual([["user-a", "c1", true]]);
  });

  it("signing out throws away what the person agreed to, though the store has turned away from them already", async () => {
    const t = await freshTab();
    t.claimLocalData("user-a");
    t.offlineQueue.enqueueUpdate("t1", { title: "offline" }, "user-a");
    t.offlineQueue.setUser(null);
    t.clearLocalUserData("user-a");
    const back = await freshTab();
    back.claimLocalData("user-a"); back.offlineQueue.setUser("user-a");
    expect(back.offlineQueue.all()).toEqual([]);
  });

  const CRM = { local: ["kanbo-crm-note:una:1", "kanbo-crm-drafts", "kanbo:crm-import:x:2:y"], tab: ["kanbo-crm-chat:ws:una", "kanbo.crm.view-drafts", "kanbo.crm.workflow-steps", "kanbo.crm.workflow-draft.1"] };
  const KEPT = ["kanbo-crm-theme", "kanbo-crm-sidebar", "kanbo-crm-peek-width", "kanbo-crm-deletes:ws:una"];
  const fillCrm = () => { [...CRM.local, ...KEPT].forEach((k) => localStorage.setItem(k, "Una's")); CRM.tab.forEach((k) => sessionStorage.setItem(k, "Una's")); };
  it("what's half-written in the CRM goes when a different account signs in, not when the same one comes back", async () => {
    const una = await freshTab();
    una.claimLocalData("una");
    fillCrm();
    const again = await freshTab();
    again.claimLocalData("una");
    expect(localStorage.getItem("kanbo-crm-drafts")).toBe("Una's");
    const ben = await freshTab();
    ben.claimLocalData("ben");
    expect(CRM.local.concat(KEPT).filter((k) => localStorage.getItem(k) !== null)).toEqual(KEPT);
    expect(sessionStorage.length).toBe(0);
  });

  it("somebody else on this phone doesn't start with when the last one was here; the same person does", async () => {
    sessionStorage.setItem("kanbo-app-since", "1767000000000");
    (await freshTab()).claimLocalData("una"); (await freshTab()).claimLocalData("una"); expect(sessionStorage.getItem("kanbo-app-since")).toBe("1767000000000");
    (await freshTab()).claimLocalData("ben"); expect(sessionStorage.getItem("kanbo-app-since")).toBeNull();
  });

  it("another tab's CRM text goes too when someone else signed in elsewhere, and theirs on the device is left alone", async () => {
    const tab = await freshTab();
    tab.claimLocalData("una");
    fillCrm();
    localStorage.setItem(tab.OWNER_KEY, "ben"); // Ben signed in in the other tab
    tab.claimLocalData("ben");
    expect(sessionStorage.length).toBe(0);
    expect(localStorage.getItem("kanbo-crm-drafts")).not.toBeNull();
  });

  it("forgets a stored Supabase session", async () => {
    const t = await freshTab();
    localStorage.setItem("sb-abcd-auth-token", "{}");
    localStorage.setItem("sb-abcd-auth-token-code-verifier", "v");
    localStorage.setItem("custom-key", "{}");
    localStorage.setItem("kanbo-app-theme", "dark");
    t.forgetStoredSession("custom-key");
    expect(localStorage.getItem("sb-abcd-auth-token")).toBeNull();
    expect(localStorage.getItem("sb-abcd-auth-token-code-verifier")).toBeNull();
    expect(localStorage.getItem("custom-key")).toBeNull();
    expect(localStorage.getItem("kanbo-app-theme")).toBe("dark");
  });
});
