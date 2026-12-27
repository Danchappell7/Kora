#!/usr/bin/env node
// Writes what a new CRM starts with (supabase/functions/_shared/crm/seed.ts) into 0062's crm_seed(), so the
// demo and the database set up the same objects. Run it after changing seed.ts:
//   node scripts/crm-seed-sql.mjs          write it
//   node scripts/crm-seed-sql.mjs --check  only say whether it's up to date (exit 1 when it isn't)
import { build } from "esbuild";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const file = join(root, "supabase/migrations/0062_crm.sql");
const BEGIN = "-- crm_seed:begin", END = "-- crm_seed:end";

const { outputFiles } = await build({ entryPoints: [join(root, "supabase/functions/_shared/crm/seed.ts")], bundle: true, format: "esm", write: false });
const { SEED } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString("base64")}`);

// one attribute or view a line, so a change to the seed is a small diff
const line = (x) => JSON.stringify(x);
const json = `[\n${SEED.map(({ attributes, views, ...o }) => `${line(o).slice(0, -1)}, "attributes": [\n  ${attributes.map(line).join(",\n  ")}],\n "views": [\n  ${views.map(line).join(",\n  ")}]}`).join(",\n")}\n]`;
if (json.includes("$seed$") || json.includes("$json$")) throw new Error("The seed can't contain $seed$ or $json$.");
if (JSON.stringify(JSON.parse(json)) !== JSON.stringify(SEED.map(({ attributes, views, ...o }) => ({ ...o, attributes, views })))) throw new Error("The seed doesn't survive being written as JSON.");

const sql = readFileSync(file, "utf8");
const from = sql.indexOf(BEGIN), to = sql.indexOf(END);
if (from < 0 || to < from) throw new Error(`${file} has no crm_seed markers.`);
const firstLine = sql.slice(from, sql.indexOf("\n", from) + 1);
const next = `${sql.slice(0, from)}${firstLine}create or replace function public.crm_seed() returns jsonb language sql immutable set search_path = public as $seed$ select $json$${json}$json$::jsonb; $seed$;\n${sql.slice(to)}`;

if (process.argv.includes("--check")) {
  console.log(next === sql ? "crm_seed() is up to date." : "crm_seed() is out of date: run node scripts/crm-seed-sql.mjs");
  process.exit(next === sql ? 0 : 1);
}
if (next !== sql) writeFileSync(file, next);
console.log(next === sql ? "crm_seed() was already up to date." : "crm_seed() written.");
