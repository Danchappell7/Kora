/* ============================================================
   KANBO CRM demo — an example workspace: a small UK agency's
   clients, prospects and deals over the past year, run by the demo
   app's own team (src/data). Every company and person here is
   invented, and every address is on an .example domain. Dates are
   set from today, so there's always something due and something late.
   ============================================================ */
import { MEMBERS } from "../../data/data";
import { DEFAULT_SEQUENCE_SETTINGS } from "../../../supabase/functions/_shared/crm/sequence";
import { recordRef } from "../../../supabase/functions/_shared/crm/workflow";
import type {
  AttrConfig, AttrOption, Attribute, AttrType, Change, CrmEntry, CrmNotice, CrmRecord, CrmTask, Enrollment, Id, Interaction, Member, OptionColor, Report, Value, Values,
  ViewConfig, WorkflowGraph, WorkflowRun,
} from "../../../supabase/functions/_shared/crm/types";
import { demoComms } from "./demoAutomation";
import { wave3State } from "./demoWave3";
import { textBlocks } from "./noteText";
import { attrId, demoId, demoPick, objectId, type Space } from "./demoState";

const DAY = 86_400_000, HOUR = 3_600_000;

/* ------------------------------ the team ------------------------------ */
/** The demo app's people have ids like "m-1"; the CRM keeps uuids, so each gets one of its own. */
export const demoMemberId = (appId: string): Id => demoId(`member:${appId}`);
const TEAMS: Record<string, Record<string, Member["role"]>> = {
  "ws-foundrise": { "m-self": "owner", "m-1": "member", "m-2": "member", "m-3": "member", "m-5": "guest" },
  "ws-rillbrook": { "m-self": "owner", "m-1": "member", "m-2": "member", "m-6": "guest" },
  "ws-courtside": { "m-2": "owner", "m-self": "admin" },
  "ws-harbour": { "m-3": "owner", "m-self": "member" },
  "ws-northlight": { "m-4": "owner", "m-self": "guest" },
};
/** Who's in a demo workspace, and who you are there. Foundrise holds the example data; the others start as a new workspace does. */
export function demoTeam(ws: Id, role?: Member["role"]): { me: Member; members: Member[]; sample: boolean } {
  const team = TEAMS[ws] ?? { "m-self": "owner" as const };
  const members = Object.entries(team).map(([id, r]): Member => {
    const m = MEMBERS.find((x) => x.id === id);
    return { id: demoMemberId(id), name: m?.name ?? "Daniel Okai", email: m?.email ?? "daniel@foundrise.example", avatarUrl: null, role: id === "m-self" && role ? role : r };
  });
  return { me: members.find((m) => m.id === demoMemberId("m-self"))!, members, sample: ws === "ws-foundrise" };
}

/* ------------------------------ companies ------------------------------ */
// name | what they do | category | city | size | estimated revenue | founded | client?
const COMPANIES = `
Harbour & Vale|Independent hotels on the Cornish coast, with a spa and a small restaurant group.|hospitality|Falmouth|51-250|10m-50m|2008|c
Fernside Kitchens|Made-to-order kitchens from a workshop in Leeds, sold through four showrooms.|retail|Leeds|51-250|10m-50m|1998|c
Brightwater Physio|A chain of nine physiotherapy clinics across the north west.|health-fitness|Manchester|51-250|1m-10m|2013|c
Oakline Property|Build-to-rent developer with homes in Bristol, Bath and Cardiff.|property|Bristol|51-250|50m-100m|2006|c
Tally & Co Accountants|Accountants for owner-managed businesses, with a fixed monthly fee.|professional-services|Birmingham|11-50|1m-10m|2011|c
Marlow Street Coffee|Specialty roaster with eleven cafes and a subscription box.|hospitality|London|51-250|1m-10m|2014|c
Peak & Pine|Outdoor clothing made in the Peak District.|retail|Sheffield|11-50|1m-10m|2016|c
Lumen Dental|Private dental practices offering same-week appointments.|health-fitness|Reading|51-250|1m-10m|2010|c
Northgate Legal|A regional law firm for families and small employers.|professional-services|York|51-250|10m-50m|1987|c
Saltmarsh Brewery|Award-winning Norfolk brewery with a taproom and online shop.|hospitality|Norwich|11-50|1m-10m|2012|c
Cobalt Cycles|City bikes by subscription, repairs included.|retail|London|11-50|1m-10m|2018|c
Wren & Willow|Children's books and toys, online and in two shops.|retail|Brighton|11-50|1m-10m|2015|c
Stratum Software|Site safety software for construction firms.|software|Bristol|51-250|10m-50m|2012|c
Juniper Yoga|Six studios and an app for beginners.|health-fitness|London|11-50|1m-10m|2017|c
Castleford Homes|Family housebuilder working across Yorkshire.|property|Wakefield|251-1k|100m-250m|1979|
Meridian Payroll|Payroll and pensions for hospitality employers.|finance|Glasgow|51-250|10m-50m|2009|c
Greenhithe Garden Centres|Seven garden centres and a landscaping team.|retail|Maidstone|251-1k|10m-50m|1984|
Tidewell Studios|Podcast and video studios for hire.|media|Manchester|1-10|under-1m|2019|c
Ashdown Vets|Independent vets with twelve practices in Sussex and Kent.|health-fitness|Lewes|51-250|10m-50m|1995|
Kestrel Logistics|Same-day courier network for labs and hospitals.|professional-services|Coventry|251-1k|50m-100m|2003|
Foxglove Interiors|Interior design for boutique hotels and members' clubs.|professional-services|London|11-50|1m-10m|2013|
Quillstream|Contract review software for in-house legal teams.|software|Edinburgh|11-50|1m-10m|2020|
Northern Loaf|Sourdough bakery supplying restaurants and grocers.|hospitality|Newcastle upon Tyne|11-50|1m-10m|2016|
Bramble & Birch|Natural skincare sold online and in department stores.|retail|Bath|11-50|1m-10m|2017|
Holloway Fitness|No-contract gyms open around the clock.|health-fitness|Nottingham|251-1k|10m-50m|2011|
Copperfield Lettings|Lettings and management for 2,400 homes.|property|Leicester|51-250|1m-10m|2002|
Seaglass Travel|Small-group walking and sailing holidays.|hospitality|Plymouth|11-50|1m-10m|2014|
Arden Wealth|Financial planning for doctors and dentists.|finance|Solihull|11-50|1m-10m|2010|
Larkfield Press|Independent magazine publisher with five titles.|media|Oxford|11-50|1m-10m|1996|
Pitchside|Bookings and payments for community sports clubs.|software|Liverpool|11-50|1m-10m|2019|
Whitcombe Wines|Wine merchant with a cellar club and tasting room.|retail|Bath|11-50|1m-10m|2001|
Beacon Hearing|Hearing tests and aids at home.|health-fitness|Exeter|51-250|1m-10m|2015|
Ridgeway Solar|Solar and battery installs for farms and villages.|professional-services|Swindon|51-250|10m-50m|2012|
Tern & Tide|Seafood restaurants in three harbour towns.|hospitality|Whitby|51-250|1m-10m|2009|
Parsonage Events|Weddings and conferences at two country houses.|hospitality|Harrogate|11-50|1m-10m|2004|
Finch Analytics|Demand forecasting for grocery chains.|software|Cambridge|51-250|10m-50m|2016|
Mallow Homeware|Tableware and linen from British makers.|retail|Bristol|11-50|1m-10m|2018|
Eastgate Orthodontics|Orthodontic clinics with evening opening.|health-fitness|Ipswich|11-50|1m-10m|2012|
Thornbury Capital|Growth investor in consumer brands.|finance|London|11-50|10m-50m|2015|
Hollybank Schools|Three independent day schools.|professional-services|Chester|251-1k|10m-50m|1921|
Signal House|Outdoor advertising sites in northern cities.|media|Leeds|11-50|1m-10m|2010|
Millrace Apartments|Serviced apartments for longer stays.|property|Manchester|51-250|10m-50m|2013|
Orchard Row|Cider bar and events garden.|hospitality|Hereford|11-50|under-1m|2019|
Vantage Joinery|Staircases and joinery for housebuilders.|professional-services|Derby|51-250|1m-10m|1992|
Loop Laundry|Laundry collection for flats and small hotels.|professional-services|London|11-50|under-1m|2021|
Pennine Radio|Community radio network with eight stations.|media|Huddersfield|11-50|under-1m|2005|
Sable & Stone|Jewellery made to order in Hatton Garden.|retail|London|1-10|1m-10m|2011|
Clearwell Opticians|Independent opticians in market towns.|health-fitness|Shrewsbury|51-250|1m-10m|1989|
Ember Street Food|Street food traders and private catering.|hospitality|Cardiff|11-50|under-1m|2018|
Hatherley Finance|Asset finance for growing manufacturers.|finance|Cheltenham|11-50|10m-50m|2007|
Bluebell Nurseries|Eleven nurseries across Hertfordshire.|professional-services|St Albans|251-1k|10m-50m|2004|
Kite & Compass|School trips and outdoor learning.|hospitality|Kendal|11-50|1m-10m|2010|
Tamarind Table|South Indian restaurants and a cook-at-home range.|hospitality|Leicester|51-250|1m-10m|2013|
Stonebridge Surveyors|Chartered surveyors for homes and farms.|property|Hexham|11-50|1m-10m|1999|
Polaris Learning|Online courses for care workers.|software|Belfast|11-50|1m-10m|2020|
Hart & Hound|Dog daycare and training centres.|health-fitness|Guildford|11-50|1m-10m|2016|
Alder Press Coffee|Cold brew sold to offices.|hospitality|Bristol|1-10|under-1m|2021|
Maple Court Care|Four residential care homes.|health-fitness|Worcester|251-1k|10m-50m|2000|
Rookery Theatre|Producing theatre and arts centre.|media|Hull|51-250|1m-10m|1974|
Gantry Works|Co-working space in a converted boatyard.|property|Southampton|1-10|under-1m|2019|`.trim().split("\n").map((l) => {
  const [name, about, category, city, size, arr, founded, client] = l.split("|") as [string, string, string, string, string, string, string, string];
  return { name, about, category, city, size, arr, founded, client: client === "c", domain: `${name.toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, "")}.example` };
});

