import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mailApi, resetMailInstalled } from "./mailApi";

// signed in to a live Kanbo, whose mail function answers `answer`
vi.mock("../supabase", () => ({ supabase: { auth: { getSession: async () => ({ data: { session: { access_token: "jwt" } } }) } } }));
let answer: Record<string, unknown>;
beforeEach(() => { resetMailInstalled(); vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(answer), { status: 200 }))); });
afterEach(() => { vi.unstubAllGlobals(); resetMailInstalled(); });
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
    await expect(mailApi.threads("box", "important")).rejects.toThrow("No emails to show just now. Try again in a moment.");
    answer = { threads: [], nextPage: null }; // (the page before said there was more)
    await expect(mailApi.threads("box", "important", "", "p2")).rejects.toThrow("No more emails to show just now. Try again in a moment.");
    // one that lists what it was refused knows better
    answer = { threads: [], nextPage: "p3", ids: [] };
    expect(await mailApi.threads("box", "important", "", "p2")).toEqual({ threads: [], nextPage: "p3", ids: [] });
  });
});

describe("the unread counts", () => {
  it("leaves out one Google wouldn't give, rather than calling it none", async () => {
    answer = { counts: { important: null, news: 0, notifications: 3, all: 12, spam: 1, drafts: 2 } };
    expect(await mailApi.counts("box")).toEqual({ news: 0, notifications: 3, all: 12, spam: 1, drafts: 2 });
  });
});
