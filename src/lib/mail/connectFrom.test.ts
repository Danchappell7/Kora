import { beforeEach, describe, expect, it } from "vitest";
import { noteConnectFrom, takeConnectFrom } from "./connectFrom";

describe("going back to where a mailbox was connected from", () => {
  beforeEach(() => localStorage.clear());

  it("takes people back to the CRM page they set off from, once", () => {
    noteConnectFrom("/crm/emails?view=mine", 1_000);
    expect(takeConnectFrom(61_000)).toBe("/crm/emails?view=mine");
    expect(takeConnectFrom(61_000)).toBeNull();
  });

  it("keeps a mailbox's trip and a calendar's apart", () => {
    noteConnectFrom("/crm/emails", 0); noteConnectFrom("/crm/settings/email", 0, "calendar");
    expect([takeConnectFrom(1, "calendar"), takeConnectFrom(1, "calendar"), takeConnectFrom(1)]).toEqual(["/crm/settings/email", null, "/crm/emails"]);
  });

  it("forgets a trip nobody finished", () => {
    noteConnectFrom("/crm/emails", 0);
    expect(takeConnectFrom(31 * 60_000)).toBeNull();
  });

  it("only ever goes to the CRM: never another site, or another part of Kanbo", () => {
    for (const bad of ["https://evil.example/crm", "//evil.example/crm", "/crmx", "/", "javascript:alert(1)", "/today"]) {
      noteConnectFrom(bad, 0);
      expect(takeConnectFrom(1), bad).toBeNull();
      localStorage.setItem("kanbo-mail-connect-from", JSON.stringify({ path: bad, at: 0 }));
      expect(takeConnectFrom(1), bad).toBeNull();
    }
    localStorage.setItem("kanbo-mail-connect-from", "not json");
    expect(takeConnectFrom(1)).toBeNull();
  });
});
