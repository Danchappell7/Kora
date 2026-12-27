// ============================================================
// KANBO CRM — what a new workspace starts with (0062): the standard
// objects, their attributes and first views. The one source: the demo
// builds from it, and the migration's crm_seed() holds the same JSON
// (scripts/crm-seed-sql.mjs writes it; seed.test.ts checks they match).
// Slugs stand in for ids: "objects" and "inverse" name them, and
// crm_start() swaps in the real ids.
// ============================================================
import type { AttrConfig, AttrType, DefaultToken, OptionColor, ViewConfig } from "./types.ts";

export interface SeedAttribute {
  slug: string; title: string; type: AttrType; description?: string;
  multi?: boolean; required?: boolean; unique?: boolean;
  /** objects: object slugs · inverse: "object.attribute" · comms/options as in AttrConfig */
  config?: Omit<AttrConfig, "objects" | "inverse"> & { objects?: string[]; inverse?: string };
  /** what a new record starts with (the attribute's defaultValue) */
  default?: string | DefaultToken;
}
export interface SeedView { name: string; kind: "table" | "board"; columns: string[]; groupBy?: string; sort?: [string, "asc" | "desc"]; timeInStage?: boolean }
export interface SeedObject {
  slug: string; singular: string; plural: string; icon: string; color: OptionColor; enabled: boolean;
  attributes: SeedAttribute[];
  views: SeedView[];
}

const opt = (id: string, title: string, color: OptionColor, more: Record<string, unknown> = {}) => ({ id, title, color, ...more });

const EMPLOYEES = [
  opt("1-10", "1-10", "grey"), opt("11-50", "11-50", "blue"), opt("51-250", "51-250", "teal"), opt("251-1k", "251-1K", "green"),
  opt("1k-5k", "1K-5K", "yellow"), opt("5k-10k", "5K-10K", "orange"), opt("10k-50k", "10K-50K", "red"), opt("50k-100k", "50K-100K", "pink"), opt("100k-plus", "100K+", "violet"),
];
const ARR = [
  opt("under-1m", "Under £1M", "grey"), opt("1m-10m", "£1M-£10M", "blue"), opt("10m-50m", "£10M-£50M", "teal"),
  opt("50m-100m", "£50M-£100M", "green"), opt("100m-250m", "£100M-£250M", "yellow"), opt("250m-500m", "£250M-£500M", "orange"),
  opt("500m-1b", "£500M-£1B", "red"), opt("1b-10b", "£1B-£10B", "pink"), opt("10b-plus", "£10B+", "violet"),
];
const CATEGORIES = [
  opt("software", "Software", "violet"), opt("health-fitness", "Health & fitness", "green"), opt("retail", "Retail", "orange"),
  opt("finance", "Finance", "blue"), opt("media", "Media", "pink"), opt("property", "Property", "teal"),
  opt("hospitality", "Hospitality", "yellow"), opt("professional-services", "Professional services", "grey"),
];

/** Written by Kanbo from email and calendar; the same on people and companies. */
const COMMS: SeedAttribute[] = [
  { slug: "first_interaction", title: "First interaction", type: "interaction", config: { comms: "first" } },
  { slug: "last_interaction", title: "Last interaction", type: "interaction", config: { comms: "last" } },
  { slug: "next_interaction", title: "Next interaction", type: "interaction", config: { comms: "next" } },
  { slug: "first_email", title: "First email", type: "interaction", config: { comms: "firstEmail" } },
  { slug: "last_email", title: "Last email", type: "interaction", config: { comms: "lastEmail" } },
  { slug: "first_meeting", title: "First meeting", type: "interaction", config: { comms: "firstMeeting" } },
  { slug: "last_meeting", title: "Last meeting", type: "interaction", config: { comms: "lastMeeting" } },
  { slug: "next_meeting", title: "Next meeting", type: "interaction", config: { comms: "nextMeeting" } },
  { slug: "connection_strength", title: "Connection strength", type: "strength", config: { comms: "strength" } },
  { slug: "strongest_connection", title: "Strongest connection", type: "strength", config: { comms: "strongest" } },
];
const SOCIAL: SeedAttribute[] = [
  { slug: "linkedin", title: "LinkedIn", type: "url", config: { enrich: "linkedin" } },
  { slug: "twitter", title: "X (Twitter)", type: "url", config: { enrich: "twitter" } },
  { slug: "facebook", title: "Facebook", type: "url", config: { enrich: "facebook" } },
  { slug: "instagram", title: "Instagram", type: "url", config: { enrich: "instagram" } },
];

