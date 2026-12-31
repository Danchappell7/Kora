/* ============================================================
   KANBO CRM — everything ⌘K can do, as a list. Worked out from the
   workspace's own model (its objects, lists, dashboards…) and from what
   you're looking at: the ticked rows, the record beside the table, or
   the page's record. Matching and ranking live here too, away from React.
   ============================================================ */
import type { IconName } from "../../data/types";
import { isNative, siteOrigin } from "../../lib/native";
import type { CrmRecord, Id, Values } from "../../../supabase/functions/_shared/crm/types";
import type { ThemeChoice } from "../../lib/crmTheme";
import type { Crm, CrmRoute } from "../contracts";
import { aiShown } from "../data/backend";
import { openKanboSettings } from "./leave";
import type { ActionTarget, ShellOverlays } from "./overlays";
import { emailHere } from "../views/email/mayConnect";
import { listsFor, mayResearch, objectsFor, placesFor, SETTINGS, writableObjects } from "./nav";

export interface Command {
  id: string; label: string; words: string; group: "here" | "go" | "create" | "do";
  icon: IconName; colour?: string; hint?: string; crumb?: string;
  run(): void;
}
export interface CommandDeps {
  crm: Crm; overlays: ShellOverlays; target: ActionTarget | null; route: CrmRoute;
  go(r: CrmRoute): void; toast(message: string): void;
  flipTheme(): void; chooseTheme(c: ThemeChoice): void; signOut?(): void; toggleSidebar(): void; backToKanbo(): void;
  workspaces: { id: Id; name: string }[]; switchWorkspace(id: Id): void;
  /** look up a record's missing details: useEnrich, as on its own page */
  enrich(ids: Id[]): void;
}

/** Light, dark, or whatever this device is set to: here and in the sidebar's menu. */
export const THEMES: [ThemeChoice, string, IconName][] = [["light", "Light", "sun"], ["dark", "Dark", "moon"], ["system", "Same as this device", "settings"]];

