/* ============================================================
   KANBO CRM: a change that a rule won't let through as it is ("When
   Stage is Lost, Lost reason must be filled in"). This asks what the
   database will ask (crm_enforce), before the change is sent, so that a
   small form (RuleAsk.tsx) can ask for exactly what's missing and save
   it together with the change.
   ============================================================ */
import { useCallback } from "react";
import type { Attribute, CrmRecord, Id, Row, Rule, Value, Values } from "../../../../supabase/functions/_shared/crm/types";
import { findOption, isEmpty } from "../../../../supabase/functions/_shared/crm/values";
import type { Crm, EvalCtx } from "../../contracts";
import { useCrm } from "../../data/store";
import { mayBringBack, newAddresses } from "../../kit/addBack";
import { useOverlays } from "../../shell/overlays";
import { breaks, canAskFor } from "../settings/rulesModel";
import { plural } from "./useCollection";

/** What's to be saved on one record (its own attributes only: rules don't look at a list's). */
export interface Change { row: Row; values: Values }
/** A detail that has to be filled in (or cleared) first. */
export interface Need { attr: Attribute; must: Rule["must"]; /** "one of": the ones it may be */ options: Id[] | null; /** what the rules are called */ why: string[]; /** the records it's for */ ids: Id[] }

/** (a box that isn't ticked says no, which is an answer) */
export const answerTo = (n: Need, answers: Values): Value | null => (n.must === "empty" ? null : answers[n.attr.id] ?? (n.attr.type === "checkbox" ? false : null));
const settled = (n: Need, answers: Values): boolean => {
  const v = answerTo(n, answers);
  return n.must === "empty" || (!isEmpty(v) && (!n.options || (Array.isArray(v) ? v : [String(v)]).every((x) => n.options!.includes(String(x)))));
};

/** What these changes still need, in the order to ask for it. An answer can set off another rule, so it's worked out with the ones there are.
 *  Nothing to ask when they'd be saved as they are, or when no form can help (the rule is about the very thing that's being changed, or about
 *  something nobody fills in): then the database says no, in its own words. */
export function needed(changes: Change[], crm: Pick<Crm, "rules" | "attr">, ctx: EvalCtx, answers: Values = {}): Need[] {
  const needs = new Map<Id, Need>();
  const rules = crm.rules.filter((r) => r.enabled);
  if (!rules.length) return [];
  // each time round can only add an attribute, so this ends
  for (let more = true; more;) {
    more = false;
    for (const { row, values } of changes) {
      const { record } = row, own = [...needs.values()].filter((n) => n.ids.includes(record.id));
      const will: Row = { record: { ...record, values: { ...record.values, ...values, ...Object.fromEntries(own.map((n) => [n.attr.id, answerTo(n, answers)])) } }, entry: null };
      for (const rule of rules) {
        if (rule.objectId !== record.objectId || !breaks(will, rule, ctx)) continue;
        // broken before too, and not by anything that's being touched: let it be, as the database does
        if (!(rule.attributeId in values) && !own.some((n) => n.attr.id === rule.attributeId) && breaks({ record, entry: null }, rule, ctx)) continue;
        const attr = crm.attr(rule.attributeId), had = needs.get(rule.attributeId);
        if (!attr || (ctx.attrs.get(attr.id) ?? attr).archived) continue;       // (the database lets these go; links to what's switched off count as archived there)
        if (rule.attributeId in values || !canAskFor(attr)) return [];
        const options = rule.must === "one_of" ? rule.values.filter((v) => { const o = findOption(attr, v); return !!o && !o.archived; }) : null;
        if ((options && !options.length) || (had && (had.must === "empty") !== (rule.must === "empty"))) return [];     // nobody could do both
        if (!had) { needs.set(attr.id, { attr, must: rule.must, options, why: rule.name.trim() ? [rule.name.trim()] : [], ids: [record.id] }); more = true; continue; }
        if (!had.ids.includes(record.id)) { had.ids.push(record.id); more = true; }
        if (options && had.options?.join() !== options.join()) {
          const both = had.options ? had.options.filter((o) => options.includes(o)) : options;
          if (!both.length) return [];
          if (both.length !== had.options?.length) { had.options = both; had.must = "one_of"; more = true; }
        }
        if (rule.name.trim() && !had.why.includes(rule.name.trim())) had.why.push(rule.name.trim());
      }
    }
  }
  return [...needs.values()];
}
/** Which of them still have no answer. */
export const unanswered = (needs: Need[], answers: Values): Need[] => needs.filter((n) => !settled(n, answers));
/** The changes with their answers in, ready to save: each record gets only what it needs. */
export const completed = (changes: Change[], needs: Need[], answers: Values): { id: Id; values: Values }[] => changes.map(({ row, values }) => ({
  id: row.record.id, values: { ...values, ...Object.fromEntries(needs.filter((n) => n.ids.includes(row.record.id)).map((n) => [n.attr.id, answerTo(n, answers)])) },
}));

