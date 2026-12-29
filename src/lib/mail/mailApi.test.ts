import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mailApi, resetMailInstalled } from "./mailApi";

// signed in to a live Kanbo, whose mail function answers `answer`
vi.mock("../supabase", () => ({ supabase: { auth: { getSession: async () => ({ data: { session: { access_token: "jwt" } } }) } } }));
let answer: Record<string, unknown>;
beforeEach(() => { resetMailInstalled(); vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(answer), { status: 200 }))); });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); resetMailInstalled(); });
const row = { id: "aaaaa1", subject: "Hello", date: 1 };
/** what the last call asked for */
const sent = () => Object.fromEntries(new URL(vi.mocked(fetch).mock.lastCall![0] as string, "https://project.supabase.co").searchParams);

describe("a page of emails", () => {
  it("passes on every email Gmail listed, those with no row too, and asks for just some of them", async () => {
    answer = { threads: [row], nextPage: "p2", ids: ["aaaaa1", "aaaaa2", 7] };
    expect(await mailApi.threads("box", "important")).toMatchObject({ threads: [{ id: "aaaaa1" }], nextPage: "p2", ids: ["aaaaa1", "aaaaa2"] });
    expect(sent()).toEqual({ action: "threads", account: "box", view: "important" });
    answer = { threads: [], nextPage: null, ids: [] };
    expect(await mailApi.threads("box", "important", "bo", undefined, ["aaaaa2", "aaaaa3"])).toEqual({ threads: [], nextPage: null, ids: [] });
    expect(sent()).toEqual({ action: "threads", account: "box", view: "important", q: "bo", ids: "aaaaa2,aaaaa3" });
  });

  it("an older mail function never says which were refused, so nothing is claimed", async () => {
    answer = { threads: [row], nextPage: "p2" };
    expect((await mailApi.threads("box", "important")).ids).toBeUndefined();
    answer = { threads: [], nextPage: null }; // empty, or every one of a few refused
    expect(await mailApi.threads("box", "important")).toEqual({ threads: [], nextPage: null, ids: undefined });
  });

  it("nothing at all from an older one, though there was more to come, was refused or has gone: what's said is true of both", async () => {
    answer = { threads: [], nextPage: "p2" };
    await expect(mailApi.threads("box", "important")).rejects.toThrow("No emails to show just now. Try again in a minute.");
    answer = { threads: [], nextPage: null }; // (the page before said there was more)
    await expect(mailApi.threads("box", "important", "", "p2")).rejects.toThrow("No more emails to show just now. Try again in a minute.");
    // one that lists what it was refused knows better
    answer = { threads: [], nextPage: "p3", ids: [] };
    expect(await mailApi.threads("box", "important", "", "p2")).toEqual({ threads: [], nextPage: "p3", ids: [] });
  });

  it("still nothing on an older one's last page a minute later, and that was the end of the list", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const more = async (after: number, a = answer) => { answer = a; vi.setSystemTime(Date.now() + after); return mailApi.threads("box", "important", "", "p2").then((r) => r.threads.length, () => "try again"); };
    const none = { threads: [], nextPage: null }, some = { threads: [row], nextPage: null };
    const list = async () => { answer = some; await mailApi.threads("box", "important"); };
    await list();
    expect([await more(0, none), await more(59_000), await more(1_000)]).toEqual(["try again", "try again", 0]);
    // the minute starts afresh with the list, and whenever something comes
    await list();
    expect([await more(0, none), await more(30_000, some), await more(30_000, none), await more(60_000)]).toEqual(["try again", 1, "try again", 0]);
    // more to come after it: Google refused this one, however long ago that began
    expect([await more(0, { threads: [], nextPage: "p3" }), await more(60_000)]).toEqual(["try again", "try again"]);
  });
});

describe("the unread counts", () => {
  it("leaves out one Google wouldn't give, rather than calling it none", async () => {
    answer = { counts: { important: null, news: 0, notifications: 3, all: 12, spam: 1, drafts: 2 } };
    expect(await mailApi.counts("box")).toEqual({ news: 0, notifications: 3, all: 12, spam: 1, drafts: 2 });
  });
});

describe("a mailbox whose sign-in has run out", () => {
  const refuse = (error: string) => vi.stubGlobal("fetch", vi.fn(async (_u: unknown, init?: RequestInit) => (init?.headers ? new Response(JSON.stringify({ error, reason: "reconnect" }), { status: 409 }) : new Response("{}", { status: 401 }))));
  it("says so without naming a page of Settings that isn't there, whichever mail function answers", async () => {
    for (const error of ["Google wants you to sign in to bo@co.example again. Reconnect it in Settings › Accounts.", "Google wants you to sign in to bo@co.example again."]) {
      refuse(error);
      await expect(mailApi.threads("box", "important")).rejects.toMatchObject({ message: "Google wants you to sign in to bo@co.example again.", reason: "reconnect", status: 409 });
    }
  });
});
