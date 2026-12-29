// ============================================================
// KANBO CRM — which emails and meetings belong in the CRM, whose they are,
// and who they're with. Pure rules; serverSync.ts does the reading and
// writing.
//
//   Left out altogether: drafts, spam, chats, newsletters and mailing lists,
//   automatic senders (noreply@ and the like), anything only between
//   teammates, and anyone on the block list.
//   Calendar events marked private: nothing is kept.
//   People on the protected list: who and when are kept, never the subject,
//   and the row is marked, so only its owner sees more than that.
//   Someone the workspace has forgotten isn't kept again.
//   Records are made for people your team has written to or met ("selective"),
//   for everyone who writes ("all"), or for nobody ("none").
// ============================================================
import { googleAttendees, microsoftAttendees } from "../attendees.ts";
import { cleanLine, isEmail, type Addr } from "../mailGmail.ts";
import type { MailMeta } from "./gmail.ts";
import type { CrmSettings, Id, Interaction, IsoTime, MeetingAnswer, Member, NameValue, ShareLevel } from "./types.ts";
import { personName, unname } from "./values.ts";

// ---------- domains ----------
/** Mailbox providers anyone can sign up to: an address there says nothing about where someone works. */
export const PUBLIC_DOMAINS: ReadonlySet<string> = new Set(`
gmail.com googlemail.com google.com outlook.com hotmail.com live.com msn.com passport.com windowslive.com outlook.fr outlook.de outlook.es outlook.it outlook.jp outlook.pt outlook.ie outlook.be outlook.dk outlook.at outlook.kr outlook.sa outlook.cz outlook.hu outlook.in outlook.sk outlook.ph outlook.cl outlook.com.au outlook.com.br outlook.com.tr outlook.com.gr outlook.com.vn outlook.com.ar outlook.co.id outlook.co.th
hotmail.co.uk hotmail.fr hotmail.de hotmail.it hotmail.es hotmail.nl hotmail.be hotmail.se hotmail.no hotmail.dk hotmail.fi hotmail.ca hotmail.gr hotmail.ch hotmail.at hotmail.co.jp hotmail.co.nz hotmail.co.za hotmail.com.au hotmail.com.br hotmail.com.ar hotmail.com.tr hotmail.com.mx hotmail.com.hk
live.co.uk live.fr live.de live.it live.nl live.be live.se live.no live.dk live.ca live.ie live.at live.cn live.jp live.co.za live.com.au live.com.mx live.com.pt live.com.ar live.com.sg
yahoo.com yahoo.co.uk yahoo.fr yahoo.de yahoo.it yahoo.es yahoo.ie yahoo.ca yahoo.se yahoo.no yahoo.dk yahoo.gr yahoo.pl yahoo.ro yahoo.co.in yahoo.in yahoo.co.jp yahoo.co.id yahoo.co.nz yahoo.co.za yahoo.co.kr yahoo.co.th yahoo.com.au yahoo.com.br yahoo.com.ar yahoo.com.mx yahoo.com.hk yahoo.com.sg yahoo.com.ph yahoo.com.tw yahoo.com.tr yahoo.com.vn yahoo.com.my yahoo.com.co yahoo.com.pe yahoo.com.cn yahoo.cn ymail.com rocketmail.com myyahoo.com
icloud.com me.com mac.com privaterelay.appleid.com
aol.com aol.co.uk aol.fr aol.de aol.it aim.com verizon.net netscape.net compuserve.com cs.com
proton.me protonmail.com protonmail.ch pm.me tutanota.com tutanota.de tutamail.com tuta.io tuta.com keemail.me
fastmail.com fastmail.fm fastmail.co.uk fastmail.net sent.com zoho.com zohomail.com zohomail.eu mailfence.com hushmail.com hush.com runbox.com startmail.com posteo.de posteo.net mailbox.org disroot.org riseup.net hey.com duck.com mozmail.com simplelogin.com simplelogin.io anonaddy.com anonaddy.me addy.io skiff.com ctemplar.com
gmx.com gmx.net gmx.de gmx.at gmx.ch gmx.fr gmx.co.uk gmx.us web.de t-online.de freenet.de arcor.de email.de online.de mail.de 1und1.de vodafone.de vodafonemail.de unitybox.de kabelmail.de
mail.com email.com usa.com post.com europe.com consultant.com engineer.com writeme.com techie.com dr.com iname.com myself.com cheerful.com accountant.com lawyer.com linuxmail.org inbox.com lycos.com lycos.co.uk excite.com rediffmail.com rediff.com sify.com indiatimes.com in.com
btinternet.com btopenworld.com btconnect.com bt.com talk21.com talktalk.net talktalk.co.uk tiscali.co.uk lineone.net sky.com virginmedia.com virgin.net ntlworld.com blueyonder.co.uk plus.com plusnet.com plus.net o2.co.uk o2mail.co.uk ee.co.uk orange.net orangehome.co.uk freeserve.co.uk wanadoo.co.uk fsmail.net fsnet.co.uk fsworld.co.uk uwclub.net zen.co.uk supanet.com madasafish.com onetel.com onetel.net tesco.net pipex.com dsl.pipex.com globalnet.co.uk waitrose.com which.net clara.co.uk clara.net demon.co.uk aol.net
eircom.net iol.ie indigo.ie oceanfree.net
orange.fr wanadoo.fr free.fr sfr.fr neuf.fr laposte.net bbox.fr numericable.fr club-internet.fr aliceadsl.fr voila.fr noos.fr cegetel.net
libero.it virgilio.it tin.it alice.it tiscali.it iol.it inwind.it fastwebnet.it email.it tim.it poste.it pec.it legalmail.it arubapec.it
telefonica.net movistar.es ono.com terra.es ya.com orange.es
sapo.pt mail.telepac.pt telepac.pt netcabo.pt clix.pt
ziggo.nl kpnmail.nl kpnplanet.nl planet.nl hetnet.nl home.nl upcmail.nl chello.nl xs4all.nl casema.nl quicknet.nl telfort.nl tele2.nl zonnet.nl telenet.be skynet.be proximus.be scarlet.be
bluewin.ch hispeed.ch sunrise.ch chello.at aon.at a1.net inode.at utanet.at
telia.com spray.se bredband.net comhem.se tele2.se online.no broadpark.no getmail.no frisurf.no jubii.dk tdcadsl.dk stofanet.dk mail.dk youmail.dk webspeed.dk elisanet.fi kolumbus.fi luukku.com suomi24.fi saunalahti.fi pp.inet.fi
wp.pl o2.pl onet.pl onet.eu op.pl interia.pl interia.eu poczta.fm poczta.onet.pl tlen.pl gazeta.pl vp.pl autograf.pl buziaczek.pl
seznam.cz email.cz centrum.cz atlas.cz post.cz volny.cz azet.sk centrum.sk zoznam.sk pobox.sk freemail.hu citromail.hu t-online.hu indamail.hu abv.bg mail.bg dir.bg otenet.gr forthnet.gr hol.gr in.gr mailbox.gr
mail.ru bk.ru inbox.ru list.ru internet.ru yandex.ru yandex.com ya.ru yandex.ua yandex.kz rambler.ru lenta.ru ukr.net i.ua meta.ua bigmir.net tut.by inbox.lv one.lt online.ee mail.ee hot.ee
comcast.net att.net sbcglobal.net bellsouth.net ameritech.net pacbell.net swbell.net prodigy.net cox.net charter.net spectrum.net rr.com roadrunner.com twc.com brighthouse.com earthlink.net mindspring.com juno.com netzero.net netzero.com optonline.net optimum.net suddenlink.net windstream.net frontier.com frontiernet.net centurylink.net centurytel.net embarqmail.com q.com qwest.net cableone.net mchsi.com wowway.com tds.net hughes.net peoplepc.com cableamerica.com atlanticbb.net zoominternet.net
rogers.com shaw.ca bell.net sympatico.ca telus.net videotron.ca cogeco.ca eastlink.ca sasktel.net mts.net nb.sympatico.ca
bigpond.com bigpond.net.au bigpond.com.au optusnet.com.au iinet.net.au tpg.com.au internode.on.net westnet.com.au dodo.com.au adam.com.au iprimus.com.au netspace.net.au exemail.com.au xtra.co.nz slingshot.co.nz orcon.net.nz vodafone.co.nz clear.net.nz paradise.net.nz
mweb.co.za telkomsa.net webmail.co.za vodamail.co.za iafrica.com
uol.com.br bol.com.br terra.com.br ig.com.br globo.com globomail.com r7.com oi.com.br zipmail.com.br prodigy.net.mx terra.com fibertel.com.ar arnet.com.ar speedy.com.ar ciudad.com.ar
qq.com vip.qq.com foxmail.com 163.com 126.com yeah.net sina.com sina.cn sohu.com 139.com 189.cn 21cn.com tom.com aliyun.com wo.cn naver.com hanmail.net daum.net kakao.com nate.com docomo.ne.jp ezweb.ne.jp softbank.ne.jp i.softbank.jp au.com nifty.com biglobe.ne.jp ocn.ne.jp so-net.ne.jp excite.co.jp goo.jp infoseek.jp
singnet.com.sg starhub.net.sg pacific.net.sg streamyx.com tm.net.my hinet.net seed.net.tw pchome.com.tw netvigator.com
walla.com walla.co.il bezeqint.net netvision.net.il 012.net.il 013.net emirates.net.ae eim.ae mynet.com superonline.com ttmail.com
mailinator.com guerrillamail.com 10minutemail.com tempmail.com temp-mail.org yopmail.com trashmail.com sharklasers.com getnada.com maildrop.cc dispostable.com throwawaymail.com
`.split(/\s+/).filter(Boolean));

