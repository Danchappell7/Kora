/* ============================================================
   KANBO CRM — Campaigns (marketing email to many people): the shapes
   the pages, the demo and the two edge functions share. Pure: no Deno,
   no DOM, no Node. The database answers in snake_case; what's inside
   its jsonb (designs, themes, rules, audiences) is written as here.
   ============================================================ */

export type Uuid = string;
export type IsoTime = string;
/** What this person may do in Campaigns: see people and write · also send and export · also set it up. */
export type Can = "write" | "send" | "admin";

/* ---------------- the design ---------------- */
export type Align = "left" | "center" | "right";
export interface BlockBase { id: string; /** space above and below it, in px, 0 to 80 (missing: the block's own) */ top?: number; bottom?: number; /** a colour behind it, #rrggbb */ fill?: string }
export interface HeadingBlock extends BlockBase { type: "heading"; text: string; size: "l" | "m" | "s"; align?: Align; color?: string }
/** `html`: words as the CRM's RichField makes them (p br b strong i em u ul ol li blockquote a), with merge fields in them. */
export interface TextBlock extends BlockBase { type: "text"; html: string; size?: "s" | "m" | "l"; align?: Align; color?: string }
export interface ButtonBlock extends BlockBase { type: "button"; label: string; url: string; align?: Align; color?: string; /** the words on it */ ink?: string; /** as wide as the email */ wide?: boolean }
export interface ImageBlock extends BlockBase { type: "image"; url: string; /** the words that stand in for it */ alt: string; link?: string; /** per cent of the column, 10 to 100 */ width?: number; align?: Align; /** its own size in px, so a mail app keeps its place */ w?: number; h?: number;
  /** the rest of a tall one, from the top down, each touching the one above: Outlook on Windows cuts off what's taller than 1,728 px */ more?: Piece[]; /** the Canva design it came from */ canva?: CanvaPlace }
export interface Piece { url: string; w: number; h: number }
/** The brand's logo (its name in words while there's none). `width` in px, 40 to 320. */
export interface LogoBlock extends BlockBase { type: "logo"; align?: Align; width?: number; link?: string }
export interface DividerBlock extends BlockBase { type: "divider"; color?: string }
export interface SpaceBlock extends BlockBase { type: "space"; /** px, 4 to 120 */ height: number }
export type SocialKind = "instagram" | "facebook" | "tiktok" | "youtube" | "linkedin" | "x" | "website";
export interface SocialBlock extends BlockBase { type: "social"; align?: Align; links: { kind: SocialKind; url: string }[] }
export type Cell = HeadingBlock | TextBlock | ButtonBlock | ImageBlock | LogoBlock | DividerBlock | SpaceBlock | SocialBlock;
/** Two columns, one under the other on a phone. `split`: equal, or which side is the wide one (two thirds). */
export interface ColumnsBlock extends BlockBase { type: "columns"; split: "half" | "left" | "right"; left: Cell[]; right: Cell[] }
export type Block = Cell | ColumnsBlock;
export interface Design { v: 1; blocks: Block[] }

export type FontId = "system" | "arial" | "helvetica" | "verdana" | "trebuchet" | "georgia" | "times";
export interface Theme { /** buttons and links */ accent: string; /** words */ ink: string; /** behind the email */ back: string; /** the email itself */ paper: string; font: FontId; headingFont: FontId; /** a button's corners, px: 0 square, 999 round */ corner: number }
export const DEFAULT_THEME: Theme = { accent: "#1f2937", ink: "#1f2328", back: "#f4f4f5", paper: "#ffffff", font: "system", headingFont: "system", corner: 6 };

/** One or the other: a design made of blocks, or HTML that was pasted in. Both null: nothing yet. */
export interface Content { subject: string; /** the grey line after the subject in an inbox */ preview: string; design: Design | null; html: string | null }

/* ---------------- Canva ---------------- */
/** Somebody's own Canva, for one workspace. `ready`: Canva knows Kanbo, so people can connect at all (without it a file from Canva still comes in). `name`: what they're called there. */
export interface CanvaState { ready: boolean; connected: boolean; name: string | null }
/** email: comes in as a real email · picture: its pages come in as pictures · no: Canva gives neither (a Doc, a Sheet) */
export type CanvaKind = "email" | "picture" | "no";
/** `look`: a small picture of it, which works for a quarter of an hour. `pages`: null when Canva doesn't say. */
export interface CanvaDesign { id: string; title: string; kind: CanvaKind; pages: number | null; look: string | null; changedAt: IsoTime }
/** Canva is making the file. Until it's `ready`, ask again with `job`. `looks`: small pictures of the pages, when that's what was asked for (`kind` is null when Canva can't make those). */
export interface CanvaJob { job: string; ready: boolean; kind: "email" | "picture" | null; files: number; looks?: string[] }
/** Which design, which page of it, and how old it was when it was brought in (its `changedAt`). */
export interface CanvaPlace { id: string; page: number; at: IsoTime; title: string }

