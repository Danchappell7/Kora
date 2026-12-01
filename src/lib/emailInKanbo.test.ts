/* Email in Kanbo (0060): the gate fails closed, the wrappers call nothing while it's shut,
   errors read as sentences, and the reply prefill rule. */
import { describe, it, expect, afterEach } from "vitest";
import {
  setEmailClientForTests, loadEmailStatus, emailOn, emailWaiting, emailGate, getEmailSettings, setEmailPlace,
  getTaskEmailRights, NO_RIGHTS, loadTaskEmails, sendTaskEmail, verifyEmailSender, fetchEmailAttachments,
  decideHeldEmail, emailRpcError, replyPrefill, viaEmailCommentIds, emailConfirmTokenFromUrl, withoutEmailConfirm,
  subscribeTaskEmails, EmailError, retryWhen, setBusinessOutbound,
} from "./emailInKanbo";
import { EMAIL_RPC_ERRORS, validAddress } from "./emailContract";
import { fakeEmailClient, EMAIL_ON as ON, emailRow as msg } from "../test/emailFake";


afterEach(() => setEmailClientForTests(undefined));

describe("the gate (before 0060 nothing changes)", () => {
  it("is shut when email_status is missing, and nothing else is asked", async () => {
    const f = fakeEmailClient();
    setEmailClientForTests(f.client as never);
    await loadEmailStatus();
    expect(emailOn()).toBe(false);
    expect(emailGate().checked).toBe(true);
    await expect(getEmailSettings()).rejects.toMatchObject({ code: "email is off" });
    expect(await getTaskEmailRights("t1")).toEqual(NO_RIGHTS);
    await expect(loadTaskEmails("t1")).rejects.toBeInstanceOf(EmailError);
    await expect(sendTaskEmail({ taskId: "t1", conversationId: null, to: ["a@b.co"], cc: [], subject: "Hi", body: "x", requestId: "r" })).rejects.toBeInstanceOf(EmailError);
    expect(await fetchEmailAttachments("m1")).toBe(false);
    expect(subscribeTaskEmails("t1", () => {})).toBeTypeOf("function");
    expect(f.client.channel).not.toHaveBeenCalled();
    expect(f.calls.map((c) => c.fn)).toEqual(["email_status"]);
  });

  it("is shut on any other error too, and on a reply it can't read", async () => {
    for (const answer of [{ error: { code: "500", message: "boom" } }, { data: "yes" }, { data: { enabled: true } }]) {
      const f = fakeEmailClient({ email_status: answer });
      setEmailClientForTests(f.client as never);
      await loadEmailStatus();
      expect(emailOn()).toBe(false);
      expect(f.calls.map((c) => c.fn)).toEqual(["email_status"]);
    }
    const thrower = fakeEmailClient();
    thrower.client.rpc.mockImplementationOnce(() => { throw new TypeError("Failed to fetch"); });
    setEmailClientForTests(thrower.client as never);
    await loadEmailStatus();
    expect(emailOn()).toBe(false);
  });

  it("demo mode (no Supabase) asks nothing", async () => {
    setEmailClientForTests(null);
    const g = await loadEmailStatus();
    expect(g).toEqual({ checked: true, status: null });
  });

  it("asks once per session; refresh asks again", async () => {
    const f = fakeEmailClient({ email_status: { data: ON } });
    setEmailClientForTests(f.client as never);
    await Promise.all([loadEmailStatus(), loadEmailStatus()]);
    await loadEmailStatus();
    expect(f.client.rpc).toHaveBeenCalledTimes(1);
    expect(emailOn()).toBe(true);
    await loadEmailStatus({ refresh: true });
    expect(f.client.rpc).toHaveBeenCalledTimes(2);
  });

  it("on:false is off; enabled && !ready is 'waiting' (for platform admins)", async () => {
    const f = fakeEmailClient({ email_status: { data: { ...ON, on: false, ready: false } } });
    setEmailClientForTests(f.client as never);
    await loadEmailStatus();
    expect(emailOn()).toBe(false);
    expect(emailWaiting()).toBe(true);
  });

  it("an 'email is off' answer shuts the gate for the session", async () => {
    const f = fakeEmailClient({ email_status: { data: ON }, email_my_settings: { error: { code: "P0001", message: "email is off" } } });
    setEmailClientForTests(f.client as never);
    await loadEmailStatus();
    await expect(getEmailSettings()).rejects.toMatchObject({ code: "email is off" });
    expect(emailOn()).toBe(false);
  });
});

