/* /admin › New people (0068): nothing until the update has run; the switch, which waits for the server's code; the day's
   number and the brake; and who came by themselves, approved or suspended from here. */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  const state = { door: null as Record<string, unknown> | null, error: null as { code?: string; message?: string } | null, ping: { door: 1 } as unknown }, calls: unknown[][] = [];
  const client = {
    rpc: async (fn: string, args?: { p_open: boolean | null; p_limit: number | null }) => {
      calls.push(args ? [fn, args] : [fn]);
      if (state.error) return { data: null, error: state.error };
      if (fn === "admin_door_set" && state.door) state.door = { ...state.door, ...(args!.p_open === null ? {} : { open: args!.p_open }), ...(args!.p_limit === null ? {} : { limit: args!.p_limit }) };
      return { data: state.door, error: null };
    },
    functions: { invoke: async (fn: string, o: { body: unknown }) => { calls.push([fn, o.body]); return state.ping instanceof Error ? { data: null, error: state.ping } : { data: state.ping, error: null }; } },
  };
  const store = { adminSetApproved: vi.fn(async () => {}), adminSetSuspended: vi.fn(async () => {}), adminLog: vi.fn(async () => {}), listAccessRequests: vi.fn(async () => [] as unknown[]), approveAccessRequest: vi.fn(async () => true) };
  return { state, calls, client, store };
});
vi.mock("../../lib/supabase", () => ({ supabase: h.client, isSupabaseConfigured: true }));
vi.mock("../../data/store", () => ({ store: h.store }));
const told = vi.hoisted(() => vi.fn());
vi.mock("../../lib/monitoring", async (real) => ({ ...(await real<object>()), reportError: told }));

import { NewPeoplePanel } from "./NewPeoplePanel";

const ADA = { id: "a", name: "Ada Park", email: "ada@people.example", came_at: "2027-01-01T10:00:00Z", how: "self", via: null, asked: true };
const GUS = { id: "g", name: "", email: "gus@people.example", came_at: "2027-01-01T11:00:00Z", how: "invited", via: "ada@people.example", asked: false };
const DOOR = { open: false, limit: 100, full: false, today: 0, waiting: 2, total: 0, people: [] };
beforeEach(() => { h.state.door = { ...DOOR }; h.state.error = null; h.state.ping = { door: 1 }; h.calls.length = 0; told.mockClear(); changed.mockClear(); Object.values(h.store).forEach((f) => f.mockClear()); });
afterEach(cleanup);
const changed = vi.fn();
/** What supabase-js gives back when a function answers with an error, or doesn't answer. */
const failed = (name: string, status?: number) => Object.assign(new Error("Edge Function"), { name, context: status ? new Response("{}", { status }) : new TypeError("Failed to fetch") });
const open = async () => { const r = render(<NewPeoplePanel onChanged={changed} />); await act(async () => {}); return r; };
const press = (name: string | RegExp, at: HTMLElement = document.body) => act(async () => { fireEvent.click(within(at).getByRole("button", { name })); });

