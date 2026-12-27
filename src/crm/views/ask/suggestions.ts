/* Questions worth asking, from the objects, stages and lists this workspace really has. */
import type { AskContext } from "../../../../supabase/functions/_shared/crm/types";
import type { Crm } from "../../contracts";
import { recordsIn, type About } from "./context";

/** Beside a page, the questions are about what's on it. */
export function suggestionsAbout(crm: Crm, about: About, context: AskContext): string[] {
  const low = (s: string) => s.toLowerCase(), name = about.name ?? about.label;
  if (about.kind === "report") return [`What does “${name}” tell us?`, `What changed in “${name}” since last month?`, `Which records make the biggest difference to “${name}”?`];
  if (about.kind === "meeting") return ["What should I know before this meeting?", "What did we agree last time?", "Write a follow-up email for this meeting"];
  if (about.kind === "records") return [`Compare these ${context.recordIds!.length} records`, "Which of these needs attention first?", "Who have we not spoken to in a month?", "Add a task to follow up with each of them"];
  if (about.kind === "record") {
    const slug = crm.object(crm.peek(recordsIn(context)[0])?.objectId ?? "")?.slug;
    return [`What’s the latest with ${name}?`, ...(slug === "deals" ? ["What’s stopping this deal from closing?"] : slug === "companies" ? [`Who do we know at ${name}?`] : slug === "people" ? [`What has ${name} asked us for?`] : []), `What should I do next with ${name}?`, slug === "companies" || slug === "people" ? `Write a short follow-up email to ${name}` : `Add a task to follow up on ${name}`];
  }
  const objectId = context.objectId ?? crm.list(context.listId ?? "")?.objectId, status = crm.attrsOf(context.listId ? { listId: context.listId } : { objectId: objectId ?? "" }).find((a) => a.type === "status");
  return [`Give me a quick summary of ${about.kind === "list" ? name : `our ${low(name)}`}`, ...(status ? [`How many are at each ${low(status.title)}?`] : ["Which were added this month?"]), "Which of these haven’t we spoken to in a month?", "What changed here this week?"];
}

export function suggestions(crm: Crm): string[] {
  const out: string[] = [];
  const on = crm.objects.filter((o) => o.enabled);
  const low = (s: string) => s.toLowerCase();
  for (const o of on) {
    const attrs = crm.attrsOf({ objectId: o.id });
    const status = attrs.find((a) => a.type === "status"), money = attrs.find((a) => a.type === "currency"), date = attrs.find((a) => a.type === "date" && /clos|due|renew/i.test(a.title));
    if (!status) continue;
    const stages = (status.config.options ?? []).filter((x) => !x.archived);
    const open = stages.filter((x) => (x.outcome ?? "open") === "open");
    out.push(money ? `What are our biggest open ${low(o.plural)}?` : `Which ${low(o.plural)} are still open?`);
    if (open.length > 1) out.push(`Which ${low(o.plural)} have been in “${open[open.length - 1].title}” the longest?`);
    if (date) out.push(`Which ${low(o.plural)} should close this month?`);
    if (stages.some((x) => x.outcome === "won")) out.push(`How many ${low(o.plural)} did we win this quarter, and what were they worth?`);
  }
  const companies = on.find((o) => o.slug === "companies"), people = on.find((o) => o.slug === "people");
  if (companies) out.push(`Which ${low(companies.plural)} haven't we spoken to in a month?`);
  if (people) out.push("Who do I need to follow up with this week?");
  const list = crm.lists.find((l) => !l.archived);
  if (list) out.push(`Give me a quick summary of ${list.name}`);
  if (!out.length && on[0]) out.push(`How many ${low(on[0].plural)} were added this month?`);
  // one of each kind first, so six fit on a screen without three about the same thing
  const first = [out[0], out.find((s) => s.includes("haven't we")), out.find((s) => s.includes("follow up")), ...out].filter((s): s is string => !!s);
  return [...new Set(first)].slice(0, 6);
}
