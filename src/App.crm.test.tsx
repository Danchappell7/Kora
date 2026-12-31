/* The way from Kanbo to its CRM, through the whole app: the sidebar's link, G K, and Back into /crm, which is
   Root's to follow (the app must leave that address alone). */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import App from "./App";
import { AuthProvider } from "./auth/AuthProvider";
import { ToastProvider } from "./components/Toast";
import { TASKS, WORKSPACES } from "./data/data";
import { AREA_EVENT } from "./entryChunks";
import { openSample } from "./crm/data/demoInKanbo";
import { takeHanded } from "./lib/crmHandover";
import { noteSampleCrm } from "./lib/crmSample";
import { loadAllChunks } from "./lib/lazyLoad";
import { noteCrmProjects } from "./lib/projectAccess";

beforeAll(loadAllChunks, 60_000);
const boot = async () => {
  render(<ToastProvider><AuthProvider><App /></AuthProvider></ToastProvider>);
  await waitFor(() => expect(screen.getByRole("navigation", { name: "Main" })).toBeInTheDocument());
};
const crossed = vi.fn();
afterEach(() => { window.removeEventListener(AREA_EVENT, crossed); crossed.mockReset(); localStorage.clear(); sessionStorage.clear(); window.history.replaceState(null, "", "/"); });

