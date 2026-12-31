/* Report and Block where they're met in Kanbo: a task, its comments and files, a document, a project and its updates, the Inbox,
   the history, Settings and a teammate's page. Without update 0064 none of it shows. */
import { act, cleanup, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthProvider } from "../../auth/AuthProvider";
import { MEMBERS, PROJECTS } from "../../data/data";
import { store } from "../../data/store";
import type { Activity, Attachment, Comment, Kudos, Project, StatusUpdate, Task, WorkspaceMember } from "../../data/types";
import { resetDemoDocs } from "../../lib/docs";
import { resetSafety, useSafetyAsk, type SafetyAsk } from "../../lib/safety";
import * as momentum from "../../lib/momentum";
import { DocPage } from "../docs/DocPage";
import { KudosButton } from "../momentum/KudosButton";
import { useWorkspaceKudos } from "../momentum/useKudos";
import { AiFlag, Vellum } from "../primitives";
import { ProjectActions } from "../project/ProjectHeader";
import { SettingsModal } from "../SettingsModal";
import { TaskDetail, type TaskDetailProps } from "../TaskDetail";
import { ToastProvider } from "../Toast";
import { UpdateCard } from "../updates/UpdateCard";
import { InboxView } from "../views/InboxView";

/** (not written out: the list itself is fingerprints, too) */
const SLUR = "jrgonpx".replace(/[a-z]/g, (c) => String.fromCharCode(((c.charCodeAt(0) - 97 + 13) % 26) + 97));
let asked: SafetyAsk | null = null;
function Asked() { asked = useSafetyAsk(); return null; }
const target = () => (asked?.kind === "report" ? asked.target : null);
const off = () => act(() => resetSafety({ on: false }));

const spies: { mockRestore(): void }[] = [];
const spy = <T extends { mockRestore(): void }>(s: T): T => { spies.push(s); return s; };
beforeEach(() => { resetSafety(); asked = null; localStorage.clear(); sessionStorage.clear(); resetDemoDocs(); });
afterEach(() => { cleanup(); spies.splice(0).forEach((s) => s.mockRestore()); resetSafety(); });

const TASK: Task = { id: "t1", title: "Order the new sign", description: "", status: "todo", priority: "medium", projectId: "p1", assigneeId: "u1", tags: [], dependencies: [], subtasks: [], focusMin: 25, comments: 3, aiScore: 0, workspaceId: "w1" };
const member = (userId: string, name: string): WorkspaceMember => ({ id: `wm-${userId}`, workspaceId: "w1", userId, email: `${userId}@acme.example`, name, role: "member", status: "active" });
const said = (id: string, authorId: string, authorName: string, body: string, parentId?: string): Comment => ({ id, taskId: "t1", authorId, authorName, body, createdAt: `2026-12-30T10:0${id.slice(1)}:00Z`, ...(parentId ? { parentId } : {}) });
const THREAD = [said("c1", "u2", "Tom Okoro", "Nobody asked you."), said("c2", "u1", "Ada Park", "Steady on."), said("c3", "u3", "Bea Hall", "I agree with Ada.", "c1")];
const FILES: Attachment[] = [
  { id: "f1", taskId: "t1", name: "sign.pdf", path: "u2/t1/sign.pdf", size: 1000, mime: "application/pdf", createdAt: "2026-12-30T10:00:00Z", userId: "u2" },
  { id: "f2", taskId: "t1", name: "mine.pdf", path: "u1/t1/mine.pdf", size: 1000, mime: "application/pdf", createdAt: "2026-12-30T10:00:00Z", userId: "u1" },
];
/** (the demo lets everybody take away every file) */
const signedIn = () => { const own = store as { configured: boolean }, was = own.configured; own.configured = true; spies.push({ mockRestore: () => { own.configured = was; } }); };
async function panel(over: Partial<TaskDetailProps> = {}) {
  spy(vi.spyOn(store, "listComments")).mockImplementation(async () => [...THREAD]);
  spy(vi.spyOn(store, "listAttachments")).mockImplementation(async () => [...FILES]);
  const props: TaskDetailProps = {
    taskId: "t1", tasks: [TASK], tags: {}, activity: [], members: [member("u1", "Ada Park"), member("u2", "Tom Okoro"), member("u3", "Bea Hall")], currentUserId: "u1",
    onClose: vi.fn(), onToggle: vi.fn(), onPatch: vi.fn(), onDelete: vi.fn(), onToggleSubtask: vi.fn(), onAddSubtask: vi.fn(), onCreateTag: vi.fn(), onDeleteTag: vi.fn(), onAddComment: vi.fn(async () => null), onFocus: vi.fn(), ...over,
  };
  render(<ToastProvider><TaskDetail {...props} /><Asked /></ToastProvider>);
  await act(async () => {});
  return props;
}

