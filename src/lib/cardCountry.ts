/* ============================================================
   KANBO — whose telephone numbers are on a business card (for
   lib/cardText.ts). A number without its country's code says nothing by
   itself, and one with the wrong code looks right and reaches a stranger.
   So it gets one only from proof on the card: another number with its
   "+", a country named in the address, a postcode or a town of one
   country, the end of a web address. And only when everything else on the
   card could be from there too: two countries on one card are none. That
   a number looks like some country's proves nothing. What's left over
   stays as it's printed, and the person is asked.
   ============================================================ */
import { COUNTRIES, countryCode, fold, parsePhone } from "../../supabase/functions/_shared/crm/values";
import { FIVE, FOUR, MAILS, SAYS, SIX, THREE_TWO, townIn, type Town } from "./cardPlaces";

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
/** America's states, and how their postcodes begin: "TN 38122" is in Tennessee or in Trento, but "DE 10115" isn't in Delaware. */
const STATES = new Map("AL350-369 AK995-999 AZ850-865 AR716-729 CA900-961 CO800-816 CT060-069 DE197-199 DC200-205 FL320-349 GA300-319 GA398-399 HI967-968 ID832-838 IL600-629 IN460-479 IA500-528 KS660-679 KY400-427 LA700-714 ME039-049 MD206-219 MA010-027 MI480-499 MN550-567 MS386-397 MO630-658 MT590-599 NE680-693 NV889-898 NH030-038 NJ070-089 NM870-884 NY100-149 NC270-289 ND580-588 OH430-459 OK730-749 OR970-979 PA150-196 RI028-029 SC290-299 SD570-577 TN370-385 TX750-799 UT840-847 VT050-059 VA201-201 VA220-246 WA980-994 WV247-268 WI530-549 WY820-831 PR006-009"
  .split(" ").reduce((m, s) => m.set(s.slice(0, 2), [...(m.get(s.slice(0, 2)) ?? []), [+s.slice(2, 5), +s.slice(6)]]), new Map<string, number[][]>()));
