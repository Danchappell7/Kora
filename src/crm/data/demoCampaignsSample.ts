/* ============================================================
   KANBO CRM demo — an example of Campaigns: a small group of studios,
   Northwind, with two brands, four hundred people and a few months of
   newsletters. Everybody and everything here is invented, and every
   address is on an .example domain. What happened to each email comes
   from the demo's own sending (demoCampaigns.ts), run in the past, so
   the report, the people and the counts always agree.
   ============================================================ */
import type { Block, Brand, Content, Design, Theme, Totals } from "../../../supabase/functions/_shared/campaigns/types";
import { fold } from "../../../supabase/functions/_shared/crm/values";
import { blankCampaign, demoRecords, freeze, nextId, sayNo, startCampaign, workCampaigns, type CampaignsState, type DemoBase, type DemoCampaign, type DemoContact } from "./demoCampaigns";
import { demoPick, type Space } from "./demoState";
import { wave3State } from "./demoWave3";

const DAY = 86_400_000, HOUR = 3_600_000;
const FIRST = "Amelia,Oliver,Priya,George,Isla,Tom,Aisha,Harry,Freya,Callum,Nadia,Jack,Grace,Samir,Zoë,Rhys,Chloé,Marcus,Zara,Ben,Hannah,Kofi,Lucy,Adam,Megan,Yusuf,Rosie,Daniela,Owen,Leila,Joe,Beth,Imran,Kate,Fergus,Anika,Will,Naomi,Luke,Sofia,Ross,Emily,Tariq,Molly,Siân,Ines,Patrick,Ruth,Kiran,Abbie,Simon,Farah,Tess,Hugo,Maisie,Dev,Nina,Alfie,Carys,Jonah,Meera".split(",");
const LAST = "Hartley,Nair,Whitfield,Okoro,Sutton,Ahmed,Fletcher,Barlow,Patel,Donnelly,Marsh,Kaur,Pritchard,Lowe,Osei,Bennett,Rahman,Cartwright,Doyle,Ellison,Fofana,Greaves,Hollis,Iqbal,Jarvis,Keane,Lomax,Mistry,Newell,Oakes,Pemberton,Quayle,Rowntree,Shah,Tranter,Underhill,Vasey,Winter,Yates,Ashcroft,Blythe,Croft,Dunmore,Everett,Frost,Garland,Haines,Ingram,Joyce".split(",");
const POST = ["postbox.example", "inkwell.example", "letterbox.example", "northmail.example", "fernmail.example"], CITIES = ["Leeds", "Leeds", "Leeds", "Manchester", "Manchester", "York", "Sheffield", "Bristol", ""];
const luck = (...of: (string | number)[]) => demoPick(of.join(":"), 10_000) / 10_000;

/* ------------------------------ how the brands look ------------------------------ */
/** Its pictures are files of the site (public/crm-demo). An email's picture needs a web address, and "localhost" has no dot in it, so there it goes by a name that means the same. */
const PICTURES = `${typeof location === "undefined" ? "https://app.example" : location.origin.replace("//localhost", "//demo.localhost")}/crm-demo`;
const STUDIO: Theme = { accent: "#1f5f54", ink: "#26312f", back: "#f1ede4", paper: "#ffffff", font: "helvetica", headingFont: "georgia", corner: 999 };
const CLAY: Theme = { accent: "#a4502f", ink: "#33261f", back: "#f6efe9", paper: "#fffdfb", font: "trebuchet", headingFont: "georgia", corner: 4 };

/* ------------------------------ the emails ------------------------------ */
const SITE = "https://northwind-studio.example";
const design = (blocks: Block[]): Design => ({ v: 1, blocks });
const social: Block = { id: "social", type: "social", align: "center", bottom: 24, links: [{ kind: "instagram", url: "https://social.example/northwindstudio" }, { kind: "website", url: SITE }] };
const logo: Block = { id: "logo", type: "logo", align: "center", width: 170, top: 28, bottom: 18, link: SITE };

