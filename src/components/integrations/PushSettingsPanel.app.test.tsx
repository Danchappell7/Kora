import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
/* The same panel in the phone app: it talks to the phone (lib/phoneNotices), never to the web view, which has no notifications of its own. */
const way = vi.hoisted(() => ({ at: "ready", on: false, names: true, ring: false }));
vi.mock("../../lib/native", async (real) => ({ ...(await real<object>()), isNative: () => true }));
vi.mock("../../lib/phoneNotices", () => ({ phonePush: { availability: () => way.at, isOnHere: async () => way.on, onChange: () => () => {}, details: async () => way.names, setDetails: vi.fn(async (yes: boolean) => { way.names = yes; return true; }),
  ringAlone: async () => way.ring && !way.on, setRing: vi.fn(async (yes: boolean) => { way.ring = yes; }),
  enable: vi.fn(async () => { way.on = true; return { ok: true }; }), disable: vi.fn(async () => { way.on = false; way.ring = false; }), chose: vi.fn(), test: vi.fn(async () => ({ ok: true, message: "Test notification sent." })),
  denied: () => "Notifications are off for Kanbo in this phone's settings.", unsupported: () => "No.", openSettings: vi.fn() } }));
const before = vi.hoisted(() => ({ row: null as { choice: { min: number; own: boolean } | null; allowed: "on" | "off" | "ask"; on?: boolean; exact?: boolean } | null, says: "on" as "on" | "off" | "ask" }));
vi.mock("../../lib/beforeMeeting", () => ({ LEADS: [0, 5, 10, 15], leadOf: (c: { min: number; own: boolean } | null, on: boolean) => (on ? c?.min ?? 10 : c?.own ? c.min : 0), meetRow: async () => before.row && { on: true, exact: true, ...before.row }, onTime: vi.fn(),
  setMeet: vi.fn(async (min: number, on: boolean) => { before.row = { ...before.row, allowed: before.says, choice: before.says === "on" ? { min, own: !on } : null }; return before.says; }) }));
import { onTime, setMeet } from "../../lib/beforeMeeting";
import { phonePush } from "../../lib/phoneNotices";
import { PushSettingsPanel } from "./PushSettingsPanel";

beforeEach(() => { way.at = "ready"; way.on = false; way.names = true; way.ring = false; before.row = null; before.says = "on"; });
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

const RING = { name: /When your focus time is up/ }, NAMES = { name: /Show names and titles/ }, ALL = { name: "Push notifications on this device" };
it("only the focus timer's notice is on: it has a row here, to switch it off and to hide the names in it", async () => {
  way.ring = true; shown(); const ring = await screen.findByRole("switch", RING); expect(ring).toBeChecked(); expect(await screen.findByRole("switch", ALL)).not.toBeChecked();
  fireEvent.click(screen.getByRole("switch", NAMES)); expect(phonePush.setDetails).toHaveBeenCalledWith(false); await waitFor(() => expect(screen.getByRole("switch", NAMES)).not.toBeChecked());
  fireEvent.click(ring); expect(phonePush.setRing).toHaveBeenCalledWith(false); expect(screen.getByRole("switch", RING)).not.toBeChecked(); expect(screen.queryByRole("switch", NAMES)).toBeNull();     // (and back on, for who didn't mean it)
  fireEvent.click(screen.getByRole("switch", RING)); expect(phonePush.setRing).toHaveBeenLastCalledWith(true);
  // with all of them on it's one of them, and it goes along when they're switched off
  await waitFor(() => expect(screen.getByRole("switch", ALL)).toBeEnabled()); fireEvent.click(screen.getByRole("switch", ALL)); await waitFor(() => expect(screen.queryByRole("switch", RING)).toBeNull()); expect(screen.getByRole("switch", NAMES)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("switch", ALL)); await waitFor(() => expect(screen.getByRole("switch", RING)).not.toBeChecked());
});
it("…also where the rest has nothing to offer yet, and not once the phone itself shows nothing", async () => {
  way.ring = true; way.at = "unconfigured"; const { unmount } = shown(); expect(await screen.findByRole("switch", RING)).toBeChecked(); expect(screen.getByRole("switch", NAMES)).toBeInTheDocument(); expect(screen.queryByRole("switch", ALL)).toBeNull(); expect(screen.queryByText("Push me about")).toBeNull(); unmount();
  way.ring = false; way.at = "denied"; shown(); await screen.findByRole("button", { name: "Open settings" }); expect(screen.queryByRole("switch", RING)).toBeNull();
});

