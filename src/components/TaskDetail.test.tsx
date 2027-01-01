import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { useState } from "react";
import { render, screen, fireEvent, act, within, waitFor } from "@testing-library/react";
import { TaskDetail, type TaskDetailProps } from "./TaskDetail";
import { ToastProvider } from "./Toast";
import { store } from "../data/store";
import { offlineQueue } from "../lib/offlineQueue";
import { shortDay, dayLabel } from "./taskDetailHelpers";
import { dayOffset } from "../data/data";
import type { Task, WorkspaceMember, Activity, Comment } from "../data/types";

const mk = (over: Partial<Task> = {}): Task => ({
  id: "t1", title: "Write brief", description: "Old text", status: "todo", priority: "medium", projectId: "p1", assigneeId: "u1",
  tags: [], dependencies: [], subtasks: [], focusMin: 25, comments: 0, aiScore: 0, workspaceId: "w1", ...over,
});
const member = (userId: string, name: string): WorkspaceMember => ({ id: "wm-" + userId, workspaceId: "w1", userId, email: userId + "@example.com", name, role: "member", status: "active" });

async function setup(over: Partial<TaskDetailProps> = {}, opts: { toasts?: boolean } = {}) {
  const props: TaskDetailProps = {
    taskId: "t1", tasks: [mk()], tags: {}, activity: [], members: [member("u1", "Me"), member("u2", "Maya Lin"), member("u3", "Mark Ode")],
    currentUserId: "u1",
    onClose: vi.fn(), onToggle: vi.fn(), onPatch: vi.fn(), onDelete: vi.fn(), onToggleSubtask: vi.fn(), onAddSubtask: vi.fn(),
    onCreateTag: vi.fn(), onDeleteTag: vi.fn(), onAddComment: vi.fn(async () => null), onFocus: vi.fn(),
    ...over,
  };
  const ui = () => opts.toasts ? <ToastProvider><TaskDetail {...props} /></ToastProvider> : <TaskDetail {...props} />;
  const r = render(ui());
  await act(async () => {});   // let the demo-mode comment / file / history loads settle
  const rerenderWith = async (p: Partial<TaskDetailProps>) => { Object.assign(props, p); r.rerender(ui()); await act(async () => {}); };
  return { ...r, props, rerenderWith };
}
const titleBox = () => screen.getByLabelText("Task title") as HTMLTextAreaElement;
/** the header's ⋯ menu (Duplicate, Archive, Delete…) */
const openActions = () => fireEvent.click(screen.getByRole("button", { name: "More actions" }));
/** "+ n more fields" (empty optional fields fold away) */
const showMoreFields = () => fireEvent.click(screen.getByRole("button", { name: /more fields?$/i }));
const send = (box: HTMLElement) => fireEvent.keyDown(box, { key: "Enter", metaKey: true });
const nextFrame = () => act(async () => { await new Promise((r) => setTimeout(r, 200)); });

beforeEach(() => { sessionStorage.clear(); });
// restore only our confirm spies (restoreAllMocks would also wipe the global matchMedia mock)
afterEach(() => { if (vi.isMockFunction(window.confirm)) vi.mocked(window.confirm).mockRestore(); });

describe("TaskDetail — Escape", () => {
  it("Escape in the title finishes editing and saves; it doesn't close the panel", async () => {
    const { props } = await setup();
    act(() => titleBox().focus());
    fireEvent.change(titleBox(), { target: { value: "Write the client brief" } });
    fireEvent.keyDown(titleBox(), { key: "Escape" });
    expect(props.onClose).not.toHaveBeenCalled();
    expect(props.onPatch).toHaveBeenCalledWith("t1", { title: "Write the client brief" });
    expect(document.activeElement).toBe(screen.getByRole("dialog"));
    // a second Escape (focus now on the panel) closes it
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(props.onClose).toHaveBeenCalled();
  });

  it("Escape in the @mention menu only closes the menu and keeps the typed comment", async () => {
    const { props } = await setup();
    const box = screen.getByLabelText("Add a comment") as HTMLTextAreaElement;
    act(() => box.focus());
    fireEvent.change(box, { target: { value: "Thoughts @Ma", selectionStart: 12 } });
    expect(screen.getByRole("listbox", { name: "Teammates to mention" })).toBeInTheDocument();
    fireEvent.keyDown(box, { key: "Escape" });
    expect(screen.queryByRole("listbox", { name: "Teammates to mention" })).toBeNull();
    expect(props.onClose).not.toHaveBeenCalled();
    expect(box.value).toBe("Thoughts @Ma");
  });

  it("arrow keys choose which teammate to mention, and the pick is sent by id", async () => {
    const onAddComment = vi.fn(async () => null);
    await setup({ onAddComment });
    const box = screen.getByLabelText("Add a comment") as HTMLTextAreaElement;
    act(() => box.focus());
    fireEvent.change(box, { target: { value: "@ma", selectionStart: 3 } });
    fireEvent.keyDown(box, { key: "ArrowDown" });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(box.value).toBe("@Mark Ode ");
    fireEvent.change(box, { target: { value: "@Mark Ode can you look?" } });
    fireEvent.keyDown(box, { key: "Enter" });                  // Enter alone is a new line
    expect(onAddComment).not.toHaveBeenCalled();
    await act(async () => { send(box); });                    // ⌘↵ sends
    expect(onAddComment).toHaveBeenCalledWith("t1", "@Mark Ode can you look?", ["u3"], undefined);
  });
});

describe("TaskDetail — Escape after editing", () => {
  it("Escape in the description hands focus to its Edit button", async () => {
    await setup();
    fireEvent.click(screen.getByRole("button", { name: "Edit description" }));
    const desc = screen.getByLabelText("Description") as HTMLTextAreaElement;
    act(() => desc.focus());
    fireEvent.keyDown(desc, { key: "Escape" });
    await nextFrame();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Edit description" }));
  });

  it("a reply you're editing stays when its comment is deleted, and Escape still gives up the edit first, then closes", async () => {
    let n = 0;
    const onAddComment = vi.fn(async (taskId: string, body: string, _m?: string[], parentId?: string) => ({
      id: "c" + (++n), taskId, authorId: "u1", authorName: "Me", body, createdAt: new Date().toISOString(), parentId,
    }));
    const { props } = await setup({ onAddComment });
    const box = screen.getByLabelText("Add a comment") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "Parent" } });
    await act(async () => { send(box); });
    fireEvent.click(screen.getByRole("button", { name: "Reply to Me" }));
    fireEvent.change(box, { target: { value: "Child" } });
    await act(async () => { send(box); });
    fireEvent.click(screen.getAllByRole("button", { name: "Edit" })[1]);      // edit the reply
    vi.spyOn(window, "confirm").mockReturnValue(true);
    fireEvent.click(screen.getAllByRole("button", { name: "Delete" })[0]);    // delete its parent (the reply stays, a comment of its own: 0040)
    expect(screen.queryByText("Parent")).toBeNull();
    const edit = screen.getByLabelText("Edit comment") as HTMLTextAreaElement;
    expect(edit.value).toBe("Child");
    fireEvent.keyDown(edit, { key: "Escape" });
    expect(props.onClose).not.toHaveBeenCalled();
    expect(screen.queryByLabelText("Edit comment")).toBeNull();
    expect(screen.getByText("Child")).toBeInTheDocument();
    const close = screen.getByRole("button", { name: "Close task" });
    act(() => close.focus());
    fireEvent.keyDown(close, { key: "Escape" });
    expect(props.onClose).toHaveBeenCalled();
  });
});

