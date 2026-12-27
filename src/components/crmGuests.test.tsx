/* 0062: a workspace's CRM keeps its tasks in a project of its own ("CRM tasks"), which that workspace's guests never see into.
   So wherever Kanbo offers people for a task there, a guest isn't one of them, and "@" with their name is only words. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { Project, Task, WorkspaceMember } from "../data/types";
import { noteCrmProjects } from "../lib/projectAccess";
import { NewTaskModal } from "./NewTaskModal";
import { QuickAddSheet, resetQuickAddMemory } from "./QuickAddSheet";
import { QuickCapture } from "./QuickCapture";
import { BoardView } from "./tasks/OtherViews";
import { ListView } from "./tasks/ListView";
import { ToastProvider } from "./Toast";
import { PlanView } from "./views/PlanView";

const CRM = "p-launch", OURS = "p-brand"; // (two of the sample's own projects: the first plays the CRM's)
const PEOPLE = [{ id: "m-1", name: "Maya Lin" }, { id: "m-5", name: "Gus Pereira" }];
const projects: Project[] = [{ id: CRM, name: "CRM tasks", emoji: "🤝", color: "#39f", workspaceId: "w1" }, { id: OURS, name: "Brand", emoji: "🎨", color: "#f39", workspaceId: "w1" }];
const task = (id: string, projectId: string): Task => ({ id, title: `Task ${id}`, description: "", status: "todo", priority: "medium", projectId, assigneeId: "m-self", tags: [], dependencies: [], subtasks: [], focusMin: 30, comments: 0, aiScore: 0 });
const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
/** who the open menu offers */
const names = () => [...document.querySelectorAll('[role^="menuitem"]')].map((m) => m.textContent ?? "").join();

beforeEach(() => { localStorage.clear(); resetQuickAddMemory(); noteCrmProjects(new Map([[CRM, new Set(["m-5"])]])); });
afterEach(() => { cleanup(); noteCrmProjects(new Map()); });

