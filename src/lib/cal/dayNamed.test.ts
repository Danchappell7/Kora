import { describe, expect, it } from "vitest";
import { dayNamed, namedWords } from "./dayNamed";

const TODAY = "2027-01-05", day = (s: string) => dayNamed(s, TODAY)?.day ?? null;   // (a Tuesday)
describe("a day by its name", () => {
  it.each([["12 march", "2027-03-12"], ["March 12th", "2027-03-12"], ["12/3", "2027-03-12"], ["next friday", "2027-01-15"], ["friday", "2027-01-08"], ["in 3 weeks", "2027-01-26"], ["tomorrow", "2027-01-06"], ["1 dec 2025", "2025-12-01"], ["2026-08-14", "2026-08-14"],
    // (as it says itself under the field, and in the menu)
    ["Friday 12 March 2027", "2027-03-12"], ["fri, 12 march", "2027-03-12"], ["Wed 1 Dec 2025", "2025-12-01"]])("%s", (s, d) => { expect(day(s)).toBe(d); });
  it.each([["yesterday", "2027-01-04"], ["the day before yesterday", "2027-01-03"], ["last friday", "2027-01-01"], ["last tues", "2026-12-29"], ["Last Monday", "2027-01-04"], ["last week", "2026-12-28"], ["last month", "2026-12-05"], ["3 weeks ago", "2026-12-15"], ["a year ago", "2026-01-05"], ["two days ago", "2027-01-03"],
    ["in two weeks", "2027-01-19"], ["In Ten Days", "2027-01-15"], ["in 2 years", "2029-01-05"], ["the 12th", "2027-01-12"], ["5th", "2027-01-05"], ["the 3rd", "2027-02-03"], ["on the 31st", "2027-01-31"], ["15.3.2027", "2027-03-15"], ["15. 3. 2027", "2027-03-15"], ["5.1.26", "2026-01-05"], ["15.3.", "2027-03-15"]])("%s", (s, d) => { expect(dayNamed(s, TODAY)).toEqual({ day: d }); });
  it("the 31st is the next one there is; \"next year\" is its January", () => {
    expect(dayNamed("the 31st", "2027-02-10")).toEqual({ day: "2027-03-31" }); expect(dayNamed("the 30th", "2027-01-31")).toEqual({ day: "2027-03-30" }); expect(dayNamed("next year", TODAY)).toEqual({ day: "2028-01-01", month: true }); expect(dayNamed("last year", TODAY)).toEqual({ day: "2026-01-01", month: true });
    for (const s of ["last", "last lunch", "the 32nd", "the 0th", "12", "15.3", "31.2.2027", "9.30", "in two", "ago", "99999 days ago", "yesterday lunch"]) expect(day(s), s).toBeNull();
  });
  it("a month is its first day", () => {
    expect(dayNamed("march 2026", TODAY)).toEqual({ day: "2026-03-01", month: true }); expect(dayNamed("Sept 2028", TODAY)).toEqual({ day: "2028-09-01", month: true });
    expect(dayNamed("march", TODAY)).toEqual({ day: "2027-03-01", month: true }); expect(dayNamed("december", TODAY)).toEqual({ day: "2027-12-01", month: true });
  });
  it("anything more than a day is no day", () => { for (const s of ["", "  ", "lunch", "lunch on friday", "marching 2026", "30 feb", "3pm", "friday lunch", "2026", "may be late", "x".repeat(80)]) expect(day(s), s).toBeNull(); });
  it("is said with its year when that isn't this one", () => {
    expect(namedWords({ day: "2027-03-12" }, TODAY)).toBe("Friday 12 March"); expect(namedWords({ day: "2026-03-12" }, TODAY)).toBe("Thursday 12 March 2026"); expect(namedWords({ day: "2027-03-12" }, TODAY, true)).toBe("Friday 12 March 2027"); expect(namedWords({ day: "2026-03-01", month: true }, TODAY)).toBe("March 2026");
  });
});