/** The line an address's postcode is on, whoever writes it so. */
export const POST: RegExp[] = [
  /\b(?:GIR ?0AA|[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2})\b/, /(?<!\d)\d{2}-\d{3}\s+\p{Lu}/u, /(?<!\d)\d{4}-\d{3}\s+\p{Lu}/u, /\b(?:NSW|VIC|QLD|SA|WA|TAS|ACT|NT) \d{4}\b/, /\b[A-Z]\d[A-Z] ?\d[A-Z]\d\b/, /\b[AC-FHKNPRTV-Y]\d[\dW] (?=[A-Z\d]*[A-Z])(?=[A-Z\d]*\d)[A-Z\d]{4}\b/,
  /\b\d{4} ?[A-Z]{2}\s+\p{Lu}/u, /\b[A-Z]{2}\.?,? \d{5}(?:-\d{4})?\b/, /(?:^|[\s,])(?:[A-Z]{1,2}-)?\d{5}\s+\p{Lu}/u, /\p{L}[\s,]+\d{5}$/u, /(?:^|, ?)(?:[A-Z]{1,2}-)?\d{4}\s+\p{Lu}\p{L}/u,
];
/** What Britain's postcodes begin with. (Gibraltar's GX11 isn't one of them, nor is a part's number.) */
const AREAS = new Set("AB AL B BA BB BD BH BL BN BR BS BT CA CB CF CH CM CO CR CT CV CW DA DD DE DG DH DL DN DT DY E EC EH EN EX FK FY G GL GU GY HA HD HG HP HR HS HU HX IG IM IP IV JE KA KT KW KY L LA LD LE LL LN LS LU M ME MK ML N NE NG NN NP NR NW OL OX PA PE PH PL PO PR RG RH RM S SA SE SG SK SL SM SN SO SP SR SS ST SW SY TA TD TF TN TQ TR TS TW UB W WA WC WD WF WN WR WS WV YO ZE".split(" "));
const AUSTRALIAN: Record<string, RegExp> = { NSW: /^[12]/, VIC: /^[38]/, QLD: /^[49]/, SA: /^5/, WA: /^6/, TAS: /^7/, ACT: /^[02]/, NT: /^0/ };
/** Postcodes that only one country writes so. */
const ONE_COUNTRYS: [RegExp, (m: RegExpExecArray) => string | null][] = [
  [/\b([A-Z]{1,2})\d[A-Z\d]? ?\d[A-Z]{2}\b/, (m) => (AREAS.has(m[1]) ? "GB" : null)],
  [/\b([A-Z]{2})\.?,? (\d{3})\d{2}(?:-\d{4})?(?=$|[\s,]+(?:USA?|U\.S\.A?\.?|United States)\b|\s*[|·•])/, (m) => (STATES.get(m[1])?.some(([a, b]) => +m[2] >= a && +m[2] <= b) ? "US" : null)],
  [/(?<!\d|\d[ -])\d{2}-\d{3}\s+\p{Lu}\p{L}/u, () => "PL"], [/(?<!\d|\d[ -])\d{4}-\d{3}\s+\p{Lu}\p{L}/u, () => "PT"], [/\bCEP\b\D{0,3}\d{5}-\d{3}\b/i, () => "BR"],
  [/\b(NSW|VIC|QLD|SA|WA|TAS|ACT|NT),? (\d{4})(?=$|[\s,]+Australia\b|\s*[|·•])/i, (m) => (AUSTRALIAN[m[1].toUpperCase()].test(m[2]) ? "AU" : null)], [/\b[ABCEGHJ-NPRSTVXY]\d[A-Z] ?\d[A-Z]\d\b/, () => "CA"],
  [/\b[AC-FHKNPRTV-Y]\d[\dW] (?=[A-Z\d]*[A-Z])(?=[A-Z\d]*\d)[A-Z\d]{4}\b/, () => "IE"], [/(?<!\d[ -]?)\b[1-9]\d{3} ?(?!S[ADS])[A-Z]{2}\s+\p{Lu}/u, () => "NL"],
  // (the letters of the country itself, in front: "D-10115", "DE 10115 Berlin", "CH-8001")
  [/(?<![\p{L}\d-])(?:([A-Z]{1,3})-|(DE|ES|FR|IT|AT|CH|BE|DK|SE|FI|LT|LV|HR|EE) )(\d{4,5}|\d{3} \d{2})\s+\p{Lu}\p{L}/u, (m) => { const p = m[1] ?? m[2], n = m[3].replace(" ", "").length; return PREFIX[p] && (n === 5) === FIVE.includes(PREFIX[p]) ? PREFIX[p] : null; }],
];
const PREFIX: Record<string, string> = { D: "DE", DE: "DE", A: "AT", AT: "AT", CH: "CH", FL: "LI", LI: "LI", B: "BE", BE: "BE", F: "FR", FR: "FR", I: "IT", IT: "IT", L: "LU", LU: "LU", E: "ES", ES: "ES", DK: "DK", N: "NO", S: "SE", SE: "SE", FI: "FI", FIN: "FI", LV: "LV", LT: "LT", EE: "EE", HR: "HR", SI: "SI", SK: "SK", CZ: "CZ", RO: "RO", TR: "TR" };
/** Five figures are many countries', but the street beside them may be written as in one only. (The South Tyrol writes German and has Italy's; San Marino and Barcelona have a "Via" too.) */
const WITH_STREET: [RegExp, string, (post: string) => boolean][] = [
  [/\p{L}(?:stra(?:ß|ss)e|str\.?|gasse|allee|weg|platz|ufer|damm) ?\d/iu, "DE", (p) => !/^39/.test(p)], [/\b(?:Via|VIA|Viale|VIALE|Piazza|PIAZZA|Corso|CORSO)\s\p{Lu}/u, "IT", (p) => !/^(?:4789|08|0012)/.test(p)],
  [/\b(?:cad|sok|mah|blv)\.|caddesi|soka[kğ]|mahallesi|bulvar[ıi]/iu, "TR", (p) => /^(?:0[1-9]|[1-7]\d|8[01])/.test(p)], [/\bcedex\b/i, "FR", (p) => /^(?:0[1-9]|[1-8]\d|9[0-5])/.test(p)],
];

