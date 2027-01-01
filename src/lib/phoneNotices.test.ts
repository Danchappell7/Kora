import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
/* This phone at Kanbo's server (0065): its row, its key, and everything off it again at sign-out. */
const rpc = vi.fn(), invoke = vi.fn();
vi.mock("./supabase", () => ({ supabase: { rpc: (...a: unknown[]) => rpc(...a), functions: { invoke: (...a: unknown[]) => invoke(...a) } }, isSupabaseConfigured: true }));
import { offered, offersOf } from "./phoneOffers";
import { __resetPhoneForTests, beenInHere, chooseRing, isKnown, isLeaving, keepPhone, leavePhone, leftElsewhere, onIcon, PHONE_KEPT, phoneHere, phonePush, phoneState, RING, RING_SEEN, ringChosen, setPhone } from "./phoneNotices";

const ADA = "0a0a0a0a-0000-4000-8000-000000000001", ROW = "0a0a0a0a-0000-4000-8000-0000000000d1", ROW2 = "0a0a0a0a-0000-4000-8000-0000000000d2";
type Call = [plugin: string, method: string, o: Record<string, unknown>];
let kept: Record<string, string>, calls: Call[], says: Record<string, (o: Record<string, unknown>) => unknown>;
const done = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
const asked = (fn: string) => rpc.mock.calls.filter((c) => c[0] === fn).map((c) => c[1] as Record<string, unknown>);
const last = <T,>(all: T[]): T => all[all.length - 1];
const mine = () => JSON.parse(kept["kanbo-phone"] ?? "null") as Record<string, unknown> | null;

beforeEach(() => {
  kept = {}; calls = []; let keys = 0;
  says = {
    "Kanbo.kept": (o) => (o.key as string in kept ? { value: kept[o.key as string] } : {}), "Kanbo.keep": (o) => { kept[o.key as string] = o.value as string; return {}; }, "Kanbo.forget": (o) => { delete kept[o.key as string]; return {}; },
    "Kanbo.notices": () => ({ state: "ask" }), "Kanbo.address": () => ({ handle: "ab".repeat(32), kind: "apns", env: "production" }), "Kanbo.leave": () => ({}), "App.getInfo": () => ({ version: "1.0" }),
  };
  (window as { Capacitor?: unknown }).Capacitor = { isNativePlatform: () => true, getPlatform: () => "ios", nativePromise: async (p: string, m: string, o: Record<string, unknown>) => { calls.push([p, m, o]); const f = says[`${p}.${m}`]; if (!f) throw new Error("not here"); return f(o); } };
  rpc.mockReset().mockImplementation(async (fn: string) => (fn === "save_app_device" ? { data: ROW, error: null } : fn === "app_device_key" ? { data: `kanbo_dk_${++keys}`, error: null } : { data: null, error: null }));
  invoke.mockReset().mockResolvedValue({ data: { ok: true, ios: true, iosSandbox: false, android: false }, error: null });
  __resetPhoneForTests(); localStorage.clear();
});
afterEach(() => { delete (window as { Capacitor?: unknown }).Capacitor; vi.useRealTimers(); });

