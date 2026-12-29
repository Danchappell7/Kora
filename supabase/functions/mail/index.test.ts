// @vitest-environment node
/* The `mail` Edge Function end to end, under a stubbed Deno, with one mailbox
   and a pretend Gmail that can refuse:
   - a page Google cuts short is asked for once more, two seconds on, and only
     the emails that failed; it lists any that still don't come;
   - asked for just those, it reads just those, and leaves out any that have
     left the view since;
   - a page none of which came is an error, never an empty folder;
   - an email that's gone since the list was made isn't missing;
   - an unread count Google won't give is null, not none. */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";

const ANA = "aaaaaaaa-0000-4000-8000-000000000001";
const BOX = "11111111-0000-4000-8000-000000000001";
const ENV: Record<string, string> = {
  SUPABASE_URL: "https://project.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service", SUPABASE_ANON_KEY: "anon",
  APP_URL: "https://www.kanbo.co.uk", GOOGLE_CLIENT_ID: "gid", GOOGLE_CLIENT_SECRET: "gsecret",
};

vi.mock("https://esm.sh/@supabase/supabase-js@2", () => ({
  createClient: () => ({
    auth: { getUser: async () => ({ data: { user: { id: ANA } }, error: null }) },
    from: () => {
      const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ error: null, data: {
        id: BOX, user_id: ANA, provider: "google", account_email: "ana@studio.example", access_token: "at-ana", refresh_token: "rt-ana", expires_at: new Date(Date.now() + 3600_000).toISOString(),
      } }) };
      return q;
    },
  }),
}));

/* ---------------- a pretend Gmail ---------------- */
type Answer = "ok" | "quota" | "gone" | "signin" | "broken" | "hangs";
let LIST: { ids: string[]; next?: string };
/** what each thread (or label) answers the first time it's asked for, the second… (the last one stands; none: ok) */
let ANSWERS: Record<string, Answer[]>;
/** the labels on each of a thread's messages (not said: one, in the inbox) */
let LABELS: Record<string, string[][]>;
let asked: string[];
let listAsked: URLSearchParams[];
const reply = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
function fakeFetch(input: string | URL, init: RequestInit = {}): Promise<Response> {
  const u = new URL(String(input)), path = u.pathname.replace("/gmail/v1/users/me", "");
  if (path === "/threads") { listAsked.push(u.searchParams); return Promise.resolve(reply(200, LIST.ids.length ? { threads: LIST.ids.map((id) => ({ id })), nextPageToken: LIST.next } : { resultSizeEstimate: 0 })); }
  const id = path.split("/")[2];
  const answers = ANSWERS[id] ?? ["ok"], answer = answers[Math.min(asked.filter((a) => a === id).length, answers.length - 1)];
  asked.push(id);
  if (answer === "quota") return Promise.resolve(reply(403, { error: { code: 403, message: "Quota exceeded for quota metric 'Total Query Cost' and limit 'Units per minute per user'", errors: [{ domain: "usageLimits", reason: "rateLimitExceeded" }] } }));
  if (answer === "gone") return Promise.resolve(reply(404, { error: { code: 404 } }));
  if (answer === "signin") return Promise.resolve(reply(401, { error: { code: 401, echoed_token: "at-ana" } }));
  if (answer === "broken") return Promise.resolve(reply(500, {}));
  if (answer === "hangs") return new Promise((_, no) => { init.signal?.addEventListener("abort", () => no(new DOMException("aborted", "AbortError"))); });
  if (path.startsWith("/labels/")) return Promise.resolve(reply(200, { threadsUnread: 4, threadsTotal: 9 }));
  return Promise.resolve(reply(200, { id, messages: (LABELS[id] ?? [["INBOX"]]).map((labelIds, i) => ({ id: `${id}f${i}`, labelIds, snippet: "Hi", internalDate: "1790000000000", payload: { headers: [{ name: "From", value: "Bo <bo@co.example>" }, { name: "Subject", value: `About ${id}` }] } })) }));
}

