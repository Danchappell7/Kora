/* ============================================================
   KANBO — whose telephone numbers are on a business card (for
   lib/cardText.ts). A number without its country's code says nothing by
   itself, and one with the wrong code looks right and reaches a stranger.
   So only strong signs count: a country named in an address, a postcode
   that only one country has, the end of a web address, a number with its
   "+". With two countries on one card, a number goes by its own block.
   What's left over stays as it's printed, for the person.
   ============================================================ */
import { COUNTRIES, countryCode, fold, parsePhone } from "../../supabase/functions/_shared/crm/values";

/** One line of print, and where it is on the picture (from its top left). */
export interface CardLine { text: string; x: number; y: number; w: number; h: number }

const middle = (l: CardLine) => l.y + l.h / 2;
export const sameRow = (a: CardLine, b: CardLine) => Math.abs(middle(a) - middle(b)) < Math.max(a.h, b.h) * 0.6;
/** b is right under a, in the same column */
export const under = (a: CardLine, b: CardLine): boolean => {
  const gap = b.y - (a.y + a.h), wide = Math.max(a.h, b.h);
  return middle(b) > middle(a) && !sameRow(a, b) && gap < wide * 1.3 && Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > Math.min(a.w, b.w) * 0.25;
};
export const near = (a: CardLine, b: CardLine): boolean => a === b || under(a, b) || under(b, a);
/** All that hangs together with each line, one under the other, from the top. */
export function blocksOf<L extends CardLine>(lines: L[]): Map<L, L[]> {
  const out = new Map<L, L[]>();
  for (const l of lines) {
    if (out.has(l)) continue;
    const all = [l];
    for (let i = 0; i < all.length; i++) for (const o of lines) if (!all.includes(o) && near(all[i], o)) all.push(o);
    all.sort((a, b) => a.y - b.y || a.x - b.x);
    for (const o of all) out.set(o, all);
  }
  return out;
}

/* ---------------- an address ---------------- */
/** lines about the firm's papers: numbers that are no telephone, names that are nobody's */
export const PAPERS = /\b(vat|authorised|authorized|regulated|ust|ust-?id\S*|steuer-?(?:nr|nummer|id)\S*|hrb|hra|reg(?:istered|istration|\.)|company (?:no|number)|nip|regon|krs|siret|siren|tva|nif|cif|iban|bic|swift|vergi|mersis|p\.? ?iva|licen[cs]e|lic\.?|npi|abn|acn)\b/i;
export const STREET = /(?:\b(?:street|st|road|rd|avenue|ave|lane|ln|way|drive|dr|close|square|sq|court|ct|crescent|terrace|place|pl|row|hill|park|wharf|quay|boulevard|blvd|parade|mews|walk|yard|broadway|highway|hwy|embankment|gate|dock|docks|rue|av|bd|quai|chemin|impasse|cours|calle|avda|avenida|paseo|plaza|pza|ronda|carrer|via|viale|piazza|corso|ul|al|os|cad|caddesi|sok|sokak|sokağı|mah|mahallesi|bulvarı|blv)\b\.?|\bc\/|(?:straße|strasse|str\.?|weg|platz|allee|gasse|ring|damm|ufer|markt|laan|straat|gracht)(?=[\s,]|$))/iu;
const STATES = "AL|AK|AZ|AR|CA|CO|CT|DE|DC|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|PR";
/** Postcodes, and the one country that writes them so. (Null: several do.) */
export const POST: [RegExp, string | null][] = [
  [/\b(?:GIR ?0AA|[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2})\b/, "GB"], [new RegExp(`\\b(?:${STATES})\\.?,? \\d{5}(?:-\\d{4})?\\b`), "US"], [/(?<!\d)\d{2}-\d{3}\s+\p{Lu}/u, "PL"], [/(?<!\d)\d{4}-\d{3}\s+\p{Lu}/u, "PT"], [/\b(?:NSW|VIC|QLD|SA|WA|TAS|ACT|NT) \d{4}\b/, "AU"], [/\b[A-Z]\d[A-Z] ?\d[A-Z]\d\b/, "CA"],
  [/\b[AC-FHKNPRTV-Y]\d[\dW] (?=[A-Z\d]*[A-Z])(?=[A-Z\d]*\d)[A-Z\d]{4}\b/, "IE"], [/\b\d{4} ?[A-Z]{2}\s+\p{Lu}/u, "NL"],
  [/\b[A-Z]{2}\.?,? \d{5}(?:-\d{4})?\b/, null], [/(?:^|[\s,])(?:[A-Z]{1,2}-)?\d{5}\s+\p{Lu}/u, null], [/\p{L}[\s,]+\d{5}$/u, null], [/(?:^|, ?)(?:[A-Z]{1,2}-)?\d{4}\s+\p{Lu}\p{L}/u, null],
];
/** Five figures before a town are several countries'. With the street written in its language, one's: a French "rue", a German "…weg 9". */
const FIVE = /(?:^|[\s,])(?:[A-Z]{1,2}-)?(\d{5})\s+\p{Lu}/u;
const STREETS: [RegExp, string, (post: string) => boolean][] = [
  // (the South Tyrol writes German, and has Italy's postcodes)
  [/(?:stra(?:ß|ss)e|\p{L}str\.?|\bstr\.?|weg|platz|allee|gasse|ring|damm|ufer|markt|graben) ?\d/iu, "DE", (p) => !/^390|^39100/.test(p)],
  [/(?:\brue|\d,? (?:bis |ter )?(?:avenue|av\.|boulevard|bd|place|quai|chemin|impasse|all[ée]e|cours|route))\s/iu, "FR", (p) => /^(?:0[1-9]|[1-8]\d|9[0-5])/.test(p)],
  [/\bcalle\s|\bc\/|\bavda\b|\bavenida\s|\bpaseo\s|\bplaza\s|\bronda\s|\bcarrer\s/iu, "ES", (p) => /^(?:0[1-9]|[1-4]\d|5[0-2])/.test(p)],
  [/\b(?:via|viale|piazza|corso|largo)\s\p{L}/iu, "IT", () => true],
  [/\b(?:cad|sok|mah|blv)\.|caddesi|soka[kğ]|mahallesi|bulvar/iu, "TR", (p) => /^(?:0[1-9]|[1-7]\d|8[01])/.test(p)],
];

