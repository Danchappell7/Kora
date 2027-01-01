import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { OnThisPhone } from "./OnThisPhone";
import { vibrates } from "../../lib/native";
import * as notices from "../../lib/phoneNotices";

const w = window as { Capacitor?: unknown };
/** A phone, and what its own part of the app answers. */
const on = (kind: "ios" | "android", says: Record<string, unknown> = {}) => {
  const asked = vi.fn(async (_plugin: string, method: string) => { if (!(method in says)) throw new Error("not in this app"); return says[method] as object; });
  w.Capacitor = { isNativePlatform: () => true, getPlatform: () => kind, nativePromise: asked };
  return asked;
};
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
afterEach(() => { delete w.Capacitor; });

describe("Settings › Shortcuts on a phone", () => {
  it("vibration is this phone's own choice, and is felt as it's turned on", async () => {
    const felt = vi.fn(() => true); Object.defineProperty(navigator, "vibrate", { configurable: true, value: felt });
    on("android"); const first = render(<OnThisPhone />); await settle(); const toggle = () => screen.getByRole("switch", { name: /Vibrate/ });
    expect(toggle()).toBeChecked(); fireEvent.click(toggle()); expect([vibrates(), felt.mock.calls.length]).toEqual([false, 0]);
    first.unmount(); render(<OnThisPhone />); await settle(); expect(toggle()).not.toBeChecked();
    fireEvent.click(toggle()); expect([vibrates(), felt.mock.calls.length]).toEqual([true, 1]); delete (navigator as { vibrate?: unknown }).vibrate;
  });
  it("before Kanbo's server knows this phone, only what works: the others would say 'sign in'. They come by themselves", async () => {
    const known = vi.spyOn(notices, "isKnown").mockResolvedValue(false);
    for (const kind of ["ios", "android"] as const) {
      known.mockResolvedValue(false); on(kind, { offers: { widget: true, tile: true } }); const page = render(<OnThisPhone />); await settle();
      expect(screen.getByText(/New task, Search and Inbox/)).toBeInTheDocument(); expect(screen.getByRole("switch", { name: /Vibrate/ })).toBeInTheDocument();
      expect(page.container).not.toHaveTextContent(/Siri|Control Center|Quick settings|Press Share|Your day at a glance|Home Screen/); expect(screen.queryByRole("button")).toBeNull();
      known.mockResolvedValue(true); act(() => { window.dispatchEvent(new Event(notices.PHONE_KEPT)); }); await settle();
      expect(screen.getByText(/Press Share in another app/)).toBeInTheDocument(); expect(screen.getByText("Your day at a glance")).toBeInTheDocument(); page.unmount();
    }
    known.mockRestore();
  });
  it("an iPhone: says where everything is, and offers no buttons (no app may)", async () => {
    const asked = on("ios"); render(<OnThisPhone />); await settle();
    for (const words of [/Add a task in Kanbo/, /Control Center, Lock Screen, Action button/, /Press Share in another app/, /Add Widget/, /New task, Search and Inbox/, /press Customise/]) expect(screen.getByText(words)).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull(); expect(screen.queryByText("Quick settings")).toBeNull(); expect(asked).not.toHaveBeenCalled();
  });
  it("an iPad: no Action button, and it isn't called a phone", async () => {
    const ua = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (iPad; CPU OS 27_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148");
    on("ios"); const { container } = render(<OnThisPhone />); await settle(); ua.mockRestore();
    expect(screen.getByText("Control Center, Lock Screen")).toBeInTheDocument(); expect(screen.getByText(/on a locked iPad too/)).toBeInTheDocument();
    expect(container).not.toHaveTextContent(/phone|Action button/i);
  });
  it("Android: the phone is asked for the widget and the tile, and says when the tile is there", async () => {
    const asked = on("android", { offers: { widget: true, tile: true }, widget: { asked: true }, tile: { added: true } });
    render(<OnThisPhone />); await settle();
    fireEvent.click(screen.getByRole("button", { name: "Add Today to your Home Screen" })); fireEvent.click(screen.getByRole("button", { name: "Add “Add a task” to quick settings" })); await settle();
    expect(asked.mock.calls.map(([, method]) => method)).toEqual(["offers", "widget", "tile"]);
    expect(screen.getByText("Added")).toBeInTheDocument(); expect(screen.queryByRole("button", { name: /quick settings/ })).toBeNull();
    expect(screen.queryByText(/Siri/)).toBeNull();
  });
  it("a no to the tile leaves the button; an older Android is told how instead", async () => {
    on("android", { offers: { widget: false, tile: true }, tile: { added: false } });
    const first = render(<OnThisPhone />); await settle();
    fireEvent.click(screen.getByRole("button", { name: /quick settings/ })); await settle();
    expect(screen.getByRole("button", { name: /quick settings/ })).toBeInTheDocument(); expect(screen.getByText(/press Widgets and look for Kanbo/)).toBeInTheDocument();
    first.unmount(); on("android"); render(<OnThisPhone />); await settle();
    expect(screen.queryByRole("button")).toBeNull(); expect(screen.getByText(/press the pencil/)).toBeInTheDocument();
  });
});