describe("a task", () => {
  it("others' comments and files can be reported, not your own", async () => {
    signedIn(); await panel();
    fireEvent.click(await screen.findByRole("button", { name: "Report Tom Okoro’s comment" }));
    expect(target()).toEqual({ type: "comment", id: "c1", workspaceId: "w1", userId: "u2", name: "Tom Okoro", text: "Nobody asked you." });
    expect(screen.queryByRole("button", { name: "Report Ada Park’s comment" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Report sign.pdf" }));
    expect(target()).toMatchObject({ type: "file", id: "f1", workspaceId: "w1", text: "sign.pdf" });
    expect(screen.queryByRole("button", { name: "Report mine.pdf" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Report task" }));
    expect(target()).toEqual({ type: "task", id: "t1", workspaceId: "w1", text: "Order the new sign" });
  });
  it("shows nothing of it until 0064 has run", async () => {
    off(); await panel({ moderates: true });
    await screen.findByText("Nobody asked you.");
    expect(screen.queryAllByRole("button", { name: /^(Report|Remove) / })).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    expect(screen.queryByRole("menuitem", { name: "Report task" })).toBeNull();
  });
  it("somebody's own space has nobody to report to it for", async () => {
    await panel({ tasks: [{ ...TASK, workspaceId: undefined }] });
    await screen.findByText("Nobody asked you.");
    expect(screen.queryAllByRole("button", { name: /^Report / })).toHaveLength(0);
  });
  it("an owner or an admin takes a comment away for everyone; the replies to it stay", async () => {
    await panel({ moderates: true });
    const gone = spy(vi.spyOn(store, "deleteComment")).mockResolvedValue(undefined);
    const ask = spy(vi.spyOn(window, "confirm")).mockReturnValue(true);
    fireEvent.click(await screen.findByRole("button", { name: "Remove Tom Okoro’s comment" }));
    expect(ask).toHaveBeenCalledWith("Remove Tom Okoro's comment for everyone? This can't be undone.");
    expect(gone).toHaveBeenCalledWith("c1");
    expect(screen.queryByText("Nobody asked you.")).toBeNull();
    expect(screen.getByText("I agree with Ada.")).toBeInTheDocument();
    await act(async () => {});
  });
  it("…and it's all as it was when that didn't work", async () => {
    const props = await panel({ moderates: true });
    spy(vi.spyOn(store, "deleteComment")).mockRejectedValue(new Error("no"));
    spy(vi.spyOn(window, "confirm")).mockReturnValue(true);
    fireEvent.click(await screen.findByRole("button", { name: "Remove Tom Okoro’s comment" }));
    expect(await screen.findByText("Couldn't delete the comment.")).toBeInTheDocument();
    expect(screen.getByText("Nobody asked you.")).toBeInTheDocument();
    expect(props.onPatch).toHaveBeenLastCalledWith("t1", { comments: 3 });
  });
  it("anybody else can't", async () => {
    await panel();
    await screen.findByText("Nobody asked you.");
    expect(screen.queryByRole("button", { name: /^Remove / })).toBeNull();
  });
  it("what somebody you've blocked wrote is folded away, their reactions and all; your own never is", async () => {
    resetSafety({ blocked: new Set(["u1", "u2"]) });
    await panel();
    expect(await screen.findByText("Comment from someone you blocked")).toBeInTheDocument();
    expect(screen.queryByText("Nobody asked you.")).toBeNull();
    expect(screen.getByText("Steady on.")).toBeInTheDocument();
    expect(screen.getByText("I agree with Ada.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show" }));
    expect(screen.getByText("Nobody asked you.")).toBeInTheDocument();
  });
  it("a comment with a slur in it isn't sent, and stays in the box", async () => {
    const props = await panel();
    const box = screen.getByLabelText("Add a comment") as HTMLTextAreaElement, words = `What a ${"jrgonpx".replace(/[a-z]/g, (c) => String.fromCharCode(((c.charCodeAt(0) - 97 + 13) % 26) + 97))}`;
    fireEvent.change(box, { target: { value: words } });
    await act(async () => { fireEvent.keyDown(box, { key: "Enter", metaKey: true }); });
    expect(props.onAddComment).not.toHaveBeenCalled();
    expect(box.value).toBe(words);
    expect(await screen.findByText("There's a word in that we don't allow in Kanbo. Change it, then send it again.")).toBeInTheDocument();
  });
});

describe("a project, its updates and its documents", () => {
  const LAUNCH = PROJECTS.find((p) => p.id === "p-launch")!;
  const U: StatusUpdate = { id: "su-1", projectId: "p-launch", workspaceId: "ws", status: "at_risk", summary: "Hero waits on copy.", createdAt: "2026-12-29T10:00:00Z", authorId: "m-3" };
  const card = (o: Partial<React.ComponentProps<typeof UpdateCard>> = {}) => render(<><ul><li><UpdateCard update={U} me="m-self" canWrite lead={false} conversation people={[{ id: "m-3", name: "Sana Rao" }]}
    thread={{ comments: [{ id: "uc1", updateId: "su-1", authorId: "m-1", authorName: "Maya Lin", body: "Which copy?", mentions: [], createdAt: "2026-12-29T11:00:00Z", editedAt: null }, { id: "uc2", updateId: "su-1", authorId: "m-self", authorName: "Daniel Okai", body: "Mine.", mentions: [], createdAt: "2026-12-29T12:00:00Z", editedAt: null }], reactions: {}, seenBy: [] }}
    onEdit={vi.fn(async () => true)} onDelete={vi.fn()} {...o} /></li></ul><Asked /></>);

  it("somebody else's update and reply can be reported, not your own", () => {
    const { unmount } = card();
    fireEvent.click(screen.getByRole("button", { name: "Update actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Report update" }));
    expect(target()).toEqual({ type: "update", id: "su-1", workspaceId: "ws", text: "Hero waits on copy.", userId: "m-3", name: "Sana Rao" });
    const more = screen.queryByRole("button", { name: /repl(y|ies)/i });
    if (more) fireEvent.click(more);
    fireEvent.click(screen.getByRole("button", { name: "Report Maya Lin's reply" }));
    expect(target()).toEqual({ type: "update_comment", id: "uc1", workspaceId: "ws", text: "Which copy?", userId: "m-1", name: "Maya Lin" });
    expect(screen.queryByRole("button", { name: "Report Daniel Okai's reply" })).toBeNull();
    unmount();
    card({ me: "m-3" });
    fireEvent.click(screen.getByRole("button", { name: "Update actions" }));
    expect(screen.queryByRole("menuitem", { name: "Report update" })).toBeNull();
  });
  it("the project itself, from its menu", () => {
    render(<><ProjectActions project={{ ...LAUNCH, description: "All of it" } as Project} tasks={[]} statusUpdates={[]} canManage={false} readOnly={false} onTab={vi.fn()} /><Asked /></>);
    fireEvent.click(screen.getByRole("button", { name: "Project actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Report project" }));
    expect(target()).toEqual({ type: "project", id: "p-launch", text: `${LAUNCH.name}\n\nAll of it`, workspaceId: LAUNCH.workspaceId ?? null });
  });
  it("a document, with what it says now", async () => {
    render(<><DocPage project={LAUNCH} docId="doc-launch-brief" members={MEMBERS} tasks={[]} currentUserId="m-self" readOnly={false} onBack={vi.fn()} onMakeTask={vi.fn()} onOpenTask={vi.fn()} /><Asked /></>);
    await screen.findByRole("textbox", { name: "Title" });
    fireEvent.click(screen.getByRole("button", { name: "More for this doc" }));
    fireEvent.click(within(await screen.findByRole("menu")).getByRole("menuitem", { name: "Report doc" }));
    expect(target()).toMatchObject({ type: "doc", id: "doc-launch-brief", workspaceId: LAUNCH.workspaceId ?? null, userId: undefined, name: undefined });      // (your own, though others may have written in it)
    expect(target()?.text).toMatch(/^Launch brief\n[^#>*]/);      // (its words, without marks for headings and the like)
    cleanup();
    render(<><DocPage project={LAUNCH} docId="doc-launch-brief" members={MEMBERS} tasks={[]} currentUserId="m-3" readOnly={false} onBack={vi.fn()} onMakeTask={vi.fn()} onOpenTask={vi.fn()} /><Asked /></>);
    await screen.findByRole("textbox", { name: "Title" });
    fireEvent.click(screen.getByRole("button", { name: "More for this doc" }));
    fireEvent.click(within(await screen.findByRole("menu")).getByRole("menuitem", { name: "Report doc" }));
    expect(target()).toMatchObject({ type: "doc", userId: "m-self", name: "Daniel Okai" });
  });
});

describe("what the AI wrote", () => {
  it("can be reported from beside it, with its words and nothing around them", () => {
    render(<><Vellum provenance={{ summary: "from this week's changes" }}><p>The meeting is on Tuesday.</p></Vellum><Asked /></>);
    fireEvent.click(screen.getByRole("button", { name: "Report what the AI wrote" }));
    expect(target()).toEqual({ type: "ai_answer", text: "The meeting is on Tuesday." });
  });
  it("takes what's typed in a draft, or the words it's given", () => {
    render(<><Vellum><textarea defaultValue="We're on track." aria-label="Draft" /></Vellum><AiFlag text={"Question: when?\n\nAnswer: Tuesday"} /><Asked /></>);
    fireEvent.change(screen.getByLabelText("Draft"), { target: { value: "We're nearly on track." } });
    const [inside, given] = screen.getAllByRole("button", { name: "Report what the AI wrote" });
    fireEvent.click(inside); expect(target()?.text).toBe("We're nearly on track.");
    fireEvent.click(given); expect(target()?.text).toBe("Question: when?\n\nAnswer: Tuesday");
  });
  it("isn't the words around it: a plan's tasks are further down the page than the line that says the AI wrote them", () => {
    render(<><Vellum said={"Order the sign\nHang it"}><p>Kanbo wrote this from your goal.</p></Vellum><Asked /></>);
    fireEvent.click(screen.getByRole("button", { name: "Report what the AI wrote" }));
    expect(target()).toEqual({ type: "ai_answer", text: "Order the sign\nHang it" });
  });
  it("has no button when it's somewhere else, nor before 0064", () => {
    const { rerender } = render(<Vellum flag={false}><p>Hello</p></Vellum>);
    expect(screen.queryByRole("button")).toBeNull();
    off();
    rerender(<Vellum><p>Hello</p></Vellum>);
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("kudos", () => {
  const TASK_DONE = { id: "t-24", title: "Record product demo video", status: "done" as const, assigneeId: "m-2", workspaceId: "ws-foundrise" };
  const kudo = (id: string, fromUser: string): Kudos => ({ id, taskId: "t-24", workspaceId: "ws-foundrise", fromUser, toUser: "m-self", emoji: "🎉", note: null, createdAt: "2026-12-30T10:00:00Z" });
  it("a note with a word that isn't allowed isn't sent, and says so until it's changed", async () => {
    const give = spy(vi.spyOn(momentum, "giveKudos"));
    render(<KudosButton task={TASK_DONE} currentUserId="m-self" recipientName="Theo Vance" kudos={[]} />);
    const btn = screen.getByRole("button", { name: /Kudos for Theo/ });
    fireEvent.contextMenu(btn);
    const dlg = screen.queryByRole("dialog") ?? (fireEvent.click(screen.getByRole("button", { name: /note|Pick/i })), screen.getByRole("dialog"));
    const note = within(dlg).getByRole("textbox");
    fireEvent.change(note, { target: { value: `You ${SLUR}` } });
    fireEvent.click(within(dlg).getByRole("button", { name: "Send kudos" }));
    expect(within(dlg).getByRole("alert")).toHaveTextContent("There's a word in that we don't allow in Kanbo.");
    expect(give).not.toHaveBeenCalled();
    fireEvent.change(note, { target: { value: "Lovely work" } });
    expect(within(dlg).queryByRole("alert")).toBeNull();
  });
  it("from somebody you've blocked aren't counted or shown", async () => {
    spy(vi.spyOn(momentum, "listKudos")).mockResolvedValue([kudo("k1", "m-1"), kudo("k2", "m-3")]);
    const { result } = renderHook(() => useWorkspaceKudos("ws-foundrise"));
    await vi.waitFor(() => expect(result.current.kudos.map((k) => k.id)).toEqual(["k1", "k2"]));
    const all = result.current.kudos;
    act(() => resetSafety({ blocked: new Set(["m-1"]) }));
    expect(result.current.kudos.map((k) => k.id)).toEqual(["k2"]);
    act(() => resetSafety());
    expect(result.current.kudos).toBe(all);          // (nobody blocked: the very same list, so nothing is drawn again)
  });
});

describe("the Inbox", () => {
  const row: Activity = { id: "a1", taskId: null as unknown as string, taskTitle: "A comment", kind: "report", detail: "Rude, hateful or bullying", createdAt: "2026-12-31T04:00:00Z", meta: { reportId: "r1", workspaceId: "ws" } } as unknown as Activity;
  it("says something was reported, and opens the reports", () => {
    const onOpenReport = vi.fn();
    render(<InboxView activity={[row]} tasks={[]} onOpen={vi.fn()} onArchive={vi.fn()} onClearAll={vi.fn()} onOpenReport={onOpenReport} />);
    const line = screen.getByRole("button", { name: /A comment was reported/ });
    expect(screen.getByText(/Rude, hateful or bullying/)).toBeInTheDocument();
    fireEvent.click(line);
    expect(onOpenReport).toHaveBeenCalledWith(expect.objectContaining({ id: "a1", kind: "report" }));
  });
});

describe("Settings", () => {
  const settings = (o: Partial<Parameters<typeof SettingsModal>[0]> = {}) => render(<AuthProvider><ToastProvider><SettingsModal open onClose={vi.fn()} initial={{ firstName: "Ada", lastName: "Park", pronouns: "", avatarUrl: null }} email="ada@acme.example" color="#7655f8"
    onUpload={vi.fn(async () => "")} onSave={vi.fn(async () => {})} onExport={vi.fn()} onDeleteAccount={vi.fn(async () => {})} {...o} /></ToastProvider></AuthProvider>);
  const nav = (name: string) => screen.queryAllByRole("tab", { name });
  it("lists who you've blocked, and unblocks them there", async () => {
    const maya = MEMBERS.find((m) => m.name === "Maya Lin")!;
    resetSafety({ blocked: new Set([maya.id, "somebody-who-left"]) });
    settings({ section: "account" });
    expect(await screen.findByText("Report and block")).toBeInTheDocument();
    expect(screen.getByText("Someone you no longer work with")).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Unblock Maya Lin" })); });
    expect(screen.queryByRole("button", { name: "Unblock Maya Lin" })).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Unblock Someone you no longer work with" })); });
    expect(screen.getByText("Nobody blocked")).toBeInTheDocument();
  });
  it("has a Report for whatever has none of its own: in the workspace you're in, or to Kanbo", async () => {
    const { unmount } = settings({ section: "account", slack: { workspaceId: "ws", workspaceName: "Northwind Studio" } });
    render(<Asked />);
    fireEvent.click(await screen.findByRole("button", { name: "Report" }));
    expect(target()).toEqual({ type: "other", workspaceId: "ws", workspaceName: "Northwind Studio" });
    unmount();
    settings({ section: "account" });
    fireEvent.click(await screen.findByRole("button", { name: "Report" }));
    expect(target()).toEqual({ type: "other", workspaceId: null, workspaceName: undefined });
  });
  it("says nothing about blocking before 0064", async () => {
    resetSafety({ on: false });
    settings({ section: "account" });
    expect(screen.queryByText("Report and block")).toBeNull();
  });
  it("has Reports for an owner or an admin, and nobody else", () => {
    const { unmount } = settings({ isAdmin: true, renderReports: () => <p>the reports</p>, section: "reports" });
    expect(nav("Reports").length).toBeGreaterThan(0);
    expect(screen.getByText("the reports")).toBeInTheDocument();
    unmount();
    settings({ isAdmin: false, renderReports: () => <p>the reports</p> });
    expect(nav("Reports")).toHaveLength(0);
  });
});