/* ---------------- a country, and its towns ---------------- */
/** what people call their own country, where that isn't its English name */
const OWN_NAME: Record<string, string> = { deutschland: "DE", osterreich: "AT", schweiz: "CH", suisse: "CH", svizzera: "CH", espana: "ES", italia: "IT", polska: "PL", turkiye: "TR", nederland: "NL", belgique: "BE", belgie: "BE", eire: "IE", "great britain": "GB", england: "GB", scotland: "GB", wales: "GB", "northern ireland": "GB", uk: "GB", "u.k.": "GB", usa: "US", "u.s.a.": "US" };
const countryOf = (s: string): string | null => { const f = fold(s).replace(/^[\s,]+|[\s,.]+$/g, ""); return OWN_NAME[f] ?? (f.length > 3 ? countryCode(s.trim()) : null); };
/** Towns everybody knows. One never makes a number by itself (there's a Paris in Texas); it only speaks against another country. */
const TOWNS = new Map<string, string>(`GB london manchester birmingham leeds glasgow edinburgh liverpool bristol cardiff belfast|IE dublin cork galway limerick waterford kilkenny|CH zurich zuerich geneve geneva genf bern basel lausanne luzern lugano winterthur zug st._gallen|AT wien vienna graz linz salzburg innsbruck|BE antwerpen antwerp anvers brussel brussels bruxelles gent ghent brugge leuven liege namur charleroi|LU luxembourg luxemburg|NL amsterdam rotterdam utrecht den_haag the_hague eindhoven|FR paris lyon marseille toulouse bordeaux lille nantes strasbourg|DE berlin hamburg munchen munich frankfurt koln cologne dusseldorf stuttgart leipzig|ES madrid barcelona valencia sevilla seville bilbao malaga|IT milano milan roma rome torino turin napoli naples bologna firenze florence bozen bolzano|PT lisboa lisbon porto|PL warszawa warsaw krakow gdansk wroclaw|CZ praha prague brno|HU budapest|RO bucuresti bucharest|GR athens athina thessaloniki|TR istanbul ankara izmir|SE stockholm goteborg gothenburg malmo|NO oslo bergen|DK kobenhavn copenhagen aarhus|FI helsinki tampere|MA casablanca rabat marrakech marrakesh tanger tangier fes agadir|DZ alger algiers oran|TN tunis|SN dakar|CI abidjan|NG lagos abuja ibadan port_harcourt kano|GH accra kumasi|KE nairobi mombasa|ZA cape_town johannesburg durban pretoria sandton stellenbosch|EG cairo alexandria giza|AE dubai abu_dhabi sharjah|SA riyadh jeddah|QA doha|IL tel_aviv jerusalem|IQ baghdad erbil|PK karachi lahore islamabad|IN mumbai delhi new_delhi bangalore bengaluru chennai hyderabad pune kolkata|BD dhaka chittagong|LK colombo|CN beijing shanghai shenzhen guangzhou chengdu shenyang chongqing|JP tokyo osaka kyoto|KR seoul busan|TH bangkok|VN hanoi ho_chi_minh_city saigon|MY kuala_lumpur penang|SG singapore|HK hong_kong|PH manila|ID jakarta|AU sydney melbourne brisbane perth adelaide|NZ auckland wellington christchurch|US new_york los_angeles san_francisco chicago boston seattle miami|CA toronto montreal vancouver ottawa|MX mexico_city ciudad_de_mexico cdmx guadalajara monterrey|CO bogota medellin|PE lima|AR buenos_aires|CL santiago|UY montevideo|BR sao_paulo rio_de_janeiro`
  .split("|").flatMap((row) => { const [code, ...towns] = row.split(" "); return towns.map((t): [string, string] => [t.replace(/_/g, " "), code]); }));
