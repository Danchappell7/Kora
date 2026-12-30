import { afterEach, describe, expect, it, vi } from "vitest";
import { crmPath, currentRoute, go, guardNavigation, isCrmAddress, mayLeave, parseCrmPath, type CrmRoute } from "./router";

const back = (r: CrmRoute) => { const u = new URL(crmPath(r), "https://x.test"); return parseCrmPath(u.pathname, u.search); };

describe("the CRM's addresses", () => {
  const all: CrmRoute[] = [
    { page: "home" }, { page: "notifications" }, { page: "ask" }, { page: "ask", id: "q1" }, { page: "tasks" }, { page: "tasks", id: "t1" }, { page: "import", tab: "history" }, { page: "import", tab: "notes", draftId: "d1" }, { page: "emails", open: "i1" }, { page: "tasks" }, { page: "notes" }, { page: "notes", id: "n1" }, { page: "calls", id: "c1" },
    { page: "emails", tab: "outbox" }, { page: "emails", tab: "templates" }, { page: "reports" }, { page: "reports", id: "d1" },
    { page: "sequences" }, { page: "sequences", id: "s1", tab: "people" },
    { page: "campaigns" }, { page: "campaigns", id: "new" }, { page: "campaigns", id: "12" }, { page: "campaigns", id: "12", view: "report" }, { page: "campaigns", id: "12", view: "design" }, { page: "campaigns", tab: "contacts" }, { page: "campaigns", tab: "contacts", id: "7" }, { page: "campaigns", tab: "audiences" }, { page: "campaigns", tab: "audiences", id: "3" }, { page: "campaigns", tab: "settings" }, { page: "campaigns", tab: "settings", id: "1" },
    { page: "workflows", id: "w1", tab: "runs", runId: "r1" },
    { page: "object", slug: "people" }, { page: "object", slug: "people", view: "v1" }, { page: "record", slug: "people", id: "r 1/2" }, { page: "record", slug: "deals", id: "r1", tab: "notes" },
    { page: "list", id: "l1", view: "v2" }, { page: "import" }, { page: "import", objectSlug: "companies" }, { page: "import", listId: "l1" },
    { page: "settings", section: "general" }, { page: "settings", section: "objects", id: "o1", sub: "attributes" },
  ];
  it("round-trip, ids that need encoding too", () => { for (const r of all) expect(back(r), crmPath(r)).toEqual(expect.objectContaining(r)); });
  it("are the CRM's only under /crm", () => {
    expect(isCrmAddress("/crm")).toBe(true);
    expect(isCrmAddress("/crm/o/people")).toBe(true);
    expect(isCrmAddress("/crmx")).toBe(false);
    expect(isCrmAddress("/today")).toBe(false);
  });
  it("open Home when unknown", () => {
    for (const p of ["/crm/", "/crm/nowhere", "/crm/o", "/crm/l"]) expect(parseCrmPath(p, "").page, p).toBe("home");
  });
});

describe("going somewhere", () => {
  afterEach(() => window.history.replaceState({}, "", "/"));
  it("adds to Back once, and says so to the page", () => {
    window.history.replaceState({}, "", "/crm");
    const before = window.history.length;
    go({ page: "tasks" });
    expect(currentRoute()).toEqual({ page: "tasks" });
    go({ page: "tasks" });
    expect(window.history.length).toBe(before + 1);
  });
  it("a page with unsaved work can say no, to another page and to leaving", () => {
    window.history.replaceState({}, "", "/crm/notes");
    const guard = vi.fn(() => false);
    const off = guardNavigation(guard);
    go({ page: "tasks" });
    expect(currentRoute().page).toBe("notes");
    expect(mayLeave()).toBe(false);
    expect(guard).toHaveBeenLastCalledWith(null);
    off();
    go({ page: "tasks" });
    expect(currentRoute().page).toBe("tasks");
    expect(mayLeave()).toBe(true);
  });
});