describe("the RPC wrappers", () => {
  const settings = { address: "task-" + "a".repeat(32) + "@reply.kanbo.co.uk", domain: "reply.kanbo.co.uk", place: { workspaceId: null, projectId: "p-personal" }, placeOk: true, repliesOn: true, accountEmail: "ann@x.com", senders: [{ id: "s1", address: "ann@y.com", verified: false, sentAt: "2026-12-01T10:00:00Z" }] };

  it("pass the contract's argument names and read camelCase", async () => {
    const f = fakeEmailClient({ email_status: { data: ON }, email_set_place: { data: { ...settings, place: { workspaceId: "w1", projectId: "p1" } } }, email_set_outbound: { data: { workspaceId: "w1", outboundOn: true, blocked: false, canChange: true, oldEnough: true, sentToday: 3, dailyCap: 150 } } });
    setEmailClientForTests(f.client as never);
    await loadEmailStatus();
    const s = await setEmailPlace("w1", "p1");
    expect(s.place).toEqual({ workspaceId: "w1", projectId: "p1" });
    expect(s.senders[0]).toEqual({ id: "s1", address: "ann@y.com", verified: false, sentAt: "2026-12-01T10:00:00Z" });
    expect(f.client.rpc).toHaveBeenCalledWith("email_set_place", { p_workspace: "w1", p_project: "p1" });
    const b = await setBusinessOutbound("w1", true);
    expect(b).toMatchObject({ outboundOn: true, sentToday: 3, dailyCap: 150 });
    expect(f.client.rpc).toHaveBeenCalledWith("email_set_outbound", { p_workspace: "w1", p_on: true });
  });

  it("task rights never throw, and canSend needs no block", async () => {
    const f = fakeEmailClient({ email_status: { data: ON }, email_task_rights: (a) => (a as { p_task: string }).p_task === "bad"
      ? { error: { message: "boom" } }
      : { data: { canRead: true, canSend: true, sendBlock: "business_off", canDecideHeld: true, canDeleteAny: false, isBusinessOwner: true } } });
    setEmailClientForTests(f.client as never);
    await loadEmailStatus();
    expect(await getTaskEmailRights("bad")).toEqual(NO_RIGHTS);
    expect(await getTaskEmailRights("t1")).toMatchObject({ canRead: true, canSend: false, sendBlock: "business_off", isBusinessOwner: true });
  });

  it("every RPC error text reads as a sentence; 'project not found' isn't 'not found'", () => {
    for (const t of EMAIL_RPC_ERRORS) {
      const e = emailRpcError({ code: "P0001", message: t });
      expect(e.code).toBe(t);
      expect(e.message).toMatch(/^[A-Z].*\.$/);
    }
    expect(emailRpcError({ message: "boom" }).code).toBe("error");
  });

  it("decide held returns attachmentsPending", async () => {
    const f = fakeEmailClient({ email_status: { data: ON }, email_decide_held: { data: { ok: true, status: "shown", attachmentsPending: true } } });
    setEmailClientForTests(f.client as never);
    await loadEmailStatus();
    expect(await decideHeldEmail("m1", true)).toEqual({ status: "shown", attachmentsPending: true });
  });

  it("loads a thread with the contract's columns", async () => {
    const f = fakeEmailClient({ email_status: { data: ON } }, { tables: { email_conversations: [{ id: "c1", task_id: "t1", subject: "Quote", participants: ["a@b.co"], auto_participants: [] }], task_emails: [{ id: "m1", task_id: "t1", kind: "inbound", status: "shown", to_addresses: [], cc_addresses: [] }, { id: "bad" }] } });
    setEmailClientForTests(f.client as never);
    await loadEmailStatus();
    const th = await loadTaskEmails("t1");
    expect(th.conversations[0].subject).toBe("Quote");
    expect(th.messages.map((m) => m.id)).toEqual(["m1"]);
  });
});

