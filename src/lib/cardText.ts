/* ============================================================
   KANBO — what's what on a business card. The phone reads the words
   (app/: Cards.swift, Cards.java) and hands over lines with their
   places; this says which is the name, the job, the company. The same
   for both phones, worked out here, and nothing is asked of anybody.

   A wrong answer is worse than none: somebody who trusts it saves it.
   So what isn't sure stays empty, and its line comes back in `rest`,
   for the person to copy.
   ============================================================ */
import { isPublicDomain, isRoleAddress, registrable } from "../../supabase/functions/_shared/crm/sync";
import { COUNTRIES, countryCode, fold, parseDomain, parseEmail, parsePhone } from "../../supabase/functions/_shared/crm/values";

/** One line of print, and where it is on the picture (from its top left). */
export interface CardLine { text: string; x: number; y: number; w: number; h: number }
export interface Card {
  name: string; job: string; company: string; email: string;
  /** every number but a fax, as "+447700900123": mobiles first */ phones: string[];
  website: string; address: string; /** whose addresses and numbers these are ("GB"), when the card tells */ country: string | null;
  /** what couldn't be placed, as it's printed */ rest: string[];
}

/* ---------------- words that tell ---------------- */
const words = (s: string): Set<string> => new Set(s.trim().split(/\s+/));
const FAX = words("f fax telefax faks fx telecopie telec belgegecer"), MOBILE = words("m mob mobile mobil mobiltelefon cell cellphone cellular handy c port portable movil mov gsm cep kom komorka tel.kom cellulare cell. natel");
const LAND = words("t tel telefon telephone telefono phone ph p office direct direkt d dd ddi buro zentrale switchboard main work o bureau fixe fijo oficina is durchwahl telef tlf fon");
const OTHER_LABEL = words("e email mail e-mail courriel correo eposta e-posta w web website www internet site url http https a add address adresse adres direccion skype linkedin");
const isLabel = (w: string): boolean => FAX.has(w) || MOBILE.has(w) || LAND.has(w) || OTHER_LABEL.has(w);
/** lines about the firm's papers: numbers that are no telephone, names that are nobody's */
const PAPERS = /\b(vat|authorised|authorized|regulated|ust|ust-?id\S*|steuer-?(?:nr|nummer|id)\S*|hrb|hra|reg(?:istered|istration|\.)|company (?:no|number)|nip|regon|krs|siret|siren|tva|nif|cif|iban|bic|swift|vergi|mersis|p\.? ?iva|licen[cs]e|lic\.?|npi|abn|acn)\b/i;

const LEGAL = /(?:^|[\s,])(ltd|limited|llp|llc|l\.l\.c|inc|incorporated|corp|corporation|plc|p\.l\.c|gmbh|ggmbh|mbh|ag|kg|ohg|ug|gbr|e\.? ?k|e\.? ?v|se|sarl|s\.a\.r\.l|sas|s\.a\.s|sasu|eurl|sa|s\.a|sl|s\.l|slu|s\.l\.u|b\.? ?v|n\.? ?v|sp\. ?z ?o\. ?o|sp\. ?k|sp\. ?j|a\.? ?ş|ltd\. şti|şti|srl|s\.r\.l|spa|s\.p\.a|pty|lda|ltda|oy|oyj|ab|aps|s\.r\.o|d\.o\.o|kft|pbc|& co|und co)\.?(?=$|[\s,.])/iu;
/** (two letters that are also a name's, or a word: only when they're written as a firm writes them) */
const legal = (s: string): boolean => { const m = LEGAL.exec(s); return !!m && (m[1].replace(/\W/g, "").length > 2 || /[.&]/.test(m[1]) || m[1] === m[1].toUpperCase()) && s.length > m[0].length; };
/** "Harbour & Vale Ltd" → "Harbour & Vale" */
export const plainFirm = (s: string): string => (legal(s) ? s.replace(LEGAL, " ").replace(/[\s,.]+$/, "").trim() : s);
const FIRM = words("studio studios works group partners consulting architects solutions services bank hotel clinic school university college institute foundation trust agency associates holding holdings industries systems media print press gallery museum society collective company co practice bakery brewery logistics legal properties estates interiors ventures capital labs lab software technologies technology energy motors pharma health kanzlei werkstatt verlag buro atelier cabinet agence societe despacho estudio grupo bufete kancelaria biuro pracownia grup mimarlik insaat design events catering travel tours garden gardens homes construction engineering surveyors opticians theatre records coffee roasters wines foods farm farms flowers florist bikes cycles books bookshop cakes ceramics furniture kitchens tiles tools toys cafe restaurant bistro bar salon barbers hair beauty fitness yoga dental fish chips pizza kitchen market stores supplies equipment finance insurance recruitment accountants dentists vets advisers advisors nursery pottery pictures films productions records publishing glass taxis cars garage cleaning removals ceramica joinery plumbing roofing heating electrical");
const JOBS = words(`manager director head chief officer ceo cto cfo coo cmo cio founder co-founder cofounder owner partner president vice-president vp svp evp engineer developer designer consultant advisor adviser analyst architect assistant associate lead specialist coordinator
executive buyer accountant lawyer solicitor barrister attorney editor producer photographer teacher professor lecturer doctor surgeon dentist nurse realtor agent broker technician supervisor administrator secretary recruiter chef baker curator researcher scientist representative controller planner
strategist copywriter journalist electrician plumber builder gardener trainer coach therapist surveyor optician vet translator interpreter principal chairman chairwoman chair treasurer merchandiser florist joiner carpenter mechanic driver pilot illustrator stylist artist musician writer author receptionist barista bartender waiter waitress clerk guide pharmacist physiotherapist psychologist osteopath midwife tutor librarian archivist conductor composer jeweller potter blacksmith welder roofer decorator tiler glazier locksmith farmer brewer butcher sommelier caterer programmer negotiator valuer conveyancer paralegal notary bookkeeper auditor actuary underwriter trader investor economist ecologist landscaper concierge housekeeper instructor masseuse beautician barber hairdresser headteacher governor trustee minister vicar sales marketing finance operations procurement counsel md gp
geschaftsfuhrer geschaftsfuhrerin geschaftsfuhrung leiter leiterin vertriebsleiter vertriebsleiterin projektleiter projektleiterin projektleitung abteilungsleiter abteilungsleiterin marketingleiter marketingleiterin vertrieb einkauf einkaufer einkauferin berater beraterin ingenieur ingenieurin entwickler entwicklerin inhaber inhaberin prokurist prokuristin assistentin architektin rechtsanwalt rechtsanwaltin steuerberater steuerberaterin referent referentin vorstand vorstandin kaufmann kauffrau meister meisterin fotograf fotografin grafikerin grafiker
directeur directrice responsable gerant gerante president presidente ingenieure conseiller conseillere dentiste chirurgien medecin notaire infirmier infirmiere pharmacien pharmacienne veterinaire illustratrice traductrice redactrice graphiste commercial commerciale avocat avocate architecte assistante fondateur fondatrice associe associee charge chargee consultante photographe
directora gerente jefe jefa ingeniero ingeniera abogado abogada arquitecto arquitecta socio socia fundador fundadora asesor asesora comercial consejero consejera disenador disenadora
kierownik kierowniczka dyrektor prezes specjalista specjalistka inzynier wlasciciel wlascicielka ksiegowa adwokat radca przedstawiciel projektant projektantka
mudur muduru yonetici yoneticisi muhendis muhendisi uzman uzmani kurucu kurucusu satis danisman danismani avukat mimar
gestor gestora diretor diretora advogado advogada engenheiro engenheira fellow investigator dealer buyer registrar dean provost direttore direttrice titolare responsabile ingegnere avvocato amministratore amministratrice architetto`);
const HEADINGS = /^(?:contact|contact us|head ?office|main office|visiting card|business card|opening hours|open daily|follow us|find us|scan me|our services|thank you|by appointment(?: only)?)$/i;

