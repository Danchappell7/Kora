/* New people (0068), on the pages: with the door open you make an account where you'd have asked for access, and never see
   the waiting page; shut, or with no answer, everything is as it was. And what's closed to a new account is said in the
   database's own words wherever it's met. */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  const says: Record<string, unknown> = {}, calls: string[] = [];
  return { says, calls, getProfile: vi.fn(), auth: {} as Record<string, unknown>, asked: vi.fn(),
    client: { rpc: async (fn: string) => { calls.push(fn); const a = says[fn]; return a instanceof Promise ? await a : a === undefined ? { data: null, error: { code: "PGRST202", message: "Could not find the function" } } : { data: a, error: null }; } } };
});
vi.mock("../lib/supabase", () => ({ supabase: h.client, isSupabaseConfigured: true }));
vi.mock("./AuthProvider", () => ({ useAuth: () => h.auth }));
vi.mock("./InviteQuestion", () => ({ claimsThere: async () => false }));
vi.mock("./AppleButton", () => ({ useAppleReady: () => false, AppleSignIn: () => null, useAppleState: () => null }));
vi.mock("../data/store", () => ({ store: { getProfile: h.getProfile, deleteAccount: vi.fn(), createAccessRequest: h.asked } }));

import { NewAccountNote } from "../components/NewAccountNote";
import { apiKeyMessage } from "../lib/apiKeys";
import { emailRpcError } from "../lib/emailInKanbo";
import { approveFailure } from "../lib/mcpOAuth";
import { FILES_FULL, fileError, knock } from "../lib/newPeople";
import { slackAppFailure } from "../lib/slackApp";
import { webhookErrorText } from "../lib/webhooks";
import { PendingApproval, PublicSite } from "./LoginScreen";

const was = window.location, reload = vi.fn();
beforeEach(() => {
  for (const k of Object.keys(h.says)) delete h.says[k];
  h.calls.length = 0; localStorage.clear(); reload.mockClear(); h.asked.mockReset().mockResolvedValue(undefined);
  h.getProfile.mockReset().mockResolvedValue({ id: "u1", approved: false });
  h.auth = { configured: true, loading: false, linkError: null, clearLinkError: () => {}, user: null, signUp: vi.fn(async () => ({})), signOut: vi.fn() };
  Object.defineProperty(window, "location", { configurable: true, value: { ...was, pathname: "/", search: "", hash: "", href: "http://localhost/", reload } });
});
afterEach(cleanup);
afterAll(() => { Object.defineProperty(window, "location", { configurable: true, value: was }); });
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const names = () => screen.getAllByRole("button").map((b) => b.textContent?.trim()).filter((t) => /access|account/i.test(t ?? ""));

describe("the front page", () => {
  it("shut, or before 0068: you ask for access, as today", async () => {
    for (const says of [undefined, false]) {
      if (says !== undefined) h.says.door_open = says;
      const { unmount } = render(<PublicSite />); await settle();
      expect(h.calls).toEqual(["door_open"]); h.calls.length = 0;
      expect(names()).toEqual(["Request access", "Request early access", "Request early access", "Request early access"]);
      fireEvent.click(screen.getByRole("button", { name: "Request access" }));
      expect(screen.getByLabelText("Request early access")).toBeInTheDocument();
      unmount();
    }
  });

  it("open: you make an account at once, in the same places, and it's remembered for the next visit", async () => {
    h.says.door_open = true;
    const { unmount } = render(<PublicSite />);
    expect(names()[0]).toBe("Request access");
    await settle();
    expect(names()).toEqual(["Create an account", "Create an account", "Create an account", "Create an account"]);
    fireEvent.click(screen.getAllByRole("button", { name: "Create an account" })[0]!);
    expect(screen.getByRole("button", { name: "Create account" })).toBeInTheDocument();
    unmount();
    render(<PublicSite />);
    expect(names()[0]).toBe("Create an account");
  });

  it("no answer is today's way, whatever this browser heard last", async () => {
    localStorage.setItem("kanbo-door", "open");
    h.says.door_open = Promise.reject(new TypeError("Failed to fetch"));
    render(<PublicSite />); await settle();
    expect(names()[0]).toBe("Request access");
  });
});

