/* What the sidebar shows as open: the one thing you're on, not everything of its kind. */
import { describe, expect, it } from "vitest";
import { isHere } from "./nav";

describe("isHere", () => {
  it("a favourite record is lit on its own page only", () => {
    const fav = { page: "record", slug: "companies", id: "a" } as const;
    expect(isHere(fav, { page: "record", slug: "companies", id: "a", tab: "notes" })).toBe(true);
    expect(isHere(fav, { page: "record", slug: "companies", id: "b" })).toBe(false);
    expect(isHere(fav, { page: "object", slug: "companies" })).toBe(false);
  });
  it("a favourite view is lit while that view shows, and its object for every view and record", () => {
    const fav = { page: "object", slug: "deals", view: "mine" } as const, deals = { page: "object", slug: "deals" } as const;
    expect(isHere(fav, { page: "object", slug: "deals", view: "mine" })).toBe(true);
    expect(isHere(fav, { page: "object", slug: "deals", view: "pipeline" })).toBe(false);
    expect(isHere(fav, { page: "object", slug: "deals" })).toBe(false);
    for (const route of [{ page: "object", slug: "deals", view: "mine" }, { page: "record", slug: "deals", id: "d" }] as const) expect(isHere(deals, route)).toBe(true);
    expect(isHere(deals, { page: "object", slug: "people" })).toBe(false);
  });
  it("a section is lit for everything inside it; one favourite workflow only for itself", () => {
    expect(isHere({ page: "workflows" }, { page: "workflows", id: "w1", tab: "runs" })).toBe(true);
    expect(isHere({ page: "workflows", id: "w2" }, { page: "workflows", id: "w1" })).toBe(false);
    expect(isHere({ page: "reports", id: "r1" }, { page: "reports" })).toBe(false);
    expect(isHere({ page: "list", id: "l1" }, { page: "list", id: "l1", view: "v" })).toBe(true);
  });
});
