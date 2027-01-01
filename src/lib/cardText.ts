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
import { fold, parseDomain, parseEmail } from "../../supabase/functions/_shared/crm/values";
import { blocksOf, near, PAPERS, POST, sameRow, STREET, under, whereabouts, type CardLine } from "./cardCountry";

export type { CardLine };
export interface Card {
  name: string; job: string; company: string; email: string;
  /** every number of theirs but a fax, as "+447700900123": mobiles first */ phones: string[];
  website: string; address: string; /** where the address is ("GB"), when the card tells */ country: string | null;
  /** where a number that was left over may be, the likeliest first */ likely: string[];
  /** what couldn't be placed, or is somebody else's ("Ben Ross: 07700 900222"), as it's printed */ rest: string[];
}

/* ---------------- words that tell ---------------- */
const words = (s: string): Set<string> => new Set(s.trim().split(/\s+/));
const FAX = words("f fx telecopie telecopieur telec belgegecer faksimile"), MOBILE = words("m mob mobile mobil mobiltelefon cell cellphone cellular handy c port portable movil mov gsm cep kom komorka tel.kom cellulare cell. natel cel celular gsm-nr hp моб κιν");
const LAND = words("t tel telefon telephone telefono phone ph p office direct direkt d dd ddi buro zentrale switchboard main work o bureau fixe fijo oficina is durchwahl telef tlf fon puh puhelin telf tfno fono тел τηλ dt");
const OTHER_LABEL = words("e email mail e-mail courriel correo eposta e-posta w web website www internet site url http https a add address adresse adres direccion skype linkedin");
/** ("Facsimile", "Telefax", "Faxnummer": they all begin with it) */
const isFax = (w: string): boolean => FAX.has(w) || /^(?:tele)?(?:fax|faks|facs)/.test(w);
const isLabel = (w: string): boolean => isFax(w) || MOBILE.has(w) || LAND.has(w) || OTHER_LABEL.has(w);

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

const PART_OF_ONE = /^(?:unit|suite|ste|floor|level|apt|apartment|room|studio|\d+(?:st|nd|rd|th) floor|postfach|p\.? ?o\.? ?box|kat|etage|piso|building|block|bp)\b.*\d|^(?:ground|first|second|third|fourth|fifth|top) floor$/i;
const BUILDING = /\b(?:house|building|mill|centre|center|court|park|works|exchange|tower|business park|industrial estate|trading estate|arcade|plaza|campus)$/i;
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