describe("TaskDetail — edit buffers", () => {
  it("shows a teammate's new title/description live and a click in and out doesn't write the old text back", async () => {
    const { props, rerenderWith } = await setup();
    await rerenderWith({ tasks: [mk({ title: "Renamed by Bob", description: "Bob's new text" })] });
    expect(titleBox().value).toBe("Renamed by Bob");
    expect(screen.getByText("Bob's new text")).toBeInTheDocument();
    act(() => titleBox().focus());
    act(() => titleBox().blur());
    fireEvent.click(screen.getByRole("button", { name: "Edit description" }));
    const desc = screen.getByLabelText("Description") as HTMLTextAreaElement;
    expect(desc.value).toBe("Bob's new text");
    act(() => desc.blur());
    expect(props.onPatch).not.toHaveBeenCalled();
  });

  it("asks before overwriting a change made underneath you, and keeps theirs on Cancel", async () => {
    const { props, rerenderWith } = await setup();
    act(() => titleBox().focus());
    fireEvent.change(titleBox(), { target: { value: "Mine" } });
    await rerenderWith({ tasks: [mk({ title: "Theirs" })] });
    expect(titleBox().value).toBe("Mine");                    // your typing isn't clobbered
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    act(() => titleBox().blur());
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("Someone else changed this"));
    expect(props.onPatch).not.toHaveBeenCalled();
    expect(titleBox().value).toBe("Theirs");
  });

  it("overwrites when you confirm", async () => {
    const { props, rerenderWith } = await setup();
    act(() => titleBox().focus());
    fireEvent.change(titleBox(), { target: { value: "Mine" } });
    await rerenderWith({ tasks: [mk({ title: "Theirs" })] });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    act(() => titleBox().blur());
    expect(props.onPatch).toHaveBeenCalledWith("t1", { title: "Mine" });
  });

  it("saves an in-progress title and description when the panel closes", async () => {
    const { props, unmount } = await setup();
    fireEvent.click(screen.getByRole("button", { name: "Edit description" }));
    const desc = screen.getByLabelText("Description") as HTMLTextAreaElement;
    fireEvent.change(desc, { target: { value: "New brief" } });
    act(() => titleBox().focus());
    fireEvent.change(titleBox(), { target: { value: "Unsaved title" } });
    (props.onPatch as ReturnType<typeof vi.fn>).mockClear();
    unmount();
    expect(props.onPatch).toHaveBeenCalledWith("t1", { title: "Unsaved title" });
    expect(props.onPatch).toHaveBeenCalledTimes(1);           // the description saved on blur, once
  });

  it("keeps their version on Cancel and offers yours back", async () => {
    const { props, rerenderWith } = await setup({}, { toasts: true });
    act(() => titleBox().focus());
    fireEvent.change(titleBox(), { target: { value: "Mine" } });
    await rerenderWith({ tasks: [mk({ title: "Theirs" })] });
    vi.spyOn(window, "confirm").mockReturnValue(false);
    act(() => titleBox().blur());
    expect(titleBox().value).toBe("Theirs");
    fireEvent.click(screen.getByRole("button", { name: "Restore mine" }));
    await nextFrame();
    expect(titleBox().value).toBe("Mine");
    expect(document.activeElement).toBe(titleBox());
    act(() => titleBox().blur());                             // based on theirs now, so no second prompt
    expect(window.confirm).toHaveBeenCalledTimes(1);
    expect(props.onPatch).toHaveBeenCalledWith("t1", { title: "Mine" });
  });

  it("offers back a description that was being typed when the page closed", async () => {
    const first = await setup({}, { toasts: true });
    fireEvent.click(screen.getByRole("button", { name: "Edit description" }));
    fireEvent.change(screen.getByLabelText("Description"), { target: { value: "Half-written brief" } });
    act(() => { window.dispatchEvent(new Event("pagehide")); });
    first.unmount();
    await setup({}, { toasts: true });                        // the save never landed: still "Old text"
    fireEvent.click(screen.getByRole("button", { name: "Restore" }));
    expect((screen.getByLabelText("Description") as HTMLTextAreaElement).value).toBe("Half-written brief");
  });

  it("tabbing through estimate/logged doesn't write a stale value over a teammate's", async () => {
    const { props, rerenderWith } = await setup({ tasks: [mk({ loggedHours: 2 })] });
    const logged = screen.getByLabelText("Logged") as HTMLInputElement;   // filled, so it's shown
    expect(logged.value).toBe("2h");
    act(() => logged.focus());
    await rerenderWith({ tasks: [mk({ loggedHours: 3 })] });  // a teammate pressed +1h
    expect(logged.value).toBe("3h");                         // untouched, so it follows along
    act(() => logged.blur());
    expect(props.onPatch).not.toHaveBeenCalled();
  });

  it("a custom field you changed while a teammate did asks before overwriting", async () => {
    const f = { id: "f1", projectId: "p1", name: "Client", type: "text" as const, options: [] };
    const { props, rerenderWith } = await setup({ customFields: [f], tasks: [mk({ custom: { f1: "Acme" } })] });
    const input = screen.getByLabelText("Client") as HTMLInputElement;
    act(() => input.focus());
    act(() => input.blur());
    expect(props.onPatch).not.toHaveBeenCalled();             // focus + blur never writes
    act(() => input.focus());
    fireEvent.change(input, { target: { value: "Acme Ltd" } });
    await rerenderWith({ tasks: [mk({ custom: { f1: "Acme Holdings Ltd" } })] });
    expect(input.value).toBe("Acme Ltd");                     // your typing isn't clobbered
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    act(() => input.blur());
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("Someone else changed this"));
    expect(props.onPatch).not.toHaveBeenCalled();
    expect(input.value).toBe("Acme Holdings Ltd");
  });

  it("buffers estimate edits and saves once on blur", async () => {
    const { props } = await setup();
    const est = screen.getByLabelText("Estimate") as HTMLInputElement;
    act(() => est.focus());
    fireEvent.change(est, { target: { value: "2" } });
    fireEvent.change(est, { target: { value: "2.5" } });
    expect(props.onPatch).not.toHaveBeenCalled();
    act(() => est.blur());
    expect(props.onPatch).toHaveBeenCalledTimes(1);
    expect(props.onPatch).toHaveBeenCalledWith("t1", { effortHours: 2.5 });
    expect(est.value).toBe("2.5");                            // (the saved value comes back as "2h 30m")
  });

  it("reads estimates as durations, and puts back anything it can't read", async () => {
    const { props, rerenderWith } = await setup({ tasks: [mk({ effortHours: 1.5 })] });
    const est = screen.getByLabelText("Estimate") as HTMLInputElement;
    expect(est.value).toBe("1h 30m");
    act(() => est.focus());
    fireEvent.change(est, { target: { value: "90 mins" } });
    act(() => est.blur());
    expect(props.onPatch).not.toHaveBeenCalled();            // the same 1.5 hours: nothing to save
    act(() => est.focus());
    fireEvent.change(est, { target: { value: "soonish" } });
    act(() => est.blur());
    expect(props.onPatch).not.toHaveBeenCalled();
    expect(est.value).toBe("1h 30m");
    act(() => est.focus());
    fireEvent.change(est, { target: { value: "2h 15m" } });
    act(() => est.blur());
    expect(props.onPatch).toHaveBeenCalledWith("t1", { effortHours: 2.25 });
    await rerenderWith({ tasks: [mk({ effortHours: 2.25 })] });
    expect(est.value).toBe("2h 15m");
  });
});

describe("TaskDetail — switching task", () => {
  it("keeps each task's unsent comment to itself", async () => {
    const { rerenderWith } = await setup({ tasks: [mk(), mk({ id: "t2", title: "Other task" })] });
    fireEvent.change(screen.getByLabelText("Add a comment"), { target: { value: "Half-written note" } });
    await rerenderWith({ taskId: "t2" });
    expect(screen.getByLabelText("Add a comment")).toHaveValue("");
    await rerenderWith({ taskId: "t1" });
    expect(screen.getByLabelText("Add a comment")).toHaveValue("Half-written note");
  });

  it("never shows one person's unsent comment to someone else on the same tab", async () => {
    const first = await setup();
    fireEvent.change(screen.getByLabelText("Add a comment"), { target: { value: "Private note" } });
    first.unmount();
    await setup({ currentUserId: "u2" });
    expect(screen.getByLabelText("Add a comment")).toHaveValue("");
  });

  it("saves the previous task's edited title to that task", async () => {
    const { props, rerenderWith } = await setup({ tasks: [mk(), mk({ id: "t2", title: "Other task" })] });
    act(() => titleBox().focus());
    fireEvent.change(titleBox(), { target: { value: "Edited A" } });
    await rerenderWith({ taskId: "t2" });
    expect(props.onPatch).toHaveBeenCalledWith("t1", { title: "Edited A" });
    expect(titleBox().value).toBe("Other task");
  });
});

