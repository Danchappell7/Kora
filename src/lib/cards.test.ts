/* Cards and the phone's contacts, from the page's side. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __freshPageForTests, addToContacts, askToScan, cardWaits, contactCard, onScanAsked, scanCard, scanFromAddress, waitingCard, type Contact } from "./cards";

type Call = [plugin: string, method: string, options: Record<string, unknown>];
const g = globalThis as { Capacitor?: unknown };
let calls: Call[];
const inApp = (on: "ios" | "android", answer: (c: Call) => unknown = () => ({})) => { g.Capacitor = { isNativePlatform: () => true, getPlatform: () => on, nativePromise: async (...c: Call) => { calls.push(c); return answer(c); } }; };
const open = (path: string) => window.history.replaceState({ kept: 1 }, "", path), here = () => window.location.pathname + window.location.search;
beforeEach(() => { calls = []; __freshPageForTests(); });
afterEach(() => { delete g.Capacitor; open("/"); onScanAsked(() => {})(); vi.useRealTimers(); });

const ANA: Contact = { name: "Ana O'Neill; Ltd", first: "Ana", last: "O'Neill", company: "Harbour, Vale\\Co", job: "Buyer", phones: ["+447700900123", "+442079460018"], emails: ["ana@harbour.example"] };

describe("the scanner", () => {
  it("gives lines, or null when they closed it, or why not", async () => {
    const line = { text: "Ada Park", x: 1, y: 2, w: 3, h: 4 };
    inApp("ios", () => ({ lines: [line], width: 10, height: 10 })); expect(await scanCard()).toEqual([line]);
    inApp("ios", () => ({})); expect(await scanCard()).toBeNull();
    inApp("android", () => ({ lines: [] })); expect(await scanCard()).toBe("not_readable");
    inApp("android", () => ({ lines: [], why: "not_ready" })); expect(await scanCard()).toBe("not_ready");
    for (const [said, is] of [["no_camera", "no_camera"], ["not_readable", "not_readable"], ["not_ready", "not_ready"], ["\"KanboCards\" plugin is not implemented on ios", "not_readable"]]) { inApp("ios", () => { throw new Error(said); }); expect(await scanCard()).toBe(is); }
  });
});
describe("a card that was scanned while the phone had shut Kanbo", () => {
  const line = { text: "Ada Park", x: 1, y: 2, w: 3, h: 4 };
  it("is asked about once, and then handed over", async () => {
    inApp("android", ([, , o]) => (o?.take ? { lines: [line] } : { there: true }));
    expect(await cardWaits()).toBe(true); expect(await waitingCard()).toEqual([line]); expect(await cardWaits()).toBe(false);
    expect(calls).toEqual([["KanboCards", "left", {}], ["KanboCards", "left", { take: true }]]);
  });
  it("is nobody's after a scan from this page, in an older app, or on the website", async () => {
    inApp("ios", () => ({ there: true })); await scanCard(); expect(await cardWaits()).toBe(false); expect(calls.map((c) => c[1])).toEqual(["scan"]);
    __freshPageForTests(); inApp("ios", () => { throw new Error("not implemented"); }); expect(await cardWaits()).toBe(false);
    __freshPageForTests(); delete g.Capacitor; expect(await cardWaits()).toBe(false);
  });
});
describe("“Scan a card” on the icon", () => {
  it("is taken off the address, and asked for once", () => {
    inApp("ios"); open("/crm?scan=1&x=2"); scanFromAddress(); expect([here(), window.history.state]).toEqual(["/crm?x=2", { kept: 1 }]);
    const go = vi.fn(), stop = onScanAsked(go); expect(go).toHaveBeenCalledTimes(1); stop();
    onScanAsked(go)(); expect(go).toHaveBeenCalledTimes(1);
    askToScan(); onScanAsked(go)(); expect(go).toHaveBeenCalledTimes(2);
  });
  it("is nothing on the website", () => { open("/crm?scan=1"); scanFromAddress(); const go = vi.fn(); onScanAsked(go)(); expect([here(), go.mock.calls.length]).toEqual(["/crm?scan=1", 0]); });
});
describe("the phone's contacts", () => {
  it("a contact card keeps commas and semicolons as what they are", () => {
    expect(contactCard(ANA).split("\r\n")).toEqual(["BEGIN:VCARD", "VERSION:3.0", "N:O'Neill;Ana;;;", "FN:Ana O'Neill\\; Ltd", "ORG:Harbour\\, Vale\\\\Co", "TITLE:Buyer", "TEL;TYPE=VOICE:+447700900123", "TEL;TYPE=VOICE:+442079460018", "EMAIL;TYPE=INTERNET:ana@harbour.example", "END:VCARD", ""]);
    expect(contactCard({ ...ANA, name: "Cher", first: "", last: "", company: "", job: "", phones: [], emails: [] })).toContain("N:;Cher;;;\r\nFN:Cher\r\nEND");
  });
  it("an Android without an app for contacts gets the card too", async () => {
    inApp("android", ([, m]) => { if (m === "contact") throw new Error("There's no app for contacts"); return m === "getUri" ? { uri: "u" } : {}; });
    await addToContacts(ANA); expect(calls.map((c) => c[1])).toEqual(["contact", "rmdir", "writeFile", "getUri", "share"]);
  });
});