const EMAIL = /[^\s@,;:|<>()[\]"“”]+@[^\s@,;:|<>()[\]"“”]+\.\p{L}{2,}/gu;
const SITE = /(?:https?:\/\/)?(?:www\s?\.\s?)?(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+\p{L}{2,24}(?:\/[^\s,;|]*)?/giu;
const DATE = /(?<!\d[./-])\b\d{1,2}[./-]\d{1,2}[./-](?:19|20)?\d\d\b(?![ .\d])|(?<!\d[./-])\b\d{1,2}[./-]\d{1,2}[./-](?:19|20)\d\d\b/;
const NUMBER = /(?:\+|\(\+?)?\s?\d(?:[\d\s().\-–/]*\d)+/g;
/** 0 and 1, read as the letters that look like them. (As long as it was: what stands where stays there.) */
const digits = (s: string): string => s.replace(/(^|\s)[OoQ](?=\d)/g, "$10").replace(/(\d ?)([OoQ]+)(?=[\d\s()]|$)/g, (_, a: string, o: string) => a + "0".repeat(o.length)).replace(/(\d ?)[lI](?=\d)|(\d)[lI](?=\s|$)/g, (_, a: string | undefined, b: string) => `${a ?? b}1`);
/** A 1 that came out as a stroke, which would otherwise part one thing from the next: 0|1, 016| 496, SK| 3XX. */
const strokes = (s: string): string => s.replace(/(\d)\|(?=\d)|(\d )\|(?=[1-9])/g, (_, a: string | undefined, b: string) => `${a ?? b}1`).replace(/\b(0\d{2})\|(?= \d)/g, "$11").replace(/\b([A-Z]{1,2})\|(?= \d[A-Z]{2}\b)/g, "$11");

/** Where many people have a page each, under one address: there it's only the whole of it that's somebody's. */
const SHARED = /(?:^|\.)(?:wixsite|wixstudio|squarespace|weebly|wordpress|blogspot|myshopify|business|webflow|webnode|jimdosite|jimdofree|godaddysites|square|strikingly|mystrikingly|tumblr|carrd|netlify|vercel|herokuapp|firebaseapp|web|pages|github|gitlab|notion|framer|bigcartel|etsy|substack|medium|yolasite|ueniweb|site123|webador|mailchimpsites|hubspotpagebuilder)\.(?:com|site|io|app|dev|co|me|website|net|[a-z]{2}|com?\.[a-z]{2})$/;
/** …and where it isn't even that: theirs is further on in the address. */
const NOBODYS = /^(?:www\.)?(?:sites\.google\.com|linktr\.ee|about\.me|medium\.com|etsy\.com|wordpress\.com|github\.com|behance\.net|bit\.ly|goo\.gl|g\.page)$/;
const SHARED_ALONE = /^(?:www\.)?[^.]+\.[^.]+$/;
/** The address one firm is known by: "mail.gantryworks.example" is gantryworks.example's, but everybody has a wixsite.com. Null: it says nobody's. */
export function homeOf(host: string): string | null {
  const h = host.toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
  return NOBODYS.test(h) ? null : SHARED.test(h) && !SHARED_ALONE.test(h) ? h : registrable(h);
}

export interface Contact { kind: "phone" | "email"; text: string }
/** What can be rung or written to in a line that was left over, as it's printed. (Never a fax, a street, or the firm's papers.) */
export function contactsIn(line: string): Contact[] {
  const out: Contact[] = [], rest = line.replace(EMAIL, (m) => { const e = parseEmail(m); if (e) out.push({ kind: "email", text: e.email }); return "\n"; });
  if (isFax(bare(rest.trim().split(/[\s:]/)[0] ?? "")) || PAPERS.test(rest) || DATE.test(rest) || (!/\+|\bt(?:el)?\b/i.test(rest) && (STREET.test(rest) || POST.some((re) => re.test(rest))))) return out;
  for (const m of digits(rest).matchAll(NUMBER)) { const text = m[0].trim(), n = text.replace(/\D/g, "").length; if (n > 6 && n < 16 && (/^\s/.test(m[0]) || !/\p{L}$/u.test(rest.slice(0, m.index)))) out.push({ kind: "phone", text }); }
  return out;
}

function site(raw: string, mails: string[]): string | null {
  const t = raw.replace(/\s+/g, ""), marked = /^(?:https?:\/\/|www\.)/i.test(t), host = parseDomain(t);
  if (!host || SOCIAL.test(host)) return null;
  const name = t.replace(/^https?:\/\//i, "").split("/")[0];
  if (!marked && !mails.some((m) => m.endsWith(`@${host}`)) && !(ENDINGS.has(host.split(".").pop()!) && (name === name.toLowerCase() || name === name.toUpperCase()))) return null;
  return host;
}
/** "Assistant: Ben Ross", "PA – Ben Ross". (Not "Assistant to the Board", nor "Assistant Manager".) */
const HELPER = /^(?:(?:my|personal|executive)\s+)?(?:assistante?s?|assistent(?:in|e)?|asistente|asystent(?:ka)?|asistan[ıi]?|p\.? ?a\.?|e\.? ?a\.?|secretary|secr[ée]taire|sekret[äa]r(?:in|iat)?|secretari[ao]|secretar[íi]a|segretari[ao]|sekretarka)(?:\s*[:–—]\s*|\s+-\s+|\s+|$)/iu;
/** …and what else may stand by a number without saying that it's somebody's. */
const BESIDE = words("no nr num numero number nummer n line lines and und et y e or call us me text ring on at whatsapp wa viber telegram signal sms free toll freephone tollfree landline home private privat prive work business geschaftlich head main general reception enquiries inquiries customer service cellphone mobilephone directo directa directe ligne diretto ext extension the our please a to for de la le");
const wordsOf = (s: string): string[] => fold(s).split(/[^\p{L}\p{N}']+/u).map((w) => w.replace(/'s$/, "")).filter((w) => /\p{L}/u.test(w));
interface Found { n: string; kind: Kind; line: Line; /** as it's on the card */ printed: string }
const MOBILE_SHAPE = /^\+(?:447[1-57-9]|491[567]|33[67]|34[67]|393|90 ?5|316|3538|417|436|324|48(?:45|5[0137]|6[069]|7[2389]|88))/;
type Kind = "fax" | "mobile" | "land" | null;
const kindOf = (label: string | undefined): Kind => {
  const ws = fold(label ?? "").split(/[^\p{L}.]+/u).map((w) => w.replace(/^\.+|\.+$/g, "")).filter(Boolean);
  const fax = ws.some(isFax), land = ws.some((w) => LAND.has(w));
  return ws.some((w) => MOBILE.has(w)) ? "mobile" : land ? "land" : fax ? "fax" : null;
};

/** `setTo`: the country the phone is set to ("GB"), when it says so. */
export function readCard(given: readonly CardLine[], setTo: string | null = null): Card {
  const out: Card = { name: "", job: "", company: "", email: "", phones: [], website: "", address: "", country: null, likely: [], rest: [] };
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
  // a number, and under it what it is, each time: the last of them has nothing under it to speak of
  const bareNumber = (l: Line | undefined) => !!l && !headings.includes(l) && !/\p{L}{2}/u.test(l.text) && (l.text.match(/\d/g)?.length ?? 0) > 6;
  const upwards = new Set<Line>();
  for (const block of new Set(blocksOf(lines).values())) {
    const of = block.filter((l) => headings.includes(l));
    if (of.length && of.every((h) => bareNumber(block[block.indexOf(h) - 1])) && !bareNumber(block[block.indexOf(of[of.length - 1]) + 1])) of.forEach((h) => upwards.add(h));
  }
  for (const h of headings) {
    if (lines.some((l) => l.label === h.text)) continue;
    const row = lines.filter((l) => l !== h && !headings.includes(l) && sameRow(h, l)), beside = row.filter((l) => l.x >= h.x + h.w * 0.5).sort((a, b) => a.x - b.x)[0];
    // (…or after it: "020 7946 0112   Fax", with nothing of its own further on)
    const before = row.filter((l) => !l.label && l.x < h.x && /\d{2}/.test(l.text) && !/\p{L}{2}/u.test(l.text)).sort((a, b) => b.x - a.x)[0];
    const to = beside ?? before ?? lines.filter((l) => !headings.includes(l) && !l.label && (upwards.has(h) ? under(l, h) : under(h, l))).sort((a, b) => a.y - b.y)[0];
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
  // whose names may stand in them: not info@, sales@
  const personal = [...new Set(mails.filter((m) => !isRoleAddress(m.email)).map((m) => m.email))], known = personal.length ? personal : mails.slice(0, 1).map((m) => m.email);
  for (const l of body) told.set(l, told.get(l)!.replace(SITE, (m) => { const host = site(m, mails.map((x) => x.email)); if (!host) return m; sites.push({ host, line: l }); return "\n"; }));

  // (a number without its country's code says nothing by itself)
  const where = whereabouts(body, [...sites.map((s) => s.host), ...mails.map((m) => m.email.split("@")[1]).filter((d) => !isPublicDomain(d))], mails.map((m) => m.email.split("@")[1]).filter(isPublicDomain), personal, setTo);
  const numbers: Found[] = [], nowhere = new Set<Line>();
  for (const l of body) {
    const t = told.get(l)!;
    if (PAPERS.test(t) || DATE.test(t) || STREET.test(t) && !/\+|\btel|\bt[.:]/i.test(t)) continue;
    const fixed = digits(t), all = [...fixed.matchAll(NUMBER)].filter((m) => m[0].replace(/\D/g, "").length > 6);
    /** what's printed between one number and the next, or the end */
    const after = (k: number) => fixed.slice(all[k].index! + all[k][0].length, all[k + 1]?.index), lead = all.length ? fixed.slice(0, all[0].index) : "";
    // "020 7946 0111 tel  020 7946 0112 fax": every one of them has its label behind it
    const behind = all.length > 1 && !kindOf(lead) && all.every((_, k) => !!kindOf(after(k)));
    // "(t) 020 7946 0111 (f) 020 7946 0112": and here before it, or the last would have none
    const ahead = all.length > 1 && !!kindOf(lead) && !kindOf(after(all.length - 1));
    // "Fax/Tel: 020 7946 0112 / 020 7946 0111": in turn
    const called = (/(\p{L}[\p{L}./&\s-]*)[^\p{L}]*$/u.exec(lead)?.[1] ?? l.label ?? "").split(/[/&+]/).map((w) => bare(w.trim()).replace(/:$/, "")), many = all.flatMap((m) => m[0].split(/\s+\/\s+/)).length;
    const inTurn = many > 1 && called.length === many && called.some(isFax) && called.every(isLabel) ? called.map((w) => kindOf(w)) : null;
    let from = 0, first = true, kept = "", turn = 0;
    for (const [k, found] of all.entries()) {
      const at = found.index!, before = fixed.slice(from, at);
      let m = found[0];
      // ("DE123456789", "HRB12345": a number that hangs on letters is some other one)
      if (!/^\s/.test(m) && /\p{L}$/u.test(before) && !isLabel(fold(/\p{L}+$/u.exec(before)![0]))) continue;
      const two = /^((?:\D*\d){8,})\s(?:[/]\s)?(0\d{2,4}[\s/-].*)$/.exec(m.replace(/\D/g, "").length > 13 ? m : "");
      const dialled = (x: string) => (two && x === m ? [two[1], two[2]] : x.split(/\s+\/\s+/)).map((n) => where.dial(n));
      let ns = dialled(m);
      // "020 7946 0111-204": in the office it's 204. (In Germany the last figures are part of the number, and then the whole of it is one)
      const short = ns.some((n) => !n) ? /^(.*\d)\s?[-–]\s?\d{2,4}$/.exec(m) : null;
      if (short && dialled(short[1]).every(Boolean)) { ns = dialled(short[1]); out.rest.push(m.trim()); }
      const said = /(\p{L}[\p{L}./&\s-]*)[^\p{L}]*$/u.exec(before)?.[1], next = after(k), bracket = /^\s*\((\p{L}[\p{L}\s.-]*)\)/u.exec(next)?.[1], later = /^\s*(\p{L}{1,11})\b/u.exec(next)?.[1];
      const kind = (ahead ? null : kindOf(bracket)) ?? (behind ? kindOf(next) : null) ?? (k && !ahead && kindOf(/^\s*\((\p{L}[\p{L}\s.-]*)\)[^\p{L}]*$/u.exec(before)?.[1]) ? null : kindOf(said)) ?? (later && !said && (later.length > 2 || k === all.length - 1) ? kindOf(later) : null) ?? (first ? kindOf(l.label) : null);
      first = false;
      if (inTurn) {
        // (as many numbers as words for them: each has its own)
        const each = m.split(/\s+\/\s+/), mine = each.map(() => inTurn[turn++]);
        if (each.some((_, i) => mine[i] !== "fax" && !ns[i])) continue;
        kept += `${t.slice(from, at)}\n`; from = at + m.length;
        each.forEach((x, i) => { if (mine[i] === "fax") out.rest.push(`Fax ${x.trim()}`); else numbers.push({ n: ns[i]!, kind: mine[i], line: l, printed: x.trim() }); });
        continue;
      }
      // nobody can say where it is: it stays as it's printed. (A fax says so, whatever stands round it)
      if (ns.some((n) => !n) && kind !== "fax") { nowhere.add(l); continue; }
      const more = short ? null : /^\s*,?\s*(?:\(\s*)?(?:x|ext(?:ension|n)?\.?|#|durchwahl|dw|poste|wew\.?)\s?:?\s?\d{1,6}\b\)?/i.exec(fixed.slice(at + m.length));
      if (more) { m += more[0]; if (kind !== "fax") out.rest.push(m.trim()); }
      kept += `${t.slice(from, at)}\n`; from = at + m.length;
      if (kind === "fax") out.rest.push(`Fax ${m.trim()}`); else for (const n of ns) numbers.push({ n: n!, kind, line: l, printed: two ? n! : found[0].trim() });
    }
    told.set(l, kept + t.slice(from));
  }

  /* ---- "Assistant: Ben Ross": not the cardholder, nor what they do ---- */
  const helpers = new Map<Line, string>(), contact = (l: Line) => numbers.some((n) => n.line === l) || mails.some((m) => m.line === l);
  for (const l of body) {
    const m = HELPER.exec(l.text), then = m ? l.text.slice(m[0].length).replace(EMAIL, " ").replace(/[^\p{L}.' -].*$/u, "").trim() : "";
    if (!m) continue;
    const called = asName(then, tr) ?? asName(then.split(" ").filter((w) => !isLabel(bare(w))).join(" "), tr), said = /:\s*$/.test(m[0]), parted = said || /[–—-]\s*$/.test(m[0]), here = contact(l);
    // ("Assistant Head Teacher" is a job, and so is "PA - Gantry Works Ltd")
    if (said || (called && !legal(then) && !then.split(" ").some((w) => JOBS.has(bare(w))) && (parted || here || known.some((e) => fits(called.words, e) >= 4))) || (here && !then)) helpers.set(l, called?.text ?? "");
    // (the name on a line of its own, under that)
    const next = said && !then ? body.find((o) => under(l, o)) : undefined, name = next && asName(next.text, tr);
    if (next && name) helpers.set(next, name.text);
  }
  /** What can be rung or written to under "Assistant: Ben Ross", when that line has nothing of its own: his too, as far as anybody can say. */
  const helped = new Map<Line, string>();
  for (const [l, name] of helpers) {
    if (contact(l)) continue;
    let at = body.find((o) => under(l, o));
    while (at && contact(at) && !helped.has(at)) { helped.set(at, name || l.text.replace(/[\s:–—-]+$/, "")); const from: Line = at; at = body.find((o) => under(from, o)); }
  }

  /* ---- the rest, in pieces ---- */
  const bits: Bit[] = [];
  for (const l of body) {
    if (helpers.has(l)) continue;
    for (const part of told.get(l)!.split(POST.some((re) => re.test(l.text)) ? /\n|\s*[|•·▪◆»]\s*/ : /\n|\s*[|•·▪◆»]\s*|(?<!\d)\s[–—-]\s(?!\d)|\s\/\s/)) {
      let p = part.replace(/^[\s,;:.()/\-–—&]+|[\s,;:(/\-–—]+$/g, "");
      if (l.text !== told.get(l) && !/\d{2}/.test(p)) p = p.split(" ").filter((w, i, all) => !(isLabel(bare(w).replace(/:$/, "")) && (i === 0 || i === all.length - 1))).join(" ").trim();
      if (!/\p{L}{2}|\d{4}|(?:\d\D*){7}/u.test(p) || p.split(/[\s/]+/).every((w) => isLabel(bare(w).replace(/:$/, "")))) continue;
      bits.push({ text: p, line: l });
    }
  }
  const left = () => bits.filter((b) => !b.used);

  const isJob = (text: string): boolean => !/\d{2}|@|:\s*\p{L}/u.test(text) && text.length < 80 && !legal(text) && text.split(" ").length <= 9 && !asName(text, tr)?.titled && fold(text).split(/[^\p{L}-]+/u).some((w) => JOBS.has(w) || (w.includes("-") && w.split("-").some((x) => JOBS.has(x))) || /(?:leiter|leiterin|berater|beraterin|ingenieur|ingenieurin|referentin|entwickler|entwicklerin|meister|assistentin|manager|managerin)$/.test(w));

  /* ---- where it is ---- */
  const isPost = (b: Bit) => !PAPERS.test(b.text) && POST.some((re) => re.test(b.text));
  const isPlace = (b: Bit) => !PAPERS.test(b.text) && (isPost(b) || (STREET.test(b.text) && /\d/.test(b.text)) || PART_OF_ONE.test(b.text) || where.isCountry(b.text, b.line));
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
        const town = !posts.length && !/\d/.test(b.text) && under(h.line, b.line) && where.isCountry(b.text, b.line);
        if (block.has(b) || between || house || town) { here.add(b); grew = true; }
      }
    }
    const placed = [...here].sort((a, b) => (sameRow(a.line, b.line) ? (a.line === b.line ? bits.indexOf(a) - bits.indexOf(b) : a.line.x - b.line.x) : a.line.y - b.line.y));
    if (posts.length || placed.length > 1 || placed[0].text.split(",").length > 1) { out.address = placed.map((b) => b.text).join(", ").replace(/^\p{L}\s(?=\d)/u, "").replace(/,(?=\p{L})/gu, ", "); for (const b of here) b.used = true; }
  }

  out.country = where.country; out.likely = where.likely;

  /* ---- who it is ---- */
  out.website = sites[0]?.host ?? "";
  for (const s of sites.slice(1)) if (s.host !== out.website) out.rest.push(s.host);
  /** how well any of the card's addresses says this name */
  const fit = (name: string[]): number => Math.max(0, ...known.map((e) => fits(name, e)));
  const home = [...known.map((e) => e.split("@")[1]).filter((d) => !isPublicDomain(d)), out.website].filter(Boolean).map((d) => (homeOf(d) ?? "").split(".")[0].replace(/[^\p{L}\p{N}]/gu, "")).map(fold);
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
    if (i < 1 || (isJob(parts[0]) && !legal(parts[i]) && !ofHome(parts[i]) && fit(parts[i].split(" ")) < 7)) continue;
    b.text = parts.slice(0, i).join(", ");
    bits.splice(k + 1, 0, { text: parts.slice(i).join(", "), line: b.line });
  }
  const take = (b: Bit) => { b.used = true; };
  const free = () => left().filter((b) => !/[\d@]/.test(b.text) && !PAPERS.test(b.text) && !HEADINGS.test(b.text.trim()));
  const byJob = (b: Bit): boolean => free().some((o) => o !== b && isJob(o.text) && near(b.line, o.line));

  interface Who { name: Name; of: Bit[]; fit: number; /** how well it reads as the firm */ own: number; score: number }
  const people: Who[] = [];
  const consider = (text: string, of: Bit[]) => {
    const name = asName(text, tr, fit(text.split(" ")) >= 7);
    if (!name) return;
    const says = fit(name.words), own = ofHome(text), firm = legal(text) ? 20 : own === 2 && says >= 7 ? 0 : [0, 5, 6][own];
    people.push({ name, of, fit: says, own, score: says + (name.titled ? 4 : 0) + (of.some(byJob) ? 3 : 0) - firm });
  };
  for (const b of free()) if (!isJob(b.text)) consider(b.text, [b]);
  // first name and family name, each on a line of its own
  for (const a of free()) for (const b of free()) {
    if (a === b || /\s/.test(a.text) || /\s/.test(b.text) || !(under(a.line, b.line) || (sameRow(a.line, b.line) && a.line.x < b.line.x)) || Math.abs(a.line.h - b.line.h) > a.line.h * 0.3) continue;
    if (fit([a.text, b.text]) >= 7) consider(`${a.text} ${b.text}`, [a, b]);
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
  // ("Sales 020 7946 0111" is a number to ring, not what they do)
  const called = (l: Line) => !numbers.some((n) => n.line === l) || /[|·•,]/.test(l.text) || bits.some((b) => b.used && b.line === l);
  const jobs = free().filter((b) => isJob(b.text) && called(b.line));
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

  /* ---- whose numbers, and whose addresses ---- */
  // what stands by a number says whose it is ("Bookings: Ben", "Ben Ross (assistant)"): unless that's the cardholder, what they do, their firm, or a word for a telephone, the line stays whole
  const theirWords = new Set(wordsOf([out.name, out.job, out.company].join(" ")));
  const isTheirs = (w: string) => theirWords.has(w) || isLabel(w) || BESIDE.has(w);
  const strangers = new Set([...numbers.map((n) => n.line), ...nowhere].filter((l) => bits.some((b) => b.line === l && !b.used && wordsOf(b.text).some((w) => !isTheirs(w)))));
  // (and what only says that it's theirs is no news: "Call Ada on")
  for (const b of bits) if (!b.used && !strangers.has(b.line) && !nowhere.has(b.line) && numbers.some((n) => n.line === b.line) && !helpers.has(b.line)) take(b);
  const main = best && clear ? best : null, blocks = blocksOf(body), isMobile = (x: Found) => MOBILE_SHAPE.test(x.n) || x.kind === "mobile";
  const mobiles = numbers.filter((x) => isMobile(x) && !helpers.has(x.line) && !helped.has(x.line));
  /** a mobile right by this name, and not by the cardholder's */
  const rung = (p: Who) => !p.own && mobiles.some((x) => { const b = blocks.get(x.line)!; return p.of.some((o) => b.includes(o.line)) && !main?.of.some((o) => b.includes(o.line)); });
  /** anybody else with a name here: an address of their own, or a job that isn't the cardholder's */
  const others = people.filter((p) => p !== main && p.own < 2 && !p.of.some((b) => b.used || main?.of.includes(b)) && !legal(p.of[0].text) && !p.of.some((b) => helpers.has(b.line))
    && (rung(p) || personal.some((e) => fits(p.name.words, e) >= 7 && !(main && fits(main.name.words, e) >= 7)) || (!p.own && free().some((o) => isJob(o.text) && !p.of.includes(o) && (o.line === p.of[0].line || under(p.of[p.of.length - 1].line, o.line))))));
  // (with no cardholder, one person who might be it isn't somebody else)
  const also = main || others.length > 1 ? others : [];
  const listed = new Set<Who>();
  const on = (l: Line, p: Who) => p.of.some((b) => b.line === l);
  /** whose address is it, by its name? */
  const named = (e: string): Who | null => { const to = [...(main ? [main] : []), ...also].map((p) => ({ p, n: fits(p.name.words, e) })).filter((x) => x.n >= 4).sort((a, b) => b.n - a.n); return to[0] && to[0].n !== to[1]?.n ? to[0].p : null; };
  const mailsOn = (l: Line) => mails.filter((m) => m.line === l && personal.includes(m.email));
  /** "theirs": the cardholder's, or the firm's. Null: nobody can say. */
  const ownerOf = (l: Line, mobile: boolean): "theirs" | Who | null => {
    const mine = (p: Who | null | undefined) => (p === main && p ? "theirs" : p ?? null);
    if (!also.length) return "theirs";
    const here = [...(main ? [main] : []), ...also].filter((p) => on(l, p));
    if (here.length) return here.length > 1 ? null : mine(here[0]);
    const addressed = [...new Set(mailsOn(l).map((m) => named(m.email)))];
    if (addressed.length === 1 && addressed[0]) return mine(addressed[0]);
    // the lines of its block, as who's named and what can be rung or written to, by turns
    const turns: { who: Who | null; lines: Line[] }[] = [];
    for (const o of blocks.get(l) ?? [l]) {
      const who = [...(main ? [main] : []), ...also].find((p) => on(o, p)) ?? null;
      if (!who && !numbers.some((n) => n.line === o) && !mails.some((m) => m.line === o)) continue;
      const last = turns[turns.length - 1];
      if (last && last.who === who) last.lines.push(o); else turns.push({ who, lines: [o] });
    }
    const i = turns.findIndex((t) => t.lines.includes(l)), by = [...new Set(turns[i].lines.flatMap(mailsOn).map((m) => named(m.email)).filter((p): p is Who => !!p))], names = [...new Set(turns.map((t) => t.who).filter((p): p is Who => !!p))];
    const beside = !names.length ? null : names.length === 1 ? names[0] : turns[0].who ? turns[i - 1]?.who ?? null : turns[turns.length - 1].who ? turns[i + 1]?.who ?? null : null;
    if (by.length === 1 && (!beside || beside === by[0])) return mine(by[0]);
    if (!by.length && beside) return mine(beside);
    // (a number that's over everybody, or in a corner of its own, is the firm's; a mobile never is)
    return !by.length && !mobile && (!names.length || !i) ? "theirs" : null;
  };
  /** Not the cardholder's, or not surely: as it's printed, with the name beside it. */
  const aside = (l: Line, printed: string, whose: Who | null) => {
    if (helpers.has(l)) { out.rest.push(l.text); return; }
    if (whose) { listed.add(whose); if (on(l, whose)) { out.rest.push(l.text); bits.filter((b) => b.line === l).forEach(take); return; } }
    out.rest.push(whose ? `${whose.name.text}: ${printed}` : printed);
  };
  // (a second address that isn't by any name, and two mobiles: one of them may well be that other person's)
  const stray = !!main && mobiles.length > 1 && personal.some((e) => fits(main.name.words, e) >= 4) && personal.some((e) => fits(main.name.words, e) < 4 && !named(e));
  const rank = (x: Found) => (MOBILE_SHAPE.test(x.n) ? 0 : x.kind === "mobile" ? 1 : 2), theirs: Found[] = [], leftMails: typeof mails = [];
  for (const l of strangers) { out.rest = out.rest.filter((x) => !l.text.includes(x.replace(/^Fax /, ""))); out.rest.push(l.text); bits.filter((b) => b.line === l).forEach(take); }
  for (const x of numbers) { if (strangers.has(x.line)) continue; if (helped.has(x.line)) { out.rest.push(`${helped.get(x.line)}: ${x.printed}`); continue; } const whose = helpers.has(x.line) || (stray && isMobile(x)) ? null : ownerOf(x.line, isMobile(x)); if (whose === "theirs") theirs.push(x); else aside(x.line, x.printed, whose); }
  out.phones = [...new Set(theirs.sort((a, b) => rank(a) - rank(b)).map((x) => x.n))].slice(0, 4);
  // the address that says the name. One is theirs unless it's plainly somebody else's; of several, the only one that fits
  const unclaimed = personal.filter((e) => mails.some((m) => m.email === e && !helpers.has(m.line) && (!strangers.has(m.line) || (main && fits(main.name.words, e) >= 4)) && (!helped.has(m.line) || (main && fits(main.name.words, e) >= 4))) && !also.includes(named(e)!)), fitting = main ? unclaimed.filter((e) => fits(main.name.words, e) >= 4) : [];
  const role = mails.find((m) => isRoleAddress(m.email) && !helpers.has(m.line) && !strangers.has(m.line))?.email ?? "";
  out.email = personal.length > 1 ? (fitting.length === 1 ? fitting[0] : "") : unclaimed[0] ?? role;
  for (const m of mails) if (m.email !== out.email && !leftMails.some((x) => x.email === m.email)) leftMails.push(m);
  for (const m of leftMails) { if (strangers.has(m.line)) continue; if (helped.has(m.line) && named(m.email) !== main) { out.rest.push(`${helped.get(m.line)}: ${m.email}`); continue; } const whose = helpers.has(m.line) || isRoleAddress(m.email) ? null : also.length ? ownerOf(m.line, false) : null; aside(m.line, m.email, whose === "theirs" ? null : named(m.email) === main ? whose : named(m.email) ?? whose); }
  for (const l of helpers.keys()) out.rest.push(l.text);
  for (const p of listed) p.of.forEach(take);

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
