import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";

const h = vi.hoisted(() => ({ ready: vi.fn(async (): Promise<boolean | null> => true), auth: { signInWithApple: vi.fn(async (): Promise<{ error?: string; closed?: boolean }> => ({})) } }));
vi.mock("./AuthProvider", () => ({ useAuth: () => h.auth }));
vi.mock("./apple", async (actual) => ({ ...(await actual<typeof import("./apple")>()), loadAppleReady: h.ready }));

/** a page of its own (what was answered is kept for as long as one stays) */
async function page() {
  vi.resetModules();
  const { AppleSignIn, useAppleReady } = await import("./AppleButton");
  const Page = () => (useAppleReady() ? <AppleSignIn /> : <p>No Apple</p>);
  await act(async () => { render(<Page />); });
}
const button = () => screen.queryByRole("button", { name: "Continue with Apple" });

beforeEach(() => { sessionStorage.clear(); h.ready.mockReset().mockResolvedValue(true); h.auth.signInWithApple.mockReset().mockResolvedValue({}); });
afterEach(() => { vi.useRealTimers(); });

describe("Continue with Apple", () => {
  it("is there once it can be used, and stays busy while the page leaves", async () => {
    await page();
    expect(button()).toHaveAccessibleDescription("Invited by email? Choose Share My Email, or open the link in your invitation.");
    await act(async () => { fireEvent.click(button()!); });
    expect(h.auth.signInWithApple).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Opening Apple…" })).toBeDisabled();
    // back with the browser's Back button
    act(() => { window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true })); });
    expect(button()).toBeEnabled();
  });
  it("isn't there when it can't be used", async () => {
    h.ready.mockResolvedValue(false);
    await page();
    expect(button()).toBeNull();
  });
  it("is asked about again while nobody can say, and at once when there's a signal", async () => {
    vi.useFakeTimers();
    h.ready.mockResolvedValue(null);
    await page();
    expect(button()).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(h.ready).toHaveBeenCalledTimes(2);
    h.ready.mockResolvedValue(true);
    await act(async () => { window.dispatchEvent(new Event("online")); });
    expect(button()).toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(300_000); });
    expect(h.ready).toHaveBeenCalledTimes(3);
  });
  it("says what went wrong, and nothing when they changed their mind", async () => {
    h.auth.signInWithApple.mockResolvedValueOnce({ error: "That sign-in with Apple didn’t complete." }).mockResolvedValueOnce({ closed: true });
    await page();
    await act(async () => { fireEvent.click(button()!); });
    expect(screen.getByRole("alert")).toHaveTextContent("didn’t complete");
    await act(async () => { fireEvent.click(button()!); });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(button()).toBeEnabled();
  });
  it("doesn't send somebody back to the invitation they've just opened", async () => {
    sessionStorage.setItem("kanbo-claim", JSON.stringify({ t: "a".repeat(43), at: Date.now() }));
    await page();
    expect(button()).toBeInTheDocument();
    expect(screen.queryByText(/Invited by email/)).toBeNull();
  });
});
