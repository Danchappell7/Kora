// Writes pretend-crm.json: a small CRM for pretend.mjs, taken from the app's own sample (made-up companies and people), as the database's rows.
//   npx vite-node app/ci/pretend-crm.gen.ts        Run it again when the CRM's own columns change.
import { writeFileSync } from "node:fs";
import { createDemoBackend } from "../../src/crm/data/demoBackend";
import { COLS, type Table } from "../../src/crm/data/remoteRows";

const WS = "0a0a0a0a-0000-4000-8000-0000000000aa", ADA = "0a0a0a0a-0000-4000-8000-000000000001", ORIGIN = "ws-foundrise";
const demo = createDemoBackend({ quiet: true }), boot = demo.bootSync(ORIGIN);
const NAMES: Record<string, string> = { old_value: "old", new_value: "new", when_filter: "when" };
const camel = (k: string) => NAMES[k] ?? k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
/** the columns the app reads, everybody in it being Ada */
const rows = (t: Table, xs: object[]) => xs.map((x) => Object.fromEntries(COLS[t].split(",").map((c) => [c, (x as Record<string, unknown>)[camel(c)] ?? null])));
const people = new Set(boot.members.map((m) => m.id));
const said = (o: unknown) => JSON.parse(JSON.stringify(o, (_, v: unknown) => (v === ORIGIN ? WS : typeof v === "string" && people.has(v) ? ADA : v))) as object;

const objects = boot.objects.filter((o) => ["companies", "people", "deals"].includes(o.slug)), theirs = new Set(objects.map((o) => o.id));
const records = objects.flatMap((o) => [...demo.space.records.values()].filter((r) => r.objectId === o.id).slice(0, 9)), there = new Set(records.map((r) => r.id));
writeFileSync(new URL("./pretend-crm.json", import.meta.url), `${JSON.stringify(said({
  crm_settings: rows("crm_settings", [boot.settings]), crm_objects: rows("crm_objects", objects), crm_attributes: rows("crm_attributes", boot.attributes.filter((a) => a.objectId && theirs.has(a.objectId))),
  crm_views: rows("crm_views", boot.views.filter((v) => v.objectId && theirs.has(v.objectId) && !v.listId)), crm_records: rows("crm_records", records),
  crm_notes: rows("crm_notes", [...demo.space.notes.values()].filter((n) => n.recordId && there.has(n.recordId))),
  crm_interactions: [...demo.space.interactions.values()].filter((i) => i.recordIds.some((id) => there.has(id))).slice(0, 30),
}))}\n`);