/* ---------------- brands and domains ---------------- */
export interface BrandLook { name: string; logoUrl: string | null; theme: Theme; company: string; companyNo: string; registeredOffice: string; postalAddress: string; privacyUrl: string | null }
export interface Brand extends BrandLook {
  id: number; domainId: number | null; fromName: string; fromEmail: string | null; replyTo: string | null;
  /** add utm_source, utm_medium and utm_campaign to its links */ addUtm: boolean; /** count opens (a tiny picture) */ openTracking: boolean;
  /** an admin has said nobody ever said no to this brand */ noneSaidNoAt: IsoTime | null;
  /** the people who said no are in (a finished file, or the line above): until then nothing can be sent for it */ noesIn: boolean;
  archivedAt: IsoTime | null; createdAt: IsoTime;
}
export interface DnsRecord { type: "CNAME" | "MX" | "TXT"; name: string; value: string; priority?: number; /** what it's for */ what: "signature" | "bounces" | "policy"; state: "found" | "missing" | "wrong" | "unknown"; /** what's there instead */ found?: string; /** the email goes without it */ optional?: boolean }
export interface SendingDomain { id: number; domain: string; state: "waiting" | "ready" | "broken"; records: DnsRecord[]; checkedAt: IsoTime | null; createdAt: IsoTime }

/* ---------------- people ---------------- */
export type FieldType = "text" | "number" | "date" | "checkbox";
export interface ContactField { key: string; label: string; type: FieldType }
/** moved: an address they had before. It’s kept for the no that may still come from it, and nothing goes to it */
export type ContactState = "ok" | "bounced" | "complained" | "blocked" | "moved";
export interface Person { email: string; firstName: string; lastName: string; attrs: Record<string, string | number | boolean | null> }
export interface ContactRow extends Person {
  id: number; state: ContactState; /** by brand; a brand that isn't here: they never said */ brands: Record<string, "subscribed" | "unsubscribed">;
  /** they've stopped everything, sales email too */ stopped: boolean; noTracking: boolean;
  lastSentAt: IsoTime | null; lastOpenAt: IsoTime | null; lastClickAt: IsoTime | null; createdAt: IsoTime;
}
export interface ContactConsent { brandId: number; status: "subscribed" | "unsubscribed"; how: "import" | "door" | "hand" | "page" | "one_click" | "reply" | "complaint"; agreedAt: IsoTime | null; at: IsoTime; source: { id: number; name: string; basis: Basis | null; told: string } | null }
export interface ContactDetail { contact: ContactRow; consents: ContactConsent[]; lists: { id: number; name: string }[];
  /** the last 50 */ campaigns: { id: number; name: string; status: SendStatus; at: IsoTime | null; openedAt: IsoTime | null; clickedAt: IsoTime | null; unsubscribedAt: IsoTime | null; bouncedAt: IsoTime | null }[];
  /** the last 50 */ log: { at: IsoTime; what: string; by: Uuid | null; brandId: number | null }[] }
export type ContactsShow = "all" | "can_get" | "said_no" | "never_said" | "cant_reach";
/** `after`: the last row's id. `brandId`: what `show` is about (missing: any brand). */
export interface ContactsAsk { find?: string; show?: ContactsShow; brandId?: number | null; audience?: number | null; rules?: Rules | null; after?: number | null; limit?: number }
/** `total` only comes with the first page. */
export interface ContactsPage { rows: ContactRow[]; total: number | null }

