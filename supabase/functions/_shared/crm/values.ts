// ============================================================
// KANBO CRM — values: what someone types or a file holds → the one
// stored shape for its type (see `Value` in types.ts), and back to
// words. The database checks the same shapes, so anything this accepts
// is safe to save. Errors are sentences for people.
// ============================================================
import { STRENGTH_LABELS } from "./types.ts";
import type { Attribute, AttrConfig, AttrOption, ColumnFormat, Comms, CommsPoint, Id, IsoDate, LocationValue, NameValue, Value } from "./types.ts";
import type { EvalCtx, NormalizeCtx, Normalized } from "./evalTypes.ts";
import { addDays, addMonths, ago, formatDateTime, formatDay, isDay, localDay, parseWhen, shiftDay, startOfBucket, validDay, zonedTime } from "./time.ts";

export type { EvalCtx, NormalizeCtx, Normalized };

// ---------- communications ----------
/** The first, last or next time of a record. What was planned and has begun isn't next any more: the server moves it to "last" when
 *  somebody opens the CRM (passTime, serverSync.ts), and until then, or on a page that's been open since, it isn't shown as to come. */
export function commsPoint(comms: Comms | null | undefined, key: NonNullable<AttrConfig["comms"]>, now: Date): CommsPoint | null {
  const p = comms?.[key];
  if (!p || typeof p !== "object") return null;
  return (key === "next" || key === "nextMeeting") && Date.parse(p.at) < now.getTime() ? null : p;
}

// ---------- empty ----------
/** Missing, null, "", [], and a name or place with nothing in it. False and 0 are values. */
export function isEmpty(v: unknown): boolean {
  if (v === null || v === undefined || v === "") return true;
  if (typeof v === "string") return v.trim() === "";
  if (Array.isArray(v)) return v.length === 0;
  if (v instanceof Date) return v.getTime() !== v.getTime();
  if (typeof v === "object") { for (const k in v as object) if (!isEmpty((v as Record<string, unknown>)[k])) return false; return true; }
  return typeof v === "number" && v !== v;
}

// ---------- text ----------
const tidy = (s: string) => s.replace(/[\s\u00a0\u200b\ufeff]+/g, " ").trim();
const MARKS = /[\u0300-\u036f]/g;
/** Lower case without accents, for comparing words the way people do. */
export function fold(s: string): string {
  const l = s.toLowerCase();
  // eslint-disable-next-line no-control-regex
  return /[^\x00-\x7f]/.test(l) ? l.normalize("NFKD").replace(MARKS, "").replace(/ß/g, "ss").replace(/ø/g, "o").replace(/ł/g, "l").replace(/æ/g, "ae").replace(/œ/g, "oe").replace(/đ/g, "d").replace(/ı/g, "i") : l;
}
/** Text without these names and addresses, each of them whole ("Ann" isn't in "Anna"), for when somebody is forgotten. 0062's crm_unname, on this side. */
export function unname(text: string, names: readonly string[]): string {
  return [...names].filter((n) => n.trim()).sort((a, b) => b.length - a.length).reduce((t, n) => t.replace(new RegExp(`(^|[^\\p{L}\\p{N}])${n.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+")}(?![\\p{L}\\p{N}])`, "giu"), "$1(name removed)"), text);
}
/** A key that sorts as people expect with a plain `<`: no case or accents, and "item 9" before "item 10". */
export function sortText(s: string): string {
  const f = fold(s).trim();
  return /\d/.test(f) ? f.replace(/\d+/g, (d) => { const n = d.replace(/^0+(?=\d)/, ""); return String.fromCharCode(48 + Math.min(n.length, 74)) + n; }) : f;
}
const loose = (s: string) => fold(s).replace(/[\s_\-–—/]+/g, " ").trim();
const text = (raw: unknown): string => (typeof raw === "string" ? raw : typeof raw === "number" || typeof raw === "boolean" ? String(raw) : "");