describe("App · to the CRM", () => {
  it("the sidebar links to it, G K goes there, and the address stays the CRM's", async () => {
    window.history.replaceState(null, "", "/tasks");
    await boot();
    window.addEventListener(AREA_EVENT, crossed);
    expect(within(screen.getByRole("complementary", { name: "Sidebar" })).getByRole("link", { name: "CRM" })).toHaveAttribute("href", "/crm");
    fireEvent.keyDown(document.body, { key: "g" });
    fireEvent.keyDown(document.body, { key: "k" });
    expect(crossed).toHaveBeenCalledTimes(1);
    expect(window.location.pathname).toBe("/crm");
  });

  it("Back into the CRM: the app doesn't answer for it", async () => {
    window.history.replaceState(null, "", "/tasks");
    await boot();
    window.history.replaceState(null, "", "/crm/o/people");
    act(() => { window.dispatchEvent(new PopStateEvent("popstate")); });
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(window.location.pathname).toBe("/crm/o/people");
    // …and nothing of Kanbo's that gets round to going somewhere only now writes its address over the CRM's
    fireEvent.keyDown(document.body, { key: "g" });
    fireEvent.keyDown(document.body, { key: "i" });
    expect(window.location.pathname).toBe("/crm/o/people");
  });

  it("one of the CRM's notifications, clicked while Kanbo is open, goes over to the CRM", async () => {
    const worker = new EventTarget(), before = Object.getOwnPropertyDescriptor(navigator, "serviceWorker");
    Object.defineProperty(navigator, "serviceWorker", { value: worker, configurable: true });
    try {
      window.history.replaceState(null, "", "/tasks");
      await boot();
      window.addEventListener(AREA_EVENT, crossed);
      act(() => { worker.dispatchEvent(Object.assign(new Event("message"), { data: { type: "kanbo:navigate", url: "/crm/tasks?ws=w1" }, ports: [] })); });
      expect(crossed).toHaveBeenCalledTimes(1);
      expect(window.location.pathname + window.location.search).toBe("/crm/tasks?ws=w1");
    } finally {
      if (before) Object.defineProperty(navigator, "serviceWorker", before); else delete (navigator as unknown as Record<string, unknown>).serviceWorker;
    }
  });

  it("Add to CRM on an email goes over with who it's from, and their address isn't in the address bar", async () => {
    window.history.replaceState(null, "", "/mail");
    await boot();
    window.addEventListener(AREA_EVENT, crossed);
    fireEvent.click(await screen.findByText("Kick-off next week"));
    fireEvent.click(await screen.findByRole("button", { name: "Add to CRM" }));
    await waitFor(() => expect(crossed).toHaveBeenCalledTimes(1));
    expect(window.location.pathname + window.location.search).toBe("/crm/o/people?ws=ws-foundrise");
    expect(takeHanded()).toEqual({ name: "Maya Okafor", email: "maya@harbourlane.example" });
  });

  describe("a task from the CRM", () => {
    afterEach(() => { noteSampleCrm(null); noteCrmProjects(new Map()); });
    /** A task made in the CRM about Harbour & Vale, open in Kanbo. */
    const withTask = async (more: object = {}, ws = "ws-foundrise") => {
      const crm = openSample({ quiet: true });
      const { objects, attributes } = crm.bootSync(ws), companies = objects.find((o) => o.slug === "companies")!, name = attributes.find((a) => a.objectId === companies.id && a.slug === "name")!;
      const record = ws === "ws-foundrise" ? crm.recordByName("Harbour & Vale").id : (await crm.saveRecords(companies.id, [{ values: { [name.id]: "Harbour & Vale" } }])).saved[0].id;
      const t = await crm.saveTask({ title: "Prepare the pitch", dueDate: "2030-01-07", recordIds: [record], ...more });
      window.history.replaceState(null, "", `/today?task=${t.id}`);
      await boot();
      return { record, panel: await screen.findByRole("dialog", { name: /Prepare the pitch/ }) };
    };

    it("says who it's about in its panel, and that's the way to the record", async () => {
      const { record, panel } = await withTask();
      window.addEventListener(AREA_EVENT, crossed);
      const link = await within(panel).findByRole("link", { name: "Harbour & Vale" });
      expect(link).toHaveAttribute("href", `/crm/o/companies/${record}?ws=ws-foundrise`);
      fireEvent.click(link);
      expect(crossed).toHaveBeenCalledTimes(1);
      expect(window.location.pathname).toBe(`/crm/o/companies/${record}`);
    });

    it("isn't offered to a guest, who could never see it; one of Kanbo's own is, as ever", async () => {
      // (Rillbrook: Project access is off there, so its guest, Leah, sees everything else)
      const who = async (p: HTMLElement) => {
        fireEvent.click(within(p).getByRole("button", { name: /^Assignee/ }));
        return (await screen.findAllByRole("option")).map((o) => o.textContent ?? "").join();
      };
      const { panel } = await withTask({}, "ws-rillbrook");
      await within(panel).findByRole("link", { name: "Harbour & Vale" });
      expect(await who(panel)).toMatch(/Maya/);
      expect(await who(panel)).not.toMatch(/Leah/);
      cleanup();
      const ours = TASKS.find((t) => t.projectId === "p-onboard" && t.status !== "done")!;
      window.history.replaceState(null, "", `/today?task=${ours.id}`);
      await boot();
      expect(await who(await screen.findByRole("dialog", { name: new RegExp(ours.title) }))).toMatch(/Leah/);
    });

    it("ticked off in Kanbo, a repeating one's next is about the same", async () => {
      const { panel } = await withTask({ recurrence: "weekly" });
      await within(panel).findByRole("link", { name: "Harbour & Vale" });
      fireEvent.click(panel.querySelector(".kglyph")!);
      fireEvent.click(within(screen.getByRole("complementary", { name: "Sidebar" })).getAllByRole("button", { name: /CRM tasks/ })[0]);
      const rows = () => [...document.querySelectorAll<HTMLElement>("[data-row-title]")].filter((r) => r.textContent === "Prepare the pitch");
      await waitFor(() => expect(rows()).toHaveLength(2));
      fireEvent.click(rows().find((r) => !r.closest("[data-done='true']"))!);
      const next = await waitFor(() => { const p = screen.getByRole("dialog", { name: /Prepare the pitch/ }); expect(p.textContent).toContain("14 Jan 2030"); return p; });
      expect(await within(next).findByRole("link", { name: "Harbour & Vale" })).toBeInTheDocument();
    });

    it("the sidebar counts what's waiting in the CRM", async () => {
      await withTask();
      expect(await within(screen.getByRole("complementary", { name: "Sidebar" })).findByRole("link", { name: /^CRM, \d+ unread$/ })).toHaveAttribute("href", "/crm");
    });
  });

  it("the CRM's link to make a workspace opens Kanbo's New workspace window, and goes back once it's made", async () => {
    window.history.replaceState(null, "", "/today?workspace=new");
    await boot();
    const made = await screen.findByRole("dialog", { name: "New workspace" });
    expect(window.location.search).not.toContain("workspace");
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    window.addEventListener(AREA_EVENT, crossed);
    fireEvent.change(within(made).getAllByRole("textbox")[0], { target: { value: "Nia's studio" } });
    fireEvent.click(within(made).getByRole("button", { name: "Next" }));
    fireEvent.click(await screen.findByRole("button", { name: /^Start empty/ }));
    await waitFor(() => expect(crossed).toHaveBeenCalledTimes(1));
    expect(window.location.pathname + window.location.search).toMatch(/^\/crm\?ws=.+/);
  });

  it("the CRM's link to your notification settings opens them over Today, once", async () => {
    window.history.replaceState(null, "", "/today?settings=notifications");
    await boot();
    const settings = await screen.findByRole("dialog", { name: /settings/i });
    expect(within(settings).getByRole("heading", { name: "Notifications" })).toBeInTheDocument();
    expect(window.location.search).not.toContain("settings");
  });

  it("the email about a report opens Settings › Reports in that workspace, whichever one they were in", async () => {
    // (signed in to the demo's first workspace; the report is from another of theirs)
    const other = WORKSPACES.filter((w) => w.id)[1]!;
    window.history.replaceState(null, "", `/today?settings=reports&ws=${other.id}`);
    await boot();
    const settings = await screen.findByRole("dialog", { name: /settings/i });
    expect(within(settings).getByRole("heading", { name: "Reports" })).toBeInTheDocument();
    expect(await within(settings).findByText(new RegExp(`Reports from ${other.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} show here`))).toBeInTheDocument();
    expect(window.location.search).toBe("");
  });
});
