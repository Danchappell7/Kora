/* The second look at notes, tasks, calls and meetings: what was found wrong, kept right. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { currentRoute, go } from "../../router";
import { OverlaysProvider } from "../../shell/overlays";
import { CallsPage } from "./CallsPage";
import { LogCall } from "./LogCall";
import { MeetingSheet } from "./MeetingSheet";
import { useNewest } from "./newest";
import { NewTask } from "./NewTask";
import { NotesPage } from "./NotesPage";
import { TasksPage } from "./TasksPage";

vi.mock("../../../entryChunks", async (real) => ({ ...(await real<object>()), switchArea: vi.fn() }));

let crm: TestCrm;
const put = (ui: ReactNode) => { const W = crm.Wrapper; return render(<W><OverlaysProvider idle={false}>{ui}</OverlaysProvider></W>); };
const wide = (px: number) => vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ width: px, height: 800, top: 0, left: 0, right: px, bottom: 800, x: 0, y: 0, toJSON: () => ({}) } as DOMRect);
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); window.HTMLElement.prototype.scrollIntoView = vi.fn(); crm = makeTestCrm(); });
afterEach(() => { window.history.replaceState({}, "", "/"); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("the one a list opens by itself", () => {
  type X = { id: string; at: string; by?: string };
  const run = (list: X[] | undefined, on = true) => renderHook((p: { list?: X[]; on: boolean }) => useNewest(p.list, (x) => x.at, (x) => x.by === "me", p.on), { initialProps: { list, on } });

  it("is the newest, not the first", () => { expect(run([{ id: "pinned", at: "1" }, { id: "new", at: "3" }, { id: "b", at: "2" }]).result.current?.id).toBe("new"); });
  it("stays put when a colleague saves another, and moves when it's gone", () => {
    const h = run([{ id: "a", at: "2" }]);
    h.rerender({ list: [{ id: "a", at: "2" }, { id: "b", at: "3" }], on: true });
    expect(h.result.current?.id).toBe("a");
    h.rerender({ list: [{ id: "b", at: "3" }], on: true });
    expect(h.result.current?.id).toBe("b");
  });
  it("gives way to one you've just added", () => {
    const h = run([{ id: "a", at: "2" }]);
    h.rerender({ list: [{ id: "a", at: "2" }, { id: "b", at: "3", by: "me" }], on: true });
    expect(h.result.current?.id).toBe("b");
  });
  it("is nothing for an empty list, one that's loading, or where there's no room", () => {
    expect(run([]).result.current).toBeUndefined(); expect(run(undefined).result.current).toBeUndefined(); expect(run([{ id: "a", at: "1" }], false).result.current).toBeUndefined();
  });

  it("opens the newest note and the newest call on a wide screen, and leaves the address and the keyboard alone", async () => {
    wide(1200);
    const newest = [...(await crm.backend.notes({}))].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
    go({ page: "notes" }, { replace: true });
    const a = put(<NotesPage route={{ page: "notes" }} />);
    await waitFor(() => expect(screen.getByDisplayValue(newest.title)).toBeTruthy());
    expect(currentRoute()).toEqual({ page: "notes" });
    expect(document.activeElement).toBe(document.body);
    a.unmount();
    const call = [...(await crm.backend.calls({}))].sort((x, y) => y.at.localeCompare(x.at))[0];
    go({ page: "calls" }, { replace: true });
    put(<CallsPage route={{ page: "calls" }} />);
    await waitFor(() => expect(document.querySelector("[aria-current]")?.textContent).toContain(call.title));
    expect(currentRoute()).toEqual({ page: "calls" });
    expect(document.activeElement).toBe(document.body);
  });
});

describe("tasks", () => {
  it("says the whole team can read one about a record that isn't open to them", async () => {
    const deal = crm.record("New homes launch campaign");
    crm.object("deals").access = { workspace: 0, members: {} };
    const a = put(<NewTask recordIds={[deal.id]} onClose={() => {}} />);
    expect(await screen.findByText("Everyone on the team can read this task.")).toBeTruthy();
    a.unmount();
    put(<NewTask recordIds={[crm.record("Castleford Homes").id]} onClose={() => {}} />);
    await screen.findByRole("dialog");
    expect(screen.queryByText("Everyone on the team can read this task.")).toBeNull();
  });

  it("says where one went that isn't on this list", async () => {
    put(<TasksPage route={{ page: "tasks" }} />);
    const box = await screen.findByRole("combobox", { name: "Add a task" }), who = crm.backend.bootSync(crm.workspaceId).members.find((m) => m.id !== crm.backend.bootSync(crm.workspaceId).me.id && m.role !== "guest")!;
    fireEvent.change(box, { target: { value: `Ring the printer @${who.name.split(" ")[0]}` } });
    fireEvent.keyDown(box, { key: "Escape" });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(await screen.findByText(`Task added for ${who.name}`)).toBeTruthy();
  });

  it("shows one record and how many more on a phone", async () => {
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: /max-width: (799|1024)px/.test(q), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
    localStorage.setItem("kanbo-crm-tasks-page", JSON.stringify({ who: "all", by: "due" }));
    await crm.backend.saveTask({ title: "About both", recordIds: [crm.record("Castleford Homes").id, crm.record("New homes launch campaign").id] });
    put(<TasksPage route={{ page: "tasks" }} />);
    const row = (await screen.findByText("About both")).closest("li")!;
    expect(within(row).getByText("+1")).toBeTruthy();
  });
});

describe("logging something", () => {
  it("doesn't throw away a title that was typed", async () => {
    const close = vi.fn();
    put(<LogCall recordIds={[]} onClose={close} />);
    fireEvent.change(await screen.findByRole("textbox", { name: "What was it about?" }), { target: { value: "Half written" } });
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await new Promise((r) => setTimeout(r, 50));
    expect(close).not.toHaveBeenCalled();
  });

  it("changes which teammates were there, and leaves them alone otherwise", async () => {
    const r = crm.record("Castleford Homes"), boot = crm.backend.bootSync(crm.workspaceId), [a, b] = boot.members.filter((m) => m.role !== "guest");
    const i = await crm.backend.logActivity({ kind: "meeting", title: "Coffee", at: new Date(Date.now() - 3600000).toISOString(), body: "", outcome: null, recordIds: [r.id], participantIds: [a.id] });
    const save = vi.spyOn(crm.backend, "updateActivity");
    const one = put(<LogCall recordIds={[r.id]} kind="meeting" edit={i} onClose={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: /^Save/ }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0][1]).not.toHaveProperty("participantIds");
    one.unmount();
    put(<LogCall recordIds={[r.id]} kind="meeting" edit={i} onClose={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Add a teammate" }));
    fireEvent.click(await screen.findByRole("option", { name: new RegExp(b.name) }));
    fireEvent.click(screen.getByRole("button", { name: /^Save/ }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(save.mock.calls[1][1]).toHaveProperty("participantIds", [a.id, b.id]);
  });

  it("says who was there as soon as it has begun", async () => {
    const r = crm.record("Castleford Homes"), at = new Date(Date.now() - 60000).toISOString(), endsAt = new Date(Date.now() + 1800000).toISOString();
    const i = await crm.backend.logActivity({ kind: "meeting", title: "Coffee", at, endsAt, body: "", outcome: null, recordIds: [r.id] });
    put(<MeetingSheet id={i.id} onClose={() => {}} />);
    await screen.findByRole("dialog", { name: "Coffee" });
    expect(screen.queryByText("Who's coming")).toBeNull();
  });
});
