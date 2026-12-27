/* ============================================================
   KANBO — Settings › Developers › Webhooks: the CRM's events (0062).

   lib/webhooks speaks Kanbo's own events. This puts the CRM's beside them
   for the panel: a team endpoint can listen for record.*, entry.* and
   note.created too, narrowed to some objects and lists, through
   crm_save_webhook(). Where there's no CRM (an older database, a guest,
   Personal) nothing here is offered and every call is lib/webhooks' own.
   ============================================================ */
import type { Webhook, WebhookDelivery, WebhookEvent } from "../../data/types";
import {
  CRM_WEBHOOK_EVENT_INFO, CRM_WEBHOOK_EVENTS, isCrmWebhookEvent, isWebhookUrlShapeOk,
} from "../../../supabase/functions/_shared/api/webhooks.ts";
import type { CrmWebhookEventType } from "../../../supabase/functions/_shared/api/serialise.ts";
import {
  createWebhook, eventsSummary, listWebhookDeliveries, listWebhooks, parseWebhook, parseWebhookDelivery, updateWebhook, WEBHOOK_EVENT_INFO, webhookErrorText,
} from "../../lib/webhooks";
import { supabase } from "../../lib/supabase";

export { CRM_WEBHOOK_EVENTS, isCrmWebhookEvent };
export type HookEvent = WebhookEvent | CrmWebhookEventType;
/** An endpoint with everything it listens for. objectIds / listIds: what its CRM events are narrowed to; empty = every one. */
export interface Hook extends Omit<Webhook, "events"> { events: HookEvent[]; objectIds: string[]; listIds: string[] }
export type HookDelivery = Omit<WebhookDelivery, "event"> & { event: HookEvent | "ping" };
export interface HookValues { url: string; events: HookEvent[]; description: string | null; objectIds: string[]; listIds: string[] }
export interface Named { id: string; name: string }
/** What a team endpoint can be narrowed to: the objects and lists you can see. */
export interface CrmChoices { objects: Named[]; lists: Named[] }

export const EVENT_INFO: Readonly<Record<string, { label: string; description: string }>> = { ...WEBHOOK_EVENT_INFO, ...CRM_WEBHOOK_EVENT_INFO };
export const kanboEvents = (events: readonly HookEvent[]) => events.filter((e): e is WebhookEvent => !isCrmWebhookEvent(e));
export const crmEvents = (events: readonly HookEvent[]) => events.filter(isCrmWebhookEvent);
/** Which of the two filters these events use: objects for records and notes, lists for entries. */
export const usesObjects = (events: readonly HookEvent[]) => events.some((e) => e.startsWith("record.") || e === "note.created");
export const usesLists = (events: readonly HookEvent[]) => events.some((e) => e.startsWith("entry."));

/** lib/webhooks' sentence, or the CRM's own ("CRM_LIMIT Choose up to…"). */
export function hookErrorText(e: unknown): string {
  const said = /^CRM_[A-Z_]+ ([\s\S]+)$/.exec(String((e as { message?: unknown })?.message ?? ""));
  return said ? said[1] : webhookErrorText(e);
}

/** "Task created, Task completed" · "All events, all CRM events" · "3 CRM events, from 2 objects" */
export function hookSummary(h: Pick<Hook, "events" | "objectIds" | "listIds">, personal: boolean, offered: readonly WebhookEvent[]): string {
  const own = kanboEvents(h.events), crm = crmEvents(h.events), bits: string[] = [];
  if (own.length || !crm.length) bits.push(eventsSummary(own, personal, offered));
  if (crm.length) {
    const all = crm.length === CRM_WEBHOOK_EVENTS.length;
    bits.push(all ? (bits.length ? "all CRM events" : "All CRM events") : crm.length <= 2 ? crm.map((e) => CRM_WEBHOOK_EVENT_INFO[e].label).join(", ") : `${crm.length} CRM events`);
    const n = (ids: string[], one: string) => (ids.length ? [`${ids.length} ${one}${ids.length === 1 ? "" : "s"}`] : []);
    const from = [...(usesObjects(crm) ? n(h.objectIds, "object") : []), ...(usesLists(crm) ? n(h.listIds, "list") : [])];
    if (from.length) bits.push(`from ${from.join(" and ")}`);
  }
  return bits.join(", ");
}