const TIMETABLE: Content = { subject: "The new timetable starts Monday", preview: "Six early classes, slower evenings, and Sundays are back.", html: null, design: design([
  logo,
  { id: "hero", type: "image", url: `${PICTURES}/morning.png`, alt: "Morning sun through the window of the main studio, with two mats on the floor", w: 1200, h: 620, width: 100, top: 0, bottom: 28 },
  { id: "title", type: "heading", size: "l", align: "center", text: "The new timetable starts Monday" },
  { id: "hello", type: "text", html: "<p>Hi {{first_name|there}},</p><p>You asked for more classes before work and a slower end to the day. From Monday there are <strong>six new early classes</strong> a week, and Sundays are back for good.</p>", bottom: 20 },
  { id: "see", type: "button", label: "See the timetable", url: `${SITE}/timetable`, align: "center", bottom: 32 },
  { id: "line", type: "divider", color: "#e4ddcf" },
  { id: "two", type: "columns", split: "half", top: 24, bottom: 16,
    left: [{ id: "l1", type: "heading", size: "s", text: "Before work" }, { id: "l2", type: "text", size: "s", html: "<p>Flow at 06:30, Monday to Friday. Fifty minutes, showers after, coffee on us in the first week.</p>" }],
    right: [{ id: "r1", type: "heading", size: "s", text: "After dark" }, { id: "r2", type: "text", size: "s", html: "<p>Slow stretch at 20:15 on Tuesdays and Thursdays. Blankets and low lights. Nothing to bring.</p>" }] },
  { id: "note", type: "text", fill: "#e3edea", size: "s", top: 16, bottom: 16, align: "center", html: "<p>Your home studio is <strong>{{city|the nearest one to you}}</strong>. Booking opens on Friday at noon.</p>" },
  social,
]) };
const MONTHLY: Content = { subject: "What’s on at Northwind this month", preview: "Three things worth knowing, in two minutes.", html: null, design: design([
  logo,
  { id: "title", type: "heading", size: "l", text: "What’s on this month" },
  { id: "hello", type: "text", html: "<p>Hi {{first_name|there}},</p><p>Three things worth knowing this month. Everything else is on the site.</p>" },
  { id: "one", type: "heading", size: "m", text: "1. The first thing", top: 16 }, { id: "one-t", type: "text", html: "<p>Two or three sentences about it, and why it matters to the person reading.</p>" },
  { id: "two", type: "heading", size: "m", text: "2. The second thing", top: 8 }, { id: "two-t", type: "text", html: "<p>Two or three sentences about it.</p>" },
  { id: "three", type: "heading", size: "m", text: "3. The third thing", top: 8 }, { id: "three-t", type: "text", html: "<p>Two or three sentences about it.</p>", bottom: 24 },
  { id: "go", type: "button", label: "See everything that’s on", url: `${SITE}/whats-on`, bottom: 28 },
  social,
]) };
const FRIEND: Content = { subject: "Bring a friend, on us", preview: "Any class this week, for the two of you.", html: null, design: design([
  logo,
  { id: "pic", type: "image", url: `${PICTURES}/tea.png`, alt: "A cup of tea on a wooden table", w: 1120, h: 680, width: 100, bottom: 24 },
  { id: "title", type: "heading", size: "l", align: "center", text: "Bring a friend, on us" },
  { id: "words", type: "text", align: "center", html: "<p>Hi {{first_name|there}},</p><p>Book any class this week and bring somebody who has never been. They come free, and there’s tea after.</p>", bottom: 20 },
  { id: "go", type: "button", label: "Book for two", url: `${SITE}/bring-a-friend`, align: "center", bottom: 28 },
  { id: "small", type: "text", size: "s", align: "center", html: `<p>One friend each, until Sunday. <a href="${SITE}/questions">Questions and answers</a></p>`, bottom: 20 },
  social,
]) };
const EVENING: Content = { subject: "Members’ evening: Thursday at seven", preview: "Supper, a short class, and next year’s plans.", html: null, design: design([
  logo,
  { id: "title", type: "heading", size: "l", text: "Supper, a short class, and next year’s plans" },
  { id: "words", type: "text", html: "<p>Hi {{first_name|there}},</p><p>Members’ evening is on Thursday at seven, in the main studio. We’ll show you what we’re planning, and we’d like to hear what you think of it.</p>", bottom: 20 },
  { id: "go", type: "button", label: "Say you’re coming", url: `${SITE}/members-evening`, bottom: 24 },
  { id: "menu", type: "text", html: `<p>See <a href="${SITE}/members-evening/menu">what’s for supper</a>, and tell us if there’s something you can’t eat.</p>`, bottom: 24 },
]) };
const MISSED: Content = { subject: "It’s been a while", preview: "Come back for a week, for nothing.", html: null, design: design([
  logo,
  { id: "title", type: "heading", size: "l", text: "It’s been a while" },
  { id: "words", type: "text", html: "<p>Hi {{first_name|there}},</p><p>There are new classes and a new floor. Come back for a week, for nothing, and see if it still suits you.</p>", bottom: 20 },
  { id: "go", type: "button", label: "Take the free week", url: `${SITE}/welcome-back`, bottom: 28 },
]) };
const WEEKEND: Content = { subject: "Open weekend: come and try everything", preview: "Free classes all Saturday and Sunday.", html: null, design: design([
  logo,
  { id: "pic", type: "image", url: `${PICTURES}/morning.png`, alt: "The main studio in the morning", w: 1200, h: 620, width: 100, bottom: 24 },
  { id: "title", type: "heading", size: "l", align: "center", text: "Open weekend" },
  { id: "words", type: "text", align: "center", html: "<p>Hi {{first_name|there}},</p><p>Every class is free on Saturday and Sunday, in all four studios. Bring water and something you can move in.</p>", bottom: 20 },
  { id: "go", type: "button", label: "Choose your classes", url: `${SITE}/open-weekend`, align: "center", bottom: 28 },
  social,
]) };

