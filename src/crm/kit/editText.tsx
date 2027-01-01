/* ============================================================
   KANBO CRM KIT: editing what's typed. One field for every type written as
   text (text, numbers, money, names, addresses, phones, links): what's typed
   goes through values.ts, and anything it can't read says so in place and
   stays put. In a cell the message floats under it; in a form it sits below.
   ============================================================ */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject, type CSSProperties } from "react";
import { COUNTRIES, flagOf, formatPhone, normalizeValue } from "../../../supabase/functions/_shared/crm/values";
import type { Attribute, NameValue, Value } from "../../../supabase/functions/_shared/crm/types";
import { useCrm } from "../data/store";
import { useToast } from "../../components/Toast";
import { Icon } from "../../components/primitives/Icon";
import { FieldBubble, Pop, cx, stop, useEscape } from "./base";
import { PickList, type PickItem } from "./PickList";

export type Move = "down" | "right" | "left";
/** A value as you'd type it. */
export function typedForm(attr: Attribute, v: Value | null | undefined): string {
  if (v === null || v === undefined) return "";
  if (attr.type === "number" && attr.config.percent && typeof v === "number") return `${Number((v * 100).toFixed(8))}%`;
  if (attr.type === "name" && typeof v === "object" && !Array.isArray(v)) return (v as NameValue).full;
  if (attr.type === "phone" && typeof v === "string") return formatPhone(v);
  return Array.isArray(v) ? v.join(", ") : String(v);
}
const INPUT_MODE: Partial<Record<Attribute["type"], "decimal" | "email" | "tel" | "url">> = { number: "decimal", currency: "decimal", email: "email", phone: "tel", domain: "url", url: "url" };
const EXAMPLES: Partial<Record<Attribute["type"], string>> = { email: "name@company.com", phone: "07700 900123", domain: "company.com", url: "https://…", name: "Full name", number: "Number", currency: "Amount" };

/** The country a number belongs to: the one it starts with, else the workspace's. */
export function countryOfPhone(text: string, fallback: string): string {
  const digits = text.replace(/[^\d+]/g, "").replace(/^00/, "+");
  if (!digits.startsWith("+")) return fallback;
  const hits = COUNTRIES.filter((c) => digits.startsWith(c.dial.startsWith("+") ? c.dial : `+${c.dial}`));
  if (!hits.length) return fallback;
  const long = Math.max(...hits.map((c) => c.dial.length));
  const best = hits.filter((c) => c.dial.length === long);
  return (best.find((c) => c.code === fallback) ?? best.find((c) => ["GB", "US", "RU", "IT", "NO", "AU", "MA"].includes(c.code)) ?? best[0]).code;
}
const dialOf = (code: string) => { const d = COUNTRIES.find((c) => c.code === code)?.dial ?? ""; return d && !d.startsWith("+") ? `+${d}` : d; };
/** What's typed, moved to another country: a number that starts with its country's code gets the new one; any other is simply read as that country's. */
export function toCountry(text: string, from: string, to: string): string {
  const t = text.trim().replace(/^00/, "+"), old = dialOf(from).replace(/\D/g, "");
  if (!t.startsWith("+")) return text;
  let at = 1;
  for (let k = 0; k < old.length; at++) { if (at >= t.length) break; if (!/\d/.test(t[at])) continue; if (t[at] !== old[k]) return text; k++; }
  return `${dialOf(to)} ${t.slice(at).trim()}`;
}
export function homeCountry(): string {
  const region = typeof navigator !== "undefined" ? /-([A-Z]{2})\b/.exec(navigator.language ?? "")?.[1] : undefined;
  return region && COUNTRIES.some((c) => c.code === region) && !/^en-US$/.test(navigator.language) ? region : "GB";
}
export function CountryPicker({ value, onPick, compact, label = "Country", first }: { value: string | undefined; onPick(code: string | null): void; compact?: boolean; label?: string; /** at the top of the list, the likeliest first */ first?: string[] }) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null), field = useRef<HTMLInputElement>(null);
  const country = COUNTRIES.find((c) => c.code === value);
  const top = first?.join() ?? "", all = useMemo(() => { const t = top.split(",").flatMap((code) => COUNTRIES.find((c) => c.code === code) ?? []); return t.length ? [...t, ...COUNTRIES.filter((c) => !t.includes(c))] : COUNTRIES; }, [top]);
  const items = useMemo<PickItem[]>(() => all.map((c) => ({ id: c.code, label: c.name, keywords: `${c.code} ${c.dial}`, on: c.code === value, lead: <span className="kck-flag" aria-hidden="true">{flagOf(c.code)}</span>, meta: compact ? <span className="kck-mono">{dialOf(c.code)}</span> : undefined })), [all, value, compact]);
  return (
    <>
      <button ref={btn} type="button" className={compact ? "kck-dial" : "kck-select kck-select-full"} aria-haspopup="listbox" aria-expanded={open} aria-label={`${label}: ${country?.name ?? "not set"}`} tabIndex={compact ? -1 : 0}
        onMouseDown={compact ? (e) => e.preventDefault() : undefined} onClick={(e) => { e.stopPropagation(); setOpen(true); }}>
        {country ? <><span className="kck-flag" aria-hidden="true">{flagOf(country.code)}</span>{!compact && <span>{country.name}</span>}</> : <span className="kck-quiet">{compact ? "🌐" : "Choose a country"}</span>}
        <Icon name="chevronDown" size={12} sw={1.75} />
      </button>
      <Pop open={open} anchorRef={btn} onClose={() => setOpen(false)} label={label} initialFocus={field} width={272}>
        <PickList label="Countries" placeholder="Search countries" items={items} inputRef={field} onPick={(i) => { setOpen(false); onPick(i.id); }} onTab={() => setOpen(false)}
          footer={value && !compact ? <><span /><button type="button" className="kck-link" onClick={() => { setOpen(false); onPick(null); }}>Clear</button></> : undefined} />
      </Pop>
    </>
  );
}