/* ------------------------------------------------------------ the calls */

type Raw = Record<string, unknown>;
const isRaw = (v: unknown): v is Raw => !!v && typeof v === "object" && !Array.isArray(v);
const ids = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const plain = (w: Webhook): Hook => ({ ...w, objectIds: [], listIds: [] });

async function rpc(fn: string, args: Raw): Promise<unknown> {
  if (typeof navigator !== "undefined" && navigator.onLine === false) throw new TypeError("Failed to fetch");
  const { data, error } = await supabase!.rpc(fn, args);
  if (error) throw Object.assign(new Error(error.message || "error"), { code: (error as { code?: string }).code });
  return data;
}

/** lib/webhooks' reading of an endpoint, with the CRM's events (which it leaves out) and filters put back. */
export function parseHook(raw: unknown, filters?: Raw): Hook | null {
  const w = parseWebhook(raw);
  if (!w || !isRaw(raw)) return null;
  const f = filters ?? raw;
  return { ...w, events: [...w.events, ...(Array.isArray(raw.events) ? raw.events.filter(isCrmWebhookEvent) : [])], objectIds: ids(f.object_ids), listIds: ids(f.list_ids) };
}

/** The scope's endpoints; and, when this workspace has a CRM you can use, what one can be narrowed to (null: no CRM events here). */
export async function listHooks(workspaceId: string | null): Promise<{ hooks: Hook[]; crm: CrmChoices | null }> {
  if (!supabase) return demoHooks(workspaceId);
  if (!workspaceId) return { hooks: (await listWebhooks(null)).map(plain), crm: null };
  const [raw, filters] = await Promise.all([rpc("list_webhooks", { p_workspace: workspaceId }), rpc("crm_webhook_filters_of", { p_ws: workspaceId }).catch(() => null)]);
  const mine = Array.isArray(filters) ? new Map(filters.filter(isRaw).map((f) => [String(f.webhook_id), f])) : null;
  const hooks = (Array.isArray(raw) ? raw : []).map((r) => parseHook(r, mine?.get(String((r as Raw | null)?.id)) ?? {})).filter((h): h is Hook => h !== null);
  return { hooks, crm: mine ? await choices(workspaceId) : null };
}

async function choices(ws: string): Promise<CrmChoices | null> {
  const read = async (table: string, columns: string) => {
    const { data, error } = await supabase!.from(table).select(columns).eq("workspace_id", ws).order("position").order("id").limit(500);
    if (error) throw error;
    return (data ?? []) as unknown as Raw[];
  };
  try {
    const [objects, lists] = await Promise.all([read("crm_objects", "id, plural, enabled"), read("crm_lists", "id, name")]);
    // (no kinds of record at all: the CRM hasn't been opened here yet)
    if (!objects.length) return null;
    return { objects: objects.filter((o) => o.enabled !== false).map((o) => ({ id: String(o.id), name: String(o.plural) })), lists: lists.map((l) => ({ id: String(l.id), name: String(l.name) })) };
  } catch {
    return null;
  }
}

/** Everything of a hook that goes to crm_save_webhook. */
const forCrm = (v: Partial<HookValues> & { active?: boolean }): Raw => {
  if (v.url !== undefined && !isWebhookUrlShapeOk(v.url)) throw new Error("invalid url");
  return { ...v, ...(v.description === undefined ? {} : { description: v.description ?? "" }) };
};

