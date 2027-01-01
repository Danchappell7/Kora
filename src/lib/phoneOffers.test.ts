/* What the phone app offers by itself: which, when, and never again. */
import { beforeEach, describe, expect, it } from "vitest";
import type { Task } from "../data/types";
import { dayIsTheirs, mayOffer, offered, offersAfterSignOut, offersOf, ringsFor } from "./phoneOffers";

const task = (o: Partial<Task>): Task => ({ id: Math.random().toString(36), title: "Call the printer", status: "todo", assigneeId: "me", createdBy: "me", ...o } as Task);
beforeEach(() => { localStorage.clear(); localStorage.setItem("kanbo-app-visits", "4"); });

describe("the phone's offers", () => {
  it("never both on one visit, and an unanswered one is gone with the next", () => {
    expect(mayOffer("notices", offersOf("me"), 4)).toBe(true); expect(mayOffer("widget", offersOf("me"), 4)).toBe(true);
    offered("me", "notices", { visit: 4 });
    expect(mayOffer("notices", offersOf("me"), 4)).toBe(true);     // (still the same one: they went to another page and back)
    expect(mayOffer("widget", offersOf("me"), 4)).toBe(false);
    expect(mayOffer("notices", offersOf("me"), 5)).toBe(false); expect(mayOffer("widget", offersOf("me"), 5)).toBe(true);
  });
  it("answered is the last of it, and the other one waits for another visit", () => {
    offered("me", "widget", { visit: 4, answer: "no" });
    expect([4, 5, 40].map((v) => mayOffer("widget", offersOf("me"), v))).toEqual([false, false, false]);
    expect(mayOffer("notices", offersOf("me"), 4)).toBe(false); expect(mayOffer("notices", offersOf("me"), 5)).toBe(true);
  });
  it("is each person's own; signing out takes a yes to notices back (the phone's are off then), and never a no", () => {
    offered("me", "notices", { visit: 4, answer: "yes" }); expect(mayOffer("notices", offersOf("leo"), 5)).toBe(true);
    offersAfterSignOut("me"); expect(mayOffer("notices", offersOf("me"), 5)).toBe(true);
    offered("me", "notices", { visit: 5, answer: "no" }); offersAfterSignOut("me"); expect(mayOffer("notices", offersOf("me"), 6)).toBe(false);
  });
  it("notices: once a task has a time, or somebody gave them one", () => {
    expect(ringsFor([task({}), task({ dueDate: "2027-01-06" })], "me")).toBe(false);
    expect(ringsFor([task({ dueTime: "15:00" })], "me")).toBe(true); expect(ringsFor([task({ createdBy: "leo" })], "me")).toBe(true);
    expect(ringsFor([task({ dueTime: "15:00", status: "done" }), task({ dueTime: "15:00", assigneeId: "leo" }), task({ createdBy: "leo", archivedAt: "2027-01-01" })], "me")).toBe(false);
  });
  it("the widget: on the second visit, or once they have three tasks of their own", () => {
    const o = offersOf("me"); expect(o.from).toBe(4);
    expect(dayIsTheirs([task({}), task({})], "me", o, 4)).toBe(false); expect(dayIsTheirs([task({}), task({}), task({})], "me", o, 4)).toBe(true);
    expect(dayIsTheirs([task({}), task({}), task({ createdBy: "leo" })], "me", o, 4)).toBe(false); expect(dayIsTheirs([], "me", o, 5)).toBe(true);
  });
});
