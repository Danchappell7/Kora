/* ============================================================
   KANBO CRM — Campaigns: the calls the pages make. CrmBackend includes
   them all; demoCampaigns.ts and remoteCampaigns.ts are the two versions.
   Each throws a CrmError whose message can be shown as it is.
   ============================================================ */
import type {
  AudiencePick, Audience, Basis, Brand, Campaign, CanvaDesign, CanvaJob, CanvaState, CampaignPatch, CampaignRow, CampaignSetup, CampaignStatus, CheckAnswer, ContactDetail, ContactField, ContactRow, ContactsAsk, ContactsPage, CountAnswer,
  ImportAnswer, ImportRow, IsoTime, NewSource, Report, ReportPerson, ReportWhat, ScheduleAsk, SendingDomain, TestAnswer, Uuid,
} from "../../../supabase/functions/_shared/campaigns/types";

export type BrandPatch = Partial<Omit<Brand, "id" | "noneSaidNoAt" | "noesIn" | "archivedAt" | "createdAt">> & { /** nobody has ever said no to it */ noneSaidNo?: boolean; archived?: boolean };

export interface Campaigns {
  /** What this person may do, the brands, domains, fields, audiences and files. NOT_READY while 0063 isn't there; CRM_FORBIDDEN where Campaigns is off or isn't open to them. */
  mktSetup(): Promise<CampaignSetup>;

  // ---- setting it up (admins) ----
  mktSavePeople(p: { writers: Uuid[]; senders: Uuid[]; oneCompany: boolean }): Promise<void>;
  /** without an id: a new one. Gives back its id. */
  mktSaveBrand(id: number | null, patch: BrandPatch): Promise<number>;
  /** a column of their own; the key never changes once it's made */
  mktSaveField(f: ContactField): Promise<string>;
  mktDeleteField(key: string): Promise<void>;
  /** asks Amazon to prepare it: a few seconds. Then its DNS records are in `records`. */
  mktAddDomain(domain: string): Promise<SendingDomain>;
  mktCheckDomain(id: number): Promise<SendingDomain>;
  mktRemoveDomain(id: number): Promise<void>;

  // ---- people ----
  mktContacts(ask: ContactsAsk): Promise<ContactsPage>;
  mktContact(id: number): Promise<ContactDetail>;
  /** names, fields and "don't count what they open". Never an address, and never a yes over a no. */
  mktSaveContact(id: number, patch: Partial<Pick<ContactRow, "firstName" | "lastName" | "attrs" | "noTracking">>): Promise<void>;
  /** They've said no: to one brand, or (null) to everything, sales email too. Up to 1,000 addresses, theirs or new. Gives back how many. */
  mktSayNo(emails: string[], brandId: number | null): Promise<number>;
  /** the page where this person chooses for themselves: the only way back from a no */
  mktPreferencesLink(contactId: number): Promise<string>;
  /** gone for good; that they were ever here, and any no they gave, is kept as a code */
  mktForget(contactId: number): Promise<void>;
  /** everybody, or everybody who said no: 5,000 a call, `after` the last row's id. For people who may send; it's written down. */
  mktExportContacts(what: "all" | "said_no", after: number | null): Promise<ContactRow[]>;

  // ---- bringing people in ----
  mktNewSource(s: NewSource): Promise<number>;
  /** up to 2,000 rows; `from` is how many of the file's rows are in already, so sending a piece twice does nothing */
  mktImport(sourceId: number, from: number, rows: ImportRow[]): Promise<ImportAnswer>;
  /** takes back the yeses that came with it (every no stays). Gives back how many. */
  mktUndoSource(sourceId: number): Promise<number>;
  /** another system may add people: its secret is shown once */
  mktNewDoor(d: { brandId: number; name: string; basis: Basis; told: string }): Promise<{ id: number; secret: string }>;
  mktCloseDoor(sourceId: number): Promise<void>;

  // ---- audiences ----
  mktSaveAudience(a: Pick<Audience, "name" | "kind" | "rules"> & { id?: number }): Promise<number>;
  mktDeleteAudience(id: number): Promise<void>;
  /** a list's people, by contact; `addEmails` for a pasted column (those we don't have come back) */
  mktChangeList(id: number, change: { add?: number[]; addEmails?: string[]; remove?: number[] }): Promise<{ added: number; removed: number; unknown: string[] }>;
  mktCount(brandId: number, audience: AudiencePick): Promise<CountAnswer>;

  // ---- campaigns ----
  /** newest first, 50 at a time; `before` is the last row's id. Templates only when asked for. */
  mktCampaigns(ask?: { before?: number | null; kind?: "once" | "template" }): Promise<CampaignRow[]>;
  mktCampaign(id: number): Promise<Campaign>;
  /** a draft or a template. `basedOn`: its updatedAt when it was read; CRM_CONFLICT if somebody has changed it since. */
  mktSaveCampaign(id: number | null, patch: CampaignPatch & { kind?: "once" | "template" }, basedOn: IsoTime | null): Promise<{ id: number; updatedAt: IsoTime }>;
  /** "once": a new draft with the same words, audience and brand · "template": kept to start others from */
  mktCopyCampaign(id: number, kind: "once" | "template"): Promise<number>;
  mktDeleteCampaign(id: number): Promise<void>;
  /** draft: take a scheduled one back · go: carry on after a pause */
  mktStop(id: number, act: "draft" | "pause" | "go" | "cancel"): Promise<CampaignStatus>;
  mktCheck(id: number): Promise<CheckAnswer>;
  mktSchedule(ask: ScheduleAsk): Promise<{ sendAt: IsoTime }>;
  /** ten addresses at most */
  mktTest(id: number, to: string[], as?: number | null): Promise<TestAnswer>;
  /** while somebody watches one being sent: does what the every-minute job would. Never fails out loud. */
  mktPump(): Promise<void>;
  mktReport(id: number): Promise<Report>;
  /** 100 at a time, `after` the last row's contactId; more than 100 at once (a download, 5,000 at most) is for people who may send, and is written down */
  mktReportPeople(id: number, what: ReportWhat, after: number | null, limit?: number): Promise<ReportPerson[]>;
  /** a picture for an email: its public address. The same picture twice is the same address. `forCode`: it goes into an email's code, not into a block (the demo has to know) */
  mktUploadPicture(file: Blob, name: string, forCode?: boolean): Promise<string>;

  // ---- their own Canva (each person's own, in each workspace) ----
  mktCanva(): Promise<CanvaState>;
  /** the address at Canva where they say yes. Null: there's nowhere to go, it's connected (the demo). */
  mktCanvaStart(): Promise<string | null>;
  /** they came back from there */
  mktCanvaFinish(state: string, code: string): Promise<CanvaState>;
  /** newest first, 50 at a time; `after` is the last answer's `next` */
  mktCanvaDesigns(ask: { find?: string; after?: string | null }): Promise<{ rows: CanvaDesign[]; next: string | null }>;
  /** one of them as it is now */
  mktCanvaDesign(id: string): Promise<CanvaDesign>;
  /** Canva makes the file: an email's one page, or the pictures of the pages asked for. `small`: little ones, to choose a page by. Then again with `job`, until it's ready. */
  mktCanvaExport(ask: { design: string; pages: number[]; small?: boolean } | { job: string }): Promise<CanvaJob>;
  /** the file itself, 0 being the first: an email's ZIP, or one page's picture */
  mktCanvaFile(job: string, n: number): Promise<Blob>;
  mktCanvaLeave(): Promise<void>;
}