/* ------------------------------ a bigger list than the demo has ------------------------------ */
/** People who open in each hour after it leaves: most in the first few, and some the next morning. `so far`: it left that many hours ago. */
const curve = (total: number, clicked: number, soFar = 48): DemoBase["hours"] => {
  const w = Array.from({ length: Math.min(48, soFar) }, (_, h) => Math.exp(-h / 4.6) + 0.13 * Math.exp(-(((h - 22) / 3.2) ** 2)) + 0.045 * Math.exp(-(((h - 34) / 4) ** 2)) + 0.012), all = w.reduce((a, b) => a + b, 0);
  return w.map((x) => ({ opened: Math.round((x / all) * total * 0.94), clicked: Math.round((x / all) * clicked * 0.96) }));
};
/** `links`: people and presses, by page. The rest of the email's links weren't pressed by anybody the demo doesn't have. */
type Bigger = DemoBase & { pages: Record<string, [people: number, clicks: number]> };
const base = (t: Partial<Totals>, pages: Bigger["pages"], out: DemoBase["out"], soFar?: number): Bigger => {
  const totals: Totals = { people: 0, queued: 0, sending: 0, sent: 0, skipped: 0, failed: 0, unsure: 0, opened: 0, clicked: 0, unsubscribed: 0, complained: 0, dead: 0, refused: 0, soft: 0, held: 0, opens: 0, clicks: 0, ...t };
  return { totals, hours: curve(totals.opened, totals.clicked, soFar), links: [], pages, out };
};

