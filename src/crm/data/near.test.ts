import { describe, expect, it } from "vitest";
import { nameRank, nearness, slips } from "./near";

describe("where in a name what was typed is", () => {
  it("all of it, how it starts, a word, anywhere, then every half word; an address is never a name", () => {
    const ranks = (typed: string, ...names: string[]) => names.map((n) => nameRank(n, typed));
    expect(ranks("vale", "Vale", "Vale Homes", "Harbour & Vale", "Travale", "Tom Reed")).toEqual([0, 1, 2, 3, 6]);
    expect(ranks("harb val", "Harbour & Vale", "Harbour Travale", "Tom Reed")).toEqual([4, 5, 6]);
    expect(ranks("harbour and vale", "Harbour & Vale", "Harbour&Vale fit-out", "Harbour Vale")).toEqual([0, 1, 6]);
    expect(ranks("jose", "José", "JOSÉ Álvarez")).toEqual([0, 1]);
    expect(ranks("vale.example", "tom@vale.example")).toEqual([6]);
    expect(ranks("tom@vale.example", "tom@vale.example")).toEqual([0]);
  });
});

describe("how many slips from what was typed", () => {
  it("counts a letter missing, added, wrong or two swapped as one", () => {
    for (const t of ["castelford", "castlford", "casstleford", "castlaford", "vastleford"]) expect(slips(t, "castleford"), t).toBe(1);
    expect(slips("castleford", "castleford")).toBe(0);
    expect(slips("castelfrod", "castleford")).toBe(2);
    expect(slips("kastelfrod", "castleford")).toBeNull();
  });
  it("forgives one from four letters and two from eight, and nothing in a shorter word", () => {
    expect([slips("jhon", "john"), slips("jon", "john"), slips("tom", "tim"), slips("ab", "ba")]).toEqual([1, null, null, null]);
    expect([slips("marsch", "marsh"), slips("ellisno", "ellison"), slips("elilsno", "ellison")]).toEqual([1, 1, null]);
    expect(slips("jo", "john")).toBe(0);            // right so far
  });
  it("from five letters it can be the beginning of the word", () => {
    expect([slips("caste", "castleford"), slips("chirs", "christopher"), slips("jhon", "johnson")]).toEqual([1, 1, null]);
  });
});

describe("how near a name is", () => {
  it("every word has to be in it, or nearly; the first letter being right counts", () => {
    expect(nearness("Harbour & Vale", "harbour vael")).toBe(2);
    expect(nearness("Harbour & Vale", "arbour vale")).toBeNull();                      // "arbour" is in there as it is: the search finds that itself
    expect(nearness("Kastleford Dental", "castleford")!).toBeGreaterThan(nearness("Castelford Foods", "castleford")!);
    expect(nearness("Harbour & Vale", "harbour wharf")).toBeNull();
    expect(nearness("Siân O’Brien", "sian obrien")).toBe(3);
    expect(nearness("José Álvarez", "alvares")).toBe(2);
  });
  it("isn't asked of a name that's there as typed, or of words too short to guess from", () => {
    expect(nearness("Castleford Foods", "castleford")).toBeNull();
    expect([nearness("Tim Cole", "tom"), nearness("Tim Cole", ""), nearness("", "castleford")]).toEqual([null, null, null]);
  });
});
