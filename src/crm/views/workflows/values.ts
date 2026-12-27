/* KANBO CRM — the values a step can use, named and arranged for people. */
import { createElement } from "react";
import { splitPath, TOKEN_FORMATS, wholeToken, type TokenFormat } from "../../../../supabase/functions/_shared/crm/tokens";
import { pathTo, tokensAt, tokenType, type TokenOption, type WorkflowModel } from "../../../../supabase/functions/_shared/crm/workflow";
import type { AttrType, WorkflowGraph } from "../../../../supabase/functions/_shared/crm/types";
import { AttrIcon } from "../../kit";
import type { PickOption } from "./Picker";
import { questionsOf } from "./questionsOf";

/** A value no run has: setting an attribute to it clears it. ("run." paths pass the server's check and find nothing.) */
export const NOTHING = "{{run.nothing}}";

/** A token as it's kept: its path, how it's written, and what stands in when it's empty. */
export function tokenText(path: string, formats: TokenFormat[] | undefined, fallback: string | null): string {
  const how = (formats ?? []).map((f) => f.name + (f.arg ? `:${f.arg}` : "")), words = (fallback ?? "").replace(/[{}|]/g, "").replace(/"/g, "\u201d");
  // words that would be read as a way to write it are marked as words
  const plain = !how.length && !wholeToken(`{{x|${words}}}`)?.formats && !/^\s*default:/i.test(words);
  return `{{${[path, ...how, ...(words ? [plain ? words : `default:"${words}"`] : [])].join("|")}}}`;
}
const FITS: Partial<Record<TokenOption["kind"], RegExp>> = { date: /^date/, number: /^(number|currency)/, json: /./, boolean: /^$/ };
/** The ways to write a value of this kind. */
export const formatsFor = (kind: TokenOption["kind"] | undefined) => TOKEN_FORMATS.filter((f) => (FITS[kind ?? "json"] ?? /^(upper|lower)/).test(f.value));
export const formatWords = (formats: TokenFormat[] | undefined): string => (formats ?? []).map((f) => { const v = f.name + (f.arg ? `:${f.arg}` : ""); return (TOKEN_FORMATS.find((x) => x.value === v)?.label ?? (f.name === "currency" ? `Money${f.arg ? `, ${f.arg}` : ""}` : f.name === "number" ? `${f.arg || "Any"} decimals` : f.name)).toLowerCase(); }).join(", ");

const isTasks = (g: WorkflowGraph, items: unknown): boolean => { const p = splitPath(wholeToken(items)?.path ?? ""); return p[0] === "steps" && p[2] === "tasks" && p.length === 3 && g.blocks[p[1]]?.type === "find_tasks"; };
/** The tasks a step can change or tick off, nearest first. */
export const taskOptions = (ts: TokenOption[]): PickOption[] => ts.filter((t) => /^steps\.[^.]+\.(task|tasks\.first\.id|item\.id)$/.test(t.token)).map((t) => ({ id: `{{${t.token}}}`, label: / › Task$/.test(t.label) ? t.label.replace(/ › Task$/, "") : t.group ?? "Task", hint: / › Task$/.test(t.label) ? t.group : "The task this step makes", icon: "tasks" as const, tone: "work" as const })).reverse();

/** tokensAt, with records called what they are: "Deal › Name", not "Record › Name". */
export function valuesAt(graph: WorkflowGraph, blockId: string, model: WorkflowModel): TokenOption[] {
  const all = tokensAt(graph, blockId, model);
  // what the person who runs it answers, under the question's own words
  if (graph.trigger.type === "manual") for (const x of questionsOf(graph.trigger.config)) {
    const token = `answers.${x.id}`, label = x.label.trim() || "A question", had = all.find((t) => t.token === token);
    if (had) had.label = label; else all.push({ token, label, group: "Answers", kind: x.type === "number" ? "number" : x.type === "date" ? "date" : x.type === "checkbox" ? "boolean" : x.type === "user" ? "user" : "text" });
  }
  // a found task has parts of its own: the first one's, and the current one's in a loop
  const parts = (root: string, label: string, group: string, at: number) => all.splice(at, 0, ...([["id", "Task", "text"], ["title", "Title", "text"], ["due", "Due date", "date"], ["assignee", "Who has it", "user"]] as const).map(([k, l, kind]): TokenOption => ({ token: `${root}.${k}`, label: `${label} › ${l}`, group, kind })));
  for (const { block, outcome } of pathTo(graph, blockId) ?? []) {
    const root = `steps.${block.id}`, i = all.findIndex((t) => t.token === (block.type === "find_tasks" ? `${root}.tasks` : `${root}.item`));
    if (i < 0) continue;
    if (block.type === "find_tasks") parts(`${root}.tasks.first`, "First task", all[i].group, i + 1);
    else if (block.type === "loop" && outcome === "each" && isTasks(graph, block.config.items)) { all[i].label = "Current task"; parts(`${root}.item`, "Current task", all[i].group, i + 1); }
  }
  const names = new Map<string, { was: string; now: string }>();
  for (const t of all) {
    if (t.label.includes(" › ") || !["record", "records", "entry", "entries"].includes(t.kind)) continue;
    const type = tokenType(graph, `{{${t.token}}}`, model), o = type?.objectId ? model.objects.find((x) => x.id === type.objectId) : undefined;
    if (!o) continue;
    const one = o.singular, small = one.toLowerCase();
    const now = t.kind === "records" ? o.plural : t.kind === "entries" ? `${o.plural} in the list` : /^First /.test(t.label) ? `First ${small}` : /^Current /.test(t.label) ? `Current ${small}` : /^New /.test(t.label) ? `New ${small}` : t.kind === "entry" ? "List entry" : one;
    names.set(t.token, { was: t.label, now });
  }
  return all.map((t) => {
    for (const [root, n] of names) if (t.token === root || t.token.startsWith(`${root}.`)) return { ...t, label: n.now + t.label.slice(n.was.length) };
    return t;
  });
}

const LOOK: Partial<Record<TokenOption["kind"], AttrType>> = { number: "number", boolean: "checkbox", date: "date", user: "user", record: "record", records: "record", entry: "record", entries: "record" };
/** For the list: each record's own values together under its name, then what it's linked to, rather than one long run of paths. */
export function valueOptions(ts: TokenOption[], cur?: string): PickOption[] {
  const groups = new Map<string, PickOption[]>(), now = cur?.replace(/^\{\{\s*|\s*(\|[^{}]*)?\}\}$/g, "");
  for (const t of ts) {
    const parts = t.label.split(" › "), leaf = parts.pop()!, group = parts.length ? `${t.group}: ${parts.join(" › ")}` : t.group;
    groups.set(group, [...(groups.get(group) ?? []), { id: `{{${t.token}}}`, label: leaf, group, keywords: `${t.label} ${t.group}`, lead: createElement(AttrIcon, { type: LOOK[t.kind] ?? "text", size: 16 }), hint: t.kind === "records" || t.kind === "entries" ? "All their names, or choose one with a loop" : undefined, on: t.token === now }]);
  }
  return [...groups.values()].flat();
}