describe("TaskDetail — actions", () => {
  it("choosing Done in the status menu completes via the checkbox path", async () => {
    const { props } = await setup();
    fireEvent.change(screen.getByLabelText("Status"), { target: { value: "done" } });
    expect(props.onToggle).toHaveBeenCalledWith("t1");
    expect(props.onPatch).not.toHaveBeenCalled();
  });

  it("confirms before deleting the task or a custom field", async () => {
    const onDeleteCustomField = vi.fn();
    const { props } = await setup({ customFields: [{ id: "f1", projectId: "p1", name: "Budget", type: "text", options: [] }], onDeleteCustomField });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    expect(screen.queryByRole("button", { name: "Delete field “Budget”" })).toBeNull();   // empty, so folded away
    showMoreFields();
    fireEvent.click(screen.getByRole("button", { name: "Delete field “Budget”" }));
    openActions();
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete “Write brief”" }));
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(confirm.mock.calls[0][0]).toContain("Delete field “Budget” from all tasks in this project?");
    expect(onDeleteCustomField).not.toHaveBeenCalled();
    expect(props.onDelete).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "Delete field “Budget”" }));
    expect(onDeleteCustomField).toHaveBeenCalledWith("f1");
    openActions();
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete “Write brief”" }));
    expect(props.onClose).toHaveBeenCalled();
    expect(props.onDelete).toHaveBeenCalledWith("t1");
  });

  it("in the phone app, its link goes out through the phone's own Share, and is copied if there's none", async () => {
    const sent: unknown[] = [], write = vi.fn(() => Promise.resolve()); let can = true;
    (window as { Capacitor?: unknown }).Capacitor = { isNativePlatform: () => true, getPlatform: () => "ios", nativePromise: async (plugin: string, method: string, o: unknown) => { if (plugin === "Share") { if (!can) throw new Error("not implemented"); sent.push([method, o]); } return {}; } };
    const real = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: write } });
    try {
      await setup({}, { toasts: true });
      expect(screen.queryByRole("button", { name: "Copy link to task" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Share link" }));
      await waitFor(() => expect(sent).toEqual([["share", { title: "Write brief", text: "Write brief", url: "https://www.kanbo.co.uk/?task=t1" }]]));
      expect(write).not.toHaveBeenCalled();
      can = false;
      fireEvent.click(screen.getByRole("button", { name: "Share link" }));
      await waitFor(() => expect(write).toHaveBeenCalledWith("https://www.kanbo.co.uk/?task=t1"));
      expect(await screen.findByText("Link copied")).toBeInTheDocument();
    } finally {
      delete (window as { Capacitor?: unknown }).Capacitor;
      if (real) Object.defineProperty(navigator, "clipboard", real); else delete (navigator as { clipboard?: unknown }).clipboard;
    }
  });

  it("keeps Duplicate, Archive and Delete under ⋯, and Escape closes only the menu", async () => {
    const onDuplicate = vi.fn(), onArchive = vi.fn();
    const { props } = await setup({ onDuplicate, onArchive, onToggleFollow: vi.fn() });
    // the header has exactly four controls
    const head = screen.getByRole("button", { name: "Close task" }).parentElement!;
    const controls = Array.from(head.querySelectorAll("button")).filter((b) => !b.closest('[role="menu"]'));
    expect(controls.map((b) => b.getAttribute("aria-label"))).toEqual(["Follow task", "Copy link to task", "More actions", "Close task"]);
    expect(screen.queryByRole("menuitem", { name: "Duplicate task" })).toBeNull();    // closed
    expect(head).not.toHaveAttribute("data-menu-open");
    openActions();
    expect(head).toHaveAttribute("data-menu-open", "true");    // (hushes the header's tooltips, which sit where the menu opens)
    expect(screen.getAllByRole("menuitem").map((m) => m.textContent)).toEqual(["Duplicate", "Save as template", "Attach file", "Report task", "Archive", "Delete"]);
    // the items keep the names they had as header buttons
    expect(screen.getAllByRole("menuitem").map((m) => m.getAttribute("aria-label") ?? m.textContent))
      .toEqual(["Duplicate task", "Save as template", "Attach file", "Report task", "Archive “Write brief”", "Delete “Write brief”"]);
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Duplicate task" }));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Save as template" }));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(props.onClose).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "More actions" }));
    expect(head).not.toHaveAttribute("data-menu-open");
    openActions();
    fireEvent.click(screen.getByRole("menuitem", { name: "Archive “Write brief”" }));
    expect(onArchive).toHaveBeenCalledWith("t1");
    expect(props.onClose).toHaveBeenCalled();
  });

  it("dependency picker: keyboard-only, same workspace, open tasks, no loops", async () => {
    const onAddDependency = vi.fn();
    const tasks = [
      mk(),
      mk({ id: "t2", title: "Budget draft" }),
      mk({ id: "t3", title: "Budget done", status: "done" }),
      mk({ id: "t4", title: "Budget elsewhere", workspaceId: "w2" }),
      mk({ id: "t5", title: "Budget loop", dependencies: ["t1"] }),
      mk({ id: "t6", title: "Budget review" }),
    ];
    const { props } = await setup({ tasks, onAddDependency });
    fireEvent.click(screen.getByRole("button", { name: "Add dependency" }));
    const input = screen.getByRole("combobox", { name: /blocked by/i });
    fireEvent.change(input, { target: { value: "budget" } });
    const options = within(screen.getByRole("listbox", { name: /Open tasks/ })).getAllByRole("option").map((o) => o.textContent?.trim());
    expect(options).toEqual(["Budget draft", "Budget review"]);
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onAddDependency).toHaveBeenCalledWith("t1", "t6");
    // Escape closes the picker, not the panel
    fireEvent.click(screen.getByRole("button", { name: "Add dependency" }));
    fireEvent.keyDown(screen.getByRole("combobox", { name: /blocked by/i }), { key: "Escape" });
    expect(screen.queryByRole("combobox", { name: /blocked by/i })).toBeNull();
    expect(props.onClose).not.toHaveBeenCalled();
  });

  it("words notification rows in Activity, and leaves comments to the thread", async () => {
    const now = new Date().toISOString();
    const activity: Activity[] = [
      { id: "a1", taskId: "t1", taskTitle: "Write brief", kind: "mention", detail: "Maya Lin", createdAt: now },
      // your own comment is logged with its text, not a name
      { id: "a2", taskId: "t1", taskTitle: "Write brief", kind: "comment", detail: "Can we move this to Friday?", createdAt: now },
    ];
    await setup({ activity });
    expect(screen.getByText("Maya Lin mentioned you")).toBeInTheDocument();
    expect(screen.queryByText(/Can we move this to Friday\?/)).toBeNull();
  });

  it("confirms before deleting a tag, naming how many tasks lose it", async () => {
    const onDeleteTag = vi.fn();
    const tags = { g1: { label: "Urgent", color: "#f00" } };
    await setup({ tags, onDeleteTag, tasks: [mk({ tags: ["g1"] }), mk({ id: "t2", tags: ["g1"] })] });
    fireEvent.click(screen.getByRole("button", { name: /^Tags/ }));
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    fireEvent.click(screen.getByRole("button", { name: "Delete tag Urgent" }));
    expect(confirm).toHaveBeenCalledTimes(1);   // asked once, not by both the panel and the picker
    expect(confirm.mock.calls[0][0]).toContain("Delete the tag “Urgent”? It will be removed from all 2 tasks that use it.");
    expect(onDeleteTag).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "Delete tag Urgent" }));
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(onDeleteTag).toHaveBeenCalledWith("g1");
  });
});

