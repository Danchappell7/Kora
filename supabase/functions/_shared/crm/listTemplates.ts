// ============================================================
// KANBO CRM — ready-made lists: a process to start from, on an object the
// workspace already has. Pure data plus two small builders, so the gallery
// (views/lists/CreateList.tsx), tests and the server read the same thing.
// Attributes and views are written like the seed's (seed.ts): slugs stand
// in for ids until the list exists.
// ============================================================
import type { Attribute, AttrOption, Id, OptionColor, ViewConfig } from "./types.ts";
import type { SeedAttribute, SeedView } from "./seed.ts";
import { seedViewConfig } from "./seed.ts";

export interface ListTemplate {
  id: string;
  name: string;              // what the new list is called
  icon: string; color: OptionColor;
  object: "companies" | "people" | "deals";
  /** one line on the card */
  blurb: string;
  /** what it's for, on the preview */
  about: string;
  attributes: SeedAttribute[];
  views: SeedView[];
}

const stage = (id: string, title: string, color: OptionColor, outcome: AttrOption["outcome"] = "open", targetDays?: number): AttrOption => ({
  id, title, color, outcome, ...(targetDays ? { targetDays } : {}), ...(outcome === "won" ? { celebrate: true } : {}),
});
const opts = (...list: [string, OptionColor][]): AttrOption[] =>
  list.map(([title, color]) => ({ id: title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""), title, color }));
const money = { currency: "GBP", display: "symbol" as const };

