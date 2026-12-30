import { describe, expect, it } from "vitest";
import { homeOf, PHONE_APP, phoneMark } from "./phoneApp";

const WEB = "https://www.kanbo.co.uk";

describe("back from Google, to the website or the app", () => {
  it("goes back to where they set off from", () => {
    expect(homeOf("app." + phoneMark("phone") + "2f1c", "app.", WEB)).toBe(PHONE_APP);
    expect(homeOf("app." + phoneMark(null) + "2f1c", "app.", WEB)).toBe(WEB);
  });
  it("only ever knows those two", () => {
    for (const odd of [null, "", "phone.2f1c", "2f1c", "app.2f1c.phone.", "https://example.com"]) expect(homeOf(odd, "app.", WEB)).toBe(WEB);
    for (const odd of [undefined, "", "PHONE", "https://example.com", { from: "phone" }]) expect(phoneMark(odd)).toBe("");
  });
  it("is an address the browser can be sent to, with the answer behind it", () => {
    const u = new URL(`${PHONE_APP}/?${new URLSearchParams({ calendar: "finish", calendar_state: "app.phone.1", calendar_code: "4/0A" })}`);
    expect(u.protocol).toBe("uk.co.kanbo.app:");
    expect(u.searchParams.get("calendar_code")).toBe("4/0A");
  });
});
