import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetSafety } from "./safety";
import { hasSlur, mayBeSaid, print } from "./wordFilter";

/** (turned by thirteen letters, so this isn't a page of them either) */
const said = (s: string) => s.replace(/[a-z]/gi, (c) => { const b = c < "a" ? 65 : 97; return String.fromCharCode(((c.charCodeAt(0) - b + 13) % 26) + b); });

describe("words nobody may write to a colleague", () => {
  it("finds them, however they're dressed up", () => {
    for (const w of ["avttre", "AVTTREF", "Avttn", "avtttttn", "a1ttre", "av66re".replace(/6/g, "t"), "jrgonpxf", "Tbyyljbt? ab: cvxrl", "tlccbf!!", "gbjryurnq.", "(xvxrf)", "tbbxf", "snttbg"]) {
      expect(hasSlur(said(w)), w).toBe(true);
    }
    expect(hasSlur(`Tell the ${said("jrgonpx")} to wait`)).toBe(true);
    expect(hasSlur(said("avttre").replace("i", "1").replace("e", "3"))).toBe(true);
    expect(hasSlur(said("avttre").replace("i", "í"))).toBe(true);
  });
  it("leaves ordinary words, names and dishes alone", () => {
    for (const w of ["Niger", "Nigeria", "Nigella", "snigger", "sniggering", "niggle", "niggles", "a niggling doubt", "negro", "Montenegro", "spook", "gobbledygook", "spic and span", "Scunthorpe", "cocktail", "Dick", "Dyke Road", "Van Dyke",
      "a chink in the armour", "crackers", "coon", "raccoon", "tranny", "transmission", "retarded", "Paki", "Pakistan", "bastard", "shit", "Sod it!", "class", "assess", "Heebie", "faggots and peas", "Gypsy", "gyp", "darkest", "2024!!!", "@Ada Park", "$100", "naïve café", ""]) {
      expect(hasSlur(w), w).toBe(false);
    }
  });
  it("somebody may be called that: only when it isn't written like a name, and never for an address or a link", () => {
    const name = said("Urro"), small = said("urro");
    expect(hasSlur(`Gracias ${name}`)).toBe(false);
    expect(hasSlur(`@${name} López will do it`)).toBe(false);
    expect(hasSlur(`Write to ${small}.lopez@acme.example or https://people.example/${small}`)).toBe(false);
    expect(hasSlur(`that ${small}`)).toBe(true);
    expect(hasSlur(name.toUpperCase())).toBe(true);
  });
  it("ordinary Swahili, Korean names and a nickname aren't refused", () => {
    for (const w of ["zxr jnxr", "xvgnoh punxr av xvxr", "Xvz Zva-tbbx", "Tbbx-Wva Lbb", "Cnpb l xvxr", "XVXR"].map(said)) expect(hasSlur(w), w).toBe(false);
  });
  it("goes through a long comment at once", () => {
    const long = "Can you look at the plan for the shop and tell me what you think? ".repeat(150);
    const t = performance.now(); hasSlur(long);
    expect(performance.now() - t).toBeLessThan(250);
  });
  it("(a fingerprint stays what it is)", () => { expect(print("kanbo")).toBe(print("kanbo")); expect(print("kanbo")).not.toBe(print("kanbp")); });
});

describe("until Report and Block are there", () => {
  beforeEach(() => resetSafety({ on: false, blocked: new Set() }));
  afterEach(() => resetSafety());
  it("everything may be said, as before", () => {
    expect(mayBeSaid(said("avttre"))).toBe(true);
    resetSafety({ on: true, blocked: new Set() });
    expect(mayBeSaid(said("avttre"))).toBe(false);
    expect(mayBeSaid("Shall we start on Monday?")).toBe(true);
  });
});
