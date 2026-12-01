/* 0060 Email in Kanbo · the task panel's Email section: nothing before 0060 (or while it's off), the email a
   task was made from, a conversation, held mail only for those who can decide, compose only with canSend,
   the business_off hint, the reply prefill, compose checks, statuses, Retry with the row's request_id,
   delete rights, "from <sender>" file chips and the "via email" label on comments. */
import { describe, it, expect, vi, afterEach } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { TaskEmailSection } from "./TaskEmailSection";
import { TaskDetail, type TaskDetailProps } from "../TaskDetail";
import { checkDraft, splitAddresses } from "./EmailComposer";
import { loadEmailStatus, setEmailClientForTests } from "../../lib/emailInKanbo";
import { store } from "../../data/store";
import { fakeEmailClient, EMAIL_ON, emailRow } from "../../test/emailFake";
import type { Task } from "../../data/types";

const RIGHTS = { canRead: true, canSend: true, sendBlock: null, canDecideHeld: true, canDeleteAny: false, isBusinessOwner: false };
const CONV = { id: "c1", task_id: "t1", workspace_id: "w1", subject: "Quote for the fit-out", participants: ["ana@client.com"], auto_participants: ["bo@client.com"], created_by: "u1", created_at: "2026-12-01T09:00:00Z", last_message_at: null };
const ORIGINAL = emailRow({ id: "o1", kind: "original", conversation_id: null, from_address: "ann@me.com", from_name: "Ann", to_addresses: ["task-x@reply.kanbo.co.uk"], subject: "Invoice", body_text: "Please pay this", attachment_ids: ["f1"], skipped_attachments: [{ name: "run.exe", size: 10, reason: "blocked" }], verified: false });
const OUT = emailRow({ id: "s1", kind: "outbound", status: "sent", from_name: "Ann Smith", sender_user_id: "u1", to_addresses: ["ana@client.com"], cc_addresses: ["cy@client.com"], body_text: "Here's the quote", request_id: "r-1", created_at: "2026-12-01T09:01:00Z" });
const IN = emailRow({ id: "i1", kind: "inbound", status: "shown", from_address: "ana@client.com", from_name: "Ana", body_text: "Looks good", verified: false, created_at: "2026-12-01T10:00:00Z" });
const HELD = emailRow({ id: "h1", kind: "inbound", status: "held", held_reason: "stranger", from_address: "zed@spam.com", body_text: "Buy now", created_at: "2026-12-01T11:00:00Z" });

async function on(rights: object = RIGHTS, messages = [ORIGINAL, OUT, IN, HELD], extra: Parameters<typeof fakeEmailClient>[0] = {}, invoke?: NonNullable<Parameters<typeof fakeEmailClient>[1]>["invoke"]) {
  const convs = messages.some((m) => m.conversation_id === "c1") ? [CONV] : [];
  const f = fakeEmailClient({ email_status: { data: EMAIL_ON }, email_task_rights: { data: rights }, ...extra },
    { tables: { email_conversations: convs, task_emails: messages }, invoke });
  setEmailClientForTests(f.client as never);
  await loadEmailStatus();
  return f;
}
const files = [{ id: "f1", name: "invoice.pdf", url: "https://x.test/f1" }];
let spies: { mockRestore: () => void }[] = [];
afterEach(() => { setEmailClientForTests(undefined); spies.forEach((s) => s.mockRestore()); spies = []; });
const commentsAre = (cs: Awaited<ReturnType<typeof store.listComments>>) => { const s = vi.spyOn(store, "listComments").mockResolvedValue(cs); spies.push(s); };

