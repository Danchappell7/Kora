/* Report and Block at the front door (0064): the window over whatever page is open, for the one who's signed in. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const h = vi.hoisted(() => ({
  auth: { configured: true, loading: false, recovery: false, user: null as null | { id: string; email: string } },
  /** the window's code can't be fetched */
  broken: false,
  asked: 0,
}));
vi.mock("./auth/AuthProvider", () => ({ useAuth: () => h.auth, AuthProvider: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("./App", () => ({ default: () => <p>The app</p> }));
vi.mock("./auth/LoginScreen", () => ({ PublicSite: () => <p>The sign-in site</p>, UpdatePasswordScreen: () => null, PendingApproval: () => null }));
vi.mock("./entryChunks", async (real) => {
  const r = await real<typeof import("./entryChunks")>();
  const Real = r.SafetyWindow;
  return { ...r, safetyChunk: Object.assign(() => { h.asked++; return r.safetyChunk(); }, { get loaded() { return null; } }), SafetyWindow: (p: React.ComponentProps<typeof Real>) => {
    if (h.broken) throw new TypeError("Failed to fetch dynamically imported module: https://www.kanbo.co.uk/assets/SafetyWindow.js");
    return <Real {...p} />;
  } };
});

import Root from "./Root";
import { askReport, resetSafety } from "./lib/safety";

const COMMENT = { type: "comment", id: "c1", workspaceId: "ws", workspaceName: "Northwind Studio", userId: "tom", name: "Tom Okoro", text: "Nobody asked you." } as const;
beforeEach(() => { h.auth = { configured: true, loading: false, recovery: false, user: { id: "ada", email: "ada@acme.example" } }; h.broken = false; h.asked = 0; resetSafety(); });
afterEach(() => { cleanup(); resetSafety(); window.history.replaceState(null, "", "/"); sessionStorage.clear(); });

describe("Root and Report", () => {
  it("opens over the page that's open, which stays", async () => {
    render(<Root />);
    expect(await screen.findByText("The app")).toBeInTheDocument();
    await act(async () => askReport(COMMENT));
    expect(await screen.findByRole("dialog", { name: "Report this comment" })).toHaveTextContent("Nobody asked you.");
    expect(screen.getByText("The app")).toBeInTheDocument();
  });
  it("goes with the one who signs out, words and all", async () => {
    const { rerender } = render(<Root />);
    await screen.findByText("The app");
    await act(async () => askReport(COMMENT));
    await screen.findByRole("dialog", { name: "Report this comment" });
    h.auth = { ...h.auth, user: null };
    await act(async () => rerender(<Root />));
    expect(await screen.findByText("The sign-in site")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.body.textContent).not.toContain("Nobody asked you.");
  });
  it("its code couldn't be fetched: that's said over the page, which stays, and it can be closed", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      render(<Root />);
      await screen.findByText("The app");
      h.broken = true;
      await act(async () => askReport(COMMENT));
      expect(screen.getByRole("alert")).toBeInTheDocument();
      expect(screen.getByText("The app")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Close" }));
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.getByText("The app")).toBeInTheDocument();
      // …and works the next time, once it can be had
      h.broken = false;
      await act(async () => askReport(COMMENT));
      expect(await screen.findByRole("dialog", { name: "Report this comment" })).toBeInTheDocument();
    } finally { quiet.mockRestore(); }
  });
  it("a link to Settings opened signed out is kept through signing in", async () => {
    h.auth = { ...h.auth, user: null };
    window.history.replaceState(null, "", "/today?settings=reports&ws=ws-1");
    render(<Root />);
    expect(await screen.findByText("The sign-in site")).toBeInTheDocument();
    expect(JSON.parse(sessionStorage.getItem("kanbo:settings-link") ?? "{}")).toMatchObject({ settings: "reports", ws: "ws-1" });
  });
});
