/* What's what on a card. Each one is scored field by field: right, empty, or wrong. Wrong is the one that matters: somebody would save it. */
import { describe, expect, it } from "vitest";
import { inCountry } from "./cardCountry";
import { contactsIn, homeOf, readCard, type Card, type CardLine } from "./cardText";
import { CARDS, HARD, OTHERS, printed, type Expected, type Made } from "./cardText.cards";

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
    const got = readCard(printed(card.print), "GB");
    for (const f of FIELDS) {
      const m = mark(got, card.is, f); n[m]++;
      if (m !== "right") notes.push(`  ${m.toUpperCase().padEnd(5)} ${card.what}: ${f} is ${JSON.stringify(got[f])}, the card says ${JSON.stringify(card.is[f] ?? "")}`);
    }
  }
  const all = n.right + n.empty + n.wrong;
  for (const card of cards) { const { rest } = readCard(printed(card.print), "GB"); for (const l of card.left ?? []) if (!rest.includes(l)) notes.push(`  LOST  ${card.what}: ${JSON.stringify(l)} isn't in ${JSON.stringify(rest)}`); }
  return { ...n, all, lost: notes.filter((x) => x.startsWith("  LOST")), says: `${cards.length} cards, ${all} fields: ${n.right} right, ${n.empty} empty, ${n.wrong} WRONG (${((100 * n.wrong) / all).toFixed(1)} %)\n${notes.join("\n")}` };
}

