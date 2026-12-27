import { beforeEach, describe, expect, it, vi } from "vitest";
import { CrmError } from "../../data/backend";
import { deleteSettled, deleteWaits, finishDeletes, isWaiting } from "./later";

const at = (k: string) => localStorage.getItem(`kanbo-crm-deleting:${k}`);
const leave = () => window.dispatchEvent(new Event("pagehide"));
beforeEach(() => localStorage.clear());

describe("a delete that waits for Undo", () => {
  it("is remembered when the page goes, and forgotten once undone", () => {
    deleteWaits("a", "1"); deleteWaits("a", "2");
    expect(at("a")).toBeNull();
    leave();
    expect(JSON.parse(at("a")!)).toEqual(["1", "2"]);
    deleteSettled("a", "1"); deleteSettled("a", "2");
    expect(at("a")).toBeNull();
    expect(isWaiting("a", "1")).toBe(false);
  });
  it("is finished on the next visit", async () => {
    localStorage.setItem("kanbo-crm-deleting:b", JSON.stringify(["1", 7, "2"]));
    const del = vi.fn(async () => undefined), hide = vi.fn();
    await finishDeletes("b", del, { hide });
    expect(del.mock.calls).toEqual([["1"], ["2"]]);
    expect(hide).toHaveBeenCalledTimes(2);
    expect(at("b")).toBeNull();
    await finishDeletes("b", del);
    expect(del).toHaveBeenCalledTimes(2);
  });
  it("waits while offline, lets go of what's gone already, and brings back what can't be deleted", async () => {
    localStorage.setItem("kanbo-crm-deleting:c", JSON.stringify(["off", "gone", "no"]));
    const why: Record<string, CrmError> = { off: new CrmError("OFFLINE", "x"), gone: new CrmError("CRM_NOT_FOUND", "x"), no: new CrmError("UNKNOWN", "x") };
    const back = vi.fn();
    await finishDeletes("c", async (id) => { throw why[id]; }, { back });
    expect(back.mock.calls).toEqual([["no"]]);
    expect(JSON.parse(at("c")!)).toEqual(["off"]);
  });
  it("copes with nonsense in storage", async () => {
    localStorage.setItem("kanbo-crm-deleting:d", "{oops");
    await expect(finishDeletes("d", async () => undefined)).resolves.toBeUndefined();
  });
});