/* ---------------- a country's name ---------------- */
/** what people call their own country, where that isn't its English name */
const OWN_NAME: Record<string, string> = { deutschland: "DE", osterreich: "AT", schweiz: "CH", suisse: "CH", svizzera: "CH", espana: "ES", italia: "IT", polska: "PL", turkiye: "TR", nederland: "NL", belgique: "BE", belgie: "BE", eire: "IE", "great britain": "GB", england: "GB", scotland: "GB", wales: "GB", "northern ireland": "GB", uk: "GB", "u.k.": "GB", "u.k": "GB", usa: "US", "u.s.a.": "US", "u.s.a": "US",
  uae: "AE", "u.a.e": "AE", ksa: "SA", maroc: "MA", algerie: "DZ", tunisie: "TN", cameroun: "CM", liban: "LB", romania: "RO", magyarorszag: "HU", hrvatska: "HR", slovenija: "SI", slovensko: "SK", "ceska republika": "CZ", cesko: "CZ", srbija: "RS", lietuva: "LT", latvija: "LV", eesti: "EE", island: "IS", letzebuerg: "LU", luxemburg: "LU", "viet nam": "VN", "the netherlands": "NL", holland: "NL", portugal: "PT", ελλαδα: "GR", hellas: "GR", κυπρος: "CY", украина: "UA" };
const countryOf = (s: string): string | null => { const f = fold(s).replace(/^[\s,]+|[\s,.]+$/g, ""); return OWN_NAME[f] ?? (f.length > 3 ? countryCode(s.trim()) : null); };
/** (web endings that are somebody's country and everybody's: .io, .co, .me…) */
const ANYBODYS = new Set("io co me ai tv fm gg to sh ly cc ws so la im vc eu tk ml ga cf gq nu st bz ms cx pw ag sc is am as ac mu vg gl gd pm re tf sx mn us".split(" "));