describe("reading a card", () => {
  it("gets nearly everything, and next to nothing wrong", () => {
    console.log(score([...CARDS, ...OTHERS]).says); const s = score([...CARDS, ...OTHERS, ...HARD]); console.log(s.says);
    expect(CARDS.length + OTHERS.length).toBeGreaterThanOrEqual(100);
    expect(s.wrong / s.all).toBeLessThan(0.01); expect(s.right / s.all).toBeGreaterThan(0.98);
  });
  it("where a wrong answer is easy: nothing wrong, and what nobody can be sure of comes back as it's printed", () => {
    const s = score(HARD); expect(HARD.length).toBeGreaterThanOrEqual(40);
    expect([s.wrong, s.lost, s.empty]).toEqual([0, [], 0]);
  });
  it("goes by where things stand, not by which the phone read first", () => {
    const all = [...CARDS, ...OTHERS, ...HARD];
    for (const turn of [(l: CardLine[]) => [...l].reverse(), (l: CardLine[]) => [...l].sort((a, b) => a.text.length - b.text.length)]) {
      const wrong = all.flatMap(({ what, print, is }) => { const got = readCard(turn(printed(print)), "GB"); return FIELDS.filter((f) => mark(got, is, f) === "wrong").map((f) => `${what}: ${f} is ${JSON.stringify(got[f])}`); });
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
18 4 Carver Street, London SE1 9XX
14 linkedin.com/in/priya-shah
14 Printed on waste paper`));
    expect(got.phones).toEqual(["+442079460200"]);
    expect(got.rest).toEqual(["Fax 020 7946 0299", "info@fernsideprint.example", "linkedin.com/in/priya-shah", "Printed on waste paper"]);
  });
  it("a number without its country's code: by what else the card says, else it's left for the person", () => {
    const of = (print: string) => { const c = readCard(printed(print)); return [c.phones, c.country]; };
    expect(of("18 Tel 089 99998 120\n18 80337 München, Deutschland")).toEqual([["+498999998120"], "DE"]);
    // a firm's letters, or a word, are no country: an AG is Swiss too, and a Ltd Irish
    for (const hint of ["Lindenhof GmbH", "Nordwind AG", "Molenstraat 12"]) expect([hint, of(`18 Tel 089 99998 120\n18 ${hint}`)]).toEqual([hint, [[], null]]);
    expect(of("18 Tel 22 00 00 12")).toEqual([[], null]); expect(readCard(printed("18 Tel 22 00 00 12")).rest).toEqual(["Tel 22 00 00 12"]);
  });
  it("what a line that's left over can be added as", () => {
    const of = (l: string) => contactsIn(l).map((c) => c.text);
    expect([of("087 123 4567"), of("Ben Ross 07700 900222 ben.ross@gantryworks.example"), of("020 7946 0111 x204"), of("Tel 22 00 00 12")]).toEqual([["087 123 4567"], ["ben.ross@gantryworks.example", "07700 900222"], ["020 7946 0111"], ["22 00 00 12"]]);
    for (const l of ["Fax 020 7946 0112", "Registered charity 1234567", "12-14 80337 München", "01/03/2026 12:44", "Lagos", "HRB 1234567", "4 Canal Walk"]) expect([l, of(l)]).toEqual([l, []]);
  });
  it("a number in the country they say it's in, or not one from there", () => {
    const fine = [["07700 900222", "GB", "+447700900222"], ["+353 87 123 4567", "GB", "+353871234567"], ["01 555 0123", "IE", "+35315550123"], ["347-555-0123", "IT", "+393475550123"], ["393 555 0123", "IT", "+393935550123"], ["(442) 555-0123", "MX", "+524425550123"], ["0661 23 45 67", "MA", "+212661234567"], ["06 30 123 4567", "HU", "+36301234567"],
      ["8 (495) 555-01-23", "RU", "+74955550123"], ["0712 345 678", "UG", "+256712345678"], ["06 1234 5678", "GA", "+2410612345678"], ["971 50 555 0123", "AE", "+971505550123"], ["(876) 555-0123", "JM", "+18765550123"], ["347 555 0123", "US", "+13475550123"]] as const;
    for (const [n, c, is] of fine) expect([n, c, inCountry(n, c, true)]).toEqual([n, c, is]);
    for (const [n, c] of [["087 123 4567", "GB"], ["0231 5550123", "GB"], ["12 34", "FR"], ["0111 234 5678", "GB"], ["06 12 34 56 78", "GB"]] as const) expect([n, c, inCountry(n, c, true)]).toEqual([n, c, null]);
  });
  it("a number beside words that aren't theirs is left with the whole of its line", () => {
    const of = (line: string) => { const c = readCard(printed(`24 Gantry Works\n30 Ada Park\n16 Partner\n14 ${line}\n14 ada@gantryworks.example`), "GB"); return [c.name, c.job, c.email, c.phones, c.rest]; };
    for (const line of ["Assistant to Ada: Ben Ross 07700 900222", "Ben Ross (assistant) 07700 900222", "Secretary Ben 07700 900222", "Bookings: Ben 07700 900222", "Office Manager: Ben Ross 07700 900222", "Sales: Ben Ross, 07700 900222", "07700 900222 (Ben)", "07700 900111 / Ben 07700 900222", "Husband 07700 900222", "Out of hours 07700 900222", "Bookings: Ben 01326 496012", "Free quotes 07700 900222 ben@gantryworks.example"])
      expect([line, ...of(line)]).toEqual([line, "Ada Park", "Partner", "ada@gantryworks.example", [], [line]]);
    for (const line of ["07700 900222", "M 07700 900222", "Ada's mobile 07700 900222", "Call Ada on 07700 900222", "Gantry Works 07700 900222", "Mobile/WhatsApp: 07700 900222", "Partner | 07700 900222"])
      expect([line, ...of(line)]).toEqual([line, "Ada Park", "Partner", "ada@gantryworks.example", ["+447700900222"], []]);
  });
  it("whose an address on the web is", () => {
    expect(["www.gantryworks.co.uk", "mail.gantryworks.example", "foxglovestudio.wixsite.com", "ada.github.io", "gantry-works.business.site", "wixsite.com", "sites.google.com", "linktr.ee"].map(homeOf)).toEqual(["gantryworks.co.uk", "gantryworks.example", "foxglovestudio.wixsite.com", "ada.github.io", "gantry-works.business.site", "wixsite.com", null, null]);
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
    const none = { name: "", job: "", company: "", email: "", phones: [], website: "", address: "", country: null, likely: [], rest: [] };
    expect(readCard([])).toEqual(none); expect(readCard(printed("20 ---\n20 ~ . ,"))).toEqual(none);
    let n = 7; const any = () => (n = (n * 16807) % 2147483647) / 2147483647, letters = "aA9 .,@/-+()|&'éŞł:0ö\n";
    for (let i = 0; i < 400; i++) expect(() => readCard(Array.from({ length: 1 + Math.floor(any() * 9) }, () => ({ text: Array.from({ length: Math.floor(any() * 40) }, () => letters[Math.floor(any() * letters.length)]).join(""), x: any() * 900, y: any() * 600, w: any() * 400, h: any() * 60 })))).not.toThrow();
  });
});
