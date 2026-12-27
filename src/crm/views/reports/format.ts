/* Numbers as reports show them: in full, short ("£12.4k"), and as axis ticks. */
import type { ReportResult } from "../../contracts";

/** The engine's formats, plus the share this lane works out ("Won ÷ closed"). */
export interface CardFormat { type: ReportResult["format"]["type"] | "percent"; currency?: string }

/** The engine gives durations in milliseconds. */
export const DAY_MS = 86_400_000;
const MIN_PER_DAY = 1440;

const trim = (n: number, places: number) => {
  const p = 10 ** places;
  return (Math.round(n * p) / p).toLocaleString("en-GB", { maximumFractionDigits: places });
};

function short(n: number): string {
  const a = Math.abs(n);
  if (a >= 999_500_000) return `${trim(n / 1e9, a >= 1e10 ? 0 : 1)}bn`;
  if (a >= 999_500) return `${trim(n / 1e6, a >= 1e7 ? 0 : 1)}m`;
  if (a >= 9_950) return `${trim(n / 1e3, a >= 1e5 ? 0 : 1)}k`;
  return trim(n, a >= 100 || Number.isInteger(n) ? 0 : 1);
}

function money(n: number, currency: string, compact: boolean): string {
  const sign = n < 0 ? "-" : "";
  const symbol = currencySymbol(currency);
  if (compact) return `${sign}${symbol}${short(Math.abs(n))}`;
  const whole = Number.isInteger(n) || Math.abs(n) >= 1000;
  return `${sign}${symbol}${Math.abs(n).toLocaleString("en-GB", { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 })}`;
}

const symbols = new Map<string, string>();
export function currencySymbol(currency: string): string {
  let s = symbols.get(currency);
  if (s === undefined) {
    try {
      s = new Intl.NumberFormat("en-GB", { style: "currency", currency, currencyDisplay: "narrowSymbol" })
        .formatToParts(0).find((p) => p.type === "currency")?.value ?? currency;
    } catch { s = currency; }
    if (/^[A-Za-z]{2,}$/.test(s)) s += " ";
    symbols.set(currency, s);
  }
  return s;
}

function duration(ms: number, compact: boolean): string {
  const days = ms / DAY_MS;
  const mins = Math.round(Math.abs(days) * MIN_PER_DAY);
  const sign = days < 0 ? "-" : "";
  if (mins < 1) return compact ? "0d" : "0 days";
  if (mins < 60) return `${sign}${mins} min`;
  if (mins < MIN_PER_DAY) { const h = trim(mins / 60, compact ? 0 : 1); return `${sign}${h}${compact ? "h" : h === "1" ? " hour" : " hours"}`; }
  const d = Math.abs(days);
  const n = trim(d, d < 10 ? 1 : 0);
  return `${sign}${n}${compact ? "d" : n === "1" ? " day" : " days"}`;
}

export type FormatMode = "full" | "short";
export function formatNumber(v: number | null | undefined, f: CardFormat, mode: FormatMode = "full"): string {
  if (v == null || !Number.isFinite(v)) return "None";
  switch (f.type) {
    case "currency": return money(v, f.currency || "GBP", mode === "short");
    case "duration": return duration(v, mode === "short");
    case "percent": return `${trim(v, Math.abs(v) < 10 && !Number.isInteger(v) ? 1 : 0)}%`;
    default: return mode === "short" ? short(v) : trim(v, Math.abs(v) >= 1000 ? 0 : 2);
  }
}

/** "+18%", or null when there's nothing to compare with. */
export function change(now: number | null, before: number | null | undefined, f: CardFormat): { text: string; dir: "up" | "down" | "same" } | null {
  if (now == null || before == null) return null;
  if (now === before) return { text: "No change", dir: "same" };
  const dir = now > before ? "up" : "down";
  if (f.type === "percent") return { text: `${now > before ? "+" : "-"}${trim(Math.abs(now - before), 1)} points`, dir };
  if (before === 0) return { text: `${now > 0 ? "+" : "-"}${formatNumber(Math.abs(now), f, "short")}`, dir };
  const pct = ((now - before) / Math.abs(before)) * 100;
  return { text: `${pct > 0 ? "+" : "-"}${trim(Math.abs(pct), Math.abs(pct) < 10 ? 1 : 0)}%`, dir };
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;
