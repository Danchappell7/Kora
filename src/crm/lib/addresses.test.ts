import { describe, expect, it } from "vitest";
import { addressesIn } from "./addresses";

describe("the addresses in what was pasted", () => {
  // every piece with an @ is one or is shown: a no is never somebody else's, and never dropped without a word
  it.each<[string, string[], string[]]>([
    ["Ada Lovelace <Ada@Acme.example>; ben@acme.example\ncat@acme.example\tdee@acme.example", ["ada@acme.example", "ben@acme.example", "cat@acme.example", "dee@acme.example"], []],
    ["o'brien@acme.example, 'ann.o'neill@acme.example'", ["o'brien@acme.example", "ann.o'neill@acme.example"], []],
    ["o’brien@acme.example ‘ada@acme.example’", ["o'brien@acme.example", "ada@acme.example"], []],      // (a word processor curls them)
    ["Please take ada@acme.example off. And ben@acme.example!", ["ada@acme.example", "ben@acme.example"], []],
    ["mailto:ada@acme.example?subject=Stop [\"ben@acme.example\",\"BEN@acme.example\"] {\"email\":\"cat@acme.example\"}", ["ada@acme.example", "ben@acme.example", "cat@acme.example"], []],
    ["info@münchen.example", ["info@xn--mnchen-3ya.example"], []],
    ["not-one@ | ada@acme | a@b@acme.example | •ada@acme.example", [], ["not-one@", "ada@acme", "a@b@acme.example", "•ada@acme.example"]],
    ["ada @ acme.example\nben @acme.example\ncat@ acme.example", [], ["ada @ acme.example", "ben @acme.example", "cat@ acme.example"]],
    ["Nobody at all, thanks", [], []],
  ])("%s", (text, good, bad) => { expect(addressesIn(text)).toEqual({ good, bad }); expect(addressesIn(text, true)).toEqual({ good, bad }); });
  it("one with other letters in front of its @ is somebody's too, only not somebody a campaign can go to", () => {
    expect(addressesIn("josé@acme.example ada@acme.example")).toEqual({ good: ["josé@acme.example", "ada@acme.example"], bad: [] });
    expect(addressesIn("josé@acme.example ada@acme.example", true)).toEqual({ good: ["ada@acme.example"], bad: ["josé@acme.example"] });
  });
});