describe("/admin › New people", () => {
  it("isn't there until 0068 has run, and that's no fault; any other trouble says so", async () => {
    h.state.error = { code: "PGRST202", message: "Could not find the function public.admin_door" };
    expect((await open()).container).toBeEmptyDOMElement(); expect(told).not.toHaveBeenCalled(); cleanup();
    h.state.error = { code: "57014" }; await open();
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn’t load this."); expect(told).toHaveBeenCalled();
    h.state.error = null; await press("Try again");
    expect(screen.getByText(/2 people are waiting now/)).toBeInTheDocument();
  });

  it("can be turned off when it can't be read at all, and shows the switch when only the list can't", async () => {
    h.state.error = { code: "57014" }; await open();
    h.state.error = null; h.state.door = { ...DOOR, open: true };
    await press("Make new people wait for me");
    expect(h.calls[h.calls.length - 1]).toEqual(["admin_door_set", { p_open: false, p_limit: null }]);
    expect(screen.getByRole("button", { name: "I approve each one" })).toHaveAttribute("aria-pressed", "true"); cleanup();
    h.state.door = { ...DOOR, open: true, waiting: 0, no_list: true }; await open();
    expect(screen.getByRole("alert")).toHaveTextContent("The list of who came couldn’t be read, so nobody is shown here. The switch above works.");
    await press("I approve each one");
    expect(h.calls[h.calls.length - 1]).toEqual(["admin_door_set", { p_open: false, p_limit: null }]);
    expect(screen.getByText(/Whoever is in stays in/)).toBeInTheDocument();
    h.state.door = { ...DOOR }; await press("Try again");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says that approving somebody approves whoever they invited, with the number", async () => {
    h.state.door = { ...DOOR, open: true, total: 2, people: [{ ...ADA, asked: false, brought: 3 }, { ...GUS, brought: 1 }, { ...GUS, id: "n", email: "nia@people.example", brought: 0 }] }; await open();
    const [ada, gus, nia] = screen.getAllByRole("listitem");
    expect(ada).toHaveTextContent("Approving them also approves the 3 people they invited."); expect(gus).toHaveTextContent("Approving them also approves the person they invited.");
    expect(nia).not.toHaveTextContent("also approves");
    await press("Approve ada@people.example");
    expect(screen.getByText("ada@people.example is approved, and so are the 3 people they invited. Nothing is closed to them any more.")).toBeInTheDocument();
  });

  it("turns the door on once the server's code knows about it, and off again", async () => {
    await open();
    expect(screen.getByRole("button", { name: "I approve each one" })).toHaveAttribute("aria-pressed", "true");
    // (the code from before 0068 takes the question for an invitation without a number: 400)
    for (const old of [failed("FunctionsHttpError", 400), { ok: true }]) {
      h.state.ping = old; await press("Start straight away");
      expect(screen.getByRole("alert")).toHaveTextContent("Renew the server’s functions first");
      expect(h.calls.some((c) => c[0] === "admin_door_set")).toBe(false);
    }
    h.state.ping = { door: 1 }; await press("Start straight away");
    expect(h.calls[h.calls.length - 1]).toEqual(["admin_door_set", { p_open: true, p_limit: null }]);
    expect(screen.getByRole("button", { name: "Start straight away" })).toHaveAttribute("aria-pressed", "true"); expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText(/2 people who waited from before come in/)).toHaveTextContent("Anybody who had an account before the invitation, or whom you’ve approved, is asked before they join; an account made after it joins by itself.");
    h.state.ping = failed("FunctionsFetchError"); await press("I approve each one");      // (off never waits for anything)
    expect(h.calls[h.calls.length - 1]).toEqual(["admin_door_set", { p_open: false, p_limit: null }]);
    expect(screen.getByText(/Whoever is in stays in/)).toBeInTheDocument();
  });

  it("when the server's code can't be asked, it says so and to try again, and never to renew it; nothing is turned on", async () => {
    await open();
    for (const none of [failed("FunctionsFetchError"), failed("FunctionsRelayError", 500), ...[401, 404, 500, 503, 546].map((n) => failed("FunctionsHttpError", n))]) {
      h.state.ping = none; await press("Start straight away");
      expect(screen.getByRole("alert")).toHaveTextContent("Couldn’t reach Kanbo’s server to check that it’s ready, so nothing has changed. Try again in a moment.");
      expect(h.calls.some((c) => c[0] === "admin_door_set")).toBe(false);
    }
    h.state.ping = { door: 1 }; await press("Start straight away");
    expect(screen.queryByRole("alert")).toBeNull(); expect(screen.getByText("New people start straight away.")).toBeInTheDocument();
  });

  it("the day's number, and the brake when it's reached", async () => {
    h.state.door = { ...DOOR, open: true, full: true, today: 100, waiting: 0 }; await open();
    expect(screen.getByText(/100 new accounts today, as many as you allow\. Until midnight/)).toBeInTheDocument();
    const field = screen.getByLabelText("New accounts a day, at most"), save = screen.getByRole("button", { name: "Save" });
    expect(save).toBeDisabled();
    for (const bad of ["0", "10001", "2.5", ""]) { fireEvent.change(field, { target: { value: bad } }); expect(save).toBeDisabled(); expect(field).toHaveAccessibleDescription("Choose a number between 1 and 10,000"); }
    fireEvent.change(field, { target: { value: "250" } }); await press("Save");
    expect(h.calls[h.calls.length - 1]).toEqual(["admin_door_set", { p_open: null, p_limit: 250 }]); expect(screen.getByText("At most 250 a day now.")).toBeInTheDocument();
  });

  it("lists who came by themselves; approving answers a request that waits, suspending says where to undo it", async () => {
    h.state.door = { ...DOOR, open: true, total: 2, people: [ADA, GUS] };
    h.store.listAccessRequests.mockResolvedValue([{ id: "old", email: ADA.email, status: "declined" }, { id: "r9", email: "Ada@people.example", status: "pending" }]);
    await open();
    const [ada, gus] = screen.getAllByRole("listitem");
    expect(ada).toHaveTextContent("Ada Park"); expect(ada).toHaveTextContent("Came by themselves"); expect(ada).toHaveTextContent("Asked for approval");
    expect(gus).toHaveTextContent("Invited by ada@people.example, who isn’t approved either");
    await press("Approve ada@people.example");
    expect(h.store.approveAccessRequest).toHaveBeenCalledWith("r9"); expect(h.store.adminSetApproved).not.toHaveBeenCalled();
    expect(screen.getByText(/We’ve written to them/)).toBeInTheDocument();
    await press("Approve gus@people.example");
    expect(h.store.adminSetApproved).toHaveBeenCalledWith("g", true); expect(h.store.adminLog).toHaveBeenCalledWith("approve", GUS.email, "Approved access");
    await press("Suspend gus@people.example");
    expect(h.store.adminSetSuspended).toHaveBeenCalledWith("g", true); expect(screen.getByText(/You can undo that under Accounts/)).toBeInTheDocument();
    expect(changed).toHaveBeenCalledTimes(3);
    h.store.adminSetSuspended.mockRejectedValueOnce(new Error("no")); await press("Suspend gus@people.example");
    expect(screen.getByRole("alert")).toHaveTextContent("That didn’t work.");
  });
});
