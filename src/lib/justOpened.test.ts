import { afterEach, expect, it, vi } from "vitest";

afterEach(() => { vi.restoreAllMocks(); vi.resetModules(); });
const fresh = async () => { vi.resetModules(); return (await import("./justOpened")).justOpened; };

it("is so for the first seconds of a page", async () => {
  const at = vi.spyOn(performance, "now").mockReturnValue(4_000), justOpened = await fresh();
  expect(justOpened()).toBe(true);
  at.mockReturnValue(12_000); expect(justOpened()).toBe(false);
});
it.each(["pointerdown", "keydown"])("…until somebody begins with something (%s)", async (hand) => {
  vi.spyOn(performance, "now").mockReturnValue(4_000); const justOpened = await fresh();
  document.body.dispatchEvent(new Event(hand, { bubbles: true }));
  expect(justOpened()).toBe(false);
});
