/* 0060 Email in Kanbo in the Inbox: the five kinds read as sentences (never an email's subject), "Confirm your
   emailed reply" posts or discards (only while email is on), failures by meta.failure, notes by meta.reason, a
   note with no task opens Settings › Email, and activity.meta is read. */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { InboxView } from "../views/InboxView";
import { parseActivityMeta } from "../../lib/activityMeta";
import { groupOf } from "../../lib/inboxTriage";
import { activityLine } from "../taskDetailHelpers";
import { inboxEverywhere } from "../../lib/businesses";
import { loadEmailStatus, setEmailClientForTests } from "../../lib/emailInKanbo";
import { fakeEmailClient, EMAIL_ON, emailRow } from "../../test/emailFake";
import type { Activity, Task } from "../../data/types";

const task: Task = { id: "t1", title: "Fit-out quote", description: "", status: "todo", priority: "medium", projectId: "p1", assigneeId: "m-self",
  tags: [], dependencies: [], subtasks: [], focusMin: 25, comments: 0, aiScore: 0 };
const iso = (msAgo = 0) => new Date(Date.now() - msAgo).toISOString();
const item = (p: Partial<Activity> & { id: string; kind: Activity["kind"] }): Activity => ({ taskId: "t1", taskTitle: "Fit-out quote", detail: "", createdAt: iso(60_000), ...p });

function inbox(activity: Activity[], extra: Partial<Parameters<typeof InboxView>[0]> = {}) {
  const props = { activity, tasks: [task], onOpen: vi.fn(), onArchive: vi.fn(), onClearAll: vi.fn(), currentUserId: "m-self", onReply: vi.fn(), onOpenEmailSettings: vi.fn(), ...extra };
  return { ...render(<InboxView {...props} />), props };
}
beforeEach(() => localStorage.clear());
afterEach(() => setEmailClientForTests(undefined));

