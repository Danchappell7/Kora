/* "Former member" (0067): what somebody who has deleted their account leaves with the team has this for a name. Wherever
   it shows it's whole, with a grey face, and there's nobody behind it. */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Activity, ApprovalWithTask, AuditEvent, StatusUpdate, Task } from "../data/types";
import { MEMBERS } from "../data/data";
import { store } from "../data/store";
import { auditParts, AUDIT_ACTOR_KANBO, listAuditEvents, type AuditPart } from "../lib/audit";
import { firstNameOf, FORMER_MEMBER, isFormer } from "../lib/formerMember";
import { actorList } from "../lib/inboxTriage";
import { resetSafety, useSafetyAsk, type SafetyAsk } from "../lib/safety";
import type { UpdateThread } from "../lib/updateConversation";
import { ApprovalsInboxGroup } from "./approvals/ApprovalsInboxGroup";
import { HistoryLog } from "./bin/HistoryLog";
import * as audit from "../lib/audit";
import { PersonFace } from "./primitives";
import { TaskDetail } from "./TaskDetail";
import { activityLine } from "./taskDetailHelpers";
import { UpdateCard } from "./updates/UpdateCard";
import { InboxView } from "./views/InboxView";

const NOW = new Date().toISOString(), OLD = "2026-09-20T10:00:00.000Z";
const task = { id: "t1", title: "Q3 budget", description: "", projectId: "p-launch", workspaceId: "ws-foundrise", status: "todo", priority: "medium", assigneeId: "m-self", tags: [], dependencies: [], subtasks: [], focusMin: 25, comments: 1, aiScore: 0 } as Task;
const face = (el: Element | null | undefined) => el?.querySelector('[data-face="gone"]') ?? null;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
let asked: SafetyAsk | null = null;
const Asked = () => { asked = useSafetyAsk(); return null; };
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); resetSafety(); asked = null; });

describe("the name", () => {
  it("has no first word", () => {
    expect([firstNameOf("Former member"), firstNameOf(" Former member "), firstNameOf("Maya Lin"), firstNameOf("Former Person")]).toEqual(["Former member", "Former member", "Maya", "Former"]);
    expect([isFormer("Former member"), isFormer("former member of staff"), isFormer(null), isFormer(undefined)]).toEqual([true, false, false, false]);
    expect(actorList(["Maya Lin", FORMER_MEMBER])).toBe("Maya and Former member");
  });
  it("has a grey face with its initials, said by nobody; no name has none", () => {
    const { container, rerender } = render(<PersonFace id={null} name={FORMER_MEMBER} />);
    expect(face(container)).toHaveTextContent("FM"); expect(face(container)).toHaveAttribute("aria-hidden", "true"); expect(face(container)).toHaveStyle({ background: "var(--surface-2)" });
    rerender(<PersonFace id="m-1" name="Maya Lin" />); expect(face(container)).toBeNull(); expect(container).not.toBeEmptyDOMElement();
    rerender(<PersonFace id={null} name={undefined} />); expect(container).toBeEmptyDOMElement();
  });
});

