/* What a person agreed to, kept with their account (0064), over a pretend database: the AI's yes on two phones of hers, the website left as
   it is, and the Terms as the device remembers them. (The Terms' window: components/TermsAsk.test.tsx.) */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Row = { user_id: string; what: string; version: string };
const h = vi.hoisted(() => ({ rows: [] as { user_id: string; what: string; version: string }[], me: "ada", calls: [] as string[], error: null as null | { code?: string; message?: string }, gate: null as null | Promise<void>, terms: null as string | null }));
vi.mock("./supabase", () => ({ isSupabaseConfigured: true, supabase: {
  from: () => ({ select: () => ({ eq: async (_c: string, uid: string) => { h.calls.push("read"); const then = h.rows.filter((r) => r.user_id === uid); await h.gate; return h.error ? { data: null, error: h.error } : { data: then, error: null }; } }) }),
  rpc: async (fn: string, a: { p_what: string; p_version: string | null }) => {
    h.calls.push(`${fn} ${a.p_what} ${a.p_version ?? "taken back"}`);
    if (h.error) return { data: null, error: h.error };
    h.rows = h.rows.filter((r: Row) => !(r.user_id === h.me && r.what === a.p_what)); if (a.p_version) h.rows.push({ user_id: h.me, what: a.p_what, version: a.p_version });
    return { data: null, error: null };
  },
} }));
vi.mock("./termsVersion", () => ({ get TERMS_VERSION() { return h.terms; } }));
import { AI_VERSION, aiMayAsk, aiRefused, agreeTerms, fromPhoneAi, keepAgreements, keepAiAnswer, onAiAnswer, termsAsked, termsDone, termsWanted, __resetAgreementsForTests } from "./agreements";
import { aiUnasked, answerAi, loadAppearance, saveAppearance } from "./appearance";
import { clearLocalUserData, claimLocalData } from "../auth/localData";

const w = window as { Capacitor?: unknown };
const settle = () => new Promise((r) => setTimeout(r, 20));
const online = (on: boolean) => Object.defineProperty(navigator, "onLine", { configurable: true, get: () => on });
const ai = () => h.rows.find((r) => r.user_id === h.me && r.what === "ai")?.version ?? null;
let ends: (() => void)[] = [];
/** Kanbo is opened by her on this phone. */
const opens = async (uid = "ada") => { h.me = uid; ends.push(keepAgreements(uid)); await settle(); };
/** Another phone of hers, or the same one after a reset: nothing is kept on it. */
const another = () => { ends.splice(0).forEach((f) => f()); localStorage.clear(); __resetAgreementsForTests(); };
/** What App does when the answer or the switch changes. */
const says = async (yes: boolean) => { answerAi(yes); keepAiAnswer(yes); await settle(); };

beforeEach(() => { localStorage.clear(); h.rows = []; h.calls = []; h.error = null; h.gate = null; h.terms = null; h.me = "ada"; __resetAgreementsForTests(); w.Capacitor = { isNativePlatform: () => true, getPlatform: () => "ios" }; });
afterEach(() => { ends.splice(0).forEach((f) => f()); delete w.Capacitor; localStorage.clear(); online(true); });