export const LIST_TEMPLATES: ListTemplate[] = [
  {
    id: "sales", name: "Sales pipeline", icon: "target", color: "violet", object: "companies",
    blurb: "Every company you're selling to, from first contact to signed.",
    about: "Move companies across the board as they get closer to a yes. Each stage has a target, so the ones that have gone quiet stand out.",
    attributes: [
      { slug: "stage", title: "Stage", type: "status", config: { options: [
        stage("new", "New", "grey", "open", 7), stage("contacted", "Contacted", "blue", "open", 10), stage("meeting", "Meeting", "teal", "open", 14),
        stage("proposal", "Proposal", "yellow", "open", 14), stage("negotiation", "Negotiation", "orange", "open", 21), stage("won", "Won", "green", "won"), stage("lost", "Lost", "red", "lost"),
      ] } },
      { slug: "value", title: "Estimated value", type: "currency", config: money },
      { slug: "owner", title: "Owner", type: "user" },
      { slug: "main_contact", title: "Main contact", type: "record", config: { objects: ["people"] } },
      { slug: "close_date", title: "Expected close", type: "date" },
      { slug: "source", title: "Source", type: "select", config: { options: opts(["Referral", "green"], ["Website", "blue"], ["Outbound", "orange"], ["Event", "violet"], ["Partner", "teal"]) } },
      { slug: "next_step", title: "Next step", type: "text" },
    ],
    views: [
      { name: "Pipeline", kind: "board", groupBy: "stage", columns: ["$name", "value", "main_contact", "owner", "close_date"], timeInStage: true },
      { name: "All companies", kind: "table", columns: ["$name", "stage", "value", "main_contact", "owner", "close_date", "source", "next_step"], sort: ["close_date", "asc"] },
    ],
  },
  {
    id: "recruitment", name: "Recruitment", icon: "users", color: "teal", object: "people",
    blurb: "Candidates for every open role, and where each one stands.",
    about: "Keep applications moving. Score people after each interview and see at a glance who's waiting to hear from you.",
    attributes: [
      { slug: "stage", title: "Stage", type: "status", config: { options: [
        stage("applied", "Applied", "grey", "open", 5), stage("screening", "Screening call", "blue", "open", 7), stage("interview", "Interview", "teal", "open", 10),
        stage("final", "Final interview", "violet", "open", 7), stage("offer", "Offer", "yellow", "open", 5), stage("hired", "Hired", "green", "won"), stage("not-now", "Not this time", "red", "lost"),
      ] } },
      { slug: "role", title: "Role", type: "select", config: { options: opts(["Operations", "blue"], ["Sales", "orange"], ["Marketing", "pink"], ["Product", "violet"]) } },
      { slug: "score", title: "Score", type: "rating" },
      { slug: "interviewers", title: "Interviewers", type: "user", multi: true },
      { slug: "salary", title: "Salary expectation", type: "currency", config: money },
      { slug: "start_date", title: "Could start", type: "date" },
      { slug: "cv", title: "CV link", type: "url" },
      { slug: "feedback", title: "Feedback", type: "text" },
    ],
    views: [
      { name: "Candidates", kind: "board", groupBy: "stage", columns: ["$name", "role", "score", "interviewers"], timeInStage: true },
      { name: "By score", kind: "table", columns: ["$name", "stage", "role", "score", "interviewers", "salary", "start_date", "cv", "feedback"], sort: ["score", "desc"] },
    ],
  },
  {
    id: "fundraising", name: "Fundraising", icon: "trendingUp", color: "green", object: "companies",
    blurb: "Investors, how warm they are, and what they might commit.",
    about: "Run a round like a pipeline: who's interested, who introduced you, how much they may put in and what they need next.",
    attributes: [
      { slug: "stage", title: "Stage", type: "status", config: { options: [
        stage("to-approach", "To approach", "grey"), stage("intro", "Intro made", "blue", "open", 7), stage("first-meeting", "First meeting", "teal", "open", 10),
        stage("partner-meeting", "Partner meeting", "violet", "open", 14), stage("diligence", "Due diligence", "yellow", "open", 28), stage("committed", "Committed", "green", "won"), stage("passed", "Passed", "red", "lost"),
      ] } },
      { slug: "amount", title: "Possible amount", type: "currency", config: money },
      { slug: "likelihood", title: "Likelihood", type: "number", config: { percent: true, decimals: 0 } },
      { slug: "investor_type", title: "Type", type: "select", config: { options: opts(["Venture fund", "violet"], ["Angel", "yellow"], ["Family office", "teal"], ["Strategic", "blue"], ["Debt", "grey"]) } },
      { slug: "contact", title: "Contact", type: "record", config: { objects: ["people"] } },
      { slug: "introduced_by", title: "Introduced by", type: "record", config: { objects: ["people"] } },
      { slug: "lead", title: "Who's leading", type: "user" },
      { slug: "data_room", title: "Has the data room", type: "checkbox" },
    ],
    views: [
      { name: "The round", kind: "board", groupBy: "stage", columns: ["$name", "amount", "contact", "lead"], timeInStage: true },
      { name: "All investors", kind: "table", columns: ["$name", "stage", "amount", "likelihood", "investor_type", "contact", "introduced_by", "lead", "data_room"], sort: ["amount", "desc"] },
    ],
  },
  {
    id: "onboarding", name: "Customer onboarding", icon: "check", color: "blue", object: "companies",
    blurb: "New customers, from signed to settled in.",
    about: "Make sure nobody gets stuck between saying yes and getting value. The target on each stage shows who needs a nudge.",
    attributes: [
      { slug: "stage", title: "Stage", type: "status", config: { options: [
        stage("signed", "Signed", "grey", "open", 3), stage("kick-off", "Kick-off", "blue", "open", 7), stage("setting-up", "Setting up", "teal", "open", 14),
        stage("training", "Training", "violet", "open", 7), stage("live", "Live", "green", "won"), stage("on-hold", "On hold", "orange"),
      ] } },
      { slug: "health", title: "Health", type: "select", config: { options: opts(["Going well", "green"], ["Needs attention", "yellow"], ["At risk", "red"]) } },
      { slug: "onboarding_lead", title: "Onboarding lead", type: "user" },
      { slug: "main_contact", title: "Main contact", type: "record", config: { objects: ["people"] } },
      { slug: "go_live", title: "Go-live date", type: "date" },
      { slug: "blockers", title: "What's in the way", type: "text" },
    ],
    views: [
      { name: "Progress", kind: "board", groupBy: "stage", columns: ["$name", "health", "onboarding_lead", "go_live"], timeInStage: true },
      { name: "By go-live date", kind: "table", columns: ["$name", "stage", "health", "onboarding_lead", "main_contact", "go_live", "blockers"], sort: ["go_live", "asc"] },
    ],
  },
  {
    id: "renewals", name: "Renewals", icon: "refresh", color: "orange", object: "companies",
    blurb: "Contracts coming up, what they're worth and how likely they are.",
    about: "See renewals before they arrive. Sort by date, agree a plan early and note why anyone leaves.",
    attributes: [
      { slug: "stage", title: "Stage", type: "status", config: { options: [
        stage("upcoming", "Upcoming", "grey"), stage("in-touch", "In touch", "blue", "open", 14), stage("terms-sent", "Terms sent", "yellow", "open", 10),
        stage("renewed", "Renewed", "green", "won"), stage("not-renewing", "Not renewing", "red", "lost"),
      ] } },
      { slug: "renewal_date", title: "Renewal date", type: "date" },
      { slug: "current_value", title: "Current value", type: "currency", config: money },
      { slug: "new_value", title: "New value", type: "currency", config: money },
      { slug: "risk", title: "Risk", type: "select", config: { options: opts(["Low", "green"], ["Medium", "yellow"], ["High", "red"]) } },
      { slug: "owner", title: "Owner", type: "user" },
      { slug: "reason", title: "Reason for leaving", type: "select", config: { options: opts(["Price", "orange"], ["Not using it", "grey"], ["Went elsewhere", "red"], ["Closed down", "violet"]) } },
    ],
    views: [
      { name: "Coming up", kind: "table", columns: ["$name", "renewal_date", "stage", "current_value", "new_value", "risk", "owner", "reason"], sort: ["renewal_date", "asc"] },
      { name: "By stage", kind: "board", groupBy: "stage", columns: ["$name", "renewal_date", "current_value", "risk", "owner"], timeInStage: true },
    ],
  },
  {
    id: "partnerships", name: "Partnerships", icon: "link", color: "pink", object: "companies",
    blurb: "Brands and businesses you want to do something with.",
    about: "Track ideas for working together, who's talking to whom and what each side gets out of it.",
    attributes: [
      { slug: "stage", title: "Stage", type: "status", config: { options: [
        stage("idea", "Idea", "grey"), stage("talking", "Talking", "blue", "open", 21), stage("agreeing", "Agreeing terms", "yellow", "open", 21),
        stage("active", "Active", "green", "won"), stage("ended", "Ended", "red", "lost"),
      ] } },
      { slug: "kind", title: "Kind", type: "select", multi: true, config: { options: opts(["Referral", "teal"], ["Co-marketing", "pink"], ["Reseller", "orange"], ["Integration", "violet"], ["Sponsorship", "yellow"]) } },
      { slug: "contact", title: "Contact", type: "record", config: { objects: ["people"] } },
      { slug: "owner", title: "Owner", type: "user" },
      { slug: "what_we_give", title: "What we give", type: "text" },
      { slug: "what_we_get", title: "What we get", type: "text" },
      { slug: "review_date", title: "Next review", type: "date" },
    ],
    views: [
      { name: "Partners", kind: "board", groupBy: "stage", columns: ["$name", "kind", "contact", "owner"], timeInStage: true },
      { name: "Details", kind: "table", columns: ["$name", "stage", "kind", "contact", "owner", "what_we_give", "what_we_get", "review_date"] },
    ],
  },
  {
    id: "press", name: "Press and media", icon: "message", color: "yellow", object: "people",
    blurb: "Journalists and creators, what you pitched and what ran.",
    about: "Know who covers what, when you last pitched them and which stories came out of it.",
    attributes: [
      { slug: "stage", title: "Stage", type: "status", config: { options: [
        stage("to-pitch", "To pitch", "grey"), stage("pitched", "Pitched", "blue", "open", 5), stage("interested", "Interested", "teal", "open", 10),
        stage("in-progress", "Writing it", "yellow", "open", 21), stage("published", "Published", "green", "won"), stage("no-thanks", "No thanks", "red", "lost"),
      ] } },
      { slug: "outlet", title: "Outlet", type: "text" },
      { slug: "covers", title: "Covers", type: "select", multi: true, config: { options: opts(["Business", "blue"], ["Lifestyle", "pink"], ["Technology", "violet"], ["Local news", "teal"], ["Trade", "grey"]) } },
      { slug: "angle", title: "Story angle", type: "text" },
      { slug: "pitched_on", title: "Pitched on", type: "date" },
      { slug: "piece", title: "Published piece", type: "url" },
      { slug: "owner", title: "Owner", type: "user" },
    ],
    views: [
      { name: "Pitches", kind: "board", groupBy: "stage", columns: ["$name", "outlet", "angle", "owner"], timeInStage: true },
      { name: "Contacts", kind: "table", columns: ["$name", "outlet", "covers", "stage", "angle", "pitched_on", "piece", "owner"], sort: ["pitched_on", "desc"] },
    ],
  },
  {
    id: "events", name: "Event guests", icon: "calendar", color: "red", object: "people",
    blurb: "Who's invited, who's coming and who to follow up with.",
    about: "Use one list per event. Tick people off as they arrive, then follow up while it's fresh.",
    attributes: [
      { slug: "reply", title: "Reply", type: "status", config: { options: [
        stage("to-invite", "To invite", "grey"), stage("invited", "Invited", "blue", "open", 7), stage("maybe", "Maybe", "yellow", "open", 7),
        stage("coming", "Coming", "teal"), stage("came", "Came", "green", "won"), stage("cant-make-it", "Can't make it", "red", "lost"),
      ] } },
      { slug: "guests", title: "Bringing", type: "number", config: { decimals: 0 }, description: "How many extra people they're bringing." },
      { slug: "dietary", title: "Dietary needs", type: "text" },
      { slug: "host", title: "Host", type: "user" },
      { slug: "vip", title: "VIP", type: "checkbox" },
      { slug: "followed_up", title: "Followed up", type: "checkbox" },
    ],
    views: [
      { name: "Guest list", kind: "table", columns: ["$name", "reply", "guests", "dietary", "host", "vip", "followed_up"], sort: ["$name", "asc"] },
      { name: "Replies", kind: "board", groupBy: "reply", columns: ["$name", "guests", "host"] },
    ],
  },
  {
    id: "suppliers", name: "Suppliers", icon: "briefcase", color: "grey", object: "companies",
    blurb: "Who you buy from, what it costs and when terms end.",
    about: "One place for every supplier: what they do, what you pay, who looks after them and when to renegotiate.",
    attributes: [
      { slug: "status", title: "Status", type: "status", config: { options: [
        stage("considering", "Considering", "grey", "open", 21), stage("quoting", "Getting quotes", "blue", "open", 14), stage("approved", "Approved", "green", "won"),
        stage("under-review", "Under review", "yellow"), stage("stopped", "Stopped using", "red", "lost"),
      ] } },
      { slug: "supplies", title: "Supplies", type: "select", multi: true, config: { options: opts(["Equipment", "blue"], ["Services", "violet"], ["Software", "teal"], ["Premises", "orange"], ["Food and drink", "green"]) } },
      { slug: "yearly_cost", title: "Yearly cost", type: "currency", config: money },
      { slug: "contract_ends", title: "Contract ends", type: "date" },
      { slug: "rating", title: "Rating", type: "rating" },
      { slug: "account_contact", title: "Account contact", type: "record", config: { objects: ["people"] } },
      { slug: "looked_after_by", title: "Looked after by", type: "user" },
      { slug: "contract", title: "Contract link", type: "url" },
    ],
    views: [
      { name: "All suppliers", kind: "table", columns: ["$name", "status", "supplies", "yearly_cost", "contract_ends", "rating", "account_contact", "looked_after_by", "contract"], sort: ["contract_ends", "asc"] },
      { name: "By status", kind: "board", groupBy: "status", columns: ["$name", "supplies", "yearly_cost", "looked_after_by"] },
    ],
  },
  {
    id: "feedback", name: "Customer feedback", icon: "star", color: "blue", object: "people",
    blurb: "What customers ask for, and whether you got back to them.",
    about: "Write down what people say, sort it by theme and close the loop when something changes because of them.",
    attributes: [
      { slug: "status", title: "Status", type: "status", config: { options: [
        stage("new", "New", "grey", "open", 3), stage("looking-into", "Looking into it", "blue", "open", 14), stage("planned", "Planned", "violet"),
        stage("told-them", "Told them", "green", "won"), stage("not-doing", "Not doing it", "red", "lost"),
      ] } },
      { slug: "feedback", title: "What they said", type: "text" },
      { slug: "theme", title: "Theme", type: "select", multi: true, config: { options: opts(["Product", "violet"], ["Price", "orange"], ["Service", "teal"], ["Bug", "red"], ["Praise", "green"]) } },
      { slug: "importance", title: "Importance", type: "rating" },
      { slug: "heard_via", title: "Heard through", type: "select", config: { options: opts(["Email", "blue"], ["Call", "teal"], ["In person", "yellow"], ["Survey", "pink"]) } },
      { slug: "heard_on", title: "Heard on", type: "date" },
      { slug: "owner", title: "Owner", type: "user" },
    ],
    views: [
      { name: "Inbox", kind: "board", groupBy: "status", columns: ["$name", "feedback", "theme", "importance"], timeInStage: true },
      { name: "All feedback", kind: "table", columns: ["$name", "feedback", "theme", "importance", "status", "heard_via", "heard_on", "owner"], sort: ["heard_on", "desc"] },
    ],
  },
];

