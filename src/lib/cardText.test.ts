/* What's what on a card. Each one is scored field by field: right, empty, or wrong. Wrong is the one that matters: somebody would save it. */
import { describe, expect, it } from "vitest";
import { readCard, type Card, type CardLine } from "./cardText";
import { CARDS, OTHERS, printed, type Expected, type Made } from "./cardText.cards";

const FIELDS = ["name", "job", "company", "email", "phones", "website", "address"] as const;
type Mark = "right" | "empty" | "wrong";
/** Empty where the card has nothing is right. A number too few is "empty", one that isn't a phone of theirs is wrong, and so is a mobile that isn't first. */
function mark(got: Card, is: Expected, f: (typeof FIELDS)[number]): Mark {
  const a = got[f], b = is[f] ?? (f === "phones" ? [] : "");
  if (JSON.stringify(a) === JSON.stringify(b)) return "right";
  if (!a.length) return "empty";
  return Array.isArray(a) && Array.isArray(b) && a[0] === b[0] && a.every((n) => b.includes(n)) ? "empty" : "wrong";
}
function score(cards: Made[]) {
  const n = { right: 0, empty: 0, wrong: 0 }, notes: string[] = [];
  for (const card of cards) {
    const got = readCard(printed(card.print));
    for (const f of FIELDS) {
      const m = mark(got, card.is, f); n[m]++;
      if (m !== "right") notes.push(`  ${m.toUpperCase().padEnd(5)} ${card.what}: ${f} is ${JSON.stringify(got[f])}, the card says ${JSON.stringify(card.is[f] ?? "")}`);
    }
  }
  const all = n.right + n.empty + n.wrong;
  return { ...n, all, says: `${cards.length} cards, ${all} fields: ${n.right} right, ${n.empty} empty, ${n.wrong} WRONG (${((100 * n.wrong) / all).toFixed(1)} %)\n${notes.join("\n")}` };
}

describe("reading a card", () => {
  it("gets nearly everything, and next to nothing wrong", () => {
    const s = score([...CARDS, ...OTHERS]); console.log(s.says);
    expect(CARDS.length + OTHERS.length).toBeGreaterThanOrEqual(100);
    expect(s.wrong / s.all).toBeLessThan(0.01); expect(s.right / s.all).toBeGreaterThan(0.98);
  });
  it("goes by where things stand, not by which the phone read first", () => {
    const all = [...CARDS, ...OTHERS];
    for (const turn of [(l: CardLine[]) => [...l].reverse(), (l: CardLine[]) => [...l].sort((a, b) => a.text.length - b.text.length)]) {
      const wrong = all.flatMap(({ what, print, is }) => { const got = readCard(turn(printed(print))); return FIELDS.filter((f) => mark(got, is, f) === "wrong").map((f) => `${what}: ${f} is ${JSON.stringify(got[f])}`); });
      expect(wrong).toEqual([]);
    }
  });
  it("gives back what it couldn't place, and never a fax as a phone", () => {
    const got = readCard(printed(`
32 Priya Shah
20 Account Manager
26 Fernside Print Ltd
18 Fax 020 7946 0299
18 T 020 7946 0200
18 priya@fernsideprint.example
18 info@fernsideprint.example
14 linkedin.com/in/priya-shah
14 Printed on waste paper`));
    expect(got.phones).toEqual(["+442079460200"]);
    expect(got.rest).toEqual(["Fax 020 7946 0299", "info@fernsideprint.example", "linkedin.com/in/priya-shah", "Printed on waste paper"]);
  });
  it("a number without its country's code: by what else the card says, else it's left for the person", () => {
    const of = (print: string) => { const c = readCard(printed(print)); return [c.phones, c.country]; };
    expect(of("18 Tel 089 99998 120\n18 80337 München, Deutschland")).toEqual([["+498999998120"], "DE"]);
    expect(of("18 Tel 089 99998 120\n18 Lindenhof GmbH")).toEqual([["+498999998120"], "DE"]);
    expect(of("18 Tel 22 00 00 12")).toEqual([[], null]); expect(readCard(printed("18 Tel 22 00 00 12")).rest).toEqual(["Tel 22 00 00 12"]);
  });
  it("what isn't a telephone number isn't taken for one", () => {
    for (const t of ["VAT No. GB 123 4567 89", "USt-IdNr. DE123456789", "NIP 123-456-32-18", "HRB 1234567", "01/03/2026 12:44", "12-14 80337 München", "IBAN DE00 1234 5678 9012", "2026"]) expect([t, readCard(printed(`18 ${t}`)).phones]).toEqual([t, []]);
    // (nine digits, as a telephone number has there)
    expect(readCard(printed("18 REGON 123 456 785\n18 00-950 Warszawa"))).toMatchObject({ country: "PL", phones: [] }); expect(readCard(printed("18 tel. 501 234 567\n18 00-950 Warszawa")).phones).toEqual(["+48501234567"]);
  });
  it("the slips a phone makes: another alphabet's letter that looks the same, a stroke for a 1, an O for a 0", () => {
    const got = readCard(printed(`
32 Ivy Chen
20 Head of Buying
18 M 07700 9OO l23
18 T +44 |632 960l23
18 ivy.chen@harbourandvale.example
14 12 Mill Lane, Falmouth TR11 \u0417\u0425A`));   // (a Ze and a Kha, for "3X")
    expect(got.phones).toEqual(["+447700900123", "+441632960123"]); expect(got.address).toBe("12 Mill Lane, Falmouth TR11 3XA"); expect(got.name).toBe("Ivy Chen");
    // words that are in that alphabet keep it, and are left for the person: nothing here says whether they're a name
    expect(readCard(printed("32 \u0410\u043d\u043d\u0430 \u041f\u0435\u0442\u0440\u043e\u0432\u0430\n18 anna@people.example")).rest).toEqual(["\u0410\u043d\u043d\u0430 \u041f\u0435\u0442\u0440\u043e\u0432\u0430"]);
  });
  it("nothing, or nonsense, is an empty card", () => {
    const none = { name: "", job: "", company: "", email: "", phones: [], website: "", address: "", country: null, rest: [] };
    expect(readCard([])).toEqual(none); expect(readCard(printed("20 ---\n20 ~ . ,"))).toEqual(none);
    let n = 7; const any = () => (n = (n * 16807) % 2147483647) / 2147483647, letters = "aA9 .,@/-+()|&'éŞł:0ö\n";
    for (let i = 0; i < 400; i++) expect(() => readCard(Array.from({ length: 1 + Math.floor(any() * 9) }, () => ({ text: Array.from({ length: Math.floor(any() * 40) }, () => letters[Math.floor(any() * letters.length)]).join(""), x: any() * 900, y: any() * 600, w: any() * 400, h: any() * 60 })))).not.toThrow();
  });
});