describe("in a task", () => {
  it("a comment and a line of history keep their place, and reporting the comment names nobody to block", async () => {
    const comments = vi.spyOn(store, "listComments").mockResolvedValue([{ id: "c1", taskId: "t1", authorId: null as unknown as string, authorName: FORMER_MEMBER, body: "The invoice is in the folder.", createdAt: NOW, mentions: [], reactions: {} }]);
    const events = vi.spyOn(store, "listTaskEvents").mockResolvedValue([{ id: "e1", actorName: FORMER_MEMBER, field: "status", oldValue: "todo", newValue: "progress", createdAt: NOW }]);
    render(<><TaskDetail taskId="t1" tasks={[task]} tags={{}} activity={[{ id: "a1", taskId: "t1", taskTitle: "Q3 budget", kind: "comment", detail: FORMER_MEMBER, createdAt: NOW, readAt: NOW }]} members={[]} currentUserId="m-self"
      onClose={vi.fn()} onToggle={vi.fn()} onPatch={vi.fn()} onDelete={vi.fn()} onToggleSubtask={vi.fn()} onAddSubtask={vi.fn()} onCreateTag={vi.fn()} onDeleteTag={vi.fn()} onAddComment={vi.fn(async () => null)} onFocus={vi.fn()} /><Asked /></>);
    await settle();
    const row = (await screen.findByText("The invoice is in the folder.")).closest<HTMLElement>(".ktd-c")!;
    expect(face(row)).toHaveTextContent("FM"); expect(within(row).getByText(FORMER_MEMBER)).toBeInTheDocument(); expect(within(row).getByRole("button", { name: "Reply to Former member" })).toBeInTheDocument();
    expect(screen.getByText(/changed status to In progress/)).toHaveTextContent("Former member changed status to In progress");
    fireEvent.click(within(row).getByRole("button", { name: "Report Former member’s comment" }));
    expect(asked).toMatchObject({ kind: "report", target: { type: "comment", id: "c1", userId: null, name: FORMER_MEMBER } });
    // and nobody to mention
    fireEvent.change(screen.getByLabelText("Add a comment"), { target: { value: "@Form", selectionStart: 5 } });
    expect(screen.queryByRole("listbox", { name: "Teammates to mention" })).toBeNull();
    comments.mockRestore(); events.mockRestore();
  });
  it("a notice in its activity is about them, not a quote", () => {
    expect(activityLine({ kind: "comment", detail: FORMER_MEMBER }, ["Maya Lin"])).toBe("Former member commented");
    expect(activityLine({ kind: "mention", detail: FORMER_MEMBER })).toBe("Former member mentioned you");
  });
});

describe("in the Inbox", () => {
  const item = (o: Partial<Activity>): Activity => ({ id: "a1", taskId: "t1", taskTitle: "Q3 budget", kind: "comment", detail: FORMER_MEMBER, createdAt: OLD, readAt: NOW, ...o });
  const inbox = (activity: Activity[], o: Partial<Parameters<typeof InboxView>[0]> = {}) => render(<InboxView activity={activity} tasks={[task]} onOpen={vi.fn()} onArchive={vi.fn()} onClearAll={vi.fn()} currentUserId="m-self" {...o} />);
  it("a comment is theirs, however old, and never one of your own", () => {
    const { container } = inbox([item({})]);
    expect(screen.getByRole("button", { name: /Former member commented on Q3 budget/ })).toBeInTheDocument(); expect(screen.queryByText(/You commented/)).toBeNull();
    expect(container.querySelector(".kinbox-av")).toHaveTextContent("FM");
  });
  it("comments folded together say the whole of it", () => {
    inbox([item({ id: "a2", detail: "Maya Lin" }), item({})]);
    expect(screen.getByText(/2 comments on/)).toHaveTextContent("from Maya and Former member");
  });
  it("answering a mention is a plain comment: nobody hears of it, even if somebody calls themselves that", async () => {
    MEMBERS.push({ ...MEMBERS.find((m) => m.id === "m-1")!, id: "m-joker", name: FORMER_MEMBER, email: "ada@people.example" });
    try {
      const onReply = vi.fn().mockResolvedValue({ id: "c-9" });
      inbox([item({ kind: "mention" })], { onReply });
      const row = screen.getByRole("button", { name: /Former member mentioned you in Q3 budget/ }); act(() => row.focus());
      fireEvent.keyDown(row, { key: "r" });
      const box = await screen.findByRole("textbox", { name: "Reply" });
      expect(screen.getByText("Posts a comment on the task")).toBeInTheDocument();
      fireEvent.change(box, { target: { value: "Done" } }); fireEvent.click(screen.getByRole("button", { name: /^Send/ }));
      await waitFor(() => expect(onReply).toHaveBeenCalledWith("t1", "Done", undefined));
    } finally { MEMBERS.pop(); }
  });
  it("an approval they asked for says who, and that nobody waits to read the answer", () => {
    const a = { id: "ap1", taskId: "t1", workspaceId: "ws-foundrise", requestedBy: null, requestedByName: null, title: "Q3 budget", note: null, attachmentId: null, status: "pending", rule: "any", createdAt: NOW, resolvedAt: null, resolvedBy: null,
      reviewers: [{ userId: "m-self", name: "Daniel Okai", decision: null, comment: null, decidedAt: null }], task } as unknown as ApprovalWithTask;
    render(<ApprovalsInboxGroup approvals={[a]} projects={[]} members={MEMBERS} currentUserId="m-self" onOpenTask={() => {}} />);
    const row = screen.getByRole("button", { name: /Former member asked for your approval on Q3 budget/ });
    fireEvent.keyDown(row, { key: "c" });
    expect(screen.getByRole("textbox", { name: "What needs to change?" })).toBeInTheDocument();
  });
});