/* ============================================================ */
export function buildSampleCampaigns(s: Space, st: CampaignsState, now: Date): void {
  const t0 = now.getTime(), at = (daysAgo: number, hour = 9, minute = 0) => { const d = new Date(t0 - daysAgo * DAY); d.setHours(hour, minute, 0, 0); return new Date(Math.min(d.getTime(), daysAgo >= 0 ? t0 - 90_000 : Infinity)).toISOString(); };
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const team = s.members.filter((m) => m.role !== "guest").map((m) => m.id), me = s.me.id, who = (n: number) => team[n % team.length]!;
  st.writers = [who(2)]; st.senders = [who(1)];

  /* ---- domains, brands, columns ---- */
  const ready = "news.northwind-studio.example", clay = "hello.northwind-clay.example";
  st.domains.set(nextId(st, "domain"), { id: 1, domain: ready, state: "ready", records: demoRecords(ready, () => "found"), checkedAt: new Date(t0 - 3 * HOUR).toISOString(), createdAt: at(71, 11), perDay: 20_000 });
  const waiting = demoRecords(clay, (what, n) => (what === "signature" ? (n === 2 ? "missing" : "found") : what === "bounces" ? (n === 0 ? "wrong" : "missing") : "found"));
  waiting.find((r) => r.state === "wrong")!.found = "mail.northwind-clay.example";
  st.domains.set(nextId(st, "domain"), { id: 2, domain: clay, state: "waiting", records: waiting, checkedAt: new Date(t0 - 40 * 60_000).toISOString(), createdAt: at(2, 15), perDay: 1_000 });
  const company = { company: "Northwind Studios Ltd", companyNo: "00000000", registeredOffice: "12 Example Street, Leeds LS1 0CK", postalAddress: "12 Example Street, Leeds LS1 0CK" };
  const addBrand = (b: Partial<Brand> & Pick<Brand, "name" | "domainId" | "fromEmail" | "theme">, ago: number) => { const id = nextId(st, "brand"); st.brands.set(id, { id, fromName: b.name, replyTo: null, logoUrl: null, ...company, privacyUrl: null, addUtm: true, openTracking: true, noneSaidNoAt: null, noesIn: false, archivedAt: null, createdAt: at(ago, 11), ...b }); return id; };
  const studio = addBrand({ name: "Northwind Studio", domainId: 1, fromEmail: `hello@${ready}`, replyTo: "hello@northwind-studio.example", logoUrl: `${PICTURES}/logo.png`, theme: STUDIO, privacyUrl: `${SITE}/privacy` }, 71);
  const pots = addBrand({ name: "Northwind Clay", domainId: 2, fromEmail: `studio@${clay}`, replyTo: "studio@northwind-clay.example", theme: CLAY, privacyUrl: "https://northwind-clay.example/privacy" }, 40);
  st.fields = [{ key: "city", label: "City", type: "text" }, { key: "joined", label: "Joined", type: "date" }, { key: "visits", label: "Visits", type: "number" }, { key: "member", label: "Member", type: "checkbox" }];

  /* ---- where they came from ---- */
  const told = "Send me news about classes and offers.";                                              // (word for word, as the page quotes it)
  const source = (x: Partial<Parameters<CampaignsState["sources"]["set"]>[1]> & { name: string }, ago: number, hour = 12) => { const id = nextId(st, "source"); st.sources.set(id, { id, kind: "file", means: "people", brandId: studio, audienceId: null, basis: "consent", told: "", dated: null, rowsTotal: null, rowsDone: 0, counts: {}, offAt: null, lastAt: at(ago, hour, 4), createdBy: me, createdAt: at(ago, hour), ...x }); return id; };
  const moved = source({ name: "Studio members.csv", told }, 62);                                     // (oldest first: that's how their numbers go)
  const noes = source({ name: "Unsubscribed.csv", means: "said_no", basis: null }, 62, 13);
  const seen = source({ name: "Last clicked, from before.csv", means: "seen", brandId: null, basis: null }, 61);
  const door = source({ name: "Booking system", kind: "door", told, lastAt: new Date(t0 - 47 * 60_000).toISOString() }, 55);
  const evening = source({ name: "Clay evenings.xlsx", brandId: pots, told: "We’ll write to you about other evenings like this one. Tell us now if you’d rather we didn’t.", basis: "soft_opt_in" }, 39);
  const asked = source({ name: "Enquiries, not sure they agreed.csv", basis: null }, 38);
  const byHand = source({ name: "Added by hand", kind: "hand", told: "Would you like our news by email?" }, 20);

  /* ---- people ---- */
  const used = new Set<string>(), N = 412;
  for (let i = 1; i <= N; i++) {
    let f = FIRST[(i * 17 + 4) % FIRST.length]!, l = LAST[(i * 11 + Math.floor(i / 49)) % LAST.length]!;
    while (used.has(`${f} ${l}`)) { l = LAST[(LAST.indexOf(l) + 1) % LAST.length]!; if (used.has(`${f} ${l}`)) f = FIRST[(FIRST.indexOf(f) + 1) % FIRST.length]!; }
    used.add(`${f} ${l}`);
    const came = i <= 316 ? 62 : i <= 346 ? 39 : i <= 366 ? 38 : 37 - ((i - 366) * 37) / (N - 366), src = i <= 316 ? moved : i <= 346 ? evening : i <= 366 ? asked : came < 20 && i % 7 === 0 ? byHand : door, createdAt = new Date(Math.min(t0 - 47 * 60_000, t0 - came * DAY + (src === door ? luck(i, "hour") * 9 * HOUR : 0))).toISOString();
    const nameless = luck(i, "name") < 0.07, joined = src === moved ? t0 - (62 + luck(i, "joined") ** 1.6 * 1700) * DAY : Date.parse(createdAt), city = CITIES[demoPick(`${i}:city`, CITIES.length)]!, member = luck(i, "member") < 0.44;
    const c: DemoContact = {
      id: nextId(st, "contact"), email: `${fold(f)}.${fold(l)}${luck(i, "digits") < 0.12 ? 10 + (i % 80) : ""}@${POST[demoPick(`${i}:post`, POST.length)]!}`, firstName: nameless ? "" : f, lastName: nameless ? "" : l,
      attrs: { ...(city ? { city } : {}), joined: day(joined), ...(luck(i, "counted") < 0.93 ? { visits: Math.min(1 + Math.floor((t0 - joined) / DAY / 3), Math.floor((member ? 9 : 1) + luck(i, "visits") ** 2.2 * (member ? 230 : 60))) } : {}), member },
      state: "ok", noTracking: luck(i, "quiet") < 0.012, lastSentAt: null, lastOpenAt: null, lastClickAt: src === moved && luck(i, "before") < 0.4 ? new Date(t0 - (63 + luck(i, "click") * 300) * DAY).toISOString() : null, createdAt, sourceId: src, consents: new Map(),
    };
    st.contacts.set(c.id, c); st.byEmail.set(c.email, c.id);
    const agreed = new Date(joined).toISOString(), how = src === door ? "door" as const : src === byHand ? "hand" as const : "import" as const, u = luck(i, "says");
    if (src === evening || (src === moved && luck(i, "both") < 0.18)) c.consents.set(pots, { status: "subscribed", how: "import", agreedAt: agreed, at: at(39, 12, 4), sourceId: evening });
    if (src === moved && u < 0.075) { sayNo(st, c, [studio], "import", at(62, 13, 4), { sourceId: noes }); c.consents.delete(pots); }
    else if (src !== evening && src !== asked) c.consents.set(studio, { status: "subscribed", how, agreedAt: agreed, at: createdAt, sourceId: src });
    if (luck(i, "blocked") < 0.008) c.state = "blocked";
  }
  const c = (n: number) => st.contacts.get(n)!, stop = (n: number, ago: number, how: "page" | "hand") => {
    for (const b of [studio, pots]) if (c(n).consents.has(b)) sayNo(st, c(n), [b], how, at(ago, 17, n % 60), how === "hand" ? { by: me } : {});
    s.unsubscribes.add(c(n).email); wave3State(s).optOuts.set(c(n).email, { email: c(n).email, at: at(ago, 17, n % 60), reason: how === "page" ? "link" : "hand", by: how === "hand" ? me : null });
  };
  const counted = (id: number, x: Partial<Record<"added" | "updated" | "agreed" | "saidNo" | "forgotten" | "notAnAddressOrTwice", number>>) => { st.sources.get(id)!.counts = { added: 0, updated: 0, agreed: 0, saidNo: 0, forgotten: 0, notAnAddressOrTwice: 0, ...x }; };
  // (a file's counts are what it did on the day it came, whatever has changed since)
  const all = [...st.contacts.values()], brought = (id: number) => all.filter((x) => x.sourceId === id).length, gave = (id: number) => all.filter((x) => [...x.consents.values()].some((k) => k.sourceId === id)).length;
  const both = gave(evening) - brought(evening), said = gave(noes);
  counted(moved, { added: 316, agreed: 316, notAnAddressOrTwice: 8 }); counted(noes, { updated: said, saidNo: said, notAnAddressOrTwice: 2 }); counted(seen, { updated: 127, notAnAddressOrTwice: 3 });
  counted(evening, { added: brought(evening), updated: both, agreed: gave(evening), notAnAddressOrTwice: 1 }); counted(asked, { added: brought(asked) });
  counted(door, { added: brought(door), updated: 214, agreed: brought(door) }); counted(byHand, { added: brought(byHand), agreed: brought(byHand) });
  for (const x of st.sources.values()) { x.rowsDone = (x.counts.added ?? 0) + (x.counts.updated ?? 0) + (x.counts.notAnAddressOrTwice ?? 0); if (x.kind === "file") x.rowsTotal = x.rowsDone; }

  /* ---- audiences ---- */
  const audience = (name: string, rules: Parameters<CampaignsState["audiences"]["set"]>[1]["rules"], ago: number, people?: number[]) => { const id = nextId(st, "audience"); st.audiences.set(id, { id, name, kind: rules ? "rules" : "list", rules, people: null, createdAt: at(ago, 14), updatedAt: at(ago, 14) }); if (!rules) st.members.set(id, new Set(people)); return id; };
  const members = audience("Members", { join: "and", items: [{ field: "member", op: "is", value: "true" }] }, 60);
  audience("Regulars in Leeds", { join: "and", items: [{ field: "city", op: "is", value: "Leeds" }, { field: "visits", op: "gte", value: "20" }, { field: "$clicked", op: "within", value: "90" }] }, 34);
  const guests = audience("Open weekend guests", null, 11, [...st.contacts.keys()].filter((n) => luck(n, "guest") < 0.16));

  /* ---- campaigns: what was sent is sent again here, in the past ---- */
  const add = (x: Partial<DemoCampaign["c"]> & Content & { name: string }, by: number, ago: number, bigger: Bigger | null = null): DemoCampaign => {
    const id = nextId(st, "campaign"), k: DemoCampaign = { c: { ...blankCampaign(id, who(by), at(ago, 10, 20)), brandId: studio, audience: { include: [{ everyone: true }], exclude: [] }, ...structuredClone(x), updatedAt: at(Math.max(0, ago - 0.5), 16, 5) }, frozen: null, links: [], sends: new Map(), clicks: new Map(), base: null };
    if (bigger) { const { pages, ...b } = bigger; freeze(st, k); k.base = { ...b, links: k.links.map((l) => { const p = pages[l.url.replace(/\?.*$/, "").replace(SITE, "")]; return { people: p?.[0] ?? 0, clicks: p?.[1] ?? 0 }; }) }; }
    st.campaigns.set(id, k);
    return k;
  };
  const run = (k: DemoCampaign, ago: number, by: number, hour = 9) => {
    const start = Date.parse(at(ago, hour));
    freeze(st, k);
    Object.assign(k.c, { sendAt: new Date(start).toISOString(), stopAt: new Date(start + DAY).toISOString(), scheduledBy: who(by), status: "scheduled", expected: null });
    const all = st.contacts;                       // (whoever came later wasn't there to get it)
    st.contacts = new Map([...all].filter(([, x]) => Date.parse(x.createdAt) <= start));
    startCampaign(s, st, k, new Date(start));
    st.contacts = all;
    k.c.expected = k.sends.size + (k.base?.totals.people ?? 0);
    st.log.push({ at: new Date(start - 20 * HOUR).toISOString(), what: "scheduled", by: who(by), contactId: null, brandId: studio, campaignId: k.c.id });
    return start;
  };
  const others = st.campaigns, alone = (k: DemoCampaign, when: number[]) => { st.campaigns = new Map([[k.c.id, k]]); for (const w of when) workCampaigns(s, new Date(Math.min(w, t0))); st.campaigns = others; };
  const past = (k: DemoCampaign, ago: number, by: number, hour?: number) => { const start = run(k, ago, by, hour); alone(k, [start + 60_000, start + 12 * 60_000, t0]); k.c.startedAt = new Date(start).toISOString(); k.c.finishedAt = new Date(start + 14 * 60_000).toISOString(); };

  past(add({ name: "What’s on: last month’s letter", ...MONTHLY, subject: "What’s on at Northwind this month" }, 2, 38, base({ people: 10_912, sent: 10_904, skipped: 5, failed: 3, opened: 4_471, clicked: 388, unsubscribed: 27, complained: 2, dead: 63, refused: 4, soft: 19, held: 8, opens: 7_406, clicks: 531 }, { "/whats-on": [341, 459], "https://social.example/northwindstudio": [29, 33], "": [36, 39] }, { unsubscribed: 1_204, never_agreed: 611, bounced: 142, blocked: 23 })), 36, 1);
  stop(288, 21, "page");
  past(add({ name: "Bring a friend, on us", ...FRIEND }, 2, 18, base({ people: 11_548, sent: 11_541, skipped: 6, failed: 1, opened: 4_963, clicked: 702, unsubscribed: 22, complained: 1, dead: 48, refused: 2, soft: 15, held: 9, opens: 8_190, clicks: 988 }, { "/bring-a-friend": [614, 829], "/questions": [91, 108], "https://social.example/northwindstudio": [21, 22], "": [27, 29] }, { unsubscribed: 1_262, never_agreed: 588, bounced: 201, complained: 3, blocked: 23 })), 16, 1, 10);
  add({ kind: "template", name: "Monthly letter", ...MONTHLY, audience: { include: [], exclude: [] } }, 0, 15);
  stop(141, 12, "page"); stop(57, 9, "page");
  past(add({ name: "Members’ evening", ...EVENING, audience: { include: [{ audience: members }], exclude: [] } }, 1, 7), 5, 1, 17);

  stop(203, 4, "hand");
  sayNo(st, c(404), null, "hand", at(3, 11, 30), { by: who(1) }); sayNo(st, c(409), null, "page", at(1, 20, 14));      // (two of the newest, so that the first people you see haven't all said the same)
  // half way, and stopped by itself: too many old addresses came back
  const old = add({ name: "We’ve missed you", ...MISSED, audience: { include: [{ rules: { join: "and", items: [{ field: "$clicked", op: "not_within", value: "180" }] } }], exclude: [{ audience: members }] } }, 2, 3, base({ people: 3_720, queued: 2_208, sent: 1_507, skipped: 5, opened: 214, clicked: 19, unsubscribed: 12, complained: 0, dead: 38, refused: 3, soft: 9, held: 6, opens: 288, clicks: 24 }, { "/welcome-back": [17, 21], "": [3, 3] }, { unsubscribed: 402, never_agreed: 260, bounced: 88, blocked: 9 }, Math.ceil((t0 - Date.parse(at(1, 15))) / HOUR)));
  const began = run(old, 1, 1, 15), left = [...old.sends.values()].slice(Math.ceil(old.sends.size * 0.42));
  for (const x of left) x.status = "sent";                                       // (held back while the first part goes)
  const queued = old.base!.totals.queued; old.base!.totals.queued = 0;
  alone(old, [began + 60_000, t0]);
  for (const x of left) Object.assign(x, { status: "queued", next: [] });
  old.base!.totals.queued = queued;
  Object.assign(old.c, { status: "paused", pausedWhy: "BOUNCES", finishedAt: null, stopAt: new Date(t0 + 2 * DAY).toISOString(), startedAt: new Date(began).toISOString() });

  // going out the day after tomorrow, at nine
  const soon = new Date(t0 + 2 * DAY); soon.setHours(9, 0, 0, 0);
  const open = add({ name: "Open weekend", ...WEEKEND, audience: { include: [{ everyone: true }], exclude: [{ audience: guests }] } }, 1, 4); freeze(st, open);
  const able = [...st.contacts.values()].filter((x) => x.state === "ok" && x.consents.get(studio)?.status === "subscribed" && !s.unsubscribes.has(x.email) && !st.members.get(guests)!.has(x.id)).length;
  Object.assign(open.c, { status: "scheduled", sendAt: soon.toISOString(), stopAt: new Date(soon.getTime() + DAY).toISOString(), expected: able, scheduledBy: who(1) });
  st.log.push({ at: at(1, 16, 5), what: "scheduled", by: who(1), contactId: null, brandId: studio, campaignId: open.c.id });

  add({ name: "First letter from the clay studio", subject: "", preview: "", design: null, html: null, brandId: pots, audience: { include: [], exclude: [] } }, 0, 2);
  add({ name: "New timetable", ...TIMETABLE }, 0, 1);

  /* ---- a month's use, and the clock ---- */
  st.log.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  for (const k of st.campaigns.values()) if (k.base && k.c.startedAt) { const m = k.c.startedAt.slice(0, 7); st.sent.set(m, (st.sent.get(m) ?? 0) + k.base.totals.sent); }
  const month = now.toISOString().slice(0, 7);
  st.sent.set(month, (st.sent.get(month) ?? 0) + 38);          // (tests count too)
  st.tickedAt = new Date(t0 - 25_000).toISOString();
}
