/* Settings › Developers › Webhooks with the CRM's events (0062): offered to a team endpoint where there's a CRM,
   narrowed to some objects and lists, saved through crm_save_webhook, and kept when something else is changed. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const { rpc, from } = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn() }));
vi.mock("../../lib/supabase", () => ({ supabase: { rpc: (...a: unknown[]) => rpc(...a), from: (...a: unknown[]) => from(...a) }, isSupabaseConfigured: true }));

import { WebhooksPanel } from "./WebhooksPanel";
import { hookSummary } from "./webhooksCrm";
import { BASE_WEBHOOK_EVENTS, forgetAcceptedWebhookEvents } from "../../lib/webhooks";

const W = "11111111-0000-4000-8000-000000000001", PEOPLE = "aaaaaaaa-0000-4000-8000-000000000001", DEALS = "aaaaaaaa-0000-4000-8000-000000000002", GONE = "aaaaaaaa-0000-4000-8000-000000000009", LIST = "bbbbbbbb-0000-4000-8000-000000000001";
const ws = [{ id: W, name: "Foundrise", role: "admin" as const }];
const row = (over: Record<string, unknown> = {}) => ({ id: "wh-1", workspace_id: W, created_by: "me", url: "https://hooks.example.com/old", events: ["record.created", "task.created"], active: true, failure_count: 0,
  created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z", can_manage: true, ...over });
function database(o: { hooks?: unknown[]; filters?: unknown[] | null; deliveries?: unknown[]; refuse?: string } = {}) {
  rpc.mockImplementation(async (fn: string, args: Record<string, unknown>) => {
    if (fn === "webhook_event_names") return { data: [...BASE_WEBHOOK_EVENTS, "record.created"], error: null };
    if (fn === "list_webhooks") return { data: args.p_workspace ? o.hooks ?? [] : [], error: null };
    if (fn === "list_webhook_deliveries") return { data: o.deliveries ?? [], error: null };
    if (fn === "crm_webhook_filters_of") return o.filters === null ? { data: null, error: { code: "PGRST202", message: "Could not find the function" } } : { data: o.filters ?? [], error: null };
    if (fn === "crm_save_webhook") {
      if (o.refuse) return { data: null, error: { code: "P0001", message: o.refuse } };
      const p = args.p_webhook as Record<string, unknown>;
      return { data: row({ ...(p.id ? {} : { id: "wh-new", secret: "whsec_" + "a".repeat(43) }), ...(p.events ? { events: p.events } : {}), ...(p.active === undefined ? {} : { active: p.active }), object_ids: p.objectIds ?? [], list_ids: p.listIds ?? [] }), error: null };
    }
    return { data: null, error: null };
  });
  const rows: Record<string, unknown[]> = { crm_objects: [{ id: PEOPLE, plural: "People", enabled: true }, { id: DEALS, plural: "Deals", enabled: true }, { id: "x", plural: "Switched off", enabled: false }], crm_lists: [{ id: LIST, name: "Pipeline" }] };
  from.mockImplementation((t: string) => { const q: Record<string, unknown> = {}; for (const k of ["select", "eq", "order"]) q[k] = () => q; q.limit = async () => ({ data: rows[t], error: null }); return q; });
}
const calls = (fn: string) => rpc.mock.calls.filter((c) => c[0] === fn).map((c) => c[1] as Record<string, unknown>);
beforeEach(() => { rpc.mockReset(); from.mockReset(); forgetAcceptedWebhookEvents(); });

describe("the CRM's events", () => {
  it("are offered to a team endpoint and saved with what they're narrowed to", async () => {
    database();
    render(<WebhooksPanel workspaces={ws} currentWorkspaceId={W} />);
    fireEvent.click(await screen.findByRole("button", { name: /Add endpoint/ }));
    fireEvent.change(screen.getByLabelText("Endpoint URL"), { target: { value: "https://hooks.example.com/crm" } });
    const form = screen.getByRole("form", { name: "Add a webhook endpoint" }), crm = within(form).getByRole("group", { name: "CRM events" });
    // nothing to narrow until one of them is chosen
    expect(within(crm).queryByRole("combobox")).toBeNull();
    fireEvent.click(within(form).getByRole("button", { name: "Choose all" }));
    expect(within(crm).getByRole("checkbox", { name: /Record created/ })).not.toBeChecked();
    fireEvent.click(within(form).getByRole("button", { name: "Clear all" }));
    fireEvent.click(within(crm).getByRole("checkbox", { name: /Record created/ }));
    fireEvent.click(within(crm).getByRole("checkbox", { name: /Added to a list/ }));
    fireEvent.change(within(crm).getByRole("combobox", { name: "Records and notes from" }), { target: { value: "some" } });
    expect(within(crm).queryByText("Switched off")).toBeNull();
    // "only some" with none ticked would mean every one: say so instead
    fireEvent.click(within(form).getByRole("button", { name: /Add endpoint/ }));
    expect(await within(crm).findByText(/Choose at least one object/)).toBeInTheDocument();
    expect(calls("crm_save_webhook")).toHaveLength(0);
    fireEvent.click(within(crm).getByRole("checkbox", { name: "Deals" }));
    fireEvent.click(within(form).getByRole("button", { name: /Add endpoint/ }));
    await waitFor(() => expect(calls("crm_save_webhook")).toHaveLength(1));
    expect(calls("crm_save_webhook")[0]).toEqual({ p_ws: W, p_webhook: { url: "https://hooks.example.com/crm", events: ["record.created", "entry.added"], description: null, objectIds: [DEALS], listIds: [] } });
    expect(calls("create_webhook")).toHaveLength(0);
    expect(await screen.findByText(/Endpoint added/)).toBeInTheDocument();
    expect(screen.getByText(/Record created, Added to a list, from 1 object/)).toBeInTheDocument();
  });

  it("switching one off and editing it keep them, and a filter on something that's gone stays", async () => {
    database({ hooks: [row()], filters: [{ webhook_id: "wh-1", object_ids: [GONE], list_ids: [] }], deliveries: [
      { id: "d1", webhook_id: "wh-1", outbox_id: 3, event: "record.created", state: "failed", attempt: 1, error: "not sent: no longer visible", created_at: "2026-12-02T00:00:00Z", updated_at: "2026-12-02T00:00:00Z" }] });
    render(<WebhooksPanel workspaces={ws} currentWorkspaceId={W} />);
    expect(await screen.findByText(/Task created, Record created, from 1 object/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("switch"));
    await waitFor(() => expect(calls("crm_save_webhook")).toHaveLength(1));
    expect(calls("crm_save_webhook")[0]).toEqual({ p_ws: W, p_webhook: { id: "wh-1", active: false } });
    expect(calls("update_webhook")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: /Show details/ }));
    expect(await screen.findByText("not sent: no longer visible")).toBeInTheDocument();
  });

  it("editing shows what it's narrowed to, even what can't be opened any more", async () => {
    database({ hooks: [row()], filters: [{ webhook_id: "wh-1", object_ids: [GONE], list_ids: [] }] });
    render(<WebhooksPanel workspaces={ws} currentWorkspaceId={W} />);
    fireEvent.click(await screen.findByRole("button", { name: /Show details/ }));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByRole("checkbox", { name: /An object that has gone/ })).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(calls("crm_save_webhook")).toHaveLength(1));
    expect((calls("crm_save_webhook")[0].p_webhook as { objectIds: string[] }).objectIds).toEqual([GONE]);
  });

  it("the CRM's refusals read as they're written", async () => {
    database({ refuse: "CRM_NOT_FOUND One of those objects isn’t here any more." });
    render(<WebhooksPanel workspaces={ws} currentWorkspaceId={W} />);
    fireEvent.click(await screen.findByRole("button", { name: /Add endpoint/ }));
    fireEvent.change(screen.getByLabelText("Endpoint URL"), { target: { value: "https://hooks.example.com/crm" } });
    fireEvent.click(screen.getByRole("checkbox", { name: /Record created/ }));
    fireEvent.click(within(screen.getByRole("form")).getByRole("button", { name: /Add endpoint/ }));
    expect(await screen.findByText("One of those objects isn’t here any more.")).toBeInTheDocument();
  });

  it("the log of somebody else's is only for whoever manages it; one without the CRM's events shows its log as before", async () => {
    database({ hooks: [row({ can_manage: false, created_by_name: "Sam" }), row({ id: "wh-2", can_manage: false, url: "https://other.example.com/…x2kd", events: ["task.created"] })] });
    render(<WebhooksPanel workspaces={ws} currentWorkspaceId={W} />);
    const open = await screen.findAllByRole("button", { name: /Show details/ });
    fireEvent.click(open[0]);
    expect(await screen.findByText(/only the people who can change it see what it was sent/)).toBeInTheDocument();
    expect(calls("list_webhook_deliveries")).toHaveLength(0);
    fireEvent.click(open[1]);
    expect(await screen.findByText("Nothing sent yet.")).toBeInTheDocument();
    expect(calls("list_webhook_deliveries").map((c) => c.p_id)).toEqual(["wh-2"]);
  });
  it("aren't there before 0062, nor for Personal", async () => {
    database({ filters: null });
    const { unmount } = render(<WebhooksPanel workspaces={ws} currentWorkspaceId={W} />);
    fireEvent.click(await screen.findByRole("button", { name: /Add endpoint/ }));
    expect(screen.queryByRole("group", { name: "CRM events" })).toBeNull();
    expect(from).not.toHaveBeenCalled();
    unmount(); database();
    render(<WebhooksPanel workspaces={ws} currentWorkspaceId={null} />);
    fireEvent.click(await screen.findByRole("button", { name: /Add endpoint/ }));
    expect(screen.queryByRole("group", { name: "CRM events" })).toBeNull();
  });

  it("the summary counts Kanbo's and the CRM's apart", () => {
    const all = ["record.created", "record.updated", "record.deleted", "entry.added", "entry.updated", "entry.removed", "note.created"] as const;
    expect(hookSummary({ events: [...BASE_WEBHOOK_EVENTS, ...all], objectIds: [], listIds: [] }, false, BASE_WEBHOOK_EVENTS)).toBe("All events, all CRM events");
    expect(hookSummary({ events: [...all], objectIds: ["a", "b"], listIds: ["c"] }, false, BASE_WEBHOOK_EVENTS)).toBe("All CRM events, from 2 objects and 1 list");
    expect(hookSummary({ events: ["task.created", ...all.slice(0, 3)], objectIds: [], listIds: ["c"] }, false, BASE_WEBHOOK_EVENTS)).toBe("Task created, 3 CRM events");
  });
});
