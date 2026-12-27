// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  changedFields, isoDate, isoTime, num, PROJECT_COLUMN_FIELDS, serialiseApproval, serialiseComment, serialiseEvent, serialiseMember,
  serialiseProject, serialiseSection, serialiseTask, serialiseWorkspace, TASK_COLUMN_FIELDS, type ApiApprovalEvent, type OutboxEvent,
} from "./serialise.ts";

const migration = readFileSync(new URL("../../../migrations/0046_api_webhooks_notion.sql", import.meta.url), "utf8");
const APP = { appUrl: "https://www.kanbo.co.uk/" };
const W = "11111111-0000-4000-8000-000000000001";

// a tasks row exactly as to_jsonb() stores it in webhook_outbox (captured from the 0046 PGlite run)
const OUTBOX_TASK = {
  id: "e508af3b-ac25-42ac-a4f3-35192d10cadd", dur: null, tags: ["t-1", "t-unknown"], title: "Ship it", custom: {}, energy: null,
  status: "done", user_id: "bbbbbbbb-0000-4000-8000-000000000002", ai_score: 0, comments: 0, due_date: "2026-10-09",
  due_time: "14:30", position: 1791223478.31, priority: "medium", ai_reason: "secret ranking", focus_min: 30, followers: ["x"],
  parent_id: null, reactions: { "👍": ["x"] }, scheduled: 540, created_at: "2026-10-05T18:04:38.31+00:00", plan_today: true,
  project_id: "p-w", recurrence: "none", section_id: null, start_date: null, updated_at: "2026-10-05T18:04:38.312+00:00",
  archived_at: null, assignee_id: "", description: "", completed_at: "2026-10-05", effort_hours: null, is_milestone: false,
  logged_hours: null, workspace_id: W, collaborators: [], my_section_id: null, original_due_date: null,
};