describe("this phone, at Kanbo's server", () => {
  it("somebody signs in: a row without an address, and a key the phone's own code can read; nobody is asked anything", async () => {
    keepPhone(ADA); await done();
    expect(asked("save_app_device")).toEqual([{ p_install: kept["kanbo-install"], p_platform: "ios", p_name: "iPhone", p_version: "1.0+press", p_handle: null, p_handle_kind: null, p_handle_env: null, p_details: true }]);
    expect(kept["kanbo-install"]).toMatch(/^[0-9a-f-]{36}$/);
    expect(mine()).toMatchObject({ key: "kanbo_dk_1", user: ADA, id: ROW, on: false }); expect(mine()!.api).toMatch(/\/functions\/v1\/device$/);
    expect(calls.filter(([, m]) => m === "notices" || m === "address")).toEqual([]);
  });
  it("an iPad is called an iPad, in the list and in what's said about it", async () => {
    const ua = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (iPad; CPU OS 27_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148");
    try { keepPhone(ADA); await done(); expect(asked("save_app_device")).toEqual([expect.objectContaining({ p_name: "iPad" })]); expect(phonePush.denied()).toMatch(/in this iPad's settings/); } finally { ua.mockRestore(); }
    expect(phonePush.denied()).toMatch(/in this phone's settings/);
  });
  it("opened again: the same key; a new sign-in, or a key a month old: a new one", async () => {
    keepPhone(ADA)(); keepPhone(ADA); await done(); const first = mine();
    keepPhone(ADA); await done(); expect(mine()).toEqual(first); expect(asked("app_device_key")).toHaveLength(1);
    rpc.mockImplementation(async (fn: string) => ({ data: fn === "save_app_device" ? ROW2 : "kanbo_dk_new", error: null }));
    keepPhone(ADA); await done(); expect(mine()).toMatchObject({ id: ROW2, key: "kanbo_dk_new" });
    kept["kanbo-phone"] = JSON.stringify({ ...mine(), key: "kanbo_dk_old", made: Date.now() - 31 * 86_400_000 });
    keepPhone(ADA); await done(); expect(mine()).toMatchObject({ key: "kanbo_dk_new" });
  });
  it("says when the key is there, and not before (lib/places asks with it)", async () => {
    const there: unknown[] = [], hear = () => { there.push(mine()?.key); }; window.addEventListener(PHONE_KEPT, hear);
    try { rpc.mockResolvedValueOnce({ data: null, error: { code: "PGRST202" } }); keepPhone(ADA); await done(); expect(there).toEqual([]); keepPhone(ADA); await done(); expect(there).toEqual(["kanbo_dk_1"]); } finally { window.removeEventListener(PHONE_KEPT, hear); }
  });
  it("before the update is in, or without a connection: nothing is kept, and Settings has nothing to offer", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "PGRST202" }, status: 404 });
    keepPhone(ADA); await done(); expect(mine()).toBeNull(); expect(await phoneState()).toBeNull();
  });
  it("switched on: the phone asks, and its address goes along from then on; a no stays a no", async () => {
    keepPhone(ADA); await done();
    says["Kanbo.notices"] = () => ({ state: "off" });
    expect(await setPhone({ on: true })).toEqual({ allowed: "off", on: false, details: true, id: ROW });
    says["Kanbo.notices"] = () => ({ state: "on" });
    expect(await setPhone({ on: true })).toEqual({ allowed: "on", on: true, details: true, id: ROW });
    expect(last(asked("save_app_device"))).toMatchObject({ p_handle: "ab".repeat(32), p_handle_kind: "apns", p_handle_env: "production" });
    says["Kanbo.address"] = () => { throw new Error("Apple isn't there"); };
    await setPhone({ details: false }); expect(last(asked("save_app_device"))).toMatchObject({ p_handle: "ab".repeat(32), p_details: false });
    await setPhone({ on: false }); expect(last(asked("save_app_device"))).toMatchObject({ p_handle: null, p_handle_kind: null });
  });
  it("signing out: the row, the key and every notice go; without a connection the server hears of it later, through the phone", async () => {
    keepPhone(ADA); await done(); await leavePhone();
    expect(mine()).toBeNull(); expect(asked("remove_app_device")).toEqual([{ p_id: ROW }]); expect(calls.some(([, m]) => m === "leave")).toBe(true); expect(kept["kanbo-phone-left"]).toBeUndefined();
    keepPhone(ADA); await done(); const key = mine()!.key;
    rpc.mockImplementation(async (fn: string) => (fn === "remove_app_device" ? { data: null, error: { message: "Failed to fetch" } } : { data: fn === "save_app_device" ? ROW2 : "kanbo_dk_9", error: null }));
    await leavePhone(); expect(JSON.parse(kept["kanbo-phone-left"])).toEqual([{ key, api: expect.stringMatching(/device$/) }]);
    says["CapacitorHttp.request"] = () => ({ status: 0 }); keepPhone(ADA); await done(); expect(kept["kanbo-phone-left"]).toBeDefined();
    // (that part of Kanbo isn't in just now: where it runs says 404 by itself)
    says["CapacitorHttp.request"] = () => ({ status: 404, data: { code: "NOT_FOUND", message: "Requested function was not found" } }); keepPhone(ADA); await done(); expect(kept["kanbo-phone-left"]).toBeDefined();
    const before = kept["kanbo-phone-left"]; says["CapacitorHttp.request"] = () => ({ status: 401, data: { error: "signed_out", message: "x" } }); keepPhone(ADA); await done(); expect(kept["kanbo-phone-left"]).toBeUndefined();
    kept["kanbo-phone-left"] = before; says["CapacitorHttp.request"] = () => ({ status: 204 }); keepPhone(ADA); await done(); expect(kept["kanbo-phone-left"]).toBeUndefined();
    expect(last(calls.filter(([p]) => p === "CapacitorHttp"))[2]).toMatchObject({ method: "DELETE", headers: { Authorization: `Bearer ${key}` } });
  });
  it("signed out on another device, or not allowed in any more: nothing of theirs stays to be seen; a phone nobody was in on isn't bothered", async () => {
    const left = () => calls.filter(([p, m]) => p === "Kanbo" && m === "leave").length;
    await leftElsewhere(); expect(left()).toBe(0);
    keepPhone(ADA)(); keepPhone(ADA); await done(); const key = mine()!.key; rpc.mockResolvedValue({ data: null, error: { code: "42501" } });   // (nobody's asking: there's no session)
    await leftElsewhere(); expect(mine()).toBeNull(); expect(left()).toBe(1); expect(calls.some(([p, m]) => p === "Ring" && m === "clear")).toBe(true); expect(JSON.parse(kept["kanbo-phone-left"])).toEqual([expect.objectContaining({ key })]);
    await leftElsewhere(); expect(left()).toBe(1);
    // suspended: still signed in, and the server has no row for them. (Without a connection that isn't known, and everything stays)
    kept = {}; rpc.mockReset().mockImplementation(async (fn: string) => ({ data: fn === "save_app_device" ? ROW : "kanbo_dk_5", error: null })); keepPhone(ADA); await done(); expect(mine()).not.toBeNull();
    rpc.mockResolvedValue({ data: null, error: { message: "Failed to fetch" } }); keepPhone(ADA); await done(); expect(mine()).not.toBeNull(); expect(left()).toBe(1);
    rpc.mockReset().mockResolvedValue({ data: null, error: null }); keepPhone(ADA); await done(); expect(mine()).toBeNull(); expect(left()).toBe(2);
  });
  it("the widget, Share and Siri are offered once this phone has its key, and not while Kanbo's server doesn't know phones (before 0065)", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "PGRST202" } }); keepPhone(ADA); await done(); expect(await isKnown()).toBe(false);
    rpc.mockReset().mockImplementation(async (fn: string) => ({ data: fn === "save_app_device" ? ROW : "kanbo_dk_5", error: null })); let told = false; window.addEventListener(PHONE_KEPT, () => { told = true; }, { once: true });
    keepPhone(ADA); await done(); expect([told, await isKnown()]).toEqual([true, true]); await leavePhone(); expect(await isKnown()).toBe(false);
  });
  it("somebody has been in on this phone: known from then on, signed out or not. Their yes to notices is asked for again, a no isn't", async () => {
    localStorage.clear(); keepPhone(null); expect(beenInHere()).toBe(false); keepPhone(ADA); await done(); expect(beenInHere()).toBe(true);
    offered(ADA, "notices", { visit: 1, answer: "yes" }); offered(ADA, "widget", { visit: 2, answer: "yes" }); await leavePhone();
    expect(beenInHere()).toBe(true); expect(offersOf(ADA).notices).toBeUndefined(); expect(offersOf(ADA).widget).toEqual({ visit: 2, answer: "yes" });
    keepPhone(ADA); await done(); offered(ADA, "notices", { visit: 3, answer: "no" }); await leavePhone(); expect(offersOf(ADA).notices?.answer).toBe("no"); localStorage.clear();
  });
  it("what's chosen with the switch in Settings is their answer to the offer on Today", async () => {
    localStorage.clear(); keepPhone(ADA); await done(); phonePush.chose(false); expect(offersOf(ADA).notices?.answer).toBe("no"); phonePush.chose(true); expect(offersOf(ADA).notices?.answer).toBe("yes"); localStorage.clear();
  });
  it("somebody else signs in while the first is still being told about: nothing of the first is kept", async () => {
    let answer: (v: unknown) => void = () => {};
    rpc.mockImplementationOnce(() => new Promise((r) => { answer = r; }));
    keepPhone(ADA); await done(); keepPhone(null); answer({ data: ROW, error: null }); await done();
    expect(mine()).toBeNull();
  });
  it("the number on the icon: a moment later, the last one only; again when Kanbo comes to the front, for a notice has counted since", async () => {
    says["Kanbo.unread"] = () => ({}); const numbers = () => calls.filter(([, m]) => m === "unread").map(([, , o]) => o.count);
    const stop = keepPhone(ADA); await done(); vi.useFakeTimers();
    onIcon(2); onIcon(3); expect(numbers()).toEqual([]); vi.advanceTimersByTime(1500); expect(numbers()).toEqual([3]);
    onIcon(3); vi.advanceTimersByTime(5000); expect(numbers()).toEqual([3]);
    document.dispatchEvent(new Event("visibilitychange")); vi.advanceTimersByTime(1500); expect(numbers()).toEqual([3, 3]);
    onIcon(0); vi.advanceTimersByTime(1500); expect(numbers()).toEqual([3, 3, 0]); stop();
  });
  it("signing out takes the focus timer's own notice and the choice about names together, so neither comes back without the other", async () => {
    keepPhone(ADA); await done(); says["Kanbo.notices"] = () => ({ state: "on" }); chooseRing(ADA, true); localStorage.setItem(RING_SEEN + ADA, "1");
    await setPhone({ on: true }); await phonePush.setDetails(false); expect(await phoneHere(ADA)).toEqual({ allowed: "on", on: true, details: false });
    await leavePhone(); keepPhone(ADA); await done();
    expect(ringChosen(ADA)).toBe(false); expect(await phoneHere(ADA)).toEqual({ allowed: "on", on: false, details: true }); expect(Object.keys(localStorage).filter((k) => k.startsWith("kanbo-ring"))).toEqual([]);   // (and the page may say once more that the phone is silent)
    // signed out on another device, on a phone Kanbo's server never had a row for; and suspended
    kept = {}; chooseRing(ADA, true); keepPhone(null); await leftElsewhere(); expect(ringChosen(ADA)).toBe(false); expect(calls.filter(([, m]) => m === "leave")).toHaveLength(1);
    keepPhone(ADA); await done(); chooseRing(ADA, true); rpc.mockResolvedValue({ data: null, error: null }); keepPhone(ADA); await done(); expect(mine()).toBeNull(); expect(ringChosen(ADA)).toBe(false);
  });
  it("while somebody is signing out nothing is set on the phone for them any more, and the next one starts afresh", async () => {
    says["Kanbo.unread"] = () => ({}); keepPhone(ADA); await done(); expect(isLeaving()).toBe(false); vi.useFakeTimers();
    let gone: (v: unknown) => void = () => {}; rpc.mockImplementationOnce(() => new Promise((r) => { gone = r; })); const out = leavePhone(); await done();
    expect(isLeaving()).toBe(true); onIcon(7); vi.advanceTimersByTime(5000); expect(calls.some(([, m]) => m === "unread")).toBe(false); gone({ error: null }); await out;
    keepPhone(null); expect(isLeaving()).toBe(true); keepPhone(ADA); expect(isLeaving()).toBe(false); onIcon(7); vi.advanceTimersByTime(1500); expect(calls.some(([, m]) => m === "unread")).toBe(true);
  });
  it("the website has none of this", async () => {
    delete (window as { Capacitor?: unknown }).Capacitor; keepPhone(ADA); await done(); await leavePhone();
    expect(rpc).not.toHaveBeenCalled(); expect(await phoneState()).toBeNull();
  });
});

