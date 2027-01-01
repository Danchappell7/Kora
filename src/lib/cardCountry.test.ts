/* Whose country is a number on a card in? One with the wrong code looks right and reaches a stranger, so every card here counts how many came out right, were left for the person, or were wrong. */
import { describe, expect, it } from "vitest";
import { AWKWARD, BRITISH, laidOut, ORDINARY, type Abroad } from "./cardCountry.cards";
import { contactsIn, readCard } from "./cardText";

/** `home`: what the phone is set to. It mustn't matter. */
function score(cards: Abroad[], home: string | null) {
  const n = { right: 0, left: 0, wrong: 0 }, notes: string[] = [];
  for (const { from, print, numbers, told } of cards) {
    const got = readCard(laidOut(print), home), of = Object.entries(numbers), coded = got.phones.filter((p) => !print.replace(/[^+\d~]/g, "").includes(p));
    for (const [printed, is] of of) {
      const digits = printed.replace(/\D/g, ""), left = got.rest.some((l) => l.replace(/\D/g, "").includes(digits));
      const how = coded.includes(is) ? "right" : left ? "left" : "wrong"; n[how]++;
      if (how !== (told ? "right" : "left")) notes.push(`${how.toUpperCase()} ${from} ${printed} (${print.split(" ~ ").slice(1).join(" ~ ")}): ${JSON.stringify(got.phones)} ${got.country} ${got.likely.join(" ")}`);
      // (left whole, so that one press can ask about it)
      if (left && !got.rest.flatMap(contactsIn).some((c) => c.text.replace(/\D/g, "") === digits)) notes.push(`CUT ${printed}: ${JSON.stringify(got.rest)}`);
    }
    for (const p of coded) if (!of.some(([, is]) => is === p)) { n.wrong++; notes.push(`WRONG ${from} ${p} (${print})`); }
  }
  return { ...n, notes };
}

describe("a number without its country's code", () => {
  it("gets it on an ordinary card, which says where it's from", () => {
    const s = score(ORDINARY, "GB"); console.log(`${ORDINARY.length} ordinary cards from ${new Set(ORDINARY.map((c) => c.from)).size} countries: ${s.right} right, ${s.left} left, ${s.wrong} WRONG`);
    expect(s.notes).toEqual([]); expect(new Set([...ORDINARY, ...AWKWARD].map((c) => c.from)).size).toBeGreaterThanOrEqual(30);
  });
  it("is left for the person when the card doesn't say, or says two things", () => {
    const s = score(AWKWARD, "GB"); console.log(`${AWKWARD.length} awkward cards from ${new Set(AWKWARD.map((c) => c.from)).size} countries: ${s.right} right, ${s.left} left, ${s.wrong} WRONG`);
    expect(s.notes).toEqual([]);
  });
  it("…wherever the phone is set to", () => { for (const home of [null, "US", "IT", "DE", "IN", "IE"]) for (const cards of [ORDINARY.filter((c) => !/hotmail/.test(c.print)), AWKWARD]) expect([home, score(cards, home).notes]).toEqual([home, []]); });
  it("a British mobile goes in on a British phone, unless anything on the card is foreign", () => {
    const of = (print: string, home: string | null = "GB") => readCard(laidOut(print), home).phones;
    expect(of(BRITISH)).toEqual(["+447700900111"]); for (const home of [null, "US", "IE", "IQ"]) expect([home, of(BRITISH, home)]).toEqual([home, []]);
    for (const more of ["Conti srl", "#Hahn GmbH", "sam@whitlock.de", "sam@web.de", "Lagos", "44135 Dortmund", "3500 Hasselt", "Molenstraat 2", "+353 20 910 0012", "0231 5550123", "Inhaber", "Tél. 01 99 00 12 34", "Erbil, Iraq", "Made in Italy, Italy"]) expect([more, of(`${BRITISH} ~ ${more}`).filter((p) => p.startsWith("+44"))]).toEqual([more, []]);
  });
  it("where it may be, for the person to choose from: what the card hints at, then the phone's own country", () => {
    const of = (print: string) => readCard(laidOut(print), "GB").likely;
    expect(of("Marco Conti ~ #Conti srl ~ 347 555 0123")[0]).toBe("IT"); expect(of("Mona Fathy ~ Guide ~ Cairo ~ 0100 555 0123")[0]).toBe("EG"); expect(of("Karl ~ karl@web.de ~ 0231 5550123")).toEqual(["DE", "GB"]); expect(of("Sam Whitlock ~ 01326 496 012")).toEqual(["GB"]);
  });
});
describe("the address on the card", () => {
  it("has a country only when that's certain", () => {
    const of = (print: string) => { const c = readCard(laidOut(print), "GB"); return c.country; };
    const sure = { "Torstraße 12 ~ DE 10115 Berlin": "DE", "12 Mill Lane ~ Falmouth TR11 3XA": "GB", "400 Harbor Street, Portland, OR 97201": "US", "Calle Hidalgo 8, 37000 León": "MX", "4 rue de l'Église, L-4001 Esch-sur-Alzette": "LU", "12 Rue de la Liberté ~ 50000 Meknès": "MA" };
    for (const [a, c] of Object.entries(sure)) expect([a, of(`Ada Park ~ ${a}`)]).toEqual([a, c]);
    for (const a of ["Seestrasse 4, 8800 Oberdorf ~ ada@nordwind.de", "Kerkstraat 2, 3500 Hasselt ~ jan@peeters.nl", "4 Rue des Oliviers, 26100 Berrechid", "4 Market Road, Ntinda ~ +44 7700 900123", "Rovereto, TN 38068", "Via Complutense 4, 28805 Meco ~ 918 000 012"]) expect([a, of(`Ada Park ~ ${a}`)]).toEqual([a, null]);
  });
});