describe("TaskDetail — read-only (guests)", () => {
  it("shows values as text but keeps comments and Follow", async () => {
    await setup({ readOnly: true, onToggleFollow: vi.fn(), onDuplicate: vi.fn(), onArchive: vi.fn(), onAddDependency: vi.fn() });
    expect(screen.queryByLabelText("Task title")).toBeNull();
    expect(screen.getByRole("heading", { name: "Write brief" })).toBeInTheDocument();
    expect(screen.queryByLabelText("Status")).toBeNull();
    expect(screen.queryAllByRole("combobox")).toHaveLength(0);
    expect(screen.getByText("To do")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "To do: Write brief" })).toBeInTheDocument();   // the glyph, not a checkbox
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Assignee/ })).toBeNull();
    openActions();
    expect(screen.getAllByRole("menuitem").map((m) => m.textContent)).toEqual(["Save as template", "Report task"]);
    expect(screen.queryByTitle("Delete task")).toBeNull();
    expect(screen.queryByRole("button", { name: "Add dependency" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit description" })).toBeNull();
    expect(screen.queryByLabelText("Add a sub-task")).toBeNull();
    expect(screen.queryByRole("button", { name: /more fields?$/i })).toBeNull();
    expect(screen.getByLabelText("Add a comment")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Follow task" })).toBeInTheDocument();
  });
});

describe("TaskDetail — dates, repeats and live comments", () => {
  /** open a DateChip and type into its natural-language field */
  const typeDate = async (chip: RegExp, label: string, text: string) => {
    fireEvent.click(screen.getByRole("button", { name: chip }));
    const field = await screen.findByRole("textbox", { name: label });
    fireEvent.change(field, { target: { value: text } });
    fireEvent.keyDown(field, { key: "Enter" });
  };

  it("sets a start date, but never one after the due date", async () => {
    const { props } = await setup({ tasks: [mk({ dueDate: "2027-03-10" })] });
    showMoreFields();
    await typeDate(/^Start date/, "Type a start date", "12/3/2027");
    expect(props.onPatch).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("The start date can't be after the due date.");
    await typeDate(/^Start date/, "Type a start date", "1/3/2027");
    expect(props.onPatch).toHaveBeenCalledWith("t1", { startDate: "2027-03-01" });
    expect(screen.queryByText("The start date can't be after the due date.")).toBeNull();
  });

  it("sets the due date and time from the chip, and clears the time with the date", async () => {
    const { props, rerenderWith } = await setup();
    await typeDate(/^Due date/, "Type a due date", "tomorrow 3pm");
    expect(props.onPatch).toHaveBeenLastCalledWith("t1", { dueDate: dayOffset(1), dueTime: "15:00" });
    await rerenderWith({ tasks: [mk({ dueDate: dayOffset(1), dueTime: "15:00" })] });
    expect(screen.getByRole("button", { name: /^Due date/ })).toHaveTextContent("Tomorrow 15:00");
    fireEvent.click(screen.getByRole("button", { name: /^Due date/ }));
    fireEvent.click(await screen.findByRole("button", { name: "No date" }));
    expect(props.onPatch).toHaveBeenLastCalledWith("t1", { dueDate: undefined, dueTime: undefined });
  });

  it("has no native date or time inputs, even with every field showing", async () => {
    const date = { id: "f1", projectId: "p1", name: "Launch day", type: "date" as const, options: [] };
    const { container } = await setup({ customFields: [date], onCreateCustomField: vi.fn(), tasks: [mk({ dueDate: dayOffset(2), dueTime: "09:30" })] });
    showMoreFields();
    expect(screen.getByRole("button", { name: /^Launch day/ })).toBeInTheDocument();
    expect(container.ownerDocument.querySelectorAll('input[type="date"], input[type="time"], input[type="datetime-local"]')).toHaveLength(0);
  });

  it("previews and skips a monthly series without drifting off month-end", async () => {
    const { props } = await setup({ tasks: [mk({ dueDate: "2027-01-31", startDate: "2027-01-29", recurrence: "monthly" })] });
    expect(screen.getByText(/^Next:/)).toHaveTextContent(`Next: ${["2027-02-28", "2027-03-31", "2027-04-30"].map((d) => shortDay(d)).join(" · ")}`);
    fireEvent.click(screen.getByRole("button", { name: /^Skip/ }));
    // the start date moves with it, and the series remembers it's a 31st
    expect(props.onPatch).toHaveBeenCalledWith("t1", { dueDate: "2027-02-28", startDate: "2027-02-26", originalDueDate: "2027-01-31" });
  });

  it("names the task on its completion checkbox", async () => {
    await setup();
    expect(screen.getByRole("checkbox", { name: "Done: Write brief" })).toBeInTheDocument();
  });

  it("shows comments as they arrive — your own from another device too — and takes edits live", async () => {
    let onInsert: (c: Comment) => void = () => {};
    let onUpdate: ((c: Comment) => void) | undefined;
    const spy = vi.spyOn(store, "subscribeToTaskComments").mockImplementation((_id, ins, upd) => { onInsert = ins; onUpdate = upd; return () => {}; });
    try {
      await setup();
      const c: Comment = { id: "c-9", taskId: "t1", authorId: "u1", authorName: "Me", body: "Posted from my phone", createdAt: new Date().toISOString() };
      act(() => onInsert(c));
      expect(screen.getByText("Posted from my phone")).toBeInTheDocument();
      act(() => onInsert(c));   // delivered twice (or already added by sending it here)
      expect(screen.getAllByText("Posted from my phone")).toHaveLength(1);
      act(() => onUpdate?.({ ...c, body: "Posted from my phone, then fixed a typo" }));
      expect(screen.getByText("Posted from my phone, then fixed a typo")).toBeInTheDocument();
      // another task's comment never lands in this thread
      act(() => onInsert({ ...c, id: "c-10", taskId: "t2", body: "Wrong thread" }));
      expect(screen.queryByText("Wrong thread")).toBeNull();
    } finally {
      spy.mockRestore();
    }
  });
});