export const domainOf = (email: string): string => email.slice(email.lastIndexOf("@") + 1).trim().toLowerCase();
/** Is this somewhere anyone can have an address? (a company's own domain isn't) */
export function isPublicDomain(domain: string): boolean {
  const d = domain.toLowerCase().replace(/^www\./, "");
  return !d.includes(".") || PUBLIC_DOMAINS.has(d) || /(^|\.)(calendar\.google\.com|resource\.calendar\.google\.com|googlegroups\.com|onmicrosoft\.com|appspotmail\.com|amazonses\.com|mailgun\.org|sendgrid\.net|mcsv\.net)$/.test(d);
}
const SECOND = new Set(["co", "com", "org", "net", "gov", "ac", "edu", "ltd", "plc", "me", "or", "ne", "go", "gob", "nhs", "sch"]);
/** The part of a host a company registers: "mail.eu.acme.co.uk" → "acme.co.uk". */
export function registrable(domain: string): string {
  const p = domain.toLowerCase().replace(/\.$/, "").split(".");
  if (p.length <= 2) return p.join(".");
  const two = p[p.length - 1].length === 2 && SECOND.has(p[p.length - 2]);
  return p.slice(two ? -3 : -2).join(".");
}
/** Where someone works, from their address; null for a public provider. */
export function workDomain(email: string): string | null {
  const d = domainOf(email);
  if (!d || isPublicDomain(d)) return null;
  const r = registrable(d);
  return isPublicDomain(r) ? null : r;
}
/** "blue-harbour.co.uk" → "Blue Harbour": a first name for a company until someone, or its website, gives the real one. */
export function companyNameFrom(domain: string): string {
  const label = registrable(domain).split(".")[0].replace(/^(www|get|try|join|hello)-/, "");
  const words = label.split(/[-_]+/).filter(Boolean).map((w) => (w.length <= 3 && !/[aeiouy]/i.test(w) ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1)));
  return words.join(" ") || domain;
}

