/* Rules in words, and which records break one. The database decides on saving (crm_rule_broken); this says the same beforehand. */
import type { Attribute, Condition, FilterGroup, Row, Rule } from "../../../../supabase/functions/_shared/crm/types";
import { columnInfo, countConditions, describeFilter, matches, type ColumnInfo, type EvalCtx } from "../../../../supabase/functions/_shared/crm/filter";
import { findOption, isEmpty } from "../../../../supabase/functions/_shared/crm/values";
import { isDerived } from "./attributeModel";

type Draft = Pick<Rule, "when" | "attributeId" | "must" | "values">;

/** Attributes a rule can ask for: ones people fill in. */
export const canAskFor = (a: Attribute): boolean => !a.archived && !isDerived(a);
/** "One of these" needs a list to choose from. */
export const hasChoices = (a: Attribute | undefined): boolean => a?.type === "select" || a?.type === "status";

export const isGroup = (x: Condition | FilterGroup): x is FilterGroup => "items" in x;
/** What the database can look at while it saves a record (crm_match): the name, and what's filled in on the record itself. */
export const ruleCanRead = (info: ColumnInfo): boolean => (info.attr ? !info.attr.listId && !["formula", "interaction", "strength"].includes(info.attr.type) : info.title === "Name" && !info.readOnly);
/** Why a saved condition never comes true, or null when it can. */
export function whyNever(c: Condition, ctx: EvalCtx): string | null {
  const info = columnInfo(c.col, ctx);
  if (!info || info.attr?.archived) return "What this checked has been deleted or archived, so it's never true. Remove it.";
  const why = c.col.via?.length ? "Rules look at the record itself, not at ones it's linked to"
    : info.attr?.type === "formula" ? "Formulas are worked out after a record is saved"
    : info.attr?.type === "interaction" || info.attr?.type === "strength" ? "Email and meetings aren't part of what's being saved"
    : c.col.attr !== "$name" && !info.attr ? `${info.title} isn't something a rule can check`
    : c.op === "was" ? "Rules see what a record is now, not what it was before" : null;
  return why && `${why}, so this is never true. Remove it, or check something else.`;
}
/** Every condition in it that can never be true. */
export const neverTrue = (f: FilterGroup | null, ctx: EvalCtx): Condition[] => (f?.items ?? []).flatMap((x) => (isGroup(x) ? neverTrue(x, ctx) : whyNever(x, ctx) ? [x] : []));
/** The rule can't fire as it stands: with "and", one impossible condition is enough; with "or", all of them have to be. */
export function neverFires(f: FilterGroup | null, ctx: EvalCtx): boolean {
  if (!f || !countConditions(f, ctx)) return false;
  const dead = f.items.map((x) => (isGroup(x) ? neverFires(x, ctx) : !!whyNever(x, ctx)));
  return f.join === "or" ? dead.every(Boolean) : dead.some(Boolean);
}

export function ruleSentence(r: Draft, ctx: EvalCtx): string {
  const a = ctx.attrs.get(r.attributeId);
  const title = a?.title ?? "a deleted attribute";
  const values = r.values.map((v) => (a && findOption(a, v)?.title) || "a deleted option");
  const must = r.must === "filled" ? `${title} must be filled in` : r.must === "empty" ? `${title} must be empty`
    : `${title} must be ${values.length < 2 ? values[0] ?? "…" : `${values.slice(0, -1).join(", ")} or ${values[values.length - 1]}`}`;
  const when = describeFilter(r.when, ctx);
  return when ? `When ${when}, ${must}.` : `${must}, always.`;
}

export function breaks(row: Row, r: Draft, ctx: EvalCtx): boolean {
  if (neverFires(r.when, ctx)) return false;
  if (!matches(row, r.when, ctx)) return false;
  const v = row.record.values[r.attributeId];
  if (r.must === "filled") return isEmpty(v ?? null);
  if (r.must === "empty") return !isEmpty(v ?? null) && v !== false;
  const has = Array.isArray(v) ? v : v === null || v === undefined ? [] : [String(v)];
  return !has.length || has.some((x) => !r.values.includes(String(x)));
}