const MEET = { name: "Before a meeting" };
it("before a meeting: no row without a calendar; ten minutes once Kanbo's notices are on, none before, and what they choose", async () => {
  const first = shown(); await screen.findByRole("switch", ALL); await waitFor(() => expect(screen.getByRole("switch", ALL)).toBeEnabled()); expect(screen.queryByRole("combobox", MEET)).toBeNull(); first.unmount();
  before.row = { choice: null, allowed: "on" }; shown(); const it = await screen.findByRole("combobox", MEET); expect(it).toHaveValue("0"); expect([...it.querySelectorAll("option")].map((o) => o.textContent)).toEqual(["None", "5 minutes", "10 minutes", "15 minutes"]);
  expect(it).toHaveAccessibleDescription(/for a week after you last opened it\. A meeting made, moved or cancelled since then isn't known yet\.$/); expect(screen.queryByRole("switch", NAMES)).toBeNull();
  await waitFor(() => expect(screen.getByRole("switch", ALL)).toBeEnabled()); fireEvent.click(screen.getByRole("switch", ALL)); await waitFor(() => expect(screen.getByRole("combobox", MEET)).toHaveValue("10"));
  fireEvent.change(screen.getByRole("combobox", MEET), { target: { value: "5" } }); expect(setMeet).toHaveBeenCalledWith(5, true); await waitFor(() => expect(screen.getByRole("combobox", MEET)).toHaveValue("5"));
});
it("…also where the rest has nothing to offer yet, with the names beside it; the phone's no is said, and the way to change it", async () => {
  way.at = "unconfigured"; before.row = { choice: null, allowed: "ask" }; before.says = "ask"; const first = shown(); fireEvent.change(await screen.findByRole("combobox", MEET), { target: { value: "10" } });
  expect((await screen.findAllByText(/Notifications weren't allowed/)).length).toBeGreaterThan(0); expect(screen.getByRole("combobox", MEET)).toHaveValue("0");
  before.says = "on"; fireEvent.change(screen.getByRole("combobox", MEET), { target: { value: "10" } }); expect(await screen.findByRole("switch", NAMES)).toBeChecked(); expect(screen.queryByText(/weren't allowed/)).toBeNull(); expect(screen.queryByRole("switch", ALL)).toBeNull(); first.unmount();
  before.row = { choice: { min: 10, own: true }, allowed: "off" }; shown(); fireEvent.click(await screen.findByRole("button", { name: "Open settings" })); expect(phonePush.openSettings).toHaveBeenCalled(); expect(screen.queryByRole("combobox", MEET)).toBeNull();
});
it("…Android may be late with it: one sentence, and the way to allow it; gone once it's allowed, and not there for who wants no reminder", async () => {
  const LATE = "Android may bring it late, or not at all when your phone has been lying still."; way.on = true; before.row = { choice: null, allowed: "on", exact: false }; shown();
  expect(await screen.findByText(LATE)).toBeInTheDocument(); fireEvent.click(screen.getByRole("button", { name: "Alarms & reminders" })); expect(onTime).toHaveBeenCalledTimes(1);
  // (back from there)
  before.row = { ...before.row, exact: true }; fireEvent(document, new Event("visibilitychange")); await waitFor(() => expect(screen.queryByText(LATE)).toBeNull()); expect(screen.queryByRole("button", { name: "Alarms & reminders" })).toBeNull(); expect(screen.getByRole("combobox", MEET)).toHaveValue("10");
  before.row = { ...before.row, exact: false }; fireEvent.change(screen.getByRole("combobox", MEET), { target: { value: "0" } }); await waitFor(() => expect(screen.getByRole("combobox", MEET)).toHaveValue("0")); expect(screen.queryByText(LATE)).toBeNull();
});
it("…this kind is off in the phone's own settings: that's said, with the way there, and nothing about being late", async () => {
  way.on = true; before.row = { choice: null, allowed: "on", on: false, exact: false }; shown(); expect(await screen.findByText("It's switched off in this phone's settings, so nothing is said.")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Open settings" })); expect(phonePush.openSettings).toHaveBeenCalled(); expect(screen.getByRole("combobox", MEET)).toHaveValue("10"); expect(screen.queryByText(/Android may/)).toBeNull();
});