// ---------- addresses ----------
const AUTOMATED = /^(no|do|dont|not|please-do)?[-_.+]*(not?[-_.]*)?re(ply|spond)[-_.+]*(to)?[-_.]*(no|not|me)?\d*$|no[-_.]?reply|do[-_.]?not[-_.]?re|dont[-_.]?reply|^(mailer[-_.]?daemon|mail[-_.]?daemon|postmaster|daemon|root|nobody|abuse|hostmaster)$|^bounces?([-_.+=]|$)|[-_.+]bounces?$|^(auto|automated|automailer|robot|bot|system|server|cron|noc)([-_.]|$)|^(notif(y|ication|ications)|alerts?|updates?|digest|news(letters?)?|mailings?|mailer|marketing|promo(tions?)?|offers|campaigns?|announce(ments)?|broadcast|unsubscribe|subscriptions?|receipts?|statements?|e?billing-?noreply|calendar-notification|drive-shares.*|comments-noreply|invitations?|messages-noreply|security-noreply|feedback-?noreply)([-_.+]|$)/i;
/** Written by a machine: never a person to keep in touch with. */
export function isAutomatedAddress(email: string): boolean {
  const local = email.slice(0, email.lastIndexOf("@"));
  if (/^(reply|respond)$/i.test(local)) return false;
  if (AUTOMATED.test(local)) return true;
  // one-off routing addresses: "reply+a8f0c2…@", long runs of hex, encoded senders
  return /^(reply|r|re|m|e|b|bounce|msg|ticket|case)[+-][a-z0-9_=-]{12,}$/i.test(local) || /[0-9a-f]{20,}/i.test(local) || local.length > 64 || /=.+\.(com|net|org|co|io)$/i.test(local);
}
/** A shared address ("info@"): worth a record once someone on the team writes to it, not just because it wrote to you. */
export const isRoleAddress = (email: string): boolean =>
  /^(info|hello|hi|contact|contactus|enquiries|enquiry|inquiries|office|admin|administrator|reception|team|sales|support|help|helpdesk|service|services|customerservice|customercare|care|accounts?|accounting|finance|billing|invoices?|invoicing|payments?|orders?|bookings?|reservations?|hr|jobs|careers|recruitment|press|media|pr|legal|privacy|webmaster|web|shop|store|studio|events?|membership|members|partners|partnerships|community|feedback|mail|email)$/i.test(email.slice(0, email.lastIndexOf("@")));

