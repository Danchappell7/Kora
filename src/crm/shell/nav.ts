/* ============================================================
   KANBO CRM — what there is to go to, and the keys that do things.
   One list for the sidebar, the phone's drawer, ⌘K, the g-keys and the
   shortcuts sheet, so they never disagree.
   ============================================================ */
import type { IconName } from "../../data/types";
import type { CrmObject } from "../../../supabase/functions/_shared/crm/types";
import { isNative } from "../../lib/native";
import type { Crm, CrmRoute } from "../contracts";
import { aiShown } from "../data/backend";
import { emailHere } from "../views/email/mayConnect";

export interface Place { id: string; label: string; icon: IconName; route: CrmRoute; g?: string; words: string; /** only where this is on */ when?(crm: Pick<Crm, "campaigns"> & Partial<Pick<Crm, "ai" | "aiThere">>): boolean }

/** Every page there is, in sidebar order. What to show is placesFor()'s to say: some are only for the workspaces that have them. */
export const PLACES: Place[] = [
  { id: "home", label: "Home", icon: "home", route: { page: "home" }, g: "h", words: "home today overview start" },
  { id: "notifications", label: "Notifications", icon: "bell", route: { page: "notifications" }, g: "i", words: "notifications inbox mentions alerts bell" },
  { id: "tasks", label: "Tasks", icon: "tasks", route: { page: "tasks" }, g: "t", words: "tasks to do follow up" },
  { id: "notes", label: "Notes", icon: "notes", route: { page: "notes" }, g: "n", words: "notes meeting notes" },
  { id: "emails", label: "Emails", icon: "mail", route: { page: "emails" }, g: "e", words: "emails mail outbox sent templates" },
  { id: "campaigns", label: "Campaigns", icon: "megaphone", route: { page: "campaigns" }, g: "m", words: "campaigns marketing newsletter bulk email audience contacts subscribers unsubscribe", when: (crm) => !!crm.campaigns },
  { id: "calls", label: "Calls", icon: "phone", route: { page: "calls" }, g: "l", words: "calls call log transcripts phone" },
  { id: "reports", label: "Reports", icon: "chart", route: { page: "reports" }, g: "r", words: "reports dashboards charts insights forecast" },
  { id: "sequences", label: "Sequences", icon: "send", route: { page: "sequences" }, g: "s", words: "sequences outreach cadence automations" },
  { id: "workflows", label: "Workflows", icon: "zap", route: { page: "workflows" }, g: "w", words: "workflows automation rules triggers" },
  { id: "ask", label: "Ask Kanbo", icon: "kanbo", route: { page: "ask" }, g: "a", words: "ask kanbo ai assistant question", when: aiShown },
  { id: "settings", label: "Settings", icon: "settings", route: { page: "settings", section: "general" }, g: ",", words: "settings preferences configure" },
];

type Has = Pick<Crm, "campaigns"> & Partial<Pick<Crm, "backend" | "mailboxes" | "me" | "ai" | "aiThere">>;
/** The pages this workspace has. */
export const placesFor = (crm: Has): Place[] => PLACES.filter((p) => (!p.when || p.when(crm)) && ((p.id !== "emails" && p.id !== "sequences") || emailHere(crm)));

/** Settings' sections, for ⌘K. */
export const SETTINGS: { section: Extract<CrmRoute, { page: "settings" }>["section"]; label: string; words: string; adminOnly?: boolean }[] = [
  { section: "objects", label: "Objects and attributes", words: "objects attributes fields model custom columns" },
  { section: "lists", label: "Lists", words: "lists pipelines archive" },
  { section: "email", label: "Email and calendar", words: "email calendar mailbox gmail connect sync signature" },
  { section: "members", label: "People and access", words: "members access permissions levels team" },
  { section: "templates", label: "Templates", words: "templates email note" },
  { section: "rules", label: "Rules", words: "rules required validation" },
  { section: "data", label: "Import, export and backup", words: "import export backup csv data download" },
];

/** g then a letter, for the standard objects (theirs are in ⌘K and the sidebar). */
export const OBJECT_KEYS: Record<string, string> = { c: "companies", p: "people", d: "deals" };

