/* ============================================================
   KANBO CRM: from what a business card says (lib/cardText.ts) to the
   form for a new person. What a field won't take, or there's no field
   for, goes with what was left over. Nothing is saved here.
   ============================================================ */
import type { Attribute, CrmRecord, Value, Values } from "../../../../supabase/functions/_shared/crm/types";
import { domainOf, workDomain } from "../../../../supabase/functions/_shared/crm/sync";
import { countryName, formatPhone, normalizeValue, parseLocation } from "../../../../supabase/functions/_shared/crm/values";
import { homeOf, plainFirm, type Card } from "../../../lib/cardText";
import type { Crm } from "../../contracts";
import { closeName } from "./duplicates";

export interface FromCard { values: Values; /** as printed, for the person to place */ left: string[]; /** where a number among them may be, the likeliest first */ likely: string[]; /** somebody with this very address is here already */ same: CrmRecord | null }

const strings = (v: Value | null | undefined): string[] => (Array.isArray(v) ? v : typeof v === "string" && v ? [v] : []) as string[];

/** This long for the CRM to say who's in it already. A signal that hangs doesn't hold up what has been read: the form looks for the same itself once it's open. */
const PATIENCE = 3000;
const soon = (found: Promise<CrmRecord[]>): Promise<CrmRecord[]> => new Promise((done) => { const t = setTimeout(done, PATIENCE, []); found.then((r) => done(r), () => done([])).finally(() => clearTimeout(t)); });

/** People is there, and theirs to add to. */
export const mayScan = (crm: Pick<Crm, "objects" | "level">): boolean => crm.objects.some((o) => o.slug === "people" && o.enabled && crm.level({ objectId: o.id }) >= 2);

export async function fromCard(crm: Crm, card: Card): Promise<FromCard> {
  const people = crm.object("people")!, attrs = crm.attrsOf({ objectId: people.id }).filter((a) => !a.archived), ctx = crm.evalCtx();
  const of = (slug: string) => attrs.find((a) => a.slug === slug), values: Values = {}, left: string[] = [];
  const put = (a: Attribute | undefined, raw: unknown, printed: string) => {
    if (!printed) return;
    const n = a ? normalizeValue(a, raw, ctx) : null;
    if (a && n?.ok && n.value !== null) values[a.id] = n.value; else left.push(printed);
  };
  const mail = of("email_addresses"), numbers = of("phone_numbers"), place = of("primary_location");
  put(attrs.find((a) => a.type === "name") ?? of("name"), card.name, card.name);
  put(of("job_title"), card.job, card.job);
  put(mail, mail?.multi ? [card.email] : card.email, card.email);
  put(numbers, numbers?.multi ? card.phones : card.phones[0], card.phones.map(formatPhone).join(", "));
  if (numbers && !numbers.multi) left.push(...card.phones.slice(1).map(formatPhone));
  if (card.address) {
    // its country isn't always printed, and tells which part is the postcode. Without one the parts would be guesses ("TN" is Tennessee, and Trento): it stays one line, as printed
    const as = card.country, known = as ? [card.address, `${card.address}, ${countryName(as)}`].map(parseLocation).find((l) => l?.country === as) : null;
    if (place?.type === "location") values[place.id] = known ?? { line1: card.address }; else left.push(card.address);
  }

  const find = (q: string, slug: string): Promise<CrmRecord[]> => { const o = crm.object(slug); return o?.enabled ? soon(crm.backend.search(q, { objectIds: [o.id], limit: 20 })) : Promise.resolve([]); };
  const home = workDomain(card.email) ?? (card.website ? homeOf(card.website) : null), firms = crm.object("companies"), sites = firms && crm.attrsOf({ objectId: firms.id }).find((a) => a.slug === "domains"), company = of("company");
  const [known, bySite, byName] = await Promise.all([
    card.email && mail ? find(card.email, "people") : [], home && sites && company ? find(home, "companies") : [], card.company && company ? find(plainFirm(card.company), "companies") : [],
  ]);
  const same = known.find((r) => strings(r.values[mail!.id]).some((e) => e.toLowerCase() === card.email)) ?? null;
  const theirs = bySite.find((r) => strings(r.values[sites!.id]).some((d) => homeOf(d) === home)), called = byName.filter((r) => closeName(r.name, card.company) === "same");
  const firm = theirs ?? (called.length === 1 ? called[0] : null);
  // (a company that isn't here yet can't be in the form: it would have to be saved first. Its name is there to copy, and the form says when one comes by itself)
  if (firm && company) values[company.id] = [firm.id];
  // (found by its address on the web, and called something else here: a group, a franchise, a shared office. They see both)
  if (card.company && !(firm && company && closeName(firm.name, card.company))) left.unshift(card.company);
  // (its website isn't news when that's how the company was found, or when their address has it)
  if (card.website && !(theirs && homeOf(card.website) === home) && homeOf(card.website) !== (card.email ? homeOf(domainOf(card.email)) : "")) left.push(card.website);
  return { values, left: [...new Set([...left, ...card.rest])], likely: card.likely, same };
}