describe("in a project update", () => {
  const u: StatusUpdate = { id: "su", projectId: "p-a", workspaceId: "ws", status: "on_track", summary: "Going well.", createdAt: NOW, authorId: null } as StatusUpdate;
  const thread: UpdateThread = { comments: [{ id: "uc", updateId: "su", authorId: null, authorName: FORMER_MEMBER, body: "Agreed.", mentions: [], createdAt: NOW, editedAt: null }], reactions: {}, seenBy: [] };
  it("the update and its replies: a grey face, the whole name, and nobody to hear of an answer", () => {
    const sure = vi.spyOn(window, "confirm").mockReturnValue(false);
    const { container } = render(<><ul><li><UpdateCard update={u} me="m-self" canWrite lead thread={thread} conversation people={[{ id: "m-1", name: "Maya Lin" }]} defaultOpen /></li></ul><Asked /></>);
    expect(face(container.querySelector(".kpj-history-by"))).toHaveTextContent("FM");
    const reply = within(screen.getByRole("list", { name: "Replies" })).getByRole("listitem");
    expect(face(reply)).toHaveTextContent("FM"); expect(within(reply).getByText(FORMER_MEMBER)).toBeInTheDocument();
    expect(screen.queryByText(/hears about it/)).toBeNull();
    fireEvent.click(within(reply).getByRole("button", { name: "Remove Former member's reply" })); expect(sure).toHaveBeenCalledWith("Remove Former member's reply? This can't be undone.");
    fireEvent.click(within(reply).getByRole("button", { name: "Report Former member's reply" })); expect(asked).toMatchObject({ target: { userId: null, name: FORMER_MEMBER } });
    sure.mockRestore();
  });
});

describe("in the workspace's history", () => {
  const ev = (o: Partial<AuditEvent>): AuditEvent => ({ id: "e1", workspaceId: "ws-foundrise", actorId: null, actorName: FORMER_MEMBER, action: "task.deleted", targetKind: "task", targetId: "t1", targetTitle: "Old brief", detail: {}, createdAt: NOW, ...o });
  const says = (e: AuditEvent) => auditParts(e).map((p: AuditPart) => (typeof p === "string" ? p : p.strong)).join("");
  it("reads as a sentence, whoever is gone", () => {
    expect(says(ev({}))).toBe("Former member deleted the task “Old brief”");
    const joined = { action: "member.joined", targetKind: "member", targetId: "u-ada", targetTitle: FORMER_MEMBER, detail: { role: "member" } } as const;
    expect(says(ev(joined))).toBe("Former member joined the workspace as a member");
    expect(says(ev({ ...joined, actorId: "m-1", actorName: "Maya Lin" }))).toBe("Maya Lin added Former member as a member");
    expect(says(ev({ action: "member.removed", targetKind: "member", targetId: "u-ada", targetTitle: FORMER_MEMBER, detail: { account_deleted: true }, actorName: "Kanbo" }))).toBe("Former member left: their account was deleted");
  });
  it("has their initials, not Kanbo's mark: Kanbo did what it did itself, and that's a choice of its own", async () => {
    const list = vi.spyOn(audit, "listAuditEvents").mockResolvedValue({ events: [ev({}), ev({ id: "e2", actorName: "Kanbo", targetTitle: "Older brief" })], next: null });
    render(<HistoryLog workspaceId="ws-foundrise" workspaceName="Foundrise" members={MEMBERS} currentUserId="m-self" canSeeAll />);
    const theirs = (await screen.findByText(/“Old brief”/)).closest("li")!, its = screen.getByText(/“Older brief”/).closest("li")!;
    expect(theirs.querySelector(".khist-av")).toHaveTextContent("FM"); expect(theirs.querySelector('[data-kind="kanbo"]')).toBeNull(); expect(its.querySelector('[data-kind="kanbo"]')).not.toBeNull();
    list.mockRestore();
    expect((await listAuditEvents({ workspaceId: "ws-foundrise", actorId: AUDIT_ACTOR_KANBO })).events.every((e) => e.actorName === "Kanbo")).toBe(true);
  });
});