// kudos.given exactly as public.kudos_after_insert() queues it (captured from the 0048 PGlite run)
const OUTBOX_KUDOS: OutboxEvent = {"outbox_id": 1, "event": "kudos.given", "created_at": "2026-10-09T17:41:31.698Z", "workspace_id": "32bcfe00-b584-4a9b-a861-d331bceb69b0", "payload": {"task": {"id": "610f3019-387f-44ec-9c9e-50613b791fe6", "title": "Launch deck", "status": "done", "project_id": "fe601abf-a2e0-4f29-ac9a-49eacd1b4f20", "workspace_id": "32bcfe00-b584-4a9b-a861-d331bceb69b0"}, "kudos": {"id": "f7fb9ef1-c395-4077-97c2-3405baa5b9e6", "note": "Great work", "emoji": "👏", "task_id": "610f3019-387f-44ec-9c9e-50613b791fe6", "to_user": "a89a2412-b64a-49e4-bb75-10dc9466bba2", "from_user": "56709045-a8fa-42c1-8c2b-80f424fe596e", "created_at": "2026-10-09T17:41:31.698+00:00", "workspace_id": "32bcfe00-b584-4a9b-a861-d331bceb69b0"}, "to_name": "Sana Rao", "from_name": "Theo Hart"}};
// approval.decided / a cancel exactly as public.approval_webhook() queues them (captured from the 0047 PGlite run)
const OUTBOX_APPROVAL_DECIDED: OutboxEvent = {"outbox_id": 2, "event": "approval.decided", "created_at": "2026-10-09T00:36:53.627Z", "workspace_id": "a6d82f83-cea1-4fd2-8ab9-7f35421c1266", "payload": {"task": {"id": "817d5120-a9f4-4c76-8084-6fcef1ae92ab", "title": "Homepage copy", "status": "todo", "due_date": "2026-10-16", "project_id": "3225b824-8470-4228-b843-b3bf735e918e", "workspace_id": "a6d82f83-cea1-4fd2-8ab9-7f35421c1266"}, "approval": {"id": "71fff4f3-5f61-473a-8bd2-bb16e6d1af67", "note": "Is the tone right?", "rule": "all", "title": "Homepage copy", "status": "changes_requested", "task_id": "817d5120-a9f4-4c76-8084-6fcef1ae92ab", "created_at": "2026-10-09T00:36:53.62+00:00", "updated_at": "2026-10-09T00:36:53.627+00:00", "resolved_at": "2026-10-09T00:36:53.627+00:00", "requested_by": "b92ddc5f-6db1-49a7-9d3d-5deca0c8a9d5", "workspace_id": "a6d82f83-cea1-4fd2-8ab9-7f35421c1266", "attachment_id": "0b8ea07b-5c95-404d-95d1-7aca9f2c0789"}, "decision": {"comment": "Shorter, please", "user_id": "17824f58-ed25-4046-b5b6-56737cbedbed", "decision": "changes_requested", "decided_at": "2026-10-09T00:36:53.627+00:00"}, "reviewers": [{"comment": null, "user_id": "157e52d3-2d65-44eb-bd73-b5868c7eba25", "decision": null, "decided_at": null, "approval_id": "71fff4f3-5f61-473a-8bd2-bb16e6d1af67"}, {"comment": "Shorter, please", "user_id": "17824f58-ed25-4046-b5b6-56737cbedbed", "decision": "changes_requested", "decided_at": "2026-10-09T00:36:53.627+00:00", "approval_id": "71fff4f3-5f61-473a-8bd2-bb16e6d1af67"}, {"comment": null, "user_id": "59015e75-5908-44e7-bd53-ca8fafb76a61", "decision": null, "decided_at": null, "approval_id": "71fff4f3-5f61-473a-8bd2-bb16e6d1af67"}]}};
const OUTBOX_APPROVAL_CANCELLED: OutboxEvent = {"outbox_id": 6, "event": "approval.decided", "created_at": "2026-10-09T00:36:53.638Z", "workspace_id": "a6d82f83-cea1-4fd2-8ab9-7f35421c1266", "payload": {"task": {"id": "817d5120-a9f4-4c76-8084-6fcef1ae92ab", "title": "Homepage copy", "status": "todo", "due_date": "2026-10-16", "project_id": "3225b824-8470-4228-b843-b3bf735e918e", "workspace_id": "a6d82f83-cea1-4fd2-8ab9-7f35421c1266"}, "approval": {"id": "376e469d-e889-47f1-8ec5-6c4382c00297", "note": null, "rule": "any", "title": "Homepage copy", "status": "cancelled", "task_id": "817d5120-a9f4-4c76-8084-6fcef1ae92ab", "created_at": "2026-10-09T00:36:53.636+00:00", "updated_at": "2026-10-09T00:36:53.638+00:00", "resolved_at": "2026-10-09T00:36:53.638+00:00", "requested_by": "b92ddc5f-6db1-49a7-9d3d-5deca0c8a9d5", "workspace_id": "a6d82f83-cea1-4fd2-8ab9-7f35421c1266", "attachment_id": null}, "decision": {"comment": null, "user_id": "b92ddc5f-6db1-49a7-9d3d-5deca0c8a9d5", "decision": "cancelled", "decided_at": "2026-10-09T00:36:53.638+00:00"}, "reviewers": [{"comment": null, "user_id": "360a2b64-4329-473d-8f41-b36756b605be", "decision": null, "decided_at": null, "approval_id": "376e469d-e889-47f1-8ec5-6c4382c00297"}]}};