describe("the waiting page", () => {
  const page = (suspended = false) => render(<PendingApproval email="ada@people.example" onSignOut={() => {}} suspended={suspended} />);
  beforeEach(() => { h.auth.user = { id: "u1", email: "ada@people.example", providers: ["email"] }; });

  it("open: it's never drawn, and Kanbo opens", async () => {
    h.says.door_knock = true;
    page();
    expect(screen.queryByRole("heading")).toBeNull();
    await settle();
    expect(reload).toHaveBeenCalled(); expect(screen.queryByRole("heading")).toBeNull();
  });

  it("shut: it's there as today, and straight away for a browser that heard so", async () => {
    h.says.door_knock = false;
    const { unmount } = page(); await settle();
    expect(screen.getByRole("heading", { name: "You’re on the early-access list" })).toBeInTheDocument(); expect(reload).not.toHaveBeenCalled();
    unmount(); localStorage.setItem("kanbo-door", "shut"); page();
    expect(screen.getByRole("heading", { name: "You’re on the early-access list" })).toBeInTheDocument();
    await settle();
  });

  it("the door opens while they wait: the next look lets them in", async () => {
    h.says.door_knock = false; page(); await settle();
    h.says.door_knock = true;
    fireEvent.click(screen.getByRole("button", { name: /Check again/ }));
    await waitFor(() => expect(reload).toHaveBeenCalled());
  });

  it("somebody suspended doesn't knock at all", async () => {
    h.says.door_knock = true; page(true); await settle();
    fireEvent(window, new Event("focus")); await settle();
    expect(h.getProfile).toHaveBeenCalled();
    expect(h.calls).toEqual([]); expect(reload).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { name: "Your account is suspended" })).toBeInTheDocument();
  });

  it("no answer to the knock is a no, in the end", async () => {
    vi.useFakeTimers();
    try {
      h.says.door_knock = new Promise(() => {});
      const a = knock(); await vi.advanceTimersByTimeAsync(4100);
      expect(await a).toBe(false);
    } finally { vi.useRealTimers(); }
  });
});

describe("Settings, Account", () => {
  const note = async () => { const r = render(<NewAccountNote name="Ada Park" email="ada@people.example" />); await settle(); return r; };
  it("says nothing to somebody who's approved, or before 0068", async () => {
    expect((await note()).container).toBeEmptyDOMElement(); cleanup();
    h.says.my_door = { new: false, asked: false };
    expect((await note()).container).toBeEmptyDOMElement();
  });
  it("tells a new account what opens later, and lets them ask once", async () => {
    h.says.my_door = { new: true, asked: false };
    await note();
    expect(screen.getByRole("heading", { name: "Your account is new" })).toBeInTheDocument();
    h.asked.mockRejectedValueOnce(new Error("no"));
    fireEvent.click(screen.getByRole("button", { name: "Ask for approval" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn’t send that.");
    fireEvent.click(screen.getByRole("button", { name: "Ask for approval" }));
    expect(await screen.findByText("You’ve asked")).toBeInTheDocument(); expect(screen.queryByRole("alert")).toBeNull();
    expect(h.asked).toHaveBeenLastCalledWith("Ada Park", "ada@people.example", "Asked in Settings");
    cleanup(); h.says.my_door = { new: true, asked: true }; await note();
    expect(screen.getByText("You’ve asked")).toBeInTheDocument(); expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("what's closed to a new account", () => {
  const e = { code: "KB068", message: "Connecting other apps opens once we’ve approved your account. You can ask for that in Settings, under Account." };
  it("is said in the database's own words", () => {
    expect([apiKeyMessage(e), webhookErrorText(e), slackAppFailure(e).message, approveFailure(e).message, emailRpcError(e).message]).toEqual(Array(5).fill(e.message));
  });
  it("a file that doesn't fit says so, and any other refusal stays what it was", async () => {
    const no = new Error("new row violates row-level security policy"), other = new Error("The resource already exists");
    expect(await fileError(no)).toBe(no);
    h.says.my_door = { new: true, asked: false };
    expect((await fileError(no) as Error).message).toBe(FILES_FULL);
    expect(await fileError(other)).toBe(other);
  });
});
