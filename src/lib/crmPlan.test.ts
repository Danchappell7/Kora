/* Which teams have the CRM (0069): everything as before until there's a yes that it's the paid part, and after that what the
   database says, kept for the session and, for when there's no connection, on this device. */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ client: true, says: null as unknown, calls: [] as unknown[][] }));
vi.mock("./supabase", () => ({
  isSupabaseConfigured: true,
  get supabase() { return h.client ? { rpc: async (...a: unknown[]) => { h.calls.push(a); return typeof h.says === "function" ? (h.says as () => unknown)() : h.says; } } : null; },
}));
import { clearCrmData } from "./crmLocal";
import { __forgetCrmPlan, askAfterRefusal, askCrmPlan, askForCrm, askNow, crmOpenIn, dayWords, firstOpen, useAskAgain, useCrmAnswered, useCrmPlan, useCrmSaid } from "./crmPlan";

const ok = (data: unknown) => ({ data, error: null }), no = (code: string, message = "") => ({ data: null, error: { code, message } });
const team = (id: string, open: boolean, more: object = {}) => ({ id, open, until: null, asked: null, ...more });
const PAID = ok({ paid: true, teams: [team("w1", false), team("w2", true, { until: "2027-01-14" })] });
const see = (state: "visible" | "hidden") => { Object.defineProperty(document, "visibilityState", { configurable: true, value: state }); document.dispatchEvent(new Event("visibilitychange")); };
beforeEach(() => { __forgetCrmPlan(); localStorage.clear(); h.client = true; h.says = PAID; h.calls.length = 0; });
afterEach(() => { cleanup(); vi.useRealTimers(); delete (window as { Capacitor?: unknown }).Capacitor; Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" }); });
/** Kanbo closed and opened again: only what's on this device is left. */
const opened = () => { __forgetCrmPlan(); return renderHook(() => useCrmPlan("ada")); };
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

describe("which teams have the CRM", () => {
  it("is all of them in the demo, before 0069, with the switch off, and when nobody has ever answered", async () => {
    const all: [string, () => void][] = [
      ["the demo", () => { h.client = false; }], ["before 0069", () => { h.says = no("PGRST202", "Could not find the function public.my_crm"); }], ["as Postgres says it", () => { h.says = no("42883"); }],
      ["off", () => { h.says = ok({ paid: false, teams: [team("w1", true)] }); }], ["down", () => { h.says = no("57014"); }], ["no connection", () => { h.says = () => { throw new TypeError("Failed to fetch"); }; }],
      ["an answer that isn't one", () => { h.says = ok(null); }],
    ];
    for (const [what, set] of all) {
      set(); const { result, unmount } = opened(); await settle();
      expect([result.current.paid, crmOpenIn(result.current, "w1"), crmOpenIn(result.current, "w9")], what).toEqual([false, true, true]);
      expect(localStorage.getItem("kanbo-crm-plan"), what).toBeNull(); unmount(); h.client = true;
    }
  });

  it("is what the database says once it's paid; one it doesn't name isn't closed", async () => {
    const { result } = opened(); expect(result.current.paid).toBe(false); await settle();
    expect(["w1", "w2", "w9"].map((w) => crmOpenIn(result.current, w))).toEqual([false, true, true]); expect(crmOpenIn(result.current, null)).toBe(false);
    expect(result.current.teams.w2.until).toBe("2027-01-14"); expect(h.calls).toEqual([["my_crm"]]);
  });

  it("keeps the last answer: at once when Kanbo opens again, and while there's no connection", async () => {
    opened(); await settle(); h.says = no("57014");
    const { result } = opened(); expect(crmOpenIn(result.current, "w1")).toBe(false); await settle();
    expect(["w1", "w2"].map((w) => crmOpenIn(result.current, w))).toEqual([false, true]);
  });

  it("is one person's, and forgotten when they sign out, or when the switch is turned off", async () => {
    opened(); await settle(); h.says = no("57014");
    expect(renderHook(() => useCrmPlan("bo")).result.current.paid).toBe(false); cleanup();
    clearCrmData(); expect(opened().result.current.paid).toBe(false); cleanup();
    h.says = PAID; opened(); await settle(); h.says = ok({ paid: false, teams: [] });
    const { result } = opened(); expect(result.current.paid).toBe(true); await settle(); expect(result.current.paid).toBe(false); expect(localStorage.getItem("kanbo-crm-plan")).toBeNull();
  });
  it("is every team again if the update is taken out of the database", async () => {
    opened(); await settle(); cleanup(); h.says = no("PGRST202", "Could not find the function public.my_crm");
    const { result } = opened(); expect(crmOpenIn(result.current, "w1")).toBe(false); await settle(); expect(crmOpenIn(result.current, "w1")).toBe(true); expect(localStorage.getItem("kanbo-crm-plan")).toBeNull();
  });

  it("is asked once for the session, and again when Kanbo comes back to the front after a while", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    opened(); renderHook(() => useCrmPlan("ada")); await settle(); expect(h.calls).toHaveLength(1);
    see("hidden"); see("visible"); await settle(); expect(h.calls).toHaveLength(1);
    vi.setSystemTime(Date.now() + 6 * 60_000); h.says = ok({ paid: true, teams: [team("w1", true)] });
    act(() => see("hidden")); expect(h.calls).toHaveLength(1);
    act(() => see("visible")); await settle(); expect(h.calls).toHaveLength(2);
  });

  it("is asked again as soon as there's a connection, if nobody answered", async () => {
    h.says = no(""); const { result } = opened(); await settle(); expect(result.current.paid).toBe(false);
    h.says = PAID; act(() => { window.dispatchEvent(new Event("online")); }); await settle(); expect(crmOpenIn(result.current, "w1")).toBe(false);
  });

  it("never keeps anyone waiting for long", async () => {
    vi.useFakeTimers(); h.says = () => new Promise(() => {});
    let got: unknown; void askCrmPlan("ada").then((p) => { got = p; }); await vi.advanceTimersByTimeAsync(3900); expect(got).toBeUndefined();
    await vi.advanceTimersByTimeAsync(200); expect(got).toMatchObject({ paid: false });
  });

  it("an answer that comes late still counts, the moment it's here", async () => {
    opened(); await settle(); cleanup(); vi.useFakeTimers();
    h.says = () => new Promise((r) => setTimeout(() => r(ok({ paid: true, teams: [team("w1", true)] })), 4600));
    const { result } = opened(); await act(() => vi.advanceTimersByTimeAsync(4500)); expect(crmOpenIn(result.current, "w1")).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(200)); expect(crmOpenIn(result.current, "w1")).toBe(true); expect(h.calls).toHaveLength(2);
  });
  it("…but never over the answer to a later question, nor over a request made since, nor into the next person's keeping", async () => {
    vi.useFakeTimers(); const slow = (data: object, ms: number) => () => new Promise((r) => setTimeout(() => r(ok(data)), ms));
    const { result } = opened(); await act(() => vi.advanceTimersByTimeAsync(0));
    h.says = slow({ paid: true, teams: [team("w1", false)] }, 9000); void askNow("ada"); await act(() => vi.advanceTimersByTimeAsync(4100));
    h.says = ok({ paid: true, teams: [team("w1", true)] }); await act(async () => { await askNow("ada"); }); expect(crmOpenIn(result.current, "w1")).toBe(true);
    await act(() => vi.advanceTimersByTimeAsync(6000)); expect(crmOpenIn(result.current, "w1")).toBe(true);
    h.says = slow({ paid: true, teams: [team("w1", false)] }, 9000); void askNow("ada"); await act(() => vi.advanceTimersByTimeAsync(100));
    h.says = ok({ ok: true, asked: "2027-01-02" }); await act(async () => { await askForCrm("ada", "w1", ""); }); await act(() => vi.advanceTimersByTimeAsync(9000)); expect(result.current.teams.w1.asked).toBe("2027-01-02");
    h.says = slow({ paid: true, teams: [team("w1", false)] }, 9000); void askNow("ada"); await act(() => vi.advanceTimersByTimeAsync(4100)); clearCrmData(); await act(() => vi.advanceTimersByTimeAsync(6000)); expect(localStorage.getItem("kanbo-crm-plan")).toBeNull();
  });
  it("with no answer, a page that waits for one asks again after 5 seconds, 15, and then every 30; not out of sight, and not once it's heard", async () => {
    vi.useFakeTimers(); h.says = no("57014"); const { result } = renderHook(() => { useAskAgain("ada"); return useCrmPlan("ada"); }); await act(() => vi.advanceTimersByTimeAsync(0));
    const after = async (ms: number) => { await act(() => vi.advanceTimersByTimeAsync(ms)); return h.calls.length; };
    expect([await after(4900), await after(200), await after(14_800), await after(200), await after(29_700), await after(400), await after(30_000)]).toEqual([1, 2, 2, 3, 3, 4, 5]);
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" }); expect(await after(90_000)).toBe(5);
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" }); h.says = PAID; expect(await after(30_000)).toBe(6); expect(crmOpenIn(result.current, "w1")).toBe(false); expect(await after(120_000)).toBe(6);
  });
  it("a team they've joined since isn't called closed by an answer from before", async () => {
    opened(); await settle(); cleanup(); h.says = no("57014"); const { result } = opened(); await settle();
    expect([crmOpenIn(result.current, "w1"), crmOpenIn(result.current, "new")]).toEqual([false, true]); expect([firstOpen(result.current, ["new", "w2"], null), firstOpen(result.current, ["new", "w1"], "w1")]).toEqual(["w2", "new"]);
  });
  it("a trial is the answer to what was asked before it: only a request made since still waits", async () => {
    h.says = ok({ paid: true, teams: [team("w1", false, { until: "2026-12-29", asked: "2026-12-12" }), team("w2", false, { until: "2026-12-29", asked: "2026-12-30" }), team("w3", false, { asked: "2026-12-12" })] });
    const { result } = opened(); await settle(); expect(["w1", "w2", "w3"].map((w) => result.current.teams[w].asked)).toEqual([null, "2026-12-30", "2026-12-12"]);
  });

  describe("what the phone app waits for before it draws a way in", () => {
    const phone = () => { (window as { Capacitor?: unknown }).Capacitor = { isNativePlatform: () => true, getPlatform: () => "ios" }; }, said = (theirs = "w1") => renderHook(({ t }) => { useCrmPlan("ada"); return useCrmSaid("ada", t); }, { initialProps: { t: theirs } });
    it("an answer, or four seconds without one", async () => {
      phone(); vi.useFakeTimers(); h.says = () => new Promise((r) => setTimeout(() => r(PAID), 1500)); const { result } = said();
      await act(() => vi.advanceTimersByTimeAsync(1400)); expect(result.current).toBe(false); await act(() => vi.advanceTimersByTimeAsync(200)); expect(result.current).toBe(true); cleanup(); localStorage.clear(); __forgetCrmPlan();
      h.says = no("57014"); const lost = said(); await act(() => vi.advanceTimersByTimeAsync(3900)); expect(lost.result.current).toBe(false); await act(() => vi.advanceTimersByTimeAsync(200)); expect(lost.result.current).toBe(true);
    });
    it("nothing, when the phone knows it from the last time, whichever way it was", async () => {
      phone(); for (const says of [PAID, ok({ paid: false, teams: [] }), no("PGRST202")]) { h.says = says; said(); await settle(); cleanup(); __forgetCrmPlan(); h.says = no("57014"); expect(said().result.current).toBe(true); await settle(); cleanup(); __forgetCrmPlan(); localStorage.clear(); }
    });
    it("a team the last answer doesn't name, unless another of theirs is open", async () => {
      phone(); said(); await settle(); cleanup(); __forgetCrmPlan(); h.says = no("57014"); expect([said("w1,new").result.current, said("w2,new").result.current, said("w1").result.current]).toEqual([false, true, true]); await settle();
    });
  });

  it("opens the team they used last if it has the CRM, or else the first that does", () => {
    const plan = { paid: true, teams: { a: { open: false, until: null, asked: null }, b: { open: true, until: null, asked: null }, c: { open: true, until: null, asked: null } } };
    expect([firstOpen(plan, ["a", "b", "c"], "c"), firstOpen(plan, ["a", "b", "c"], "a"), firstOpen(plan, ["a"], "a"), firstOpen({ paid: false, teams: {} }, ["a", "b"], "b")]).toEqual(["c", "b", null, "b"]);
  });
});