/** The town in a piece of an address: "8001 Zürich", "Dublin 2", "SE1 London". */
const townOf = (piece: string): string | null => TOWNS.get(fold(piece).replace(/\b[a-z]{0,2}-?\d[\da-z]*\b/g, " ").replace(/[^\p{L}. ]+/gu, " ").replace(/\s+/g, " ").trim()) ?? null;
/** What a word or a firm's letters may hint at. Never enough to dial by: a "Ltd" is Ireland's and Nigeria's too, an "AG" Swiss, "straat" Belgian. */
const HINTS: [RegExp, string][] = [
  [/\bg?mbh\b|stra(?:ß|ss)e\b|\bstr\. ?\d|(?:weg|platz|allee|gasse) \d|\binhaber|\btelefon\b\D*0\d|\bmobil\b/i, "DE"], [/\bAG$/, "CH"], [/\bsarl\b|\bsas\b|\brue\b|\bcedex\b|(?:^|\D)0[1-9](?:[ .]\d\d){4}(?!\d)/i, "FR"], [/\bs\.? ?l\.?(?: ?u\.?)?$|\bcalle\b|\bc\/|\bavda\b|\bpaseo de|\babogad|\bplaza de\b|\bm(?:ó|o)vil\b/i, "ES"], [/sp\. ?z ?o\. ?o|\bul\. /i, "PL"],
  [/a\.? ?ş\.?$|\bcad(?:\.|desi)|\bsok(?:\.|ak)|\bmah(?:\.|allesi)|ltd\. şti/iu, "TR"], [/\bs\.? ?r\.? ?l\.?$|\bs\.p\.a\b|\bpiazza\b|\b(?:via|corso|viale) \p{L}.*\d|\bstudio legale\b/iu, "IT"], [/straat\b|gracht\b/i, "NL"], [/\(pty\)|\bpty\b/i, "ZA"],
];
/** (web endings that are somebody's country and everybody's: .io, .co, .me…) */
const ANYBODYS = new Set(["io", "co", "me", "ai", "tv", "fm", "gg", "to", "sh", "ly", "cc", "ws", "so", "la", "im", "vc", "eu"]);

