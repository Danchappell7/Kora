/* How one view shows a number, an amount or a date: the choices in a column's menu, each written out as it will look. It only changes how a value reads. */
import type { Attribute, ColumnFormat, ColumnRef } from "../../../../supabase/functions/_shared/crm/types";
import { sinceOf } from "../../../../supabase/functions/_shared/crm/types";
import { columnAttribute } from "../../../../supabase/functions/_shared/crm/filter";
import { formatValue, withFormat } from "../../../../supabase/functions/_shared/crm/values";
import type { EvalCtx, MenuItem } from "../../contracts";

/** What a column's formats are about; null: it has none (words, people, time in a stage). */
export function formatKind(col: ColumnRef, ctx: EvalCtx): "number" | "currency" | "date" | null {
  if (sinceOf(col.attr)) return null;
  const a = columnAttribute(col, ctx), t = a?.type === "formula" ? a.config.output : a?.type;
  return t === "number" || t === "currency" ? t : t === "date" || t === "timestamp" || t === "interaction" ? "date" : null;
}
/** Nothing left to say is no format at all. */
export const tidyFormat = (f: ColumnFormat | undefined): ColumnFormat | undefined => {
  const kept = Object.entries(f ?? {}).filter(([, v]) => v !== undefined);
  return kept.length ? (Object.fromEntries(kept) as ColumnFormat) : undefined;
};

export function formatMenu(col: ColumnRef, format: ColumnFormat | undefined, ctx: EvalCtx, set: (f: ColumnFormat | undefined) => void): MenuItem[] {
  const kind = formatKind(col, ctx), attr = columnAttribute(col, ctx);
  if (!kind || !attr) return [];
  const now = { ...attr.config, ...format } as ColumnFormat;
  const shown = (f: ColumnFormat, sample: number | string): string => formatValue(withFormat(attr as Attribute, { ...format, ...f }), sample, ctx);
  const put = (f: ColumnFormat) => set(tidyFormat({ ...format, ...f }));
  const plain: MenuItem = { id: "plain", label: "As in settings", checked: !tidyFormat(format), onSelect: () => set(undefined) };
  if (kind === "date") {
    const day = ctx.now.toISOString(), sample = attr.type === "date" || attr.config.output === "date" ? day.slice(0, 10) : day;
    const one = (id: string, f: ColumnFormat, label = shown({ relative: undefined, date: undefined, ...f }, sample)): MenuItem => ({
      id, label, checked: !!format && (f.relative ? !!now.relative : !now.relative && now.date === f.date), onSelect: () => set(f),
    });
    return [plain, { ...one("short", { relative: false, date: "short" }), divider: true }, one("long", { relative: false, date: "long" }), one("iso", { relative: false, date: "iso" }), ...(attr.type === "interaction" ? [] : [one("ago", { relative: true }, "How long ago")])];
  }
  const sample = now.percent && kind === "number" ? 0.1256 : 1234.56;
  const places = ([0, 1, 2] as const).filter((d) => kind === "number" || d !== 1).map((d, i): MenuItem => ({ id: `d${d}`, label: shown({ decimals: d, compact: false }, sample), divider: !i, checked: !now.compact && now.decimals === d, onSelect: () => put({ decimals: d, compact: undefined }) }));
  const short: MenuItem = { id: "compact", label: `Shortened, ${shown({ compact: true, decimals: 1 }, 1_234_567)}`, checked: !!now.compact, // to one place, or £47,500 would say £48k
    onSelect: () => put(now.compact ? { compact: (attr.config as ColumnFormat).compact ? false : undefined, decimals: undefined } : { compact: true, decimals: 1 }) };
  if (kind === "currency") {
    const words = [["symbol", "Symbol"], ["narrow", "Short symbol"], ["code", "Code"], ["name", "Name"]] as const;
    // (the short symbol only where it's another one: US$ and $, but £ is £)
    const other = shown({ display: "narrow" }, 1200) !== shown({ display: "symbol" }, 1200), at = now.display === "narrow" && !other ? "symbol" : now.display ?? "symbol";
    return [plain, ...places, short, ...words.filter(([k]) => k !== "narrow" || other).map(([k, w], i): MenuItem => ({ id: k, label: `${w}, ${shown({ display: k }, 1200)}`, divider: !i, checked: at === k, onSelect: () => put({ display: k }) }))];
  }
  return [plain, ...places, short,
    { id: "percent", label: "As a percentage", divider: true, checked: !!now.percent, onSelect: () => put({ percent: !now.percent }) },
    { id: "grouping", label: "Commas in thousands", checked: now.grouping !== false, onSelect: () => put({ grouping: now.grouping === false }) }];
}