/* ---------------- numbers ---------------- */
/** What a number looks like in a country, without the 0 in front. A country that isn't here makes no numbers by itself: they stay for the person. */
const SHAPE: Record<string, RegExp> = {
  GB: /^(?:1(?:1[3-8]|[2-69]1)\d{7}|1[2-9]\d{8}|20[3478]\d{7}|23(?:8[0-2]|92)\d{6}|247\d{7}|28[2-9]\d{7}|292\d{7}|3(?:0[036]|3[03]|4[345]|7[0-2])\d{7}|5[56]\d{8}|7[1-9]\d{8}|8(?:00|08|4[345]|7[0-3])\d{7}|800\d{6})$/,
  US: /^[2-9]\d{2}[2-9]\d{6}$/, CA: /^[2-9]\d{2}[2-9]\d{6}$/, FR: /^[1-9]\d{8}$/, ES: /^[5-9]\d{8}$/, IT: /^(?:0\d{5,9}|3[1-9]\d{7,8}|80\d{4,7})$/, DE: /^(?:15\d{9}|1[67]\d{8,9}|800\d{6,8}|[2-9]\d{6,10})$/, AT: /^(?:1\d{4,11}|[2-7]\d{5,11})$/, CH: /^[2-9]\d{8}$/,
  NL: /^(?:6\d{8}|(?:1[035]|2[0346]|3[03568]|4[03-6]|5[0358]|7\d|8[58])\d{7}|(?:1(?:1[1-8]|6[1-8]|7[24]|8[0-7])|2(?:2[2-9]|5[125]|9[479])|3(?:1[3-9]|2[01]|4[1-8])|4(?:1[1-8]|7[58]|8[1-8]|9[23579])|5(?:1[1-9]|2[1-9]|4[1-8]|6[126]|7[0-8]|9[1-9]))\d{6}|800\d{4,7}|900\d{4,7})$/,
  BE: /^(?:4[5-9]\d{7}|[1-35-9]\d{7}|4\d{7})$/, IE: /^(?:8[35-9]\d{7}|(?!8[35-9])[1-9]\d{6,8})$/, PL: /^[1-9]\d{8}$/, TR: /^[2-58]\d{9}$/, PT: /^[2-9]\d{8}$/, SE: /^[1-9]\d{6,9}$/, NO: /^[2-9]\d{7}$/, DK: /^[2-9]\d{7}$/, FI: /^[1-9]\d{5,10}$/, CZ: /^[2-9]\d{8}$/, SK: /^[2-9]\d{8}$/, GR: /^[26]\d{9}$/, LU: /^[2-9]\d{5,8}$/, RO: /^[237]\d{8}$/, HR: /^[1-9]\d{6,8}$/, SI: /^[1-9]\d{7}$/, BG: /^[2-9]\d{6,8}$/, UA: /^[3-9]\d{8}$/, HU: /^(?:1\d{7}|[2-9]\d{7,8})$/, LV: /^[26]\d{7}$/, EE: /^[3-9]\d{6,7}$/, IS: /^[4-9]\d{6}$/, MT: /^[279]\d{7}$/, CY: /^[29]\d{7}$/, RS: /^(?:6\d{7,8}|[1-3]\d{6,8})$/,
  AU: /^[2-478]\d{8}$/, NZ: /^[2-9]\d{7,9}$/, ZA: /^[1-8]\d{8}$/, IN: /^[1-9]\d{9}$/, PK: /^(?:3\d{9}|[2-9]\d{8,9})$/, CN: /^(?:1\d{10}|[2-9]\d{8,10})$/, JP: /^[1-9]\d{8,9}$/, KR: /^[1-9]\d{7,9}$/, SG: /^[3689]\d{7}$/, HK: /^[2-9]\d{7}$/, MY: /^(?:1\d{8,9}|[3-9]\d{7,8})$/, TH: /^(?:[689]\d{8}|[2-7]\d{7})$/, PH: /^(?:9\d{9}|2\d{8}|[3-8]\d{8})$/, ID: /^(?:8\d{8,11}|[2-9]\d{7,10})$/, VN: /^(?:[35789]\d{8}|2\d{9})$/,
  AE: /^(?:5\d{8}|[2-9]\d{7})$/, IL: /^[2-9]\d{7,8}$/, SA: /^(?:5\d{8}|1\d{8})$/, QA: /^[3-7]\d{7}$/, KW: /^[2569]\d{7}$/, BH: /^[1367]\d{7}$/, OM: /^[279]\d{7}$/, NG: /^(?:[789][01]\d{8}|[1-9]\d{6,7})$/, GH: /^[2-5]\d{8}$/, KE: /^[1-9]\d{8}$/, EG: /^(?:1[0125]\d{8}|[2-9]\d{7,8})$/, MA: /^[5-8]\d{8}$/, DZ: /^(?:[5-7]\d{8}|[2-4]\d{7})$/, TN: /^[2-57-9]\d{7}$/, SN: /^(?:7\d{8}|3[03]\d{7})$/,
  BR: /^[1-9]{2}\d{8,9}$/, MX: /^(?!619|915|956)(?:(?:33|55|56|81)\d{8}|(?:2[2-9]|3[1-9]|4[1-9]|59|[67][1-9]|8[2-9]|9[1-9])[1-9]\d{7})$/, CO: /^(?:3\d{9}|60\d{8})$/, CL: /^[2-9]\d{8}$/,
};
/** What's in front of a number inside a country: nothing (it begins with its own first figure), a 0, sometimes a 0, or something of its own. */
const NO_ZERO = new Set("US CA ES PT NO DK CZ GR LU SG HK LV EE IS MT CY QA KW BH OM TN SN MX CO CL".split(" ")), EITHER = new Set(["IT", "PL", "IN", "CN", "BR"]);
const TRUNK: Record<string, RegExp> = { HU: /^06/, RU: /^8(?=\d{10}$)/, KZ: /^8(?=\d{10}$)/, BY: /^80/, LT: /^[08]/ };
/** …and here the 0 is part of it, from abroad too. */
const KEEPS_ZERO = new Set(["IT", "SM", "VA", "CI", "CG", "GA"]);
/** Britain's few areas where a number may still be one figure shorter. */
const SHORT = new Set("1204 1208 1254 1276 1297 1298 1363 1364 1384 1386 1404 1420 1460 1461 1480 1488 1524 1527 1562 1566 1606 1629 1635 1647 1659 1695 1726 1744 1750 1768 1827 1837 1884 1900 1905 1935 1946 1949 1963 1995".split(" "));
/** German areas of three figures; all the others have four or more, but for 30, 40, 69 and 89. */
const GERMAN = new Set("201 202 203 208 209 212 214 221 228 231 234 241 251 261 271 281 291 331 335 340 341 345 351 355 361 365 371 375 381 385 391 395 421 431 441 451 461 471 481 491 511 521 531 541 551 561 571 581 591 611 621 631 641 651 661 671 681 711 721 731 741 751 761 771 781 791 821 831 841 851 861 871 881 906 911 921 931 941 951 961 971 981 991 800".split(" "));
/** How a number is broken up says something too, in countries where everybody does it alike: "0470 12 34 56" is no French number, "0231 5550123" no British and "079 555 01 23" no German one. `a`: its first figures, as they stand together. */
const WRITTEN: Record<string, (groups: string[]) => boolean> = {
  GB: ([a]) => (a.length === 3 ? /^02/.test(a) : a.length === 4 ? /^(?:01(?:1[3-8]|[2-69]1)|020[3478]|03|08|07)/.test(a) : a.length > 4), FR: (g) => g.length === 5 && g.every((x) => x.length === 2),
  // ("0212 555 01 23" is how Istanbul writes, not Solingen)
  DE: ([a, ...g]) => g.map((x) => x.length).join("") !== "322" && (a.length === 3 ? /^0(?:30|40|69|89)$/.test(a) : a.length === 4 ? /^01[5-7]/.test(a) || GERMAN.has(a.slice(1)) : a.length > 4), CH: ([a]) => a.length === 3 || /^08[04][08]$/.test(a), AT: ([a]) => a.length !== 3,
  // (a landline's area stands by itself: "054 555 0123" isn't from Lugo)
  IT: ([a]) => a[0] !== "0" || a.length < 5 && (a.length === 2 ? /^0[26]/.test(a) : (a.length === 3) === /^0(?:1[0159]|3[0159]|4[0159]|5[0159]|7[0159]|8[0159]|9[0159])/.test(a) && !/^0[26]/.test(a)),
  NL: ([a]) => (a.length === 2 ? a === "06" : a.length === 3 ? !/^0(?:1[12467-9]|2[1257-9]|3[1247-9]|4[127-9]|5[124679])/.test(a) : true), BE: ([a]) => (a.length === 2 ? /^0[2349]/.test(a) : a.length === 3 ? /^0[15-8]/.test(a) : /^0(?:4[5-9]|800|900)/.test(a)),
};
const plain = (code: string): string => (["GG", "JE", "IM"].includes(code) ? "GB" : code);