/** Why they may be written to: they agreed · they're a customer who was told and could refuse · it's a company's address. */
export type Basis = "consent" | "soft_opt_in" | "company";
/** What a file's rows are: people (who agreed, or not: `basis` says) · people who said no to this brand · people never to write to, for any brand · when people last clicked or opened. */
export type SourceMeans = "people" | "said_no" | "never" | "seen";
export interface ImportCounts { added: number; updated: number; agreed: number; saidNo: number; forgotten: number; notAnAddressOrTwice: number }
export interface ContactSource { id: number; kind: "file" | "door" | "hand"; means: SourceMeans; brandId: number | null; audienceId: number | null; name: string; basis: Basis | null; told: string; dated: string | null; rowsTotal: number | null; rowsDone: number; counts: Partial<ImportCounts>; /** taken back, or turned off */ offAt: IsoTime | null; lastAt: IsoTime | null; createdBy: Uuid | null; createdAt: IsoTime }
export interface NewSource { kind: "file" | "hand"; means: SourceMeans; brandId: number | null; /** a list everybody in it is put on */ audienceId?: number | null; name: string; /** null: not sure they agreed, so nobody is subscribed */ basis: Basis | null; /** what they were told when they agreed */ told: string; /** yyyy-mm-dd, for rows that bring no date */ dated: string | null; rowsTotal: number | null }
export interface ImportRow { email: string; first?: string; last?: string; attrs?: Record<string, string | number | boolean>; /** when they agreed, or were last seen */ at?: string; /** this row says no, whatever the file is */ no?: boolean; /** the address they had before */ was?: string }
/** `goOnFrom`: this piece is in already, or one is missing before it: carry on from that row. */
export type ImportAnswer = ImportCounts | { goOnFrom: number };

/* ---------------- who gets it ---------------- */
/** `field`: "email", "first_name", "last_name", a ContactField's key, or "$opened", "$clicked", "$added" (value: a number of days), "$campaign" (value: its id). */
export type RuleOp = "is" | "is_not" | "contains" | "not_contains" | "gte" | "lte" | "empty" | "not_empty" | "within" | "not_within" | "next" | "got" | "not_got" | "opened" | "not_opened" | "clicked" | "not_clicked";
export interface Rule { field: string; op: RuleOp; value?: string }
export interface Rules { join: "and" | "or"; items: Rule[] }
export interface Audience { id: number; name: string; kind: "list" | "rules"; rules: Rules | null; /** a list's people; null for rules */ people: number | null; createdAt: IsoTime; updatedAt: IsoTime }
export type Picked = { everyone: true } | { audience: number } | { rules: Rules; name?: string };
/** Whoever is in any of `include` and in none of `exclude`. Nothing in `include` is nobody. */
export interface AudiencePick { include: Picked[]; exclude: Picked[] }
export type LeftOut = "unsubscribed" | "never_agreed" | "bounced" | "complained" | "blocked" | "moved";
export interface CountAnswer { get: number; out: Partial<Record<LeftOut, number>>; leftThisMonth: number; leftToday: number }

/* ---------------- a campaign ---------------- */
export type CampaignKind = "once" | "welcome" | "template";
export type CampaignStatus = "draft" | "scheduled" | "sending" | "paused" | "sent" | "cancelled";
/** Why it stopped by itself (null: somebody pressed Pause). */
export type PausedWhy = "LATE" | "AUDIENCE" | "NOBODY" | "MORE_PEOPLE" | "MONTHLY_CAP" | "EVENTS_DOWN" | "BOUNCES" | "REFUSED" | "COMPLAINTS" | "RENDER" | (string & {});
export type SendStatus = "queued" | "sending" | "sent" | "failed" | "skipped" | "unsure";
export interface Totals { people: number; queued: number; sending: number; sent: number; skipped: number; failed: number; unsure: number; /** people */ opened: number; clicked: number; unsubscribed: number; complained: number; /** bounces, by kind */ dead: number; refused: number; soft: number; held: number; /** times */ opens: number; clicks: number }
export interface CampaignRow { id: number; kind: CampaignKind; name: string; brandId: number | null; subject: string; status: CampaignStatus; sendAt: IsoTime | null; startedAt: IsoTime | null; finishedAt: IsoTime | null; pausedWhy: PausedWhy | null; expected: number | null; totals: Totals | null; createdBy: Uuid | null; createdAt: IsoTime; updatedAt: IsoTime; /** who it's for, so that the list can say it: the list shows only the number until it's there */ audience?: AudiencePick }
export interface Campaign extends CampaignRow, Content { audience: AudiencePick; /** at most this many, the most engaged first */ most: number | null; stopAt: IsoTime | null; /** today's limit is used up: it goes on then */ waitUntil: IsoTime | null; letGo: 0 | 1 | 2; /** left out as it started, by why */ counts: Partial<Record<LeftOut | "ok", number>>; scheduledBy: Uuid | null }
export type CampaignPatch = Partial<Pick<Campaign, "name" | "brandId" | "subject" | "preview" | "design" | "html" | "audience" | "most">>;

