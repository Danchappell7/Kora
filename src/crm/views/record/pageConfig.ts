/* ============================================================
   KANBO CRM: what a record's page shows. Pure. An object's saved
   layout (RecordPageConfig) or, when it has none, a sensible one made
   from its attributes; either way brought up to date with the
   attributes that exist now, so a new one always has a home and a
   deleted one leaves no hole.
   ============================================================ */
import type { Attribute, ColumnRef, CrmObject, Id, PseudoAttr, RecordPageConfig, RecordTab } from "../../../../supabase/functions/_shared/crm/types";
import { PSEUDO } from "../../../../supabase/functions/_shared/crm/types";
import type { IconName } from "../../../data/types";

export const MAX_HIGHLIGHTS = 6;
export type BuiltInTab = Extract<RecordTab, string>;
export type PageAction = RecordPageConfig["actions"][number];

export const TAB_INFO: Record<BuiltInTab, { label: string; icon: IconName }> = {
  overview: { label: "Overview", icon: "home" },
  activity: { label: "Activity", icon: "pulse" },
  emails: { label: "Emails", icon: "mail" },
  meetings: { label: "Meetings", icon: "calendar" },
  calls: { label: "Calls", icon: "phone" },
  notes: { label: "Notes", icon: "notes" },
  tasks: { label: "Tasks", icon: "tasks" },
  files: { label: "Files", icon: "paperclip" },
};
export const BUILT_IN_TABS = Object.keys(TAB_INFO) as BuiltInTab[];

export const ACTION_INFO: Record<PageAction, { label: string; icon: IconName }> = {
  compose: { label: "Write an email", icon: "mail" },
  note: { label: "Add a note", icon: "notes" },
  task: { label: "Add a task", icon: "tasks" },
  call: { label: "Log a call", icon: "phone" },
  list: { label: "Add to a list", icon: "list" },
  sequence: { label: "Enrol in a sequence", icon: "send" },
  workflow: { label: "Run a workflow", icon: "zap" },
};
export const ALL_ACTIONS = Object.keys(ACTION_INFO) as PageAction[];

export const isRelationTab = (t: RecordTab): t is Extract<RecordTab, object> => typeof t === "object";
const isPseudo = (a: string): a is PseudoAttr => (PSEUDO as readonly string[]).includes(a);
const isComms = (a: Attribute) => a.type === "interaction" || a.type === "strength";
/** The attributes that make the record's name (shown in the header, not again in the panel's first row by default). */
export const isNameAttr = (a: Attribute) => a.slug === "name" || a.type === "name";

/** What the first screen of each standard object leads with, by attribute slug. */
const LEAD: Record<string, string[]> = {
  companies: ["domains", "owner", "connection_strength", "last_interaction", "next_interaction", "employee_range"],
  people: ["company", "email_addresses", "connection_strength", "last_interaction", "next_interaction", "owner"],
  deals: ["stage", "value", "associated_company", "owner", "close_date"],
};
/** The kinds of value worth a highlight on your own objects, best first. */
const LEAD_TYPES: Attribute["type"][] = ["status", "currency", "record", "user", "date", "select", "email", "domain", "phone", "number", "rating", "formula", "timestamp", "strength", "interaction", "checkbox"];

/** Does this object get email and meetings of its own? (it holds addresses or websites) */
export const hasComms = (attrs: Attribute[]) => attrs.some((a) => isComms(a) || ((a.type === "email" || a.type === "domain") && a.unique));

function defaultHighlights(object: CrmObject, attrs: Attribute[]): ColumnRef[] {
  const bySlug = new Map(attrs.map((a) => [a.slug, a]));
  const lead = (LEAD[object.slug] ?? []).map((s) => bySlug.get(s)).filter((a): a is Attribute => !!a);
  const picked = lead.length ? lead
    : attrs.filter((a) => !isNameAttr(a) && LEAD_TYPES.includes(a.type))
      .sort((a, b) => LEAD_TYPES.indexOf(a.type) - LEAD_TYPES.indexOf(b.type) || a.position - b.position);
  const cols: ColumnRef[] = picked.slice(0, MAX_HIGHLIGHTS).map((a) => ({ attr: a.id }));
  if (cols.length < MAX_HIGHLIGHTS && (object.slug === "deals" || !lead.length)) cols.push({ attr: "$next_task" });
  return cols;
}

const relationAttrs = (attrs: Attribute[]) => attrs.filter((a) => a.type === "record");
/** Every live attribute of an object or a list, with the relationships Crm.attrsOf leaves out (to something that's switched off, or isn't this person's
 *  to open). What's saved for everyone is made from these, so those keep the place they had. */
export const everyAttr = (all: readonly Attribute[], of: { objectId?: Id; listId?: Id }): Attribute[] =>
  all.filter((a) => (of.listId ? a.listId === of.listId : a.objectId === of.objectId) && !a.archived).sort((a, b) => a.position - b.position);

/** The layout an object has before anyone customises it. `attrs` are its live attributes, in order. */
export function defaultPage(object: CrmObject, attrs: Attribute[]): RecordPageConfig {
  const comms = attrs.filter(isComms);
  const details = attrs.filter((a) => !isComms(a));
  const talks = hasComms(attrs) || relationAttrs(attrs).some((a) => a.multi);
  return {
    highlights: defaultHighlights(object, attrs),
    tabs: [
      { tab: "overview" }, { tab: "activity" },
      { tab: "emails", ...(talks ? {} : { hidden: true }) }, { tab: "meetings", ...(talks ? {} : { hidden: true }) },
      { tab: "calls" }, { tab: "notes" }, { tab: "tasks" }, { tab: "files" },
      ...relationAttrs(attrs).map((a) => ({ tab: { relation: a.id }, ...(a.multi ? {} : { hidden: true }) })),
    ],
    sections: [
      { id: "details", title: "Details", attrs: details.map((a) => a.id) },
      ...(comms.length ? [{ id: "comms", title: "Email and meetings", attrs: comms.map((a) => a.id) }] : []),
      { id: "record", title: "Record", attrs: ["$created_at", "$created_by", "$updated_at", "$record_id"] },
    ],
    hiddenAttrs: [],
    actions: ["compose", "note", "task", "call", "list", "sequence", "workflow"],
    showSummary: true,
  };
}