const FIRST = "Amelia,Oliver,Priya,George,Isla,Tom,Aisha,Harry,Freya,Callum,Nadia,Jack,Grace,Samir,Ellie,Rhys,Chloe,Marcus,Zara,Ben,Hannah,Kofi,Lucy,Adam,Megan,Yusuf,Rosie,Daniela,Owen,Leila,Joe,Beth,Imran,Kate,Fergus,Anika,Will,Naomi,Luke,Sofia,Ross,Emily,Tariq,Molly,Greg,Ines,Patrick,Ruth,Kiran,Abbie,Simon,Farah,Ed,Tess,Hugo,Maisie,Dev,Nina,Alfie,Carys,Jonah,Meera,Lewis,Orla,Sean,Poppy,Ravi,Elena,Mark,Holly".split(",");
const LAST = "Hartley,Nair,Whitfield,Okoro,Sutton,Ahmed,Fletcher,Barlow,Patel,Donnelly,Marsh,Kaur,Pritchard,Lowe,Osei,Bennett,Rahman,Cartwright,Doyle,Ellison,Fofana,Greaves,Hollis,Iqbal,Jarvis,Keane,Lomax,Mistry,Newell,Oakes,Pemberton,Quayle,Rowntree,Shah,Tranter,Underhill,Vasey,Winter,Yates,Ashcroft,Blythe,Croft,Dunmore,Everett,Frost,Garland,Haines,Ingram,Joyce,Kendall".split(",");
const TITLES = ["Marketing Director", "Head of Operations", "Founder", "Managing Director", "Brand Manager", "Head of Digital", "Finance Director", "Marketing Manager", "Chief Executive", "Communications Lead", "Ecommerce Manager", "People Director", "Commercial Director", "Office Manager", "Product Lead"];

/* ------------------------------ deals ------------------------------ */
// name | company | £ | stage | created days ago | moved to In progress | closed | expected close (days from today) | owner
const DEALS = `
Website rebuild|Harbour & Vale|38500|won|338|326|291||0
Booking journey redesign|Harbour & Vale|21000|in-progress|41|29|||18|0
Showroom launch campaign|Fernside Kitchens|46000|won|305|290|262||1
Brand refresh|Brightwater Physio|24500|won|297|288|270||1
Clinic opening campaign|Brightwater Physio|18000|in-progress|33|21|||11|1
Resident app design|Oakline Property|72000|won|280|262|214||0
Riverside development brand|Oakline Property|54000|in-progress|52|37|||24|0
Content retainer 2026|Tally & Co Accountants|28800|won|266|255|240||2
Content retainer 2027|Tally & Co Accountants|31200|in-progress|26|17|||9|2
Subscription box relaunch|Marlow Street Coffee|33000|won|248|239|221||1
Winter collection shoot|Peak & Pine|16500|won|236|228|210||3
Online store rebuild|Peak & Pine|41000|in-progress|47|34|||-4|3
Appointment booking site|Lumen Dental|36000|won|223|211|186||0
New practice signage|Lumen Dental|12500|lead|9|||34|0
Client portal|Northgate Legal|48000|won|211|194|152||2
Taproom identity|Saltmarsh Brewery|19500|won|196|187|170||3
Export label design|Saltmarsh Brewery|14000|lost|148|137|109||3
Subscription growth plan|Cobalt Cycles|27500|won|178|166|139||1
Spring catalogue|Wren & Willow|15500|won|160|151|133||3
Product marketing site|Stratum Software|58000|won|149|131|88||0
Sales deck and demo film|Stratum Software|32000|in-progress|38|24|||6|0
App onboarding redesign|Juniper Yoga|22500|won|126|117|97||1
Employer brand|Meridian Payroll|34000|won|112|98|63||2
Studio rate card site|Tidewell Studios|8500|won|96|90|79||3
New homes launch campaign|Castleford Homes|85000|in-progress|58|40|||29|0
Garden show campaign|Greenhithe Garden Centres|26000|lost|254|241|205||1
Practice websites|Ashdown Vets|64000|in-progress|44|26|||21|2
Investor presentation|Kestrel Logistics|17500|lost|231|222|198||0
Portfolio site|Foxglove Interiors|13500|in-progress|22|13|||15|3
Launch website|Quillstream|29500|in-progress|31|19|||-9|0
Wholesale brochure|Northern Loaf|7500|lost|187|180|161||1
Packaging refresh|Bramble & Birch|23000|in-progress|28|16|||13|3
Member app design|Holloway Fitness|78000|lost|172|150|101||0
Landlord campaign|Copperfield Lettings|16000|lead|12|||40|2
Holiday brochure and site|Seaglass Travel|35500|in-progress|36|22|||17|1
Practice brand and site|Arden Wealth|25000|lead|7|||45|2
Magazine subscriptions site|Larkfield Press|21500|lost|141|129|94||3
Club sign-up flow|Pitchside|19000|lead|15|||30|1
Cellar club relaunch|Whitcombe Wines|18500|lead|5|||38|3
Home visit campaign|Beacon Hearing|24000|lost|119|104|71||2
Farm solar campaign|Ridgeway Solar|42000|lead|18|||52|0
Restaurant group site|Tern & Tide|20500|lead|11|||27|1
Wedding brochure|Parsonage Events|9500|lost|90|81|58||3
Forecasting product site|Finch Analytics|47500|lead|3|||60|0
Tableware launch|Mallow Homeware|15000|lost|74|66|45||1`.trim().split("\n").map((l) => {
  const p = l.split("|"), n = (x: string | undefined) => (x ? Number(x) : null);
  // the last two cells are "expected close" and "owner"; the ones between vary with how far the deal has got
  return { name: p[0]!, company: p[1]!, value: Number(p[2]), stage: p[3]!, created: Number(p[4]), started: n(p[5]), closed: n(p[6]), due: n(p[p.length - 2]), owner: Number(p[p.length - 1]) };
});

