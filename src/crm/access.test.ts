import { describe, expect, it } from "vitest";
import type { Profile, Subscription } from "../data/types";
import { accessState, isGated, pickCrmWorkspace, type CrmWorkspace } from "./access";

const ws = (id: string, role: CrmWorkspace["role"] = "member"): CrmWorkspace => ({ id, name: id, logoUrl: null, role });
const profile = (p: Partial<Profile>) => ({ approved: true, suspended: false, ...p }) as Profile;
const ok = { profile: profile({}), admin: false, subscription: null, workspaces: [ws("a")], guestOf: [] as string[] };

describe("which workspace", () => {
  it("is Kanbo's last one, when its CRM is theirs to open", () => {
    expect(pickCrmWorkspace([ws("a"), ws("b")], "b")?.id).toBe("b");
    expect(pickCrmWorkspace([ws("a"), ws("b")], "personal")?.id).toBe("a");
    expect(pickCrmWorkspace([ws("a")], "one-they-left")?.id).toBe("a");
    expect(pickCrmWorkspace([], "a")).toBeNull();
  });
});

describe("who may come in", () => {
  it("asks what the app asks, in its order", () => {
    expect(accessState(ok)).toBe("ready");
    expect(accessState({ ...ok, profile: profile({ approved: false }) })).toBe("waiting");
    expect(accessState({ ...ok, profile: profile({ approved: false, suspended: true }) })).toBe("suspended");
    expect(accessState({ ...ok, profile: profile({ approved: false }), admin: true })).toBe("ready");
    const over = { status: "canceled", trialEndsAt: "2020-01-01T00:00:00Z", currentPeriodEnd: "2020-01-01T00:00:00Z" } as unknown as Subscription;
    expect(accessState({ ...ok, subscription: over })).toBe("unpaid");
    expect(accessState({ ...ok, workspaces: [], guestOf: ["Acme"] })).toBe("guest");
    expect(accessState({ ...ok, workspaces: [] })).toBe("none");
  });
  it("a profile that couldn't be read stops nobody", () => {
    expect(isGated(null)).toBe(false);
    expect(accessState({ ...ok, profile: null })).toBe("ready");
  });
});
