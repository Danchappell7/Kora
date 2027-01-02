import { describe, expect, it } from "vitest";
import { placeFor } from "./clear";

// (a phone of 844, with a sheet whose buttons begin at 780)
const at = (o: Partial<Parameters<typeof placeFor>[0]> = {}) => placeFor({ tall: 48, window: 844, seen: { top: 0, bottom: 844 }, foot: 780, field: null, ...o });
describe("where messages go while something is open on a phone", () => {
  it("just above the sheet's own buttons", () => expect(at()).toEqual({ up: false, at: 72 }));
  it("still there when the field that's typed in is somewhere else", () => expect(at({ field: { top: 300, bottom: 340 } }).up).toBe(false));
  it("at the top when they'd lie over that field", () => expect(at({ field: { top: 700, bottom: 740 } })).toEqual({ up: true, at: 8 }));
  it("above the keyboard, or at the top of what it leaves", () => { expect(at({ seen: { top: 0, bottom: 500 } })).toEqual({ up: false, at: 352 }); expect(at({ seen: { top: 120, bottom: 500 }, field: { top: 440, bottom: 480 } })).toEqual({ up: true, at: 128 }); });
  it("under the phone's own clock", () => expect(at({ notch: 47, field: { top: 700, bottom: 740 } }).at).toBe(55));
});