/* ---------------- numbers ---------------- */
/** What a number looks like in a country, without the 0 in front. A country that isn't here makes no numbers: they stay for the person. */
const SHAPE: Record<string, RegExp> = {
  US: /^[2-9]\d{2}[2-9]\d{6}$/, CA: /^[2-9]\d{2}[2-9]\d{6}$/, FR: /^[1-9]\d{8}$/, ES: /^[5-9]\d{8}$/, IT: /^(?:0\d{5,10}|3\d{8,9}|8\d{5,9})$/, DE: /^(?:1[5-7]\d{8,9}|800\d{6,8}|[2-9]\d{6,10})$/, AT: /^[1-9]\d{6,12}$/, CH: /^[2-9]\d{8}$/, NL: /^[1-9]\d{8}$/, BE: /^(?:4\d{8}|[1-9]\d{7})$/,
  IE: /^(?:8[35-9]\d{7}|(?!8[35-9])[1-9]\d{6,8})$/, PL: /^[1-9]\d{8}$/, TR: /^[2-58]\d{9}$/, PT: /^[2-9]\d{8}$/, SE: /^[1-9]\d{6,9}$/, NO: /^[2-9]\d{7}$/, DK: /^[2-9]\d{7}$/, FI: /^[1-9]\d{5,10}$/, CZ: /^[2-9]\d{8}$/, SK: /^[2-9]\d{8}$/, GR: /^[26]\d{9}$/, LU: /^[2-9]\d{5,8}$/, RO: /^[237]\d{8}$/, HR: /^[1-9]\d{6,8}$/, SI: /^[1-9]\d{7}$/, BG: /^[2-9]\d{6,8}$/, UA: /^[3-9]\d{8}$/,
  AU: /^[2-478]\d{8}$/, NZ: /^[2-9]\d{7,9}$/, ZA: /^[1-8]\d{8}$/, IN: /^[1-9]\d{9}$/, PK: /^(?:3\d{9}|[2-9]\d{8,9})$/, CN: /^(?:1\d{10}|[2-9]\d{8,10})$/, JP: /^[1-9]\d{8,9}$/, KR: /^[1-9]\d{7,9}$/, SG: /^[3689]\d{7}$/, HK: /^[2-9]\d{7}$/, AE: /^[2-9]\d{7,8}$/, IL: /^[2-9]\d{7,8}$/, SA: /^[1-9]\d{8}$/, NG: /^(?:[789][01]\d{8}|[1-9]\d{6,7})$/, GH: /^[2-5]\d{8}$/, KE: /^[1-9]\d{8}$/, EG: /^(?:1\d{9}|[2-9]\d{7,8})$/, MA: /^[5-8]\d{8}$/, BR: /^[1-9]{2}\d{8,9}$/,
};
/** No 0 in front there: a number begins with its own first figure. */
const NO_ZERO = new Set(["US", "CA", "ES", "PT", "NO", "DK", "CZ", "GR", "LU", "SG", "HK"]);
/** …and these write it both ways (Poland did until lately; Italy's 0 is part of the number). */
const EITHER = new Set(["IT", "PL", "IN", "CN", "BR"]);
/** Britain's few areas where a number may still be one figure shorter. */
const SHORT = new Set("1204 1208 1254 1276 1297 1298 1363 1364 1384 1386 1404 1420 1460 1461 1480 1488 1524 1527 1562 1566 1606 1629 1635 1647 1659 1695 1726 1744 1750 1768 1827 1837 1884 1900 1905 1935 1946 1949 1963 1995".split(" "));
const british = (n: string): boolean => /^(?:1[1-9]\d|2[03489]\d|3[0347]\d|5[56]\d|7[1-9]\d|8(?:0[08]|4[3-5]|7[0-3])|9[018]\d)\d{7}$/.test(n) || /^800\d{6}$/.test(n) || (n.length === 9 && SHORT.has(n.slice(0, 4)));
const plain = (code: string): string => (["GG", "JE", "IM"].includes(code) ? "GB" : code);

