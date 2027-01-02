/* Before a meeting, where it meets the rest of Kanbo: over whichever page is open, for the one who's signed in, and the way to the event. */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({ auth: { configured: true, loading: false, recovery: false, user: null as null | { id: string; email: string } } }));
vi.mock("./auth/AuthProvider", () => ({ useAuth: () => h.auth, AuthProvider: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("./App", () => ({ default: () => <p>The app</p> }));
vi.mock("./auth/LoginScreen", () => ({ PublicSite: () => <p>The sign-in site</p>, UpdatePasswordScreen: () => null, PendingApproval: () => null }));
import Root from "./Root";
import { meetingsRead } from "./lib/beforeMeeting";
import { ToastProvider } from "./components/Toast";
import { __resetSoonForTests, KEPT, opensSoon, SAID, soonChunk } from "./lib/soon";

const ADA = { id: "ada", email: "ada@people.example" }, kept = () => Object.keys(localStorage).filter((k) => k.startsWith("kanbo-soon"));
const review = () => { const t = Date.now() + 4 * 60_000; return { id: "e1", title: "Design review", start: new Date(t).toISOString(), end: new Date(t + 30 * 60_000).toISOString(), allDay: false, provider: "google" as const }; };
beforeEach(async () => { localStorage.clear(); h.auth = { ...h.auth, user: ADA }; await soonChunk(); });
afterEach(() => { cleanup(); __resetSoonForTests(); delete (window as { Capacitor?: unknown }).Capacitor; localStorage.clear(); window.history.replaceState(null, "", "/"); });
const read = () => act(async () => { meetingsRead(ADA.id, { events: [review()], warnings: [], reminds: true }); });

describe("Root, before a meeting", () => {
  it("the card stands over the page with what App has read; Open goes there; signed out there's nothing of it", async () => {
    const to = vi.fn(), off = opensSoon(to), { rerender } = render(<ToastProvider><Root /></ToastProvider>); expect(await screen.findByText("The app")).toBeInTheDocument(); await read();
  expect(await screen.findByText("Design review", undefined, { timeout: 8000 })).toBeInTheDocument(); expect(localStorage.getItem(KEPT + ADA.id)).toContain("Design review"); fireEvent.click(screen.getByRole("button", { name: "Open Design review in Calendar" })); expect(to).toHaveBeenCalledWith(expect.stringMatching(/^\/calendar\?event=e1&day=/)); off();
    await waitFor(() => expect(screen.queryByText("Design review")).toBeNull()); act(() => localStorage.removeItem(SAID + ADA.id)); await read(); await screen.findByText("Design review");
    h.auth = { ...h.auth, user: null }; await act(async () => rerender(<Root />)); expect(await screen.findByText("The sign-in site")).toBeInTheDocument(); expect(screen.queryByText("Design review")).toBeNull(); expect(kept()).toEqual([]);
  }, 20_000);
  it("the phone app has its own, and none of this", async () => {
    (window as { Capacitor?: unknown }).Capacitor = { isNativePlatform: () => true, getPlatform: () => "ios" }; render(<ToastProvider><Root /></ToastProvider>); await read(); await act(async () => { await new Promise((r) => setTimeout(r, 3000)); }); expect(screen.queryByText("Design review")).toBeNull(); expect(kept()).toEqual([]);
  }, 20_000);
});