describe("value helpers", () => {
  it("dates and times from strings or Dates", () => {
    expect(isoDate("2026-10-05")).toBe("2026-10-05");
    expect(isoDate(new Date("2026-10-05T00:00:00Z"))).toBe("2026-10-05");
    expect(isoDate("nope")).toBeNull();
    expect(isoTime("2026-10-05T18:04:38.31+00:00")).toBe("2026-10-05T18:04:38.310Z");
    expect(isoTime("2026-10-05T18:04:38.123456+01:00")).toBe("2026-10-05T17:04:38.123Z");
    expect(isoTime("2026-10-05 18:04:38+00")).toBe("2026-10-05T18:04:38.000Z");
    expect(isoTime(new Date("2026-10-05T18:04:38Z"))).toBe("2026-10-05T18:04:38.000Z");
    expect(isoTime("")).toBeNull();
    expect(isoTime(null)).toBeNull();
  });
  it("numbers from numeric strings (postgres.js) or numbers", () => {
    expect(num("2.50")).toBe(2.5);
    expect(num(3)).toBe(3);
    expect(num(null)).toBeNull();
    expect(num("x")).toBeNull();
  });
});

describe("serialiseTask", () => {
  const tags = new Map([["t-1", { label: "Launch", color: "oklch(0.7 0.1 30)" }]]);
  const t = serialiseTask(OUTBOX_TASK, { ...APP, tags });
  it("is the API shape: camelCase, explicit nulls, no internal columns", () => {
    expect(t).toEqual({
      object: "task", id: OUTBOX_TASK.id, title: "Ship it", description: "", status: "done", priority: "medium",
      workspaceId: W, projectId: "p-w", sectionId: null, parentId: null, assigneeId: null,
      createdBy: "bbbbbbbb-0000-4000-8000-000000000002", dueDate: "2026-10-09", dueTime: "14:30", startDate: null,
      completedAt: "2026-10-05",
      tags: [{ id: "t-1", label: "Launch", color: "oklch(0.7 0.1 30)" }, { id: "t-unknown", label: null, color: null }],
      effortHours: null, loggedHours: null, isMilestone: false, recurrence: "none", archived: false, archivedAt: null,
      createdAt: "2026-10-05T18:04:38.310Z", updatedAt: "2026-10-05T18:04:38.312Z",
      url: `https://www.kanbo.co.uk/?task=${OUTBOX_TASK.id}`, slackPermalink: null,
    });
    for (const secret of ["ai_reason", "aiReason", "reactions", "followers", "scheduled", "planToday", "position", "custom"]) {
      expect(JSON.stringify(t)).not.toContain(secret === "ai_reason" ? "secret ranking" : `"${secret}"`);
    }
  });
  it("reads postgres.js rows too (Dates, numeric strings) and detail extras", () => {
    const r = serialiseTask({ ...OUTBOX_TASK, created_at: new Date("2026-10-01T09:00:00Z"), effort_hours: "1.5", archived_at: new Date("2026-10-06T10:00:00Z"),
      assignee_id: "aaaaaaaa-0000-4000-8000-000000000001", subtask_ids: ["s1"], dependency_ids: [] });
    expect(r.createdAt).toBe("2026-10-01T09:00:00.000Z");
    expect(r.effortHours).toBe(1.5);
    expect(r.archived).toBe(true);
    expect(r.assigneeId).toBe("aaaaaaaa-0000-4000-8000-000000000001");
    expect(r.subtaskIds).toEqual(["s1"]);
    expect(r.dependencyIds).toEqual([]);
  });
  it("slackPermalink (0049): a Slack message link from the row (webhook to_jsonb or the API's column), anything else null", () => {
    const link = "https://acme.slack.com/archives/C024BE91L/p1700000000123456";
    expect(serialiseTask({ ...OUTBOX_TASK, slack_permalink: link }).slackPermalink).toBe(link);
    expect(serialiseTask({ ...OUTBOX_TASK, slack_permalink: `${link}?thread_ts=1700000000.123456&cid=C024BE91L` }).slackPermalink).toContain("thread_ts");
    for (const bad of ["javascript:alert(1)", "https://evil.test/archives/C1/p1", "https://acme.slack.com.evil.test/archives/C1/p1", 7, ""]) {
      expect(serialiseTask({ ...OUTBOX_TASK, slack_permalink: bad }).slackPermalink).toBeNull();
    }
    // before 0049 (no column): null, never missing
    expect(serialiseTask(OUTBOX_TASK)).toHaveProperty("slackPermalink", null);
  });
  it("falls back safely on odd values; no url without an app address", () => {
    const r = serialiseTask({ id: "x", status: "weird", priority: 7, recurrence: null, due_time: "late" });
    expect(r).toMatchObject({ status: "todo", priority: "medium", recurrence: "none", dueTime: null, title: "", url: null, tags: [] });
    expect(serialiseTask({ id: "x" }, { appUrl: "javascript:alert(1)" }).url).toBeNull();
  });
});

