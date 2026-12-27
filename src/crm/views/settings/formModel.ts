/* What a form asks for: the fields shown at once, in order, and the rest behind "more details". Pure. */
import type { Attribute, Id, RecordForm, Value, Values } from "../../../../supabase/functions/_shared/crm/types";
import { isEmpty } from "../../../../supabase/functions/_shared/crm/values";
import { formFields } from "../record/CreateRecord";
import { isNameAttr } from "../record/pageConfig";

/** The most a form can name (the database keeps no more). */
export const FORM_MOST = 200;
/** Ones a person can fill in: not worked out, not written by AI (a category is theirs to correct). */
export const canAsk = (a: Attribute): boolean => !a.archived && !["formula", "interaction", "strength"].includes(a.type) && !(a.config.ai && a.type !== "select");
/** Always asked for: what a record is called, and what it can't be saved without. */
export const mustAsk = (a: Attribute): boolean => a.required || (!a.listId && isNameAttr(a));

export interface FormPlan { /** at once, in this order */ ask: Attribute[]; /** under "more details" */ rest: Attribute[]; /** not asked for at all */ out: Attribute[] }

/** A saved form over the attributes there are now. New ones wait under "more details"; ones already filled in always show. */
export function planOf(form: RecordForm, attrs: readonly Attribute[], preset: Values = {}): FormPlan {
  const can = attrs.filter(canAsk), byId = new Map(can.map((a) => [a.id, a]));
  const named = form.attrs.flatMap((x) => { const a = byId.get(x.id); return a ? [{ a, hidden: !!x.hidden && !mustAsk(a) && isEmpty((preset[a.id] ?? null) as Value | null) }] : []; });
  const seen = new Set(named.map((x) => x.a.id)), others = can.filter((a) => !seen.has(a.id));
  const now = (a: Attribute) => mustAsk(a) || !isEmpty((preset[a.id] ?? null) as Value | null);
  const ask = named.filter((x) => !x.hidden).map((x) => x.a);
  const late = others.filter(now);
  return { ask: [...late.filter((a) => !a.listId && isNameAttr(a)), ...ask, ...late.filter((a) => a.listId || !isNameAttr(a))], rest: others.filter((a) => !now(a)), out: named.filter((x) => x.hidden).map((x) => x.a) };
}
/** What Kanbo asks when nobody has chosen: an object's few that matter, or everything a list has. */
export function usualPlan(attrs: readonly Attribute[], of: { slug: string } | "list"): FormPlan {
  if (of === "list") return { ask: attrs.filter(canAsk), rest: [], out: [] };
  const { first, rest } = formFields(of.slug, [...attrs], {});
  return { ask: first, rest, out: [] };
}
/** As it's saved: the order of what's asked, then what's left out. What it doesn't name is under "more details". */
export const formOf = (ask: readonly { id: Id }[], out: readonly { id: Id }[]): RecordForm => ({ attrs: [...ask.map((a) => ({ id: a.id })), ...out.map((a) => ({ id: a.id, hidden: true }))].slice(0, FORM_MOST) });