/** The template's attributes as saveList() takes them. `objectId` turns an object's slug into its id: links to an object
 *  the workspace has switched off are left out. `currency` is the workspace's. */
export function templateAttributes(t: ListTemplate, objectId: (slug: string) => Id | undefined, currency: string): Partial<Attribute>[] {
  const out: Partial<Attribute>[] = [];
  for (const a of t.attributes) {
    const { objects, inverse: _inverse, ...config } = a.config ?? {};
    const ids = objects?.map(objectId).filter((x): x is Id => !!x);
    if (a.type === "record" && !ids?.length) continue;
    out.push({
      slug: a.slug, title: a.title, type: a.type, description: a.description ?? "", multi: !!a.multi, required: false, unique: false, archived: false, defaultValue: null, position: out.length,
      config: { ...structuredClone(config), ...(a.type === "currency" ? { currency } : {}), ...(ids ? { objects: ids, inverse: null } : {}) },
    });
  }
  return out;
}

/** The template's views, once its attributes have ids. Columns whose attribute was left out go with it. */
export function templateViews(t: ListTemplate, idOf: (slug: string) => Id | undefined): { name: string; kind: "table" | "board"; config: ViewConfig }[] {
  const known = (s: string) => s.startsWith("$") || !!idOf(s);
  return t.views
    .filter((v) => !v.groupBy || known(v.groupBy))
    .map((v) => ({
      name: v.name, kind: v.kind,
      config: seedViewConfig({ ...v, columns: v.columns.filter(known), sort: v.sort && known(v.sort[0]) ? v.sort : undefined }, (s) => idOf(s) ?? s),
    }));
}
