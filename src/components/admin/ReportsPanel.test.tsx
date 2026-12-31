/* /admin › Reports (0064): nothing until the update has run; then what's open, what was sent to Kanbo only, and dealing with it. */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  const state = { list: { data: [] as unknown, error: null as { code?: string; message?: string } | null }, done: null as { message: string } | null };
  const calls: unknown[][] = [];
  return { state, calls, client: { rpc: async (fn: string, args?: unknown) => { calls.push([fn, args]); return fn === "admin_reports" ? h.state.list : { data: null, error: h.state.done }; } } };
});
vi.mock("../../lib/supabase", () => ({ supabase: h.client, isSupabaseConfigured: true }));
const told = vi.hoisted(() => vi.fn());
vi.mock("../../lib/monitoring", async (real) => ({ ...(await real<object>()), reportError: told }));

import { ReportsPanel } from "./ReportsPanel";

const ROW = { id: "r1", created_at: "2026-12-31T04:00:00Z", workspace_name: "Northwind Studio", subject_type: "comment", subject_name: "Tom Okoro", subject_email: "tom@acme.example", title: "Order the new sign",
  excerpt: "Nobody asked you.", reason: "rude", note: null, only_kanbo: false, reporter_name: "Ada Park", reporter_email: "ada@acme.example", team_done_at: null, done_at: null };
beforeEach(() => { h.state.list = { data: [], error: null }; h.state.done = null; h.calls.length = 0; told.mockClear(); });
afterEach(() => { cleanup(); window.history.replaceState(null, "", "/"); });
const open = async () => { const r = render(<ReportsPanel />); await act(async () => {}); return r; };

describe("/admin › Reports", () => {
  it("isn't there until 0064 has run, and that's no fault", async () => {
    h.state.list = { data: null, error: { code: "PGRST202", message: "Could not find the function public.admin_reports" } };
    const { container } = await open();
    expect(container).toBeEmptyDOMElement();
    expect(told).not.toHaveBeenCalled();
  });
  it("says so when there's nothing", async () => {
    await open();
    expect(screen.getByRole("heading", { name: "Reports" })).toBeInTheDocument();
    expect(screen.getByText(/Nothing waits for you here/)).toBeInTheDocument();
  });
  it("shows whose it is and who reported it; dealt with, it goes from the open ones and can be opened again", async () => {
    h.state.list = { data: [ROW, { ...ROW, id: "r2", reason: "threat", only_kanbo: true, team_done_at: "2026-12-31T05:00:00Z", subject_type: "person", excerpt: "" }], error: null };
    await open();
    expect(screen.getByText("2 open")).toBeInTheDocument();
    const [first, second] = screen.getAllByRole("listitem");
    expect(first).toHaveTextContent("A comment by Tom Okoro (tom@acme.example)");
    expect(first).toHaveTextContent("In Northwind Studio · Order the new sign");
    expect(first).toHaveTextContent("Reported by Ada Park (ada@acme.example)");
    expect(second).toHaveTextContent("Sent to Kanbo only");
    expect(second).toHaveTextContent("The workspace has dealt with it");
    await act(async () => { fireEvent.click(within(first).getByRole("button", { name: "Mark as dealt with" })); });
    expect(h.calls[1]).toEqual(["admin_report_done", { p_id: "r1", p_done: true }]);
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "All 2" }));
    const again = screen.getAllByRole("listitem")[0]!;
    expect(again).toHaveTextContent("Dealt with by Kanbo");
    await act(async () => { fireEvent.click(within(again).getByRole("button", { name: "Open again" })); });
    expect(h.calls[2]).toEqual(["admin_report_done", { p_id: "r1", p_done: false }]);
    expect(screen.getByText("2 open")).toBeInTheDocument();
  });
  it("one from outside a workspace came to Kanbo only, too", async () => {
    h.state.list = { data: [{ ...ROW, workspace_name: null, subject_type: "ai_answer", subject_name: "" }], error: null };
    await open();
    expect(screen.getByRole("listitem")).toHaveTextContent("Sent to Kanbo only");
  });
  it("stays as it was, and says so, when that didn't work", async () => {
    h.state.list = { data: [ROW], error: null }; h.state.done = { message: "not authorized" };
    await open();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Mark as dealt with" })); });
    expect(screen.getByRole("alert")).toHaveTextContent("That didn't work. Try again in a moment.");
    expect(screen.getByText("1 open")).toBeInTheDocument();
  });
  it("can be tried again when they didn't load", async () => {
    h.state.list = { data: null, error: { message: "Failed to fetch" } };
    await open();
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't load the reports.");
    h.state.list = { data: [ROW], error: null };
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Try again" })); });
    expect(screen.getByText("Nobody asked you.")).toBeInTheDocument();
  });
  it("the email's link brings it into view", async () => {
    window.history.replaceState(null, "", "/admin#reports");
    const seen = vi.fn(), was = window.HTMLElement.prototype.scrollIntoView;
    window.HTMLElement.prototype.scrollIntoView = seen;
    try { h.state.list = { data: [ROW], error: null }; await open(); expect(seen).toHaveBeenCalled(); } finally { window.HTMLElement.prototype.scrollIntoView = was; }
  });
});
