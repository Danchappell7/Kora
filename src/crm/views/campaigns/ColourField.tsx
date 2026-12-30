/* ============================================================
   KANBO CRM — Campaigns: choosing a colour. The brand's own come first, then
   a few that go with anything, then any at all. Where words would be hard to
   read it says so, and puts it right in one press. What goes into an email is
   always #rrggbb: mail apps know nothing newer.
   ============================================================ */
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Theme } from "../../../../supabase/functions/_shared/campaigns/types";
import { contrast, oklchToRgb, parseColor, rgbToOklch, type RGBA } from "../../../lib/contrast";
import { Icon } from "../../../components/primitives";
import { Pop } from "../../kit";
import { rove } from "./blocks";
import "./designer.css";

/* ------------------------------------------------------------ sums */

const two = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, "0");
const hexOf = (c: RGBA): string => `#${two(c.r)}${two(c.g)}${two(c.b)}`;
/** "2F5BD3", "#abc", "rgb(1, 2, 3)" or a design tool's "#2F5BD3FF" as #rrggbb. Null: not a colour (yet). */
export function toHex(s: string): string | null {
  const t = s.trim().replace(/^#?([0-9a-f]{6})[0-9a-f]{2}$/i, "$1"), c = parseColor(/^[0-9a-f]{3}(?:[0-9a-f]{3})?$/i.test(t) ? `#${t}` : t);
  return c ? hexOf(c) : null;
}
/** Some of one colour over another: mixed(accent, paper, .1) is a light tint of the accent. */
export function mixed(a: string, b: string, share: number): string {
  const x = parseColor(a), y = parseColor(b), at = (m: number, n: number) => m * share + n * (1 - share);
  return x && y ? hexOf({ r: at(x.r, y.r), g: at(x.g, y.g), b: at(x.b, y.b), a: 1 }) : b;
}
/** How far apart two colours are, 1 to 21. Words need 4.5, and big headings 3. */
export function apart(a: string, b: string): number { const x = parseColor(a), y = parseColor(b); return x && y ? contrast(x, y) : 21; }
/** The first of these that can be read on it, else white or a near black, else black. (One of those always can.) */
export const inkOn = (behind: string, ...inks: string[]): string => [...inks, "#ffffff", "#111827"].find((i) => apart(i, behind) >= 4.5) ?? "#000000";
/** The nearest shade of it that can be read there. */
export function legible(words: string, behind: string, least = 4.5): string {
  const w = parseColor(words);
  if (!w || !parseColor(behind) || apart(words, behind) >= least) return words;
  const { l, c, h } = rgbToOklch(w), fit = (by: number) => { for (let n = 1; n <= 50; n++) { const to = l + by * n * 0.02; if (to < 0 || to > 1) break; const hex = hexOf(oklchToRgb(to, c, h)); if (apart(hex, behind) >= least) return { hex, n }; } return null; };
  const down = fit(-1), up = fit(1);
  return (down && (!up || down.n <= up.n) ? down.hex : up?.hex) ?? inkOn(behind);
}

/* ------------------------------------------------------------ choosing */

type Named = [hex: string, name: string];
const INKS: Named[] = [["#111827", "Nearly black"], ["#4b5563", "Grey"], ["#ffffff", "White"], ["#b91c1c", "Red"], ["#c2410c", "Orange"], ["#a16207", "Gold"], ["#15803d", "Green"], ["#0f766e", "Teal"], ["#1d4ed8", "Blue"], ["#4338ca", "Indigo"], ["#7e22ce", "Purple"], ["#be185d", "Pink"]];
const BEHIND: Named[] = [["#ffffff", "White"], ["#f4f4f5", "Pale grey"], ["#fef3c7", "Pale yellow"], ["#ffedd5", "Peach"], ["#fee2e2", "Pale red"], ["#fce7f3", "Pale pink"], ["#f3e8ff", "Lilac"], ["#e0e7ff", "Pale indigo"], ["#dbeafe", "Pale blue"], ["#ccfbf1", "Mint"], ["#dcfce7", "Pale green"], ["#111827", "Nearly black"]];
const once = (all: Named[]): Named[] => all.filter(([h], i) => all.findIndex(([x]) => x.toLowerCase() === h.toLowerCase()) === i);
const ofBrand = (t: Theme, behind: boolean): Named[] => once(behind
  ? [[mixed(t.accent, t.paper, 0.08), "A touch of the main colour"], [mixed(t.accent, t.paper, 0.18), "A light main colour"], [t.accent, "Main colour"], [t.ink, "Words"], [t.back, "Behind the email"], [t.paper, "The email itself"]]
  : [[t.accent, "Main colour"], [t.ink, "Words"], [mixed(t.ink, t.paper, 0.7), "Lighter words"], [t.paper, "The email itself"]]);

export interface ColourFieldProps {
  label: string; value: string | null | undefined;
  /** undefined: back to `auto` */ onChange(hex: string | undefined): void;
  /** its colours are offered first */ theme?: Theme; brandName?: string;
  /** what it is when nothing's been chosen. Left out: there's always a colour. */ auto?: { hex: string | null; words: string };
  /** for words, or for what's behind them */ kind?: "words" | "behind";
  /** anything to say under it */ note?: ReactNode; disabled?: boolean;
}
export function ColourField({ label, value, onChange, theme, brandName, auto, kind = "words", note, disabled }: ColourFieldProps) {
  const btn = useRef<HTMLButtonElement>(null), [open, setOpen] = useState(false);
  const shown = value ?? auto?.hex ?? null, brand = theme ? ofBrand(theme, kind === "behind") : [], rest = once(kind === "behind" ? BEHIND : INKS).filter(([h]) => !brand.some(([b]) => b.toLowerCase() === h));
  const name = value ? [...brand, ...rest].find(([h]) => h.toLowerCase() === value.toLowerCase())?.[1] ?? value.toUpperCase() : auto?.words ?? "None";
  return (
    <div className="kcm-d-colour">
      <div className="kcm-d-row">
        <span className="kcm-d-label">{label}</span>
        <button ref={btn} type="button" className="kcm-d-pick" disabled={disabled} aria-label={`${label}: ${name}`} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span className="kcm-d-dot" data-none={shown ? undefined : ""} style={shown ? { background: shown } : undefined} /><span className="kcm-d-pick-name">{name}</span><Icon name="chevronDown" size={12} sw={1.75} />
        </button>
      </div>
      {note}
      <Pop open={open} anchorRef={btn} onClose={() => setOpen(false)} align="end" label={label} width={244} minWidth={0}>
        <div className="kcm-d-colours">
          {brand.length > 0 && <Swatches title={brandName || "The brand’s"} list={brand} value={value ?? null} onPick={onChange} first />}
          <Swatches title={brand.length ? "Others" : "Colours"} list={rest} value={value ?? null} onPick={onChange} first={!brand.length} />
          <AnyColour value={shown} onChange={onChange} />
          {auto && <button type="button" className="kcm-d-back" disabled={!value} onClick={() => { onChange(undefined); setOpen(false); }}><span className="kcm-d-dot" data-none={auto.hex ? undefined : ""} style={auto.hex ? { background: auto.hex } : undefined} />{auto.words}{!value && <Icon name="check" size={14} sw={2} />}</button>}
        </div>
      </Pop>
    </div>
  );
}

function Swatches({ title, list, value, onPick, first }: { title: string; list: Named[]; value: string | null; onPick(hex: string): void; first?: boolean }) {
  const box = useRef<HTMLDivElement>(null), on = list.findIndex(([h]) => h.toLowerCase() === value?.toLowerCase());
  return (
    <div>
      <p className="kcm-d-group">{title}</p>
      <div ref={box} className="kcm-d-swatches" role="group" aria-label={title} onKeyDown={(e) => rove(e, box.current, 6)}>
        {list.map(([hex, name], i) => <button key={hex} type="button" tabIndex={i === Math.max(0, on) ? 0 : -1} data-first={first && i === Math.max(0, on) ? "" : undefined} aria-label={name} title={name} aria-pressed={i === on} onClick={() => onPick(hex)}><span style={{ background: hex }} /></button>)}
      </div>
    </div>
  );
}
/** Any colour: the computer's own picker, or its number typed or pasted. */
function AnyColour({ value, onChange }: { value: string | null; onChange(hex: string): void }) {
  const [text, setText] = useState(value ?? ""), typing = useRef(false);
  useEffect(() => { if (!typing.current) setText(value ?? ""); }, [value]);
  const bad = !!text.trim() && !toHex(text);
  return (
    <div className="kcm-d-any">
      <span className="kcm-d-well" style={{ background: value ?? "#ffffff" }}><input type="color" aria-label="Any colour" value={value ?? "#ffffff"} onChange={(e) => onChange(e.target.value)} /></span>
      <input className="kfield" data-size="sm" aria-label="The colour’s number" placeholder="#2F5BD3" spellCheck={false} autoComplete="off" maxLength={24} value={text} aria-invalid={bad || undefined}
        onChange={(e) => { typing.current = true; setText(e.target.value); const h = toHex(e.target.value); if (h && e.target.value.replace("#", "").trim().length >= 6) onChange(h); }}
        onBlur={() => { typing.current = false; const h = toHex(text); if (h && h !== value) onChange(h); setText(h ?? value ?? ""); }}
        onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} />
    </div>
  );
}