describe("other resources", () => {
  it("project", () => {
    const p = serialiseProject({ id: "p1", name: "P2", color: "oklch(0.74 0.14 230)", emoji: "📁", status: null, user_id: "u1", owner_id: "u1",
      created_at: "2026-10-05T18:04:38.317+00:00", archived_at: null, description: null, workspace_id: W, contributor_ids: [] }, APP);
    expect(p).toEqual({ object: "project", id: "p1", workspaceId: W, name: "P2", emoji: "📁", color: "oklch(0.74 0.14 230)", description: null,
      status: null, ownerId: "u1", contributorIds: [], createdBy: "u1", archived: false, archivedAt: null,
      createdAt: "2026-10-05T18:04:38.317Z", url: "https://www.kanbo.co.uk/p/p1" });
  });
  it("project visibility (0058): there once 0058 is in, never anything else", () => {
    const row = { id: "p1", name: "P2", user_id: "u1", owner_id: "u1", workspace_id: W, contributor_ids: [] };
    for (const v of ["workspace", "members", "private"]) expect(serialiseProject({ ...row, visibility: v }).visibility).toBe(v);
    for (const v of [null, undefined, "", "secret"]) expect("visibility" in serialiseProject({ ...row, visibility: v })).toBe(false);
  });
  it("section, comment, member, workspace", () => {
    expect(serialiseSection({ id: "s", project_id: "p", workspace_id: null, name: "Doing", position: "2", created_at: null }))
      .toEqual({ object: "section", id: "s", projectId: "p", workspaceId: null, name: "Doing", position: 2, createdAt: null });
    expect(serialiseComment({ id: "c", task_id: "t", user_id: null, author_name: "", body: "Hi", mentions: ["u"], parent_id: null, reactions: {}, created_at: "2026-10-05T10:00:00+00:00" }))
      .toEqual({ object: "comment", id: "c", taskId: "t", parentId: null, authorId: null, authorName: "Someone", body: "Hi", mentions: ["u"], createdAt: "2026-10-05T10:00:00.000Z" });
    expect(serialiseMember({ id: "m", workspace_id: W, user_id: "u", name: "Zed", email: "zed@kanbo.test", role: "member", status: "active", title: null, created_at: null }))
      .toMatchObject({ object: "member", role: "member", status: "active", userId: "u" });
    expect(serialiseMember({ id: "m", workspace_id: W, role: "superuser", status: "invited" })).toMatchObject({ role: "member", status: "invited", userId: null });
    expect(serialiseWorkspace({ id: W, name: "W", owner_id: "u", logo_url: null, created_at: null, role: "guest" }))
      .toEqual({ object: "workspace", id: W, name: "W", logoUrl: null, ownerId: "u", role: "guest", createdAt: null });
  });
});