/** An address or a domain ("acme.com", "@acme.com", "*.acme.com") matches an email address, subdomains included. */
export function listed(list: readonly string[], email: string): boolean {
  const e = email.toLowerCase(), d = domainOf(e);
  return list.some((raw) => {
    const x = raw.trim().toLowerCase().replace(/^\*?[@.]/, "").replace(/^https?:\/\/(www\.)?/, "").replace(/\/.*$/, "");
    return !!x && (x.includes("@") ? e === x : d === x || d.endsWith(`.${x}`));
  });
}

// ---------- who's who ----------
export interface Directory {
  /** a teammate's address → their id */
  members: Map<string, Id>;
  /** the team's own domains */
  internal: Set<string>;
  block: readonly string[]; protect: readonly string[];
  /** addresses the workspace was asked to forget, as far as they've been looked up (serverDirectory.ts) */
  forgotten?: ReadonlySet<string>;
}
/** `more`: one mailbox's own keep-out list, and other addresses teammates write from. */
export function directory(members: readonly Member[], mailboxes: readonly { userId: Id; address: string; sendAs?: readonly { address: string }[] }[], settings: Pick<CrmSettings, "blockList" | "protectedList">,
  more: { block?: readonly string[]; aliases?: readonly { address: string; userId: Id }[] } = {}): Directory {
  const map = new Map<string, Id>();
  for (const m of members) if (m.email) map.set(m.email.toLowerCase(), m.id);
  for (const b of mailboxes) map.set(b.address.toLowerCase(), b.userId);
  const count = new Map<string, number>();
  const guests = new Set(members.filter((m) => m.role === "guest").map((m) => m.id));
  const seen = new Set<string>();
  for (const [email, id] of map) {
    const d = workDomain(email);
    if (!d || guests.has(id) || seen.has(`${id} ${d}`)) continue;
    seen.add(`${id} ${d}`);
    const lead = members.find((m) => m.id === id)?.role;
    // one teammate from elsewhere (a contractor on their client's domain) doesn't make that client internal
    count.set(d, (count.get(d) ?? 0) + (lead === "owner" || lead === "admin" ? 2 : 1));
  }
  // another address someone writes from is theirs, but it doesn't make its domain the team's: they may write for a client
  for (const a of [...mailboxes.flatMap((b) => (b.sendAs ?? []).map((x) => ({ address: x.address, userId: b.userId }))), ...more.aliases ?? []]) { const e = a.address.toLowerCase(); if (!map.has(e)) map.set(e, a.userId); }
  return { members: map, internal: new Set([...count].filter(([, n]) => n >= 2).map(([d]) => d)), block: [...settings.blockList ?? [], ...more.block ?? []], protect: settings.protectedList ?? [] };
}
export type AddressKind = "teammate" | "internal" | "blocked" | "automated" | "outside";
export function classify(email: string, dir: Directory): AddressKind {
  const e = email.toLowerCase();
  if (dir.members.has(e)) return "teammate";
  if (dir.forgotten?.has(e) || listed(dir.block, e)) return "blocked";
  if (dir.internal.has(registrable(domainOf(e)))) return "internal";
  if (isAutomatedAddress(e)) return "automated";
  return "outside";
}

