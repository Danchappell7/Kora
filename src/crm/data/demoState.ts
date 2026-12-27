/* ============================================================
   KANBO CRM demo — the "database": everything one workspace holds,
   in plain maps, and the standard objects from seed.ts put into it.
   Ids are made from names, so a link to a demo record still works
   after a reload.
   ============================================================ */
import { SEED, seedViewConfig } from "../../../supabase/functions/_shared/crm/seed";
import type {
  AttrConfig, Attribute, Change, CrmCall, CrmComment, CrmEntry, CrmFile, CrmList, CrmMailbox, CrmNote, CrmNotice, CrmObject, CrmRecord, CrmSettings, CrmTask, CrmView, Dashboard,
  EmailTemplate, Enrollment, Favorite, Id, Interaction, IsoTime, Member, NoteTemplate, OutboxItem, Report, Rule, Sequence, Value, Workflow, WorkflowRun,
} from "../../../supabase/functions/_shared/crm/types";

/** A uuid made from a name: the same name always gives the same id. */
export function demoId(name: string): Id {
  let a = 0x9e3779b9, b = 0x243f6a88, c = 0xb7e15162, d = 0xdeadbeef;
  for (let i = 0; i < name.length; i++) {
    const k = name.charCodeAt(i);
    a = Math.imul(a ^ k, 597399067) ^ (b >>> 7); b = Math.imul(b ^ k, 2869860233) ^ (c >>> 9);
    c = Math.imul(c ^ k, 951274213) ^ (d >>> 5); d = Math.imul(d ^ k, 2716044179) ^ (a >>> 11);
  }
  for (let i = 0; i < 3; i++) { a = Math.imul(a ^ (b >>> 13), 0x5bd1e995); b = Math.imul(b ^ (c >>> 15), 0x1b873593); c = Math.imul(c ^ (d >>> 14), 0xcc9e2d51); d = Math.imul(d ^ (a >>> 16), 0x85ebca6b); }
  const h = [a, b, c, d].map((x) => (x >>> 0).toString(16).padStart(8, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
/** A small whole number from a name, for picking things evenly but always the same way. */
export const demoPick = (name: string, n: number): number => parseInt(demoId(name).slice(0, 8), 16) % n;
export const newId = (): Id => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : demoId(`${Date.now()}:${Math.random()}`));

export interface Space {
  ws: Id; me: Member; members: Member[]; settings: CrmSettings;
  objects: Map<Id, CrmObject>; attributes: Map<Id, Attribute>; records: Map<Id, CrmRecord>;
  lists: Map<Id, CrmList>; entries: Map<Id, CrmEntry>; views: Map<Id, CrmView>;
  changes: Change[]; changeSeq: number;
  /** a record that was merged away → the one that was kept */
  merged: Map<Id, Id>;
  rules: Map<Id, Rule>; notes: Map<Id, CrmNote>; comments: Map<Id, CrmComment>; files: Map<Id, CrmFile>; blobs: Map<Id, Blob>;
  calls: Map<Id, CrmCall>; tasks: Map<Id, CrmTask>; interactions: Map<Id, Interaction>;
  mailboxes: Map<Id, CrmMailbox>; mailAccounts: { id: Id; address: string; provider: string }[];
  emailTemplates: Map<Id, EmailTemplate>; noteTemplates: Map<Id, NoteTemplate>; outbox: Map<Id, OutboxItem>;
  sequences: Map<Id, Sequence>; enrollments: Map<Id, Enrollment>; unsubscribes: Set<string>;
  workflows: Map<Id, Workflow>; runs: Map<Id, WorkflowRun>; hooks: Map<Id, string>;
  dashboards: Map<Id, Dashboard>; reports: Map<Id, Report>; favorites: Map<Id, Favorite>; notices: Map<Id, CrmNotice>;
  summaries: Map<Id, { text: string; at: IsoTime }>;
  turns: Map<string, number>;       // round robin: whose turn is next
  /** the words behind an example email thread, by interaction */
  threads: Map<Id, { from: "them" | "us"; text: string; hoursAfter: number }[]>;
}

export function emptySpace(ws: Id, me: Member, members: Member[]): Space {
  const m = <T,>() => new Map<Id, T>();
  return {
    ws, me, members,
    settings: {
      workspaceId: ws, recordCreation: "selective", createCompanies: true, protectedList: [], blockList: [],
      unsubscribeText: "Not interested? Unsubscribe", postalAddress: "", currency: "GBP",
      aiBackground: "", aiWeb: false, aiWebDaily: 50, lookUps: true,
    },
    objects: m(), attributes: m(), records: m(), lists: m(), entries: m(), views: m(), changes: [], changeSeq: 0, merged: m(), rules: m(), notes: m(), comments: m(), files: m(), blobs: m(),
    calls: m(), tasks: m(), interactions: m(), mailboxes: m(), mailAccounts: [], emailTemplates: m(), noteTemplates: m(), outbox: m(), sequences: m(), enrollments: m(),
    unsubscribes: new Set(), workflows: m(), runs: m(), hooks: m(), dashboards: m(), reports: m(), favorites: m(), notices: m(), summaries: m(), turns: new Map(), threads: new Map(),
  };
}

export const attrId = (ws: Id, object: string, slug: string): Id => demoId(`${ws}:attr:${object}.${slug}`);
export const objectId = (ws: Id, slug: string): Id => demoId(`${ws}:object:${slug}`);

/** The standard objects, attributes and first views: what crm_start() does. */
export function seedModel(s: Space): void {
  const { ws } = s;
  SEED.forEach((o, i) => {
    const id = objectId(ws, o.slug);
    s.objects.set(id, { id, workspaceId: ws, slug: o.slug, singular: o.singular, plural: o.plural, icon: o.icon, color: o.color, kind: "standard", enabled: o.enabled, position: i, access: { workspace: 2, members: {} }, page: null });
    o.attributes.forEach((a, position) => {
      const { objects, inverse, ...rest } = a.config ?? {};
      const config: AttrConfig = structuredClone(rest);
      if (objects) config.objects = objects.map((x) => objectId(ws, x));
      if (a.type === "record") { const [io, ia] = (inverse ?? "").split("."); config.inverse = io && ia ? attrId(ws, io, ia) : null; }
      const aid = attrId(ws, o.slug, a.slug);
      s.attributes.set(aid, {
        id: aid, workspaceId: ws, objectId: id, listId: null, slug: a.slug, title: a.title, description: a.description ?? "", type: a.type, config,
        multi: !!a.multi, required: !!a.required, unique: !!a.unique, system: true, archived: false, defaultValue: (a.default ?? null) as Value | null, position,
      });
    });
    o.views.forEach((v, position) => {
      const vid = demoId(`${ws}:view:${o.slug}:${v.name}`);
      s.views.set(vid, { id: vid, workspaceId: ws, objectId: id, listId: null, name: v.name, kind: v.kind, config: seedViewConfig(v, (slug) => attrId(ws, o.slug, slug)), position, personal: false, createdBy: null });
    });
  });
}

