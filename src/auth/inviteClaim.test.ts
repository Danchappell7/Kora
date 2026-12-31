import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLAIM_KEEP_MS, CLAIM_KEY, forgetClaim, pendingClaim, takeClaim } from "./inviteClaim";

const T = "aB-_".repeat(10) + "xyz";
const at = (url: string) => window.history.replaceState({ here: 1 }, "", url);
const address = () => window.location.pathname + window.location.search + window.location.hash;
beforeEach(() => { forgetClaim(); sessionStorage.clear(); at("/"); });
afterEach(() => { vi.restoreAllMocks(); });

describe("the secret in an invitation's link", () => {
  it("goes from the address, and the rest of it stays", () => {
    at(`/?token_hash=th&type=invite&claim=${T}#x`);
    expect(takeClaim()).toBe(true);
    expect(address()).toBe("/?token_hash=th&type=invite#x");
    expect(window.history.state).toEqual({ here: 1 });
    expect(pendingClaim()).toBe(T);
  });
  it("waits an hour, through a new page, and until it's forgotten", async () => {
    at(`/?claim=${T}`);
    const now = Date.now();
    takeClaim(now);
    vi.resetModules();
    const next = await import("./inviteClaim");
    expect(next.pendingClaim(now + CLAIM_KEEP_MS - 1)).toBe(T);
    expect(next.pendingClaim(now + CLAIM_KEEP_MS)).toBeNull();
    forgetClaim();
    expect(pendingClaim(now)).toBeNull();
    expect(sessionStorage.getItem(CLAIM_KEY)).toBeNull();
  });
  it("anything but 43 characters is dropped, from the address too", () => {
    for (const bad of ["", "abc", T + "a", T.slice(1) + "%2F", "%00"]) {
      at(`/?claim=${bad}`);
      expect(takeClaim(), bad).toBe(false);
      expect(address()).toBe("/");
      expect(pendingClaim()).toBeNull();
    }
    at("/today?x=1"); expect(takeClaim()).toBe(false); expect(address()).toBe("/today?x=1");
    sessionStorage.setItem(CLAIM_KEY, "{"); expect(pendingClaim()).toBeNull();
  });
  it("where the browser keeps nothing, it waits for as long as the page stays", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    at(`/?claim=${T}`);
    expect(takeClaim()).toBe(true);
    expect(pendingClaim()).toBe(T);
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => { throw new Error("blocked"); });
    forgetClaim();
    expect(pendingClaim()).toBeNull();
  });
});
