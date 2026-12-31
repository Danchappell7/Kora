/* The two samples, side by side: once the CRM's has been opened, Kanbo's has the CRM's tasks, as the live site would. */
import { afterEach, describe, expect, it } from "vitest";
import { store } from "../../data/store";
import { noteSampleCrm, sampleCrm } from "../../lib/crmSample";
import { MEMBERS, PROJECTS } from "../../data/data";
import { openSample } from "./demoInKanbo";

afterEach(() => noteSampleCrm(null));
const boot = () => store.bootstrap(null);

describe("the sample CRM in Kanbo's sample", () => {
  it("Kanbo's sample is as it always was until the CRM's has been opened", async () => {
    const was = await boot();
    const crm = openSample({ quiet: true });
    expect((await boot()).tasks).toHaveLength(was.tasks.length); // (open, and no workspace in it yet)
    crm.bootSync("ws-foundrise");
    const now = await boot();
    expect(now.tasks.length).toBe(was.tasks.length + crm.space.tasks.size);
    expect(now.tasks.slice(0, was.tasks.length).map((t) => t.id)).toEqual(was.tasks.map((t) => t.id));
    expect(new Set(now.tasks.map((t) => t.position)).size).toBe(now.tasks.length);
    const its = (b: typeof now) => b.projects.filter((p) => p.id === "p-crm").map((p) => [p.name, p.workspaceId]);
    expect(its(now)).toEqual([["CRM tasks", "ws-foundrise"]]);
    PROJECTS.push(...now.projects.filter((p) => p.id === "p-crm")); // (what the app does with what it's given)
    expect(its(await boot())).toHaveLength(1);
    PROJECTS.splice(PROJECTS.findIndex((p) => p.id === "p-crm"), 1);
  });

  it("a task made in the CRM is there, whose it is and when it's due, and about the same record", async () => {
    const crm = openSample({ quiet: true });
    crm.bootSync("ws-foundrise");
    const harbour = crm.recordByName("Harbour & Vale"), maya = crm.space.members.find((m) => m.name === MEMBERS.find((x) => x.id === "m-1")!.name)!;
    const made = await crm.saveTask({ title: "Prepare the pitch", dueDate: "2026-12-28", assigneeId: maya.id, recordIds: [harbour.id], recurrence: "weekly" });
    const there = (await boot()).tasks.find((t) => t.id === made.id)!;
    expect(there).toMatchObject({ title: "Prepare the pitch", status: "todo", dueDate: "2026-12-28", assigneeId: "m-1", createdBy: "m-self", projectId: "p-crm", workspaceId: "ws-foundrise", recurrence: "weekly" });
    const about = [{ id: harbour.id, name: "Harbour & Vale", slug: "companies", kind: "Company", logoUrl: harbour.logoUrl }];
    expect(sampleCrm()!.about(made.id)).toEqual(about);
    // ticked off in Kanbo's sample, its next one is made there, about the same
    sampleCrm()!.carry(made.id, "t-next");
    expect(sampleCrm()!.about("t-next")).toEqual(about);
    sampleCrm()!.carry("t-next", "t-after");
    expect(sampleCrm()!.about("t-after")).toEqual(about);
    expect(sampleCrm()!.about("t-1")).toEqual([]);
  });

  it("says which project is the CRM's in each workspace opened, and how many notifications are unread", async () => {
    const crm = openSample({ quiet: true });
    const { unread } = crm.bootSync("ws-foundrise");
    crm.bootSync("ws-rillbrook");
    expect(sampleCrm()!.here()).toEqual({ "ws-foundrise": { projects: ["p-crm"], unread }, "ws-rillbrook": { projects: ["p-crm-ws-rillbrook"], unread: 0 } });
    expect(unread).toBeGreaterThan(0);
  });
});
