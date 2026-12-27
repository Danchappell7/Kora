/* ============================================================
   KANBO CRM tables: many cells changed at once, as one save. Pure.
   Paste, fill, clear and "edit an attribute" all come through here:
   each gives cells and what goes in them, and gets back the patches
   and the cells that couldn't take it (undoing them is the store's:
   act.asOne).
   ============================================================ */
import type { Attribute, FilterGroup, Id, Row, Value, Values } from "../../../../supabase/functions/_shared/crm/types";
import { newUuid, type EntryPatch, type RecordPatch } from "../../data/backend";

export interface Edit { row: Row; attr: Attribute; next: { ok: true; value: Value | null } | { ok: false; error: string }; /** what was typed or pasted, for the report */ text?: string }
export interface EditFailure { row: Row; attr: Attribute; text: string; error: string }
export interface EditPlan {
  records: RecordPatch[]; entries: EntryPatch[];

  /** cells that change */ changed: number;
  failed: EditFailure[];
  /** did a record arrive somewhere worth confetti? */ celebrate: boolean;
}

export const isListAttr = (a: Attribute): boolean => a.listId != null;
/** One id for each thing typed into a new row or card, kept until it's in: adding it again after a lost answer is the same record, not a second one. */
export class Tickets {
  private ids = new Map<string, Id>();
  for(where: string | undefined, text: string): { id: Id; done(): void } {
    const key = JSON.stringify([where ?? null, text]), id = this.ids.get(key) ?? newUuid();
    this.ids.set(key, id);
    return { id, done: () => { this.ids.delete(key); } };
  }
}
/** What a row holds under an attribute, its own or its list entry's. */
export function stored(row: Row, attr: Attribute): Value | null {
  const v = (isListAttr(attr) ? row.entry?.values : row.record.values)?.[attr.id];
  return v ?? null;
}
export function sameValue(a: Value | null | undefined, b: Value | null | undefined): boolean {
  if (a === b || (a == null && b == null)) return true;
  if (a == null || b == null) return false;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => x === b[i]);
  if (typeof a === "object" && typeof b === "object") {
    const x = a as Record<string, unknown>, y = b as Record<string, unknown>;
    return [...new Set([...Object.keys(x), ...Object.keys(y)])].every((k) => (x[k] ?? null) === (y[k] ?? null));
  }
  return false;
}
/** Has this change just put a record in a celebrated stage? */
export function celebrates(attr: Attribute, from: Value | null | undefined, to: Value | null | undefined): boolean {
  return attr.type === "status" && typeof to === "string" && to !== from && !!attr.config.options?.find((o) => o.id === to)?.celebrate;
}

export function planEdits(edits: Edit[]): EditPlan {
  const recs = new Map<Id, Values>(), ents = new Map<Id, Values>();
  const failed: EditFailure[] = [], touched = new Set<string>();
  let celebrate = false;
  for (const e of edits) {
    const fail = (error: string) => failed.push({ row: e.row, attr: e.attr, text: e.text ?? "", error });
    if (!e.next.ok) { fail(e.next.error); continue; }
    const value = e.next.value, old = stored(e.row, e.attr);
    const list = isListAttr(e.attr), id = list ? e.row.entry?.id : e.row.record.id;
    if (!id) continue;
    const map = list ? ents : recs, slot = map.get(id);
    // the same cell twice in one go (a record in two groups): the last one wins, unless it's what's already there
    if (sameValue(old, value)) { if (slot && e.attr.id in slot) { delete slot[e.attr.id]; touched.delete(`${id}:${e.attr.id}`); } continue; }
    if (e.attr.required && value == null) { fail(`${e.attr.title} can't be empty`); continue; }
    const s = slot ?? {};
    if (!slot) map.set(id, s);
    s[e.attr.id] = value;
    touched.add(`${id}:${e.attr.id}`);
    if (celebrates(e.attr, old, value)) celebrate = true;
  }
  const out = (m: typeof recs) => [...m].filter(([, values]) => Object.keys(values).length).map(([id, values]) => ({ id, values }));
  return { records: out(recs), entries: out(ents), changed: touched.size, failed, celebrate };
}