// ---------- email ----------
export type Participant = Interaction["participants"][number];
/** One interaction, before it has records or a row. */
export interface Fact {
  /** the same for everyone who has it: by Message-ID or iCalUID */
  key: string;
  kind: "email" | "meeting"; direction: "in" | "out" | null;
  at: IsoTime; endsAt: IsoTime | null; title: string | null;
  threadId: string | null; userId: Id;
  participants: Participant[];
  /** outside people worth linking a record to */
  people: Addr[];
  /** those who may get a new record, when settings allow */
  wanted: Addr[];
  /** someone in it is on the protected list */
  protected: boolean;
  /** meetings: the video link, and where it is */
  joinUrl?: string | null; place?: string | null;
}
/** More than this many people is an announcement: nobody gets a record from it. */
export const CROWD = 20;

const uniqueAddr = (list: readonly Addr[]): Addr[] => {
  const out = new Map<string, Addr>();
  for (const a of list) {
    const email = a.email.toLowerCase();
    const have = out.get(email);
    if (!have) out.set(email, { name: a.name ?? "", email });
    else if (!have.name && a.name) have.name = a.name;
  }
  return [...out.values()];
};

/** Google Groups rewrites a sender as "Jane via Sales" <sales@ours>: the person is in Reply-To. */
function realSender(m: MailMeta, dir: Directory): Addr | null {
  if (m.from && m.replyTo && / via /i.test(m.from.name) && classify(m.from.email, dir) !== "outside" && classify(m.replyTo.email, dir) === "outside") {
    return { email: m.replyTo.email, name: m.replyTo.name || m.from.name.replace(/^'|'? via .*$/gi, "").trim() };
  }
  return m.from;
}

/** A title without whoever the workspace has forgotten (0062, crm_forget, did the same to what was already here): their address, and the name
 *  they go by there, or half of it when nobody else on it is called that. */
function unnamed(title: string, all: readonly Addr[], dir: Directory): string {
  const gone = all.filter((a) => dir.forgotten?.has(a.email.toLowerCase()));
  if (!gone.length) return title;
  const letters = (s: string) => s.toLowerCase().split(/[^\p{L}\p{N}]+/u), rest = new Set(all.filter((a) => !gone.includes(a)).flatMap((a) => letters(a.name)));
  const words = gone.flatMap((a) => [a.email, a.name.trim(), ...[nameFor(a), nameFor({ email: a.email, name: "" })].flatMap((n) => [n.full, ...[n.first, n.last].filter((w) => !rest.has(w.toLowerCase()))])]).filter((w) => w.length >= 3);
  return unname(title, words);
}