const STREET = /(?:\b(?:street|st|road|rd|avenue|ave|lane|ln|way|drive|dr|close|square|sq|court|ct|crescent|terrace|place|pl|row|hill|park|wharf|quay|boulevard|blvd|parade|mews|walk|yard|broadway|highway|hwy|embankment|gate|dock|docks|rue|av|bd|quai|chemin|impasse|cours|calle|avda|avenida|paseo|plaza|pza|ronda|carrer|via|viale|piazza|corso|ul|al|os|cad|caddesi|sok|sokak|sokağı|mah|mahallesi|bulvarı|blv)\b\.?|\bc\/|(?:straße|strasse|str\.?|weg|platz|allee|gasse|ring|damm|ufer|markt|laan|straat|gracht)(?=[\s,]|$))/iu;
const PART_OF_ONE = /^(?:unit|suite|ste|floor|level|apt|apartment|room|studio|\d+(?:st|nd|rd|th) floor|postfach|p\.? ?o\.? ?box|kat|etage|piso|building|block|bp)\b.*\d|^(?:ground|first|second|third|fourth|fifth|top) floor$/i;
const BUILDING = /\b(?:house|building|mill|centre|center|court|park|works|exchange|tower|business park|industrial estate|trading estate|arcade|plaza|campus)$/i;
const POST: [RegExp, string | null][] = [
  [/\b(?:GIR ?0AA|[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2})\b/, "GB"], [/\b[A-Z]{2}\.?,? \d{5}(?:-\d{4})?\b/, "US"], [/\b\d{2}-\d{3}\s+\p{Lu}/u, "PL"], [/\b(?:NSW|VIC|QLD|SA|WA|TAS|ACT|NT) \d{4}\b/, "AU"], [/\b[A-Z]\d[A-Z] ?\d[A-Z]\d\b/, "CA"], [/\b[AC-FHKNPRTV-Y]\d[\dW] [A-Z\d]{4}\b/, "IE"], [/\b\d{4} ?[A-Z]{2}\s+\p{Lu}/u, "NL"],
  [/(?:^|[\s,])(?:[A-Z]{1,2}-)?\d{5}\s+\p{Lu}/u, null], [/\p{L}[\s,]+\d{5}$/u, null], [/(?:^|, ?)(?:[A-Z]{1,2}-)?\d{4}\s+\p{Lu}\p{L}/u, null],
];
/** what people call their own country, where that isn't its English name */
const OWN_NAME: Record<string, string> = { deutschland: "DE", osterreich: "AT", schweiz: "CH", suisse: "CH", svizzera: "CH", espana: "ES", italia: "IT", polska: "PL", turkiye: "TR", nederland: "NL", belgique: "BE", belgie: "BE", eire: "IE", "great britain": "GB", england: "GB", scotland: "GB", wales: "GB", "northern ireland": "GB", uk: "GB", "u.k.": "GB", usa: "US", "u.s.a.": "US" };
const countryOf = (s: string): string | null => { const f = fold(s).replace(/^[\s,]+|[\s,.]+$/g, ""); return OWN_NAME[f] ?? (f.length > 3 ? countryCode(s.trim()) : null); };
/** a firm's letters, a word for street, or the end of an address on the web, and where that is */
const AT_HOME: [RegExp, string][] = [
  [/\bg?mbh\b|stra(?:ß|ss)e\b|\bstr\. ?\d|(?:weg|platz|allee|gasse) \d|\binhaber/i, "DE"], [/\bsarl\b|\bsas\b|\brue\b|\bcedex\b|(?:^|\D)0[1-9](?:[ .]\d\d){4}(?!\d)/i, "FR"], [/\bs\.? ?l\.?(?: ?u\.?)?$|\bcalle\b|\bc\/|\bavda\b|\bpaseo de|\babogad|\bplaza de\b|\bm(?:ó|o)vil\b/i, "ES"], [/sp\. ?z ?o\. ?o|\bul\. /i, "PL"],
  [/a\.? ?ş\.?$|\bcad(?:\.|desi)|\bsok(?:\.|ak)|\bmah(?:\.|allesi)|ltd\. şti/iu, "TR"], [/\bs\.? ?r\.? ?l\.?$|\bs\.p\.a\b|\bpiazza\b|\b(?:via|corso|viale) \p{L}.*\d|\bstudio legale\b/iu, "IT"], [/straat\b|gracht\b/i, "NL"], [/\bltd\b|\bllp\b|\bplc\b/i, "GB"], [/\bllc\b|\binc\b/i, "US"], [/\btelefon\b\D*0\d/i, "DE"],
];
const ENDINGS = words("com net org io co biz info app dev ai me eu studio agency design tech online shop store london berlin paris nyc example uk de fr es it nl be ch at pl tr ie us ca au nz se no dk fi pt cz ro hu gr lu is lt lv ee sk si hr in za sg hk ae jp br mx");
const SOCIAL = /(?:^|\.)(?:linkedin|facebook|instagram|twitter|x|xing|youtube|tiktok|pinterest|behance|github|threads|wa|t)\.(?:com|me|net)$/;

