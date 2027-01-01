import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AREA_EVENT } from "../entryChunks";
import { onScanAsked } from "../lib/cards";
import { namedWorkspace } from "./access";
import { onNotificationClick, openNotice } from "./notificationClicks";

const at = () => window.location.pathname + window.location.search;
const places = (over: Partial<Parameters<typeof openNotice>[1]> = {}) => ({ here: "ws-1", mine: ["ws-1", "ws-2"], choose: vi.fn(), ...over });
beforeEach(() => window.history.replaceState(null, "", "/crm"));
afterEach(() => window.history.replaceState(null, "", "/"));

describe("a notification clicked while the CRM is open", () => {
  it("opens its page here, in the workspace it's about", () => {
    const p = places();
    openNotice("/crm/o/companies/r1/comments?ws=ws-2", p);
    expect(p.choose).toHaveBeenCalledWith("ws-2");
    expect(at()).toBe("/crm/o/companies/r1/comments");
  });
  it("keeps the comment it's about, for the record's page to go to; pressed again on that very page, it's told again", () => {
    const told = vi.fn(() => window.location.hash); window.addEventListener("kanbo:crm-nav", told);
    openNotice("/crm/o/companies/r1/comments?ws=ws-1#c-9", places());
    expect(at() + window.location.hash).toBe("/crm/o/companies/r1/comments#c-9");
    openNotice("/crm/o/companies/r1/comments?ws=ws-1#c-9", places());
    window.removeEventListener("kanbo:crm-nav", told);
    expect(told.mock.results.map((r) => r.value)).toEqual(["#c-9", "#c-9"]); expect(at() + window.location.hash).toBe("/crm/o/companies/r1/comments#c-9");
    openNotice("/crm/tasks", places()); expect(window.location.hash).toBe("");
  });
  it("stays in this workspace when that's the one, or when the other isn't theirs", () => {
    const p = places();
    openNotice("/crm/notifications?ws=ws-1", p);
    openNotice("/crm/tasks?ws=somebody-elses", p);
    expect(p.choose).not.toHaveBeenCalled();
    expect(at()).toBe("/crm/tasks");
  });
  it("pressed before anyone knows which workspaces are theirs (the phone had shut Kanbo): the one it's about is asked for all the same", () => {
    const p = places({ here: null, mine: [] }); openNotice("/crm/o/companies/r1?ws=ws-2", p); expect(p.choose).toHaveBeenCalledWith("ws-2"); expect(at()).toBe("/crm/o/companies/r1");
  });
  it("goes over to Kanbo for one of Kanbo's own", () => {
    const crossed = vi.fn(); window.addEventListener(AREA_EVENT, crossed);
    openNotice("/today?task=t1", places());
    window.removeEventListener(AREA_EVENT, crossed);
    expect(crossed).toHaveBeenCalledTimes(1);
    expect(at()).toBe("/today?task=t1");
  });
  it("“Scan a card” on the app's icon opens over the page that's there; on the website it's only an address", () => {
    const scan = vi.fn(), stop = onScanAsked(scan); window.history.replaceState(null, "", "/crm/tasks");
    (window as { Capacitor?: unknown }).Capacitor = { isNativePlatform: () => true };
    openNotice("/crm?scan=1", places()); delete (window as { Capacitor?: unknown }).Capacitor;
    expect([scan.mock.calls.length, at()]).toEqual([1, "/crm/tasks"]);
    openNotice("/crm?scan=1", places()); stop(); expect([scan.mock.calls.length, at()]).toEqual([1, "/crm"]);
  });
  it("answers the service worker, so it doesn't load the page again, and never leaves this site", () => {
    const worker = new EventTarget(); const before = Object.getOwnPropertyDescriptor(navigator, "serviceWorker");
    Object.defineProperty(navigator, "serviceWorker", { value: worker, configurable: true });
    const open = vi.fn(), stop = onNotificationClick(open), answer = vi.fn();
    const say = (url: unknown) => worker.dispatchEvent(Object.assign(new Event("message"), { data: { type: "kanbo:navigate", url }, ports: [{ postMessage: answer }] }));
    say("/crm/tasks"); say("//evil.example/crm"); say("https://evil.example");
    expect(open.mock.calls).toEqual([["/crm/tasks"]]);
    expect(answer.mock.calls.map(([a]) => a.ok)).toEqual([true, false, false]);
    stop(); say("/crm/notes");
    expect(open).toHaveBeenCalledTimes(1);
    if (before) Object.defineProperty(navigator, "serviceWorker", before); else delete (navigator as unknown as Record<string, unknown>).serviceWorker;
  });
});

describe("the workspace a link is about", () => {
  it("is read once, off the address, and only on the CRM's own", () => {
    window.history.replaceState(null, "", "/today?ws=ws-9");
    expect(namedWorkspace()).toBeNull();
    expect(at()).toBe("/today?ws=ws-9");
    window.history.replaceState(null, "", "/crm/emails?open=i1&ws=ws-2");
    expect(namedWorkspace()).toBe("ws-2");
    expect(at()).toBe("/crm/emails?open=i1");
    expect(namedWorkspace()).toBe("ws-2"); // still known until it's been used
  });
});