const same = (a: Value | null, b: Value | null | undefined) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
export interface TextEditProps {
  attr: Attribute; value: Value | null | undefined; initialText?: string; autoFocus?: boolean;
  /** cell: bare, over a table cell or a panel's row · field: a form's bordered input */ look?: "cell" | "field";
  /** Enter, Tab or leaving the field */ onCommit(v: Value | null, move?: Move): void;
  onCancel(): void;
  /** forms: every keystroke that reads as a value, and why the last one doesn't */ onLive?(v: Value | null): void; onError?(e: string | null): void;
  anchorRef?: RefObject<HTMLElement>; placeholder?: string; id?: string; describedBy?: string; invalid?: boolean;
  /** Tab moves on by itself in a form */ nativeTab?: boolean;
}
export function TextEdit({ attr, value, initialText, autoFocus = true, look = "cell", onCommit, onCancel, onLive, onError, anchorRef, placeholder, id, describedBy, invalid, nativeTab }: TextEditProps) {
  const crm = useCrm();
  const { error: tell } = useToast();
  // a name stays on one line; other text can run on. Paragraphs (a description, notes) start tall in a form and take Enter as a new line.
  const long = attr.type === "text" && attr.slug !== "name";
  const para = long && /descri|note|about|bio|summary|detail|comment|background/.test(attr.slug);
  const [text, setText] = useState(() => initialText ?? typedForm(attr, value));
  const [error, setError] = useState<string | null>(null);
  const [country, setCountry] = useState(() => attr.type === "phone" ? countryOfPhone(typeof value === "string" ? value : "", homeCountry()) : "GB");
  // a long or many-line text opens over the cell instead of squeezing into it
  const [big, setBig] = useState(() => look === "cell" && long && !!anchorRef && initialText === undefined && (text.length > 60 || text.includes("\n")));
  const field = useRef<HTMLInputElement & HTMLTextAreaElement>(null), box = useRef<HTMLSpanElement>(null);
  // how far up it goes to lie on the cell: its height now, which was more while the text was still in it
  const [over, setOver] = useState(0);
  useLayoutEffect(() => { if (big) setOver(anchorRef?.current?.offsetHeight ?? 0); });
  const done = useRef(false);
  const errId = useId();
  // the page was left with something here that can't be read: the words under the field went with it, so they're said again
  const unsaid = useRef("");
  unsaid.current = error && look === "cell" && !done.current ? `${attr.title} wasn't saved. ${error}` : "";
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => () => { if (unsaid.current && !done.current) tell(unsaid.current); }, []);
  const caret = useRef<number | null>(null);

  useLayoutEffect(() => {
    const el = field.current;
    if (!el || !autoFocus || big) return;
    el.focus({ preventScroll: look === "cell" });
    if (caret.current !== null) { el.setSelectionRange(caret.current, caret.current); caret.current = null; }
    else if (initialText !== undefined) el.setSelectionRange(el.value.length, el.value.length);
    else el.select();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [big]);
  // a form that was filled in or cleared from outside
  const known = useRef(value);
  useEffect(() => { if (!onLive || same(known.current ?? null, value)) return; known.current = value; if (document.activeElement !== field.current) { setText(typedForm(attr, value)); setError(null); } });
  // grow with the text
  useLayoutEffect(() => { const el = field.current; if (!el || !long) return; el.style.height = "auto"; if (el.scrollHeight) el.style.height = `${Math.min(el.scrollHeight, big ? 320 : 200) + (look === "field" ? 2 : 0)}px`; }, [text, long, big, look]);

  const read = (t: string, c = country) => normalizeValue(attr, t.trim() ? t : null, { ...crm.evalCtx(), country: c });
  // nothing typed: whatever is there now stands, a teammate's change since it was opened included
  const began = useRef(value);
  const finish = (move?: Move): boolean => {
    if (done.current) return true;
    if (text === typedForm(attr, onLive ? value : began.current) && initialText === undefined) { if (!onLive) done.current = true; if (move) onCommit(value ?? null, move); else if (!onLive) onCancel(); return true; }
    const r = read(text);
    if (!r.ok) { setError(r.error); onError?.(r.error); return false; }
    if (!onLive) done.current = true;
    if (onLive) setText(typedForm(attr, r.value));
    if (!move && same(r.value, value) && !onLive) onCancel(); else onCommit(r.value, move);
    return true;
  };
  const cancel = () => { if (!onLive) done.current = true; setText(typedForm(attr, value)); setError(null); onError?.(null); onCancel(); };
  useEscape(box, cancel, !onLive);

  const change = (t: string) => {
    setText(t); setError(null);
    if (attr.type === "phone") setCountry((c) => countryOfPhone(t, c));
    if (onLive) { const r = read(t); if (r.ok) { onError?.(null); if (!same(r.value, value)) onLive(r.value); } else onError?.(r.error); }
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement & HTMLTextAreaElement>) => {
    if (!onLive) e.stopPropagation();    // a table must not take these keys as its own; a form's own shortcuts still work
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter") {
      if (long && (e.shiftKey || e.altKey)) {
        if (!big && look === "cell" && anchorRef) { e.preventDefault(); const at = e.currentTarget.selectionStart ?? text.length; caret.current = at + 1; setText(`${text.slice(0, at)}\n${text.slice(e.currentTarget.selectionEnd ?? at)}`); setBig(true); }
        return;
      }
      if (onLive && !long) return;      // the form's own Enter
      if (onLive) { if (!para && !e.metaKey && !e.ctrlKey) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); } return; }
      e.preventDefault(); finish("down");
    } else if (e.key === "Tab" && !nativeTab) { e.preventDefault(); finish(e.shiftKey ? "left" : "right"); }
  };
  const onBlur = (e: React.FocusEvent<HTMLElement>) => {
    const to = e.relatedTarget as HTMLElement | null;
    if (document.activeElement === field.current || (to && (box.current?.contains(to) || to.closest?.("[data-kpop]")))) return;    // another window, or our own country list
    if (big) return;                    // the Popover's close says when
    finish();
  };
  const common = {
    ref: field, id, className: cx(look === "field" ? "kfield" : "kck-input", long && "kck-area"), value: text, autoComplete: "off", spellCheck: long, "data-1p-ignore": "", "data-lpignore": "true", "data-focus-ring": look === "cell" ? "none" : undefined,
    "aria-label": id ? undefined : attr.title, "aria-invalid": !!error || invalid || undefined, "aria-describedby": error ? errId : describedBy,
    placeholder: placeholder ?? (look === "field" ? EXAMPLES[attr.type] : undefined), onKeyDown, onBlur, onCopy: stop, onCut: stop, onPaste: stop, onMouseDown: stop, onDoubleClick: stop,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => change(e.target.value),
  };
  const unit = attr.type === "currency" && look === "field" ? symbolOf(attr.config.currency ?? crm.settings.currency) : "";
  const area = <textarea {...common} rows={1} />;
  const body = (
    <span ref={box} className="kck-text-edit" data-look={look} data-big={big || undefined} data-para={para || undefined} data-type={attr.type} style={unit ? { "--kck-unit": `${14 + unit.length * 9}px` } as CSSProperties : undefined}>
      {attr.type === "phone" && <CountryPicker compact value={country} label="Country code" onPick={(c) => {
        if (!c) return;
        const next = toCountry(text, country, c);
        setCountry(c);
        setText(next); setError(null);
        if (onLive && next.trim()) { const r = read(next, c); if (r.ok) onLive(r.value); }
        field.current?.focus();
      }} />}
      {unit && <span className="kck-unit" aria-hidden="true">{unit}</span>}
      {long ? area : <input {...common} type="text" inputMode={INPUT_MODE[attr.type]} />}
      {error && look === "field" && <span id={errId} className="kck-err" role="alert">{error}</span>}
      {error && look === "cell" && <FieldBubble anchorRef={field} id={errId}>{error}</FieldBubble>}
    </span>
  );
  if (big && anchorRef) {
    return (
      <Pop open anchorRef={anchorRef} onClose={() => { if (!finish()) onCancel(); }} label={attr.title} initialFocus={field} fitAnchor minWidth={320} offset={-over}>
        {body}
      </Pop>
    );
  }
  return body;
}
const symbols = new Map<string, string>();
/** "£", "$", "CHF" */
export function symbolOf(code: string): string {
  let s = symbols.get(code);
  if (s === undefined) {
    try { s = new Intl.NumberFormat("en-GB", { style: "currency", currency: code, currencyDisplay: "narrowSymbol" }).formatToParts(0).find((p) => p.type === "currency")?.value ?? code; } catch { s = code; }
    symbols.set(code, s);
  }
  return s;
}
