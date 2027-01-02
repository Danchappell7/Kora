/* Joining with the account they're in (0066), as Root draws it: over a pretend database and a pretend session. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { ToastProvider } from "../components/Toast";

type Answer = { data: unknown; error: { code?: string; message?: string } | null };
const h = vi.hoisted(() => ({ auth: {} as Record<string, unknown>, rpc: vi.fn() }));
vi.mock("./AuthProvider", () => ({ useAuth: () => h.auth, AuthProvider: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("../lib/supabase", () => ({ isSupabaseConfigured: true, supabase: { rpc: h.rpc } }));
vi.mock("../lib/monitoring", () => ({ reportError: vi.fn() }));
vi.mock("../App", () => ({ default: () => <p>Kanbo</p> }));
vi.mock("../lib/safety", async (actual) => ({ ...(await actual<typeof import("../lib/safety")>()), keepSafety: () => () => {} }));
vi.mock("../lib/deviceZone", () => ({ keepZone: () => () => {} }));
import { claimsThere, InviteQuestion } from "./InviteQuestion";
import { forgetClaim } from "./inviteClaim";

const T = "c".repeat(43), ME = { id: "u1", email: "ada@people.example" };
const OPEN = { status: "open", workspace: "Northwind Studio", email: "ana@acme.example", mine: false };
let answers: Record<string, () => Answer | Promise<Answer>>;
const says = (data: unknown) => () => ({ data, error: null });
const asked = () => h.rpc.mock.calls.map((c) => c[0]);
const kept = () => sessionStorage.getItem("kanbo-claim");
async function show(over: Record<string, unknown> = {}) {
  h.auth = { configured: true, loading: false, recovery: false, user: ME, ...over };
  const ui = () => <ToastProvider><InviteQuestion><p>Kanbo</p></InviteQuestion></ToastProvider>;
  let r!: ReturnType<typeof render>;
  await act(async () => { r = render(ui()); });
  return { ...r, again: (next: Record<string, unknown>) => act(async () => { h.auth = { ...h.auth, ...next }; r.rerender(ui()); }) };
}
const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole("button", { name })); });

beforeEach(() => {
  forgetClaim(); sessionStorage.clear(); localStorage.clear();
  sessionStorage.setItem("kanbo-claim", JSON.stringify({ t: T, at: Date.now() }));
  answers = { invite_claim_info: says(OPEN), claim_invite: says({ status: "joined", workspace_id: "ws-9", workspace: "Northwind Studio" }), claim_invites: says(0) };
  h.rpc.mockReset().mockImplementation(async (fn: string) => answers[fn]!());
});

describe("an invitation to another address", () => {
  it("is asked about before anything else is drawn, and joining opens that workspace", async () => {
    localStorage.setItem("kanbo-offline-snapshot", "{}");
    await show();
    expect(screen.queryByText("Kanbo")).toBeNull();
    expect(screen.getByRole("dialog")).toHaveTextContent("This invitation was sent to ana@acme.example. You’re signed in as ada@people.example. Join Northwind Studio with this account?");
    expect(asked()).toEqual(["invite_claim_info"]);
    expect(screen.getByRole("dialog")).toHaveAccessibleName("Join Northwind Studio?");
    expect(document.activeElement).toHaveTextContent(/^This invitation was sent to/);     // (not on Close: Enter would have turned it down)
    await press("Join Northwind Studio");
    expect(h.rpc).toHaveBeenLastCalledWith("claim_invite", { p_token: T });
    expect(screen.getByText("Kanbo")).toBeInTheDocument();
    expect(screen.getByText("You’ve joined Northwind Studio.")).toBeInTheDocument();
    expect(localStorage.getItem("kanbo-last-ws:u1")).toBe("ws-9");
    expect(localStorage.getItem("kanbo-offline-snapshot")).toBeNull();
    expect(kept()).toBeNull();
  });
  it("is what the front door shows first, and then the app", async () => {
    h.auth = { configured: true, loading: false, recovery: false, user: ME };
    const { default: Root } = await import("../Root");
    await act(async () => { render(<ToastProvider><Root /></ToastProvider>); });
    expect(screen.getByRole("dialog")).toHaveTextContent("ana@acme.example");
    expect(screen.queryByText("Kanbo")).toBeNull();
    await press("Not now");
    expect(await screen.findByText("Kanbo")).toBeInTheDocument();
  });
  it("Not now, and Escape: nothing changes, and it isn't asked again", async () => {
    for (const no of [() => press("Not now"), () => act(async () => { fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" }); })]) {
      sessionStorage.setItem("kanbo-claim", JSON.stringify({ t: T, at: Date.now() }));
      const { unmount } = await show();
      await no();
      expect(screen.getByText("Kanbo")).toBeInTheDocument();
      expect(kept()).toBeNull();
      expect(asked()).not.toContain("claim_invite");
      expect(localStorage.getItem("kanbo-last-ws:u1")).toBeNull();
      unmount();
    }
  });
  it("waits for them to sign in, and for a password they still have to choose", async () => {
    const r = await show({ user: null });
    expect(screen.getByText("Kanbo")).toBeInTheDocument();
    await r.again({ user: ME, recovery: true });
    expect(h.rpc).not.toHaveBeenCalled();
    await r.again({ recovery: false });
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });
  it("goes when they're signed out while it's open, and isn't asked of the next person", async () => {
    const r = await show();
    forgetClaim(); // (parkLocalData, as the session ends)
    await r.again({ user: null });
    expect(screen.queryByRole("dialog")).toBeNull();
    await r.again({ user: { id: "u2", email: "bo@people.example" } });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(asked()).toEqual(["invite_claim_info"]);
  });
  it("opened twice: they're in already, so it opens there", async () => {
    answers.invite_claim_info = says({ status: "member", workspace_id: "ws-9", workspace: "Northwind Studio", mine: false });
    await show();
    expect(screen.getByText("Kanbo")).toBeInTheDocument();
    expect(screen.getByText("You’re already in Northwind Studio.")).toBeInTheDocument();
    expect(localStorage.getItem("kanbo-last-ws:u1")).toBe("ws-9");
  });
  it("one that can't be used is one plain sentence", async () => {
    for (const [status, words] of [["gone", /can’t be used any more/], ["unconfirmed", /Confirm your own email address/], ["blocked", /suspended/]] as const) {
      sessionStorage.setItem("kanbo-claim", JSON.stringify({ t: T, at: Date.now() }));
      answers.invite_claim_info = says({ status });
      const { unmount } = await show();
      expect(screen.getByRole("dialog")).toHaveTextContent(words);
      await press("Open Kanbo");
      expect(screen.getByText("Kanbo")).toBeInTheDocument();
      expect(kept()).toBeNull();
      unmount();
    }
  });
  it("taken by somebody else between the question and the answer: says so", async () => {
    answers.claim_invite = says({ status: "gone" });
    await show();
    await press("Join Northwind Studio");
    expect(screen.getByRole("dialog")).toHaveTextContent("can’t be used any more");
  });
  it("without a connection it can be tried again, and Not now keeps it for the next time", async () => {
    answers.claim_invite = () => { throw new TypeError("Failed to fetch"); };
    await show();
    await press("Join Northwind Studio");
    expect(screen.getByRole("dialog")).toHaveTextContent("couldn’t check your invitation");
    // the first try had arrived after all
    answers.claim_invite = says({ status: "member", workspace_id: "ws-9", workspace: "Northwind Studio" });
    await press("Try again");
    expect(screen.getByText("You’re already in Northwind Studio.")).toBeInTheDocument();

    sessionStorage.setItem("kanbo-claim", JSON.stringify({ t: T, at: Date.now() }));
    answers.invite_claim_info = () => ({ data: null, error: { message: "TypeError: Failed to fetch" } });
    document.body.innerHTML = "";
    await show();
    await press("Not now");
    expect(screen.getByText("Kanbo")).toBeInTheDocument();
    expect(kept()).not.toBeNull();
  });
});

describe("an invitation to their own address that waits for a yes (0068: from somebody who came by themselves, or whom they've blocked)", () => {
  beforeEach(() => { answers.invite_claim_info = says({ ...OPEN, email: ME.email, mine: true }); });
  it("is asked about, and joining opens that workspace", async () => {
    await show();
    expect(screen.queryByText("Kanbo")).toBeNull();
    expect(screen.getByRole("dialog")).toHaveTextContent("You’ve been invited to join Northwind Studio. You’re signed in as ada@people.example. Join it with this account?");
    expect(asked()).toEqual(["invite_claim_info", "claim_invites", "invite_claim_info"]);
    await press("Join Northwind Studio");
    expect(h.rpc).toHaveBeenLastCalledWith("claim_invite", { p_token: T });
    expect(screen.getByText("You’ve joined Northwind Studio.")).toBeInTheDocument();
    expect(localStorage.getItem("kanbo-last-ws:u1")).toBe("ws-9");
  });
  it("Not now: they aren't in it, and Kanbo opens", async () => {
    await show();
    await press("Not now");
    expect(screen.getByText("Kanbo")).toBeInTheDocument();
    expect(asked()).not.toContain("claim_invite");
  });
});

describe("nobody who gets in as always sees anything of it", () => {
  const silent = async () => {
    await show();
    expect(screen.getByText("Kanbo")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText(/already in|joined/)).toBeNull();
    expect(kept()).toBeNull();
  };
  it("sent to their own address, before they're in and after", async () => {
    answers.invite_claim_info = says({ ...OPEN, mine: true });
    answers.claim_invites = () => { answers.invite_claim_info = says({ status: "member", workspace_id: "ws-9", workspace: "Northwind Studio", mine: true }); return { data: 1, error: null }; };
    await silent();
    expect(asked()).not.toContain("claim_invite");
    document.body.innerHTML = "";
    sessionStorage.setItem("kanbo-claim", JSON.stringify({ t: T, at: Date.now() }));
    answers.invite_claim_info = says({ status: "member", workspace_id: "ws-9", workspace: "Northwind Studio", mine: true });
    await silent();
  });
  it("their own, and the database can't be asked whether they're in: Kanbo opens, and tries again itself", async () => {
    answers.invite_claim_info = says({ ...OPEN, mine: true });
    answers.claim_invites = () => ({ data: null, error: { code: "57014", message: "x" } });
    await silent();
    expect(asked()).toEqual(["invite_claim_info", "claim_invites"]);
  });
  it("a database without it", async () => {
    for (const code of ["PGRST202", "42883"]) {
      document.body.innerHTML = "";
      sessionStorage.setItem("kanbo-claim", JSON.stringify({ t: T, at: Date.now() }));
      answers.invite_claim_info = () => ({ data: null, error: { code, message: "Could not find the function" } });
      await silent();
    }
  });
  it("the first of two emails to their own address: they join by it, as always", async () => {
    answers.invite_claim_info = says({ status: "gone" });
    answers.claim_invites = says(1);
    await silent();
  });
  it("somebody else has joined with it: whoever it was sent to is told, not left in an empty Kanbo", async () => {
    answers.invite_claim_info = says({ status: "gone" });
    await show();
    expect(screen.getByRole("dialog")).toHaveTextContent("This invitation can’t be used any more. If you aren’t in the team yet, ask for a new one.");
  });
  it("whether the database has it, for the waiting page", async () => {
    answers.invite_claim_info = says({ status: "gone" });
    expect(await claimsThere()).toBe(true);
    expect(h.rpc).toHaveBeenLastCalledWith("invite_claim_info", { p_token: "" });
    for (const a of [{ code: "PGRST202", message: "x" }, { code: "57014", message: "x" }]) { answers.invite_claim_info = () => ({ data: null, error: a }); expect(await claimsThere()).toBe(false); }
  });
  it("no invitation: nothing is asked", async () => {
    sessionStorage.clear();
    await silent();
    expect(h.rpc).not.toHaveBeenCalled();
  });
});