/** A number as it's written within a country, with its code; null when that country has none like it. `asked`: somebody has said it's there, and nothing but that has to be known. */
export function inCountry(raw: string, country: string, asked = false): string | null {
  const code = plain(country), s = raw.trim(), dial = COUNTRIES.find((c) => c.code === code)?.dial;
  if (/^\(?\s?\+|^\(?00/.test(s)) return parsePhone(s);
  if (!dial || /\p{L}/u.test(s)) return null;
  const all = s.replace(/\D/g, ""), whole = (own: string): string => `+${dial.length === 4 && dial[0] === "1" ? "1" : dial}${own}`;
  const own = TRUNK[code] ? all.replace(TRUNK[code], "") : KEEPS_ZERO.has(code) ? all : dial[0] === "1" ? all.replace(/^1/, "") : all.replace(/^0/, ""), zero = own !== all && dial[0] !== "1" || KEEPS_ZERO.has(code) && all[0] === "0";
  const shape = SHAPE[code], fits = (n: string) => shape!.test(n) || (code === "GB" && n.length === 9 && SHORT.has(n.slice(0, 4)));
  if (!shape) return asked && own.length > 5 && whole(own).length < 17 && parsePhone(whole(own)) === whole(own) ? whole(own) : null;
  const right = EITHER.has(code) || (TRUNK[code] ? zero : zero !== NO_ZERO.has(code)), groups = s.match(/\d+/g)!;
  if (fits(own) && (right || asked) && (asked || groups.length === 1 || !WRITTEN[code] || WRITTEN[code](groups))) return whole(own);
  // ("44 7700 900123": its code, without the plus)
  return all.startsWith(dial) && all[0] !== "0" && dial[0] !== "1" && fits(all.slice(dial.length)) ? `+${all}` : null;
}

/* ---------------- whose is it? ---------------- */
/** What could be rung in a line, and the line without it. (Not a house and a postcode: "12 80337 München".) */
function parted(text: string): { numbers: string[]; words: string } {
  const numbers: string[] = [];
  const words = text.replace(TIMES, " ").replace(/\S*@\S*/g, " ").replace(/(?<![\p{L}\d])\+?\s?\(?\d(?:[\d\s().\-–]*\d)+/gu, (m, at: number, all: string) => {
    const n = m.replace(/\D/g, "").length;
    if (n < 7 || (/(?:^|\s)\d{4,5}$/.test(m) && n < 10 && /^\s\p{Lu}/u.test(all.slice(at + m.length))) || /^\d{1,2}[./-]\d{1,2}[./-]\d{2,4}$/.test(m)) return m;
    numbers.push(m.trim()); return " ; ";
  });
  return { numbers, words };
}
const UNIT = /^(?:suite|ste|unit|room|rm|apt|flat|floor|level|office|plot|no|nr|box|p\.? ?o\.?|po box|bp|ref|ext|lic|licence|license|since|est|estd|established|seit|depuis|desde|dal)\b/i;
/** What one thing on the card says: it's in one of these countries. `proof`: it says so for certain, and doesn't only speak against all others. `bare`: a town without an address. */
interface Sign { codes: string[]; proof?: "place" | "street" | "web" | "number"; bare?: boolean }
export interface Where {
  /** a number without its country's code, with it; null when nobody can be sure */ dial(raw: string): string | null;
  /** is this a country's name, as part of an address? */ isCountry(text: string, line: CardLine): boolean;
  /** the country the address is in, when that's certain */ country: string | null;
  /** where it may be, the likeliest first, for the person to choose from */ likely: string[];
}
/** A mobile as only Britain's are printed. ("0711 5550123" has as many figures, and is in Stuttgart.) */
const BRITISH_MOBILE = /^\(?07(?:[3-57-9]\d{2}|624)\)?[ .-]?\d{3}[ .-]?\d{3}$/;
/** letters that aren't in English: whoever has them in their name may be from there */
const FOREIGN = /[äöüßåøæłşğıñãõčšžřěůőű]/i;
/** …and a number as it's written in America, where every town of the old world has a namesake ("Ravenna", "Lodi") */
const AMERICAN = /^(?:1[ .-]?)?\(?[2-9]\d{2}\)?[ .-]?[2-9]\d{2}[ .-]?\d{4}$/, DASHED = /^\(|[.-]/;
const TIMES = /\b\d{1,2}(?:[.:h]\d{2})?\s?(?:am|pm|uhr|h)?\s?(?:[-–—]|to)\s?\d{1,2}(?:[.:h]\d{2})\s?(?:am|pm|uhr|h)?\b/gi;

/** `hosts`: the card's own addresses on the web. `mails`: those of mail that anybody can have. `people`: email addresses that may be somebody's name ("jordan.ellis@…"). `home`: where the phone is set to, when it says so. */
export function whereabouts(lines: CardLine[], hosts: string[], mails: string[], people: string[], home: string | null): Where {
  const locals = people.map((e) => fold(e.slice(0, e.lastIndexOf("@"))));
  const personal = (s: string): boolean => fold(s).split(/[^\p{L}]+/u).some((w) => w.length > 2 && locals.some((l) => l.split(/[^a-z]+/).includes(w) || l.startsWith(w) || l.endsWith(w)));
  const ours = lines.filter((l) => !PAPERS.test(l.text)), street = (l: CardLine) => STREET.test(l.text) && /\d/.test(l.text), address = ours.filter((l) => POST.some((re) => re.test(l.text)) || street(l));
  /** In an address: on a line of it, or next under one. (A first name may be a country's, or a town's: "JORDAN", large, over "ELLIS".) */
  const placed = (l: CardLine, pieces: string[]): boolean => address.includes(l) || lines.some((a) => l.h <= a.h * 1.25 && under(a, l) && (address.includes(a) || (pieces.length < 2 && !/[\d@]{6}|@/.test(a.text) && address.some((b) => under(b, a)))));
  const sizes = lines.map((l) => l.h).sort((a, b) => a - b), usual = sizes[Math.floor(sizes.length / 2)] ?? 0;
  const named = new Map<CardLine, string[]>(), signs: Sign[] = [], is = (codes: string[], proof?: Sign["proof"], bare?: boolean) => { signs.push({ codes: [...new Set(codes.map(plain))], proof, bare }); };
  /** the best known town of each name, where no postcode says which it is */
  const best = new Set<string>();
  const single = (l: CardLine) => /^\p{L}[\p{L}'’-]*$/u.test(l.text);
  for (const l of ours) {
    const text = parted(l.text).words, pieces = text.split(/[,|•·;]| [–—-] /).map((p) => p.trim()).filter(Boolean), here = placed(l, pieces);
    /** by itself on a line, and beside another word by itself: it may be half of somebody's name ("Sydney" over "Clarke"). Larger than the rest: it's that, or the firm's */
    const lone = pieces.length < 2 && !here && single(l), by = lone && lines.some((o) => o !== l && near(o, l) && single(o)), large = pieces.length < 2 && !here && l.h > usual * 1.25, halved = by && l.h > usual * 1.1;
    let only: string | null = null;
    for (const [re, whose] of ONE_COUNTRYS) { const m = re.exec(text); if (m) only ??= whose(m); }
    // (Tennessee's first ones are Trento's as well, and its province is written TN)
    const both = only === "US" && /\bTN\.?,? 38[0-5]/.test(text) && !/\bU\.?S/.test(text) && !pieces.some((p) => townIn(p)?.some((t) => t.code === "US"));
    if (both) { only = null; is(["US", "IT"], "place"); }
    // a postcode alone is some number; with a town or a street by it, it's an address
    if (only) is([only], /\p{L}{3}/u.test(l.text) || lines.some((o) => o !== l && near(o, l) && /\p{L}{3}/u.test(o.text)) ? "place" : undefined);
    for (const p of pieces) {
      const code = countryOf(p);
      if (code && !personal(p)) {
        const towns = pieces.flatMap((x) => townIn(x) ?? []).map((t) => t.code), sure = here || towns.length > 0;
        // ("Atlanta, Georgia" is no country)
        const known = code === "GE" && !lines.some((x) => /\b(?:t'?bilisi|batumi|kutaisi)\b/i.test(x.text)) ? "US" : code;
        if (sure || (!halved && !large)) is([known], sure ? "place" : undefined);
        if (sure) named.set(l, [...(named.get(l) ?? []), p]);
        continue;
      }
      const before = /(?<![\d-])(?:[A-Z]{1,3}[- ])?(\d{5}|\d{3} \d{2}(?! ?\d)|(?<!\p{L} )\d{4})\s+(\p{Lu}[\p{L}'’./() -]*(?: \d{1,2})?)$/u.exec(p), behind = before || UNIT.test(p) ? null : /^(\p{Lu}[\p{L}'’./() -]*?)[\s-]+(\d{3} ?\d{3}|\d{4,5})$/u.exec(p);
      const place = before?.[2] ?? behind?.[1] ?? p, town: Town[] | null = personal(p) ? null : townIn(place), post = (before?.[1] ?? behind?.[2])?.replace(" ", "");
      // ("1200 Broadway", "12345 Sunset Blvd": a house; "Since 1987", "Studio 1204")
      if (!town && (STREET.test(place) || !post || (post.length === 4 && (!before || /^(?:19|20)/.test(post))))) continue;
      const many = !post ? null : post.length === 6 ? SIX : post.length === 4 ? FOUR : before ? (before[1].includes(" ") ? THREE_TWO : FIVE.filter((c) => c !== "US" && c !== "PR")) : FIVE, all = only && many ? [only] : many;
      if (!town) is(all!);
      else if (!halved) {
        if (!post && !only) best.add(town[0].code);
        is(town.filter((t) => !all || (all.includes(t.code) && (!t.posts || t.posts.some((x) => post!.startsWith(x))))).map((t) => t.code), large || by ? undefined : "place", !post && !only && !here);
      }
      if (!town && before && post!.length === 5) {
        const words = [l, ...ours.filter((o) => o !== l && street(o) && near(o, l))].map((o) => o.text).join("\n"), streets = WITH_STREET.filter(([re, , has]) => re.test(words) && has(post!));
        if (streets.length === 1) is([streets[0][1]], "street");
      }
    }
    for (const [re, codes] of SAYS) if (re.test(l.text)) is(codes);
  }
  // ("London | New York | Paris" are all in America too, and mean three countries)
  if (best.size > 1) is([]);
  for (const l of lines) for (const m of l.text.matchAll(/(?:\+|(?:^|[^\d\s]\s*)00)\s?\(?(\d[\d\s()]{5,})/g)) {
    const d = m[1].replace(/\D/g, ""), dial = [4, 3, 2, 1].map((n) => d.slice(0, n)).find((c) => COUNTRIES.some((x) => x.dial === c));
    if (dial) is(COUNTRIES.filter((c) => c.dial === dial && !["SJ", "AX", "VA", "CX", "CC", "EH", "BL", "YT"].includes(c.code)).map((c) => c.code), "number");
  }
  const ending = (host: string): string | null => { const e = host.split(".").pop()!; return e.length === 2 && !ANYBODYS.has(e) ? countryCode(e === "uk" ? "GB" : e) : null; };
  for (const h of hosts) { const c = ending(h); if (c) is([c], "web"); }
  // (their mail provider's country isn't always theirs, but it speaks against another)
  for (const h of mails) { const c = MAILS.get(h) ?? ending(h); if (c) is([c]); }

  /** where everything on the card could be from */
  const among = (of: Sign[]): string[] => (of.some((s) => s.proof) ? signs.reduce((left, s) => left.filter((c) => s.codes.includes(c)), of.find((s) => s.proof)!.codes) : []);
  const could = among(signs), firm = signs.some((s) => s.proof === "place"), notUS = signs.some((s) => !s.bare && !s.codes.includes("US"));
  const loose = ours.flatMap((l) => parted(l.text).numbers.filter((n) => { const d = n.replace(/\D/g, ""); return d.length < 16 && !/^\(?\s?(?:\+|00)/.test(n); }));
  const fits = (n: string, code: string): boolean => !!(inCountry(n, code) ?? inCountry(n.replace(/\s?[-–]\s?\d{2,4}$/, ""), code));
  const dial = (raw: string): string | null => {
    const s = raw.trim(), d = s.replace(/\D/g, "");
    if (d.length < 7 || d.length > 15) return null;
    if (/^\(?\s?\+|^00/.test(s)) return parsePhone(s.replace(/^\(\s?\+/, "+"));
    // (of two countries that are both possible, neither: unless the number is only one of them's. One we know nothing about may have it too)
    const all = [...new Set(could.map((c) => (SHAPE[c] ? inCountry(s, c) : "?")).filter(Boolean))], found = all.length === 1 && all[0] !== "?" ? all[0] : null;
    if (found) {
      const code = could.find((c) => inCountry(s, c))!, american = AMERICAN.test(s);
      if (code === "IT" && american && !notUS) return null;
      // (a British mobile, and nothing but "Rome" or "Berlin" on the card)
      if (code !== "GB" && BRITISH_MOBILE.test(s) && !signs.some((x) => x.proof && !x.bare)) return null;
      if (firm) return found;
      // a web address, a street, or another number says less than an address does: then every number has to be one from there. 03 is a mobile in Pakistan, and 0750 555 0123 one in Iraq; "make.it" and "fold.in" may be anybody's
      return loose.every((n) => fits(n, code)) && !(code === "GB" && /^\(?0(?:3|7\d\d\b)/.test(s)) && !(american && ((code === "IT" && DASHED.test(s)) || (code === "IN" && /\D/.test(s)))) ? found : null;
    }
    return !could.length && home === "GB" && BRITISH_MOBILE.test(s) && !lines.some((l) => FOREIGN.test(l.text)) && !signs.some((x) => x.proof === "number" || !x.codes.includes("GB")) && loose.every((n) => fits(n, "GB")) ? inCountry(s, "GB") : null;
  };
  const at = among(signs.filter((s) => s.proof !== "number")), sure = at.length === 1 && (firm || loose.every((n) => fits(n, at[0])));
  const ranked = [...signs].sort((a, b) => +!!b.proof - +!!a.proof || a.codes.length - b.codes.length).flatMap((s) => s.codes.slice(0, 3));
  return {
    isCountry: (t, line) => !!named.get(line)?.some((p) => t.split(",").some((x) => x.trim() === p)),
    country: sure ? at[0] : null, dial, likely: [...new Set([...could.slice(0, 3), ...ranked.slice(0, 8), ...(home ? [home] : [])])],
  };
}