/** `stop`: it can't be sent like this. `blockId`: where to look. `box`: the email is made of code, and "To finish" beside it asks for this. */
export interface Problem { level: "stop" | "warn"; part: "from" | "to" | "subject" | "design" | "when" | "setup"; message: string; blockId?: string; box?: true }
export interface CheckAnswer { problems: Problem[]; count: CountAnswer | null; /** how long it takes once it starts, at Amazon's speed and today's limit */ minutes: number | null; /** more than one: today's limit is smaller than the audience */ days: number | null }
export interface ScheduleAsk { id: number; basedOn: IsoTime; /** null: now (it leaves two minutes later, with time to stop it) */ sendAt: IsoTime | null; /** what hasn't gone by then never goes; null: a day after it starts for each day it needs */ stopAt: IsoTime | null; /** the number the person was shown */ expected: number }
export interface TestAnswer { sent: string[]; refused: { to: string; why: string }[] }

export interface ReportLink { n: number; url: string; people: number; clicks: number; offAt: IsoTime | null }
/** `hours`: people who first opened or clicked in that hour, from when it started. */
export interface Report { campaign: Campaign; totals: Totals; hours: { at: IsoTime; opened: number; clicked: number }[]; links: ReportLink[]; /** who didn’t get it, by why: left out as it started, or on their turn; `cancelled`: it was stopped before their turn came */ out: Partial<Record<LeftOut | "too_late" | "gone" | "cancelled", number>> }
export type ReportWhat = "sent" | "opened" | "not_opened" | "clicked" | "not_clicked" | "bounced" | "unsubscribed" | "complained" | "failed" | "unsure" | "skipped";
export interface ReportPerson { contactId: number; email: string | null; firstName: string; lastName: string; at: IsoTime | null; detail: string | null }

/* ---------------- everything a page needs before it can draw ---------------- */
export interface CampaignSetup {
  can: Can; oneCompany: boolean; writers: Uuid[]; senders: Uuid[];
  /** archived ones too: an old campaign still names its brand */ brands: Brand[]; domains: SendingDomain[]; fields: ContactField[]; audiences: Audience[];
  /** newest first, the last 100 */ sources: ContactSource[];
  month: { sent: number; /** what the price includes */ allowance: number; stopsAt: number; /** in campaigns that are scheduled or part way */ waiting: number };
  contacts: number;
  /** when the every-minute job last ran (null: never) */ tickedAt: IsoTime | null; /** nobody is sent to until then, and why */ waitUntil: IsoTime | null; waitWhy: string | null;
}

/* ---------------- what's kept when it's scheduled, and sent from ---------------- */
/** `html`, `text` and `subject` hold {{h0}} (escaped) or {{t0}} (as it is) for slot 0, and {{k}} for this person's link token. `slots`: the merge fields as they were written, "{{first_name|there}}". */
export interface Frozen { from: string; replyTo: string | null; subject: string; html: string; text: string; slots: string[]; linkHost: string; /** the open picture is in it */ opens: boolean; audience?: AudiencePick }

/* ---------------- Kanbo's own admin (/admin) ---------------- */
export interface AdminDomain { id: number; domain: string; state: SendingDomain["state"]; sentToday: number; limitToday: number; floor: number; /** the workspace has closed, and the domain is still set up at Amazon */ left: boolean }
export interface AdminWorkspace { workspaceId: Uuid | null; name: string; enabled: boolean; allowance: number; stopsAt: number; sentThisMonth: number; contacts: number; domains: AdminDomain[]; paused: { id: number; name: string; why: PausedWhy; people: number; sent: number; letGo: 0 | 1 | 2 }[] }
/** Every workspace Kanbo has that's open, those with Campaigns on first. */
export interface AdminState { workspaces: AdminWorkspace[]; tickedAt: IsoTime | null; lastEventAt: IsoTime | null; waitUntil: IsoTime | null; waitWhy: string | null }
/** `ok` null: not known, or not needed yet. */
export interface AdminLine { ok: boolean | null; what: string; detail: string }
export interface AdminStatus { lines: AdminLine[]; /** where Amazon sends what happened to each email */ eventsUrl: string; /** can people connect their Canva? Nothing that's sent needs it, so it's never one of the lines */ canva?: AdminLine }