/* ------------------------------ what gets said ------------------------------ */
const THREADS: { title: string; lines: [who: "us" | "them", text: string, hoursAfter: number][] }[] = [
  { title: "Next steps after today's call", lines: [["us", "Hi {first},\n\nThanks for your time today. As promised, here's what we agreed: we'll send a costed plan by Thursday, and you'll share last year's figures so we can size the first phase.\n\nIs there anyone else who should see the plan before we send it?", 0], ["them", "That all sounds right. Please copy in our finance lead, as she'll want to see how the payments are spread.\n\nThe figures are on their way tomorrow.", 5]] },
  { title: "Proposal and timings", lines: [["us", "Hi {first},\n\nThe proposal is ready. The short version: ten weeks, three milestones, and you can stop after any of them.\n\nWould Tuesday or Wednesday suit you to talk it through?", 0], ["them", "Wednesday at 11 is good. Two questions before then: does the price include photography, and could we start a week later?", 20], ["us", "Yes to both. Photography is one day, and a later start doesn't change the end date. See you Wednesday.", 23]] },
  { title: "Feedback on the first designs", lines: [["them", "We've been through the designs as a team. The second direction is the favourite by some distance. Could the opening page say more about who we are?", 0], ["us", "Great to hear. We'll take the second direction forward and rework the opening page. You'll have it by Monday.", 3]] },
  { title: "Dates for the workshop", lines: [["us", "Hi {first},\n\nCould your team do a two-hour workshop in the week of the 14th? We only need the people who speak to customers every day.", 0], ["them", "The 15th in the morning works for all four of us. We'll book the big meeting room.", 27]] },
  { title: "Quick question about budget", lines: [["them", "Before I take this to the board, could you split the cost into this financial year and next? It would make the conversation much easier.", 0], ["us", "Of course. I've attached a version with 60% this year and 40% next, with nothing due until the first milestone is signed off.", 2]] },
  { title: "Introduction", lines: [["them", "A friend suggested we get in touch. We're looking for a team to help us over the next six months, and your recent work caught my eye. Could we have a call?", 0], ["us", "Lovely to hear from you. I'm free on Thursday afternoon or Friday before 12. What would you most like to change first?", 4]] },
];
const MEETINGS = ["Discovery call", "Proposal walkthrough", "Design review", "Monthly catch-up", "Kick-off", "Planning session"];
const NOTES: [on: string, title: string, text: string, pinned?: boolean][] = [
  ["Castleford Homes", "What they're looking for", "## Background\nThree sites open in spring and the current site can't show availability by plot.\n## What matters to them\n- A launch date that doesn't move\n- One place for the sales team to update plots\n- Photography that looks lived in\n## Next\n- [ ] Send two examples of plot finders\n- [ ] Ask who signs off the budget", true],
  ["New homes launch campaign", "Budget conversation", "The board meets on the first Tuesday of the month. £85k is within reach if the photography moves to next year.\nThey have one other agency quoting, mainly on price."],
  ["Stratum Software", "How they buy", "- Marketing chooses the shortlist\n- The founder has the last word, and cares about speed\n- Legal takes about two weeks, so send the contract early", true],
  ["Harbour & Vale", "Guest research", "Most bookings start on a phone and finish on a laptop two days later. The date picker is where people give up.\nThey'd like the restaurant to have its own booking page."],
  ["Booking journey redesign", "Scope agreed", "Rooms and spa first, restaurant in a second phase.\n- [ ] Share the test plan\n- [ ] Book five guests for testing"],
  ["Online store rebuild", "Why it's slipped", "Their stock system changes in the same month, so they've asked to hold the start date. Everyone still wants to do it. Check in after their stock count."],
  ["Oakline Property", "Quarterly review", "Resident app is at 71% monthly use. They're pleased. Riverside is the next big one, and they want a name before planning goes in."],
  ["Practice websites", "Questions from the partners", "Twelve partners, twelve opinions. Suggested one template with a local page for each practice.\nThe Lewes and Tunbridge Wells practices would go first."],
  ["Launch website", "Overdue, but alive", "The launch moved because their funding round closed late. New date expected this month."],
  ["Northgate Legal", "Portal feedback", "Clients like seeing where their case is. The team would like fewer email alerts."],
  ["Brightwater Physio", "Clinic openings", "Two openings next year: Stockport and Preston. They want the same playbook for both."],
  ["Finch Analytics", "First call", "Found us through Stratum. Growing quickly and the site undersells them. They've asked for examples of explaining a technical product simply."],
];
const COMMENTS: [on: string, by: number, text: string, reply?: [by: number, text: string]][] = [
  ["New homes launch campaign", 1, "Do we have anyone who has shot show homes before?", [0, "Yes, the photographer from the Oakline job. I'll check her dates."]],
  ["Riverside development brand", 3, "They've asked for three name options by Friday.", [0, "Sana, could you take the first pass?"]],
  ["Practice websites", 2, "Worth offering a pilot with two practices? It gets the partners past the committee stage."],
  ["Online store rebuild", 3, "Spoke to them this morning. Still keen, just waiting on the stock system."],
  ["Stratum Software", 0, "They've introduced us to Finch Analytics. Let's say thank you properly."],
  ["Launch website", 0, "If there's no news by Monday I'll call rather than email."],
  ["Harbour & Vale", 1, "The spa photos from last summer are in the shared folder.", [0, "Perfect, thank you."]],
];