describe("asking for it", () => {
  it("sends the words, and the day is known here at once", async () => {
    const { result } = opened(); await settle(); h.says = ok({ ok: true, asked: "2027-01-02" });
    let said: unknown; await act(async () => { said = await askForCrm("ada", "w1", "  For our suppliers "); });
    expect(said).toBeNull(); expect(h.calls[h.calls.length - 1]).toEqual(["crm_ask", { p_ws: "w1", p_words: "For our suppliers" }]);
    expect(result.current.teams.w1).toEqual({ open: false, until: null, asked: "2027-01-02" });
  });

  it("refused: says so, with a way on, and nothing is taken as asked; a new account hears the database's own words", async () => {
    const { result } = opened(); await settle();
    const ask = async () => { let said: unknown; await act(async () => { said = await askForCrm("ada", "w1", ""); }); return said; };
    h.says = no("42501", "denied"); expect(await ask()).toBe("That didn’t work. Try again in a moment.");
    h.says = no("KB068", "This opens once we’ve approved your account."); expect(await ask()).toBe("This opens once we’ve approved your account.");
    for (const lost of [no("", "TypeError: Failed to fetch"), () => { throw new TypeError("Failed to fetch"); }]) { h.says = lost; expect(await ask()).toBe("Couldn’t send that. Check your connection and try again."); }
    expect(result.current.teams.w1.asked).toBeNull();
  });
});