/** "Deal value (£)" → "deal_value", kept clear of the ones already taken ("deal_value_2"). */
export function slugify(title: string, taken?: Iterable<string>): string {
  let base = fold(title).replace(/&/g, " and ").replace(/['’]/g, "").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 48).replace(/_+$/, "");
  if (!base) base = "field";
  if (/^\d/.test(base)) base = `n_${base}`;
  const used = new Set(taken ?? []);
  if (!used.has(base)) return base;
  for (let i = 2; ; i++) if (!used.has(`${base}_${i}`)) return `${base}_${i}`;
}

// ---------- names ----------
const PREFIXES = new Set(["mr", "mrs", "ms", "miss", "mx", "dr", "prof", "professor", "sir", "dame", "lord", "lady", "rev", "revd", "reverend", "fr", "hon", "capt", "captain", "col", "maj", "major", "sgt", "lt", "judge", "herr", "frau", "mme", "mlle", "sr.", "sra"]);
const SUFFIXES = new Set(["jr", "junior", "snr", "sr", "senior", "ii", "iii", "iv", "phd", "md", "mba", "ma", "msc", "bsc", "ba", "bcom", "esq", "obe", "mbe", "cbe", "kc", "qc", "cfa", "acca", "aca", "cpa", "cma", "pmp", "dphil", "frcs", "frs", "llb", "llm", "mp", "msp", "rn", "dds"]);
/** words a surname can start with */
const PARTICLES = new Set(["van", "von", "vom", "zu", "zur", "der", "den", "de", "del", "della", "delle", "dello", "dei", "degli", "di", "da", "das", "do", "dos", "du", "des", "la", "las", "le", "les", "lo", "los", "el", "al", "bin", "ibn", "bint", "ter", "ten", "te", "st", "saint", "san", "santa", "af", "av", "ap", "mac", "mc"]);
/** letters that are also surnames ("Jack Ma", "Tom Ba"): only when written as letters */
const LETTERS_ONLY = new Set(["ma", "ba", "mp", "md", "kc", "rn"]);
const bare = (w: string) => fold(w).replace(/[.,'’]/g, "");

/** A typed name, taken apart. `full` keeps what was written ("Dr Jane van der Berg"), first and last leave out titles
 *  and letters after the name. Reads "Berg, Jane", and makes a name of an email address. */
export function personName(input: string): NameValue {
  let full = tidy(input).replace(/^["']+|["']+$/g, "").trim();
  if (!full) return { first: "", last: "", full: "" };
  const mail = /^<?([^\s@<>]+)@[^\s@<>]+\.[^\s@<>]+>?$/.exec(full);
  if (mail) full = mail[1].replace(/\+.*$/, "").split(/[._\-\d]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(" ") || mail[1];
  // "Berg, Jane" (but not "Jane Berg, PhD")
  const comma = full.split(",").map((p) => p.trim()).filter(Boolean);
  if (comma.length > 1) {
    const tails = comma.slice(1).filter((p) => !p.split(" ").every((w) => SUFFIXES.has(bare(w))));
    if (tails.length === 1 && comma[1] === tails[0]) full = [comma[1], comma[0], ...comma.slice(2)].join(" ");
  }
  const words = full.replace(/\([^)]*\)/g, " ").replace(/["“”][^"“”]*["“”]/g, " ").replace(/,/g, " ").split(/\s+/).filter(Boolean);
  let a = 0, b = words.length;
  while (a < b - 1 && PREFIXES.has(bare(words[a]))) a++;
  while (b - 1 > a && SUFFIXES.has(bare(words[b - 1])) && (!LETTERS_ONLY.has(bare(words[b - 1])) || (words[b - 1] === words[b - 1].toUpperCase() && words[a] !== words[a].toUpperCase()))) b--;
  const w = words.slice(a, b);
  if (w.length < 2) return a > 0 && w.length === 1 ? { first: "", last: w[0], full } : { first: w[0] ?? full, last: "", full };   // "Mr Smith" has only a surname
  let cut = w.length - 1;
  for (let i = 1; i < w.length - 1; i++) if (PARTICLES.has(bare(w[i]))) { cut = i; break; }
  return { first: w.slice(0, cut).join(" "), last: w.slice(cut).join(" "), full };
}

// ---------- countries ----------
// code|name|dialling code
const COUNTRY_ROWS = "AF|Afghanistan|93,AX|Åland Islands|358,AL|Albania|355,DZ|Algeria|213,AS|American Samoa|1684,AD|Andorra|376,AO|Angola|244,AI|Anguilla|1264,AG|Antigua and Barbuda|1268,AR|Argentina|54,AM|Armenia|374,AW|Aruba|297,AU|Australia|61,AT|Austria|43,AZ|Azerbaijan|994,BS|Bahamas|1242,BH|Bahrain|973,BD|Bangladesh|880,BB|Barbados|1246,BY|Belarus|375,BE|Belgium|32,BZ|Belize|501,BJ|Benin|229,BM|Bermuda|1441,BT|Bhutan|975,BO|Bolivia|591,BQ|Bonaire, Sint Eustatius and Saba|599,BA|Bosnia and Herzegovina|387,BW|Botswana|267,BR|Brazil|55,IO|British Indian Ocean Territory|246,VG|British Virgin Islands|1284,BN|Brunei|673,BG|Bulgaria|359,BF|Burkina Faso|226,BI|Burundi|257,KH|Cambodia|855,CM|Cameroon|237,CA|Canada|1,CV|Cape Verde|238,KY|Cayman Islands|1345,CF|Central African Republic|236,TD|Chad|235,CL|Chile|56,CN|China|86,CX|Christmas Island|61,CC|Cocos (Keeling) Islands|61,CO|Colombia|57,KM|Comoros|269,CG|Congo|242,CD|Congo (DRC)|243,CK|Cook Islands|682,CR|Costa Rica|506,CI|Côte d’Ivoire|225,HR|Croatia|385,CU|Cuba|53,CW|Curaçao|599,CY|Cyprus|357,CZ|Czechia|420,DK|Denmark|45,DJ|Djibouti|253,DM|Dominica|1767,DO|Dominican Republic|1809,EC|Ecuador|593,EG|Egypt|20,SV|El Salvador|503,GQ|Equatorial Guinea|240,ER|Eritrea|291,EE|Estonia|372,SZ|Eswatini|268,ET|Ethiopia|251,FK|Falkland Islands|500,FO|Faroe Islands|298,FJ|Fiji|679,FI|Finland|358,FR|France|33,GF|French Guiana|594,PF|French Polynesia|689,GA|Gabon|241,GM|Gambia|220,GE|Georgia|995,DE|Germany|49,GH|Ghana|233,GI|Gibraltar|350,GR|Greece|30,GL|Greenland|299,GD|Grenada|1473,GP|Guadeloupe|590,GU|Guam|1671,GT|Guatemala|502,GG|Guernsey|44,GN|Guinea|224,GW|Guinea-Bissau|245,GY|Guyana|592,HT|Haiti|509,HN|Honduras|504,HK|Hong Kong|852,HU|Hungary|36,IS|Iceland|354,IN|India|91,ID|Indonesia|62,IR|Iran|98,IQ|Iraq|964,IE|Ireland|353,IM|Isle of Man|44,IL|Israel|972,IT|Italy|39,JM|Jamaica|1876,JP|Japan|81,JE|Jersey|44,JO|Jordan|962,KZ|Kazakhstan|7,KE|Kenya|254,KI|Kiribati|686,XK|Kosovo|383,KW|Kuwait|965,KG|Kyrgyzstan|996,LA|Laos|856,LV|Latvia|371,LB|Lebanon|961,LS|Lesotho|266,LR|Liberia|231,LY|Libya|218,LI|Liechtenstein|423,LT|Lithuania|370,LU|Luxembourg|352,MO|Macao|853,MG|Madagascar|261,MW|Malawi|265,MY|Malaysia|60,MV|Maldives|960,ML|Mali|223,MT|Malta|356,MH|Marshall Islands|692,MQ|Martinique|596,MR|Mauritania|222,MU|Mauritius|230,YT|Mayotte|262,MX|Mexico|52,FM|Micronesia|691,MD|Moldova|373,MC|Monaco|377,MN|Mongolia|976,ME|Montenegro|382,MS|Montserrat|1664,MA|Morocco|212,MZ|Mozambique|258,MM|Myanmar|95,NA|Namibia|264,NR|Nauru|674,NP|Nepal|977,NL|Netherlands|31,NC|New Caledonia|687,NZ|New Zealand|64,NI|Nicaragua|505,NE|Niger|227,NG|Nigeria|234,NU|Niue|683,NF|Norfolk Island|672,KP|North Korea|850,MK|North Macedonia|389,MP|Northern Mariana Islands|1670,NO|Norway|47,OM|Oman|968,PK|Pakistan|92,PW|Palau|680,PS|Palestine|970,PA|Panama|507,PG|Papua New Guinea|675,PY|Paraguay|595,PE|Peru|51,PH|Philippines|63,PL|Poland|48,PT|Portugal|351,PR|Puerto Rico|1787,QA|Qatar|974,RE|Réunion|262,RO|Romania|40,RU|Russia|7,RW|Rwanda|250,WS|Samoa|685,SM|San Marino|378,ST|São Tomé and Príncipe|239,SA|Saudi Arabia|966,SN|Senegal|221,RS|Serbia|381,SC|Seychelles|248,SL|Sierra Leone|232,SG|Singapore|65,SX|Sint Maarten|1721,SK|Slovakia|421,SI|Slovenia|386,SB|Solomon Islands|677,SO|Somalia|252,ZA|South Africa|27,KR|South Korea|82,SS|South Sudan|211,ES|Spain|34,LK|Sri Lanka|94,BL|St Barthélemy|590,SH|St Helena|290,KN|St Kitts and Nevis|1869,LC|St Lucia|1758,MF|St Martin|590,PM|St Pierre and Miquelon|508,VC|St Vincent and the Grenadines|1784,SD|Sudan|249,SR|Suriname|597,SJ|Svalbard and Jan Mayen|47,SE|Sweden|46,CH|Switzerland|41,SY|Syria|963,TW|Taiwan|886,TJ|Tajikistan|992,TZ|Tanzania|255,TH|Thailand|66,TL|Timor-Leste|670,TG|Togo|228,TK|Tokelau|690,TO|Tonga|676,TT|Trinidad and Tobago|1868,TN|Tunisia|216,TR|Turkey|90,TM|Turkmenistan|993,TC|Turks and Caicos Islands|1649,TV|Tuvalu|688,VI|US Virgin Islands|1340,UG|Uganda|256,UA|Ukraine|380,AE|United Arab Emirates|971,GB|United Kingdom|44,US|United States|1,UY|Uruguay|598,UZ|Uzbekistan|998,VU|Vanuatu|678,VA|Vatican City|39,VE|Venezuela|58,VN|Vietnam|84,WF|Wallis and Futuna|681,EH|Western Sahara|212,YE|Yemen|967,ZM|Zambia|260,ZW|Zimbabwe|263";
export interface Country { code: string; name: string; dial: string }
/** Every country, by name. */
export const COUNTRIES: Country[] = COUNTRY_ROWS.split(/,(?=[A-Z]{2}\|)/).map((r) => { const [code, name, dial] = r.split("|"); return { code, name, dial }; });
const byCode = new Map(COUNTRIES.map((c) => [c.code, c]));
const ALIASES: Record<string, string> = {
  uk: "GB", "u k": "GB", "great britain": "GB", britain: "GB", gbr: "GB", "united kingdom of great britain and northern ireland": "GB",
  usa: "US", "u s": "US", "u s a": "US", america: "US", "united states of america": "US", "the united states": "US", uae: "AE", emirates: "AE", are: "AE",
  holland: "NL", "the netherlands": "NL", nld: "NL", "czech republic": "CZ", "ivory coast": "CI", "cote d ivoire": "CI", "south korea": "KR", korea: "KR", "republic of korea": "KR",
  "russian federation": "RU", "viet nam": "VN", burma: "MM", macau: "MO", "hong kong sar": "HK", swaziland: "SZ", macedonia: "MK", "republic of ireland": "IE", eire: "IE", turkiye: "TR",
  "cabo verde": "CV", "east timor": "TL", drc: "CD", "democratic republic of the congo": "CD", "saint lucia": "LC", deutschland: "DE", espana: "ES", italia: "IT", brasil: "BR", schweiz: "CH", suisse: "CH",
  osterreich: "AT", belgique: "BE", belgie: "BE", sverige: "SE", norge: "NO", danmark: "DK", suomi: "FI", polska: "PL", nederland: "NL", nippon: "JP", ksa: "SA", prc: "CN",
  deu: "DE", fra: "FR", esp: "ES", ita: "IT", irl: "IE", aus: "AU", can: "CA", ind: "IN", chn: "CN", jpn: "JP", nzl: "NZ", zaf: "ZA", che: "CH", bel: "BE", swe: "SE", nor: "NO", dnk: "DK", fin: "FI", pol: "PL", prt: "PT",
};
const placeKey = (s: string) => fold(s).replace(/[.'’(),\-]+/g, " ").replace(/&/g, "and").replace(/\s+/g, " ").trim();
const byName = new Map<string, string>(COUNTRIES.map((c) => [placeKey(c.name), c.code]));
for (const k in ALIASES) byName.set(k, ALIASES[k]);
/** "UK", "united kingdom", "GB" → "GB"; null when it isn't a country. */
export function countryCode(s: string): string | null {
  const t = tidy(s);
  if (/^[A-Za-z]{2}$/.test(t) && byCode.has(t.toUpperCase())) return t.toUpperCase();
  return byName.get(placeKey(t)) ?? null;
}
export const countryName = (code: string | null | undefined): string => (code ? byCode.get(code.toUpperCase())?.name ?? code : "");
/** The country's flag as an emoji; "" when it isn't a country. */
export function flagOf(country: string | null | undefined): string {
  const code = country ? countryCode(country) : null;
  return !code ? "" : String.fromCodePoint(...[...code].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
}

// ---------- days people type ----------
const FEASTS: Record<string, string> = { christmas: "25 dec", xmas: "25 dec", "christmas day": "25 dec", "christmas eve": "24 dec", "boxing day": "26 dec", "new year": "1 jan", "new years": "1 jan", "new year's day": "1 jan", "new years day": "1 jan", "new year's eve": "31 dec", "new years eve": "31 dec", nye: "31 dec" };
/** The days that move with Easter, counted from Easter Sunday. */
const EASTERS: Record<string, number> = { easter: 0, "easter day": 0, "easter sunday": 0, "easter monday": 1, "good friday": -2, "maundy thursday": -3, "ash wednesday": -46, "shrove tuesday": -47, "pancake day": -47, "mothering sunday": -21, "ascension day": 39, "whit sunday": 49, "whit monday": 50 };
function easterSunday(y: number): string {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451), n = h + l - 7 * m + 114;
  return `${y}-${String(Math.floor(n / 31)).padStart(2, "0")}-${String((n % 31) + 1).padStart(2, "0")}`;
}
const SPAN_UNITS = "d|days?|w|wks?|weeks?|fortnights?|mos?|mths?|months?|q|quarters?|y|yrs?|years?";
/** parseWhen, and the shorter ways people put a day: "2w", "+3d", "12.3", "28th", "jan", "end of jan", "friday week",
 *  "a week on friday", "christmas", "good friday". `loose` is for a date field someone is typing in: "28" there is the 28th. */
export function readWhen(input: string, now: Date, tz: string, loose = false): { date?: string; at?: string } | null {
  const s = input.trim().toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, " ").replace(/^nxt /, "next ").replace(/^(?:tom|tmr|tmrw|tmw|tomoz)(?= |$)/, "tomorrow");
  const hit = parseWhen(s === input.trim().toLowerCase() ? input : s, now, tz);
  if (hit || !s || s.length > 60) return hit;
  const today = localDay(now, tz), day = (d: string | null | undefined) => (d ? { date: d } : null), say = (t: string) => parseWhen(t, now, tz);
  if (FEASTS[s]) return say(FEASTS[s]);
  const feast = /^(.+?)(?: (\d{4}))?$/.exec(s), off = feast ? EASTERS[feast[1]] : undefined;
  if (off !== undefined && feast) {
    if (feast[2]) return day(addDays(easterSunday(+feast[2]), off));
    const here = addDays(easterSunday(+today.slice(0, 4)), off);
    return day(here >= today ? here : addDays(easterSunday(+today.slice(0, 4) + 1), off));
  }
  let m = new RegExp(`^\\+?\\s*(\\d{1,3}|an?|one|two|three|four|five|six)?\\s*(${SPAN_UNITS})$`).exec(s);
  if (m && (m[1] || /^fortnight/.test(m[2]))) return say(`in ${m[1] ?? "a"} ${m[2].replace(/^mths?$/, "months")}`);
  m = /^(\d{1,2})[.-](\d{1,2})$/.exec(s);
  if (m) return say(`${m[1]}/${m[2]}`);
  // a week on Friday, Friday week, a week tomorrow, two weeks today
  m = /^(?:(an?|one|two|three)\s+)?weeks?\s+(?:on\s+|from\s+)?([a-z]+)$/.exec(s) ?? (/^([a-z]+) week$/.test(s) ? [s, "a", s.slice(0, -5)] as unknown as RegExpExecArray : null);
  if (m) { const d = say(m[2])?.date; if (d) return day(addDays(d, 7 * (m[1] === "two" ? 2 : m[1] === "three" ? 3 : 1))); }
  // "the 28th", "wed 3rd": the next one to come
  m = /^(?:[a-z]+ )?(?:the )?(\d{1,2})(st|nd|rd|th)?$/.exec(s);
  if (m && (m[2] || (loose && /^\d+$/.test(s))) && +m[1] >= 1 && +m[1] <= 31 && (/^(the |\d)/.test(s) || say(s.split(" ")[0])?.date)) {
    for (let i = 0; i < 3; i++) { const d = `${addMonths(startOfBucket(today, "month"), i).slice(0, 8)}${m[1].padStart(2, "0")}`; if (validDay(d) && d >= today) return day(d); }
  }
  m = /^(?:(start of|early|mid|middle of|end of|late) ?)?([a-z]{3,9})$/.exec(s);
  if (m) {
    const first = say(`1 ${m[2]}`)?.date;                              // "jan" is the 1st, and this month counts as now
    if (first) { const from = m[1] && first > today ? (shiftDay(first, -1, "year").slice(0, 7) === today.slice(0, 7) ? shiftDay(first, -1, "year") : first) : first; return day(/^(end|late)/.test(m[1] ?? "") ? addDays(addMonths(from, 1), -1) : /^mid/.test(m[1] ?? "") ? addDays(from, 14) : from); }
  }
  m = /^(end of )?q([1-4])$/.exec(s);
  if (m) {
    let from = `${today.slice(0, 4)}-${String(+m[2] * 3 - 2).padStart(2, "0")}-01`;
    if (addMonths(from, 3) <= today) from = shiftDay(from, 1, "year");
    return day(m[1] ? addDays(addMonths(from, 3), -1) : from);
  }
  // any of those with a time after it: "28th 3pm", "friday week at 10:30"
  m = /^(.+?)(?:,| at)? (\d{1,2}(?:[:.]\d{2})? ?(?:am|pm)|\d{1,2}:\d{2}|noon|midday)$/.exec(s);
  if (m) { const d = readWhen(m[1], now, tz)?.date; return d ? say(`${d} ${m[2]}`) : null; }
  return null;
}

// ---------- places ----------
const US_STATES = "AL|Alabama,AK|Alaska,AZ|Arizona,AR|Arkansas,CA|California,CO|Colorado,CT|Connecticut,DE|Delaware,DC|District of Columbia,FL|Florida,GA|Georgia,HI|Hawaii,ID|Idaho,IL|Illinois,IN|Indiana,IA|Iowa,KS|Kansas,KY|Kentucky,LA|Louisiana,ME|Maine,MD|Maryland,MA|Massachusetts,MI|Michigan,MN|Minnesota,MS|Mississippi,MO|Missouri,MT|Montana,NE|Nebraska,NV|Nevada,NH|New Hampshire,NJ|New Jersey,NM|New Mexico,NY|New York,NC|North Carolina,ND|North Dakota,OH|Ohio,OK|Oklahoma,OR|Oregon,PA|Pennsylvania,RI|Rhode Island,SC|South Carolina,SD|South Dakota,TN|Tennessee,TX|Texas,UT|Utah,VT|Vermont,VA|Virginia,WA|Washington,WV|West Virginia,WI|Wisconsin,WY|Wyoming".split(",").map((s) => s.split("|"));
const stateCodes = new Set(US_STATES.map((s) => s[0]));
const stateNames = new Set(US_STATES.map((s) => placeKey(s[1])));
const UK_NATIONS = new Set(["england", "scotland", "wales", "northern ireland"]);
const UK_REGIONS = new Set([...UK_NATIONS, "greater london", "greater manchester", "west midlands", "west yorkshire", "south yorkshire", "north yorkshire", "east yorkshire", "merseyside", "tyne and wear", "surrey", "kent", "essex", "sussex", "east sussex", "west sussex", "hampshire", "berkshire", "buckinghamshire", "oxfordshire", "hertfordshire", "bedfordshire", "cambridgeshire", "norfolk", "suffolk", "devon", "cornwall", "dorset", "somerset", "wiltshire", "gloucestershire", "warwickshire", "worcestershire", "staffordshire", "shropshire", "cheshire", "lancashire", "cumbria", "derbyshire", "nottinghamshire", "lincolnshire", "leicestershire", "northamptonshire", "county durham", "northumberland", "middlesex", "herefordshire", "rutland", "isle of wight"]);
const UK_POSTCODE = /\b([A-Z]{1,2}\d[A-Z\d]?)\s*(\d[A-Z]{2})\b/i;

/** "Shoreditch, London, UK" → { line1, city, country }. Knows UK postcodes and counties, US states and zips. */
export function parseLocation(input: string): LocationValue | null {
  let t = input.replace(/\s*\n\s*/g, ", ").replace(/[\s\u00a0]+/g, " ").trim();
  if (!t) return null;
  // "bristol", typed in a hurry, is Bristol
  if (!/[A-Z]/.test(t)) t = t.split(", ").map((p) => (/^\D+$/.test(p) && !countryCode(p) ? p.replace(/(^|[\s-])(\p{Ll})/gu, (all, a: string, b: string, i: number) => (i && /^(?:upon|on|and|le|la|de|of|in|the|by|under|sur|am)(?:[\s-]|$)/.test(p.slice(i + a.length)) ? all : a + b.toUpperCase())) : p)).join(", ");
  // "Bristol UK", "Leeds England": the country without its comma
  const tail = !t.includes(",") && /^(\D*[^\d\s])\s+(UK|U\.K\.|USA|UAE|United Kingdom|Great Britain|United States|England|Scotland|Wales|Northern Ireland|Ireland|France|Germany|Spain|Italy|Portugal|Netherlands)$/i.exec(t);
  if (tail && !/\b(?:new|of|republic|south|north|northern)$/i.test(tail[1])) t = `${tail[1]}, ${tail[2]}`;
  const out: LocationValue = {};
  const pc = UK_POSTCODE.exec(t);
  if (pc) { out.postcode = `${pc[1]} ${pc[2]}`.toUpperCase(); out.country = "GB"; t = t.replace(pc[0], pc.index > 0 ? "," : ""); }
  let parts = t.split(",").map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return out.postcode ? out : null;

  // the country, unless a two-letter ending is a US state ("San Francisco, CA"); DE alone means Germany
  const last = parts[parts.length - 1];
  const zip = /^([A-Za-z]{2}|[A-Za-z .]+?)\.?\s+(\d{5}(?:-\d{4})?)$/.exec(last);
  if (zip && (stateCodes.has(zip[1].toUpperCase()) || stateNames.has(placeKey(zip[1])))) {
    out.region = zip[1].length === 2 ? zip[1].toUpperCase() : zip[1]; out.postcode = zip[2]; out.country = "US"; parts.pop();
  } else if (parts.length > 1 && /^[A-Z]{2}$/.test(last) && stateCodes.has(last) && last !== "DE") {
    out.region = last; out.country = "US"; parts.pop();
  } else {
    const code = countryCode(last);
    // "Georgia" on its own, or after a US city, stays a country only when nothing says otherwise
    if (code && !(parts.length > 1 && code === "GE" && /^(atlanta|savannah|augusta|athens|macon)$/i.test(parts[parts.length - 2]))) { out.country = code; parts.pop(); }
    else if (code === "GE") { out.region = "Georgia"; out.country = "US"; parts.pop(); }
    else if (UK_NATIONS.has(placeKey(last))) { out.region = last; out.country = "GB"; parts.pop(); }
    else if (parts.length > 1 && stateNames.has(placeKey(last)) && !out.country) { out.region = last; out.country = "US"; parts.pop(); }
    else if (parts.length > 1 && UK_REGIONS.has(placeKey(last)) && !out.country) { out.region = last; out.country = "GB"; parts.pop(); }
  }
  if (parts.length && !out.region) {
    const l = parts[parts.length - 1], z = /^(.*?)\s*\b(\d{5}(?:-\d{4})?)$/.exec(l);
    if (out.country === "US" && z && (stateCodes.has(z[1].toUpperCase()) || stateNames.has(placeKey(z[1])))) { out.region = z[1]; out.postcode = z[2]; parts.pop(); }
    else if (out.country === "US" && parts.length > 1 && (stateCodes.has(l.toUpperCase()) || stateNames.has(placeKey(l)))) { out.region = l; parts.pop(); }
    else if (out.country === "GB" && parts.length > 1 && UK_REGIONS.has(placeKey(l))) { out.region = l; parts.pop(); }
    // "Paris, Île-de-France, France": city, region, country, unless it starts like an address
    else if (out.country && out.country !== "GB" && parts.length === 2 && !/\d/.test(parts[0])) { out.region = l; parts.pop(); }
  }
  // "75002 Paris" and "Berlin 10115"
  if (parts.length && !out.postcode && out.country) {
    const l = parts[parts.length - 1], m = /^(?:[A-Z]{1,2}-)?(\d{4,6})\s+(\D.*)$/.exec(l) ?? /^(\D.*?)\s+(\d{4,6})$/.exec(l);
    if (m) { const code = /^\d/.test(m[1]) ? m[1] : m[2]; out.postcode = code; parts = [...parts.slice(0, -1), code === m[1] ? m[2] : m[1]]; }
  }
  if (parts.length) { out.city = parts[parts.length - 1]; if (parts.length > 1) out.line1 = parts.slice(0, -1).join(", "); }
  return isEmpty(out) ? null : orderPlace(out);
}
const PLACE_KEYS = ["line1", "city", "region", "postcode", "country"] as const;
const orderPlace = (l: LocationValue): LocationValue => { const o: LocationValue = {}; for (const k of PLACE_KEYS) if (l[k]) o[k] = l[k]; return o; };
export const formatLocation = (l: LocationValue): string => [l.line1, l.city, l.region, l.postcode, countryName(l.country)].filter(Boolean).join(", ");

// ---------- numbers and money ----------
const CURRENCY_CODES = "AED ARS AUD BGN BHD BRL CAD CHF CLP CNY COP CZK DKK EGP EUR GBP GEL GHS HKD HRK HUF IDR ILS INR ISK JOD JPY KES KRW KWD LKR MAD MXN MYR NGN NOK NZD OMR PEN PHP PKR PLN QAR RON RSD RUB SAR SEK SGD THB TND TRY TWD UAH USD UYU VND ZAR";
export const CURRENCIES: string[] = CURRENCY_CODES.split(" ");
const CODES = new Set(CURRENCY_CODES.toLowerCase().split(" "));
const numbers = new Map<string, Intl.NumberFormat>();
function nf(key: string, o: Intl.NumberFormatOptions): Intl.NumberFormat {
  let f = numbers.get(key);
  if (!f) { try { f = new Intl.NumberFormat("en-GB", o); } catch { f = new Intl.NumberFormat("en-GB", { maximumFractionDigits: o.maximumFractionDigits }); } numbers.set(key, f); }
  return f;
}
let currencyNames: Intl.DisplayNames | null = null;
/** "GBP" → "British pound (GBP, £)" */
export function currencyLabel(code: string): string {
  const c = code.toUpperCase();
  try {
    currencyNames ??= new Intl.DisplayNames("en-GB", { type: "currency" });
    const name = currencyNames.of(c) ?? c;
    const symbol = nf(`${c}|n0`, { style: "currency", currency: c, currencyDisplay: "narrowSymbol", maximumFractionDigits: 0 }).formatToParts(0).find((p) => p.type === "currency")?.value ?? c;
    return name === c ? c : `${name} (${symbol === c ? c : `${c}, ${symbol}`})`;
  } catch { return c; }
}
/** Money in words' place: "£1,200" (pence only when there are some, unless `decimals` says). `compact`: "£1.2M", with one figure after the point even for whole pounds, or £12,500 would read £13K. */
export function formatMoney(n: number, currency: string, display: "symbol" | "narrow" | "code" | "name" = "symbol", decimals?: number, compact?: boolean): string {
  if (compact && Math.abs(n) >= 1000) return nf(`${currency}|${display}|${decimals}|c`, { style: "currency", currency, currencyDisplay: display === "narrow" ? "narrowSymbol" : display, notation: "compact", minimumFractionDigits: 0, maximumFractionDigits: Math.max(1, decimals ?? 1) }).format(n).replace(/\u00a0/g, " ");
  const d = decimals ?? (Math.abs(n - Math.round(n)) < 0.005 ? 0 : 2);
  const v = nf(`${currency}|${display}|${d}`, { style: "currency", currency, currencyDisplay: display === "narrow" ? "narrowSymbol" : display, minimumFractionDigits: d, maximumFractionDigits: d }).format(n);
  const s = v.replace(/\u00a0/g, " ");
  return /[1-9]/.test(s) ? s : s.replace("-", "");                  // never "-£0"
}
export function formatNumber(n: number, o: { decimals?: number; percent?: boolean; grouping?: boolean; compact?: boolean } = {}): string {
  const g = o.grouping !== false, v = o.percent ? n * 100 : n;
  if (o.compact && Math.abs(v) >= 1000) return nf(`n|${o.decimals}|c`, { notation: "compact", minimumFractionDigits: 0, maximumFractionDigits: Math.max(1, o.decimals ?? 1) }).format(v) + (o.percent ? "%" : "");
  const min = o.decimals ?? 0, max = o.decimals ?? (o.percent || Math.abs(v) >= 1 ? 2 : 4);
  const s = nf(`n|${min}|${max}|${g}`, { minimumFractionDigits: min, maximumFractionDigits: max, useGrouping: g }).format(v);
  return (s === "-0" ? "0" : s) + (o.percent ? "%" : "");
}

const SCALE: Record<string, number> = { k: 1e3, thousand: 1e3, grand: 1e3, m: 1e6, mn: 1e6, mm: 1e6, mil: 1e6, million: 1e6, b: 1e9, bn: 1e9, billion: 1e9, tn: 1e12, trillion: 1e12 };
/** "£1,200.50", "1.2m", "(1,200)", "1.234,56 €", "20%" → the number, and whether it was a percentage. */
export function parseNumber(input: string): { n: number; percent: boolean } | null {
  let s = input.replace(/[\s\u00a0\u202f'’_]+/g, " ").trim().toLowerCase().replace(/[−–]/g, "-");
  if (!s) return null;
  let neg = false;
  const paren = /^\((.+)\)$/.exec(s);
  if (paren) { neg = true; s = paren[1].trim(); }
  // currency signs and codes at either end
  s = s.replace(/^([+-]?)\s*([a-z]{3})\s*(?=[-+(\d.$£€¥])/, (all, sign, c) => (CODES.has(c) ? sign : all)).replace(/^([+-]?)\s*[a-z]{0,3}[$£€¥₹₩₽₺₴₦₱฿₫₪]\s*/, "$1")
    .replace(/([a-z]{3})$/, (c) => (CODES.has(c) ? "" : c)).replace(/\s*(?:[$£€¥₹₩₽₺₴₦₱฿₫₪]|kr|zł|\/-)\s*$/, "").trim();
  if (/-$/.test(s) && !/^-/.test(s)) { neg = !neg; s = s.slice(0, -1).trim(); }          // "1,200-" in old accounts files
  const m = /^([+-]?)\s*([\d., ]*\d[.,]?)\s*(%|[a-z]+)?$/.exec(s);
  if (!m) return null;
  if (m[1] === "-") neg = !neg;
  let d = m[2].replace(/ /g, "").replace(/[.,]$/, "");
  const dot = d.lastIndexOf("."), com = d.lastIndexOf(",");
  if (dot >= 0 && com >= 0) d = dot > com ? d.replace(/,/g, "") : d.replace(/\./g, "").replace(",", ".");
  else if (com >= 0) d = /^\d{1,3}(,\d{3})+$/.test(d) || /^\d{1,3}(,\d{2})*,\d{3}$/.test(d) ? d.replace(/,/g, "") : d.split(",").length === 2 ? d.replace(",", ".") : "";
  else if (d.split(".").length > 2) d = /^\d{1,3}(\.\d{3})+$/.test(d) ? d.replace(/\./g, "") : "";
  let n = d === "" ? NaN : Number(d);
  const percent = m[3] === "%";
  if (m[3] && !percent) { const k = SCALE[m[3]]; if (!k) return null; n = Number((n * k).toPrecision(15)); }
  return Number.isFinite(n) ? { n: neg && n !== 0 ? -n : n, percent } : null;
}

// ---------- email, phone, web ----------
const HOST = /^(?=.{3,253}$)(?:[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9])?\.)+(?:[a-z][a-z0-9-]{0,61}[a-z0-9]|xn--[a-z0-9-]+)$/;
function hostOf(raw: string): string | null {
  let h = raw.toLowerCase().replace(/\.$/, "");
  // eslint-disable-next-line no-control-regex
  if (/[^\x00-\x7f]/.test(h)) { try { h = new URL(`http://${h}`).hostname; } catch { return null; } }
  return HOST.test(h) ? h : null;
}
/** "Jane Smith <Jane@Acme.com>" → { email: "jane@acme.com", name: "Jane Smith" } */
export function parseEmail(input: string): { email: string; name: string } | null {
  let s = tidy(input).replace(/^mailto:/i, "").replace(/\?.*$/, ""), name = "";
  const m = /^(.*?)[<([]\s*(?:mailto:)?([^<>()[\]\s]+@[^<>()[\]\s]+)\s*[>)\]]$/i.exec(s);
  if (m) { name = m[1].trim().replace(/^["']+|["']+$/g, ""); s = m[2]; }
  s = s.replace(/^["'<]+|["'>.,;]+$/g, "").toLowerCase();
  const at = s.lastIndexOf("@"), local = s.slice(0, at), host = at > 0 ? hostOf(s.slice(at + 1)) : null;
  if (!host || local.length > 64 || !/^[^\s@"(),:;<>[\]\\]+$/.test(local) || /^\.|\.$|\.\./.test(local)) return null;
  return { email: `${local}@${host}`, name };
}
const DIAL_LENGTHS = [4, 3, 2, 1];
const DIALS = new Set(COUNTRIES.map((c) => c.dial));
const dialOf = (digits: string): string | null => { for (const n of DIAL_LENGTHS) if (DIALS.has(digits.slice(0, n))) return digits.slice(0, n); return null; };
/** A phone number as "+447700900123". Without a country code it belongs to `country` (the UK unless told). */
export function parsePhone(input: string, country = "GB"): string | null {
  let s = tidy(input).replace(/^(?:(?:tel|telephone|phone|mobile|mob|cell|work|home|office|direct)\b\s*[:.]?|(?:t|m|p|d)\s*[:.])\s*/i, "").replace(/\s*(?:ext\.?|extension|x|#)\s*\d{1,6}$/i, "").replace(/;.*$/, "");
  if (/[a-z]/i.test(s) || !/\d/.test(s)) return null;
  if (/^\(?[2-9]\d{2}\)?[ .-]?\d{3}[-.]\d{4}$/.test(s)) s = `+1${s}`;     // written the American way: (415) 555-2671
  const intl = /^\s*[(]?\s*(?:\+|00)/.test(s);
  if (intl) s = s.replace(/\(\s*0\s*\)/g, "");                      // "+44 (0)20 …"
  let d = s.replace(/\D/g, "");
  const dial = byCode.get(country.toUpperCase())?.dial ?? "44";
  if (intl) {
    if (/^\s*[(]?\s*00/.test(s)) d = d.slice(2);
  } else if (d.startsWith("00") && d.length > 10) d = d.slice(2);
  else if (dial === "44") {
    if (d.startsWith("44") && d.length >= 11 && d.length <= 13) { /* the code without its plus */ }
    else if (d[0] === "0") d = `44${d.replace(/^0+/, "")}`;
    else if (/^[12378]\d{9}$/.test(d)) d = `44${d}`;                // a spreadsheet ate the leading 0
    else if (/^1[2-9]\d{9}$/.test(d)) { /* a US number with its 1 */ }
    else return null;
  } else if (dial.startsWith("1")) d = d.length === 10 ? `1${d}` : d;
  else if (d.startsWith(dial) && d.length - dial.length >= 7) { /* already has it */ }
  else d = dial + (dial === "39" ? d : d.replace(/^0/, ""));
  if (d.startsWith("440")) d = `44${d.slice(3)}`;
  if (!/^[1-9]\d{6,14}$/.test(d) || !dialOf(d)) return null;
  if (d.startsWith("44") && (d.length < 11 || d.length > 12 || (/^447/.test(d) && d.length !== 12))) return null;
  if (d[0] === "1" && !/^1[2-9]\d{2}[2-9]\d{6}$/.test(d)) return null;
  return `+${d}`;
}
/** how other countries' numbers are written: the digits in each group, for each length */
const SHAPES: Record<string, number[][]> = { 353: [[2, 3, 4], [1, 3, 4]], 31: [[2, 3, 4]], 32: [[3, 2, 2, 2], [1, 3, 2, 2]], 41: [[2, 3, 2, 2]], 45: [[2, 2, 2, 2]], 47: [[3, 2, 3]], 65: [[4, 4]], 852: [[4, 4]], 91: [[5, 5]], 971: [[2, 3, 4], [1, 3, 4]], 27: [[2, 3, 4]], 351: [[3, 3, 3]], 34: [[3, 3, 3]] };
/** "+447700900123" → "+44 7700 900123" */
export function formatPhone(e164: string): string {
  if (!/^\+\d{7,15}$/.test(e164)) return e164;
  const d = e164.slice(1), dial = dialOf(d)!;
  if (!dial) return e164;
  const code = dial[0] === "1" ? "1" : dial, r = d.slice(code.length);
  if (code === "1" && r.length === 10) return `+1 ${r.slice(0, 3)} ${r.slice(3, 6)} ${r.slice(6)}`;
  if (code === "44") {
    if (/^(2\d|11\d|1\d1)/.test(r) && r.length === 10) return r[0] === "2" ? `+44 ${r.slice(0, 2)} ${r.slice(2, 6)} ${r.slice(6)}` : `+44 ${r.slice(0, 3)} ${r.slice(3, 6)} ${r.slice(6)}`;
    return /^[38]/.test(r) ? `+44 ${r.slice(0, 3)} ${r.slice(3, 6)} ${r.slice(6)}` : `+44 ${r.slice(0, 4)} ${r.slice(4)}`;
  }
  if (code === "33" && r.length === 9) return `+33 ${r[0]} ${r.slice(1).replace(/(\d{2})(?=\d)/g, "$1 ")}`;
  const shape = SHAPES[code]?.find((x) => x.reduce((a, b) => a + b, 0) === r.length);
  if (shape) { let i = 0; return `+${code} ${shape.map((n) => r.slice(i, (i += n))).join(" ")}`; }
  const g: string[] = [];
  let rest = r;
  while (rest.length > 4) { g.push(rest.slice(0, 3)); rest = rest.slice(3); }
  if (rest) g.push(rest);
  return `+${code} ${g.join(" ")}`;
}
/** "https://www.Acme.co.uk/about", "jane@acme.co.uk" → "acme.co.uk" */
export function parseDomain(input: string): string | null {
  let s = tidy(input).toLowerCase();
  if (!s || s.includes(" ")) return null;
  s = s.replace(/^[a-z][a-z0-9+.-]*:(?:\/\/)?/, "").replace(/^\/\//, "");
  s = s.split(/[/?#]/)[0].replace(/^.*@/, "").replace(/:\d+$/, "").replace(/^www\d?\.(?=.+\.)/, "");
  return hostOf(s);
}
const SOCIAL: Record<string, string> = { twitter: "https://x.com/", instagram: "https://www.instagram.com/", facebook: "https://www.facebook.com/", linkedin: "https://www.linkedin.com/" };
const SITES: Record<string, RegExp> = { twitter: /^(?:twitter|x)\.com$/, instagram: /^instagram\.com$/, facebook: /^facebook\.com$/, linkedin: /^linkedin\.com$/ };
/** A web address with its https://; "@acme" becomes a profile link when the attribute is a social one. */
export function parseUrl(input: string, social?: string): string | null {
  let s = input.trim();
  const base = social ? SOCIAL[social] : undefined;
  if (base && social !== "linkedin" && /^@?[A-Za-z0-9_][A-Za-z0-9_.-]{0,49}$/.test(s) && (s[0] === "@" || !parseDomain(s))) return base + s.replace(/^@/, "");
  if (base && social === "linkedin" && /^\/?(?:in|company|school)\/[^/\s]+\/?$/.test(s)) return base + s.replace(/^\//, "");
  if (!s || /[\s<>"]/.test(s) || s.length > 2000) return null;
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(s);
  if (scheme && !/^https?$/i.test(scheme[1])) return null;
  if (!scheme) { if (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(s)) return null; s = `https://${s.replace(/^\/\//, "")}`; }
  const m = /^(https?):\/\/([^/?#]+)(.*)$/i.exec(s);
  if (!m || m[2].includes("@")) return null;
  const [, port] = /(:\d{1,5})$/.exec(m[2]) ?? ["", ""];
  const host = hostOf(m[2].slice(0, m[2].length - port.length));
  if (host && base && !port) {
    // a profile copied from the address bar or an app, without how it was shared ("?utm_source=share", "/about", "uk."). A plain one stays as it is.
    const path = m[3].replace(/[?#].*$/, "").replace(/\/+$/, ""), site = SITES[social!];
    const found = host.replace(/^(?:www|m|mobile|web|[a-z]{2,3}|[a-z]{2}-[a-z]{2})\.(?=[a-z]+\.com$)/, "");
    const profile = !site?.test(found) ? null : social === "linkedin" ? /^\/(?:in|company|school|showcase)\/[^/]+/.exec(path)?.[0] : path !== "/profile.php" && /^\/[\w.-]+$/.test(path) ? path : null;
    if (profile) return `https://${host === found ? found : `${found === "x.com" ? "" : "www."}${found}`}${profile}`;
  }
  return host ? `${m[1].toLowerCase()}://${host}${port}${m[3] === "/" ? "" : m[3]}` : null;
}

// ---------- options ----------
/** The option a title or id means: exact id, then the title in any case, spacing or accents. Live options win over archived ones. */
export function findOption(attr: Pick<Attribute, "config">, raw: string): AttrOption | null {
  const opts = attr.config.options ?? [], t = raw.trim();
  const byId = opts.find((o) => o.id === t);
  if (byId) return byId;
  const k = loose(t);
  return k ? opts.find((o) => !o.archived && loose(o.title) === k) ?? opts.find((o) => loose(o.title) === k) ?? null : null;
}
/** Splits a cell holding several values. Separators: new line, ";", "|", then "," (a title with a comma in it stays whole). */
export function splitMulti(attr: Pick<Attribute, "type" | "config">, raw: string): string[] {
  const clean = (a: string[]) => a.map((s) => s.trim()).filter(Boolean);
  const option = attr.type === "select" || attr.type === "status";
  if (option && findOption(attr, raw)) return [raw.trim()];
  const strong = clean(raw.split(/[\n\r;|]+/));
  if (attr.type === "email") return strong.flatMap((s) => clean(s.split(/,(?=[^<>"]*(?:<|@))/))).flatMap((s) => (/[<>]/.test(s) ? [s] : clean(s.split(/[,\s]+/))));
  if (attr.type === "domain") return strong.flatMap((s) => clean(s.split(/[,\s]+/)));
  if (attr.type === "phone") return strong.flatMap((s) => clean(s.split(/,|\s\/\s|\s+(?:or|and)\s+/i)));
  return strong.flatMap((s) => {
    if (!s.includes(",") || (option && findOption(attr, s))) return [s];
    const bits = clean(s.split(","));
    if (!option) return bits;
    const out: string[] = [];
    for (let i = 0; i < bits.length;) {              // the longest run of pieces that is a title
      let n = bits.length - i;
      while (n > 1 && !findOption(attr, bits.slice(i, i + n).join(", "))) n--;
      out.push(bits.slice(i, i + n).join(", ")); i += n;
    }
    return out;
  });
}

// ---------- normalise ----------
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const YES = new Set(["yes", "y", "true", "t", "1", "on", "x", "✓", "✔", "☑", "checked", "ticked", "done"]);
const NO = new Set(["no", "n", "false", "f", "0", "off", "✗", "✘", "☐", "unchecked", "unticked"]);
const ok = <T>(value: T): Normalized<T> => ({ ok: true, value });
const no = (error: string): Normalized<never> => ({ ok: false, error });
const quote = (s: string) => `“${s.length > 40 ? `${s.slice(0, 39)}…` : s}”`;
/** twelve decimal places, as the database keeps them */
const round12 = (n: number) => (Number.isInteger(n) ? n : Number(n.toFixed(12)));
/** "1.2E+06", as spreadsheets write long numbers */
const exponent = (s: string): { n: number; percent: boolean } | null => (/^\s*[+-]?\d(?:\.\d+)?e[+-]?\d{1,2}\s*$/i.test(s) ? { n: Number(s), percent: false } : null);

function one(attr: Attribute, raw: unknown, ctx: NormalizeCtx): Normalized<string> {
  const s = text(raw).trim();
  switch (attr.type) {
    case "email": { const e = parseEmail(s); return e ? ok(e.email) : no(`${quote(s)} isn’t an email address.`); }
    case "phone": { const p = parsePhone(s, ctx.country); return p ? ok(p) : no(`${quote(s)} isn’t a phone number. Outside the UK, start with the country code, like +1.`); }
    case "domain": { const d = parseDomain(s); return d ? ok(d) : no(`${quote(s)} isn’t a website address, like acme.com.`); }
    case "select": case "status": {
      const o = findOption(attr, s);
      if (!o) return no(`${quote(s)} isn’t one of the options for ${attr.title}.`);
      return o.archived && o.id !== s ? no(`${quote(o.title)} is archived. Restore it in settings to use it.`) : ok(o.id);
    }
    case "user": {
      if (s === "$me" || s.toLowerCase() === "me") return ctx.me ? ok(ctx.me) : no("There’s nobody signed in to stand for “me”.");
      if (ctx.memberName?.(s) !== undefined) return ok(s);
      if (ctx.members) {
        const people = [...ctx.members], k = loose(s), mail = parseEmail(s)?.email;
        const hit = people.find((m) => m.id === s) ?? people.find((m) => mail && m.email.toLowerCase() === mail) ?? people.find((m) => loose(m.name) === k);
        if (hit) return ok(hit.id);
        const first = people.filter((m) => loose(m.name).split(" ")[0] === k);
        if (first.length === 1) return ok(first[0].id);
        if (first.length > 1) return no(`More than one teammate is called ${quote(s)}. Use their full name.`);
      } else if (!ctx.memberName || UUID.test(s)) return ok(s);
      return UUID.test(s) && !ctx.members ? ok(s) : no(`Nobody in this workspace matches ${quote(s)}.`);
    }
    case "record": {
      if (ctx.record?.(s)) return ok(s);
      const found = ctx.findRecord?.(s, attr.config.objects ?? []);
      if (found) return ok(found);
      return UUID.test(s) || (!ctx.findRecord && !ctx.record && !/\s/.test(s)) ? ok(s) : no(`There’s no record called ${quote(s)}.`);
    }
  }
  return ok(s);
}

/**
 * Anything (typed text, a CSV cell, a pasted value, an already stored value) → the canonical stored value, or a
 * sentence saying what's wrong. "", "-" and "n/a" in a file mean empty only for "": nothing else is guessed away.
 * A stored value always comes back unchanged. A percentage is stored as a fraction (20% is 0.2); typed into a
 * percent attribute, "20", "20%" and "0.2" all mean 20%, as in a spreadsheet.
 */
export function normalizeValue(attr: Attribute, raw: unknown, ctx: NormalizeCtx = {}): Normalized<Value | null> {
  if (isEmpty(raw)) return ok(null);
  const now = ctx.now ?? new Date(), tz = ctx.tz ?? "Europe/London";
  switch (attr.type) {
    case "text": {
      const s = (Array.isArray(raw) ? raw.map(text).join(", ") : text(raw)).replace(/\r\n?/g, "\n").trim();
      if (s.length > 50_000) return no(`${attr.title} is too long. Keep it under 50,000 characters.`);
      return s ? ok(s) : no(`${attr.title} takes text.`);
    }
    case "number": case "currency": {
      const big = (n: number) => (Math.abs(n) < 1e15 ? ok(round12(n)) : no(`${attr.title} is too large a number.`));
      if (typeof raw === "number") return Number.isFinite(raw) ? big(raw) : no(`${attr.title} takes a number.`);
      const p = typeof raw === "string" ? parseNumber(raw) ?? exponent(raw) : null;
      if (!p) return no(`${quote(text(raw))} isn’t ${attr.type === "currency" ? "an amount" : "a number"}.`);
      return big(attr.type === "number" && attr.config.percent && (p.percent || Math.abs(p.n) >= 1) ? p.n / 100 : p.n);
    }
    case "rating": {
      const s = text(raw).trim(), stars = /^[★⭐☆]+️?$/u.test(s) ? [...s].filter((c) => c === "★" || c === "⭐").length : null;
      const m = /^(\d(?:\.0+)?)\s*(?:\/\s*5|stars?|out of 5)?$/i.exec(s), n = stars ?? (m ? Number(m[1]) : NaN);
      if (n === 0) return ok(null);
      return n >= 1 && n <= 5 ? ok(n) : no("A rating is a whole number from 1 to 5.");
    }
    case "checkbox": {
      if (typeof raw === "boolean") return ok(raw);
      const s = fold(text(raw).trim());
      return YES.has(s) ? ok(true) : NO.has(s) ? ok(false) : no(`${quote(text(raw))} isn’t yes or no.`);
    }
    case "date": case "timestamp": {
      const date = attr.type === "date";
      let s = text(raw).trim(), at: string | undefined, day: string | undefined;
      if (raw instanceof Date) s = raw.getTime() === raw.getTime() ? raw.toISOString() : "";
      const n = /^\d{5}(?:\.\d+)?$/.test(s) ? Number(s) : typeof raw === "number" ? raw : NaN;
      if (n >= 10_000 && n < 100_000) {                              // a spreadsheet's day number
        day = addDays("1899-12-30", Math.floor(n));
        const mins = Math.round((n % 1) * 1440);
        if (mins && mins < 1440) at = zonedTime(day, `${Math.floor(mins / 60)}:${mins % 60}`, tz).toISOString();
      } else if (n >= 1e8) at = new Date(n < 1e11 ? n * 1000 : n).toISOString();
      else { const w = validDay(s) ? { date: s } : readWhen(s, now, tz); at = w && "at" in w ? w.at : undefined; day = w?.date; }
      if (date && (day || at)) return ok(day ?? localDay(at!, tz));
      if (at) return ok(at);
      if (day) return ok(zonedTime(day, "00:00", tz).toISOString());
      return no(`${quote(s || "That")} isn’t a date. Try 3 Apr 2026 or 03/04/2026.`);
    }
    case "name": {
      if (typeof raw === "object" && !Array.isArray(raw)) {
        const o = raw as Partial<NameValue>, first = tidy(text(o.first)), last = tidy(text(o.last)), full = tidy(text(o.full)) || `${first} ${last}`.trim();
        return ok(!full ? null : first || last ? { first, last, full } : personName(full));
      }
      const v = personName(text(raw));
      return v.full ? ok(v) : no(`${attr.title} takes a name.`);
    }
    case "location": {
      if (typeof raw === "object" && !Array.isArray(raw)) {
        const o: LocationValue = {};
        for (const k of PLACE_KEYS) { const s = tidy(text((raw as Record<string, unknown>)[k])); if (s) o[k] = s; }
        if (o.country) { const c = countryCode(o.country); if (!c) return no(`${quote(o.country)} isn’t a country Kanbo knows.`); o.country = c; }
        return ok(isEmpty(o) ? null : o);
      }
      const v = parseLocation(text(raw));
      return v ? ok(v) : no(`${attr.title} takes a place.`);
    }
    case "url": {
      const s = text(raw).trim(), u = parseUrl(s, attr.config.enrich ?? undefined);
      return u ? ok(u) : no(`${quote(s)} isn’t a web address.`);
    }
    case "select": case "status": case "user": case "record": case "email": case "phone": case "domain": {
      const multi = attr.multi && attr.type !== "status", whole = attr.type === "record" && typeof raw === "string" && !!(ctx.record?.(raw) || ctx.findRecord?.(raw.trim(), attr.config.objects ?? []));   // "Acme, Inc" is one company
      const items = Array.isArray(raw) ? raw : !whole && (multi || attr.type === "email") ? splitMulti(attr, text(raw)) : [raw];
      const out: string[] = [];
      for (const r of items) {
        if (isEmpty(r)) continue;
        const v = one(attr, r, ctx);
        if (!v.ok) return v;
        if (!out.includes(v.value)) out.push(v.value);
      }
      if (!out.length) return ok(null);
      if (!multi && out.length > 1) return no(`${attr.title} takes one ${WHAT[attr.type] ?? "value"}, and this has ${out.length}.`);
      return ok(multi || attr.type === "record" ? out : out[0]);
    }
    default: return no(`${attr.title} is worked out by Kanbo, so it can’t be edited.`);
  }
}
const WHAT: Record<string, string> = { select: "option", status: "stage", user: "teammate", record: "record", email: "email address", phone: "phone number", domain: "website" };

// ---------- words ----------
const list = (v: Value): string[] => (Array.isArray(v) ? v : typeof v === "string" ? [v] : []);
/** How a value reads: "£1,200", "3 Apr 2026", "Lead", "Ana Silva, Tom Reed". "" for empty. For screens, exports and tokens. */
export function formatValue(attr: Attribute, v: Value | null | undefined, ctx: NormalizeCtx = {}): string {
  if (isEmpty(v) || v === null || v === undefined) return "";
  const c: AttrConfig & ColumnFormat = attr.config, tz = ctx.tz ?? "Europe/London";
  switch (attr.type === "formula" ? c.output ?? (typeof v === "number" ? "number" : typeof v === "boolean" ? "checkbox" : "text") : attr.type) {
    case "number": return typeof v === "number" ? formatNumber(v, c) : String(v);
    case "currency": return typeof v === "number" ? formatMoney(v, c.currency ?? ctx.currency ?? "GBP", c.display, c.decimals, c.compact) : String(v);
    case "checkbox": return v ? "Yes" : "No";
    case "date": return typeof v !== "string" ? "" : !isDay(v.slice(0, 10)) ? v : c.relative && ctx.now ? cap(ago(v.slice(0, 10), ctx.now, tz)) : dayIn(v.slice(0, 10), c.date);
    case "timestamp": case "interaction": return typeof v !== "string" ? "" : isDay(v) ? dayIn(v, c.date) : c.relative && ctx.now ? cap(ago(v, ctx.now, tz)) : c.date ? formatDateTime(v, tz).replace(/^[^,]+(?=,|$)/, () => dayIn(localDay(v, tz), c.date)) : formatDateTime(v, tz);
    case "select": case "status": return list(v).map((id) => c.options?.find((o) => o.id === id)?.title).filter(Boolean).join(", ");
    case "name": return typeof v === "object" && !Array.isArray(v) ? (v as NameValue).full || `${(v as NameValue).first ?? ""} ${(v as NameValue).last ?? ""}`.trim() : String(v);
    case "location": return typeof v === "object" && !Array.isArray(v) ? formatLocation(v as LocationValue) : String(v);
    case "phone": return list(v).map(formatPhone).join(", ");
    case "url": return list(v).map((u) => u.replace(/^https?:\/\/(?:www\.)?/i, "").replace(/\/$/, "")).join(", ");
    case "user": return list(v).map((id) => ctx.memberName?.(id) ?? "Former member").join(", ");
    case "record": {
      const ids = list(v), names = ids.map((id) => ctx.record?.(id)).filter((r) => !!r).map((r) => r!.name || "Unnamed");
      return names.length === ids.length ? names.join(", ") : names.length ? `${names.join(", ")} +${ids.length - names.length}` : `${ids.length} record${ids.length === 1 ? "" : "s"}`;
    }
    case "strength": return typeof v === "number" ? STRENGTH_LABELS[Math.max(0, Math.min(5, Math.round(v)))] : ctx.memberName?.(String(v)) ?? "Former member";
  }
  return Array.isArray(v) ? v.join(", ") : typeof v === "object" ? "" : String(v);
}
/** A day the way a view asks for: "3 Apr 2026", short "03/04/2026", long "3 April 2026", iso "2026-04-03". */
function dayIn(day: IsoDate, style: ColumnFormat["date"]): string {
  const [y, m, d] = day.split("-");
  switch (style) {
    case "iso": return day;
    case "short": return `${d}/${m}/${y}`;
    case "long": return `${Number(d)} ${MONTHS[Number(m) - 1]} ${y}`;
  }
  return formatDay(day);
}
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** An attribute as one view shows it: the view's own number and date style over the attribute's. It only changes how a
 *  value reads (never the value, an export or an edit), and leaves alone the types a style says nothing about. */
export function withFormat(attr: Attribute, format: ColumnFormat | null | undefined): Attribute {
  if (!format) return attr;
  const type = attr.type === "formula" ? attr.config.output : attr.type;
  const keys: (keyof ColumnFormat)[] = type === "number" ? ["decimals", "percent", "grouping", "compact"] : type === "currency" ? ["decimals", "display", "compact"] : type === "date" || type === "timestamp" || type === "interaction" ? ["relative", "date"] : [];
  const over = Object.fromEntries(keys.filter((k) => format[k] !== undefined).map((k) => [k, format[k]]));
  return Object.keys(over).length ? { ...attr, config: { ...attr.config, ...over } } : attr;
}
const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

// ---------- order ----------
/** One value's place in the order, as a number or a string that sorts with `<`. Null for empty. */
export function sortKey(attr: Attribute, v: Value | null | undefined, ctx: NormalizeCtx = {}): number | string | null {
  if (attr.type === "checkbox" || (attr.type === "formula" && attr.config.output === "checkbox")) return v ? 1 : 0;
  if (v === null || v === undefined || isEmpty(v)) return null;
  switch (attr.type) {
    case "select": case "status": {
      const opts = attr.config.options ?? [];
      let best = Infinity;
      for (const id of list(v)) { const i = opts.findIndex((o) => o.id === id); if (i >= 0 && i < best) best = i; }
      return best === Infinity ? null : best;
    }
    case "name": { const n = v as NameValue; return sortText(n.first || n.last ? `${n.first ?? ""} ${n.last ?? ""}` : n.full ?? ""); }
    case "location": { const l = v as LocationValue; return sortText([l.city ?? l.region ?? l.line1, l.region, countryName(l.country)].filter(Boolean).join(" ")); }
    case "user": { const n = ctx.memberName?.(list(v)[0]); return n === undefined ? "\uffff" : sortText(n); }
    case "record": { for (const id of list(v)) { const r = ctx.record?.(id); if (r) return sortText(r.name); } return "\uffff"; }
    case "strength": return typeof v === "number" ? v : sortText(ctx.memberName?.(String(v)) ?? "\uffff");
    case "timestamp": case "interaction": { const t = Date.parse(String(v)); return t === t ? t : null; }
    case "date": return String(v);
  }
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (attr.type === "formula" && (attr.config.output === "timestamp" || attr.config.output === "date")) return String(v);
  return sortText(typeof v === "string" ? v : Array.isArray(v) ? v[0] : "");
}
/** Ascending order of two values; empties come last. (sortRows keeps them last when descending too.) */
export function compareValues(attr: Attribute, a: Value | null | undefined, b: Value | null | undefined, ctx?: NormalizeCtx): number {
  const x = sortKey(attr, a, ctx), y = sortKey(attr, b, ctx);
  if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
  return x < y ? -1 : x > y ? 1 : 0;
}
/** The person or record ids a value points at. */
export const idsIn = (v: Value | null | undefined): Id[] => (v === null || v === undefined ? [] : list(v));