export const SEED: SeedObject[] = [
  {
    slug: "companies", singular: "Company", plural: "Companies", icon: "briefcase", color: "blue", enabled: true,
    attributes: [
      { slug: "name", title: "Name", type: "text", config: { enrich: "name" } },
      { slug: "domains", title: "Domains", type: "domain", multi: true, unique: true, description: "The company's website addresses. Kanbo uses them to match people and emails to the company." },
      { slug: "description", title: "Description", type: "text", config: { enrich: "description" } },
      { slug: "team", title: "Team", type: "record", multi: true, config: { objects: ["people"], inverse: "people.company" }, description: "The people who work there." },
      { slug: "categories", title: "Categories", type: "select", multi: true, config: { options: CATEGORIES, enrich: "categories" } },
      { slug: "primary_location", title: "Primary location", type: "location", config: { enrich: "primary_location" } },
      ...SOCIAL,
      { slug: "employee_range", title: "Employee range", type: "select", config: { options: EMPLOYEES, enrich: "employee_range" } },
      { slug: "estimated_arr", title: "Estimated revenue", type: "select", config: { options: ARR } },
      { slug: "funding_raised", title: "Funding raised", type: "currency", config: { currency: "GBP", display: "symbol" } },
      { slug: "foundation_date", title: "Foundation date", type: "date", config: { enrich: "foundation_date" } },
      { slug: "owner", title: "Owner", type: "user" },
      { slug: "associated_deals", title: "Associated deals", type: "record", multi: true, config: { objects: ["deals"], inverse: "deals.associated_company" } },
      ...COMMS,
    ],
    views: [{ name: "All companies", kind: "table", columns: ["$name", "domains", "categories", "team", "owner", "connection_strength", "last_interaction", "employee_range", "primary_location"], sort: ["$created_at", "desc"] }],
  },
  {
    slug: "people", singular: "Person", plural: "People", icon: "user", color: "teal", enabled: true,
    attributes: [
      { slug: "name", title: "Name", type: "name" },
      { slug: "email_addresses", title: "Email addresses", type: "email", multi: true, unique: true },
      { slug: "company", title: "Company", type: "record", config: { objects: ["companies"], inverse: "companies.team" } },
      { slug: "job_title", title: "Job title", type: "text", config: { enrich: "job_title" } },
      { slug: "phone_numbers", title: "Phone numbers", type: "phone", multi: true },
      { slug: "description", title: "Description", type: "text", config: { enrich: "description" } },
      { slug: "primary_location", title: "Primary location", type: "location", config: { enrich: "primary_location" } },
      ...SOCIAL,
      { slug: "owner", title: "Owner", type: "user" },
      { slug: "associated_deals", title: "Associated deals", type: "record", multi: true, config: { objects: ["deals"], inverse: "deals.associated_people" } },
      ...COMMS,
    ],
    views: [{ name: "All people", kind: "table", columns: ["$name", "email_addresses", "company", "job_title", "connection_strength", "last_interaction", "phone_numbers", "owner"], sort: ["$created_at", "desc"] }],
  },
  {
    slug: "deals", singular: "Deal", plural: "Deals", icon: "target", color: "violet", enabled: true,
    attributes: [
      { slug: "name", title: "Name", type: "text", required: true },
      { slug: "stage", title: "Stage", type: "status", required: true, default: "lead", config: { options: [
        opt("lead", "Lead", "grey", { targetDays: 14, outcome: "open" }), opt("in-progress", "In progress", "blue", { targetDays: 30, outcome: "open" }),
        opt("won", "Won", "green", { celebrate: true, outcome: "won" }), opt("lost", "Lost", "red", { outcome: "lost" }),
      ] } },
      { slug: "owner", title: "Owner", type: "user", required: true, default: { token: "me" } },
      { slug: "value", title: "Value", type: "currency", config: { currency: "GBP", display: "symbol" } },
      { slug: "associated_company", title: "Associated company", type: "record", config: { objects: ["companies"], inverse: "companies.associated_deals" } },
      { slug: "associated_people", title: "Associated people", type: "record", multi: true, config: { objects: ["people"], inverse: "people.associated_deals" } },
      { slug: "close_date", title: "Expected close", type: "date" },
    ],
    views: [
      { name: "Pipeline", kind: "board", groupBy: "stage", columns: ["$name", "value", "associated_company", "owner", "close_date"], timeInStage: true },
      { name: "All deals", kind: "table", columns: ["$name", "stage", "value", "associated_company", "associated_people", "owner", "close_date"], sort: ["$created_at", "desc"] },
    ],
  },
  {
    slug: "users", singular: "User", plural: "Users", icon: "users", color: "orange", enabled: false,
    attributes: [
      { slug: "name", title: "Name", type: "text" },
      { slug: "user_id", title: "User ID", type: "text", required: true, unique: true, description: "The person's ID in your own product." },
      { slug: "primary_email", title: "Primary email", type: "email", unique: true },
      { slug: "person", title: "Person", type: "record", config: { objects: ["people"] } },
      { slug: "workspaces", title: "Workspaces", type: "record", multi: true, config: { objects: ["workspaces"], inverse: "workspaces.users" } },
    ],
    views: [{ name: "All users", kind: "table", columns: ["$name", "user_id", "primary_email", "person", "workspaces"] }],
  },
  {
    slug: "workspaces", singular: "Workspace", plural: "Workspaces", icon: "grid", color: "pink", enabled: false,
    attributes: [
      { slug: "name", title: "Name", type: "text" },
      { slug: "workspace_id", title: "Workspace ID", type: "text", required: true, unique: true, description: "The account's ID in your own product." },
      { slug: "company", title: "Company", type: "record", config: { objects: ["companies"] } },
      { slug: "users", title: "Users", type: "record", multi: true, config: { objects: ["users"], inverse: "users.workspaces" } },
      { slug: "plan", title: "Plan", type: "select", config: { options: [opt("free", "Free", "grey"), opt("trial", "Trial", "yellow"), opt("paid", "Paid", "green")] } },
    ],
    views: [{ name: "All workspaces", kind: "table", columns: ["$name", "workspace_id", "company", "plan", "users"] }],
  },
];

/** A seed view as a ViewConfig, once slugs have ids (demo and tests; crm_start does the same in SQL). */
export function seedViewConfig(v: SeedView, idOf: (slug: string) => string): ViewConfig {
  const col = (s: string) => ({ attr: s.startsWith("$") ? s : idOf(s) });
  return {
    columns: v.columns.map((c) => ({ col: col(c) })),
    filter: null,
    sorts: v.sort ? [{ col: col(v.sort[0]), dir: v.sort[1] }] : [],
    groupBy: v.groupBy ? col(v.groupBy) : null,
    ...(v.timeInStage ? { timeInStage: true } : {}),
  };
}