/** A message → its fact, or null when it doesn't belong in the CRM. `owner` is whose mailbox it was read from. */
export function readEmail(m: MailMeta, owner: { userId: Id; address: string }, dir: Directory, creation: CrmSettings["recordCreation"]): Fact | null {
  if (m.draft || m.junk || m.chat || !m.at || Date.parse(m.at) <= 0) return null;
  const from = realSender(m, dir);
  if (!from || !isEmail(from.email)) return null;
  const sender = classify(from.email, dir);
  // what this mailbox sent is its owner's, whichever of their addresses it went from
  const out = m.sent || sender === "teammate" || from.email.toLowerCase() === owner.address.toLowerCase();
  if (!out && sender !== "outside") return null;
  // our own group's address adds list headers to a customer's email: that's still a customer's email
  const ownList = !!m.listId && [...dir.internal].some((d) => m.listId.includes(d));
  if (!out && ((m.bulk && !ownList) || m.autoReply || m.bounceOf)) return null;
  if (out && m.autoReply) return null;

  const others = uniqueAddr([...m.to, ...m.cc]).filter((a) => isEmail(a.email) && !(out && a.email === from.email.toLowerCase()));
  const outside = uniqueAddr([...(out ? [] : [from]), ...others]).filter((a) => classify(a.email, dir) === "outside");
  if (!outside.length) return null;
  // (someone kept out on purpose, that is: a person who was forgotten is only left off it)
  const blocked = [from, ...others].some((a) => listed(dir.block, a.email));
  if (blocked && outside.length <= 1 && !out) return null;

  const crowd = outside.length > CROWD;
  const wanted = crowd || creation === "none" ? []
    : out ? outside
    : creation === "all" ? outside.filter((a) => !isRoleAddress(a.email)) : [];
  const participants: Participant[] = [
    { email: from.email.toLowerCase(), name: from.name, role: "from" as const },
    ...uniqueAddr(m.to).filter((a) => isEmail(a.email)).slice(0, 50).map((a) => ({ email: a.email, name: a.name, role: "to" as const })),
    ...uniqueAddr(m.cc).filter((a) => isEmail(a.email)).slice(0, 50).map((a) => ({ email: a.email, name: a.name, role: "cc" as const })),
  ].filter((p) => classify(p.email, dir) !== "blocked");
  const hush = [from, ...others].some((a) => listed(dir.protect, a.email));
  return {
    key: `m:${m.messageId ? m.messageId.toLowerCase() : `${owner.address.toLowerCase()}:${m.id}`}`,
    kind: "email", direction: out ? "out" : "in",
    at: m.at, endsAt: null, title: hush ? null : unnamed(m.subject, [from, ...others], dir) || "(No subject)",
    threadId: m.threadId || null,
    userId: out && !m.sent ? dir.members.get(from.email.toLowerCase()) ?? owner.userId : owner.userId,
    participants, people: crowd ? outside.slice(0, 50) : outside, wanted, protected: hush,
  };
}
/** An answer from a person: what ends a sequence. (An out-of-office isn't one.) */
export function isRealReply(m: MailMeta, dir: Directory): boolean {
  return !m.sent && !m.draft && !m.junk && !m.autoReply && !m.bounceOf && !!m.from && !dir.members.has(m.from.email.toLowerCase()) && !(m.bulk && !m.listId && isAutomatedAddress(m.from.email));
}