describe("Inbox › email items", () => {
  it("read as sentences with the task's own title", () => {
    inbox([
      item({ id: "a1", kind: "email", detail: "Ana Ruiz" }),
      item({ id: "a2", kind: "email_held", detail: "zed@spam.com" }),
      item({ id: "a3", kind: "email_failed", detail: "ana@client.com", meta: { failure: "send_failed" } }),
      item({ id: "a4", kind: "email_failed", detail: "bo@client.com", meta: { failure: "bounced" } }),
      item({ id: "a5", kind: "email_dropped", taskId: null, taskTitle: "", detail: "not_your_address", meta: { reason: "not_your_address", from: "boss@work.com" } }),
      item({ id: "a6", kind: "email_dropped", detail: "cant_comment", meta: { reason: "cant_comment" } }),
    ]);
    expect(screen.getByRole("button", { name: /Ana Ruiz replied by email on Fit-out quote/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /An email from zed@spam\.com is waiting on Fit-out quote/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Your email to ana@client\.com about Fit-out quote couldn't be sent\. Open the task to retry\./ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Your email to bo@client\.com about Fit-out quote couldn't be delivered\./ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /An email from boss@work\.com to your Kanbo address wasn't added: it isn't one of your addresses\. Add it in Settings › Email\./ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Your reply to “Fit-out quote” wasn't added: you can view that task but not comment on it\./ })).toBeInTheDocument();
  });

  it("held mail and your reply to confirm wait on you; a reply by email is FYI; no inline reply on email items", () => {
    inbox([item({ id: "a1", kind: "email", detail: "Ana" }), item({ id: "a2", kind: "email_held", detail: "z@x.com" })]);
    expect(within(screen.getByRole("region", { name: "FYI" })).getByRole("button", { name: /Ana replied by email/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Reply/ })).toBeNull();
    expect(groupOf(item({ id: "x", kind: "email_reply_held" }), {})).toBe("reply");
    expect(groupOf(item({ id: "x", kind: "email_held" }), {})).toBe("reply");
    expect(groupOf(item({ id: "x", kind: "email_failed" }), {})).toBe("newToYou");
    expect(groupOf(item({ id: "x", kind: "email_dropped" }), {})).toBe("fyi");
  });

  it("an email item opens its task; a note with no task opens Settings › Email while email is on", async () => {
    const f = fakeEmailClient({ email_status: { data: EMAIL_ON } });
    setEmailClientForTests(f.client as never);
    await loadEmailStatus();
    const { props } = inbox([item({ id: "a1", kind: "email", detail: "Ana" }), item({ id: "a5", kind: "email_dropped", taskId: null, taskTitle: "", meta: { reason: "old_address" } })]);
    fireEvent.click(screen.getByRole("button", { name: /Ana replied by email/ }));
    expect(props.onOpen).toHaveBeenCalledWith("t1");
    fireEvent.click(screen.getByRole("button", { name: /Someone emailed your old Kanbo address/ }));
    expect(props.onOpenEmailSettings).toHaveBeenCalled();
  });

  it("Confirm your emailed reply: the held text, then Post", async () => {
    const f = fakeEmailClient({ email_status: { data: EMAIL_ON }, email_decide_reply: { data: { ok: true, status: "posted", commentId: "k1" } } },
      { tables: { task_emails: [emailRow({ id: "e1", kind: "reply", status: "held", held_reason: "unconfirmed", conversation_id: null, body_text: "Yes, go ahead" })] } });
    setEmailClientForTests(f.client as never);
    await loadEmailStatus();
    inbox([item({ id: "a1", kind: "email_reply_held", meta: { emailMessageId: "e1" } })]);
    expect(screen.getByRole("button", { name: /Confirm your emailed reply on Fit-out quote/ })).toBeInTheDocument();
    expect(await screen.findByText("Yes, go ahead")).toBeInTheDocument();
    expect(screen.getByText("Kanbo couldn't confirm this email came from you, so it wasn't added yet.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Post" }));
    await waitFor(() => expect(f.client.rpc).toHaveBeenCalledWith("email_decide_reply", { p_message: "e1", p_post: true }));
    expect(await screen.findByText("Posted as your comment.")).toBeInTheDocument();
  });

  it("…or Discard; losing comment rights says Discard still works", async () => {
    const f = fakeEmailClient({ email_status: { data: EMAIL_ON }, email_decide_reply: (a) => (a as { p_post: boolean }).p_post
      ? { error: { code: "P0001", message: "not authorized" } } : { data: { ok: true, status: "discarded", commentId: null } } },
      { tables: { task_emails: [emailRow({ id: "e1", kind: "reply", status: "held", conversation_id: null, body_text: "Yes" })] } });
    setEmailClientForTests(f.client as never);
    await loadEmailStatus();
    inbox([item({ id: "a1", kind: "email_reply_held", meta: { emailMessageId: "e1" } })]);
    fireEvent.click(await screen.findByRole("button", { name: "Post" }));
    expect(await screen.findByText(/can't comment on that task any more\. You can still discard/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(await screen.findByText("Discarded.")).toBeInTheDocument();
  });

  it("while email is off: the sentence only, nothing asked", async () => {
    const f = fakeEmailClient();
    setEmailClientForTests(f.client as never);
    await loadEmailStatus();
    inbox([item({ id: "a1", kind: "email_reply_held", meta: { emailMessageId: "e1" } })]);
    expect(screen.getByRole("button", { name: /Confirm your emailed reply/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Post" })).toBeNull();
    expect(f.calls.map((c) => c.fn)).toEqual(["email_status"]);
  });
});

describe("activity.meta and the task timeline", () => {
  it("reads the email keys", () => {
    expect(parseActivityMeta({ email_message_id: "e1", conversation_id: "c1", from: "a@b.co", reason: "empty", failure: "stuck" }))
      .toEqual({ emailMessageId: "e1", conversationId: "c1", from: "a@b.co", reason: "empty", failure: "stuck" });
    expect(parseActivityMeta({ reason: "whatever", failure: "nope" })).toBeUndefined();
  });
  it("a note with no task shows in every business's Inbox, like an integration notice", () => {
    const note = item({ id: "n1", kind: "email_dropped", taskId: null, meta: { reason: "too_many" } });
    expect(inboxEverywhere([note], [], [])).toEqual([note]);
  });
  it("timeline lines", () => {
    expect(activityLine({ kind: "email", detail: "Ana" })).toBe("Ana replied by email");
    expect(activityLine({ kind: "email_failed", detail: "a@b.co", meta: { failure: "complained" } })).toBe("Your email to a@b.co couldn't be delivered");
  });
});
