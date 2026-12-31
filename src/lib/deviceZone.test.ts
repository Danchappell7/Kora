/* Where a device is, told to the server (0065): once, again when it has moved or half a day later, and quietly not at all
   where the server can't take it yet. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("./supabase", () => ({ supabase: { rpc } }));
import { keepZone, timedReminders } from "./deviceZone";

const YES = { data: true, error: null, status: 200 }, NOT_YET = { data: null, error: { code: "PGRST202" }, status: 404 }, AWAY = { data: null, error: { message: "Failed to fetch" }, status: 0 };
const flush = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };
const back = async () => { document.dispatchEvent(new Event("visibilitychange")); await flush(); };
let zone = "Europe/London", ends: (() => void)[] = [];
const open = async (uid: string | null) => { ends.push(keepZone(uid)); await flush(); };
const told = () => rpc.mock.calls.map((c) => (c[1] as { p_zone: string }).p_zone);

beforeEach(() => {
  localStorage.clear(); rpc.mockReset().mockResolvedValue(YES); zone = "Europe/London";
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-12-31T09:00:00Z"));
  vi.spyOn(Intl, "DateTimeFormat").mockImplementation(() => ({ resolvedOptions: () => ({ timeZone: zone }) }) as unknown as Intl.DateTimeFormat);
});
afterEach(() => { ends.forEach((f) => f()); ends = []; vi.mocked(Intl.DateTimeFormat).mockRestore(); vi.useRealTimers(); });

describe("the zone a device is in", () => {
  it("is said once, and again after a flight or half a day", async () => {
    await open("ada"); expect(rpc.mock.calls).toEqual([["save_my_zone", { p_zone: "Europe/London" }]]);
    await back(); await back(); expect(told()).toHaveLength(1);
    zone = "Asia/Tokyo"; await back(); expect(told()).toEqual(["Europe/London", "Asia/Tokyo"]);
    vi.setSystemTime(new Date("2026-12-31T20:59:00Z")); await back(); expect(told()).toHaveLength(2);
    vi.setSystemTime(new Date("2026-12-31T21:01:00Z")); await back(); expect(told()).toEqual(["Europe/London", "Asia/Tokyo", "Asia/Tokyo"]);
  });
  it("nobody signed in, or gone meanwhile: nothing is said; the next person says theirs", async () => {
    await open(null); await back(); expect(rpc).not.toHaveBeenCalled();
    await open("ada"); ends.pop()!(); await back(); expect(rpc).toHaveBeenCalledTimes(1);
    await open("tom"); expect(rpc).toHaveBeenCalledTimes(2);
  });
  it("not while the page is out of sight", async () => {
    const hidden = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await open("ada"); expect(rpc).not.toHaveBeenCalled(); hidden.mockRestore(); await back(); expect(rpc).toHaveBeenCalledTimes(1);
  });
  it("before 0065: asked twice a day, not at every turn; Settings asks each time, and finds it the moment it's there", async () => {
    rpc.mockResolvedValue(NOT_YET); await open("ada"); await back(); await back(); expect(rpc).toHaveBeenCalledTimes(1);
    expect(await timedReminders()).toBe(false); expect(rpc).toHaveBeenCalledTimes(2);
    rpc.mockResolvedValue(YES); expect(await timedReminders()).toBe(true); expect(rpc).toHaveBeenCalledTimes(3);
    expect(await timedReminders()).toBe(true); expect(rpc).toHaveBeenCalledTimes(3);
  });
  it("no connection: what was known holds, and it's said the next time", async () => {
    await open("ada"); zone = "Asia/Tokyo"; rpc.mockResolvedValue(AWAY); await back();
    expect(await timedReminders()).toBe(true);
    rpc.mockReset().mockResolvedValue(YES); await back(); expect(told()).toEqual(["Asia/Tokyo"]);
  });
  it("somebody still waiting to be let in is refused: no harm, and nothing is offered", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "42501" }, status: 403 }); await open("ada"); expect(await timedReminders()).toBe(false);
    rpc.mockResolvedValue(YES); await back(); expect(await timedReminders()).toBe(true);
  });
  it("asked for twice at once, it's one question", async () => {
    let answer!: (v: unknown) => void; rpc.mockReturnValue(new Promise((r) => { answer = r; }));
    await open("ada"); const settings = timedReminders(); answer(YES); expect(await settings).toBe(true); expect(rpc).toHaveBeenCalledTimes(1);
  });
});