/** The object's layout, made to fit the attributes there are now. */
export function pageFor(object: CrmObject, all: Attribute[]): RecordPageConfig {
  const attrs = all.filter((a) => !a.archived);
  const fresh = defaultPage(object, attrs);
  const saved = object.page;
  if (!saved || !Array.isArray(saved.sections) || !Array.isArray(saved.tabs)) return fresh;
  const live = new Map(attrs.map((a) => [a.id, a]));
  const known = (id: string) => isPseudo(id) || live.has(id);
  const hidden = new Set((saved.hiddenAttrs ?? []).filter((id) => live.has(id)));
  const placed = new Set<string>();
  const sections = saved.sections.map((s) => ({
    ...s,
    attrs: s.attrs.filter((id) => { if (!known(id) || placed.has(id) || hidden.has(id)) return false; placed.add(id); return true; }),
  }));
  if (!sections.length) sections.push({ id: "details", title: "Details", attrs: [] });
  // attributes made since: into the section they'd have by default if it's still there, else the first
  for (const a of attrs) {
    if (placed.has(a.id) || hidden.has(a.id)) continue;
    const home = isComms(a) ? sections.find((s) => s.id === "comms") ?? sections[0] : sections[0];
    home.attrs.push(a.id);
  }
  const relations = new Map(relationAttrs(attrs).map((a) => [a.id, a]));
  const tabs = saved.tabs.filter((t) => (isRelationTab(t.tab) ? relations.has(t.tab.relation) : t.tab in TAB_INFO));
  const have = new Set(tabs.map((t) => (isRelationTab(t.tab) ? t.tab.relation : t.tab)));
  for (const t of fresh.tabs) {
    const key = isRelationTab(t.tab) ? t.tab.relation : t.tab;
    if (!have.has(key)) tabs.push(t);
  }
  return {
    highlights: (saved.highlights ?? []).filter((c) => (c.via ?? [c.attr]).every(known) || (c.via?.length ? live.has(c.via[0]) : false)).slice(0, MAX_HIGHLIGHTS),
    tabs, sections,
    hiddenAttrs: [...hidden],
    actions: (saved.actions ?? fresh.actions).filter((a) => a in ACTION_INFO),
    showSummary: saved.showSummary !== false,
  };
}

/** A tab's place in the address: "notes", or the relationship's slug ("team"; "link-notes" when that's taken). */
export function tabId(tab: RecordTab, attrs: Attribute[]): string {
  if (!isRelationTab(tab)) return tab;
  const slug = attrs.find((a) => a.id === tab.relation)?.slug ?? tab.relation;
  return slug in TAB_INFO || slug === "details" ? `link-${slug}` : slug;
}

export interface TabEntry { id: string; tab: RecordTab; label: string; icon: IconName }
/** The tabs on show, in order. There's always at least one. */
export function visibleTabs(page: RecordPageConfig, attrs: Attribute[]): TabEntry[] {
  const out = page.tabs.filter((t) => !t.hidden).map(({ tab }): TabEntry => {
    if (!isRelationTab(tab)) return { id: tab, tab, ...TAB_INFO[tab] };
    const a = attrs.find((x) => x.id === tab.relation);
    return { id: tabId(tab, attrs), tab, label: tab.title || a?.title || "Linked", icon: "link" };
  });
  return out.length ? out : [{ id: "overview", tab: "overview", ...TAB_INFO.overview }];
}

/* ---------------- moving things about (Customise page) ---------------- */

export const move = <T,>(list: readonly T[], from: number, to: number): T[] => {
  const next = [...list];
  const [x] = next.splice(from, 1);
  if (x === undefined) return next;
  next.splice(Math.max(0, Math.min(next.length, to)), 0, x);
  return next;
};

/** Move an attribute to a place in a section (or out to "hidden"). */
export function placeAttr(page: RecordPageConfig, attrId: Id | PseudoAttr, to: { section: string; index?: number } | "hidden"): RecordPageConfig {
  const sections = page.sections.map((s) => ({ ...s, attrs: s.attrs.filter((a) => a !== attrId) }));
  const hiddenAttrs = page.hiddenAttrs.filter((a) => a !== attrId);
  if (to === "hidden") {
    // the built-in facts aren't attributes: leaving a section is all it takes
    return { ...page, sections, hiddenAttrs: isPseudo(attrId) ? hiddenAttrs : [...hiddenAttrs, attrId] };
  }
  const target = sections.find((s) => s.id === to.section) ?? sections[0];
  if (target) target.attrs.splice(to.index ?? target.attrs.length, 0, attrId);
  return { ...page, sections, hiddenAttrs };
}

/** Take a section away: its attributes go to the first one left. The last section stays. */
export function dropSection(page: RecordPageConfig, id: string): RecordPageConfig {
  if (page.sections.length < 2) return page;
  const gone = page.sections.find((s) => s.id === id);
  if (!gone) return page;
  const rest = page.sections.filter((s) => s.id !== id);
  return { ...page, sections: rest.map((s, i) => (i === 0 ? { ...s, attrs: [...s.attrs, ...gone.attrs] } : s)) };
}