describe("email-send", () => {
  const httpError = (status: number, body: unknown) => ({ name: "FunctionsHttpError", context: { status, json: () => Promise.resolve(body) } });

  it("sends the request as given and reads the answer", async () => {
    const f = fakeEmailClient({ email_status: { data: ON } }, { invoke: () => ({ data: { ok: true, messageId: "m9", conversationId: "c9", status: "sent" } }) });
    setEmailClientForTests(f.client as never);
    await loadEmailStatus();
    const r = await sendTaskEmail({ taskId: "t1", conversationId: null, to: ["a@b.co"], cc: [], subject: "Hi", body: "Hello", requestId: "r1" });
    expect(r).toEqual({ ok: true, messageId: "m9", conversationId: "c9", status: "sent" });
    expect(f.client.functions.invoke).toHaveBeenCalledWith("email-send", { body: { action: "send", taskId: "t1", conversationId: null, to: ["a@b.co"], cc: [], subject: "Hi", body: "Hello", requestId: "r1" } });
  });

  it("maps the function's error codes, fields and retryAfter", async () => {
    const cases: [number, unknown, string, RegExp][] = [
      [422, { error: "invalid", fields: { to: "Check this address." } }, "invalid", /highlighted/],
      [429, { error: "rate_limited", retryAfter: 600 }, "rate_limited", /in 10 minutes/],
      [409, { error: "business_off" }, "business_off", /off for this business/],
      [502, { error: "send_failed" }, "send_failed", /couldn't be sent/],
      [403, {}, "not_allowed", /can't email/],
    ];
    for (const [status, body, code, re] of cases) {
      const f = fakeEmailClient({ email_status: { data: ON } }, { invoke: () => ({ error: httpError(status, body) }) });
      setEmailClientForTests(f.client as never);
      await loadEmailStatus();
      const e = await sendTaskEmail({ taskId: "t1", conversationId: null, to: ["a@b.co"], cc: [], subject: "Hi", body: "x", requestId: "r" }).catch((x) => x);
      expect(e).toBeInstanceOf(EmailError);
      expect(e.code).toBe(code);
      expect(e.message).toMatch(re);
      if (code === "invalid") expect(e.fields).toEqual({ to: "Check this address." });
    }
  });

  it("verify_sender returns the settings; 'already' reads plainly", async () => {
    const ok = fakeEmailClient({ email_status: { data: ON } }, { invoke: () => ({ data: { ok: true, settings: { address: "task-x@d", senders: [] } } }) });
    setEmailClientForTests(ok.client as never);
    await loadEmailStatus();
    expect((await verifyEmailSender("ann@y.com")).address).toBe("task-x@d");
    const taken = fakeEmailClient({ email_status: { data: ON } }, { invoke: () => ({ error: httpError(409, { error: "already" }) }) });
    setEmailClientForTests(taken.client as never);
    await loadEmailStatus();
    await expect(verifyEmailSender("ann@y.com")).rejects.toMatchObject({ code: "already", message: /another Kanbo account/ });
  });
});

describe("helpers", () => {
  it("reply prefill: newest shown inbound sender, else the first outbound's To; Cc = the rest of the first outbound", () => {
    const first = msg({ id: "o1", kind: "outbound", status: "sent", to_addresses: ["Ana@x.com", "bo@x.com"], cc_addresses: ["cy@x.com"] });
    expect(replyPrefill("c1", [first])).toEqual({ to: ["ana@x.com", "bo@x.com"], cc: ["cy@x.com"] });
    const held = msg({ id: "h", status: "held", from_address: "spam@z.com" });
    const back = msg({ id: "i1", from_address: "bo@x.com" });
    expect(replyPrefill("c1", [first, back, held])).toEqual({ to: ["bo@x.com"], cc: ["ana@x.com", "cy@x.com"] });
    const many = msg({ id: "o2", kind: "outbound", status: "sent", to_addresses: Array.from({ length: 8 }, (_, i) => `p${i}@x.com`), cc_addresses: Array.from({ length: 8 }, (_, i) => `q${i}@x.com`) });
    const r = replyPrefill("c1", [many, msg({ from_address: "z@x.com" })]);
    expect(r.to.length + r.cc.length).toBe(10);
  });

  it("'via email' comments: reply rows that are shown", () => {
    expect([...viaEmailCommentIds([msg({ kind: "reply", comment_id: "k1" }), msg({ kind: "reply", status: "held", comment_id: "k2" }), msg({ comment_id: "k3" })])]).toEqual(["k1"]);
  });

  it("?email_confirm= is read and removed", () => {
    const tok = "0123456789abcdef0123456789abcdef";
    expect(emailConfirmTokenFromUrl(`https://www.kanbo.co.uk/?email_confirm=${tok}`)).toBe(tok);
    expect(emailConfirmTokenFromUrl("https://www.kanbo.co.uk/?email_confirm=nope")).toBeNull();
    expect(withoutEmailConfirm(`https://www.kanbo.co.uk/today?a=1&email_confirm=${tok}#x`)).toBe("/today?a=1#x");
  });

  it("addresses are checked as the server does", () => {
    expect(validAddress("ann.smith@example.co.uk")).toBe(true);
    for (const bad of ["Ann@x.com", "a@x.com,b", "\"x\"@y.com", "<a@x.com>", "a@x.com;", "a@x", "a@-x.com"]) expect(validAddress(bad)).toBe(false);
  });

  it("retry wording", () => {
    expect(retryWhen(30)).toBe("in a minute");
    expect(retryWhen(3600)).toBe("in an hour");
    expect(retryWhen(undefined)).toBe("later");
  });
});