describe("Settings › Notifications, in the app", () => {
  it("nothing is offered until Kanbo has a way to phones like this one; asked once, and never without the row", async () => {
    invoke.mockResolvedValue({ data: { ok: true, ios: false, iosSandbox: false, android: true }, error: null });
    keepPhone(ADA); await done(); expect(await phonePush.isOnHere()).toBe(false); expect(phonePush.availability()).toBe("unconfigured");
    expect(invoke).toHaveBeenCalledWith("notify", { body: { kind: "push_status" } }); await phonePush.isOnHere(); expect(invoke).toHaveBeenCalledTimes(1);
    __resetPhoneForTests(); invoke.mockResolvedValue({ data: { ios: true }, error: null }); const heard = vi.fn(); phonePush.onChange(heard);
    keepPhone(ADA); await done(); expect(await phonePush.isOnHere()).toBe(false); expect(phonePush.availability()).toBe("ready"); expect(heard).toHaveBeenCalledTimes(1);
  });
  it("on: asked by the phone, saved, and tried out on this phone alone", async () => {
    keepPhone(ADA); await done(); let yes = false; says["Kanbo.notices"] = (o) => { yes ||= !!o.ask; return { state: yes ? "on" : "ask" }; };
    expect(await phonePush.enable()).toEqual({ ok: true }); expect(await phonePush.isOnHere()).toBe(true);
    invoke.mockClear(); expect(await phonePush.test()).toEqual({ ok: true, message: "Test notification sent." }); expect(invoke).toHaveBeenCalledWith("notify", { body: { kind: "test", device: ROW } });
    expect(await phonePush.setDetails(false)).toBe(true); expect(await phonePush.details()).toBe(false);
    localStorage.setItem(RING + ADA, "on");   // (the focus timer's own notice goes along with the rest)
    await phonePush.disable(); expect(await phonePush.isOnHere()).toBe(false);
    expect(localStorage.getItem(RING + ADA)).toBeNull(); expect(last(calls.filter(([p]) => p === "Ring"))[1]).toBe("clear");
  });
  it("a no, no answer, no address, no connection: each says so, and nothing is left half on", async () => {
    keepPhone(ADA); await done();
    says["Kanbo.notices"] = () => ({ state: "off" }); expect(await phonePush.enable()).toMatchObject({ ok: false, reason: "denied" }); expect(phonePush.availability()).toBe("denied");
    says["Kanbo.notices"] = () => ({ state: "ask" }); expect(await phonePush.enable()).toMatchObject({ ok: false, reason: "dismissed" });
    says["Kanbo.notices"] = () => ({ state: "on" }); says["Kanbo.address"] = () => { throw new Error("Apple isn't there"); };
    expect(await phonePush.enable()).toMatchObject({ ok: false, reason: "failed", message: expect.stringMatching(/couldn't be set up/) }); expect(mine()).toMatchObject({ on: false });
    rpc.mockResolvedValue({ data: null, error: { message: "Failed to fetch" } }); expect(await phonePush.enable()).toMatchObject({ ok: false, message: expect.stringMatching(/connection/) });
    invoke.mockResolvedValue({ data: null, error: { message: "x" } }); expect((await phonePush.test()).ok).toBe(false);
  });
  it("switched off without a connection: off on this phone at once, and the server hears of it when there's one", async () => {
    keepPhone(ADA); await done(); says["Kanbo.notices"] = () => ({ state: "on" }); await phonePush.enable(); const there = rpc.getMockImplementation()!;
    invoke.mockResolvedValue({ data: null, error: { message: "Failed to fetch" } }); rpc.mockResolvedValue({ data: null, error: { message: "Failed to fetch" } });
    expect(await phonePush.isOnHere()).toBe(true); expect(phonePush.availability()).toBe("ready");      // (Kanbo opened without one: it can still be switched off)
    const heard = vi.fn(); window.addEventListener(PHONE_KEPT, heard); await phonePush.disable(); window.removeEventListener(PHONE_KEPT, heard); expect(heard).toHaveBeenCalled();
    expect(mine()).toMatchObject({ on: false, id: ROW }); expect(await phoneHere(ADA)).toMatchObject({ on: false }); expect(await phonePush.isOnHere()).toBe(false);
    rpc.mockReset().mockImplementation(there); window.dispatchEvent(new Event("online")); await done(); expect(asked("save_app_device")[0]).toMatchObject({ p_handle: null, p_handle_kind: null }); expect(mine()).toMatchObject({ on: false });
  });
  it("names hidden without a connection: kept while only this phone is concerned, and not promised while the server sends notices", async () => {
    keepPhone(ADA); await done(); says["Kanbo.notices"] = () => ({ state: "on" }); const there = rpc.getMockImplementation()!, offline = { data: null, error: { message: "Failed to fetch" } };
    rpc.mockResolvedValue(offline); expect(await phonePush.setDetails(false)).toBe(true); expect(await phoneHere(ADA)).toMatchObject({ details: false });
    rpc.mockReset().mockImplementation(there); window.dispatchEvent(new Event("online")); await done(); expect(asked("save_app_device")[0]).toMatchObject({ p_details: false });
    await phonePush.setDetails(true); await phonePush.enable(); rpc.mockResolvedValue(offline); expect(await phonePush.setDetails(false)).toBe(false); expect(await phonePush.details()).toBe(true);
  });
  it("only the focus timer's notice is on: known as that, switched off by itself, and its names hidden, also before the server knows phones", async () => {
    says["Kanbo.notices"] = () => ({ state: "on" }); rpc.mockResolvedValue({ data: null, error: { code: "PGRST202" } }); keepPhone(ADA); await done(); expect(mine()).toBeNull(); expect(await phonePush.ringAlone()).toBe(false);
    chooseRing(ADA, true); expect(await phonePush.ringAlone()).toBe(true); const heard = vi.fn(); window.addEventListener(PHONE_KEPT, heard);
    expect(await phonePush.setDetails(false)).toBe(true); expect(await phonePush.details()).toBe(false); expect(await phoneHere(ADA)).toMatchObject({ on: false, details: false }); expect(heard).toHaveBeenCalledTimes(1);
    await phonePush.setRing(false); expect(await phonePush.ringAlone()).toBe(false); expect(last(calls.filter(([p]) => p === "Ring"))[1]).toBe("clear"); expect(heard).toHaveBeenCalledTimes(2); window.removeEventListener(PHONE_KEPT, heard);
    await phonePush.setRing(true); expect(await phoneHere(ADA)).toMatchObject({ details: false });     // (on again: still without names)
    rpc.mockImplementation(async (fn: string) => ({ data: fn === "save_app_device" ? ROW : "kanbo_dk_1", error: null })); keepPhone(ADA); await done(); expect(mine()).toMatchObject({ details: false, on: false }); expect(last(asked("save_app_device"))).toMatchObject({ p_details: false });
    await phonePush.enable(); expect(await phonePush.ringAlone()).toBe(false);
    says["Kanbo.notices"] = () => ({ state: "off" }); await phonePush.disable(); chooseRing(ADA, true); expect(await phonePush.ringAlone()).toBe(false);     // (the phone itself shows none)
  });
});
