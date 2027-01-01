/* A tablet turned round, folded or put beside another app changes from one
   layout to the other. What's half typed is still there, and so is the cursor. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { screenOf } from "../test/screen";
import { AuthProvider } from "../auth/AuthProvider";
import { resetDemoMail } from "../lib/mail/demoMail";
import { resetLibraryTemplates } from "../lib/templates";
import type { Task, WorkspaceMember } from "../data/types";
import { MailView } from "./mail/MailView";
import { SettingsModal } from "./SettingsModal";
import { TaskDetail } from "./TaskDetail";
import { TemplateLibrary } from "./templates/TemplateLibrary";
import { ToastProvider } from "./Toast";

let page: ReturnType<typeof screenOf>;
const at = (width: number) => { page = screenOf(width); };
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); });
afterEach(() => { page.back(); });

const WORDS = "half a thought";
/** writes in a field, turns the tablet there and back, and looks for the same field with the same words in it */
function typeAndTurn(field: () => HTMLElement, there: number, back: number) {
  const was = field();
  act(() => was.focus());
  fireEvent.change(was, { target: { value: WORDS } });
  for (const width of [there, back]) {
    page.turn(width);
    expect(field(), `at ${width}`).toBe(was);          // (the very one: rebuilt, it would have lost the cursor)
    expect(field()).toHaveValue(WORDS);
    expect(field()).toHaveFocus();
  }
}

describe("a task that's open", () => {
  const task: Task = { id: "t1", title: "Write brief", description: "", status: "todo", priority: "medium", projectId: "p1", assigneeId: "u1", tags: [], dependencies: [], subtasks: [], focusMin: 25, comments: 0, aiScore: 0, workspaceId: "w1" };
  const me: WorkspaceMember = { id: "wm-u1", workspaceId: "w1", userId: "u1", email: "ada@people.example", name: "Ada", role: "member", status: "active" };
  const open = async () => {
    render(<TaskDetail taskId="t1" tasks={[task]} tags={{}} activity={[]} members={[me]} currentUserId="u1" onClose={vi.fn()} onToggle={vi.fn()} onPatch={vi.fn()} onDelete={vi.fn()}
      onToggleSubtask={vi.fn()} onAddSubtask={vi.fn()} onCreateTag={vi.fn()} onDeleteTag={vi.fn()} onAddComment={vi.fn(async () => null)} onFocus={vi.fn()} />);
    await act(async () => {});
  };
  it.each([[744, 1133], [1180, 744]])("keeps a half-written comment from %i to %i and back", async (from, to) => {
    at(from); await open();
    typeAndTurn(() => screen.getByLabelText("Add a comment"), to, from);
  });
  it("keeps a half-changed name", async () => {
    at(820); await open();
    typeAndTurn(() => screen.getByLabelText("Task title"), 744, 820);
  });
});

describe("Settings", () => {
  const open = (section?: "tags") => render(<AuthProvider><SettingsModal open onClose={vi.fn()} initial={{ firstName: "Ada", lastName: "Stone", pronouns: "", avatarUrl: null }} email="ada@people.example" color="oklch(0.6 0.2 264)"
    onUpload={vi.fn(async () => "blob:demo")} onSave={vi.fn(async () => {})} onExport={vi.fn()} onDeleteAccount={vi.fn(async () => {})} section={section}
    tagsPanel={{ tags: { "tag-ops": { label: "Ops", color: "oklch(0.74 0.14 230)" } }, taskCounts: { "tag-ops": 2 }, onUpdate: vi.fn(), onDelete: vi.fn(), onMerge: vi.fn() }} /></AuthProvider>);
  it.each([[820, 744], [744, 820]])("keeps a tag's half-written name from %i to %i and back, in the section it's in", (from, to) => {
    at(from); open("tags");
    typeAndTurn(() => screen.getByRole("textbox", { name: "Rename tag Ops" }), to, from);
  });
  it("turned to a phone's layout it shows the section you were in, with a way back to the list", () => {
    at(820); open();
    fireEvent.click(screen.getByRole("tab", { name: /^Profile/ }));
    typeAndTurn(() => screen.getByRole("textbox", { name: "First name" }), 744, 820);
    page.turn(744);
    expect(screen.getByRole("button", { name: "All settings" })).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Settings sections" })).toBeNull();
  });
});

describe("a template being written", () => {
  beforeEach(() => resetLibraryTemplates({ demoDelayMs: 0 }));
  it.each([[820, 744], [744, 820]])("is still the one on show from %i to %i and back", async (from, to) => {
    at(from);
    render(<TemplateLibrary open onClose={vi.fn()} workspaceId="ws-northwind" workspaceName="Northwind Studio" currentUserId="m-self" canShare canManageShared={false} onApply={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "New template" }));
    typeAndTurn(() => screen.getByRole("textbox", { name: "Template name" }), to, from);
  });
});

describe("Mail", () => {
  beforeEach(() => resetDemoMail());
  const open = async () => { render(<ToastProvider><MailView onConnect={vi.fn()} onMakeTask={vi.fn()} onAddCalendar={vi.fn()} /></ToastProvider>); return screen.findByText("Kick-off next week"); };
  // 1180 has the list and the email side by side, 820 has the email alone, 744 the phone's layout
  it.each([[744, 820], [820, 744], [820, 1180], [1180, 820]])("keeps a half-written reply, and the email it's to, from %i to %i and back", async (from, to) => {
    at(from);
    fireEvent.click(await open());
    await screen.findByTitle("Email from Maya Okafor");
    fireEvent.click(screen.getByRole("button", { name: /^Reply/ }));
    typeAndTurn(() => screen.getByRole("textbox", { name: "Message" }), to, from);
    expect(screen.getByTitle("Email from Maya Okafor")).toBeInTheDocument();
  });
  it("keeps a new email open with what's in it", async () => {
    at(820); await open();
    fireEvent.keyDown(window, { key: "c" });
    typeAndTurn(() => within(screen.getByRole("dialog", { name: "New email" })).getByRole("textbox", { name: "Message" }), 744, 820);
  });
  it("keeps a view that's being made", async () => {
    at(820); await open();
    fireEvent.click(screen.getByRole("button", { name: "New view" }));
    typeAndTurn(() => screen.getByRole("textbox", { name: "View name" }), 744, 820);
  });
  it("beside the sidebar on a tablet held upright it's the list or the email, with a way back", async () => {
    at(820);
    fireEvent.click(await open());
    await screen.findByTitle("Email from Maya Okafor");
    fireEvent.click(screen.getByRole("button", { name: /^Back/ }));
    await waitFor(() => expect(screen.queryByTitle("Email from Maya Okafor")).toBeNull());
    expect(screen.getByText("Kick-off next week")).toBeInTheDocument();
  });
});