export async function addHook(workspaceId: string | null, v: HookValues): Promise<Hook & { secret: string }> {
  const crm = workspaceId !== null && crmEvents(v.events).length > 0;
  if (!supabase && crm) return demoAdd(workspaceId, v);
  if (!crm) { const { secret, ...w } = await createWebhook({ workspaceId, url: v.url, events: kanboEvents(v.events), description: v.description }); return { ...plain(w), secret }; }
  const raw = await rpc("crm_save_webhook", { p_ws: workspaceId, p_webhook: { ...forCrm(v), description: v.description } });
  const w = parseHook(raw), secret = isRaw(raw) ? raw.secret : null;
  if (!w || typeof secret !== "string" || !/^whsec_/.test(secret)) throw new Error("error");
  return { ...w, secret };
}

export async function changeHook(hook: Hook, patch: Partial<HookValues> & { active?: boolean }): Promise<Hook> {
  const crm = hook.workspaceId !== null && crmEvents([...hook.events, ...(patch.events ?? [])]).length > 0;
  if (!supabase && crm) return demoChange(hook, patch);
  if (!crm) return plain(await updateWebhook(hook.id, { url: patch.url, active: patch.active, description: patch.description, events: patch.events && kanboEvents(patch.events) }));
  const w = parseHook(await rpc("crm_save_webhook", { p_ws: hook.workspaceId, p_webhook: { id: hook.id, ...forCrm(patch) } }));
  if (!w) throw new Error("error");
  return w;
}

/** The log, CRM events included. */
export async function hookDeliveries(id: string): Promise<HookDelivery[]> {
  if (!supabase) return listWebhookDeliveries(id, 25);
  const raw = await rpc("list_webhook_deliveries", { p_id: id, p_limit: 25 });
  return (Array.isArray(raw) ? raw : []).flatMap((r): HookDelivery[] => {
    const event = isRaw(r) && isCrmWebhookEvent(r.event) ? r.event : null;
    const d = parseWebhookDelivery(event ? { ...r, event: "ping" } : r);   // (it knows Kanbo's own events; the rest of the row reads the same)
    return d ? [event ? { ...d, event } : d] : [];
  });
}

/* ------------------------------------------------------------ demo (no Supabase): lib/webhooks' fakes, with the CRM's part kept here */

const demoCrm = new Map<string, Pick<Hook, "events" | "objectIds" | "listIds">>();
const DEMO_CHOICES: CrmChoices = {
  objects: ["People", "Companies", "Deals"].map((name) => ({ id: `demo-${name.toLowerCase()}`, name })), lists: [{ id: "demo-list", name: "Partnerships" }],
};
const withDemo = (w: Webhook): Hook => ({ ...plain(w), ...(demoCrm.get(w.id) ?? {}) });
async function demoHooks(ws: string | null) { return { hooks: (await listWebhooks(ws)).map(withDemo), crm: ws ? DEMO_CHOICES : null }; }
/** (the fake wants one of Kanbo's own events; what's really chosen is kept here) */
const standIn = (events: readonly HookEvent[]): WebhookEvent[] => { const own = kanboEvents(events); return own.length ? own : ["task.created"]; };
async function demoAdd(ws: string | null, v: HookValues): Promise<Hook & { secret: string }> {
  const { secret, ...w } = await createWebhook({ workspaceId: ws, url: v.url, events: standIn(v.events), description: v.description });
  demoCrm.set(w.id, { events: [...v.events], objectIds: v.objectIds, listIds: v.listIds });
  return { ...withDemo(w), secret };
}
async function demoChange(hook: Hook, p: Partial<HookValues> & { active?: boolean }): Promise<Hook> {
  const w = await updateWebhook(hook.id, { url: p.url, active: p.active, description: p.description, events: p.events && standIn(p.events) });
  demoCrm.set(w.id, { events: p.events ?? hook.events, objectIds: p.objectIds ?? hook.objectIds, listIds: p.listIds ?? hook.listIds });
  return withDemo(w);
}
