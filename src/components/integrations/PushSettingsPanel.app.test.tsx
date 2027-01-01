import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
/* The same panel in the phone app: it talks to the phone (lib/phoneNotices), never to the web view, which has no notifications of its own. */
const way = vi.hoisted(() => ({ at: "ready", on: false, names: true }));
vi.mock("../../lib/native", async (real) => ({ ...(await real<object>()), isNative: () => true }));
vi.mock("../../lib/phoneNotices", () => ({ phonePush: { availability: () => way.at, isOnHere: async () => way.on, onChange: () => () => {}, details: async () => way.names, setDetails: vi.fn(async (yes: boolean) => { way.names = yes; return true; }),
  enable: vi.fn(async () => { way.on = true; return { ok: true }; }), disable: vi.fn(async () => { way.on = false; }), chose: vi.fn(), test: vi.fn(async () => ({ ok: true, message: "Test notification sent." })),
  denied: () => "Notifications are off for Kanbo in this phone's settings.", unsupported: () => "No.", openSettings: vi.fn() } }));
import { phonePush } from "../../lib/phoneNotices";
import { PushSettingsPanel } from "./PushSettingsPanel";

beforeEach(() => { way.at = "ready"; way.on = false; way.names = true; });
afterEach(() => { vi.clearAllMocks(); });
const shown = () => render(<PushSettingsPanel notifyPrefs={{}} onSaveNotifyPrefs={() => {}} />);

it("switched on: a test, and whether names are shown", async () => {
  shown(); fireEvent.click(await screen.findByRole("switch", { name: "Push notifications on this device" }));
  fireEvent.click(await screen.findByRole("button", { name: "Send test" })); expect(phonePush.test).toHaveBeenCalled(); expect((await screen.findAllByText("Test notification sent.")).length).toBeGreaterThan(0);
  const names = screen.getByRole("switch", { name: /Show names and titles/ }); expect(names).toBeChecked();
  fireEvent.click(names); expect(phonePush.setDetails).toHaveBeenCalledWith(false); await waitFor(() => expect(names).not.toBeChecked());
});
it("switched off or on here, that's their answer, and Today doesn't offer it again; what couldn't be done isn't one", async () => {
  way.on = true; shown(); const it = await screen.findByRole("switch", { name: "Push notifications on this device" }); await waitFor(() => expect(it).toBeChecked());
  fireEvent.click(it); await waitFor(() => expect(it).not.toBeChecked()); expect(vi.mocked(phonePush.chose).mock.calls).toEqual([[false]]);
  vi.mocked(phonePush.enable).mockResolvedValueOnce({ ok: false, reason: "failed", message: "Kanbo couldn’t be reached." }); await waitFor(() => expect(it).toBeEnabled()); fireEvent.click(it); await waitFor(() => expect(phonePush.enable).toHaveBeenCalledTimes(1)); await screen.findAllByText("Kanbo couldn’t be reached.");
  expect(phonePush.chose).toHaveBeenCalledTimes(1); await waitFor(() => expect(it).toBeEnabled()); fireEvent.click(it); await waitFor(() => expect(vi.mocked(phonePush.chose).mock.calls).toEqual([[false], [true]]));
});
it("off in the phone's own settings: the way there", async () => {
  way.at = "denied"; shown(); fireEvent.click(await screen.findByRole("button", { name: "Open settings" })); expect(phonePush.openSettings).toHaveBeenCalled();
  expect(screen.queryByRole("switch", { name: "Push notifications on this device" })).toBeNull();
});
it("no way to phones yet: nothing is shown", async () => { way.at = "unconfigured"; const { container } = shown(); await waitFor(() => expect(container).toBeEmptyDOMElement()); });