/** Where g then `key` goes, in this workspace. */
export function goKey(key: string, crm: Has & { objects: Pick<CrmObject, "slug" | "enabled">[] }): CrmRoute | "kanbo" | undefined {
  const k = key.toLowerCase();
  if (k === "k") return "kanbo";
  const slug = OBJECT_KEYS[k];
  if (slug) return crm.objects.some((o) => o.slug === slug && o.enabled) ? { page: "object", slug } : undefined;
  return placesFor(crm).find((p) => p.g === k)?.route;
}

/** The objects this person can open, in order. */
export function objectsFor(crm: Pick<Crm, "objects" | "level">): CrmObject[] {
  return crm.objects.filter((o) => o.enabled && crm.level({ objectId: o.id }) >= 1).sort((a, b) => a.position - b.position);
}
/** …and the ones they can add a record to. */
export const writableObjects = (crm: Pick<Crm, "objects" | "level">): CrmObject[] => objectsFor(crm).filter((o) => crm.level({ objectId: o.id }) >= 2);

export function listsFor(crm: Pick<Crm, "lists" | "level">) {
  return crm.lists.filter((l) => !l.archived && crm.level({ listId: l.id }) >= 1).sort((a, b) => a.position - b.position);
}

type SettingsRoute = Extract<CrmRoute, { page: "settings" }>;
/** Settings' sections, as the page's own heading has them. */
export const SECTION_NAMES: Record<SettingsRoute["section"], string> = {
  general: "General", objects: "Objects", lists: "Lists", members: "People and access", email: "Email and calendar", templates: "Templates", rules: "Rules", data: "Data",
};
/** What's open in a section of settings: an object, a list, a person. */
export function insideSettings(r: SettingsRoute, crm: Pick<Crm, "object" | "list" | "member">): string | undefined {
  if (!r.id) return undefined;
  switch (r.section) {
    case "objects": return crm.object(r.id)?.plural;
    case "lists": return crm.list(r.id)?.name;
    case "members": return crm.member(r.id)?.name;
    case "email": return r.id === "opt-outs" ? "People who opted out" : undefined;
    default: return undefined;
  }
}

/** The page's name: the tab's title, and what a screen reader hears on arrival. */
export function titleOf(route: CrmRoute, crm: Pick<Crm, "object" | "list" | "member" | "peek" | "sequences" | "workflows" | "dashboards">): string {
  switch (route.page) {
    case "object": return crm.object(route.slug)?.plural ?? "Records";
    case "record": return crm.peek(route.id)?.name || crm.object(route.slug)?.singular || "Record";
    case "list": return crm.list(route.id)?.name ?? "List";
    case "sequences": return (route.id && crm.sequences.find((s) => s.id === route.id)?.name) || "Sequences";
    case "workflows": return (route.id && crm.workflows.find((w) => w.id === route.id)?.name) || "Workflows";
    case "reports": return (route.id && crm.dashboards.find((d) => d.id === route.id)?.name) || "Reports";
    case "import": return route.tab === "history" ? "Import history" : "Import";
    // (a campaign's own name isn't in the model: the page says it)
    case "campaigns": return route.tab ? { contacts: "Contacts · Campaigns", audiences: "Audiences · Campaigns", settings: "Settings · Campaigns" }[route.tab] : !route.id ? "Campaigns" : route.id === "new" ? "New campaign" : route.view === "report" ? "Campaign report" : "Campaign";
    case "settings": return `${insideSettings(route, crm) ?? SECTION_NAMES[route.section]} · Settings`;
    default: return PLACES.find((p) => p.route.page === route.page)?.label ?? "CRM";
  }
}

/** Is `item`'s page the one that's open? */
export function isHere(item: CrmRoute, route: CrmRoute): boolean {
  // a favourite view only while that view shows; the object itself for all of its views and records
  if (item.page === "object") {
    if (item.view) return route.page === "object" && route.slug === item.slug && route.view === item.view;
    return (route.page === "object" || route.page === "record") && route.slug === item.slug;
  }
  if (item.page === "list") return route.page === "list" && route.id === item.id && (!item.view || route.view === item.view);
  // one record, note, dashboard, sequence or workflow: its own page only
  if ("id" in item && item.id) return route.page === item.page && "id" in route && route.id === item.id;
  return item.page === route.page;
}

