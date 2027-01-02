import { describe, expect, it } from "vitest";
import type { Task } from "../../data/types";
import { toPlace } from "./place";

const t = (id: string, o: Partial<Task> = {}): Task => ({ id, title: id, description: "", status: "todo", priority: "medium", projectId: "p", assigneeId: "me", tags: [], dependencies: [], subtasks: [], focusMin: 0, comments: 0, aiScore: 0, ...o }) as Task;
const ids = (tasks: Task[], q = "") => { const g = toPlace(tasks, "me", "2027-01-06", 1, q); return { late: g.late.map((x) => x.id), week: g.week.map((x) => x.id), none: g.none.map((x) => x.id) }; };   // a Wednesday

describe("tasks to put on the calendar", () => {
  it("late ones, this week's that have no time yet, and the ones with no day", () => {
    expect(ids([t("late", { dueDate: "2027-01-04" }), t("later", { dueDate: "2027-01-02" }), t("today", { dueDate: "2027-01-06" }), t("sunday", { dueDate: "2027-01-10" }), t("monday", { dueDate: "2027-01-11" }), t("timed", { dueDate: "2027-01-07", dueTime: "10:00" }), t("none")]))
      .toEqual({ late: ["later", "late"], week: ["today", "sunday"], none: ["none"] });
  });
  it("only mine (or mine with somebody), only what's still to do, and nothing that's in today's plan already", () => {
    expect(ids([t("theirs", { assigneeId: "x" }), t("shared", { assigneeId: "x", collaborators: ["me"] }), t("done", { status: "done" }), t("away", { archivedAt: "2027-01-01" }), t("planned", { planToday: true, scheduled: 600 })])).toEqual({ late: [], week: [], none: ["shared"] });
  });
  it("the pressing ones first", () => expect(ids([t("low", { priority: "low" }), t("urgent", { priority: "urgent" }), t("high", { priority: "high" })]).none).toEqual(["urgent", "high", "low"]));
  it("found by any word of the title", () => expect(ids([t("Write the brief"), t("Call Gantry Works")], "brie").none).toEqual(["Write the brief"]));
  it("in a search, this week's are found with their time too, and later ones", () => expect(ids([t("Call one", { dueDate: "2027-01-07", dueTime: "10:00" }), t("Call two", { dueDate: "2027-03-07" })], "call").week).toEqual(["Call one", "Call two"]));
});