describe("TaskEmailSection", () => {
  it("shows the email a task was made from, with its file chip, what wasn't added and the unconfirmed badge", async () => {
    await on();
    render(<TaskEmailSection taskId="t1" currentUserId="u1" files={files} />);
    const card = await screen.findByRole("article", { name: "Made from an email" });
    expect(within(card).getByText("Invoice")).toBeInTheDocument();
    expect(within(card).getByText("Couldn't confirm the sender")).toBeInTheDocument();
    expect(within(card).getByRole("link", { name: /invoice\.pdf/ })).toHaveAttribute("title", "invoice.pdf, from ann@me.com");
    expect(within(card).getByText(/Not added: run\.exe \(file type not allowed\)/)).toBeInTheDocument();
  });

  it("a conversation: people (cc joiners flagged), sent status, a badge on an unconfirmed reply, held mail collapsed", async () => {
    await on();
    render(<TaskEmailSection taskId="t1" currentUserId="u1" />);
    const conv = await screen.findByRole("article", { name: "Email conversation: Quote for the fit-out" });
    const people = within(conv).getByRole("list", { name: "People in this conversation" });
    expect(within(people).getByText("joined by cc")).toBeInTheDocument();
    expect(within(conv).getByText("Sent")).toBeInTheDocument();
    expect(within(conv).getAllByText("Couldn't confirm the sender")).toHaveLength(1);
    expect(within(conv).getByText(/Waiting: email from/)).toBeInTheDocument();
    expect(within(conv).queryByText("Buy now")).toBeNull();
    fireEvent.click(within(conv).getByRole("button", { name: "Show" }));
    expect(within(conv).getByText("Buy now")).toBeInTheDocument();
  });

  it("held mail: Add to conversation (then asks for its files) and Delete, only for people who can decide", async () => {
    const f = await on(RIGHTS, [OUT, { ...HELD }], { email_decide_held: { data: { ok: true, status: "shown", attachmentsPending: true } } });
    render(<TaskEmailSection taskId="t1" currentUserId="u1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Add to conversation" }));
    await waitFor(() => expect(f.client.rpc).toHaveBeenCalledWith("email_decide_held", { p_message: "h1", p_accept: true }));
    await waitFor(() => expect(f.client.functions.invoke).toHaveBeenCalledWith("email-send", { body: { action: "fetch_attachments", messageId: "h1" } }));
    expect(await screen.findByText("Buy now")).toBeInTheDocument();
  });

  it("no held-mail actions without canDecideHeld; no compose without canSend", async () => {
    await on({ ...RIGHTS, canDecideHeld: false, canSend: false, sendBlock: "not_allowed" });
    render(<TaskEmailSection taskId="t1" currentUserId="u1" />);
    await screen.findByText(/Waiting: email from/);
    expect(screen.queryByRole("button", { name: "Add to conversation" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Email someone" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Reply" })).toBeNull();
    expect(screen.queryByText(/off for this business/)).toBeNull();
  });

  it("business_off: a quiet line, and for the owner the way to switch it on", async () => {
    await on({ ...RIGHTS, canSend: false, sendBlock: "business_off", isBusinessOwner: true }, []);
    const open = vi.fn();
    render(<TaskEmailSection taskId="t1" currentUserId="u1" onOpenEmailSettings={open} />);
    expect(await screen.findByText(/Emailing people outside Kanbo is off for this business/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Switch it on in Settings › Email" }));
    expect(open).toHaveBeenCalled();
  });

  it("nothing at all when there's nothing to show and you can't send, or you can't read it", async () => {
    await on({ ...RIGHTS, canSend: false, sendBlock: "business_off", isBusinessOwner: false }, []);
    const { container, unmount } = render(<TaskEmailSection taskId="t1" currentUserId="u1" />);
    await act(async () => {});
    expect(container).toBeEmptyDOMElement();
    unmount();
    const f = await on({ ...RIGHTS, canRead: false });
    const r = render(<TaskEmailSection taskId="t1" currentUserId="u1" />);
    await act(async () => {});
    expect(r.container).toBeEmptyDOMElement();
    expect(f.calls.some((c) => c.fn.startsWith("from:"))).toBe(false);
  });

  it("Reply is prefilled by the rule; the composer sends to email-send with a request id", async () => {
    const f = await on(RIGHTS, [OUT, IN], {}, () => ({ data: { ok: true, messageId: "s2", conversationId: "c1", status: "sent" } }));
    render(<TaskEmailSection taskId="t1" currentUserId="u1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Reply" }));
    const form = screen.getByRole("form", { name: "Reply: Quote for the fit-out" });
    expect(within(form).getByText("ana@client.com")).toBeInTheDocument();
    expect(within(form).getByText("cy@client.com")).toBeInTheDocument();
    // a cc joiner is offered, not prefilled
    expect(within(form).getByRole("button", { name: "Add bo@client.com (joined by cc)" })).toBeInTheDocument();
    expect(within(form).getByText(/Sent from you via Kanbo\. Replies come back to this task/)).toBeInTheDocument();
    fireEvent.change(within(form).getByRole("textbox", { name: "Message" }), { target: { value: "Thanks Ana" } });
    fireEvent.click(within(form).getByRole("button", { name: /Send/ }));
    await waitFor(() => expect(f.client.functions.invoke).toHaveBeenCalled());
    const body = f.client.functions.invoke.mock.calls[0][1].body;
    expect(body).toMatchObject({ action: "send", taskId: "t1", conversationId: "c1", to: ["ana@client.com"], cc: ["cy@client.com", "ana@client.com"].filter((a) => a !== "ana@client.com"), subject: null, body: "Thanks Ana" });
    expect(body.requestId).toMatch(/^[0-9a-f-]{36}$/);
    await waitFor(() => expect(screen.queryByRole("form")).toBeNull());
  });

  it("a new email is checked before it goes, and the server's field answers show by the field", async () => {
    const f = await on(RIGHTS, [], {}, () => ({ error: { name: "FunctionsHttpError", context: { status: 422, json: () => Promise.resolve({ error: "invalid", fields: { to: "ana@client.com has a Kanbo account that can't see this task" } }) } } }));
    render(<TaskEmailSection taskId="t1" currentUserId="u1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Email someone" }));
    const form = screen.getByRole("form", { name: "Email someone" });
    fireEvent.click(within(form).getByRole("button", { name: /Send/ }));
    expect(within(form).getByText("Add at least one address.")).toBeInTheDocument();
    expect(within(form).getByText("Add a subject.")).toBeInTheDocument();
    expect(f.client.functions.invoke).not.toHaveBeenCalled();
    fireEvent.change(within(form).getByLabelText("To"), { target: { value: "ana@client.com" } });
    fireEvent.change(within(form).getByLabelText("Subject"), { target: { value: "Hello" } });
    fireEvent.change(within(form).getByRole("textbox", { name: "Message" }), { target: { value: "Hi" } });
    fireEvent.click(within(form).getByRole("button", { name: /Send/ }));
    expect(await within(form).findByText("ana@client.com has a Kanbo account that can't see this task")).toBeInTheDocument();
  });

  it("a failed email you sent: Retry sends its own values and request_id", async () => {
    const failed = { ...OUT, status: "failed" as const, request_id: "r-77", subject: "Re: Quote for the fit-out" };
    const f = await on(RIGHTS, [failed], {}, () => ({ data: { ok: true, messageId: "s1", conversationId: "c1", status: "sent" } }));
    render(<TaskEmailSection taskId="t1" currentUserId="u1" />);
    expect(await screen.findByText("Not sent")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(f.client.functions.invoke).toHaveBeenCalled());
    expect(f.client.functions.invoke.mock.calls[0][1].body).toMatchObject({ requestId: "r-77", to: ["ana@client.com"], cc: ["cy@client.com"], body: "Here's the quote", conversationId: "c1" });
  });

  it("Retry that the server refuses because someone can't see the task any more asks for a new email", async () => {
    const failed = { ...OUT, status: "failed" as const, request_id: "r-78" };
    await on(RIGHTS, [failed], {}, () => ({ error: { name: "FunctionsHttpError", context: { status: 422, json: () => Promise.resolve({ error: "invalid", fields: { to: "kim@team.com has a Kanbo account that can't see this task" } }) } } }));
    render(<TaskEmailSection taskId="t1" currentUserId="u1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
    expect(await screen.findByText("kim@team.com has a Kanbo account that can't see this task. Write the email again without them.")).toBeInTheDocument();
  });

  it("Retry only on your own failed email; delete: your own sent email, or anything for canDeleteAny", async () => {
    const theirs = { ...OUT, id: "s9", status: "failed" as const, sender_user_id: "u2" };
    await on(RIGHTS, [OUT, theirs, IN]);
    const { unmount } = render(<TaskEmailSection taskId="t1" currentUserId="u1" />);
    await screen.findByText("Not sent");
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(screen.getAllByRole("button", { name: "Delete" })).toHaveLength(1);
    unmount();
    const f = await on({ ...RIGHTS, canDeleteAny: true }, [OUT, IN], { email_delete_message: { data: { ok: true } } });
    render(<TaskEmailSection taskId="t1" currentUserId="u9" />);
    await screen.findByText("Looks good");
    expect(screen.getAllByRole("button", { name: "Delete" })).toHaveLength(2);
    fireEvent.click(screen.getAllByRole("button", { name: "Delete" })[1]);
    expect(screen.getByText("Delete this email and its attachments from the task?")).toBeInTheDocument();
    fireEvent.click(within(screen.getByRole("group", { name: "Delete this email" })).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(f.client.rpc).toHaveBeenCalledWith("email_delete_message", { p_message: "i1" }));
    await waitFor(() => expect(screen.queryByText("Looks good")).toBeNull());
  });

  it("reports the comments that came by email", async () => {
    await on(RIGHTS, [emailRow({ id: "r1", kind: "reply", conversation_id: null, comment_id: "k1" })]);
    const via = vi.fn();
    render(<TaskEmailSection taskId="t1" currentUserId="u1" onViaEmail={via} />);
    await waitFor(() => expect(via).toHaveBeenCalledWith(new Set(["k1"])));
  });
});