describe("a guest and the CRM's project", () => {
  const list = (...tasks: Task[]) => { render(<ToastProvider><ListView tasks={tasks} allTasks={tasks} onOpen={vi.fn()} onToggle={vi.fn()} onToggleSubtask={vi.fn()} onPatch={vi.fn()} onBulkPatch={vi.fn()} members={PEOPLE} groupBy="status" smart={false} /></ToastProvider>); };
  it("a row of the list: not offered for the CRM's, offered for any other", () => {
    list(task("a", CRM), task("b", OURS));
    fireEvent.click(screen.getByRole("button", { name: /Change assignee for “Task a”/ }));
    expect(names()).toMatch(/Maya/);
    expect(names()).not.toMatch(/Gus/);
    fireEvent.click(screen.getByRole("button", { name: /Change assignee for “Task b”/ }));
    expect(names()).toMatch(/Gus/);
  });

  it("several tasks at once: not offered when any of them is the CRM's", () => {
    list(task("a", CRM), task("b", OURS), task("c", OURS));
    const pick = (t: string) => fireEvent.click(screen.getByRole("checkbox", { name: new RegExp(`Select “?Task ${t}`) }));
    pick("b"); pick("c");
    fireEvent.click(screen.getByRole("button", { name: "Assign" }));
    expect(names()).toMatch(/Gus/);
    fireEvent.click(screen.getByRole("button", { name: "Assign" }));
    pick("a");
    fireEvent.click(screen.getByRole("button", { name: "Assign" }));
    expect(names()).toMatch(/Maya/);
    expect(names()).not.toMatch(/Gus/);
  });

  it("a card on the board", () => {
    render(<BoardView tasks={[task("a", CRM), task("b", OURS)]} allTasks={[]} onOpen={vi.fn()} onAdd={vi.fn()} onMove={vi.fn()} onPatch={vi.fn()} members={PEOPLE} />);
    const card = (id: string) => document.querySelector<HTMLElement>(`[data-card-id="${id}"] [data-card-assignee]`)!;
    fireEvent.click(card("a"));
    expect(document.body.textContent).toMatch(/Maya/);
    expect(document.body.textContent).not.toMatch(/Gus/);
    fireEvent.click(card("a"));
    fireEvent.click(card("b"));
    expect(document.body.textContent).toMatch(/Gus/);
  });

  it("quick capture: “@gus” stays in the words of a task for the CRM's, wherever the project is said", () => {
    const made = (text: string, project?: string) => {
      const onCreate = vi.fn();
      render(<QuickCapture open onClose={vi.fn()} projects={projects} members={PEOPLE} tags={{}} defaultProjectId={project} onCreate={onCreate} />);
      const field = screen.getByRole("textbox", { name: "Quick capture a task" });
      type(field, text);
      fireEvent.keyDown(field, { key: "Enter" });
      cleanup();
      return onCreate.mock.calls[0][0] as Partial<Task>;
    };
    expect(made("Call them @gus", CRM)).toMatchObject({ projectId: CRM, title: "Call them @gus" });
    expect(made("Call them @gus", CRM).assigneeId).not.toBe("m-5");
    expect(made("Call them @gus #crm", OURS)).toMatchObject({ projectId: CRM, title: "Call them @gus" });
    expect(made("Call them @maya", CRM)).toMatchObject({ projectId: CRM, title: "Call them", assigneeId: "m-1" });
    expect(made("Call them @gus", OURS)).toMatchObject({ projectId: OURS, title: "Call them", assigneeId: "m-5" });
  });

  it("the phone's quick add", () => {
    const read = (text: string, project: string) => {
      render(<QuickAddSheet open onClose={vi.fn()} projects={projects} members={PEOPLE} currentUserId="m-self" defaultProjectId={project} onCreate={vi.fn()} />);
      type(screen.getByRole("textbox", { name: "Task, in your own words" }), text);
      const said = screen.queryAllByRole("button", { name: /^For:/ }).map((b) => b.getAttribute("aria-label"));
      cleanup();
      return said.length;
    };
    expect([read("Call them @gus", CRM), read("Call them @maya", CRM), read("Call them @gus", OURS), read("Call them @gus #crm", OURS)]).toEqual([0, 1, 1, 0]);
  });

  it("the New task form, when “#crm” sends it there", () => {
    const member = (userId: string, name: string, role: WorkspaceMember["role"]): WorkspaceMember => ({ id: `wm-${userId}`, workspaceId: "w1", userId, email: `${userId}@x.co`, name, role, status: "active" });
    const onCreate = vi.fn();
    render(<NewTaskModal open onClose={vi.fn()} onCreate={onCreate} onCreateTag={vi.fn()} onDeleteTag={vi.fn()} projects={projects} allTags={{}} currentUserId="m-self" defaultProjectId={OURS}
      members={[member("m-self", "Daniel Okai", "owner"), member("m-5", "Gus Pereira", "guest")]} canSee={(who, project) => !(who === "m-5" && project === CRM)} />);
    const title = screen.getByRole("textbox", { name: "Task title" });
    type(title, "Call them @gus #crm");
    fireEvent.keyDown(title, { key: "Enter" });
    const made = onCreate.mock.calls[0][0] as Task;
    expect(made).toMatchObject({ projectId: CRM, title: "Call them @gus" });
    expect(made.assigneeId).not.toBe("m-5");
  });

  it("Today's capture box", () => {
    const made = (projectId: string) => {
      const onCreate = vi.fn();
      render(<ToastProvider><PlanView tasks={[]} onUpdate={vi.fn()} onCreate={onCreate} onOpen={vi.fn()} calendarConnected externalEvents={[]} currentUserId="m-self" captureDefaults={{ projectId, assigneeId: "m-self" }} members={PEOPLE} /></ToastProvider>);
      const box = screen.getByLabelText("Capture a task for today");
      type(box, "Call them @gus");
      fireEvent.keyDown(box, { key: "Enter" });
      cleanup();
      const t = onCreate.mock.calls[0][0] as Task;
      return [t.assigneeId, t.title];
    };
    expect(made(CRM)).toEqual(["m-self", "Call them @gus"]);
    expect(made(OURS)).toEqual(["m-5", "Call them"]);
  });
});
