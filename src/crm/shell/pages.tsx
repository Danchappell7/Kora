/* ============================================================
   KANBO CRM — the pages, each its own chunk: fetched when its address
   opens, a moment earlier when the pointer or focus lands on a link to
   it, or while the browser is idle.
   ============================================================ */
import { createElement, type ComponentType } from "react";
import type { CrmRoute } from "../contracts";
import { chunk, lazyComponent, prefetch, type Chunk } from "../../lib/lazyLoad";

type PageOf<P extends CrmRoute["page"]> = ComponentType<{ route: Extract<CrmRoute, { page: P }> }>;

const home = chunk(() => import("../views/home/HomePage"));
const notifications = chunk(() => import("../views/home/NotificationsPage"));
const collection = chunk(() => import("../views/table/CollectionPage"));
const record = chunk(() => import("../views/record/RecordPage"));
const tasks = chunk(() => import("../views/record/TasksPage"));
const notes = chunk(() => import("../views/record/NotesPage"));
const calls = chunk(() => import("../views/record/CallsPage"));
const emails = chunk(() => import("../views/email/EmailsPage"));
const sequences = chunk(() => import("../views/sequences/SequencesPage"));
const campaigns = chunk(() => import("../views/campaigns/CampaignsPage"));
const workflows = chunk(() => import("../views/workflows/WorkflowsPage"));
const reports = chunk(() => import("../views/reports/ReportsPage"));
const ask = chunk(() => import("../views/ask/AskPage"));
const settings = chunk(() => import("../views/settings/SettingsPage"));
const importer = chunk(() => import("../views/import/ImportPage"));

const CHUNK: Record<CrmRoute["page"], Chunk> = {
  home, notifications, object: collection, list: collection, record, tasks, notes, calls, emails, campaigns, sequences, workflows, reports, ask, settings, import: importer,
} as Record<CrmRoute["page"], Chunk>;

const PAGES = {
  home: lazyComponent(home, (m) => m.HomePage as PageOf<"home">, "HomePage"),
  notifications: lazyComponent(notifications, (m) => m.NotificationsPage as PageOf<"notifications">, "NotificationsPage"),
  object: lazyComponent(collection, (m) => m.CollectionPage as ComponentType<{ route: CrmRoute }>, "CollectionPage"),
  list: lazyComponent(collection, (m) => m.CollectionPage as ComponentType<{ route: CrmRoute }>, "CollectionPage"),
  record: lazyComponent(record, (m) => m.RecordPage as PageOf<"record">, "RecordPage"),
  tasks: lazyComponent(tasks, (m) => m.TasksPage as PageOf<"tasks">, "TasksPage"),
  notes: lazyComponent(notes, (m) => m.NotesPage as PageOf<"notes">, "NotesPage"),
  calls: lazyComponent(calls, (m) => m.CallsPage as PageOf<"calls">, "CallsPage"),
  emails: lazyComponent(emails, (m) => m.EmailsPage as PageOf<"emails">, "EmailsPage"),
  campaigns: lazyComponent(campaigns, (m) => m.CampaignsPage as PageOf<"campaigns">, "CampaignsPage"),
  sequences: lazyComponent(sequences, (m) => m.SequencesPage as PageOf<"sequences">, "SequencesPage"),
  workflows: lazyComponent(workflows, (m) => m.WorkflowsPage as PageOf<"workflows">, "WorkflowsPage"),
  reports: lazyComponent(reports, (m) => m.ReportsPage as PageOf<"reports">, "ReportsPage"),
  ask: lazyComponent(ask, (m) => m.AskPage as PageOf<"ask">, "AskPage"),
  settings: lazyComponent(settings, (m) => m.SettingsPage as PageOf<"settings">, "SettingsPage"),
  import: lazyComponent(importer, (m) => m.ImportPage as PageOf<"import">, "ImportPage"),
};

/** A page keeps its state while only its view, tab or filters change; another object, list, record or section starts afresh. */
export function pageKey(r: CrmRoute): string {
  switch (r.page) {
    case "object": return `o:${r.slug}`;
    case "list": return `l:${r.id}`;
    case "record": return `r:${r.id}`;
    default: return r.page;
  }
}

/** Where someone has gone: the page, and the thing that's open on it (a dashboard, a workflow, a section of settings). Not its
 *  tabs, views or filters. A page keeps its state while this changes, but what was clicked to get here has usually gone. */
export function placeKey(r: CrmRoute): string {
  const key = pageKey(r);
  switch (r.page) {
    case "reports": case "sequences": case "workflows": case "notes": case "calls": return r.id ? `${key}:${r.id}` : key;
    // (what opens over its page isn't a new place: starting a campaign, a contact, a brand)
    case "campaigns": return [key, r.tab, r.id === "new" || r.tab === "settings" || (r.tab === "contacts" && r.id !== "import") ? undefined : r.id, r.view].join(":");
    case "settings": return `${key}:${r.section}${r.id && r.section !== "templates" ? `:${r.id}` : ""}`;
    case "import": return [key, r.tab, r.objectSlug, r.listId].join(":");
    default: return key;
  }
}

export function PageFor({ route }: { route: CrmRoute }): JSX.Element {
  return createElement(PAGES[route.page] as ComponentType<{ route: CrmRoute }>, { route });
}

/** onPointerEnter / onFocus for a link: its page's code is on the way before the click. */
export function warm(route: CrmRoute): { onPointerEnter(): void; onFocus(): void } {
  const run = () => prefetch(CHUNK[route.page]);
  return { onPointerEnter: run, onFocus: run };
}

export const chunkOf = (route: CrmRoute): Chunk => CHUNK[route.page];
/** The rest of the pages, likeliest first, for idle moments. (Not Campaigns: most workspaces don't have it.) */
export const PAGE_CHUNKS: Chunk[] = [collection, record, home, tasks, notifications, notes, emails, reports, settings, sequences, workflows, calls, importer, ask] as Chunk[];
