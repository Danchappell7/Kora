/* ============================================================
   KANBO CRM — the sample, as a page opens it. On the live site Kanbo
   and its CRM are one database; their samples are two, each made by
   its own area. So from the moment the CRM's has been opened, Kanbo's
   sample has what it would have there: the CRM's project and tasks,
   what each task is about, and how many notifications wait
   (lib/crmSample.ts). One way only: what's changed in Kanbo's sample
   is forgotten when you leave it, on these tasks as on any other.
   ============================================================ */
import { energyOf, MEMBERS } from "../../data/data";
import type { Project, Task } from "../../data/types";
import { noteSampleCrm } from "../../lib/crmSample";
import type { CrmTask, Id } from "../../../supabase/functions/_shared/crm/types";
import { createDemoBackend, type DemoBackend, type DemoOptions } from "./demoBackend";
import { demoMemberId } from "./demoData";
import type { Space } from "./demoState";

/** Kanbo's ids are one list for every workspace; the sample CRM calls each workspace's project the same. */
const projectOf = (ws: Id): string => (ws === "ws-foundrise" ? "p-crm" : `p-crm-${ws}`);
const personOf = (id: Id | null): string => MEMBERS.find((m) => demoMemberId(m.id) === id)?.id ?? "";

/** As the live site makes the CRM's project (0062, crm_task_project): nobody's asked for an update on it. */
const project = (s: Space): Project => ({ id: projectOf(s.ws), name: "CRM tasks", emoji: "🤝", color: "oklch(0.74 0.14 230)", workspaceId: s.ws, ownerId: personOf(s.me.id), visibility: "workspace", updateRhythm: { cadence: "never", weekday: 5 },
  description: "Tasks from the CRM. Each one is linked to the people, companies or deals it’s about." });
const task = (s: Space, t: CrmTask): Task => {
  const row: Task = {
    id: t.id, title: t.title, description: "", status: t.done ? "done" : "todo", priority: "medium", projectId: projectOf(s.ws), workspaceId: s.ws, assigneeId: personOf(t.assigneeId), createdBy: personOf(t.createdBy),
    createdAt: t.createdAt, dueDate: t.dueDate ?? undefined, completedAt: t.completedAt ?? undefined, recurrence: t.recurrence ?? "none", tags: [], dependencies: [], subtasks: [], focusMin: 0, comments: 0, aiScore: 0,
  };
  return { ...row, energy: energyOf(row), dur: 0, scheduled: null, planToday: false };
};

export function openSample(opts?: DemoOptions): DemoBackend {
  const backend = createDemoBackend(opts);
  /** the next of a repeating task, made in Kanbo's sample: the CRM's hasn't got it */
  const carried = new Map<string, Id[]>();
  const recordsOf = (id: string, s: Space): Id[] | undefined => s.tasks.get(id)?.recordIds ?? carried.get(id);
  // (its own CRM isn't a guest's to see)
  const open = () => backend.opened().filter(({ s }) => s.me.role !== "guest");
  noteSampleCrm({
    projects: () => open().map(({ s }) => project(s)),
    tasks: () => open().flatMap(({ s }) => [...s.tasks.values()].map((t) => task(s, t))),
    here: () => Object.fromEntries(open().map(({ s }) => [s.ws, { projects: [projectOf(s.ws)], unread: [...s.notices.values()].filter((n) => n.userId === s.me.id && !n.readAt).length }])),
    about: (id) => open().flatMap(({ s, db }) => (recordsOf(id, s) ?? []).flatMap((r) => s.records.get(r) ?? []).sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : 1)).flatMap((r) => {
      const o = s.objects.get(r.objectId);
      return o && db.level(o) > 0 ? [{ id: r.id, name: r.name ?? "", logoUrl: r.logoUrl, slug: o.slug, kind: o.singular }] : [];
    })),
    carry: (from, to) => { for (const { s } of open()) { const ids = recordsOf(from, s); if (ids) carried.set(to, ids); } },
  });
  return backend;
}
