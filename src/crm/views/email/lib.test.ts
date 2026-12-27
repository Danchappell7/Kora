import { describe, expect, it } from "vitest";
import type { Interaction, OutboxItem } from "../../../../supabase/functions/_shared/crm/types";
import { bareSubject, conversations, isEmail, mayWith, mergeRecipients, outboxState, paceLine, parseRecipients, replySubject, sendPresets, sentToday, shareFor, whenLabel, whoLine } from "./lib";

const mail = (p: Partial<Interaction>): Interaction => ({ id: "i1", workspaceId: "w", kind: "email", at: "2026-03-02T10:00:00.000Z", title: "Pricing", direction: "in", participants: [{ email: "ann@acme.com", name: "Ann Lee" }, { email: "me@us.com", name: "" }], recordIds: ["r1"], userId: "me", share: "full", mailboxId: "box-me", threadId: "t1", messageId: null, endsAt: null, ...p } as Interaction);

describe("addresses", () => {
  it("reads what people paste", () => {
    const { found, rest } = parseRecipients('Ann Lee <Ann@Acme.com>, "Bob, no"; bob@x.io\ncat@x.io dan@x.io, nonsense');
    expect(found.map((f) => f.email)).toEqual(["ann@acme.com", "bob@x.io", "cat@x.io", "dan@x.io"]);
    expect(found[0].name).toBe("Ann Lee");
    expect(rest).toContain("nonsense");
  });
  it("won't take half an address, or two at once", () => {
    for (const bad of ["ann", "ann@", "ann@acme", "ann@@acme.com", "ann@acme.com,bob@x.io", "a b@x.io", "ann@-x.io"]) expect(isEmail(bad)).toBe(false);
    expect(isEmail("ann.o'neil+crm@mail.acme.co.uk")).toBe(true);
  });
  it("adds each address once", () => {
    const a = { email: "a@x.io", name: "A", recordId: "r" };
    expect(mergeRecipients([a], [{ ...a, name: "again" }, { email: "b@x.io", name: "", recordId: null }])).toHaveLength(2);
  });
});

describe("what a teammate shares", () => {
  const boxes = [{ id: "box-ben", shareWith: ["me"] }, { id: "box-cy", shareWith: [] }];
  it("shows everything in my own mailbox, whatever I share", () => expect(shareFor({ userId: "me", share: "metadata", mailboxId: "box-me" }, "me", boxes)).toBe("full"));
  it("shows everything when they've named me, else what they share", () => {
    expect(shareFor({ userId: "ben", share: "metadata", mailboxId: "box-ben" }, "me", boxes)).toBe("full");
    expect(shareFor({ userId: "cy", share: "subject", mailboxId: "box-cy" }, "me", boxes)).toBe("subject");
  });
});

describe("conversations", () => {
  it("is one row per thread, newest first, with everyone in it", () => {
    const list = conversations([mail({}), mail({ id: "i2", at: "2026-03-03T10:00:00.000Z", participants: [{ email: "ANN@acme.com", name: "" }, { email: "cy@acme.com", name: "Cy" }], recordIds: ["r2"] }), mail({ id: "i3", threadId: "t2", at: "2026-03-01T10:00:00.000Z" })]);
    expect(list.map((c) => c.latest.id)).toEqual(["i2", "i3"]);
    expect(list[0].participants.find((p) => p.email === "ann@acme.com")?.name).toBe("Ann Lee");
    expect(list[0].recordIds.sort()).toEqual(["r1", "r2"]);
  });
  it("shows an email two teammates both have once, through the one I can read", () => {
    const mine = mail({ id: "a", userId: "ben", share: "metadata", title: null, mailboxId: "box-ben", threadId: "x" }), theirs = mail({ id: "b", userId: "cy", share: "full", mailboxId: "box-cy", threadId: "y", at: "2026-03-02T10:00:30.000Z" });
    const list = conversations([mine, theirs]);
    expect(list).toHaveLength(1);
    expect(list[0].latest.id).toBe("b");
  });
  it("keeps two different emails to the same people apart", () => {
    expect(conversations([mail({ id: "a", userId: "ben", threadId: "x" }), mail({ id: "b", userId: "cy", threadId: "y", title: "Lunch" })])).toHaveLength(2);
  });
  it("names the others, not us", () => {
    expect(whoLine({ participants: [{ email: "me@us.com", name: "Me" }, { email: "ann@acme.com", name: "Ann" }, { email: "b@x.io", name: "" }, { email: "c@x.io", name: "Cy" }] }, new Set(["me@us.com"]))).toBe("Ann, b +1");
  });
  it("replies to the subject once", () => { expect(replySubject("RE: Fwd: re: Pricing")).toBe("Re: Pricing"); expect(bareSubject("Rework the plan")).toBe("Rework the plan"); });
});