/* ---------------- a name, and the letters round it ---------------- */
const BEFORE = words("dr prof professor mr mrs ms miss mx sir dame lord lady rev cllr councillor capt captain major sgt pastor herr frau m mme mlle sr sra d dna dipl ing dipl.-ing dipl.-kfm dipl.-des mag mgr inz lic arq av avv dott dott.ssa don dona med rer nat jur phil h.c fh");
const AFTER = words("mba phd md msc bsc ba ma mphil llb llm cpa cfa acca aca cma pmp esq riba frsa mrics frics mcips mcipd obe mbe cbe kc qc jr sr ii iii iv aia pe rn dds dvm frcs meng beng ceng fca mag bed dip msci m.a b.a m.sc b.sc ph.d m.d b.eng m.eng ll.m j.d jd");
const LITTLE = words("van von vom zu zur der den de del della di da dos do du des la le las los el al bin ibn ter ten af av y i e of");
const bare = (w: string): string => fold(w).replace(/[.,()]+$/g, "").replace(/^[(]+/, "");
interface Name { text: string; /** as it's compared */ words: string[]; /** Dr, Prof */ titled: boolean; /** letters after it, or a Mr before it, were left off */ cut: boolean }

/** "ADA O'NEILL" → "Ada O'Neill". `tr`: Turkish has its own small I. */
function small(s: string, tr: boolean): string {
  const low = (x: string) => (tr ? x.toLocaleLowerCase("tr") : x.toLowerCase()), up = (x: string) => (tr ? x.toLocaleUpperCase("tr") : x.toUpperCase());
  return s.split(" ").map((w, i) => {
    if (i && LITTLE.has(fold(w))) return low(w);
    return low(w).replace(/(^|[-'.])(\p{L})/gu, (_, a: string, b: string) => a + up(b)).replace(/^Mc(\p{L})/u, (_, b: string) => `Mc${up(b)}`);
  }).join(" ");
}
const shouted = (s: string): boolean => /\p{L}{2}/u.test(s) && s === s.toLocaleUpperCase() && s !== s.toLocaleLowerCase();

/** Two to four words that could be somebody's name; null when they can't be. `loose`: also all in small letters, as some cards are set. */
function asName(raw: string, tr: boolean, loose = false): Name | null {
  if (/[\d@&/:;!?%*+=_"“”]/.test(raw) || raw.length > 60) return null;
  let t = raw.replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim(), titled = false, cut = t !== raw.trim();
  const tail = t.split(",").map((p) => p.trim()).filter(Boolean);
  if (tail.length > 1) {
    if (tail.slice(1).every((p) => p.split(" ").every((w) => AFTER.has(bare(w))))) { t = tail[0]; cut = true; }
    else if (tail.length === 2 && tail.every((p) => p.split(" ").length <= 2)) t = `${tail[1]} ${tail[0]}`;   // "Park, Ada"
    else return null;
  }
  let ws = t.split(" ");
  const front: string[] = [];
  while (ws.length > 1 && (BEFORE.has(bare(ws[0])) || BEFORE.has(bare(ws[0]).split(".-")[0])) && (/\.$/.test(ws[0]) || bare(ws[0]).length > 1)) front.push(ws.shift()!);
  while (ws.length > 2 && AFTER.has(bare(ws[ws.length - 1])) && ws[ws.length - 1].length > 1) { ws.pop(); cut = true; }
  // (BVSc, MRCVS: letters nobody can say are no family name)
  while (ws.length > 2 && !/[aeiouy]/i.test(fold(ws[ws.length - 1])) && /\p{Lu}.*\p{Lu}/u.test(ws[ws.length - 1]) && !shouted(ws[0])) { ws.pop(); cut = true; }
  const kept = front.filter((w) => /^(dr|prof|professor)$/.test(bare(w)));
  titled = front.length > 0; if (kept.length < front.length) cut = true;
  if (ws.some((w) => /^(?:y|i|e|et|of)$/.test(w))) return null;   // ("Lucía y Mateo" are two)
  const real = ws.filter((w) => !LITTLE.has(fold(w)));
  if (real.length < 2 || real.length > 4 || ws.length > 6) return null;
  const caps = shouted(ws.join(" "));
  for (const [i, w] of ws.entries()) {
    if (i && LITTLE.has(w)) continue;
    if (!(loose ? /^\p{L}[\p{L}'.-]*$/u : /^\p{Lu}[\p{L}'.-]*$/u).test(w)) return null;
    if (/^\p{L}\.?$/u.test(w) && (i === ws.length - 1 || real.length < 3) ) return null;
    if (!/^\p{L}\.?$/u.test(w) && w.replace(/[^\p{L}]/gu, "").length < 2) return null;
  }
  if (ws.some((w) => FIRM.has(fold(w)) || JOBS.has(fold(w)) || fold(w) === "the" || fold(w) === "and" || fold(w) === "und")) return null;
  // "PARK Ada", as it's written in France: the one in capitals is the family's
  if (!caps && ws.length === 2 && shouted(ws[0]) && !shouted(ws[1]) && ws[0].length > 2) ws = [ws[1], ws[0]];
  const nice = ws.map((w, i) => (i && LITTLE.has(w) ? w : caps || (w.length > 2 && shouted(w)) || (loose && w === w.toLowerCase()) ? small(w, tr).replace(/^./u, (c) => (i && LITTLE.has(fold(w)) ? c : tr ? c.toLocaleUpperCase("tr") : c.toUpperCase())) : w)).join(" ");
  return { text: [...kept.map((w) => (bare(w) === "dr" ? "Dr" : "Prof")), nice].join(" "), words: ws, titled, cut };
}

/** ü is u to some and ue to others */
const spelt = (w: string): string[] => {
  const plain = fold(w).replace(/[^a-z]/g, ""), long = fold(w.toLowerCase().replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue")).replace(/[^a-z]/g, "");
  return plain === long ? [plain] : [plain, long];
};
/** How well an address's first part says this name: 0 not at all, 10 in full. */
function fits(name: string[], email: string): number {
  const local = fold(email.slice(0, email.lastIndexOf("@"))).replace(/\+.*$/, ""), parts = local.split(/[._\-\d]+/).filter(Boolean), all = parts.join("");
  if (!all || isRoleAddress(email)) return 0;
  const ws = name.filter((w) => !LITTLE.has(fold(w))).map(spelt), any = (of: string[], like: string) => of.includes(like);
  let best = 0;
  const got = (n: number) => { if (n > best) best = n; };
  if (parts.length > 1 && parts.every((p) => p.length > 1 && ws.some((w) => any(w, p)))) got(10);
  ws.forEach((a, i) => {
    if (all.length > 2 && any(a, all)) got(7);
    ws.forEach((b, j) => {
      if (i === j) return;
      for (const x of a) for (const y of b) {
        if (!x || !y) continue;
        if (all === x + y) got(10);
        else if (y.length > 2 && (all === x[0] + y || all === y + x[0])) got(9);
        else if (x.length > 2 && all === x + y[0]) got(8);
        else if (x.length > 3 && y.length > 3 && parts.length === 2 && x.startsWith(parts[0]) && parts[0].length > 2 && y === parts[1]) got(8);   // alex.park@ for Alexandra Park
      }
    });
  });
  if (all.length > 1 && all === name.filter((w) => !LITTLE.has(fold(w))).map((w) => fold(w)[0]).join("")) got(4);
  // "van der berg" in one
  const whole = name.map((w) => fold(w).replace(/[^a-z]/g, "")).join("");
  if (all === whole) got(10); else if (all.length > 4 && all === whole[0] + whole.slice(fold(name[0]).replace(/[^a-z]/g, "").length)) got(9);
  return best;
}

/* ---------------- the card ---------------- */
/** A phone's reader knows other alphabets too, and now and then takes a letter from one ("TR11 ЗXА" has two of Russia's). */
const ALIKE: Record<string, string> = Object.fromEntries([..."АВЕЗКМНОРСТУХІЅЈаеорсухіѕјΑΒΕΖΗΙΚΜΝΟΡΤΥΧοѵ"].map((c, i) => [c, "ABE3KMHOPCTYXISJaeopcyxisjABEZHIKMNOPTYXov"[i]]));
const latin = (s: string): string => (/[\u0370-\u052f]/.test(s) && (s.match(/[a-z]/gi)?.length ?? 0) >= (s.match(/[\u0370-\u052f]/g)?.length ?? 0) ? s.replace(/[\u0370-\u052f]/g, (c) => ALIKE[c] ?? c) : s);

interface Line extends CardLine { /** what a heading beside it or over it says it is */ label?: string }
interface Bit { text: string; line: Line; used?: boolean }
const middle = (l: CardLine) => l.y + l.h / 2;
const sameRow = (a: CardLine, b: CardLine) => Math.abs(middle(a) - middle(b)) < Math.max(a.h, b.h) * 0.6;
/** b is right under a, in the same column */
const under = (a: CardLine, b: CardLine): boolean => {
  const gap = b.y - (a.y + a.h), wide = Math.max(a.h, b.h);
  return middle(b) > middle(a) && !sameRow(a, b) && gap < wide * 1.3 && Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > Math.min(a.w, b.w) * 0.25;
};
const near = (a: CardLine, b: CardLine): boolean => a === b || under(a, b) || under(b, a);

const EMAIL = /[^\s@,;:|<>()[\]"“”]+@[^\s@,;:|<>()[\]"“”]+\.\p{L}{2,}/gu;
const SITE = /(?:https?:\/\/)?(?:www\s?\.\s?)?(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+\p{L}{2,24}(?:\/[^\s,;|]*)?/giu;
const NUMBER = /(?:\+|\(\+?)?\s?\d(?:[\d\s().\-–/]*\d)+/g;
/** 0 and 1, read as the letters that look like them. (As long as it was: what stands where stays there.) */
const digits = (s: string): string => s.replace(/(^|\s)[OoQ](?=\d)/g, "$10").replace(/(\d ?)([OoQ]+)(?=[\d\s()]|$)/g, (_, a: string, o: string) => a + "0".repeat(o.length)).replace(/(\d ?)[lI](?=\d)|(\d)[lI](?=\s|$)/g, (_, a: string | undefined, b: string) => `${a ?? b}1`);
/** A 1 that came out as a stroke, which would otherwise part one thing from the next: 0|1, 016| 496, SK| 3XX. */
const strokes = (s: string): string => s.replace(/(\d)\|(?=\d)|(\d )\|(?=[1-9])/g, (_, a: string | undefined, b: string) => `${a ?? b}1`).replace(/\b(0\d{2})\|(?= \d)/g, "$11").replace(/\b([A-Z]{1,2})\|(?= \d[A-Z]{2}\b)/g, "$11");

function site(raw: string, mail: string): string | null {
  const t = raw.replace(/\s+/g, ""), marked = /^(?:https?:\/\/|www\.)/i.test(t), host = parseDomain(t);
  if (!host || SOCIAL.test(host)) return null;
  const name = t.replace(/^https?:\/\//i, "").split("/")[0];
  if (!marked && !mail.endsWith(`@${host}`) && !(ENDINGS.has(host.split(".").pop()!) && (name === name.toLowerCase() || name === name.toUpperCase()))) return null;
  return host;
}
const MOBILE_SHAPE = /^\+(?:447[1-57-9]|491[567]|33[67]|34[67]|393|90 ?5|316|3538|417|436|324|48(?:45|5[0137]|6[069]|7[2389]|88))/;
type Kind = "fax" | "mobile" | "land" | null;
const kindOf = (label: string | undefined): Kind => {
  const ws = fold(label ?? "").split(/[^\p{L}.]+/u).map((w) => w.replace(/^\.+|\.+$/g, "")).filter(Boolean);
  const fax = ws.some((w) => FAX.has(w)), land = ws.some((w) => LAND.has(w));
  return ws.some((w) => MOBILE.has(w)) ? "mobile" : land ? "land" : fax ? "fax" : null;
};

export function readCard(given: readonly CardLine[]): Card {
  const out: Card = { name: "", job: "", company: "", email: "", phones: [], website: "", address: "", country: null, rest: [] };
  const seen = new Set<string>(), lines: Line[] = [];
  for (const l of given) {
    const text = strokes(latin(l.text)).replace(/[\s\u00a0\u200b]+/g, " ").replace(/[\u2018\u2019\u02bc`´]/g, "'").trim();
    if (!/[\p{L}\p{N}]/u.test(text) || seen.has(text)) continue;
    seen.add(text); lines.push({ ...l, text });
  }
  lines.sort((a, b) => a.y - b.y || a.x - b.x);
  // a heading by itself ("Mobile") belongs to what stands beside it, or under it
  const headings = lines.filter((l) => l.text.length < 24 && !/\d/.test(l.text) && l.text.split(/[\s/]+/).every((w) => isLabel(bare(w).replace(/:$/, ""))));
  // (a whole column of them goes line by line with the one beside it, however crooked the picture is)
  const column = headings.filter((h) => headings.some((o) => o !== h && near(o, h))), from = Math.max(0, ...column.map((h) => h.x + h.w));
  if (column.length > 1) {
    const top = column[0], last = column[column.length - 1], values = lines.filter((l) => !headings.includes(l) && l.x >= from && l.y > top.y - top.h * 1.2 && l.y < last.y + last.h * 1.2);
    if (values.length === column.length) values.forEach((l, i) => { l.label = column[i].text; });
  }
  for (const h of headings) {
    if (lines.some((l) => l.label === h.text)) continue;
    const beside = lines.filter((l) => l !== h && !headings.includes(l) && sameRow(h, l) && l.x >= h.x + h.w * 0.5).sort((a, b) => a.x - b.x)[0];
    const to = beside ?? lines.filter((l) => !headings.includes(l) && !l.label && under(h, l)).sort((a, b) => a.y - b.y)[0];
    if (to) to.label ??= h.text;
  }
  const body = lines.filter((l) => !headings.includes(l));
  const everything = lines.map((l) => l.text).join("\n"), tr = /[ışğİŞĞ]/.test(everything) || /\+90\b/.test(everything);

  /* ---- what has a shape of its own: addresses on the web, then numbers ---- */
  const mails: { email: string; line: Line }[] = [], sites: { host: string; line: Line }[] = [], told = new Map<Line, string>();
  for (const l of body) {
    let t = l.text;
    if (/@/.test(t) && !new RegExp(EMAIL.source, "u").test(t)) t = t.replace(/\s*@\s*/, "@").replace(/(@.*)$/, (m) => m.replace(/\s*\.\s*(?=\p{Ll})/gu, "."));
    t = t.replace(EMAIL, (m) => { const e = parseEmail(m); if (!e) return m; mails.push({ email: e.email, line: l }); return "\n"; });
    told.set(l, t);
  }
  const mine = mails.find((m) => !isRoleAddress(m.email)) ?? mails[0];
  for (const l of body) told.set(l, told.get(l)!.replace(SITE, (m) => { const host = site(m, mine?.email ?? ""); if (!host) return m; sites.push({ host, line: l }); return "\n"; }));

  // whose numbers are they? (a number without its country's code says nothing by itself)
  const plus = [...everything.matchAll(/(?:\+|(?:^|[^\d\s]\s*)00)\s?\(?(\d[\d\s()]{5,})/gm)].map((m) => { const d = m[1].replace(/\D/g, ""); return [4, 3, 2, 1].map((n) => d.slice(0, n)).map((c) => COUNTRIES.find((x) => x.dial === c && !["GG", "JE", "IM", "CA", "KZ", "SJ", "AX"].includes(x.code))?.code).find(Boolean); });
  const ending = (sites[0]?.host ?? (mine && !isPublicDomain(mine.email.split("@")[1]) ? mine.email : "")).split(".").pop() ?? "";
  const named = body.flatMap((l) => l.text.split(/,| [|•·–—-] /)).map(countryOf).find(Boolean);
  out.country = named ?? plus.find(Boolean) ?? body.map((l) => POST.find(([re, c]) => c && re.test(l.text) && !PAPERS.test(l.text))?.[1]).find(Boolean)
    ?? (ending.length === 2 && ending !== "io" && ending !== "co" && ending !== "me" && ending !== "ai" ? countryCode(ending === "uk" ? "GB" : ending) : null) ?? AT_HOME.find(([re]) => body.some((l) => re.test(l.text)))?.[1] ?? null;

  const numbers: { n: string; kind: Kind }[] = [], faxes = new Set<Line>();
  const dial = (raw: string): string | null => {
    const s = raw.trim(), d = s.replace(/\D/g, "");
    if (d.length < 7 || d.length > 15) return null;
    if (/^\(?\s?\+|^00/.test(s)) return parsePhone(s.replace(/^\(\s?\+/, "+"));
    if (/^(?:1[ .-]?)?\(?[2-9]\d{2}\)?[ .-]?\d{3}[ .-]\d{4}$/.test(s) && (!out.country || out.country === "US" || out.country === "CA")) return parsePhone(d.length === 10 ? `+1${d}` : `+${d}`);
    if (/^\(?0/.test(s)) {
      // (nothing on the card says where: only a number as long as Britain's are)
      if (out.country) return parsePhone(s, out.country);
      return /^0(?:7|[123]\d)\d+$/.test(d) && d.length === 11 ? parsePhone(s) : null;
    }
    return out.country && ["ES", "PL", "PT", "NO", "DK", "CZ", "GR", "LU", "IT"].includes(out.country) && d.length >= 8 && d.length <= 10 ? parsePhone(s, out.country) : null;
  };
  for (const l of body) {
    const t = told.get(l)!;
    if (PAPERS.test(t) || /\b\d{1,2}[./-]\d{1,2}[./-](?:19|20)?\d\d\b(?![ .\d])|\b\d{1,2}[./-]\d{1,2}[./-](?:19|20)\d\d\b/.test(t) || STREET.test(t) && !/\+|\btel|\bt[.:]/i.test(t)) continue;
    const fixed = digits(t);
    let from = 0, first = true, kept = "";
    for (const found of fixed.matchAll(NUMBER)) {
      const m = found[0], at = found.index!;
      const before = fixed.slice(from, at), after = fixed.slice(at + m.length);
      // ("DE123456789", "HRB12345": a number that hangs on letters is some other one)
      if (!/^\s/.test(m) && /\p{L}$/u.test(before) && !isLabel(fold(/\p{L}+$/u.exec(before)![0]))) continue;
      const two = /^(.*\d)\s(?:[/]\s)?(0\d{2,4}[\s/-].*)$/.exec(m.replace(/\D/g, "").length > 13 ? m : "");
      const all = (two ? [two[1], two[2]] : m.split(/\s+\/\s+/)).map(dial);
      if (all.some((n) => !n)) continue;
      const said = /(\p{L}[\p{L}./&\s-]*)[^\p{L}]*$/u.exec(before)?.[1], later = /^\s*\(?(\p{L}{1,9})\b\)?/u.exec(after)?.[1];
      const kind = kindOf(said) ?? (/^\s*\(/.test(after) || (later && later.length > 2 && !said) ? kindOf(later) : null) ?? (first ? kindOf(l.label) : null);
      kept += `${t.slice(from, at)}\n`; from = at + m.length; first = false;
      if (kind === "fax") { faxes.add(l); out.rest.push(`Fax ${m.trim()}`); } else for (const n of all) numbers.push({ n: n!, kind });
    }
    told.set(l, kept + t.slice(from));
  }
  const mobile = (x: (typeof numbers)[number]) => (MOBILE_SHAPE.test(x.n) ? 0 : x.kind === "mobile" ? 1 : 2);
  out.phones = [...new Set([...numbers].sort((a, b) => mobile(a) - mobile(b)).map((x) => x.n))].slice(0, 4);

  /* ---- the rest, in pieces ---- */
  const bits: Bit[] = [];
  for (const l of body) {
    for (const part of told.get(l)!.split(POST.some(([re]) => re.test(l.text)) ? /\n|\s*[|•·▪◆»]\s*/ : /\n|\s*[|•·▪◆»]\s*|(?<!\d)\s[–—-]\s(?!\d)|\s\/\s/)) {
      let p = part.replace(/^[\s,;:.()/\-–—&]+|[\s,;:(/\-–—]+$/g, "");
      if (l.text !== told.get(l)) p = p.split(" ").filter((w, i, all) => !(isLabel(bare(w).replace(/:$/, "")) && (i === 0 || i === all.length - 1))).join(" ").trim();
      if (!/\p{L}{2}|\d{4}/u.test(p) || p.split(/[\s/]+/).every((w) => isLabel(bare(w).replace(/:$/, "")))) continue;
      bits.push({ text: p, line: l });
    }
  }
  const left = () => bits.filter((b) => !b.used);

  const isJob = (text: string): boolean => !/\d{2}|@/.test(text) && text.length < 80 && !legal(text) && text.split(" ").length <= 9 && !asName(text, tr)?.titled && fold(text).split(/[^\p{L}-]+/u).some((w) => JOBS.has(w) || (w.includes("-") && w.split("-").some((x) => JOBS.has(x))) || /(?:leiter|leiterin|berater|beraterin|ingenieur|ingenieurin|referentin|entwickler|entwicklerin|meister|assistentin|manager|managerin)$/.test(w));

  /* ---- where it is ---- */
  const isPost = (b: Bit) => !PAPERS.test(b.text) && POST.some(([re]) => re.test(b.text));
  const isPlace = (b: Bit) => !PAPERS.test(b.text) && (isPost(b) || (STREET.test(b.text) && /\d/.test(b.text)) || PART_OF_ONE.test(b.text) || !!countryOf(b.text));
  const posts = bits.filter(isPost), streets = bits.filter((b) => STREET.test(b.text) && /\d/.test(b.text) && isPlace(b));
  if (posts.length === 1 || (!posts.length && streets.length === 1)) {
    const block = new Set(bits.filter(isPlace)), start = posts[0] ?? streets[0];
    // (only what hangs together with it: a street in the other corner is another address)
    const here = new Set<Bit>([start]);
    for (let grew = true; grew;) {
      grew = false;
      for (const b of bits) {
        if (here.has(b)) continue;
        const h = [...here].find((x) => near(x.line, b.line));
        if (!h) continue;
        const between = !block.has(b) && !isJob(b.text) && !/\d/.test(b.text) && [...block].some((o) => !here.has(o) && ((under(o.line, b.line) && under(b.line, h.line)) || (under(h.line, b.line) && under(b.line, o.line)))) && Math.abs(b.line.h - h.line.h) < h.line.h * 0.2;
        const house = !block.has(b) && !isJob(b.text) && !/\d/.test(b.text) && BUILDING.test(b.text) && !legal(b.text) && under(b.line, h.line) && Math.abs(b.line.h - h.line.h) < h.line.h * 0.15 && !!STREET.exec(h.text);
        const town = !posts.length && !/\d/.test(b.text) && under(h.line, b.line) && !!b.text.split(",").map(countryOf).find(Boolean);
        if (block.has(b) || between || house || town) { here.add(b); grew = true; }
      }
    }
    const placed = [...here].sort((a, b) => (sameRow(a.line, b.line) ? (a.line === b.line ? bits.indexOf(a) - bits.indexOf(b) : a.line.x - b.line.x) : a.line.y - b.line.y));
    if (posts.length || placed.length > 1 || placed[0].text.split(",").length > 1) { out.address = placed.map((b) => b.text).join(", ").replace(/^\p{L}\s(?=\d)/u, "").replace(/,(?=\p{L})/gu, ", "); for (const b of here) b.used = true; }
  }

  /* ---- who it is ---- */
  out.email = mine?.email ?? "";
  for (const m of mails) if (m !== mine && m.email !== mine.email) out.rest.push(m.email);
  out.website = sites[0]?.host ?? "";
  for (const s of sites.slice(1)) if (s.host !== out.website) out.rest.push(s.host);
  const home = [mine && !isPublicDomain(mine.email.split("@")[1]) ? mine.email.split("@")[1] : "", out.website].filter(Boolean).map((d) => registrable(d).split(".")[0].replace(/[^\p{L}\p{N}]/gu, "")).map(fold);
  /** Does this read as the firm's own address on the web does? 2: to the letter. */
  const ofHome = (text: string): number => {
    const core = text.replace(LEGAL, " ").replace(/^(?:the|le|la|les|el|los|las|il|der|die|das|de|het)\s/i, "");
    const ways = [core, core.replace(/&|\+/g, " and "), core.replace(/&/g, " und "), core.replace(/\s(?:&|and|und|et|y|i)\s/gi, " ")].map((s) => spelt(s)).flat();
    return Math.max(0, ...home.flatMap((h) => ways.map((w) => (!w || w.length < 3 ? 0 : w === h ? 2 : (w.length > 3 && h.startsWith(w) && w.length >= h.length * 0.5) || (h.length > 3 && w.startsWith(h)) ? 1 : 0))));
  };
  // "Ada Park, Head of Buying" in one line, and "Head of Buying, Gantry Works"
  for (let k = 0; k < bits.length; k++) {
    const b = bits[k];
    if (b.used || !b.text.includes(",") || /\d/.test(b.text)) continue;
    const parts = b.text.split(/,\s*/).filter(Boolean), i = parts.findIndex((p, n) => n > 0 && !AFTER.has(bare(p)) && (isJob(p) !== isJob(parts[0]) || (legal(p) && !legal(parts[0]) && bare(p).split(" ").length > 1) || (ofHome(p) > 0 && !ofHome(parts[0]))));
    if (i < 1 || (isJob(parts[0]) && !legal(parts[i]) && !ofHome(parts[i]) && !(mine && fits(parts[i].split(" "), mine.email) >= 7))) continue;
    b.text = parts.slice(0, i).join(", ");
    bits.splice(k + 1, 0, { text: parts.slice(i).join(", "), line: b.line });
  }
  const take = (b: Bit) => { b.used = true; };
  const free = () => left().filter((b) => !/[\d@]/.test(b.text) && !PAPERS.test(b.text) && !HEADINGS.test(b.text.trim()));
  const byJob = (b: Bit): boolean => free().some((o) => o !== b && isJob(o.text) && near(b.line, o.line));

  interface Who { name: Name; of: Bit[]; fit: number; /** how well it reads as the firm */ own: number; score: number }
  const people: Who[] = [];
  const consider = (text: string, of: Bit[]) => {
    const fit0 = mine ? fits(text.split(" "), mine.email) : 0, name = asName(text, tr, fit0 >= 7);
    if (!name) return;
    const fit = mine ? fits(name.words, mine.email) : 0, own = ofHome(text), firm = legal(text) ? 20 : own === 2 && fit >= 7 ? 0 : [0, 5, 6][own];
    people.push({ name, of, fit, own, score: fit + (name.titled ? 4 : 0) + (of.some(byJob) ? 3 : 0) - firm });
  };
  for (const b of free()) if (!isJob(b.text)) consider(b.text, [b]);
  // first name and family name, each on a line of its own
  for (const a of free()) for (const b of free()) {
    if (a === b || /\s/.test(a.text) || /\s/.test(b.text) || !(under(a.line, b.line) || (sameRow(a.line, b.line) && a.line.x < b.line.x)) || Math.abs(a.line.h - b.line.h) > a.line.h * 0.3) continue;
    if (mine && fits([a.text, b.text], mine.email) >= 7) consider(`${a.text} ${b.text}`, [a, b]);
  }
  // somebody who works under their own name: it's the firm's address to the letter, with what they do beside it, and there's nobody else
  const alone = people.filter((p) => p.own === 2 && !legal(p.of[0].text) && p.of.some(byJob));
  if (alone.length === 1 && !people.some((p) => p !== alone[0] && (p.fit >= 4 || p.of.some(byJob)))) alone[0].score += 6;
  people.sort((a, b) => b.score - a.score || b.of[0].line.h - a.of[0].line.h);

  /* ---- the firm: as its address on the web has it, or by its Ltd ---- */
  interface Firm { text: string; of: Bit[]; score: number }
  const sure = people[0] && people[0].fit >= 7 && people[0].score > 2 ? people[0] : null, firms: Firm[] = [];
  const open = () => free().filter((b) => !sure?.of.includes(b));
  for (const b of open()) {
    if (b.text.split(" ").length > 7) continue;
    const own = ofHome(b.text), ltd = legal(b.text), ws = fold(b.text).split(/[^\p{L}]+/u).filter(Boolean);
    const trade = ws.some((w) => FIRM.has(w)) && ws.some((w) => !FIRM.has(w) && !JOBS.has(w) && w.length > 2 && !/^(?:and|und|the|for|von|des)$/.test(w)) && ws.length <= 5 && !/^\p{Ll}/u.test(b.text) && b.text.split(" ").every((w) => /^[\p{Lu}&+]/u.test(w) || LITTLE.has(w) || w === "and");
    if (!own && !ltd && !trade) continue;
    if (own && !ltd && !trade && people.some((p) => p.of.includes(b) && p.score >= 3)) continue;
    firms.push({ text: b.text, of: [b], score: own * 5 + (ltd ? 6 : 0) + (trade ? 3 : 0) - (isJob(b.text) && !own ? 5 : 0) });
  }
  // a name set over two lines: GANTRY / WORKS
  for (const a of open()) for (const b of open()) {
    if (a === b || !(under(a.line, b.line) || (sameRow(a.line, b.line) && a.line.x < b.line.x))) continue;
    const both = `${a.text} ${b.text}`;
    if (ofHome(both) === 2 && ofHome(a.text) < 2 && ofHome(b.text) < 2 && !isJob(a.text)) firms.push({ text: both, of: [a, b], score: 12 });
  }
  firms.sort((a, b) => b.score - a.score || b.of[0].line.h - a.of[0].line.h);
  const firm = firms[0] && firms[0].score >= 3 && (firms[0].score >= 5 || !firms[1] || firms[1].score < firms[0].score || firms[0].of[0].line.h > firms[1].of[0].line.h * 1.2) ? firms[0] : null;
  if (firm) { out.company = firm.text.replace(/[®™©]/g, "").trim(); firm.of.forEach(take); }
  // (the same name once more, with its Ltd or without, isn't news)
  if (firm) for (const b of free()) if (!legal(b.text) && spelt(b.text)[0] === spelt(firm.text.replace(LEGAL, " "))[0]) take(b);

  const them = people.filter((p) => p.of.every((b) => !b.used)), best = them[0], next = them.find((p) => p !== best && !p.of.some((b) => best.of.includes(b)));
  // "Hofgut Sonnenfeld", hofgut@sonnenfeld: a farm, or a person? With somebody else beside a job, nobody says
  const either = !!best && !!next && best.fit === 7 && next.of.some(byJob) && best.name.words.some((w) => home.includes(spelt(w)[0]));
  const clear = best && !either && (best.fit >= 4 ? best.score > 2 : best.score >= 3 ? !next || best.score - next.score >= 2 : best.score >= 0 && !next && !!firm && firm.score >= 5 && !free().some((b) => !best.of.includes(b) && b.line.h > best.of[0].line.h * 1.15));
  if (best && clear) {
    out.name = best.name.text; best.of.forEach(take);
    if (best.name.cut) out.rest.push(best.of.map((b) => b.text).join(" "));
  }

  /* ---- what they do ---- */
  const jobs = free().filter((b) => isJob(b.text));
  if (jobs.length) {
    const from = best && clear ? best.of[best.of.length - 1].line : null, far = (b: Bit) => (from ? (b.line === from ? 0 : near(from, b.line) ? 1 : 2) : 1);
    jobs.sort((a, b) => far(a) - far(b) || a.line.y - b.line.y);
    const job = jobs[0];
    // two that say the same in two languages, or two jobs: the one by the name. Nothing tells them apart: neither
    if (jobs.length === 1 || far(job) < far(jobs[1]) || near(job.line, jobs[1].line)) {
      take(job);
      const more = free().find((b) => under(job.line, b.line) && /^(?:&|and|und|et|y|i|ve|e)\s/i.test(b.text));
      const whole = more && /\s/.test(more.text) ? `${job.text} ${more.text}` : job.text;
      if (more) take(more);
      out.job = shouted(whole) ? titleCase(whole, tr) : whole;
    }
  }

  /* ---- a firm that nothing else told: the biggest thing left ---- */
  if (!out.company && out.name) {
    const big = free().filter((b) => b.text.split(" ").length <= 4 && !isJob(b.text) && !/[.!?]$/.test(b.text) && b.text.split(" ").every((w) => /^[\p{Lu}\d&+]/u.test(w) || LITTLE.has(w) || w === "and") && (b.text.match(/\p{L}/gu)?.length ?? 0) > 2).sort((a, b) => b.line.h - a.line.h);
    const sizes = lines.map((l) => l.h).sort((a, b) => a - b), usual = sizes[Math.floor(sizes.length / 2)];
    if (big[0] && big[0].line.h >= usual * 1.4 && (!big[1] || big[0].line.h > big[1].line.h * 1.2)) { out.company = big[0].text.replace(/[®™©]/g, "").trim(); take(big[0]); }
  }

  // (a line that gave nothing away comes back as it's printed)
  for (const l of body) {
    const over = bits.filter((b) => b.line === l && !b.used);
    if (over.length) out.rest.push(over.length === bits.filter((b) => b.line === l).length && told.get(l) === l.text ? l.text : over.map((b) => b.text).join(", "));
  }
  out.rest = [...new Set(out.rest)];
  return out;
}

const LETTERS = words("ceo cto cfo coo cmo cio hr it ux ui pr vp svp evp md qa b2b seo crm emea uk us eu r&d pa gp");
const titleCase = (s: string, tr: boolean): string => s.split(" ").map((w, i) => (LETTERS.has(fold(w).replace(/[^a-z0-9&]/g, "")) ? w : i && /^(?:of|and|for|the|und|für|et|des|du|de|la|y|i|ve|e|at|in|to|im)$/i.test(w) ? w.toLowerCase() : small(w, tr).replace(/^./u, (c) => c.toUpperCase()))).join(" ");