/** "Move Portfolio site to Lost" · "Change Value on Portfolio site" · "Change 5 deals": what the form is about */
export function askTitle(crm: Crm, changes: Change[], attr?: Attribute, value?: Value | null): string {
  const [first] = changes, object = crm.object(first.row.record.objectId);
  const what = changes.length === 1 ? first.row.record.name || "it" : object ? plural(changes.length, object) : `${changes.length} records`;
  const stage = attr?.type === "status" && typeof value === "string" ? findOption(attr, value)?.title : undefined;
  return stage ? `Move ${what} to ${stage}` : attr && changes.length === 1 ? `Change ${attr.title} on ${what}` : `Change ${what}`;
}

/** A new record a rule would refuse as it stands ("When Stage is Lost…", added straight into Lost): it needs the whole form, which shows what's missing. */
export function refusesNew(crm: Crm, objectId: Id, values: Values, name: string): boolean {
  const start: Values = {};
  for (const a of crm.attrsOf({ objectId })) {
    const d = a.defaultValue;
    if (d != null) start[a.id] = typeof d === "object" && !Array.isArray(d) && "token" in d ? (d.token !== "me" ? new Date().toLocaleDateString("en-CA") : a.multi ? [crm.me.id] : crm.me.id) : d as Value;
  }
  const row = { record: { id: "", objectId, name, values: { ...start, ...values } } as CrmRecord, entry: null }, ctx = crm.evalCtx();
  return crm.rules.some((r) => r.enabled && r.objectId === objectId && !crm.attr(r.attributeId)?.archived && breaks(row, r, ctx));
}

/** Save these as one change; when a rule needs more first, a form asks for that and saves it all together.
 *  True once it's saved, false when they thought better of it or it was refused (the store has said why). */
export function useSaveAsking(): (label: string, objectId: Id, changes: Change[], title: string) => Promise<boolean> {
  const crm = useCrm(), overlays = useOverlays();
  return useCallback(async (label, objectId, changes, title) => {
    const put = async (rows: { id: Id; values: Values }[]) => (await crm.act.asOne(label, { records: [{ objectId, rows }] }).saved) === "all";
    if (!needed(changes, crm, crm.evalCtx()).length) return put(changes.map(({ row, values }) => ({ id: row.record.id, values })));
    // (a moment later: the picker they chose in has given the keyboard back by then, and so will the form)
    return new Promise<boolean>((done) => { window.setTimeout(() => overlays.askDetails({ title, changes, onSave: async (rows) => { const saved = await put(rows); if (saved) done(true); return saved; }, onCancel: () => done(false) }), 0); });
  }, [crm, overlays]);
}
/** One value on one record, as act.setValue saves it (a refusal is thrown); asking first, when a rule needs more or it's the address of somebody who was forgotten. */
export function useSetValue(): (row: Row, attributeId: Id, value: Value | null) => Promise<boolean> {
  const crm = useCrm(), save = useSaveAsking();
  return useCallback(async (row, attributeId, value) => {
    const attr = crm.attr(attributeId), changes: Change[] = [{ row, values: { [attributeId]: value } }];
    const typed = attr?.type === "email" && !attr.listId && value ? newAddresses(crm, [{ objectId: row.record.objectId, was: row.record.values, values: { [attributeId]: value } }]) : [];
    if (typed.length && !(await mayBringBack(crm, typed))) return false;
    if (attr && !attr.listId && needed(changes, crm, crm.evalCtx()).length) return save(attr.title, row.record.objectId, changes, askTitle(crm, changes, attr, value));
    await crm.act.setValue(row, attributeId, value);
    return true;
  }, [crm, save]);
}
