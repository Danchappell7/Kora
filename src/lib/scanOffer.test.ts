/* "Scan a card" on the phone app's icon: the phone is told only when the answer has changed, and a phone that can't do it is no trouble. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const gone = vi.hoisted(() => ({ leaving: false }));
vi.mock("./phoneNotices", () => ({ isLeaving: () => gone.leaving }));
import { __resetScanOfferForTests, offerScan } from "./scanOffer";

const w = window as { Capacitor?: unknown };
let told: boolean[], can: boolean;
const beat = () => new Promise((r) => setTimeout(r, 0));
beforeEach(() => {
  told = []; can = true; gone.leaving = false; __resetScanOfferForTests();
  w.Capacitor = { isNativePlatform: () => true, getPlatform: () => "ios", nativePromise: async (p: string, m: string, o: { open: boolean }) => { told.push(o.open); if (p !== "Kanbo" || m !== "scan" || !can) throw new Error("not implemented"); return {}; } };
});
afterEach(() => { delete w.Capacitor; });

describe("“Scan a card” on the app's icon", () => {
  it("the phone hears the first answer of a page, and after that only another one", async () => {
    offerScan(true); offerScan(true); await beat(); offerScan(true); offerScan(false); offerScan(false); offerScan(true);
    expect(told).toEqual([true, false, true]);
  });
  it("a no is said too, when nobody has said anything yet: the phone may still have yesterday's yes", () => { offerScan(false); expect(told).toEqual([false]); });
  it("while they're signing out nothing late puts it back", () => {
    offerScan(true); gone.leaving = true; offerScan(false); offerScan(true);
    expect(told).toEqual([true, false]);
  });
  it("an app too old to know this, or a phone that couldn't: nothing fails, and it's said again the next time it comes up", async () => {
    can = false; offerScan(true); await beat(); offerScan(true); await beat(); can = true; offerScan(true); await beat(); offerScan(true);
    expect(told).toEqual([true, true, true]);
  });
  it("on the website nobody is told", () => { w.Capacitor = undefined; offerScan(true); expect(told).toEqual([]); });
});