describe("EmailComposer checks", () => {
  it("splits pasted lists and checks drafts as the server does", () => {
    expect(splitAddresses("Ann <Ann@X.com>, bo@y.com; cy@z.com")).toEqual(["ann@x.com", "bo@y.com", "cy@z.com"]);
    expect(checkDraft({ to: ["a@b.co"], cc: [], subject: "", body: "x" }, "reply")).toEqual({});
    expect(checkDraft({ to: ["a@b"], cc: [], subject: "s", body: " " }, "new")).toMatchObject({ to: expect.stringMatching(/isn't an email address/), body: "Write something to send." });
    const eleven = Array.from({ length: 11 }, (_, i) => `p${i}@x.com`);
    expect(checkDraft({ to: eleven.slice(0, 6), cc: eleven.slice(6), subject: "s", body: "b" }, "new").cc).toMatch(/Up to 10/);
  });
});

describe("TaskDetail with Email in Kanbo", () => {
  const task: Task = { id: "t1", title: "Fit-out", description: "", status: "todo", priority: "medium", projectId: "p1", assigneeId: "u1",
    tags: [], dependencies: [], subtasks: [], focusMin: 25, comments: 1, aiScore: 0, workspaceId: "w1" };
  const props: TaskDetailProps = {
    taskId: "t1", tasks: [task], tags: {}, activity: [], members: [], currentUserId: "u1",
    onClose: vi.fn(), onToggle: vi.fn(), onPatch: vi.fn(), onDelete: vi.fn(), onToggleSubtask: vi.fn(), onAddSubtask: vi.fn(),
    onCreateTag: vi.fn(), onDeleteTag: vi.fn(), onAddComment: vi.fn(async () => null), onFocus: vi.fn(),
  };
  const comment = { id: "k1", taskId: "t1", authorId: "u1", authorName: "Ann Smith", body: "Approved, go ahead", createdAt: "2026-12-01T10:00:00Z" };

  it("before 0060: no Email section, no 'via email', and nothing asked but email_status", async () => {
    const f = fakeEmailClient();
    setEmailClientForTests(f.client as never);
    await loadEmailStatus();
    commentsAre([comment]);
    render(<TaskDetail {...props} />);
    await screen.findByText("Approved, go ahead");
    expect(screen.queryByRole("heading", { name: /^Email/ })).toBeNull();
    expect(screen.queryByText(/via email/)).toBeNull();
    expect(f.calls.map((c) => c.fn)).toEqual(["email_status"]);
  });

  it("while on: the section, and 'via email' on a comment that came by email", async () => {
    await on(RIGHTS, [ORIGINAL, emailRow({ id: "r1", kind: "reply", conversation_id: null, comment_id: "k1" })]);
    commentsAre([comment]);
    render(<TaskDetail {...props} />);
    expect(await screen.findByRole("heading", { name: /^Email/ })).toBeInTheDocument();
    expect(await screen.findByText(/via email/)).toBeInTheDocument();
  });
});