describe("webhook events", () => {
  const ev = (event: string, payload: Record<string, unknown>): OutboxEvent => ({ outbox_id: 2, event, occurred_at: "2026-10-05T18:04:38.312Z", workspace_id: W, payload });
  it("task.updated: data = the API task, changes = API field names", () => {
    const e = serialiseEvent(ev("task.updated", { task: OUTBOX_TASK, changes: ["completed_at", "status", "ai_score"] }), APP);
    expect(e).toMatchObject({ id: "evt_2", type: "task.updated", createdAt: "2026-10-05T18:04:38.312Z", workspaceId: W, changes: ["completedAt", "status"] });
    expect(e.data).toEqual(serialiseTask(OUTBOX_TASK, APP));
  });
  it("task.deleted says how", () => {
    expect(serialiseEvent(ev("task.deleted", { task: OUTBOX_TASK, deletion: "archived" })).deletion).toBe("archived");
    expect(serialiseEvent(ev("task.deleted", { task: OUTBOX_TASK, deletion: "moved" })).deletion).toBe("moved");
    expect(serialiseEvent(ev("task.deleted", { task: OUTBOX_TASK })).deletion).toBe("deleted");
  });
  it("comment.created carries its task", () => {
    const e = serialiseEvent(ev("comment.created", {
      comment: { id: "c", body: "Nice", task_id: "t", user_id: "u", author_name: "Gus", mentions: [], parent_id: null, created_at: "2026-10-05T18:04:38.3+00:00" },
      task: { id: "t", title: "Ship it", project_id: "p-w", workspace_id: W },
    }), APP);
    expect(e.data).toMatchObject({ object: "comment", body: "Nice", authorName: "Gus", task: { id: "t", title: "Ship it", projectId: "p-w", url: "https://www.kanbo.co.uk/?task=t" } });
  });
  it("project, member and ping", () => {
    expect(serialiseEvent(ev("project.updated", { project: { id: "p", name: "N" }, changes: ["name", "user_id"] })).changes).toEqual(["name"]);
    expect(serialiseEvent(ev("member.joined", { member: { id: "m", workspace_id: W, user_id: "u", status: "active", role: "member" } })).data).toMatchObject({ object: "member" });
    const ping = serialiseEvent({ outbox_id: "9", event: "ping", created_at: "2026-10-05T18:00:00Z", workspace_id: null, payload: { webhook: { id: "w", url: "https://x.example.com/h", events: ["task.created"] } } });
    expect(ping).toMatchObject({ id: "evt_9", type: "ping", workspaceId: null, data: { webhookId: "w", events: ["task.created"] } });
  });
  it("kudos.given (0048): who thanked whom, the emoji and note, and the task", () => {
    const e = serialiseEvent(OUTBOX_KUDOS, APP);
    expect(e).toMatchObject({ id: "evt_1", type: "kudos.given", workspaceId: "32bcfe00-b584-4a9b-a861-d331bceb69b0", createdAt: "2026-10-09T17:41:31.698Z" });
    expect(e.data).toEqual({
      object: "kudos", id: "f7fb9ef1-c395-4077-97c2-3405baa5b9e6", taskId: "610f3019-387f-44ec-9c9e-50613b791fe6",
      workspaceId: "32bcfe00-b584-4a9b-a861-d331bceb69b0",
      fromUserId: "56709045-a8fa-42c1-8c2b-80f424fe596e", fromName: "Theo Hart",
      toUserId: "a89a2412-b64a-49e4-bb75-10dc9466bba2", toName: "Sana Rao",
      emoji: "👏", note: "Great work", createdAt: "2026-10-09T17:41:31.698Z",
      task: { id: "610f3019-387f-44ec-9c9e-50613b791fe6", title: "Launch deck", projectId: "fe601abf-a2e0-4f29-ac9a-49eacd1b4f20",
        workspaceId: "32bcfe00-b584-4a9b-a861-d331bceb69b0", status: "done", url: "https://www.kanbo.co.uk/?task=610f3019-387f-44ec-9c9e-50613b791fe6" },
    });
    // a payload missing its pieces still serialises (never throws)
    expect(serialiseEvent({ ...OUTBOX_KUDOS, payload: {} }).data).toMatchObject({ object: "kudos", id: "", emoji: "🎉", note: null, task: { id: "", status: null, url: null } });
  });
  it("status_update.posted (0054): the update, its sections and Asks, who posted it and its project", () => {
    const o: OutboxEvent = { outbox_id: 9, event: "status_update.posted", created_at: "2026-11-10T09:00:00.000Z", workspace_id: "ws-1", payload: {
      author_name: "Sana Rao",
      project: { id: "11111111-1111-4111-8111-111111111111", name: "Brand Refresh", workspace_id: "ws-1" },
      status_update: { id: "su-1", project_id: "11111111-1111-4111-8111-111111111111", workspace_id: "ws-1", user_id: "u-sana", author_id: "u-sana",
        summary: "Hero waits on copy.", status: "at_risk", sections: { risks: "Copy late", asks: "Approve the hero", gossip: "x" }, ask_user_ids: ["u-dan"],
        recovery_plan: "Maya writes it", target_date: "2026-11-20", created_at: "2026-11-10T09:00:00+00:00", edited_at: null },
    } };
    const e = serialiseEvent(o, APP);
    expect(e).toMatchObject({ id: "evt_9", type: "status_update.posted", workspaceId: "ws-1" });
    expect(e.data).toEqual({
      object: "status_update", id: "su-1", projectId: "11111111-1111-4111-8111-111111111111", workspaceId: "ws-1", authorId: "u-sana", authorName: "Sana Rao",
      status: "at_risk", summary: "Hero waits on copy.", sections: { risks: "Copy late", asks: "Approve the hero" }, askUserIds: ["u-dan"],
      recoveryPlan: "Maya writes it", targetDate: "2026-11-20", createdAt: "2026-11-10T09:00:00.000Z",
      project: { id: "11111111-1111-4111-8111-111111111111", name: "Brand Refresh", workspaceId: "ws-1", url: "https://www.kanbo.co.uk/p/11111111-1111-4111-8111-111111111111" },
    });
    // a personal one (no project to name) and a payload missing its pieces still serialise
    expect(serialiseEvent({ ...o, payload: { status_update: { id: "su-2", project_id: "p-personal", status: "on_hold", summary: "Paused" }, project: null } }).data)
      .toMatchObject({ id: "su-2", status: "on_hold", sections: null, askUserIds: [], project: null });
    expect(serialiseEvent({ ...o, payload: {} }).data).toMatchObject({ object: "status_update", id: "", status: "on_track", project: null });
  });
  it("approval.decided: the request (status after it), its reviews, its task and the decision", () => {
    const e = serialiseEvent(OUTBOX_APPROVAL_DECIDED, APP);
    const p = OUTBOX_APPROVAL_DECIDED.payload as Record<string, Record<string, unknown>>;
    expect(e).toMatchObject({ id: "evt_2", type: "approval.decided", workspaceId: p.approval.workspace_id, createdAt: "2026-10-09T00:36:53.627Z" });
    const d = e.data as ApiApprovalEvent;
    expect(d).toMatchObject({
      object: "approval", id: p.approval.id, taskId: p.task.id, status: "changes_requested", rule: "all", note: "Is the tone right?",
      title: "Homepage copy", attachmentId: p.approval.attachment_id, requestedBy: p.approval.requested_by,
      createdAt: "2026-10-09T00:36:53.620Z", resolvedAt: "2026-10-09T00:36:53.627Z", url: `https://www.kanbo.co.uk/?task=${p.task.id}`,
      task: { id: p.task.id, title: "Homepage copy", status: "todo", dueDate: "2026-10-16", projectId: p.task.project_id, url: `https://www.kanbo.co.uk/?task=${p.task.id}` },
      decision: { decision: "changes_requested", comment: "Shorter, please", decidedAt: "2026-10-09T00:36:53.627Z" },
    });
    expect(d.reviewers).toHaveLength(3);
    expect(d.reviewers.filter((r) => r.decision === "changes_requested")).toEqual([
      { userId: (p.decision as Record<string, unknown>).user_id, decision: "changes_requested", comment: "Shorter, please", decidedAt: "2026-10-09T00:36:53.627Z" },
    ]);
    // never the reviewers' approval_id or anything else the row carries
    expect(Object.keys(d.reviewers[0]).sort()).toEqual(["comment", "decidedAt", "decision", "userId"]);
  });
  it("approval.requested has decision null; a cancel is approval.decided with decision cancelled", () => {
    const req = serialiseEvent({ ...OUTBOX_APPROVAL_DECIDED, event: "approval.requested" }, APP).data as ApiApprovalEvent;
    expect(req.decision).toBeNull();
    const c = serialiseEvent(OUTBOX_APPROVAL_CANCELLED, APP).data as ApiApprovalEvent;
    expect(c.status).toBe("cancelled");
    expect(c.decision).toMatchObject({ decision: "cancelled", comment: null });
    expect(c.decision?.userId).toBe((OUTBOX_APPROVAL_CANCELLED.payload!.approval as Record<string, unknown>).requested_by);
  });
  it("approvals: unknown values fall back safely; no app address → url null", () => {
    const a = serialiseApproval({ id: "a", task_id: "t", workspace_id: W, status: "weird", rule: "most", title: null, note: "" }, [{ user_id: "u", decision: "maybe" }, null, { decision: "approved" }]);
    expect(a).toMatchObject({ status: "pending", rule: "any", title: "", note: null, url: null, reviewers: [{ userId: "u", decision: null, comment: null, decidedAt: null }] });
  });
  it("the CRM's events (0062): ids and what changed, nothing else", () => {
    const crm = (event: string, p: Record<string, unknown>) => serialiseEvent({ outbox_id: 12, event, created_at: "2026-12-26T09:00:00.000Z", workspace_id: "ws-1", payload: { crm: { name: "Never sent", ...p } } }, APP);
    expect(crm("record.updated", { id: "r", object_id: "o", record_id: "r", attribute_ids: ["a", "b"], actor: "u", source: "import" }))
      .toEqual({ id: "evt_12", type: "record.updated", createdAt: "2026-12-26T09:00:00.000Z", workspaceId: "ws-1", data: { object: "crm_record", id: "r", objectId: "o", attributeIds: ["a", "b"], changedBy: "u", source: "import" } });
    expect(crm("record.deleted", { id: "r", object_id: "o", into_id: "k" }).data).toEqual({ object: "crm_record", id: "r", objectId: "o", mergedInto: "k", changedBy: null, source: "system" });
    expect(crm("entry.added", { id: "e", object_id: "o", record_id: "r", list_id: "l", source: "person" }).data).toEqual({ object: "crm_entry", id: "e", objectId: "o", recordId: "r", listId: "l", changedBy: null, source: "person" });
    expect(crm("note.created", { id: "n", object_id: "o", record_id: "r", actor: "u", source: "api" }).data).toEqual({ object: "crm_note", id: "n", objectId: "o", recordId: "r", changedBy: "u", source: "api" });
  });
  it("throws on an event it doesn't know", () => {
    expect(() => serialiseEvent(ev("user.deleted", {}))).toThrow(/unknown webhook event/);
  });
  it("changedFields drops unknown columns and de-duplicates", () => {
    expect(changedFields(["status", "status", "position", "due_date"], TASK_COLUMN_FIELDS)).toEqual(["dueDate", "status"]);
    expect(changedFields("nope", TASK_COLUMN_FIELDS)).toEqual([]);
  });
});

describe("the 0046 capture triggers watch exactly the serialised columns", () => {
  const colsIn = (fn: string) => {
    const body = migration.split(`function public.${fn}()`)[1];
    const m = /cols constant text\[\] := array\[([\s\S]*?)\];/.exec(body);
    return (m?.[1].match(/'([a-z_]+)'/g) ?? []).map((s) => s.slice(1, -1)).sort();
  };
  it("tasks", () => expect(colsIn("webhook_capture_task")).toEqual(Object.keys(TASK_COLUMN_FIELDS).sort()));
  it("projects", () => expect(colsIn("webhook_capture_project")).toEqual(Object.keys(PROJECT_COLUMN_FIELDS).sort()));
});