type Handler = (req: Request) => Promise<Response>;
let handler: Handler;
beforeAll(async () => {
  (globalThis as unknown as { Deno: unknown }).Deno = { serve: (h: Handler) => { handler = h; }, env: { get: (k: string) => ENV[k] } };
  await import("./index.ts");
});
beforeEach(() => {
  LIST = { ids: ["aaaaa1", "aaaaa2", "aaaaa3", "aaaaa4"], next: "p2" }; ANSWERS = {}; LABELS = {}; asked = []; listAsked = [];
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.stubGlobal("fetch", vi.fn(fakeFetch));
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

/** ask the function, and let `ms` go by; `answered` says whether it has */
async function ask(qs: string, ms = 2_000) {
  const out = { answered: false, status: 0, body: {} as Record<string, any> };
  const done = handler(new Request(`https://fn.test/mail?account=${BOX}&${qs}`, { headers: { Authorization: "Bearer jwt" } })).then(async (r) => {
    const text = await r.text();
    expect(text).not.toMatch(/\b(at|rt)-ana|gsecret/);
    Object.assign(out, { answered: true, status: r.status, body: JSON.parse(text) });
  });
  await vi.advanceTimersByTimeAsync(ms);
  return Object.assign(out, { done });
}
const ids = (body: Record<string, any>) => body.threads.map((t: { id: string }) => t.id);
const COULDNT = "Couldn't reach ana@studio.example just now. Try again in a moment.";

describe("a page of a view", () => {
  it("comes whole: each email asked for once, in Gmail's order", async () => {
    const r = await ask("action=threads&view=important", 0);
    expect(r).toMatchObject({ answered: true, status: 200, body: { nextPage: "p2", ids: LIST.ids } });
    expect(ids(r.body)).toEqual(LIST.ids);
    expect(asked).toEqual(LIST.ids);
    expect(r.body.threads[0]).toMatchObject({ subject: "About aaaaa1", participants: [{ name: "Bo", email: "bo@co.example" }] });
  });

  it("asks once more, two seconds on, for the ones that failed, and puts them in their places", async () => {
    ANSWERS = { aaaaa2: ["quota", "ok"], aaaaa3: ["broken", "ok"] };
    const r = await ask("action=threads&view=important", 1_500);
    expect(r.answered).toBe(false);
    expect(asked).toEqual(LIST.ids);
    await vi.advanceTimersByTimeAsync(1_000);
    await r.done;
    expect(asked.slice(4)).toEqual(["aaaaa2", "aaaaa3"]);
    expect(ids(r.body)).toEqual(LIST.ids);
    expect(r.body.ids).toEqual(LIST.ids);
  });

  it("asks again for one that timed out, too", async () => {
    ANSWERS = { aaaaa4: ["hangs", "ok"] };
    const r = await ask("action=threads&view=important", 13_000);
    expect(ids(r.body)).toEqual(LIST.ids);
    expect(r.body.ids).toEqual(LIST.ids);
  });

  it("lists the ones that still don't come where they belong, and sends the ones that did", async () => {
    ANSWERS = { aaaaa2: ["quota"], aaaaa3: ["quota"] };
    const r = await ask("action=threads&view=important");
    expect(r).toMatchObject({ status: 200, body: { nextPage: "p2", ids: LIST.ids } });
    expect(ids(r.body)).toEqual(["aaaaa1", "aaaaa4"]);
    expect(asked).toHaveLength(6); // twice each, and no more
  });

  it("is an error when none came, never an empty folder", async () => {
    ANSWERS = Object.fromEntries(LIST.ids.map((id) => [id, ["quota"]]));
    expect(await ask("action=threads&view=important")).toMatchObject({ status: 502, body: { error: COULDNT, reason: "unavailable" } });
    // (a lost sign-in is what to say, whichever failed first)
    ANSWERS.aaaaa3 = ["signin"]; asked = [];
    expect(await ask("action=threads&view=important")).toMatchObject({ status: 409, body: { reason: "reconnect" } });
  });

  it("doesn't call one that's gone since the list was made missing", async () => {
    ANSWERS = { aaaaa2: ["gone"] };
    const one = await ask("action=threads&view=important", 0); // (nothing to wait for)
    expect(one).toMatchObject({ answered: true, status: 200, body: { ids: ["aaaaa1", "aaaaa3", "aaaaa4"] } });
    expect(ids(one.body)).toEqual(["aaaaa1", "aaaaa3", "aaaaa4"]);
    // gone by the time it's asked for again
    ANSWERS = { aaaaa2: ["quota", "gone"] }; asked = [];
    expect((await ask("action=threads&view=important")).body.ids).toEqual(["aaaaa1", "aaaaa3", "aaaaa4"]);
    // all of them gone: there's nothing to say sorry for
    ANSWERS = Object.fromEntries(LIST.ids.map((id) => [id, ["gone"]])); asked = [];
    expect(await ask("action=threads&view=important", 0)).toMatchObject({ status: 200, body: { threads: [], ids: [] } });
  });

  it("an empty folder is empty", async () => {
    LIST = { ids: [] };
    expect(await ask("action=threads&view=spam", 0)).toMatchObject({ status: 200, body: { threads: [], nextPage: null, ids: [] } });
  });

  it("a search's next page comes short the same way", async () => {
    LIST.next = undefined;
    ANSWERS = { aaaaa1: ["quota"] };
    const r = await ask("action=threads&view=all&q=from%3Abo&page=p2");
    expect(listAsked).toHaveLength(1);
    expect(Object.fromEntries(listAsked[0])).toMatchObject({ q: "from:bo", pageToken: "p2" });
    expect(r.body).toMatchObject({ nextPage: null, ids: LIST.ids });
    expect(ids(r.body)).toEqual(["aaaaa2", "aaaaa3", "aaaaa4"]);
  });
});

describe("just the emails that didn't come", () => {
  it("reads those and nothing else, once more if refused, and lists any that still don't come", async () => {
    ANSWERS = { aaaaa3: ["quota", "ok"], aaaaa4: ["quota"] };
    const r = await ask("action=threads&view=important&ids=aaaaa1,aaaaa3,aaaaa4,../labels/SPAM");
    expect(r).toMatchObject({ status: 200, body: { nextPage: null, ids: ["aaaaa1", "aaaaa3", "aaaaa4"] } });
    expect(ids(r.body)).toEqual(["aaaaa1", "aaaaa3"]);
    expect(listAsked).toHaveLength(0); // (the list has moved on since, and costs too)
    expect(asked).toEqual(["aaaaa1", "aaaaa3", "aaaaa4", "aaaaa3", "aaaaa4"]);
    // none of them, again: why not
    expect(await ask("action=threads&view=important&ids=aaaaa4")).toMatchObject({ status: 502, body: { error: COULDNT, reason: "unavailable" } });
  });

  it("reads 50 at most", async () => {
    const many = Array.from({ length: 60 }, (_, i) => `bbbbb${(i + 16).toString(16)}`);
    expect((await ask(`action=threads&view=all&ids=${many.join()}`)).body.ids).toEqual(many.slice(0, 50));
    expect(asked).toHaveLength(50);
  });

  /** whether an email whose messages have these labels is still in the view */
  const still = async (from: string, ...messages: string[][]) => { LABELS = { aaaaa2: messages }; return (await ask(`action=threads&view=${from}&ids=aaaaa2`, 0)).body.ids.length === 1; };

  it("leaves out one that has left the view since: archived on a phone, say", async () => {
    for (const [view, label] of [["important", "INBOX"], ["news", "INBOX"], ["notifications", "INBOX"], ["all", "INBOX"], ["starred", "STARRED"], ["sent", "SENT"], ["drafts", "DRAFT"], ["spam", "SPAM"], ["bin", "TRASH"]]) {
      expect([view, await still(view, ["UNREAD", label], ["SENT", "DRAFT"].includes(label) ? [] : ["SENT"]), await still(view, ["UNREAD"])]).toEqual([view, true, false]);
    }
    // (one in the bin or in spam keeps its star)
    expect([await still("starred", ["STARRED", "TRASH"]), await still("starred", ["STARRED", "SPAM"]), await still("bin", ["STARRED", "TRASH"])]).toEqual([false, false, true]);
  });

  it("keeps one a search found, wherever it is: a search from All is of all mail, and so may a view of your own be", async () => {
    expect([await still("all&q=bo", ["SENT"]), await still("q%3Afrom%3Abo", ["SENT"]), await still("important&q=bo", ["SENT"])]).toEqual([true, true, false]);
  });

  it("but not in the bin or in spam, unless that's where the search looks", async () => {
    for (const bin of ["TRASH", "SPAM"]) for (const [view, looks] of [["all&q=bo", false], ["q%3Afrom%3Abo", false], ["q%3Acabinet", false], ["all&q=in%3Aanywhere+bo", true], ["q%3Ain%3A(spam+OR+trash)", true], ["starred&q=in%3Atrash+OR+in%3Aspam", true]] as const) {
      expect([view, await still(view, ["STARRED", bin]), await still(view, ["SENT", bin], ["STARRED"])]).toEqual([view, looks, true]); // (deleted, and just one of its messages)
    }
    LABELS = { aaaaa2: [["TRASH"]] }; // (what Gmail itself lists isn't questioned)
    expect((await ask("action=threads&view=q%3Afrom%3Abo", 0)).body.ids).toEqual(LIST.ids);
  });
});

describe("the unread counts", () => {
  it("one Google won't give is null, not none", async () => {
    ANSWERS = { CATEGORY_PERSONAL: ["quota"], CATEGORY_FORUMS: ["quota"] };
    const r = await ask("action=counts", 0);
    expect(r).toMatchObject({ status: 200, body: { counts: { important: null, news: 4, notifications: null, all: 4, spam: 4, drafts: 9 } } });
  });

  it("none of them is an error", async () => {
    ANSWERS = Object.fromEntries(["INBOX", "CATEGORY_PERSONAL", "CATEGORY_PROMOTIONS", "CATEGORY_UPDATES", "CATEGORY_FORUMS", "CATEGORY_SOCIAL", "SPAM", "DRAFT"].map((l) => [l, ["quota"]]));
    expect(await ask("action=counts", 0)).toMatchObject({ status: 502, body: { error: COULDNT } });
  });
});