const plural = (n: number, one: string, many: string) => `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;

/** What the first group is called: "Ava Chen", or "3 people ticked". */
export function targetTitle(crm: Pick<Crm, "peek" | "object">, t: ActionTarget): string {
  const first = crm.peek(t.recordIds[0]);
  if (t.from !== "selection" && t.recordIds.length === 1) return first?.name || "This record";
  const o = first && crm.object(first.objectId);
  return `${plural(t.recordIds.length, (o?.singular ?? "record").toLowerCase(), (o?.plural ?? "records").toLowerCase())} ticked`;
}

/** A new record made with another one open belongs to it: whatever points at that kind ("Associated company", on a new deal) starts filled in.
 *  They see it in the form, and can take it off. */
export function linkedTo(crm: Pick<Crm, "attrsOf" | "peek">, objectId: Id, t: ActionTarget | null): { values?: Values } {
  const open = t?.recordIds.length === 1 ? crm.peek(t.recordIds[0]) : undefined;
  if (!open || open.objectId === objectId) return {};
  const a = crm.attrsOf({ objectId }).find((x) => x.type === "record" && x.config.objects?.includes(open.objectId));
  return a ? { values: { [a.id]: [open.id] } } : {};
}

export function buildCommands(d: CommandDeps): Command[] {
  const { crm, overlays: ov, target: t } = d;
  const out: Command[] = [];
  const add = (group: Command["group"], id: string, label: string, icon: IconName, run: () => void, more: Partial<Command> = {}) => out.push({ id, label, words: "", icon, group, run, ...more });

  /* ---- on what's in front of you ---- */
  const first = t ? crm.peek(t.recordIds[0]) : undefined;
  const object = first && crm.object(first.objectId);
  if (t && object) {
    const ids = t.recordIds, one = ids.length === 1;
    const canWrite = crm.level({ objectId: object.id }) >= 2;
    const src = t.src ?? { objectId: object.id };
    if (t.from === "peek") add("here", "open", "Open the full page", "arrowUpRight", () => d.go({ page: "record", slug: object.slug, id: ids[0] }), { words: "open page" });
    if (object.slug !== "deals" || one) add("here", "compose", one ? "Write an email" : "Email them", "mail", () => ov.compose({ recordIds: ids }), { hint: "C", words: "compose message send" });
    if (d.route.page !== "ask" && aiShown(crm)) add("here", "ask", one ? `Ask Kanbo about ${first.name || "this record"}` : "Ask Kanbo about them", "kanbo", () => ov.openAsk(), { hint: "⌘J", words: "ai question assistant summary" });
    if (one) add("here", "note", "New note", "notes", () => ov.newNote({ recordId: ids[0] }), { hint: "N", words: "write note" });
    add("here", "task", "New task", "tasks", () => ov.newTask({ recordIds: ids }), { hint: "T", words: "follow up to do reminder" });
    add("here", "call", "Log a call", "phone", () => ov.logCall({ recordIds: ids }), { words: "phone meeting activity" });
    add("here", "list", "Add to a list…", "list", () => ov.addToList(ids, object.id), { hint: "E", words: "pipeline" });
    if (object.slug === "people" && emailHere(crm)) add("here", "enroll", "Add to a sequence…", "send", () => ov.enroll(ids), { words: "enrol outreach" });
    if (crm.workflows.some((w) => w.enabled && (w.published?.trigger.type === "record_action" || w.published?.trigger.type === "entry_action"))) {
      add("here", "workflow", "Run a workflow…", "zap", () => ov.runWorkflow({ recordIds: ids, ...(t.entryIds.length ? { entryIds: t.entryIds } : {}), src }), { words: "automation" });
    }
    if (canWrite && ids.length <= 2) add("here", "merge", one ? "Merge with another record…" : "Merge these two…", "copy", () => ov.mergeRecords(ids[0], ids[1]), { words: "duplicate combine" });
    if (one) {
      const fav = crm.favorites.some((f) => f.kind === "record" && f.refId === ids[0]);
      add("here", "favourite", fav ? "Remove from favourites" : "Add to favourites", "star", () => { void crm.act.toggleFavorite("record", ids[0]); }, { words: "favorite pin star" });
      add("here", "copy-link", "Copy link", "link", () => {
        const url = `${siteOrigin()}/crm/o/${encodeURIComponent(object.slug)}/${encodeURIComponent(ids[0])}`;
        navigator.clipboard?.writeText(url).then(() => d.toast("Link copied"), () => d.toast("The link couldn't be copied. Copy it from the address bar."));
      }, { words: "share url" });
      // the rest of its own More menu, on the same terms (views/record/view.tsx)
      const attrs = crm.attrsOf({ objectId: object.id });
      if (canWrite && attrs.some((a) => a.config.enrich)) add("here", "enrich", "Look up missing details", "refresh", () => d.enrich(ids), { words: "enrich fill in logo" });
      if (mayResearch(object.slug, attrs, crm)) add("here", "research", "Research on the web", "search", () => ov.research(first), { words: "look up search internet ai" });
      // (ticked rows have Delete on their own bar, which asks first when there are many)
      if (canWrite && t.from !== "selection") add("here", "delete", `Delete ${object.singular.toLowerCase()}`, "trash", () => ov.deleteRecord(ids[0]), { words: "remove bin" });
    }
  }

  /* ---- go ---- */
  for (const p of placesFor(crm)) add("go", `go-${p.id}`, p.label, p.icon, () => d.go(p.route), { words: p.words, ...(p.g ? { hint: `G ${p.g.toUpperCase()}` } : {}) });
  for (const o of objectsFor(crm)) add("go", `go-o-${o.id}`, o.plural, o.icon as IconName, () => d.go({ page: "object", slug: o.slug }), { words: `${o.singular} records`, colour: o.color });
  for (const l of listsFor(crm)) add("go", `go-l-${l.id}`, l.name, l.icon as IconName, () => d.go({ page: "list", id: l.id }), { words: "list pipeline", colour: l.color, crumb: "Lists" });
  for (const v of crm.views) {
    const o = v.objectId ? crm.object(v.objectId) : undefined, l = v.listId ? crm.list(v.listId) : undefined;
    if (o?.enabled) add("go", `go-v-${v.id}`, v.name, v.kind === "board" ? "board" : "list", () => d.go({ page: "object", slug: o.slug, view: v.id }), { words: "view", crumb: o.plural });
    else if (l && !l.archived) add("go", `go-v-${v.id}`, v.name, v.kind === "board" ? "board" : "list", () => d.go({ page: "list", id: l.id, view: v.id }), { words: "view", crumb: l.name });
  }
  for (const b of crm.dashboards) add("go", `go-d-${b.id}`, b.name, "chart", () => d.go({ page: "reports", id: b.id }), { words: "dashboard report", crumb: "Reports" });
  for (const s of crm.sequences) add("go", `go-s-${s.id}`, s.name, "send", () => d.go({ page: "sequences", id: s.id }), { words: "sequence", crumb: "Sequences" });
  for (const w of crm.workflows) add("go", `go-w-${w.id}`, w.name, "zap", () => d.go({ page: "workflows", id: w.id }), { words: "workflow", crumb: "Workflows" });
  for (const s of SETTINGS) if (s.section !== "email" || emailHere(crm)) add("go", `go-set-${s.section}`, s.label, "settings", () => d.go({ page: "settings", section: s.section }), { words: `settings ${s.words}`, crumb: "Settings" });

  /* ---- make ---- */
  const here = d.route.page === "object" || d.route.page === "record" ? d.route.slug : null;
  for (const o of writableObjects(crm).sort((a, b) => Number(b.slug === here) - Number(a.slug === here))) {
    add("create", `new-${o.id}`, `New ${o.singular.toLowerCase()}`, "plus", () => ov.createRecord({ objectId: o.id, ...linkedTo(crm, o.id, t) }), { words: `add create ${o.plural}` });
  }
  add("create", "new-task", "New task", "tasks", () => ov.newTask(), { words: "add create to do", hint: "T" });
  add("create", "new-note", "New note", "notes", () => ov.newNote(), { words: "add create write", hint: "N" });
  add("create", "new-email", "Write an email", "mail", () => ov.compose(), { words: "new compose send", hint: "C" });
  if (crm.campaigns) add("create", "new-campaign", "New campaign", "megaphone", () => d.go({ page: "campaigns", id: "new" }), { words: "add create marketing newsletter bulk email send" });
  add("create", "new-call", "Log a call", "phone", () => ov.logCall(), { words: "add phone meeting" });
  add("create", "new-list", "New list", "list", () => ov.newList(), { words: "add create pipeline" });
  if (writableObjects(crm).length) add("create", "import", "Import a CSV", "layers", () => d.go({ page: "import" }), { words: "upload spreadsheet excel csv" });
  if (crm.isAdmin) add("create", "new-object", "New object", "grid", () => ov.newObject(), { words: "custom record type model" });

  /* ---- do ---- */
  if (crm.unread > 0) add("do", "read-all", "Mark every notification read", "check", () => { void crm.act.model((b) => b.markNoticesRead("all")).then(() => d.toast("All caught up")); }, { words: "clear inbox" });
  if (!t && d.route.page !== "ask" && aiShown(crm)) add("do", "ask", "Ask Kanbo, beside the page", "kanbo", () => ov.openAsk(), { hint: "⌘J", words: "ai question assistant" });
  add("do", "theme", "Switch between light and dark", "moon", d.flipTheme, { words: "toggle theme appearance night day" });
  for (const [c, label, icon] of THEMES) add("do", `theme-${c}`, label, icon, () => d.chooseTheme(c), { words: "theme appearance colour mode", crumb: "Theme" });
  add("do", "sidebar", "Hide or show the sidebar", "menu", d.toggleSidebar, { hint: "[", words: "collapse navigation" });
  if (!isNative()) add("do", "shortcuts", "Keyboard shortcuts", "keyboard", ov.openShortcuts, { hint: "?", words: "keys help" });
  for (const w of d.workspaces) if (w.id !== crm.workspaceId) add("do", `ws-${w.id}`, `Switch to ${w.name}`, "briefcase", () => d.switchWorkspace(w.id), { words: "workspace business change" });
  add("do", "account", "Your account", "user", () => openKanboSettings("profile"), { words: "profile name photo password settings" });
  add("do", "notify", "Notification settings", "bell", () => openKanboSettings("notifications"), { words: "email push alerts preferences" });
  if (d.signOut) add("do", "sign-out", "Sign out", "logout", d.signOut, { words: "log out leave account" });
  add("do", "kanbo", "Back to Kanbo", "kanbo", d.backToKanbo, { hint: "G K", words: "leave tasks projects today" });
  return out;
}

/* ---------------- matching ---------------- */

const words = (s: string) => s.toLowerCase().split(/[\s\-_/·›().,]+/).filter(Boolean);
/** How well text answers what was typed: 4 starts with it · 3 a word does · 2 contains it · 1 every typed word starts one · 0 no. */
export function score(text: string, query: string): number {
  const t = text.toLowerCase(), q = query.trim().toLowerCase();
  if (!q) return 0;
  if (t.startsWith(q)) return 4;
  const ws = words(t);
  if (ws.some((w) => w.startsWith(q))) return 3;
  if (t.includes(q)) return 2;
  const qs = words(q);
  return qs.length > 1 && qs.every((x) => ws.some((w) => w.startsWith(x))) ? 1 : 0;
}

/** The commands that answer the words, best first; ties keep their own order. */
export function matchCommands(all: Command[], query: string, max = 8): Command[] {
  return all.map((c, i) => ({ c, i, s: Math.max(score(c.label, query) * 2 + (c.group === "here" ? 0.5 : 0), score(c.words, query), c.crumb ? score(`${c.crumb} ${c.label}`, query) : 0) }))
    .filter((x) => x.s >= 1).sort((a, b) => b.s - a.s || a.i - b.i).slice(0, max).map((x) => x.c);
}

/** What a record's name is followed by: the address that matched, or its first one. */
export function recordHint(crm: Pick<Crm, "attrsOf" | "object">, r: CrmRecord, query = ""): string {
  const q = query.trim().toLowerCase();
  let firstOne = "";
  for (const a of crm.attrsOf({ objectId: r.objectId })) {
    if (a.type !== "email" && a.type !== "domain" && a.type !== "phone") continue;
    const v = r.values[a.id];
    const list = Array.isArray(v) ? v : typeof v === "string" ? [v] : [];
    if (q) { const hit = list.find((x) => x.toLowerCase().includes(q)); if (hit) return hit; }
    if (!firstOne && list[0]) firstOne = list[0];
  }
  return firstOne;
}

/** Who a record without an address is with (a deal's company): what tells it from the others called the same. */
export function recordWith(crm: Pick<Crm, "attrsOf">, r: CrmRecord): Id | null {
  for (const a of crm.attrsOf({ objectId: r.objectId })) {
    const v = a.type === "record" && !a.multi ? r.values[a.id] : null;
    if (Array.isArray(v) && v[0]) return v[0];
  }
  return null;
}
