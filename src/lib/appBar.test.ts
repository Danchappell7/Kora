import { afterEach, describe, expect, it, vi } from "vitest";
import { crmLeftAt, leaveCrmAt, toTop } from "./appBar";

afterEach(() => { sessionStorage.clear(); document.body.innerHTML = ""; });

describe("the app's one bar", () => {
  it("goes back to where the CRM was left, and to its Home when that isn't one of its pages", () => {
    expect(crmLeftAt()).toBe("/crm");
    leaveCrmAt("/crm/o/deals?view=v2");
    expect(crmLeftAt()).toBe("/crm/o/deals?view=v2");
    for (const odd of ["/crmx", "https://example.com/crm", "//example.com", "/tasks"]) { leaveCrmAt(odd); expect(crmLeftAt()).toBe("/crm"); }
  });

  it("a tap on the clock goes to the top of what's in the middle of the screen", () => {
    document.body.innerHTML = `<div id="page"><div id="list"><p id="row">x</p></div></div>`;
    const [page, list, row] = ["page", "list", "row"].map((id) => document.getElementById(id)!);
    page.scrollTop = 80; list.scrollTop = 40;
    page.scrollTo = vi.fn(); list.scrollTo = vi.fn();
    document.elementFromPoint = () => row;
    toTop();
    expect(list.scrollTo).toHaveBeenCalledWith({ top: 0, behavior: "smooth" });
    expect(page.scrollTo).not.toHaveBeenCalled();
    list.scrollTop = 0;
    toTop();
    expect(page.scrollTo).toHaveBeenCalledTimes(1);
  });
});