describe("the AI's yes, in the phone app", () => {
  it("goes with the account, and off takes it back", async () => {
    await opens(); expect(await aiMayAsk()).toBe(true); expect(aiUnasked()).toBe(true);
    await says(true); expect(ai()).toBe(AI_VERSION);
    await says(true); expect(h.calls.filter((c) => c.startsWith("agree_to"))).toHaveLength(1);
    await says(false); expect(ai()).toBeNull();
    expect(h.calls[h.calls.length - 1]).toBe("agree_to ai taken back");
  });
  it("follows her to a second phone, which then doesn't ask; taken back on one, it's off on the other", async () => {
    await opens(); await says(true); another();
    const heard: boolean[] = []; onAiAnswer((x) => heard.push(x));
    await opens();
    expect([loadAppearance().ai, aiUnasked(), heard]).toEqual([true, false, [true]]);
    h.rows = [];                                          // (switched off on the first phone)
    window.dispatchEvent(new Event("online")); await settle();
    expect([loadAppearance().ai, heard]).toEqual([false, [true, false]]);
    expect(h.calls.filter((c) => c.startsWith("agree_to"))).toHaveLength(1);      // (what came from the account isn't told to it again)
  });
  it("said without a connection: it holds here, and is told once there is one", async () => {
    online(false); await opens(); expect(await aiMayAsk()).toBe(false);
    await says(true); expect([ai(), loadAppearance().ai]).toEqual([null, true]);
    online(true); window.dispatchEvent(new Event("online")); await settle();
    expect([ai(), loadAppearance().ai]).toEqual([AI_VERSION, true]);
  });
  it("an answer asked for before the yes had arrived doesn't take it back", async () => {
    localStorage.setItem("kanbo-ai", "on"); h.terms = "2027-01-15";
    let go = () => {}; h.gate = new Promise((r) => { go = r; });
    const terms = termsWanted("ada"); ends.push(keepAgreements("ada"));
    await settle(); go(); await terms; await settle();
    expect([ai(), loadAppearance().ai]).toEqual([AI_VERSION, true]);
  });
  it("before 0064, or when nobody answers, nothing here changes, and she isn't asked", async () => {
    for (const e of [{ code: "PGRST205", message: "no such table" }, { code: "57014", message: "slow" }]) {
      another(); h.error = e; await opens();
      expect([await aiMayAsk(), loadAppearance().ai, aiUnasked()]).toEqual([false, false, true]);
    }
  });
  it("is hers alone: the next person on this phone is asked, and hasn't said yes", async () => {
    claimLocalData("ada"); await opens(); await says(true); ends.splice(0).forEach((f) => f());
    claimLocalData("bo"); await opens("bo");
    expect([loadAppearance().ai, aiUnasked(), ai()]).toEqual([false, true, null]);
  });
  it("off, said without a connection, holds though somebody else was here before it could be told", async () => {
    claimLocalData("ada"); await opens(); await says(true); online(false); await says(false); ends.splice(0).forEach((f) => f());
    online(true); claimLocalData("bo"); await opens("bo"); expect([loadAppearance().ai, aiUnasked()]).toEqual([false, true]); await says(true); ends.splice(0).forEach((f) => f());
    h.me = "ada"; expect(ai()).toBe(AI_VERSION);                                                   // (her account doesn't know yet)
    const heard: boolean[] = []; onAiAnswer((x) => heard.push(x)); claimLocalData("ada"); await opens();
    expect([ai(), loadAppearance().ai, aiUnasked(), heard]).toEqual([null, false, false, [false]]);      // (told; and she isn't asked what she has answered)
    h.me = "bo"; expect(ai()).toBe(AI_VERSION);
  });
  it("the server finds no yes, as it was taken back on another phone: the switch here goes off at once", async () => {
    await opens(); await says(true); const heard: boolean[] = []; onAiAnswer((x) => heard.push(x));
    aiRefused(); await settle(); expect([loadAppearance().ai, heard]).toEqual([true, []]);              // (there is one: whatever it was, it wasn't this)
    h.rows = []; aiRefused(); await settle(); expect([loadAppearance().ai, heard, ai()]).toEqual([false, [false], null]);
  });
  it("what asks the AI says it's the phone, once her yes has arrived", async () => {
    await opens(); h.error = { message: "no answer" }; await says(true); h.error = null;
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 120_000);          // (it was tried a moment ago: not at every question)
    try { expect(await fromPhoneAi()).toEqual({ from: "phone" }); } finally { now.mockRestore(); }
    expect(ai()).toBe(AI_VERSION);
  });
});

describe("the website", () => {
  it("is as it was: nothing read, nothing told, nothing added to a question, and its switch is the browser's own", async () => {
    delete w.Capacitor; await opens();
    saveAppearance({ ...loadAppearance(), ai: false }); keepAiAnswer(false); aiRefused(); await settle();
    expect([await fromPhoneAi(), h.calls, await aiMayAsk()]).toEqual([{}, [], true]);
    claimLocalData("ada"); claimLocalData("bo"); expect(loadAppearance().ai).toBe(false);
  });
});

describe("the Terms", () => {
  it("nobody is asked while there's no date: the server isn't even looked at", async () => {
    expect([termsDone("ada"), await termsWanted("ada"), h.calls]).toEqual([true, false, []]);
  });
  it("once: remembered here, and by the account for another browser; a later date asks again", async () => {
    h.terms = "2027-01-15"; expect(termsAsked()).toBe(false); expect(await termsWanted("ada")).toBe(true); expect(termsAsked()).toBe(true);
    expect(await agreeTerms("ada")).toBe("done"); expect(h.calls[h.calls.length - 1]).toBe("agree_to terms 2027-01-15");
    h.calls = []; expect([termsDone("ada"), termsDone("bo"), await termsWanted("ada"), h.calls]).toEqual([true, false, false, []]);
    localStorage.clear(); expect([await termsWanted("ada"), termsDone("ada")]).toEqual([false, true]);
    h.terms = "2026-06-01"; localStorage.clear(); expect(await termsWanted("ada")).toBe(false);     // (an older app: what she agreed to is newer)
    h.terms = "2028-01-01"; expect(await termsWanted("ada")).toBe(true);
  });
  it("is forgotten on this device as she signs out", async () => {
    h.terms = "2027-01-15"; await agreeTerms("ada"); clearLocalUserData(null); expect(termsDone("ada")).toBe(false);
  });
});