export const cells = (n: number): string => `${n.toLocaleString("en-GB")} ${n === 1 ? "cell" : "cells"}`;

/** "Pasted 12 cells. 3 couldn't be read: Value on Acme (“lots”) and 2 more." */
export function reportText(verb: string, plan: Pick<EditPlan, "changed" | "failed">, left: { rows?: number; cols?: number; readOnly?: number } = {}): string {
  const parts: string[] = [];
  parts.push(plan.changed ? `${verb} ${cells(plan.changed)}.` : plan.failed.length || left.readOnly ? "Nothing changed." : "Nothing changed: those cells already said that.");
  if (plan.failed.length) {
    const f = plan.failed[0], more = plan.failed.length - 1;
    const where = `${f.attr.title} on ${f.row.record.name || "an unnamed record"}${f.text ? ` (“${f.text.length > 24 ? `${f.text.slice(0, 23)}…` : f.text}”)` : ""}`;
    parts.push(`${plan.failed.length === 1 ? "1 cell couldn't take it" : `${plan.failed.length} cells couldn't take it`}: ${where}${more ? ` and ${more} more` : ""}.`);
  }
  if (left.readOnly) parts.push(`${cells(left.readOnly)} can't be edited here.`);
  if (left.rows) parts.push(`${left.rows} ${left.rows === 1 ? "row" : "rows"} didn't fit below the last one.`);
  if (left.cols) parts.push(`${left.cols} ${left.cols === 1 ? "column" : "columns"} didn't fit on the right.`);
  return parts.join(" ");
}

/** "Edit an attribute" on many rows: set, add to or take from what each one has. */
export type BulkMode = "set" | "add" | "remove";
export function bulkValue(mode: BulkMode, multi: boolean, old: Value | null, value: Value | null): Value | null {
  if (mode === "set" || !multi) return value;
  const a = Array.isArray(old) ? old : [], b = Array.isArray(value) ? value : value == null ? [] : [String(value)];
  const next = mode === "add" ? [...a, ...b.filter((x) => !a.includes(x))] : a.filter((x) => !b.includes(x));
  return next.length ? next : null;
}

/* ---------------- a new row inside a filtered or grouped view ---------------- */
/** The values a new row needs to belong here: the filter's plain "is" conditions, when they all apply. */
export function prefillFrom(filter: FilterGroup | null, me: string | null, attrs: ReadonlyMap<string, Attribute>): { attr: Attribute; value: Value }[] {
  if (!filter || filter.join === "or" && filter.items.length > 1) return [];
  const out: { attr: Attribute; value: Value }[] = [];
  for (const it of filter.items) {
    if ("join" in it) { out.push(...prefillFrom(it, me, attrs)); continue; }
    if (it.col.via?.length || (it.op !== "is" && it.op !== "any_of" && it.op !== "all_of")) continue;
    const attr = attrs.get(it.col.attr);
    if (!attr || attr.type === "formula" || attr.type === "interaction" || attr.type === "strength" || attr.config.ai) continue;
    let v = Array.isArray(it.value) ? (it.op === "all_of" ? it.value : it.value.slice(0, 1)) : it.value;
    if (v == null || v === "" || (Array.isArray(v) && !v.length)) continue;
    const swap = (x: unknown) => (x === "$me" ? me : x);
    v = Array.isArray(v) ? v.map(swap).filter((x) => x != null) : swap(v);
    if (v == null) continue;
    const many = attr.multi || attr.type === "record";
    out.push({ attr, value: (many ? (Array.isArray(v) ? v : [v]) : Array.isArray(v) ? v[0] : v) as Value });
  }
  return out;
}
