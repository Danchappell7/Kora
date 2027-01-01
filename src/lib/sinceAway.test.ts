/* The one line above Today's brief, for somebody who has been away. */
import { describe, expect, it } from "vitest";
import type { Activity, Task } from "../data/types";
import { sinceLine, sinceWhen } from "./sinceAway";

const now = new Date(2027, 0, 6, 9).getTime(), left = new Date(2027, 0, 5, 18).getTime();      // (a Wednesday)
const item = (kind: Activity["kind"], o: Partial<Activity> = {}): Activity => ({ id: Math.random().toString(36), taskId: "t1", taskTitle: "Order the new sign", kind, detail: "Leo Grant", createdAt: new Date(now - 3_600_000).toISOString(), ...o });
const say = (...xs: Activity[]) => sinceLine(xs, new Map<string, Task>([["form", { id: "form", assigneeId: "me", description: "Request via Repairs" } as Task]]), "me", left, now);

describe("what came while they were away", () => {
  it("says comments and new tasks, and the rest in one number", () => {
    expect(say(item("comment"), item("mention"), item("comment"), item("assigned"), item("assigned", { taskId: "t2" }))).toBe("Since yesterday: 3 comments, 2 new tasks");
    expect(say(item("comment"))).toBe("Since yesterday: 1 comment");
    expect(say(item("assigned"), item("kudos"), item("approval"))).toBe("Since yesterday: 1 new task, 2 other things");
    expect(say(item("kudos"))).toBe("Since yesterday: 1 new thing");
    expect(say(item("created", { taskId: "form" }))).toBe("Since yesterday: 1 new task");   // (it came in by a form, with their name on it)
  });
  it("nothing new: no line. Read already, from before they left, or what they did themselves isn't new", () => {
    expect(say()).toBeNull();
    expect(say(item("comment", { readAt: "2027-01-06T08:30:00Z" }), item("comment", { createdAt: new Date(left - 1000).toISOString() }), item("completed"), item("created"))).toBeNull();
    expect(sinceLine([item("comment")], new Map(), "me", null, now)).toBeNull();
  });
  it("the day they were last here, by name", () => {
    const at = (...d: [number, number, number, number]) => sinceWhen(new Date(...d).getTime(), now);
    expect([at(2027, 0, 6, 2), at(2027, 0, 5, 23), at(2027, 0, 4, 1), at(2026, 11, 31, 9), at(2026, 11, 30, 9)]).toEqual(["While you were away", "Since yesterday", "Since Monday", "Since Thursday", "Since 30 December 2026"]);
    expect(sinceWhen(new Date(2027, 4, 1).getTime(), new Date(2027, 5, 20).getTime())).toBe("Since 1 May");
  });
});
