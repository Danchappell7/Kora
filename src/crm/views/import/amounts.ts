/* ============================================================
   KANBO CRM — a column of amounts, looked at whole: which are in another
   currency than the attribute they're for, and what the rest of the column
   says about a number that can be read two ways. The attribute holds one
   currency, so an amount in another is never saved as if it were in that.
   ============================================================ */
import type { Attribute, Value } from "../../../../supabase/functions/_shared/crm/types";
import { formatValue } from "../../../../supabase/functions/_shared/crm/values";
import { clean, type FileTable } from "./engine";
import { readHeaders, sampleOf } from "./guess";
import { currencyIn, isNothing, readNumber } from "./read";

export interface Money {
  /** what the attribute is in */ own: string;
  /** the ones in something else, the most common first: how many rows, and one of them as it's written */ other: { code: string; n: number; eg: string }[];
  /** the column that says the currency, for cells that don't */ beside?: number;
  /** its values are ranges ("£1M-£10M"), which go by their numbers */ ranges?: boolean;
  /** what someone says the amounts without a sign are in */ bare?: string;
  /** how many don't say, so they're taken for the attribute's own */ unsaid?: number;
}

/** A value as it will be saved: pence and all, where the attribute shows whole pounds. */
export function exactly(attr: Attribute, v: Value | null, ctx: Parameters<typeof formatValue>[2]): string {
  if (typeof v !== "number" || (attr.type !== "currency" && attr.type !== "number")) return formatValue(attr, v, ctx);
  const n = attr.config.percent ? Number((v * 100).toPrecision(12)) : v, places = Math.min(6, (/\.(\d+)$/.exec(String(n))?.[1] ?? "").length), less = attr.config.decimals ?? 0;
  if (places <= less) return formatValue(attr, v, ctx);
  const decimals = Math.max(less, attr.type === "currency" && places ? 2 : 0, places) as 0;
  return formatValue({ ...attr, config: { ...attr.config, decimals } }, v, ctx);
}

/** What a cell says. The currency goes after the number when a column of its own has it, and it isn't the attribute's: "25000 USD". */
export function amountText(cells: readonly string[], col: number, money?: Pick<Money, "own" | "beside" | "bare">): string {
  const t = clean(cells[col]);
  if (!t || !money || (money.beside === undefined && !money.bare) || currencyIn(t)) return t;
  const said = money.beside === undefined ? "" : clean(cells[money.beside]).toUpperCase(), code = said && !isNothing(said) ? said : money.bare;
  return code && code !== money.own ? `${t} ${code}` : t;
}

const tallies = new WeakMap<object, Map<string, ReadonlyMap<string, number>>>();
/** Everything a column says and how many rows say it. Worked out once for a file: the choices beside it change far more often. */
export function tallyOf(table: Pick<FileTable, "rows">, col: number, money?: Pick<Money, "own" | "beside" | "bare">): ReadonlyMap<string, number> {
  const all = tallies.get(table.rows) ?? new Map<string, ReadonlyMap<string, number>>(), key = money?.beside === undefined && !money?.bare ? `${col}` : `${col}/${money.beside ?? ""}/${money.own}/${money.bare ?? ""}`, had = all.get(key);
  if (had) return had;
  const out = new Map<string, number>();
  for (const r of table.rows) { const t = amountText(r, col, money); if (t && !isNothing(t)) out.set(t, (out.get(t) ?? 0) + 1); }
  tallies.set(table.rows, all.set(key, out));
  return out;
}

/** The same without the counts: how a column writes its days and shares may only show thousands of rows down. */
export const allIn = (table: Pick<FileTable, "rows">, col: number): string[] => [...tallyOf(table, col).keys()];

/** The currency most of a column's amounts are in, from their own signs or the column that says it. */
export function mostlyIn(table: FileTable, col: number): string | null {
  const most = (c: number) => { const n = new Map<string, number>(); for (const [t, k] of tallyOf(table, c)) { const code = currencyIn(t); if (code) n.set(code, (n.get(code) ?? 0) + k); } return [...n].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null; };
  const beside = besideOf(table, col);
  return most(col) ?? (beside === undefined ? null : most(beside));
}

const CODE = /^[a-z]{3}$/i;
/** The column that says which currency this one is in: "Currency", "Deal value > Currency code". */
export function besideOf(table: FileTable, col: number): number | undefined {
  const heads = readHeaders(table.headers), mine = heads[col];
  const says = heads.flatMap((x, i) => { if (i === col || !/\bcurrency\b/.test(x.h)) return []; const some = sampleOf(table, i, 50); return some.length && some.every((v) => CODE.test(v)) ? [i] : []; });
  return says.find((i) => (heads[i].of ?? heads[i].h).startsWith(mine.h)) ?? says.find((i) => i > col) ?? says[says.length - 1];
}
export function moneyOf(table: FileTable, col: number, own: string, reads: (t: string) => boolean = (t) => readNumber(t) !== null, bare?: string): Money {
  const beside = besideOf(table, col), money: Money = { own, other: [], ...withBeside(beside), ...(bare && bare !== own ? { bare } : {}) }, by = new Map<string, { code: string; n: number; eg: string }>();
  let unsaid = 0;
  for (const [t, n] of tallyOf(table, col, money)) {
    const code = currencyIn(t, own);
    if (!code && beside === undefined && reads(t) && readNumber(t) !== 0) unsaid += n;
    if (!code || code === own || !reads(t)) continue;
    const had = by.get(code);
    if (had) had.n += n; else by.set(code, { code, n, eg: t });
  }
  money.other = [...by.values()].sort((a, b) => b.n - a.n);
  return unsaid ? { ...money, unsaid } : money;
}
const withBeside = (beside: number | undefined) => (beside === undefined ? {} : { beside });