describe("the days, in words", () => {
  it("says the year only when it isn't this one, and never the day before, wherever they are", () => {
    vi.useFakeTimers({ now: new Date("2027-01-02T12:00:00Z") });
    expect([dayWords("2027-01-14"), dayWords("2028-02-01"), dayWords("nonsense")]).toEqual(["14 January", "1 February 2028", ""]);
  });
});

describe("a refusal", () => {
  it("is asked about once in ten seconds, and one that came sooner when they're over", async () => {
    vi.useFakeTimers(); const { result } = opened(); await act(() => vi.advanceTimersByTimeAsync(0)); h.calls.length = 0;
    const first = askAfterRefusal("ada"), same = askAfterRefusal("ada"); await act(() => vi.advanceTimersByTimeAsync(0)); expect(await first).toMatchObject({ paid: true }); expect(await same).toBe(await first); expect(h.calls).toHaveLength(1);
    h.says = ok({ paid: true, teams: [team("w2", false)] }); for (let i = 0; i < 5; i++) expect(await askAfterRefusal("ada")).toBe("soon");
    await act(() => vi.advanceTimersByTimeAsync(9900)); expect(h.calls).toHaveLength(1); expect(crmOpenIn(result.current, "w2")).toBe(true);
    await act(() => vi.advanceTimersByTimeAsync(200)); expect(h.calls).toHaveLength(2); expect(crmOpenIn(result.current, "w2")).toBe(false);
  });
});