/* ---------------- the shortcuts sheet ---------------- */
export interface KeyRow { keys: string; label: string }
export interface KeyGroup { group: string; rows: KeyRow[] }
const goRows = (places: Place[]): KeyRow[] => places.filter((p) => p.g && p.id !== "settings").map((p) => ({ keys: `G ${p.g!.toUpperCase()}`, label: p.label }));
/** The keys every workspace has. For the sheet: keysFor(), which knows what's on here. */
export const KEYS: KeyGroup[] = [
  { group: "Anywhere", rows: [
    { keys: "⌘K", label: "Find a record, go anywhere, do anything" }, { keys: "/", label: "Search" }, { keys: "⌘J", label: "Ask Kanbo, beside the page" }, { keys: "?", label: "This list" }, { keys: "F6", label: "Go between the page, the bar for ticked rows and the open record" },
    { keys: "[", label: "Hide or show the sidebar" }, { keys: "Esc", label: "Close what's on top" },
  ] },
  { group: "Create", rows: [
    { keys: "R", label: "New record" }, { keys: "N", label: "New note" }, { keys: "T", label: "New task" }, { keys: "C", label: "Write an email" }, { keys: "E", label: "Add to a list (the open or ticked records)" },
  ] },
  { group: "Go to", rows: [
    ...goRows(PLACES.filter((p) => !p.when)),
    { keys: "G C", label: "Companies" }, { keys: "G P", label: "People" }, { keys: "G D", label: "Deals" }, { keys: "G ,", label: "Settings" }, { keys: "G K", label: "Back to Kanbo" },
  ] },
  { group: "On a record", rows: [
    { keys: "J / K", label: "The next or previous record" }, { keys: "Esc", label: "Close the record beside the page" },
  ] },
  // (on that page, R answers the email and isn't "New record")
  { group: "Emails", rows: [
    { keys: "J / K", label: "The next or previous conversation" }, { keys: "R", label: "Reply" }, { keys: "A", label: "Reply all" }, { keys: "F", label: "Forward" },
  ] },
  { group: "Notifications", rows: [
    { keys: "↓ / ↑", label: "The next or previous one" }, { keys: "U", label: "Mark it as read or unread" }, { keys: "⌫", label: "Delete it" },
  ] },
  { group: "Tables", rows: [
    { keys: "↑ ↓ ← →", label: "Move between cells" }, { keys: "⏎", label: "Edit the cell, or open the record from its name" }, { keys: "Space", label: "Open the record beside the table; again to go into it" },
    { keys: "⇧ Space", label: "Tick the row" }, { keys: "⌘A", label: "Tick every row" }, { keys: "⇧ F10", label: "Everything you can do with the row" },
    { keys: "Tab", label: "Save and move right, or go to the bar for ticked rows" }, { keys: "Esc", label: "Leave the cell as it was" }, { keys: "Esc Tab", label: "Leave the table" },
    { keys: "⌘C / ⌘V", label: "Copy and paste, with spreadsheets too" }, { keys: "⌘D", label: "Fill down" }, { keys: "Delete", label: "Clear the cells" }, { keys: "⌘Z", label: "Undo" },
  ] },
  { group: "Boards", rows: [
    { keys: "↑ ↓ ← →", label: "Move between cards" }, { keys: "⇧ ← / ⇧ →", label: "Move the card; it's saved when you let go of ⇧" }, { keys: "Esc", label: "Put the card back while it's moving" }, { keys: "⏎", label: "Open the record" },
    { keys: "Space", label: "Open it beside the board; again to go into it" }, { keys: "F2", label: "Change its details" }, { keys: "X", label: "Tick the card" }, { keys: "⇧ F10", label: "Everything you can do with the card" },
  ] },
];
/** …with the pages that only some workspaces have, in their place. */
export function keysFor(crm: Has): KeyGroup[] {
  const usual = goRows(PLACES.filter((p) => !p.when)).length;
  return KEYS.map((g) => (g.group === "Go to" ? { ...g, rows: [...goRows(placesFor(crm)), ...g.rows.slice(usual)] } : g));
}
/** Can the web be asked about this one? It needs a name the web might know. (Not about people in the phone app: Apple allows no app
 *  that gathers what others wrote about somebody.) */
export const mayResearch = (slug: string, attrs: readonly { type: string }[], crm: Partial<Pick<Crm, "ai" | "aiThere">>): boolean => aiShown(crm) && (slug === "people" ? !isNative() : attrs.some((a) => a.type === "domain"));