/** A number as it's written within a country, with its code; null when that country has none like it. */
export function inCountry(raw: string, country: string): string | null {
  const code = plain(country), s = raw.trim(), zero = /^\(?0/.test(s);
  if (/^\(?\+|^\(?00/.test(s)) return parsePhone(s);
  if (!EITHER.has(code) && zero === NO_ZERO.has(code)) return null;
  const n = parsePhone(s, code), dial = COUNTRIES.find((c) => c.code === code)?.dial;
  if (!n || !dial || !n.startsWith(`+${dial}`)) return null;
  const own = n.slice(1 + dial.length);
  return (code === "GB" ? british(own) : SHAPE[code]?.test(own)) ? n : null;
}
/** Nothing on the card says where. Kanbo's home is Britain, so a number written just as they are there is one; "0300 1234567" is a
 *  mobile in Pakistan, "0171 1234567" one in Germany, and "0703 123 4567" one in Nigeria: those are left. */
function asBritain(s: string): string | null {
  const d = s.replace(/\D/g, ""), first = /\d+/.exec(s)![0].length;
  if (d.length !== 11 || !/^\(?0/.test(s)) return null;
  const fine = /^07(?:[1-57-9]|624)/.test(d) || /^02[03489]/.test(d) || (/^01(?:1\d|[2-69]1)/.test(d) ? first === 4 || first === 11 && /^011/.test(d) : /^01[2-9]/.test(d) && (first === 11 ? !/^01(?:5[1-9]|6[0-3]|7)/.test(d) : first >= 5));
  return fine ? inCountry(s, "GB") : null;
}
/** As it's dialled where the person holding the phone lives; null when it can't be one from there, and somebody has to say which country. */
export const atHome = (raw: string, home: string): string | null => (/^\s*\(?(?:\+|00)/.test(raw) ? parsePhone(raw) : home === "GB" ? asBritain(raw.trim()) : inCountry(raw, home));
/** (212) 555-0166: nobody else breaks a number so. */
const AMERICAN = /^(?:\+?1[ .-]?)?\(?[2-9]\d{2}\)?[ .-]?\d{3}[ .-]\d{4}$/;

/* ---------------- whose is it? ---------------- */
interface Sign { code: string; line: CardLine; sure: boolean }
export interface Where {
  /** a number on this line, with its country's code; null when nobody can be sure */ dial(raw: string, line: CardLine): string | null;
  /** is this a country's name, as part of an address? */ isCountry(text: string, line: CardLine): boolean;
  /** the country these lines are in; without any, the whole card's, if it has only one */ of(lines?: CardLine[]): string | null;
}
/** `hosts`: the card's own addresses on the web. `people`: email addresses that may be somebody's name ("jordan.ellis@…"). */
export function whereabouts(lines: CardLine[], hosts: string[], people: string[]): Where {
  const locals = people.map((e) => fold(e.slice(0, e.lastIndexOf("@"))));
  const personal = (s: string): boolean => fold(s).split(/[^\p{L}]+/u).some((w) => w.length > 2 && locals.some((l) => l.split(/[^a-z]+/).includes(w) || l.startsWith(w) || l.endsWith(w)));
  const post = (l: CardLine) => !PAPERS.test(l.text) && POST.some(([re]) => re.test(l.text)), street = (l: CardLine) => STREET.test(l.text) && /\d/.test(l.text) && !PAPERS.test(l.text);
  const address = lines.filter((l) => post(l) || street(l));
  /** In an address: on a line of it, or next under one. (A first name may be a country's: "JORDAN", large, over "ELLIS".) */
  const tbilisi = lines.some((l) => /\b(?:t'?bilisi|batumi|kutaisi)\b/i.test(l.text));   // ("Atlanta, Georgia" is no country)
  const placed = (l: CardLine, pieces: string[], code: string): boolean => (code !== "GE" || tbilisi) && (address.includes(l) || pieces.some((p) => townOf(p) === code)
    || lines.some((a) => l.h <= a.h * 1.25 && under(a, l) && (address.includes(a) || (pieces.length < 2 && !/[\d@]{6}|@/.test(a.text) && address.some((b) => under(b, a))))));
  const named = new Map<CardLine, string[]>(), signs: Sign[] = [];
  for (const l of lines) {
    if (PAPERS.test(l.text)) continue;
    const pieces = l.text.split(/,| [|•·–—-] /).map((p) => p.trim()).filter(Boolean), here = new Set<string>();
    for (const p of pieces) {
      const code = countryOf(p);
      if (code && !personal(p) && placed(l, pieces, code)) { here.add(plain(code)); named.set(l, [...(named.get(l) ?? []), p]); }
    }
    // (Monaco, Réunion, Guadeloupe: French postcodes, and codes of their own)
    if (/(?<!\d)9[78]\d{3}\s+\p{Lu}/u.test(l.text) && !/[\p{L}]\d|\d-\d/u.test(l.text)) here.add("FR-9");
    if (!here.size) for (const [re, code] of POST) if (code && re.test(l.text)) { here.add(code); break; }
    const five = here.size ? null : FIVE.exec(l.text);
    if (five) {
      const words = [l, ...lines.filter((o) => street(o) && (under(o, l) || under(l, o)))].map((o) => o.text).join("\n");
      const all = STREETS.filter(([re, , has]) => re.test(words) && has(five[1]));
      if (all.length === 1) here.add(all[0][1]);
    }
    const towns = pieces.map(townOf).filter(Boolean) as string[];
    // ("London | Paris | Milan" is where they'd like to be seen)
    const town = towns.length === 1 ? towns[0] : null, known = [...here];
    // (a town that's in another country than its own address says is that country's town of the same name; but "75007 Paris" with a Belgian street is nobody's)
    if (known.length) { for (const code of known) signs.push({ code, line: l, sure: !five || !town || town === code }); if (five && town && !known.includes(town)) signs.push({ code: town, line: l, sure: false }); }
    else if (town) signs.push({ code: town, line: l, sure: false });
  }
  // (a town's line next to one that says it for certain adds nothing: "Birmingham" over "AL 35203")
  const places = signs.filter((s) => s.sure || !signs.some((o) => o.sure && o.line !== s.line && near(o.line, s.line) && (o.code === s.code || o.code === "US" || o.code === "CA")));
  const plus = lines.flatMap((l) => [...l.text.matchAll(/(?:\+|(?:^|[^\d\s]\s*)00)\s?\(?(\d[\d\s()]{5,})/g)].flatMap((m) => {
    const d = m[1].replace(/\D/g, ""), code = [4, 3, 2, 1].map((n) => d.slice(0, n)).map((c) => COUNTRIES.find((x) => x.dial === c && !["GG", "JE", "IM", "CA", "KZ", "SJ", "AX"].includes(x.code))?.code).find(Boolean);
    return code ? [code] : [];
  }));
  const web = hosts.map((h) => h.split(".").pop()!).filter((e) => e.length === 2 && !ANYBODYS.has(e)).map((e) => countryCode(e === "uk" ? "GB" : e)).filter((c): c is string => !!c).map(plain);
  const one = (codes: string[]): string | null => (codes.length && codes.every((c) => c === codes[0]) ? codes[0] : null);
  const sure = places.filter((s) => s.sure).map((s) => s.code), towns = places.filter((s) => !s.sure).map((s) => s.code);
  // (somebody in London may well have an Irish mobile: where they are counts for more than that)
  const all = [...(sure.length ? sure : plus), ...web], whole = all.length ? one([...all, ...towns]) : null;
  const blocks = blocksOf(lines), isNumber = (l: CardLine) => !places.some((s) => s.line === l) && !PAPERS.test(l.text) && /\d(?:[\s().\-–/]*\d){6}/.test(l.text);

  /** The country of this line's own block. Undefined: it has none of its own. Null: two, and nobody can say which. */
  const own = (line: CardLine): Sign | null | undefined => {
    const same = places.filter((s) => s.line === line);
    if (same.length) return one(same.map((s) => s.code)) ? same[0] : null;
    const block = blocks.get(line), there = places.filter((s) => block?.includes(s.line));
    if (!block || !there.length) return undefined;
    if (one(there.map((s) => s.code))) return there.find((s) => s.sure) ?? there[0];
    // two offices, one under the other: plain when each address is followed by its numbers, or each comes after them
    const row: { at: CardLine[]; sign: Sign | null }[] = [];
    for (const l of block) {
      const signs = there.filter((s) => s.line === l), last = row[row.length - 1];
      if (!signs.length && !isNumber(l)) continue;
      if (signs.length && !one(signs.map((s) => s.code))) return null;
      if (last && (last.sign?.code ?? null) === (signs[0]?.code ?? null)) last.at.push(l); else row.push({ at: [l], sign: signs[0] ?? null });
    }
    if (row.length % 2 || row.some((r, i) => !!r.sign === !!row[i + 1]?.sign && i + 1 < row.length)) return null;
    const i = row.findIndex((r) => r.at.includes(line));
    return i < 0 ? null : row[row[0].sign ? i - 1 : i + 1]?.sign ?? null;
  };

  const text = lines.map((l) => l.text), hint = (code: string): boolean => HINTS.every(([re, c]) => c === code || !text.some((t) => re.test(t)));
  return {
    isCountry: (t, line) => !!named.get(line)?.some((p) => t.split(",").some((x) => x.trim() === p)),
    of: (at) => { const real = (c: string | null) => (c && c.length === 2 ? c : null); const theirs = at ? places.filter((s) => s.sure && at.includes(s.line)).map((s) => s.code) : []; return theirs.length ? real(one(theirs)) : whole && at?.some((l) => HINTS.some(([re, c]) => c !== whole && re.test(l.text))) ? null : real(whole); },
    dial(raw, line) {
      const s = raw.trim(), d = s.replace(/\D/g, "");
      if (d.length < 7 || d.length > 15) return null;
      if (/^\(?\s?\+|^00/.test(s)) return parsePhone(s.replace(/^\(\s?\+/, "+"));
      const mine = own(line);
      if (mine === null) return null;
      const code = mine ? (mine.sure || mine.code === whole ? mine.code : null) : whole;
      if (code) return inCountry(s, code);
      // nothing says where, or only a town: as the two are written that can't be mistaken, unless a word on the card speaks against it
      const may = mine ? [mine.code] : all.length ? null : towns;
      if (!may) return null;
      if (may.every((c) => c === "US" || c === "CA") && AMERICAN.test(s)) return inCountry(s, "US");
      return may.every((c) => c === "GB") && hint("GB") ? asBritain(s) : null;
    },
  };
}