describe("the outbox and its pace", () => {
  const o = (p: Partial<OutboxItem>) => ({ id: "o", mailboxId: "m", status: "sent", sentAt: "2026-03-02T09:00:00.000Z", sendAt: "2026-03-02T09:00:00.000Z", kind: "single", ...p } as OutboxItem);
  const now = Date.parse("2026-03-02T12:00:00.000Z");
  it("counts what left this mailbox in the last day", () => expect(sentToday([o({}), o({ sentAt: "2026-03-01T11:00:00.000Z" }), o({ mailboxId: "other" }), o({ status: "queued", sentAt: null })], "m", now)).toBe(1));
  it("says who may stop an email and who may send it again, as the server does", () => {
    const crm = (me: string, isAdmin = false) => ({ me: { id: me }, isAdmin, mailboxes: [{ id: "m", userId: "lender" }] }) as never;
    const it = o({ userId: "writer", status: "failed", enrollmentId: null }), step = o({ userId: "writer", status: "failed", kind: "sequence", enrollmentId: "e" });
    expect(mayWith(it, crm("writer"))).toEqual({ stop: true, again: true });
    expect(mayWith(it, crm("lender"))).toEqual({ stop: true, again: false });        // it goes from their mailbox
    expect(mayWith(it, crm("boss", true))).toEqual({ stop: true, again: false });     // never in somebody else's name
    expect(mayWith(it, crm("other"))).toEqual({ stop: false, again: false });
    expect([mayWith(step, crm("boss", true)), mayWith(step, crm("other"))]).toEqual([{ stop: true, again: true }, { stop: false, again: false }]);
  });
  it("tells a scheduled email from one about to go", () => {
    expect(outboxState(o({ status: "queued", sendAt: "2026-03-02T12:00:12.000Z" }), now).label).toBe("In the queue");
    expect(outboxState(o({ status: "queued", sendAt: "2026-03-03T09:00:00.000Z" }), now).label).toBe("Scheduled");
  });
  it("is honest about how long a mass send takes: 12 an hour", () => { expect(paceLine(1)).toBe("within a few minutes"); expect(paceLine(4)).toBe("over about 15 minutes"); expect(paceLine(13)).toBe("over about an hour"); expect(paceLine(50)).toBe("over about 4 hours"); });
});

describe("send later", () => {
  it("never offers a time that has gone, or this afternoon at the weekend", () => {
    for (const h of [0, 8, 13, 23]) for (let d = 1; d <= 7; d++) {
      const now = new Date(2026, 2, d, h, 30);
      for (const p of sendPresets(now)) { expect(p.at.getTime()).toBeGreaterThan(now.getTime()); if (p.id === "afternoon") expect([0, 6]).not.toContain(p.at.getDay()); if (p.id === "monday") expect(p.at.getDay()).toBe(1); }
    }
  });
  it("doesn't offer Monday twice on a Sunday", () => expect(sendPresets(new Date(2026, 2, 1, 10)).map((p) => p.id)).toEqual(["tomorrow"]));
  it("says when in words", () => { const now = new Date(2026, 2, 2, 10); expect(whenLabel(new Date(2026, 2, 3, 9), now)).toBe("tomorrow, 09:00"); expect(whenLabel(new Date(2027, 0, 5, 9), now)).toContain("2027"); });
});