// ---------- meetings ----------
export interface CalEvent {
  id: string; iCalUid: string; /** a repeating meeting's own slot */ occurrence: string | null;
  start: IsoTime; end: IsoTime; allDay: boolean; title: string;
  cancelled: boolean; /** by the calendar's owner */ declined: boolean; /** marked private */ hidden: boolean; createdAt: IsoTime | null;
  attendees: { email: string; name: string; organizer?: boolean; declined?: boolean; response?: MeetingAnswer }[];
  /** to join it by video, and where it is */
  joinUrl: string | null; place: string | null;
}
const s = (v: unknown) => (typeof v === "string" ? v : "");
/** A link to join a call, when it's one of the video services people know: anything else in an invitation could go anywhere. */
export function joinLink(...from: unknown[]): string | null {
  for (const v of from) for (const raw of s(v).slice(0, 5000).match(/https:\/\/[^\s<>"']+/gi) ?? []) {
    let u: URL;
    try { u = new URL(raw.replace(/[.,;)\]]+$/, "")); } catch { continue; }
    if (u.username || u.password || u.port) continue;
    if (/^(meet\.google\.com|(?:[\w-]+\.)*zoom\.us|(?:[\w-]+\.)*zoomgov\.com|teams\.microsoft\.com|teams\.live\.com|(?:[\w-]+\.)*webex\.com)$/i.test(u.hostname) && u.pathname.length > 1 && u.href.length <= 2000) return u.href;
  }
  return null;
}
const placeOf = (v: unknown, join: string | null): string | null => { const p = cleanLine(s(v), 500); return !p || (join && joinLink(p) && /^\S+$/.test(p)) ? null : p; };
const ANSWERS: Record<string, MeetingAnswer> = { accepted: "accepted", organizer: "accepted", declined: "declined", tentative: "tentative", tentativelyaccepted: "tentative", needsaction: "none", notresponded: "none", none: "none" };
/** Each attendee with their answer. attendees.ts, shared with the calendar, says who; this says what they said. */
const withAnswers = <T extends { email: string }>(list: T[], answers: [unknown, unknown][]): (T & { response?: MeetingAnswer })[] => {
  const by = new Map(answers.map(([email, said]) => [s(email).trim().toLowerCase(), ANSWERS[s(said).toLowerCase()]]));
  return list.map((a) => { const response = by.get(a.email); return response ? { ...a, response } : a; });
};
export function googleEvent(e: Record<string, unknown>): CalEvent | null {
  const start = e.start as { dateTime?: string; date?: string } | undefined, end = e.end as { dateTime?: string; date?: string } | undefined;
  const orig = e.originalStartTime as { dateTime?: string; date?: string } | undefined;
  const cancelled = e.status === "cancelled";
  const at = (t: typeof start) => (t?.dateTime ? new Date(t.dateTime).toISOString() : t?.date ? `${t.date}T00:00:00.000Z` : "");
  if (!cancelled && (!at(start) || !at(end))) return null;
  // focus time, out of office, working location and birthdays aren't meetings
  if (["outOfOffice", "focusTime", "workingLocation", "birthday"].includes(s(e.eventType))) return null;
  const points = (e.conferenceData as { entryPoints?: { entryPointType?: string; uri?: string }[] } | undefined)?.entryPoints;
  const joinUrl = joinLink(e.hangoutLink, ...(Array.isArray(points) ? points : []).filter((p) => p?.entryPointType === "video").map((p) => p.uri), e.location);
  return {
    joinUrl, place: placeOf(e.location, joinUrl),
    // a cancelled date can arrive with no iCalUID: Google makes them from the event's (or its whole series') own id
    id: s(e.id), iCalUid: s(e.iCalUID) || `${s(e.recurringEventId) || s(e.id)}@google.com`, occurrence: e.recurringEventId ? at(orig) || at(start) : null,
    start: at(start), end: at(end), allDay: !!start?.date && !start?.dateTime,
    title: cleanLine(s(e.summary), 500), cancelled, hidden: e.visibility === "private" || e.visibility === "confidential", createdAt: s(e.created) || null,
    attendees: withAnswers(googleAttendees(e), (Array.isArray(e.attendees) ? e.attendees as Record<string, unknown>[] : []).map((a) => [a?.email, a?.responseStatus])),
    declined: Array.isArray(e.attendees) && (e.attendees as { self?: boolean; responseStatus?: string }[]).some((a) => a?.self === true && a.responseStatus === "declined"),
  };
}
export function microsoftEvent(e: Record<string, unknown>): CalEvent | null {
  const at = (t: unknown) => { const v = s((t as { dateTime?: string } | undefined)?.dateTime); return v ? new Date(/[zZ]|[+-]\d\d:\d\d$/.test(v) ? v : `${v.replace(/(\.\d{3})\d+$/, "$1")}Z`).toISOString() : ""; };
  const start = at(e.start), end = at(e.end);
  const cancelled = e.isCancelled === true;
  if (!cancelled && (!start || !end)) return null;
  const where = (e.location as { displayName?: string } | undefined)?.displayName;
  const joinUrl = joinLink((e.onlineMeeting as { joinUrl?: string } | undefined)?.joinUrl, e.onlineMeetingUrl, where);
  return {
    joinUrl, place: placeOf(where, joinUrl),
    id: s(e.id), iCalUid: s(e.iCalUId) || s(e.id), occurrence: e.type === "occurrence" || e.type === "exception" ? start : null,
    start, end, allDay: e.isAllDay === true, title: cleanLine(s(e.subject), 500), cancelled, hidden: e.sensitivity === "private" || e.sensitivity === "confidential",
    createdAt: s(e.createdDateTime) || null,
    attendees: withAnswers(microsoftAttendees(e), (Array.isArray(e.attendees) ? e.attendees as Record<string, unknown>[] : []).map((a) => [(a?.emailAddress as { address?: string } | undefined)?.address, (a?.status as { response?: string } | undefined)?.response])),
    declined: (e.responseStatus as { response?: string } | undefined)?.response === "declined",
  };
}
export const eventKey = (e: Pick<CalEvent, "iCalUid" | "occurrence">) => `e:${e.iCalUid.toLowerCase()}${e.occurrence ? `:${e.occurrence}` : ""}`;
/** An event → its fact; null when it isn't a meeting with someone outside, is cancelled or marked private, or its owner declined. */
export function readMeeting(e: CalEvent, owner: { userId: Id; address: string }, dir: Directory, creation: CrmSettings["recordCreation"]): Fact | null {
  if (e.cancelled || e.declined || e.hidden) return null;
  const mine = (email: string) => email.toLowerCase() === owner.address.toLowerCase() || dir.members.get(email.toLowerCase()) === owner.userId;
  const here = e.attendees.filter((a) => isEmail(a.email));
  if (here.some((a) => mine(a.email) && a.declined)) return null;
  const outside = uniqueAddr(here.filter((a) => !a.declined && !/resource\.calendar\.google\.com$/i.test(a.email)).map((a) => ({ name: a.name, email: a.email }))).filter((a) => classify(a.email, dir) === "outside");
  if (!outside.length) return null;
  const crowd = outside.length > CROWD;
  const hush = here.some((a) => listed(dir.protect, a.email));
  return {
    key: eventKey(e), kind: "meeting", direction: null, at: e.start, endsAt: e.end,
    title: hush ? null : unnamed(e.title, here, dir) || "(No title)", threadId: null, userId: owner.userId,
    participants: here.filter((a) => classify(a.email, dir) !== "blocked").slice(0, 60).map((a) => ({ email: a.email.toLowerCase(), name: cleanLine(a.name, 120), ...(a.organizer ? { role: "organizer" as const } : {}), ...(a.response ? { response: a.response } : {}) })),
    people: outside.slice(0, 50), wanted: crowd || creation === "none" ? [] : outside,
    protected: hush, joinUrl: hush ? null : e.joinUrl, place: hush ? null : e.place,
  };
}

// ---------- making records ----------
/** A name from an address book entry. An address, "Info" or a company in brackets isn't a name. */
export function nameFor(a: Addr): NameValue {
  const raw = cleanLine(a.name, 200).replace(/^['"]+|['"]+$/g, "").replace(/\s+(via|from|at|@|\||-|–)\s+.+$/i, "").replace(/\s*\([^)]*\)\s*$/, "").trim();
  return personName(raw && !raw.includes("@") ? raw : a.email);
}
const RANK: Record<ShareLevel, number> = { metadata: 0, subject: 1, full: 2 };
/** The more private of two. */
export const lessShared = (a: ShareLevel, b: ShareLevel): ShareLevel => (RANK[a] <= RANK[b] ? a : b);

/** Gmail's search for everything with these people (or domains), leaving out what's never read. */
export const gmailSearch = (after: Date, who: readonly string[] = [], before?: Date): string => {
  const people = who.length ? `{${who.flatMap((w) => [`from:${w}`, `to:${w}`, `cc:${w}`]).join(" ")}} ` : "";
  return `${people}after:${Math.floor(after.getTime() / 1000)}${before ? ` before:${Math.floor(before.getTime() / 1000)}` : ""} -in:chats -in:drafts -in:spam -in:trash`;
};