describe("TaskDetail — frame", () => {
  it("overlays with a soft scrim and a focus trap below 1280px; a click outside closes it", async () => {
    const { props } = await setup();
    const dialog = screen.getByRole("dialog", { name: "Task: Write brief" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    const scrim = document.querySelector(".ktd-scrim") as HTMLElement;
    expect(scrim).not.toBeNull();
    fireEvent.click(scrim);
    expect(props.onClose).toHaveBeenCalled();
  });

  it("docked, it has no scrim, isn't modal, leaves focus with the page, and Escape still closes it", async () => {
    const outside = document.createElement("button");
    document.body.appendChild(outside);
    outside.focus();
    try {
      const { props } = await setup({ docked: true });
      const dialog = screen.getByRole("dialog", { name: "Task: Write brief" });
      expect(dialog).toHaveAttribute("aria-modal", "false");
      expect(document.querySelector(".ktd-scrim")).toBeNull();
      expect(document.activeElement).toBe(outside);            // the list beside it keeps focus
      fireEvent.keyDown(outside, { key: "Escape" });
      expect(props.onClose).not.toHaveBeenCalled();             // (App's own Escape handles the page)
      act(() => titleBox().focus());
      fireEvent.keyDown(titleBox(), { key: "Escape" });         // leaves the field first…
      expect(props.onClose).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(dialog);
      fireEvent.keyDown(dialog, { key: "Escape" });             // …then closes
      expect(props.onClose).toHaveBeenCalledTimes(1);
    } finally {
      outside.remove();
    }
  });

  it("docked, closing hands focus back to where you came into the panel from", async () => {
    const outside = document.createElement("button");
    document.body.appendChild(outside);
    outside.focus();
    try {
      const { unmount } = await setup({ docked: true });
      act(() => screen.getByRole("button", { name: "Close task" }).focus());
      unmount();
      expect(document.activeElement).toBe(outside);
    } finally {
      outside.remove();
    }
  });

  it("docked, a task opened from inside the panel keeps focus there, though App mounts a fresh panel for it", async () => {
    const row = document.createElement("button");
    document.body.appendChild(row);
    row.focus();
    const tasks = [mk(), mk({ id: "t2", title: "Child task", parentId: "t1" })];
    function Host() {
      const [id, setId] = useState<string | null>("t1");
      if (!id) return null;
      // as App does: the panel's error boundary is keyed by task, so each task gets a new panel
      return (
        <div key={id}>
          <TaskDetail taskId={id} tasks={tasks} tags={{}} activity={[]} members={[member("u1", "Me")]} currentUserId="u1" docked
            onOpenTask={setId} onClose={() => setId(null)} onToggle={vi.fn()} onPatch={vi.fn()} onDelete={vi.fn()} onToggleSubtask={vi.fn()}
            onAddSubtask={vi.fn()} onCreateTag={vi.fn()} onDeleteTag={vi.fn()} onAddComment={vi.fn(async () => null)} onFocus={vi.fn()} />
        </div>
      );
    }
    try {
      render(<Host />);
      await act(async () => {});
      expect(document.activeElement).toBe(row);                 // opened from the list: the list keeps focus
      const child = screen.getByRole("button", { name: "Child task" });
      act(() => child.focus());
      await act(async () => { fireEvent.click(child); });
      const panel = screen.getByRole("dialog", { name: "Task: Child task" });
      expect(panel).toContainElement(document.activeElement as HTMLElement);   // not the row behind
      // …and closing the new panel still goes back to the row you first came from
      act(() => screen.getByRole("button", { name: "Close task" }).focus());
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Close task" })); });
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(document.activeElement).toBe(row);
    } finally {
      row.remove();
    }
  });

  it("the breadcrumb's project closes the panel and opens the project", async () => {
    const onOpenProject = vi.fn();
    const project = { id: "p1", name: "Q3 Product Launch", color: "oklch(0.62 0.14 230)", icon: "🚀", workspaceId: "w1" } as never;
    const { props } = await setup({ projects: [project], onOpenProject, sections: [{ id: "s1", projectId: "p1", name: "Narrative" }], tasks: [mk({ sectionId: "s1" })] });
    const crumb = screen.getByRole("navigation", { name: "Where this task lives" });
    expect(crumb).toHaveTextContent("Q3 Product LaunchNarrative");
    // the project's chip: its tile and name, then › the section
    const chip = within(crumb).getByRole("button", { name: "Q3 Product Launch" });
    expect(chip).toHaveClass("kpchip");
    expect(chip.querySelector(".kptile")).not.toBeNull();
    fireEvent.click(chip);
    expect(props.onClose).toHaveBeenCalled();
    expect(onOpenProject).toHaveBeenCalledWith("p1");
  });

  it("wears the project's colour as a 3px edge along its top (and nothing without a project)", async () => {
    const project = { id: "p1", name: "Q3 Product Launch", color: "oklch(0.62 0.14 230)", emoji: "🚀", workspaceId: "w1" } as never;
    await setup({ projects: [project] });
    const panel = screen.getByRole("dialog", { name: /^Task:/ });
    expect(panel).toHaveClass("kp");
    expect(panel).toHaveAttribute("data-project", "p1");
    expect(panel.style.getPropertyValue("--p-h")).toBe("225");
  });
});

describe("TaskDetail — quiet by default", () => {
  it("leaves out empty sections: no files, no activity, no blank-state sentences", async () => {
    await setup();
    expect(screen.queryByRole("heading", { name: /^Files/ })).toBeNull();
    expect(screen.queryByRole("heading", { name: /^Activity/ })).toBeNull();
    expect(screen.queryByText(/No files attached|No comments yet|No subtasks/)).toBeNull();
    expect(screen.getByRole("heading", { name: "Sub-tasks" })).toBeInTheDocument();   // where you add them
    expect(screen.getByRole("button", { name: /^\d+ more fields$/ })).toHaveTextContent("4 more fields");
  });

  it("guests don't see empty description, sub-task or dependency sections at all", async () => {
    await setup({ readOnly: true, tasks: [mk({ description: "" })] });
    expect(screen.queryByText("Add details…")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Sub-tasks" })).toBeNull();
    expect(screen.queryByRole("heading", { name: /Blocked by|Blocking/ })).toBeNull();
  });

  it("shows filled optional fields without being asked, and folds the empty ones", async () => {
    const f = { id: "f1", projectId: "p1", name: "Client", type: "text" as const, options: [] };
    const g = { id: "f2", projectId: "p1", name: "Budget", type: "number" as const, options: [] };
    await setup({ customFields: [f, g], tasks: [mk({ custom: { f1: "Acme" }, isMilestone: true })] });
    expect(screen.getByLabelText("Client")).toHaveValue("Acme");
    expect(screen.getByRole("checkbox", { name: "Milestone" })).toBeChecked();
    expect(screen.queryByLabelText("Budget")).toBeNull();
    expect(screen.queryByLabelText("Repeats")).toBeNull();
    showMoreFields();
    expect(screen.getByLabelText("Budget")).toBeInTheDocument();
    expect(screen.getByLabelText("Repeats")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Fewer fields" })).toHaveAttribute("aria-expanded", "true");
  });
});

describe("TaskDetail — Kanbo suggests and slip history", () => {
  const today = dayOffset(0);
  it("says what slips when a task that blocks others is due today, and offers focus", async () => {
    const onStartFocus = vi.fn();
    const tasks = [
      mk({ dueDate: today, focusMin: 90 }),
      mk({ id: "t2", title: "Press kit", dependencies: ["t1"], assigneeId: "u2" }),
      mk({ id: "t3", title: "Sales brief", dependencies: ["t1"], assigneeId: "u3" }),
    ];
    await setup({ tasks, onStartFocus });
    expect(screen.getByText("Blocks 2 tasks and is due today. If it slips, Press kit (Maya) starts late.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Start 90m focus" }));
    expect(onStartFocus).toHaveBeenCalledWith("t1");
  });

  it("points a blocked task at its blocker", async () => {
    const onOpenTask = vi.fn();
    const tasks = [mk({ dependencies: ["t2"] }), mk({ id: "t2", title: "Design tokens", assigneeId: "u3" })];
    await setup({ tasks, onOpenTask });
    expect(screen.getByText("Blocked by “Design tokens” (Mark).")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open blocker" }));
    expect(onOpenTask).toHaveBeenCalledWith("t2");
  });

  it("offers no focus on a blocked task: the way forward is its blocker", async () => {
    const onStartFocus = vi.fn();
    await setup({ tasks: [mk({ status: "blocked", dueDate: dayOffset(-2) })], onStartFocus });
    expect(screen.getByText(/^Overdue since/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /focus/i })).toBeNull();
  });

  it("notes how often the due date has moved, once the history has loaded", async () => {
    const ev = (id: string, oldValue: string | null, newValue: string | null, at: string) =>
      ({ id, actorName: "Sana Rahman", field: "due", oldValue, newValue, createdAt: at });
    const spy = vi.spyOn(store, "listTaskEvents").mockResolvedValue([
      ev("e2", dayOffset(-2), dayOffset(3), new Date(Date.now() - 3600e3).toISOString()),
      ev("e1", dayOffset(-4), dayOffset(-2), new Date(Date.now() - 2 * 86400e3).toISOString()),
    ]);
    try {
      await setup({ tasks: [mk({ dueDate: dayOffset(3), originalDueDate: dayOffset(-4) })] });
      expect(screen.getByText(`Moved 2× · first due ${dayLabel(dayOffset(-4))}`)).toBeInTheDocument();
      // …and the moves are in the activity timeline, oldest first
      const rows = screen.getAllByText(/moved due/).map((el) => el.parentElement!.textContent);
      expect(rows[0]).toContain(`Sana Rahman moved due ${dayLabel(dayOffset(-4))} → ${dayLabel(dayOffset(-2))}`);
      expect(rows[1]).toContain(`moved due ${dayLabel(dayOffset(-2))} → ${dayLabel(dayOffset(3))}`);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("TaskDetail — property menus", () => {
  const statusBox = () => screen.getByRole("combobox", { name: "Status" }) as HTMLSelectElement;

  it("status opens the kit's menu (glyph, name, a check on the current one), not the OS list", async () => {
    const { props } = await setup({ tasks: [mk({ status: "progress" })] });
    expect(fireEvent.mouseDown(statusBox())).toBe(false);      // the native list is held back
    const menu = await screen.findByRole("listbox", { name: "Status" });
    expect(statusBox()).toHaveAttribute("aria-expanded", "true");
    expect(menu).toHaveClass("ktd-pop-quiet");                 // opened by pointer: no keyboard ring until a key is pressed
    expect(within(menu).getAllByRole("option").map((o) => o.textContent)).toEqual(["To do", "In progress", "In review", "Blocked", "Done"]);
    expect(menu.querySelectorAll(".kglyph")).toHaveLength(5);
    const current = within(menu).getByRole("option", { name: "In progress" });
    expect(current).toHaveAttribute("aria-selected", "true");
    expect(current.querySelector(".ktd-mi-check")).not.toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(current));
    fireEvent.click(within(menu).getByRole("option", { name: "In review" }));
    expect(props.onPatch).toHaveBeenCalledWith("t1", { status: "review", completedAt: undefined });
    expect(screen.queryByRole("listbox", { name: "Status" })).toBeNull();
    expect(document.activeElement).toBe(statusBox());
  });

  it("works from the keyboard: arrows open and move, a letter jumps, Escape closes only the menu, Done completes", async () => {
    const { props } = await setup();
    act(() => statusBox().focus());
    fireEvent.keyDown(statusBox(), { key: "ArrowDown" });
    const menu = await screen.findByRole("listbox", { name: "Status" });
    expect(menu).not.toHaveClass("ktd-pop-quiet");
    await waitFor(() => expect(document.activeElement).toBe(within(menu).getByRole("option", { name: "To do" })));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(within(menu).getByRole("option", { name: "In progress" }));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("listbox", { name: "Status" })).toBeNull();
    expect(props.onClose).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(statusBox());
    expect(props.onPatch).not.toHaveBeenCalled();
    // a letter on the closed control opens the menu on the first match, rather than changing the value unseen
    fireEvent.keyDown(statusBox(), { key: "d" });
    const again = await screen.findByRole("listbox", { name: "Status" });
    await waitFor(() => expect(document.activeElement).toBe(within(again).getByRole("option", { name: "Done" })));
    expect(props.onToggle).not.toHaveBeenCalled();
    fireEvent.click(document.activeElement!);
    expect(props.onToggle).toHaveBeenCalledWith("t1");          // the checkbox path (blocker warning, Undo, next repeat)
    expect(props.onPatch).not.toHaveBeenCalled();
  });

  it("shift-clicking the status glyph opens the status menu", async () => {
    const { props } = await setup();
    fireEvent.click(screen.getByRole("checkbox", { name: "Done: Write brief" }), { shiftKey: true });
    expect(await screen.findByRole("listbox", { name: "Status" })).toBeInTheDocument();
    expect(props.onToggle).not.toHaveBeenCalled();
  });

  it("priority, project and section pick from menus too; ⋯ › Move to project opens the project menu", async () => {
    const projects = [
      { id: "p1", name: "Q3 Product Launch", color: "oklch(0.62 0.14 230)", icon: "🚀", workspaceId: "w1" },
      { id: "p2", name: "Brand Refresh", color: "oklch(0.62 0.14 305)", icon: "🎨", workspaceId: "w1" },
    ] as never[];
    const onCreateSection = vi.fn(() => "s-new");
    const { props } = await setup({ projects, sections: [{ id: "s1", projectId: "p1", name: "Narrative" }], onCreateSection });
    fireEvent.mouseDown(screen.getByLabelText("Priority"));
    const prio = await screen.findByRole("listbox", { name: "Priority" });
    expect(prio.querySelectorAll(".kprio")).toHaveLength(4);
    fireEvent.click(within(prio).getByRole("option", { name: "Urgent" }));
    expect(props.onPatch).toHaveBeenLastCalledWith("t1", { priority: "urgent" });

    openActions();
    fireEvent.click(screen.getByRole("menuitem", { name: "Move to project…" }));
    const proj = await screen.findByRole("listbox", { name: "Project" });
    expect(proj.querySelectorAll(".kptile")).toHaveLength(2);
    fireEvent.click(within(proj).getByRole("option", { name: "Brand Refresh" }));
    expect(props.onPatch).toHaveBeenLastCalledWith("t1", { projectId: "p2" });

    fireEvent.mouseDown(screen.getByLabelText("Section"));
    const sec = await screen.findByRole("listbox", { name: "Section" });
    expect(within(sec).getAllByRole("option").map((o) => o.textContent)).toEqual(["No section", "Narrative", "New section…"]);
    fireEvent.click(within(sec).getByRole("option", { name: "New section…" }));
    const name = screen.getByLabelText("New section name");
    fireEvent.change(name, { target: { value: "Launch week" } });
    fireEvent.keyDown(name, { key: "Enter" });
    expect(onCreateSection).toHaveBeenCalledWith("p1", "Launch week");
    expect(props.onPatch).toHaveBeenLastCalledWith("t1", { sectionId: "s-new" });
  });

  it("offers only real energy levels (energy is never empty, so 'none' would come back on reload)", async () => {
    const { props } = await setup({ tasks: [mk({ effortHours: 2, energy: "deep" })] });
    fireEvent.mouseDown(screen.getByLabelText("Energy"));
    const menu = await screen.findByRole("listbox", { name: "Energy" });
    expect(within(menu).getAllByRole("option").map((o) => o.textContent)).toEqual(["Deep work", "Creative", "Collaborative", "Admin"]);
    fireEvent.click(within(menu).getByRole("option", { name: "Admin" }));
    expect(props.onPatch).toHaveBeenCalledWith("t1", { energy: "admin" });
  });

  it("Escape in the Tags popover's new-tag box closes only that box and keeps what's around it", async () => {
    const { props } = await setup({ tags: { g1: { label: "Urgent", color: "#f00" } } });
    fireEvent.click(screen.getByRole("button", { name: /^Tags/ }));
    const pop = await screen.findByRole("dialog", { name: "Tags" });
    fireEvent.click(within(pop).getByRole("button", { name: /New tag/ }));
    const name = within(pop).getByLabelText("New tag name");
    fireEvent.change(name, { target: { value: "Legal review" } });
    fireEvent.keyDown(name, { key: "Escape" });
    expect(screen.getByRole("dialog", { name: "Tags" })).toBeInTheDocument();
    expect(within(pop).queryByLabelText("New tag name")).toBeNull();
    expect(document.activeElement).toBe(within(pop).getByRole("button", { name: /New tag/ }));
    expect(props.onClose).not.toHaveBeenCalled();
    // the next Escape closes the Tags popover, and still not the panel
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Tags" })).toBeNull();
    expect(props.onClose).not.toHaveBeenCalled();
  });
});

describe("TaskDetail — people", () => {
  it("assigns from the assignee menu and adds collaborators without closing it", async () => {
    const onToggleCollaborator = vi.fn();
    const { props } = await setup({ onToggleCollaborator });
    const trigger = screen.getByRole("button", { name: /^Assignee/ });
    fireEvent.click(trigger);
    const menu = await screen.findByRole("dialog", { name: "Assignee" });
    fireEvent.click(within(menu).getByRole("button", { name: "Mark Ode" }));
    expect(onToggleCollaborator).toHaveBeenCalledWith("t1", "u3");
    expect(screen.getByRole("dialog", { name: "Assignee" })).toBeInTheDocument();
    fireEvent.click(within(menu).getByRole("option", { name: "Maya Lin" }));
    expect(props.onPatch).toHaveBeenCalledWith("t1", { assigneeId: "u2" });
    expect(screen.queryByRole("dialog", { name: "Assignee" })).toBeNull();
  });
});

describe("TaskDetail — Kanbo AI switched off", () => {
  afterEach(() => { localStorage.clear(); });

  it("with AI off, the panel offers no Break it down and never calls the AI service", async () => {
    const spy = vi.spyOn(store, "aiBreakdown").mockResolvedValue(["One", "Two"]);
    try {
      await setup({ ai: false });
      expect(screen.queryByRole("button", { name: /Break it down/ })).not.toBeInTheDocument();
      expect(screen.getByRole("heading", { name: /^Sub-tasks/ })).toBeInTheDocument();       // sub-tasks by hand still work
      expect(spy).not.toHaveBeenCalled();
    } finally { spy.mockRestore(); }
  });

  it("follows the saved setting when App doesn't say (off in Settings › Appearance)", async () => {
    localStorage.setItem("kanbo-ai", "off");
    await setup();
    expect(screen.queryByRole("button", { name: /Break it down/ })).not.toBeInTheDocument();
  });

  it("with AI on, Break it down asks Kanbo and adds what comes back", async () => {
    const spy = vi.spyOn(store, "aiBreakdown").mockResolvedValue(["Outline", "Draft"]);
    try {
      const { props } = await setup({ ai: true });
      fireEvent.click(screen.getByRole("button", { name: /Break it down/ }));
      await waitFor(() => expect(props.onAddSubtask).toHaveBeenCalledTimes(2));
      expect(spy).toHaveBeenCalledWith("Write brief", "Old text");
    } finally { spy.mockRestore(); }
  });
});

describe("TaskDetail — the description's Edit button", () => {
  it("has its own gutter beside the text, so it never sits on the words (it's always shown on touch)", async () => {
    await setup();
    const edit = screen.getByRole("button", { name: "Edit description" });
    const desc = edit.closest(".ktd-desc") as HTMLElement;
    expect(desc).toHaveAttribute("data-edit", "true");
    expect(desc.querySelector(".ktd-desc-view")).toHaveTextContent("Old text");
  });
});

describe("TaskDetail — Notion pages (0046)", () => {
  // demo Notion: Foundrise is connected and its task t-1 has two linked pages
  it("shows a team task's linked pages after Files; guests can't link or unlink", async () => {
    const { resetNotionDemo } = await import("../lib/notion");
    resetNotionDemo({ demoDelayMs: 0 });
    await setup({ taskId: "t-1", tasks: [mk({ id: "t-1", workspaceId: "ws-foundrise" })], readOnly: true });
    const section = await screen.findByRole("region", { name: /Notion/ });
    expect(within(section).getAllByRole("link")).toHaveLength(2);
    expect(within(section).queryByRole("button")).toBeNull();
  });
  it("falls back to the project's workspace (demo tasks carry none); writers can link a page", async () => {
    const { resetNotionDemo } = await import("../lib/notion");
    resetNotionDemo({ demoDelayMs: 0 });
    await setup({ taskId: "t-9", tasks: [mk({ id: "t-9", workspaceId: undefined, projectId: "p-x" })],
      projects: [{ id: "p-x", name: "Launch", workspaceId: "ws-foundrise" } as never] });
    expect(await screen.findByRole("button", { name: "Link a page" })).toBeInTheDocument();
  });
  it("nothing for a Personal task", async () => {
    await setup({ tasks: [mk({ workspaceId: null as never, projectId: "p-personal" })] });
    expect(screen.queryByRole("region", { name: /Notion/ })).toBeNull();
  });
});

describe("TaskDetail — comments without a connection", () => {
  const spies: { mockRestore: () => void }[] = [];
  const spy = <T extends { mockRestore: () => void }>(x: T): T => { spies.push(x); return x; };
  afterEach(() => { spies.splice(0).forEach((x) => x.mockRestore()); });
  /** (the thread is in order of time: two made in the same moment would be in either) */
  const EARLIER = new Date(Date.now() - 3600_000).toISOString();
  const mine = (over: Partial<Comment> = {}): Comment => ({ id: "c-1", taskId: "t1", authorId: "u1", authorName: "Me", body: "On my way", createdAt: new Date().toISOString(), ...over });

  it("one that waits says so, can only be thrown away, and is a comment like any other once it's sent", async () => {
    let waiting = [mine({ waiting: true })], sent: Comment[] = [], tell = () => {};
    spy(vi.spyOn(store, "waitingComments")).mockImplementation(() => waiting);
    spy(vi.spyOn(offlineQueue, "subscribe")).mockImplementation((fn) => { tell = () => fn(0); return () => {}; });
    const list = spy(vi.spyOn(store, "listComments")).mockImplementation(async () => { if (sent.length) return sent; throw new TypeError("Failed to fetch"); });
    await setup();
    expect(screen.getByText("On my way")).toBeInTheDocument();
    expect(screen.getByText("Not sent yet")).toHaveAttribute("aria-hidden", "true");   // (told once, with the name)
    expect(document.querySelector(".ktd-c-head b")!.textContent).toBe("Me. Not sent yet");
    expect(screen.getByText("Comments, files and history will show here once there's a connection.")).toBeInTheDocument();
    expect(["Reply to Me", "Edit", "Delete"].map((name) => !!screen.queryByRole("button", { name }))).toEqual([false, false, true]);
    // sent: the thread is read again
    sent = [mine(), mine({ id: "c-2", authorId: "u2", authorName: "Maya Lin", body: "Great" })]; waiting = [];
    await act(async () => { tell(); });
    expect(list).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("Not sent yet")).toBeNull();
    expect(screen.queryByText(/once there's a connection/)).toBeNull();
    expect([screen.getAllByText("On my way").length, screen.getByText("Great").textContent]).toEqual([1, "Great"]);
    expect(screen.getByRole("button", { name: "Edit" })).toBeInTheDocument();
  });

  it("throwing one away takes it out of what's to be sent, and leaves the task's count alone", async () => {
    spy(vi.spyOn(store, "waitingComments")).mockReturnValue([mine({ waiting: true })]);
    const drop = spy(vi.spyOn(store, "dropWaitingComment")).mockReturnValue(true), del = spy(vi.spyOn(store, "deleteComment"));
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const { props } = await setup();
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(drop).toHaveBeenCalledWith("c-1");
    expect(screen.queryByText("On my way")).toBeNull();
    expect(del).not.toHaveBeenCalled();
    expect(props.onPatch).not.toHaveBeenCalled();
  });

  it("without a signal it says at once why there's nothing here, though the request hasn't given up yet", async () => {
    const own = store as { configured: boolean }, was = own.configured;
    own.configured = true; spies.push({ mockRestore: () => { own.configured = was; } });
    spy(vi.spyOn(navigator, "onLine", "get")).mockReturnValue(false);
    spy(vi.spyOn(store, "listComments")).mockReturnValue(new Promise(() => {}));
    await setup();
    expect(screen.getByText("Comments, files and history will show here once there's a connection.")).toBeInTheDocument();
  });

  it("one thrown away without a signal asks for nothing again", async () => {
    let waiting = [mine({ waiting: true })], tell = () => {};
    spy(vi.spyOn(store, "waitingComments")).mockImplementation(() => waiting);
    spy(vi.spyOn(offlineQueue, "subscribe")).mockImplementation((fn) => { tell = () => fn(0); return () => {}; });
    spy(vi.spyOn(store, "dropWaitingComment")).mockImplementation(() => { waiting = []; tell(); return true; });
    const list = spy(vi.spyOn(store, "listComments")).mockResolvedValue([mine({ id: "c-0", body: "Read before", createdAt: EARLIER })]);
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await setup();
    fireEvent.click(screen.getAllByRole("button", { name: "Delete" })[1]);
    await act(async () => {});
    expect([screen.queryByText("On my way"), screen.getByText("Read before").textContent]).toEqual([null, "Read before"]);
    expect(list).toHaveBeenCalledTimes(1);
  });

  it("one that went off while the question was up is deleted like any other, and an answer on its way doesn't bring it back", async () => {
    let waiting = [mine({ waiting: true })], answer: (cs: Comment[]) => void = () => {};
    spy(vi.spyOn(store, "waitingComments")).mockImplementation(() => waiting);
    spy(vi.spyOn(store, "dropWaitingComment")).mockReturnValue(false);
    spy(vi.spyOn(store, "listComments")).mockReturnValue(new Promise((r) => { answer = r; }));
    const del = spy(vi.spyOn(store, "deleteComment")).mockResolvedValue();
    vi.spyOn(window, "confirm").mockImplementation(() => { waiting = []; return true; });
    const { props } = await setup({ tasks: [mk({ comments: 2 })] });
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(screen.queryByText("On my way")).toBeNull();
    expect(del).toHaveBeenCalledWith("c-1");
    expect(props.onPatch).toHaveBeenLastCalledWith("t1", { comments: 2 }); // (it was counted as it arrived)
    await act(async () => { answer([mine(), mine({ id: "c-0", body: "Read before", createdAt: EARLIER })]); });
    expect([screen.queryByText("On my way"), screen.getByText("Read before").textContent]).toEqual([null, "Read before"]);
  });

  it("one the server turned down says so, and keeps its words", async () => {
    spy(vi.spyOn(store, "waitingComments")).mockReturnValue([mine({ waiting: true, refused: true })]);
    await setup();
    expect([screen.getByText("On my way").textContent, screen.getByText("Couldn't be sent").textContent?.trim()]).toEqual(["On my way", "· Couldn't be sent"]);
    expect(screen.queryByText("Not sent yet")).toBeNull();
  });

  it("an error from the server as it comes back doesn't end the asking", async () => {
    const list = spy(vi.spyOn(store, "listComments")).mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockRejectedValueOnce(Object.assign(new Error("upstream request timeout"), { code: "57014" })).mockResolvedValue([mine()]);
    await setup();
    const note = () => screen.queryByText("Comments, files and history will show here once there's a connection.");
    expect(note()).not.toBeNull();
    await act(async () => { window.dispatchEvent(new Event("online")); });
    expect([list.mock.calls.length, !!note()]).toEqual([2, true]);
    await act(async () => { window.dispatchEvent(new Event("online")); });
    expect([list.mock.calls.length, note(), screen.getByText("On my way").textContent]).toEqual([3, null, "On my way"]);
  });

  it("a change, a reaction or a deletion that doesn't go through is undone on the screen, with what you typed back in the box", async () => {
    spy(vi.spyOn(store, "listComments")).mockResolvedValue([mine()]);
    const off = () => Promise.reject(new TypeError("Failed to fetch"));
    spy(vi.spyOn(store, "updateComment")).mockImplementation(off);
    spy(vi.spyOn(store, "deleteComment")).mockImplementation(off);
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const { props } = await setup({ tasks: [mk({ comments: 1 })] }, { toasts: true });
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Edit comment"), { target: { value: "On my way, ten minutes" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save" })); });
    expect(screen.getByText("Couldn't change the comment.")).toBeInTheDocument();
    expect(screen.getByLabelText("Edit comment")).toHaveValue("On my way, ten minutes");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByText("On my way")).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Delete" })); });
    expect(screen.getByText("Couldn't delete the comment.")).toBeInTheDocument();
    expect(screen.getByText("On my way")).toBeInTheDocument();
    expect(props.onPatch).toHaveBeenLastCalledWith("t1", { comments: 1 });
  });
});

describe("TaskDetail — opened for one comment", () => {
  const spies: { mockRestore: () => void }[] = [];
  const spy = <T extends { mockRestore: () => void }>(x: T): T => { spies.push(x); return x; };
  afterEach(() => { vi.useRealTimers(); spies.splice(0).forEach((x) => x.mockRestore()); });
  const said = (n: number): Comment => ({ id: `c-${n}`, taskId: "t1", authorId: "u2", authorName: "Maya Lin", body: `Point ${n}`, createdAt: `2026-12-31T10:0${n}:00.000Z` });
  const marked = () => Array.from(document.querySelectorAll<HTMLElement>(".ktd-c[data-marked]")).map((x) => x.dataset.comment);
  const body = () => document.querySelector<HTMLElement>(".ktd-body")!;
  /** Each comment is 100 high, one under the other, 1000 down a panel that shows 600. */
  const laidOut = () => {
    spy(vi.spyOn(HTMLElement.prototype, "clientHeight", "get")).mockReturnValue(600);
    spy(vi.spyOn(HTMLElement.prototype, "getBoundingClientRect")).mockImplementation(function (this: HTMLElement) {
      const i = this.dataset.comment ? Array.from(document.querySelectorAll("[data-comment]")).indexOf(this) : -1;
      return (i < 0 ? { top: 0, height: 600 } : { top: 1000 + i * 100 - body().scrollTop, height: 100 }) as DOMRect;
    });
  };

  it("it's in the middle of the panel and marked, a screen reader begins there, and the mark goes", async () => {
    laidOut(); spy(vi.spyOn(store, "listComments")).mockResolvedValue([1, 2, 3].map(said)); vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    const onAtComment = vi.fn(); await setup({ atComment: { comment: "c-2", n: 1 }, onAtComment });
    expect(marked()).toEqual(["c-2"]); expect(body().scrollTop).toBe(1100 - 250); expect(onAtComment.mock.calls).toEqual([["c-2"]]);
    expect((document.activeElement as HTMLElement).dataset.comment).toBe("c-2");
    act(() => { vi.advanceTimersByTime(3100); }); expect(marked()).toEqual([]);
  });
  it("found by the time it was written, as the Inbox asks for it", async () => {
    spy(vi.spyOn(store, "listComments")).mockResolvedValue([1, 2, 3].map(said));
    const onAtComment = vi.fn(); await setup({ atComment: { comment: "2026-12-31T10:03:00+00:00", n: 1 }, onAtComment });
    expect(marked()).toEqual(["c-3"]); expect(onAtComment).toHaveBeenCalledWith("c-3");
  });
  it("one that's gone: the task, and nothing else said", async () => {
    laidOut(); spy(vi.spyOn(store, "listComments")).mockResolvedValue([said(1)]);
    const onAtComment = vi.fn(); await setup({ atComment: { comment: "c-9", n: 1 }, onAtComment }, { toasts: true });
    expect([marked(), body().scrollTop, onAtComment.mock.calls.length]).toEqual([[], 0, 0]); expect(screen.getByText("Point 1")).toBeInTheDocument();
    expect(document.querySelector(".ktoast")).toBeNull(); expect(screen.queryByText(/comment.*(gone|exist|deleted)/i)).toBeNull();
  });
  it("pressed again with the task open already: the thread is read again, and it goes there again; typing isn't interrupted", async () => {
    laidOut(); const list = spy(vi.spyOn(store, "listComments")).mockResolvedValue([said(1)]);
    const { rerenderWith } = await setup(); expect([marked(), list.mock.calls.length]).toEqual([[], 1]);
    const box = screen.getByLabelText("Add a comment"); act(() => box.focus());
    list.mockResolvedValue([said(1), said(2)]);                  // (the phone slept as it came)
    await rerenderWith({ atComment: { comment: "c-2", n: 1 } });
    expect(list).toHaveBeenCalledTimes(2); expect(marked()).toEqual(["c-2"]); expect(body().scrollTop).toBe(850); expect(document.activeElement).toBe(box);
    body().scrollTop = 0; await rerenderWith({ atComment: { comment: "c-2", n: 1 } }); expect(body().scrollTop).toBe(0);   // (only when it's asked for)
    await rerenderWith({ atComment: { comment: "c-2", n: 2 } }); expect(body().scrollTop).toBe(850);
  });
  it("docked beside a list, the list keeps the keyboard", async () => {
    spy(vi.spyOn(store, "listComments")).mockResolvedValue([said(1)]);
    const list = document.createElement("button"); document.body.append(list); list.focus();
    await setup({ docked: true, atComment: { comment: "c-1", n: 1 } });
    expect(marked()).toEqual(["c-1"]); expect(document.activeElement).toBe(list); list.remove();
  });
});