describe("two tabs of one person", () => {
  it("what one is told, the other knows; somebody else's, a sign-out and nonsense change nothing", async () => {
    const { result } = opened(); await settle(); h.calls.length = 0; expect(crmOpenIn(result.current, "w1")).toBe(false);
    const writes = (uid: string, teams: unknown, raw?: string | null) => act(async () => { window.dispatchEvent(new StorageEvent("storage", { key: "kanbo-crm-plan", newValue: raw === undefined ? JSON.stringify({ uid, teams }) : raw })); });
    await writes("bo", { w1: team("w1", true) }); await writes("ada", 7); await writes("ada", null, null); await writes("ada", null, "{"); expect(crmOpenIn(result.current, "w1")).toBe(false);
    await writes("ada", { w1: team("w1", true) }); expect(crmOpenIn(result.current, "w1")).toBe(true); expect(h.calls).toEqual([]);
  });
});

it("an answer that's only kept isn't one the database has given", async () => {
  opened(); await settle(); cleanup(); __forgetCrmPlan(); const { result } = renderHook(() => useCrmAnswered("ada", "w1,w2")); expect(result.current).toBe(false); await act(async () => { await askCrmPlan("ada"); }); expect(result.current).toBe(true);
  expect(renderHook(() => useCrmAnswered("ada", "w9")).result.current).toBe(false);      // (one it doesn't name)
});