/* ============================================================ */
export function buildSampleData(s: Space, now: Date): void {
  const { ws } = s, t0 = now.getTime();
  // the past year's changes each get a second of their own, in order
  const iso = (daysAgo: number, hour = 10, minute = 0) => { const d = new Date(t0 - daysAgo * DAY); d.setHours(hour, minute, 0, 0); return new Date(Math.min(d.getTime(), daysAgo >= 0 ? t0 - 60_000 : Infinity)).toISOString(); };
  const day = (fromToday: number) => new Date(t0 + fromToday * DAY).toLocaleDateString("en-CA");
  const team = s.members.filter((m) => m.role !== "guest").map((m) => m.id), me = s.me.id;
  const O = { companies: objectId(ws, "companies"), people: objectId(ws, "people"), deals: objectId(ws, "deals") };
  const A = (o: "companies" | "people" | "deals", slug: string) => attrId(ws, o, slug);
  const id = (kind: string, name: string) => demoId(`${ws}:${kind}:${name}`);
  const changes: Omit<Change, "id">[] = [];
  const change = (c: Partial<Change> & Pick<Change, "objectId" | "recordId" | "kind" | "at">) => changes.push({ workspaceId: ws, entryId: null, listId: null, attributeId: null, old: null, new: null, actor: me, source: "person", ...c });
  const byName = new Map<string, CrmRecord>();
  const add = (object: Id, key: string, name: string, given: Values, at: string, by: Id, source: CrmRecord["createdSource"] = "person", logoUrl: string | null = null) => {
    const values = Object.fromEntries(Object.entries(given).filter(([, v]) => v !== null)) as Values;
    const r: CrmRecord = { id: id("record", key), workspaceId: ws, objectId: object, name, values, comms: null, logoUrl, createdAt: at, createdBy: by, createdSource: source, updatedAt: at };
    s.records.set(r.id, r); byName.set(name, r);
    change({ objectId: object, recordId: r.id, kind: "created", actor: by, source, at });
    return r;
  };
  const touch = (r: CrmRecord, at: string) => { if (at > r.updatedAt) r.updatedAt = at; };

  /* ---- companies and their people ---- */
  const peopleOf = new Map<Id, CrmRecord[]>();
  const used = new Set<string>();
  let person = 0;
  COMPANIES.forEach((c, i) => {
    const owner = team[demoPick(`owner:${c.name}`, team.length)]!, added = 420 - i * 6 - demoPick(c.name, 5);
    const r = add(O.companies, `company:${c.name}`, c.name, {
      [A("companies", "name")]: c.name, [A("companies", "domains")]: [c.domain], [A("companies", "description")]: c.about, [A("companies", "categories")]: [c.category],
      [A("companies", "primary_location")]: { city: c.city, country: "GB" }, [A("companies", "employee_range")]: c.size, [A("companies", "estimated_arr")]: c.arr,
      [A("companies", "foundation_date")]: `${c.founded}-${String(1 + demoPick(c.name, 12)).padStart(2, "0")}-01`, [A("companies", "linkedin")]: `https://linkedin.example/company/${c.domain.replace(".example", "")}`,
      ...(i % 9 === 8 ? {} : { [A("companies", "owner")]: owner }),
      ...(i >= COMPANIES.length - 2 ? Object.fromEntries(["description", "employee_range", "estimated_arr", "foundation_date", "linkedin"].map((k) => [A("companies", k), null])) : {}), // nobody has looked these two up yet
    }, iso(Math.max(4, added), 9, demoPick(c.name, 60)), owner, i % 4 === 0 ? "import" : i % 5 === 0 ? "email" : "person");
    const n = c.client ? 3 + (i % 2) : 1 + (i % 3 === 0 ? 2 : 1);
    const mine: CrmRecord[] = [];
    for (let k = 0; k < n && person < 140 - (COMPANIES.length - i - 1); k++, person++) {
      let first = FIRST[(person * 13 + 5) % FIRST.length]!, last = LAST[(person * 7 + 3) % LAST.length]!;
      while (used.has(`${first} ${last}`)) last = LAST[(LAST.indexOf(last) + 1) % LAST.length]!;
      used.add(`${first} ${last}`);
      const full = `${first} ${last}`;
      mine.push(add(O.people, `person:${full}`, full, {
        [A("people", "name")]: { first, last, full }, [A("people", "email_addresses")]: [`${first}.${last}@${c.domain}`.toLowerCase()], [A("people", "company")]: [r.id],
        [A("people", "job_title")]: k === 0 && c.size === "1-10" ? "Founder" : TITLES[(person * 4 + k) % TITLES.length]!,
        ...(person % 5 !== 4 ? { [A("people", "phone_numbers")]: [`+447700900${String(person % 1000).padStart(3, "0")}`] } : {}),
        [A("people", "primary_location")]: { city: c.city, country: "GB" }, ...(person % 3 === 0 ? { [A("people", "linkedin")]: `https://linkedin.example/in/${first}-${last}`.toLowerCase() } : {}),
        ...(k === 0 ? { [A("people", "owner")]: owner } : {}),
      }, iso(Math.max(2, added - 2 - k * 11), 11, demoPick(full, 60)), owner, k === 0 ? "person" : k % 2 ? "email" : "calendar"));
    }
    r.values[A("companies", "team")] = mine.map((p) => p.id);
    peopleOf.set(r.id, mine);
  });

  /* ---- deals, and every stage they've been through ---- */
  const stage = A("deals", "stage");
  for (const d of DEALS) {
    const c = byName.get(d.company)!, people = peopleOf.get(c.id)!.slice(0, 2), owner = team[d.owner % team.length]!;
    const close = d.closed !== null ? day(-d.closed) : d.due !== null ? day(d.due) : null;
    const r = add(O.deals, `deal:${d.name}:${d.company}`, d.name, {
      [A("deals", "name")]: d.name, [stage]: d.stage, [A("deals", "owner")]: owner, [A("deals", "value")]: d.value, [A("deals", "associated_company")]: [c.id],
      [A("deals", "associated_people")]: people.map((p) => p.id), ...(close ? { [A("deals", "close_date")]: close } : {}),
    }, iso(d.created, 9 + demoPick(d.name, 8), demoPick(d.name, 60)), owner);
    const steps: [string | null, string, number][] = [[null, "lead", d.created]];
    if (d.started !== null) steps.push(["lead", "in-progress", d.started]);
    if (d.closed !== null) steps.push(["in-progress", d.stage, d.closed]);
    for (const [from, to, ago] of steps) {
      const at = from ? iso(ago, 14, demoPick(`${d.name}${to}`, 60)) : r.createdAt;
      change({ objectId: O.deals, recordId: r.id, kind: "value", attributeId: stage, old: from, new: to, actor: owner, at });
      touch(r, at);
    }
    const push = (rec: CrmRecord, a: Id) => { rec.values[a] = [...((rec.values[a] as Id[] | undefined) ?? []), r.id]; };
    push(c, A("companies", "associated_deals")); people.forEach((p) => push(p, A("people", "associated_deals")));
  }
  // one that changed its mind on price, so a deal has more than its stage in its history
  const big = byName.get("New homes launch campaign")!;
  change({ objectId: O.deals, recordId: big.id, kind: "value", attributeId: A("deals", "value"), old: 64000, new: 85000, at: iso(19, 16, 5) });

  /* ---- mailboxes, emails and meetings ---- */
  const box = (n: number, share: "metadata" | "subject" | "full") => {
    const m = s.members.find((x) => x.id === team[n])!, x = { id: id("mailbox", m.email), workspaceId: ws, userId: m.id, mailAccountId: id("account", m.email), calendarId: "primary", address: m.email, share, shareWith: [], signature: n ? "" : "Daniel Okai\nFoundrise", enabled: true, lastSyncAt: new Date(t0 - 4 * 60_000).toISOString(), error: null, progress: 100 };
    s.mailboxes.set(x.id, x);
    return x;
  };
  const boxes = [box(0, "full"), box(1, "subject"), box(2, "metadata")];
  s.mailAccounts = [{ id: boxes[0]!.mailAccountId, address: boxes[0]!.address, provider: "google" }, { id: id("account", "projects"), address: "projects@foundrise.example", provider: "google" }];
  const interaction = (i: Omit<Interaction, "id" | "workspaceId" | "createdAt" | "body" | "outcome"> & Partial<Pick<Interaction, "body" | "outcome">>, key: string) => {
    const x: Interaction = { id: id("interaction", key), workspaceId: ws, createdAt: i.at, body: null, outcome: null, ...i };
    s.interactions.set(x.id, x);
    return x;
  };
  let n = 0;
  COMPANIES.forEach((c, ci) => {
    const company = byName.get(c.name)!, people = peopleOf.get(company.id)!;
    const live = DEALS.some((d) => d.company === c.name && d.closed === null);
    if (!live && !c.client && ci % 4 === 3) return; // a few nobody has written to yet
    const count = live ? 7 + (ci % 4) : c.client ? 5 + (ci % 3) : 2 + (ci % 2);
    for (let k = 0; k < count; k++, n++) {
      const p = people[k % Math.min(people.length, 2)]!, mine = boxes[(ci + (k % 4 === 3 ? 1 : 0)) % boxes.length]!, who = s.members.find((m) => m.id === mine.userId)!;
      const ago = live ? 1.2 + k * (3 + (ci % 5)) : c.client ? 6 + k * (17 + (ci % 7)) : 48 + k * 26 + ci;
      const email = (p.values[A("people", "email_addresses")] as string[])[0]!;
      if (k % 3 === 2) {
        const at = iso(ago, 10 + (n % 6), n % 2 ? 30 : 0);
        interaction({ kind: "meeting", direction: null, at, endsAt: new Date(Date.parse(at) + (n % 2 ? 0.5 : 1) * HOUR).toISOString(), title: `${MEETINGS[n % MEETINGS.length]!}: ${c.name}`, userId: who.id, share: mine.share, threadId: null, mailboxId: mine.id, participants: [{ email: who.email, name: who.name, role: "organizer" }, { email, name: p.name, role: "to" }], recordIds: [p.id, company.id] }, `meeting:${c.name}:${k}`);
        continue;
      }
      const t = THREADS[n % THREADS.length]!, first = (p.values[A("people", "name")] as { first: string }).first, last = t.lines[t.lines.length - 1]!, out = last[0] === "us";
      const x = interaction({ kind: "email", direction: out ? "out" : "in", at: iso(ago, 9 + (n % 8), (n * 7) % 60), endsAt: null, title: t.title, userId: who.id, share: mine.share, threadId: `demo-thread-${c.domain}-${k}`, mailboxId: mine.id, participants: out ? [{ email: who.email, name: who.name, role: "from" }, { email, name: p.name, role: "to" }] : [{ email, name: p.name, role: "from" }, { email: who.email, name: who.name, role: "to" }], recordIds: [p.id, company.id] }, `email:${c.name}:${k}`);
      s.threads.set(x.id, t.lines.map(([from, text, hoursAfter]) => ({ from, text: text.replace("{first}", first), hoursAfter })));
    }
    if (live && ci % 2 === 0) { // something in the diary
      const p = people[0]!, who = s.members.find((m) => m.id === boxes[ci % boxes.length]!.userId)!, at = iso(-(1 + (ci % 9)), 10 + (ci % 6), 0);
      interaction({ kind: "meeting", direction: null, at, endsAt: new Date(Date.parse(at) + HOUR).toISOString(), title: `${MEETINGS[ci % MEETINGS.length]!}: ${c.name}`, userId: who.id, share: "full", threadId: null, mailboxId: boxes[ci % boxes.length]!.id, participants: [{ email: who.email, name: who.name, role: "organizer" }, { email: (p.values[A("people", "email_addresses")] as string[])[0]!, name: p.name, role: "to" }], recordIds: [p.id, company.id] }, `next:${c.name}`);
    }
  });

  /* ---- calls ---- */
  const call = (company: string, ago: number, title: string, minutes: number, outcome: string, transcript: string, summary: string, actions: string[]) => {
    const c = byName.get(company)!, p = peopleOf.get(c.id)![0]!, first = p.name.split(" ")[0]!, at = iso(ago, 15, 0);
    const i = interaction({ kind: "call", direction: null, at, endsAt: null, title, body: summary || "Spoke for a few minutes.", outcome, userId: me, share: "full", threadId: null, mailboxId: null, participants: [], recordIds: [p.id, c.id] }, `call:${title}`);
    const x = id("call", title);
    s.calls.set(x, { id: x, workspaceId: ws, title, at, durationMin: minutes, recordIds: [p.id, c.id], interactionId: i.id, transcript: transcript.split("{them}").join(first), summary, actions, createdBy: me, createdAt: at });
  };
  call("Castleford Homes", 6, "Budget and timings with Castleford", 24, "Connected", "Daniel: Thanks for making the time. How did the board meeting go?\n{them}: Better than I expected. They like the plan, but photography has to wait until next year.\nDaniel: That's fine. We'll take it out of this phase and price it separately.\n{them}: Could you send me the new figures by Thursday?\nDaniel: Yes, I'll send them on Wednesday, with the plot finder examples.\n{them}: Perfect. If the numbers work we can sign this month.", "The board is behind the plan, as long as photography moves to next year. They could sign this month if the revised figures work.", ["Send revised figures by Wednesday", "Share the plot finder examples", "Price photography separately"]);
  call("Stratum Software", 12, "Demo film planning", 31, "Connected", "Daniel: What should people feel after watching it?\n{them}: That it's simpler than what they have now. We lose people when we list features.\nDaniel: So one story, start to finish. A site manager on a wet Monday.\n{them}: Exactly. We'll find you two customers to speak to.\nDaniel: Great. I'll send three outlines by Friday.", "They want one simple story rather than a list of features, told through a site manager's day.", ["Send three outlines by Friday", "Two customers to interview, from them"]);
  call("Quillstream", 4, "Checking in on the launch date", 9, "Left a voicemail", "", "", []);
  call("Finch Analytics", 2, "First conversation with Finch", 18, "Connected", "Daniel: What made you get in touch?\n{them}: Stratum showed us their new site. Ours doesn't explain what we do.\nDaniel: Who reads it, buyers or data teams?\n{them}: Both, and that's the trouble. We'll share our sales deck so you can see how we say it in person.\nDaniel: Lovely. I'll come back with two or three ideas next week.", "", []);

  /* ---- notes, comments, files ---- */
  NOTES.forEach(([on, title, text, pinned], i) => {
    const r = byName.get(on)!, at = iso(2 + i * 4, 11 + (i % 5), 20), x = id("note", title), by = team[i % team.length]!;
    s.notes.set(x, { id: x, workspaceId: ws, recordId: r.id, linkedIds: [], title, body: textBlocks(text), text: text.replace(/^(## |- \[ \] |- )/gm, ""), pinned: !!pinned, interactionId: null, createdBy: by, createdAt: at, updatedAt: at });
  });
  COMMENTS.forEach(([on, by, text, reply], i) => {
    const r = byName.get(on)!, x = id("comment", text), at = iso(1 + i * 2, 13, 10 + i);
    const base = { workspaceId: ws, recordId: r.id, entryId: null, resolvedAt: null, editedAt: null };
    s.comments.set(x, { ...base, id: x, threadId: null, body: text, mentions: [], reactions: i % 3 === 0 ? { "👍": [team[(by + 1) % team.length]!] } : {}, createdBy: team[by]!, createdAt: at });
    if (reply) { const y = id("comment", reply[1]); s.comments.set(y, { ...base, id: y, threadId: x, body: reply[1], mentions: [], reactions: {}, createdBy: team[reply[0]]!, createdAt: new Date(Date.parse(at) + 47 * 60_000).toISOString() }); }
  });
  ([["Castleford Homes", "Castleford brief.pdf", "application/pdf", 482_113], ["Castleford Homes", "Plot plan.png", "image/png", 1_204_882], ["Stratum Software", "Brand guidelines.pdf", "application/pdf", 3_410_220], ["Harbour & Vale", "Guest interviews.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", 88_410], ["Oakline Property", "Riverside names.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", 24_900]] as const).forEach(([on, name, mime, size], i) => {
    const r = byName.get(on)!, x = id("file", name);
    s.files.set(x, { id: x, workspaceId: ws, recordId: r.id, name, path: `${ws}/${r.id}/${x}-${name}`, mime, size, createdBy: team[i % team.length]!, createdAt: iso(3 + i * 6, 12, 0) });
  });

  /* ---- tasks ---- */
  ([
    ["Send revised figures to Castleford", 0, 0, ["New homes launch campaign", "Castleford Homes"]], ["Share plot finder examples", 1, 0, ["Castleford Homes"]], ["Call Quillstream about the new launch date", -1, 0, ["Launch website", "Quillstream"]],
    ["Two or three ideas for Finch", 4, 0, ["Forecasting product site", "Finch Analytics"]], ["Three outlines for the demo film", 2, 0, ["Sales deck and demo film", "Stratum Software"]], ["Thank Stratum for the introduction", 1, 0, ["Stratum Software"]],
    ["First pass at Riverside names", 2, 3, ["Riverside development brand"]], ["Book photographer for show homes", 6, 1, ["New homes launch campaign"]], ["Pilot offer for two practices", 3, 2, ["Practice websites", "Ashdown Vets"]],
    ["Check stock system date with Peak & Pine", 5, 3, ["Online store rebuild"]], ["Renewal chat with Tally & Co", 7, 2, ["Content retainer 2027"]], ["Test plan for the booking journey", 3, 1, ["Booking journey redesign", "Harbour & Vale"]], ["Portfolio references for Foxglove", 9, 3, ["Portfolio site"]],
  ] as [string, number, number, string[]][]).forEach(([title, due, who, on], i) => {
    const x = id("task", title), t: CrmTask = { id: x, title, done: false, dueDate: day(due), assigneeId: team[who]!, createdBy: me, createdAt: iso(3 + (i % 6), 9, i), completedAt: null, projectId: "p-crm", recordIds: on.map((y) => byName.get(y)!.id) };
    s.tasks.set(x, t);
  });
  (["Send the proposal to Ashdown Vets|Practice websites|9", "Add Bramble & Birch's samples to the brief|Packaging refresh|6", "Say thank you to Lumen Dental|Lumen Dental|14"]).forEach((l) => {
    const [title, on, ago] = l.split("|") as [string, string, string], x = id("task", title);
    s.tasks.set(x, { id: x, title, done: true, dueDate: day(-Number(ago)), assigneeId: me, createdBy: me, createdAt: iso(Number(ago) + 5), completedAt: day(-Number(ago)), projectId: "p-crm", recordIds: [byName.get(on)!.id] });
  });

  /* ---- lists ---- */
  const opts = (xs: [string, string, OptionColor, Partial<AttrOption>?][]): AttrOption[] => xs.map(([i, title, color, more]) => ({ id: i, title, color, ...more }));
  const makeList = (key: string, name: string, icon: string, color: OptionColor, object: Id, position: number, attrs: [slug: string, title: string, type: AttrType, config?: AttrConfig][], board: string, cols: string[]) => {
    const lid = id("list", key), a = (slug: string) => id("listattr", `${key}.${slug}`);
    s.lists.set(lid, { id: lid, workspaceId: ws, objectId: object, name, slug: key, icon, color, position, archived: false, access: { workspace: 2, members: {} }, createdBy: me, createdAt: iso(200 - position * 40) });
    attrs.forEach(([slug, title, type, config], i) => {
      const x: Attribute = { id: a(slug), workspaceId: ws, objectId: null, listId: lid, slug, title, description: "", type, config: config ?? {}, multi: false, required: false, unique: false, system: false, archived: false, defaultValue: null, position: i };
      s.attributes.set(x.id, x);
    });
    const col = (c: string) => ({ col: { attr: c.startsWith("$") ? c : a(c) } });
    const view = (vname: string, kind: "table" | "board", config: Partial<ViewConfig>, p: number) => { const v = id("view", `${key}.${vname}`); s.views.set(v, { id: v, workspaceId: ws, objectId: null, listId: lid, name: vname, kind, config: { columns: cols.map(col), filter: null, sorts: [], groupBy: null, ...config }, position: p, personal: false, createdBy: me }); };
    view("Board", "board", { groupBy: { attr: a(board) }, timeInStage: true }, 0);
    view("Everything", "table", {}, 1);
    let at = 0;
    const put = (record: string, ago: number, values: Record<string, Value>, past: string[] = []) => {
      const r = byName.get(record)!, x = id("entry", `${key}:${record}`), made = iso(ago, 10, at % 60);
      const e: CrmEntry = { id: x, workspaceId: ws, listId: lid, recordId: r.id, values: Object.fromEntries(Object.entries(values).map(([k, v]) => [a(k), v])), position: at++, createdAt: made, createdBy: me, updatedAt: made };
      s.entries.set(x, e);
      const base = { objectId: object, recordId: r.id, entryId: x, listId: lid };
      change({ ...base, kind: "entry_added", at: made });
      const path = [...past, String(values[board])];
      path.forEach((v, i) => { const when = i ? iso(Math.max(1, ago - Math.round((ago * i) / path.length)), 15, at % 60) : made; change({ ...base, kind: "value", attributeId: a(board), old: i ? path[i - 1]! : null, new: v, at: when }); if (when > e.updatedAt) e.updatedAt = when; });
    };
    return { lid, a, put };
  };
  const newBiz = makeList("new_business", "New business", "target", "violet", O.companies, 0, [
    ["stage", "Stage", "status", { options: opts([["target", "Target", "grey", { targetDays: 14, outcome: "open" }], ["contacted", "Contacted", "blue", { targetDays: 10, outcome: "open" }], ["meeting", "Meeting", "teal", { targetDays: 14, outcome: "open" }], ["proposal", "Proposal", "yellow", { targetDays: 21, outcome: "open" }], ["client", "Client", "green", { outcome: "won", celebrate: true }], ["not-now", "Not now", "red", { outcome: "lost" }]]) }],
    ["owner", "Owner", "user"], ["value", "Estimated value", "currency", { currency: "GBP", display: "symbol", decimals: 0 }], ["source", "Source", "select", { options: opts([["referral", "Referral", "green"], ["website", "Website", "blue"], ["event", "Event", "violet"], ["outbound", "Outbound", "orange"]]) }], ["next_step", "Next step", "text"], ["fit", "Fit", "rating"],
  ], "stage", ["$name", "stage", "value", "owner", "source", "next_step", "fit"]);
  const path = ["target", "contacted", "meeting", "proposal", "client"], sources = ["referral", "website", "event", "outbound"], steps = ["Send examples", "Book a call", "Chase the brief", "Write the proposal", "Agree a start date"];
  ([["Castleford Homes", "proposal"], ["Ashdown Vets", "proposal"], ["Finch Analytics", "contacted"], ["Quillstream", "proposal"], ["Bramble & Birch", "meeting"], ["Ridgeway Solar", "meeting"], ["Foxglove Interiors", "proposal"], ["Seaglass Travel", "meeting"], ["Pitchside", "contacted"], ["Tern & Tide", "contacted"], ["Whitcombe Wines", "contacted"], ["Arden Wealth", "contacted"], ["Copperfield Lettings", "meeting"], ["Thornbury Capital", "target"], ["Bluebell Nurseries", "target"], ["Clearwell Opticians", "target"], ["Tamarind Table", "target"], ["Polaris Learning", "target"], ["Maple Court Care", "not-now"], ["Signal House", "not-now"], ["Meridian Payroll", "client"], ["Tidewell Studios", "client"]] as [string, string][]).forEach(([c, st], i) => {
    const before = st === "not-now" ? ["target", "contacted"] : path.slice(0, path.indexOf(st));
    newBiz.put(c, 12 + i * 5, { stage: st, owner: team[i % team.length]!, value: 8000 + demoPick(c, 40) * 1500, source: sources[i % 4]!, ...(st === "client" || st === "not-now" ? {} : { next_step: steps[i % steps.length]! }), fit: 2 + demoPick(c, 4) }, before);
  });
  const renew = makeList("renewals", "Client renewals", "refresh", "teal", O.companies, 1, [
    ["status", "Status", "status", { options: opts([["healthy", "Healthy", "green", { outcome: "open" }], ["due", "Renewal due", "yellow", { targetDays: 21, outcome: "open" }], ["at-risk", "At risk", "red", { targetDays: 14, outcome: "open" }], ["renewed", "Renewed", "blue", { outcome: "won", celebrate: true }]]) }],
    ["renewal_date", "Renewal date", "date"], ["annual_value", "Annual value", "currency", { currency: "GBP", display: "symbol", decimals: 0 }], ["account_lead", "Account lead", "user"], ["notes", "Notes", "text"],
  ], "status", ["$name", "status", "renewal_date", "annual_value", "account_lead", "notes"]);
  COMPANIES.filter((c) => c.client).slice(0, 13).forEach((c, i) => {
    const st = ["healthy", "healthy", "due", "renewed", "healthy", "at-risk", "due"][i % 7]!;
    renew.put(c.name, 30 + i * 9, { status: st, renewal_date: day(st === "renewed" ? 330 - i * 5 : st === "due" ? 12 + i * 2 : 60 + i * 14), annual_value: 12000 + demoPick(c.name, 12) * 3000, account_lead: team[i % team.length]!, ...(st === "at-risk" ? { notes: "New marketing lead. Introduce the team before the renewal." } : {}) }, st === "healthy" ? [] : ["healthy"]);
  });
  const guests = makeList("spring_breakfast", "Spring breakfast guests", "calendar", "orange", O.people, 2, [
    ["reply", "Reply", "status", { options: opts([["to-invite", "To invite", "grey", { outcome: "open" }], ["invited", "Invited", "blue", { targetDays: 7, outcome: "open" }], ["coming", "Coming", "green", { outcome: "won", celebrate: true }], ["cant", "Can't make it", "red", { outcome: "lost" }]]) }],
    ["dietary", "Dietary needs", "text"], ["plus_one", "Bringing someone", "checkbox"], ["host", "Host", "user"],
  ], "reply", ["$name", "reply", "dietary", "plus_one", "host"]);
  [...peopleOf.values()].map((p) => p[0]!).filter((_, i) => i % 2 === 0).slice(0, 26).forEach((p, i) => {
    const st = ["coming", "invited", "coming", "to-invite", "invited", "cant"][i % 6]!;
    guests.put(p.name, 16 - (i % 9), { reply: st, ...(i % 5 === 0 ? { dietary: ["Vegetarian", "No nuts", "Vegan"][i % 3]! } : {}), ...(st === "coming" && i % 4 === 0 ? { plus_one: true } : {}), host: team[i % team.length]! }, st === "to-invite" ? [] : st === "invited" ? ["to-invite"] : ["to-invite", "invited"]);
  });

  /* ---- a few more views, a rule, favourites ---- */
  const view = (o: "companies" | "people" | "deals", name: string, kind: "table" | "board", config: Partial<ViewConfig>, cols: string[], position: number, personal = false) => {
    const x = id("view", `${o}.${name}`);
    s.views.set(x, { id: x, workspaceId: ws, objectId: O[o], listId: null, name, kind, config: { columns: cols.map((c) => ({ col: { attr: c.startsWith("$") ? c : A(o, c) } })), filter: null, sorts: [], groupBy: null, ...config }, position, personal, createdBy: me });
    return x;
  };
  view("deals", "Closing this month", "table", { filter: { join: "and", items: [{ col: { attr: A("deals", "close_date") }, op: "within", range: { unit: "month", n: 1, dir: "this" } }, { col: { attr: stage }, op: "any_of", value: ["lead", "in-progress"] }] }, sorts: [{ col: { attr: A("deals", "close_date") }, dir: "asc" }] }, ["$name", "stage", "value", "associated_company", "owner", "close_date"], 2);
  const mineView = view("deals", "My open deals", "table", { filter: { join: "and", items: [{ col: { attr: A("deals", "owner") }, op: "is", value: "$me" }, { col: { attr: stage }, op: "any_of", value: ["lead", "in-progress"] }] }, sorts: [{ col: { attr: A("deals", "value") }, dir: "desc" }] }, ["$name", "stage", "value", "associated_company", "close_date", "$next_task"], 3, true);
  view("companies", "By category", "table", { groupBy: { attr: A("companies", "categories") } }, ["$name", "domains", "owner", "last_interaction", "connection_strength", "associated_deals"], 1);
  view("companies", "Gone quiet", "table", { filter: { join: "and", items: [{ col: { attr: A("companies", "last_interaction") }, op: "before", value: day(-45) }, { col: { attr: A("companies", "associated_deals") }, op: "not_empty" }] }, sorts: [{ col: { attr: A("companies", "last_interaction") }, dir: "asc" }] }, ["$name", "owner", "last_interaction", "strongest_connection", "associated_deals"], 2);
  const ruleId = id("rule", "won");
  s.rules.set(ruleId, { id: ruleId, workspaceId: ws, objectId: O.deals, name: "Won deals need a value", enabled: true, when: { join: "and", items: [{ col: { attr: stage }, op: "any_of", value: ["won"] }] }, attributeId: A("deals", "value"), must: "filled", values: [] });
  ([["list", newBiz.lid, null], ["record", byName.get("Castleford Homes")!.id, "Clients to watch"], ["record", byName.get("Stratum Software")!.id, "Clients to watch"], ["view", mineView, null]] as const).forEach(([kind, refId, folder], position) => { const x = id("favorite", refId); s.favorites.set(x, { id: x, workspaceId: ws, userId: me, kind, refId, folder, position }); });

  /* ---- reports ---- */
  const dash = (name: string, position: number) => { const x = id("dashboard", name); s.dashboards.set(x, { id: x, workspaceId: ws, name, position, access: { workspace: 2, members: {} }, createdBy: me }); return x; };
  const report = (dashboardId: Id, name: string, type: Report["type"], config: Partial<Report["config"]>, w: 1 | 2 | 3, position: number, h: 1 | 2 = 1) => { const x = id("report", `${dashboardId}:${name}`); s.reports.set(x, { id: x, workspaceId: ws, dashboardId, name, type, config: { source: { objectId: O.deals }, filter: null, metric: { fn: "count" }, chart: "bar", ...config }, layout: { w, h, position } }); };
  const open = { join: "and" as const, items: [{ col: { attr: stage }, op: "any_of" as const, value: ["lead", "in-progress"] }] }, won = { join: "and" as const, items: [{ col: { attr: stage }, op: "any_of" as const, value: ["won"] }] };
  const value = { attr: A("deals", "value") };
  const sales = dash("Sales", 0), clients = dash("Clients and contacts", 1);
  report(sales, "Open pipeline", "insight", { filter: open, metric: { fn: "sum", col: value }, chart: "number" }, 1, 0);
  report(sales, "Won this year", "stage_changed", { status: stage, stages: ["won"], metric: { fn: "sum", col: value }, range: { unit: "year", n: 1, dir: "this" }, chart: "number", target: 500000 }, 1, 1);
  report(sales, "Average won deal", "insight", { filter: won, metric: { fn: "avg", col: value }, chart: "number" }, 1, 2);
  report(sales, "Value won by month", "stage_changed", { status: stage, stages: ["won"], metric: { fn: "sum", col: value }, bucket: "month", range: { unit: "month", n: 12, dir: "last" }, chart: "bar" }, 2, 3);
  report(sales, "From lead to won", "funnel", { status: stage, stages: ["lead", "in-progress", "won"], chart: "funnel" }, 1, 4);
  report(sales, "Open pipeline by owner", "insight", { filter: open, metric: { fn: "sum", col: value }, groupBy: { attr: A("deals", "owner") }, segmentBy: { attr: stage }, chart: "stacked" }, 2, 5);
  report(sales, "Days in each stage", "time_in_stage", { status: stage, stages: ["lead", "in-progress"], stat: "avg", chart: "bar" }, 1, 6);
  report(clients, "Companies by category", "insight", { source: { objectId: O.companies }, groupBy: { attr: A("companies", "categories") }, chart: "bar" }, 2, 0);
  report(clients, "Connection strength", "insight", { source: { objectId: O.companies }, groupBy: { attr: A("companies", "connection_strength") }, chart: "pie" }, 1, 1);
  report(clients, "New people by month", "historical", { source: { objectId: O.people }, bucket: "month", range: { unit: "month", n: 12, dir: "last" }, chart: "line" }, 2, 2);
  report(clients, "Deals that moved each week", "stage_changed", { status: stage, bucket: "week", range: { unit: "week", n: 12, dir: "last" }, chart: "bar" }, 1, 3);

  /* ---- templates ---- */
  ([["Introduction", "{{company.name|Your team}} and Foundrise", "Hi {{first_name|there}},\n\nI've been looking at what {{company.name|your team}} does, and I think we could help. We design sites and campaigns for growing British businesses.\n\nWould a 20-minute call next week be useful?\n\n{{sender.first_name}}"],
    ["After a first call", "Good to talk today", "Hi {{first_name|there}},\n\nThank you for your time today. Here's what I took away, so tell me if I've missed anything:\n\n1. \n2. \n3. \n\nI'll come back to you by the end of the week with a plan and a price.\n\n{{sender.first_name}}"],
    ["Proposal follow up", "Any questions about the proposal?", "Hi {{first_name|there}},\n\nHave you had a chance to look at the proposal? I'm happy to talk through any part of it, or to change the order of the work if that helps.\n\n{{sender.first_name}}"],
    ["Checking in", "How are things at {{company.name|your end}}?", "Hi {{first_name|there}},\n\nIt's been a while. How has the year been so far? If there's anything on your list we could take off it, I'd love to hear.\n\n{{sender.first_name}}"]] as const).forEach(([name, subject, body], i) => { const x = id("template", name); s.emailTemplates.set(x, { id: x, workspaceId: ws, name, subject, body, shared: true, createdBy: team[i % team.length]!, updatedAt: iso(20 + i * 9) }); });
  ([["First call", "First call", "## About them\n## What they want to change\n## Budget and timing\n## Next steps\n- [ ] "], ["Monthly catch-up", "Catch-up", "## What went well\n## What needs attention\n## Next month\n- [ ] "]] as const).forEach(([name, title, text]) => { const x = id("notetemplate", name); s.noteTemplates.set(x, { id: x, workspaceId: ws, name, title, body: textBlocks(text), createdBy: me }); });

  /* ---- sequences ---- */
  const settings = { ...DEFAULT_SEQUENCE_SETTINGS };
  const seq = (name: string, stepsOf: [number, string, string, boolean][], ago: number) => {
    const x = id("sequence", name), steps = stepsOf.map(([delayDays, subject, body, reply], i) => ({ id: `s${i + 1}`, delayDays, subject, body, reply }));
    s.sequences.set(x, { id: x, workspaceId: ws, name, access: { workspace: 2, members: {} }, steps, settings, published: { steps: structuredClone(steps), settings: { ...settings }, version: 1 }, enabled: true, createdBy: me, createdAt: iso(ago), updatedAt: iso(ago - 3) });
    return x;
  };
  const lead = seq("New lead follow up", [[0, "Helping {{company.name|your team}} grow", "Hi {{first_name|there}},\n\nI came across {{company.name|your team}} and liked what I saw. We help businesses like yours turn more visitors into customers.\n\nCould we have a short call next week?\n\n{{sender.first_name}}", false], [3, "", "Hi {{first_name|there}},\n\nI know it's a busy time of year. Here's a recent project that might be useful: we helped a hotel group raise direct bookings by a third.\n\nWorth a conversation?\n\n{{sender.first_name}}", true], [5, "", "Hi {{first_name|there}},\n\nI'll leave it here for now. If the timing's better in a few months, just reply to this email and it will reach me.\n\nAll the best,\n{{sender.first_name}}", true]], 60);
  seq("Win back past clients", [[0, "It's been a while", "Hi {{first_name|there}},\n\nWe loved working with {{company.name|you}}. I'd like to hear how things have gone since, and share a couple of ideas we've had.\n\nAre you free for a coffee this month?\n\n{{sender.first_name}}", false], [6, "", "Hi {{first_name|there}},\n\nNo rush at all. If it's easier, reply with one thing you'd change about your site and I'll send some thoughts back.\n\n{{sender.first_name}}", true]], 35);
  COMPANIES.filter((c) => !c.client).slice(16, 28).forEach((c, i) => {
    const p = peopleOf.get(byName.get(c.name)!.id)![0]!, status = (["finished", "active", "replied", "active", "finished", "meeting", "active", "unsubscribed", "replied", "active", "paused", "finished"] as const)[i]!, step = status === "finished" ? 3 : 1 + (i % 2), start = 6 + i * 2, x = id("enrollment", p.name), going = status === "active" || status === "paused";
    const e: Enrollment = { id: x, workspaceId: ws, sequenceId: lead, recordId: p.id, email: (p.values[A("people", "email_addresses")] as string[])[0]!, userId: me, mailboxId: boxes[0]!.id, status, step, nextAt: status === "active" ? iso(-(1 + (i % 4)), 9, 30) : null, version: 1, threadId: `demo-seq-${x}`, createdAt: iso(start, 9, 5), endedAt: going ? null : iso(Math.max(1, start - 4), 11, 0), error: null };
    s.enrollments.set(x, e);
    if (status === "unsubscribed") s.unsubscribes.add(e.email);
    for (let k = 0; k < Math.min(step, 3); k++) { const o = id("outbox", `${x}:${k}`), at = iso(Math.max(0.2, start - k * 4), 9, 32 + k); s.outbox.set(o, { id: o, workspaceId: ws, userId: me, mailboxId: boxes[0]!.id, kind: "sequence", to: [e.email], cc: [], bcc: [], subject: k ? `Re: Helping ${c.name} grow` : `Helping ${c.name} grow`, body: k ? "Following up on my last note." : `Hi ${p.name.split(" ")[0]},\n\nCould we have a short call next week?`, recordId: p.id, enrollmentId: x, threadId: e.threadId, status: "sent", sendAt: at, sentAt: at, error: null, createdAt: at }); }
  });
  const later = peopleOf.get(byName.get("Castleford Homes")!.id)![0]!, ob = id("outbox", "scheduled");
  s.outbox.set(ob, { id: ob, workspaceId: ws, userId: me, mailboxId: boxes[0]!.id, kind: "single", to: [(later.values[A("people", "email_addresses")] as string[])[0]!], cc: [], bcc: [], subject: "Revised figures", body: `Hi ${later.name.split(" ")[0]},\n\nHere are the revised figures, with photography moved to next year.\n\nDaniel`, recordId: later.id, enrollmentId: null, threadId: null, status: "queued", sendAt: iso(-1, 9, 0), sentAt: null, error: null, createdAt: new Date(t0 - 2 * HOUR).toISOString() });

  /* ---- workflows ---- */
  const flow = (name: string, description: string, graph: WorkflowGraph, enabled: boolean, ago: number) => { const x = id("workflow", name); s.workflows.set(x, { id: x, workspaceId: ws, name, description, draft: graph, published: structuredClone(graph), version: 1, enabled, createdBy: me, createdAt: iso(ago), updatedAt: iso(ago - 1) }); return x; };
  const wonFlow = flow("When a deal is won", "Sets up the kick-off and tells the team.", {
    trigger: { type: "value_changed", config: { objectId: O.deals, attributeId: stage, to: ["won"] } }, first: "task",
    blocks: {
      task: { id: "task", type: "create_task", title: "Plan the kick-off", config: { title: "Book the kick-off for {{trigger.record.name}}", record: "{{trigger.record}}", assignee: ["{{trigger.record.owner}}"], dueDays: 2 }, next: { next: "party" } },
      party: { id: "party", type: "celebrate", config: { message: "{{trigger.record.name}} is won!", to: [], record: "{{trigger.record}}" }, next: {} },
    },
  }, true, 90);
  const bigFlow = flow("Big deal alert", "Tells Daniel about new deals worth £25,000 or more.", {
    trigger: { type: "record_created", config: { objectId: O.deals } }, first: "size",
    blocks: {
      size: { id: "size", type: "filter", title: "Worth £25,000 or more", config: { check: "record", record: "{{trigger.record}}", filter: { join: "and", items: [{ col: value, op: "gte", value: 25000 }] } }, next: { next: "tell" } },
      tell: { id: "tell", type: "notify", config: { to: [me], title: "New deal: {{trigger.record.name}}", body: "Worth {{trigger.record.value}}, looked after by {{trigger.record.owner}}.", record: "{{trigger.record}}" }, next: {} },
    },
  }, true, 75);
  flow("Monday check on quiet deals", "Every Monday, a task for each deal that's still in progress and past its expected close.", {
    trigger: { type: "schedule", config: { every: "week", weekdays: [1], time: "09:00", timezone: "Europe/London" } }, first: "find",
    blocks: {
      find: { id: "find", type: "find_records", title: "Deals past their date", config: { objectId: O.deals, filter: { join: "and", items: [{ col: { attr: stage }, op: "any_of", value: ["in-progress"] }, { col: { attr: A("deals", "close_date") }, op: "within", range: { unit: "month", n: 3, dir: "last" } }] }, limit: 25 }, next: { next: "each" } },
      each: { id: "each", type: "loop", config: { items: "{{steps.find.records}}", limit: 25 }, next: { each: "chase" } },
      chase: { id: "chase", type: "create_task", config: { title: "Ask about {{steps.each.item.name}}", record: "{{steps.each.item}}", assignee: ["{{steps.each.item.owner}}"], dueDays: 1 }, next: {} },
    },
  }, false, 40);
  const run = (w: Id, deal: string, ago: number, steps: WorkflowRun["steps"], status: WorkflowRun["status"] = "done") => { const r = byName.get(deal)!, x = id("run", `${w}:${deal}`), at = iso(ago, 14, 31); s.runs.set(x, { id: x, workspaceId: ws, workflowId: w, version: 1, status, trigger: { record: recordRef(r), at, old: "In progress", new: "Won" }, steps: steps.map((y) => ({ ...y, at })), resumeAt: null, startedAt: at, finishedAt: at, error: null }); };
  for (const [deal, ago] of [["Employer brand", 63], ["Studio rate card site", 79], ["Product marketing site", 88]] as const) run(wonFlow, deal, ago, [{ blockId: "task", at: "", ok: true, outcome: "next", output: { title: `Book the kick-off for ${deal}`, due: day(2 - ago) } }, { blockId: "party", at: "", ok: true, outcome: "next", output: { count: 4 } }]);
  run(bigFlow, "Forecasting product site", 3, [{ blockId: "size", at: "", ok: true, outcome: "next" }, { blockId: "tell", at: "", ok: true, outcome: "next", output: { count: 1 } }]);
  run(bigFlow, "Cellar club relaunch", 5, [{ blockId: "size", at: "", ok: true, outcome: "stop" }], "stopped");

  /* ---- notifications ---- */
  const tell = (key: string, x: Pick<CrmNotice, "kind" | "title" | "body"> & { on: string; by: number | null; ago: number; read?: boolean }) => { const r = byName.get(x.on)!, slug = r.objectId === O.deals ? "deals" : "companies", at = iso(x.ago, 10, 12), nid = id("notice", key); s.notices.set(nid, { id: nid, workspaceId: ws, userId: me, kind: x.kind, title: x.title, body: x.body, link: `/crm/o/${slug}/${r.id}`, actor: x.by === null ? null : team[x.by]!, readAt: x.read ? at : null, createdAt: at }); };
  tell("1", { kind: "mention", title: "Theo Vance mentioned you on Practice websites", body: "Worth offering a pilot with two practices?", on: "Practice websites", by: 2, ago: 0.3 });
  tell("2", { kind: "workflow", title: "New deal: Forecasting product site", body: "Worth £47,500, looked after by Daniel Okai.", on: "Forecasting product site", by: null, ago: 3 });
  tell("3", { kind: "assigned", title: "Maya Lin assigned Launch website to you", body: "Owner", on: "Launch website", by: 1, ago: 6, read: true });

  /* ---- a mailbox with two addresses and two signatures, a formatted email with a file, someone away, a protected address ---- */
  const mine = s.mailboxes.get(boxes[0]!.id)!;
  s.mailboxes.set(mine.id, {
    ...mine, sendAs: [{ address: "hello@foundrise.example", name: "Foundrise" }], defaultSignature: "usual",
    signatures: [{ id: "usual", name: "Usual", html: "<p>Daniel Okai<br>Foundrise</p>" }, { id: "short", name: "Short", html: "<p>Daniel</p>" }],
  });
  const sent = s.outbox.get(ob)!;
  s.outbox.set(ob, {
    ...sent, html: `<p>Hi ${later.name.split(" ")[0]},</p><p>Here are the <strong>revised figures</strong>, with photography moved to next year.</p><p>Daniel</p>`,
    attachments: [{ id: "f1", name: "Revised figures.pdf", mime: "application/pdf", size: 184_320, path: `${ws}/${me}/${ob}-revised-figures.pdf` }],
  });
  const away = [...s.enrollments.values()].filter((e) => e.status === "active").pop();
  if (away) s.enrollments.set(away.id, { ...away, awayUntil: day(8), nextAt: iso(-9, 9, 30) });
  const kept = [...s.interactions.values()].find((i) => i.kind === "email" && i.userId !== me && i.recordIds.includes(byName.get("Greenhithe Garden Centres")!.id)) ?? [...s.interactions.values()].find((i) => i.kind === "email" && i.userId !== me);
  const theirs = kept?.participants.find((p) => !s.members.some((m) => m.email === p.email));
  if (theirs) s.settings = { ...s.settings, protectedList: [theirs.email] };

  /* ---- where the next meetings are, and who has said yes ---- */
  [...s.interactions.values()].filter((i) => i.kind === "meeting" && Date.parse(i.at) > t0).forEach((i, k) => s.interactions.set(i.id, {
    ...i, ...(k % 2 ? { place: "12 Marlow Street, London" } : { joinUrl: `https://meet.example/${i.id.slice(0, 8)}` }),
    participants: i.participants.map((p, at) => (p.role === "organizer" ? { ...p, response: "accepted" as const } : { ...p, response: (["accepted", "tentative", "none"] as const)[(k + at) % 3]! })),
  }));

  /* ---- the workspace's own kinds of activity ---- */
  const kinds = wave3State(s).kinds, visit = id("kind", "Site visit"), demo = id("kind", "Product demo");
  kinds.set(visit, { id: visit, workspaceId: ws, name: "Site visit", icon: "map", color: "teal", position: 0, archived: false, attributes: [
    { id: "went", title: "How it went", type: "select", required: true, options: [{ id: "well", title: "Well" }, { id: "mixed", title: "Mixed" }, { id: "badly", title: "Badly" }] },
    { id: "photos", title: "Photos taken", type: "checkbox" }, { id: "miles", title: "Miles driven", type: "number" }] });
  kinds.set(demo, { id: demo, workspaceId: ws, name: "Product demo", icon: "star", color: "violet", position: 1, archived: false, attributes: [
    { id: "shown", title: "What we showed", type: "text" }, { id: "follow", title: "Follow up by", type: "date" }] });

  /* ---- who we speak to, and the history in order ---- */
  const around = new Map<Id, Interaction[]>();
  for (const i of s.interactions.values()) for (const r of i.recordIds) around.set(r, [...(around.get(r) ?? []), i]);
  for (const [rid, items] of around) { const r = s.records.get(rid); if (r) r.comms = demoComms(items, now); }
  changes.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)).forEach((c) => s.changes.push({ ...c, id: ++s.changeSeq }));
}
