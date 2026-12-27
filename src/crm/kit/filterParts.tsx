/* ============================================================
   KANBO CRM KIT: the pieces of a condition. The operator, and the right
   input for what's being compared: words, amounts, a range, days that stay
   put or move with today, options, teammates (or whoever is looking),
   records, lists. FilterEditor and FilterChips are both made of these.
   ============================================================ */
import { createContext, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { OP_LABELS, columnInfo, isComplete, opsFor } from "../../../supabase/functions/_shared/crm/filter";
import { normalizeValue, parseNumber } from "../../../supabase/functions/_shared/crm/values";
import { STRENGTH_LABELS, sinceOf, type ColumnRef, type Condition, type FilterGroup, type FilterOp, type RelativeRange } from "../../../supabase/functions/_shared/crm/types";
import type { ColumnInfo, Src } from "../contracts";
import { useCrm, useRecordNames } from "../data/store";
import { Icon } from "../../components/primitives/Icon";
import { FieldBubble, Pop, cx, useEscape } from "./base";
import { AttrIcon, MemberChip, OptionPill, RecordAvatar, dayText } from "./atoms";
import { ColumnPickBody } from "./ColumnPicker";
import { DatePane, useDateLeft, useDateWidth } from "./DatePicker";
import { typedForm } from "./editText";
import { AnyIcon } from "./glyphs";
import { ME_TOKEN, MemberPickBody } from "./MemberPicker";
import { OptionPickBody } from "./OptionPicker";
import { PickList, type PickItem } from "./PickList";
import { RecordPickBody } from "./RecordPicker";

export const isGroup = (x: Condition | FilterGroup): x is FilterGroup => "items" in x;
export const MAX_DEPTH = 3;
/** Where this filter runs. `me`: who "Current user" will be there; `since`: can it count the time in a stage (a workflow can't);
 *  `view`: it's a view's own, so what's on an archived attribute isn't drawn (or used), only kept. */
export interface FilterPlace { me: string; since: boolean; view: boolean }
const Place = createContext<FilterPlace>({ me: "whoever is looking", since: false, view: false });
export const useFilterPlace = (): FilterPlace => useContext(Place);
export function FilterIn({ me, since, view, children }: Partial<FilterPlace> & { children: ReactNode }) {
  const up = useFilterPlace(), at = useMemo(() => ({ me: me ?? up.me, since: since ?? up.since, view: view ?? up.view }), [me, since, view, up]);
  return <Place.Provider value={at}>{children}</Place.Provider>;
}

/** Opens by itself a moment after it's drawn: a list that arrived in the same breath as the panel it sits in would land underneath it. */
function useOpening(auto?: boolean): [boolean, (on: boolean) => void] {
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => { if (auto) setOpen(true); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);
  return [open, setOpen];
}
/* ---------------- a small select ---------------- */
export interface ChoiceOption<T extends string> { id: T; label: string; lead?: ReactNode; group?: string }
export function Choice<T extends string>({ value, options, onChange, label, className, autoOpen, first }: { value: T; options: ChoiceOption<T>[]; onChange(v: T): void; label: string; className?: string; autoOpen?: boolean; first?: boolean }) {
  const [open, setOpen] = useOpening(autoOpen);
  const btn = useRef<HTMLButtonElement>(null);
  const cur = options.find((o) => o.id === value);
  const items = options.map((o): PickItem => ({ id: o.id, label: o.label, on: o.id === value, lead: o.lead, group: o.group }));
  return (
    <>
      <button ref={btn} type="button" className={cx("kck-select", className)} data-first={first ? "" : undefined} aria-haspopup="listbox" aria-expanded={open} aria-label={`${label}: ${cur?.label ?? "choose"}`} onClick={() => setOpen(true)}>
        <span>{cur?.label ?? "Choose"}</span><Icon name="chevronDown" size={12} sw={1.75} />
      </button>
      <Pop open={open} anchorRef={btn} onClose={() => setOpen(false)} label={label} minWidth={160}>
        <PickList label={label} searchable={options.length > 9} items={items} onPick={(i) => { setOpen(false); onChange(i.id as T); }} onTab={() => setOpen(false)} />
      </Pop>
    </>
  );
}

/* ---------------- which input a comparison needs ---------------- */
export type InputKind = "none" | "text" | "number" | "numbers" | "day" | "days" | "relative" | "options" | "stages" | "members" | "records" | "lists" | "strength" | "stars" | "yesno";
export function inputFor(info: ColumnInfo, op: FilterOp): InputKind {
  if (op === "empty" || op === "not_empty" || op === "over_target") return "none";
  const t = info.type === "formula" ? info.attr?.config.output ?? "text" : info.type === "strength" && info.attr?.config.comms === "strongest" ? "user" : info.type;
  if (op === "contains" || op === "not_contains" || op === "starts_with" || op === "ends_with") return "text";
  switch (t) {
    case "checkbox": return "yesno";
    case "date": case "timestamp": case "interaction": case "tasks": return op === "within" ? "relative" : op === "between" ? "days" : "day";
    case "number": case "currency": return op === "between" ? "numbers" : "number";
    case "rating": return op === "between" ? "numbers" : "stars";
    case "strength": return "strength";
    case "status": return op === "was" ? "stages" : "options";
    case "select": return "options";
    case "user": return "members";
    case "record": return "records";
    case "lists": return "lists";
    default: return "text";
  }
}
/** A new condition on a column: its first operator, and nothing to compare with yet (a tick box starts as ticked). */
export function freshCondition(col: ColumnRef, info: ColumnInfo): Condition {
  const all = opsFor(info.type, info), t = info.type === "formula" ? info.attr?.config.output : info.type;
  // an amount starts at "at least": hardly anybody looks for exactly £50,000, or for exactly 30 days in a stage
  const op = t === "number" || t === "currency" ? "gte" : all[0] ?? "is";
  // a next task is still to come: start there
  return withOp({ col, op, ...(info.type === "tasks" ? { range: { unit: "day", n: 7, dir: "next" } as RelativeRange } : {}) }, info, op);
}
/** The same condition with another operator, keeping what still makes sense. */
export function withOp(c: Condition, info: ColumnInfo, op: FilterOp): Condition {
  const from = inputFor(info, c.op), to = inputFor(info, op);
  const next: Condition = { col: c.col, op };
  if (to === "yesno") next.value = c.value ?? true;
  else if (to === "relative") next.range = c.range && "unit" in c.range ? c.range : { unit: "day", n: 30, dir: "last" };
  else if (to === "days") next.range = c.range && !("unit" in c.range) ? c.range : typeof c.value === "string" && /^\d{4}-/.test(c.value) ? { from: c.value } : {};
  else if (to === "none") { /* nothing to compare with */ }
  else if (from === to || (from === "options" && to === "stages") || (from === "stages" && to === "options")) { if (c.value !== undefined) next.value = c.value; if (to === "stages" && c.range) next.range = c.range; }
  else if (from === "number" && to === "numbers" && c.value !== undefined) next.value = [c.value, null];
  else if (from === "numbers" && to === "number" && Array.isArray(c.value)) next.value = c.value[0] ?? undefined;
  return next;
}

/* ---------------- an amount, with how it compares when that's typed too ---------------- */
const SIGNS: Record<string, FilterOp> = { ">": "gt", ">=": "gte", "=>": "gte", "≥": "gte", "<": "lt", "<=": "lte", "=<": "lte", "≤": "lte", "=": "is" };
/** "50k", or ">50k", "<= 5m", "50k+" and "10k-50k" (10-50k too). `read` makes a number of the words, undefined when it can't.
 *  "more": it isn't finished, as in ">" and "10k-". Null: not an amount. */
export function readAmount(text: string, read: (t: string) => number | null | undefined): { op?: FilterOp; value: number | [number, number] | null } | "more" | null {
  const t = text.trim(), amount = (s: string) => read(s) ?? undefined;
  if (/\d[^-–—]*[-–—][\s£$€]*$|^[£$€]$/.test(t)) return "more";                             // "1,200-" may be the start of "1,200-5,000"
  const whole = read(t);
  if (whole !== undefined) return { value: whole };
  const m = /^([<>]=?|=[<>]?|[≥≤])(.*)$/.exec(t) ?? (/\+$/.test(t) ? ["", ">=", t.slice(0, -1)] : null);
  if (m) { const n = amount(m[2]); return n !== undefined ? { op: SIGNS[m[1]], value: n } : /[^\s£$€]/.test(m[2]) ? null : "more"; }
  for (const { index: i = 0, 0: dash } of t.matchAll(/\s*[-–—]\s*/g)) {
    const from = t.slice(0, i), to = t.slice(i + dash.length), b = i ? amount(to) : undefined, a = amount(from);
    if (a === undefined || b === undefined) continue;
    const unit = /\d$/.test(from) ? amount(from + (/[a-z%]+$/i.exec(to)?.[0] ?? "")) : undefined, low = unit !== undefined && unit <= b ? unit : a;      // 10-50k is 10k to 50k
    return { op: "between", value: low <= b ? [low, b] : [b, low] };
  }
  return null;
}

/* ---------------- words and amounts: kept as typed, sent on a short pause ---------------- */
/** How far the typing has got: a pause, or done with Enter or by leaving. */
type Sent = "pause" | "enter" | "left";
/** What came of it: false can't be read, "more" isn't finished (nothing is said, and it's looked at again). */
type Read = boolean | void | "more";
function Typed({ value, onChange, label, placeholder, autoFocus, numeric, className, first, onEnter }: { value: string; onChange(t: string, how: Sent): Read; label: string; placeholder?: string; autoFocus?: boolean; numeric?: boolean; className?: string; /** where the cursor goes when a chip opens */ first?: boolean; /** Enter, once it reads */ onEnter?(): void }) {
  const [text, setText] = useState(value);
  const [bad, setBad] = useState(false);
  const field = useRef<HTMLInputElement>(null), errId = useId();
  const sent = useRef(value), timer = useRef(0), failed = useRef(false), latest = useRef({ text, onChange });
  latest.current = { text, onChange };
  const shown = useRef(value); shown.current = value;        // "£1.2k" and "next 2 weeks" settle into what they were read as
  const send = (how: Sent) => {
    window.clearTimeout(timer.current);
    const t = latest.current.text, was = sent.current;
    if (t === was) return;
    sent.current = t;
    const r = latest.current.onChange(t, how);
    if (r === "more") { sent.current = was; return; }
    failed.current = r === false; setBad(failed.current);
  };
  // changed from outside (another person's view, Discard, a row above deleted): take it unless someone is typing here
  useEffect(() => { if (value !== sent.current && document.activeElement !== field.current) { sent.current = value; setText(value); setBad(false); } }, [value]);
  useEffect(() => () => { window.clearTimeout(timer.current); const { text: t, onChange: f } = latest.current; if (t !== sent.current) { sent.current = t; f(t, "left"); } }, []);
  useEffect(() => { if (autoFocus) { field.current?.focus({ preventScroll: true }); field.current?.select(); } }, [autoFocus]);
  return (<>
    <input ref={field} className={cx("kfield", className)} data-size="sm" data-first={first ? "" : undefined} onFocus={(e) => { if (numeric) e.currentTarget.select(); }} value={text} aria-label={label} aria-invalid={bad || undefined} aria-describedby={bad ? errId : undefined} placeholder={placeholder} inputMode={numeric ? "decimal" : undefined} autoComplete="off" spellCheck={false}
      onChange={(e) => { setText(e.target.value); setBad(false); window.clearTimeout(timer.current); timer.current = window.setTimeout(() => send("pause"), 220); }}
      onBlur={() => { send("left"); if (!failed.current) window.setTimeout(() => { const now = shown.current; if (document.activeElement !== field.current && field.current) { sent.current = now; setText(now); } }, 0); }} onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); send("enter"); if (latest.current.text.trim() && !failed.current) onEnter?.(); } }} />
    {bad && <FieldBubble anchorRef={field} id={errId}>Kanbo can’t read “{text.trim()}” as a number.</FieldBubble>}
  </>);
}

/* ---------------- a face that opens a list ---------------- */
function Faced({ label, empty, children, body, autoOpen, width, onLeave }: { label: string; empty: string | null; children?: ReactNode; body(close: () => void, field: RefObject<HTMLInputElement>): ReactNode; autoOpen?: boolean; width?: number | string; /** closed by a click away, not by Escape */ onLeave?(): void }) {
  const [open, setOpen] = useOpening(autoOpen);
  const btn = useRef<HTMLButtonElement>(null), field = useRef<HTMLInputElement>(null), box = useRef<HTMLDivElement>(null);
  useEscape(box, () => setOpen(false), open);
  return (
    <>
      <button ref={btn} type="button" className="kck-select kck-select-val" data-first="" aria-haspopup="dialog" aria-expanded={open} aria-label={label} onClick={() => setOpen(true)}>
        {empty ? <span className="kck-quiet">{empty}</span> : <span className="kck-select-face">{children}</span>}<Icon name="chevronDown" size={12} sw={1.75} />
      </button>
      <Pop open={open} anchorRef={btn} onClose={() => { onLeave?.(); setOpen(false); }} label={label} initialFocus={field} fitAnchor width={width}>{open && <div ref={box}>{body(() => setOpen(false), field)}</div>}</Pop>
    </>
  );
}
const few = (nodes: ReactNode[]) => <>{nodes.slice(0, 2)}{nodes.length > 2 && <span className="kck-more">+{nodes.length - 2}</span>}</>;
const listOf = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x) => x !== null && x !== undefined).map(String) : v === undefined || v === null || v === "" ? [] : [String(v)]);

function ListsBody({ src, value, onChange, onDone, field }: { src: Src; value: string[]; onChange(ids: string[]): void; onDone(): void; field: RefObject<HTMLInputElement> }) {
  const crm = useCrm();
  const objectId = src.objectId ?? crm.list(src.listId ?? "")?.objectId;
  const items = useMemo<PickItem[]>(() => crm.lists.filter((l) => !l.archived && l.objectId === objectId).map((l) => ({ id: l.id, label: l.name, on: value.includes(l.id), lead: <span className="kck-tint" data-c={l.color}><AnyIcon name={l.icon} /></span> })), [crm, value, objectId]);
  return <PickList label="Lists" placeholder="Search lists" multi items={items} inputRef={field} empty="There are no lists of these records yet" onPick={(i) => onChange(value.includes(i.id) ? value.filter((x) => x !== i.id) : [...value, i.id])} onTab={onDone} onSubmit={onDone} />;
}

/* ---------------- days ---------------- */
/** Kept as words, so the view moves with today. */
const MOVING = ["today", "yesterday", "tomorrow", "7 days ago", "30 days ago", "90 days ago", "in 7 days", "in 30 days"];
const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
function DayInput({ value, onChange, label, autoOpen, moving = true, onDone }: { value: string | undefined; onChange(v: string | undefined): void; label: string; autoOpen?: boolean; moving?: boolean; onDone?(): void }) {
  const { tz } = useCrm().evalCtx();
  const day = value && /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : null;
  const { ref, take } = useDateLeft();
  return (
    <Faced label={`${label}: ${value ? (day ? dayText(day, tz) : value) : "choose a day"}`} empty={value ? null : "Choose a day"} autoOpen={autoOpen} width={useDateWidth()} onLeave={() => { const v = take(); if (v && v !== day) onChange(v); }}
      body={(close, field) => (
        <>
          {moving && <div className="kck-moving" role="group" aria-label="Days that move with today">{MOVING.map((w) => <button key={w} type="button" className="kck-mini" aria-pressed={value === w} onClick={() => { onChange(w); close(); onDone?.(); }}>{upper(w)}</button>)}</div>}
          <DatePane value={day} label={label} inputRef={field} clearable={false} quick={false} moving={moving} left={ref} onPick={(v) => { if (v) onChange(v); close(); if (v) onDone?.(); }} />
        </>
      )}>{day ? dayText(day, tz) : upper(value ?? "")}</Faced>
  );
}
const UNITS: ChoiceOption<RelativeRange["unit"]>[] = [{ id: "day", label: "days" }, { id: "week", label: "weeks" }, { id: "month", label: "months" }, { id: "quarter", label: "quarters" }, { id: "year", label: "years" }];
const THIS_UNITS = UNITS.map((u) => ({ id: u.id, label: u.id === "day" ? "day (today)" : u.id }));
const LAST_UNITS = UNITS.map((u) => ({ id: u.id, label: u.id === "day" ? "day (yesterday)" : u.id }));
const DIRS: Record<string, RelativeRange["dir"]> = { last: "last", past: "last", previous: "previous", next: "next", coming: "next", this: "this", current: "this" };
/** What's typed where the number goes: "14", or the whole of it in words: "next month", "last 2 weeks", "this quarter", "6w".
 *  "last month" is the whole month before this one; "the last month", "past month" and "last 1 month" count back from today. */
export function readRange(t: string, was: RelativeRange): RelativeRange | null {
  const m = /^(?:in\s+)?(?:the\s+)?(?:(last|past|previous|next|coming|this|current)\s+)?(?:(\d+)\s*)?(?:(days?|weeks?|months?|quarters?|years?)|([dwmqy]))?$/i.exec(t.trim());
  if (!m || (m[4] && !m[2]) || !(m[2] || m[3])) return null;      // (one letter is a unit only after a number: "next m" isn't finished)
  const dir = m[1] ? (!m[2] && /^last\s/i.test(t.trim()) ? "previous" : DIRS[m[1].toLowerCase()]) : /^in\s/i.test(t.trim()) ? "next" : m[2] ? was.dir : "this", letter = (m[3] ?? m[4] ?? "").charAt(0).toLowerCase();
  const n = dir === "this" ? 1 : m[2] ? Number(m[2]) : 1;
  if (n < 1 || n > 3650) return null;
  return { dir, n, unit: UNITS.find((u) => u.id.startsWith(letter || "-"))?.id ?? was.unit };
}
/** One whole one, with no number to it: "this month", "all of last month". */
const oneWhole = (r: RelativeRange) => r.dir === "this" || (r.dir === "previous" && r.n <= 1);
/** "the last 30 days", "the next 2 quarters", "this month", "all of last month" */
export function RangeInput({ value, onChange, fresh, onEnter }: { value: RelativeRange; onChange(r: RelativeRange): void; fresh?: boolean; onEnter?(): void }) {
  const box = useRef<HTMLSpanElement>(null), one = oneWhole(value), was = useRef(one);
  // "this month", typed: the number has gone, and the cursor with it
  useEffect(() => { if (was.current !== one && one && document.activeElement === document.body) box.current?.querySelector<HTMLElement>("button:last-of-type")?.focus({ preventScroll: true }); was.current = one; }, [one]);
  return (
    <span ref={box} className="kck-range">
      <Choice label="Direction" value={value.dir} options={[{ id: "last", label: "the last" }, { id: "next", label: "the next" }, { id: "this", label: "this" }, { id: "previous", label: value.dir === "previous" && !one ? "the whole last" : "all of last" }]} onChange={(dir) => onChange({ ...value, dir, n: dir === "this" || dir === "previous" ? 1 : value.n })} />
      {!one && <Typed className="kck-n" numeric first autoFocus={fresh} onEnter={onEnter} label="How many" value={String(value.n)} onChange={(t) => { const r = readRange(t, value); if (!r) return false; onChange(r); }} />}
      <Choice label="Unit" value={value.unit} options={value.dir === "this" ? THIS_UNITS : one ? LAST_UNITS : UNITS} onChange={(unit) => onChange({ ...value, unit })} />
    </span>
  );
}

/** An amount and its unit, so "is more than 14" says days. */
const InDays = ({ on, children }: { on: boolean; children: ReactNode }) => on ? <span className="kck-range">{children}<span className="kck-quiet">days</span></span> : <>{children}</>;

/* ---------------- the value of a condition ---------------- */
export interface ConditionValueProps { src: Src; cond: Condition; info: ColumnInfo; onChange(c: Condition): void; /** just added: put the cursor in it, or open its list */ fresh?: boolean; /** Enter in it, or the one choice it takes made: nothing more to say */ onDone?(): void }
export function ConditionValue({ src, cond, info, onChange, fresh, onDone }: ConditionValueProps) {
  const crm = useCrm(), { me } = useFilterPlace(), days = !!sinceOf(cond.col.attr);
  const kind = inputFor(info, cond.op);
  const attr = info.attr;
  const ids = listOf(cond.value);
  const records = useRecordNames(kind === "records" ? ids : []);
  const set = (value: unknown) => { const next: Condition = { ...cond }; if (value === undefined || value === null || (Array.isArray(value) && !value.length)) delete next.value; else next.value = value; onChange(next); };
  const what = info.title.toLowerCase();
  const number = (t: string): number | null | undefined => {
    if (!t.trim()) return null;
    if (attr && (attr.type === "number" || attr.type === "currency")) { const r = normalizeValue(attr, t); return r.ok && typeof r.value === "number" ? r.value : undefined; }
    return parseNumber(days ? t.replace(/\s*days?\s*$/i, "") : t)?.n;
  };
  const show = (v: unknown) => (typeof v === "number" ? (attr ? typedForm(attr, v) : String(v)) : typeof v === "string" ? v : "");
  /** the cursor was in the one box when Enter made it two */
  const two = useRef(false);
  /** An amount typed in a box here. One that says how it compares sets the comparison too: at once where the box stays (">50k"), and
   *  when they've finished where it doesn't ("10k-50k" makes two boxes), or the cursor would go from under them. */
  const amount = (t: string, how: Sent, put: (n: number | null) => void): Read => {
    const r = readAmount(t, number);
    if (r === "more") { if (how === "pause") return "more"; const n = number(t); if (n === undefined) return false; put(n); return; }
    if (!r) return false;
    if (!r.op) { put(r.value as number | null); return; }
    const next: Condition = { col: cond.col, op: r.op, value: r.value }, to = inputFor(info, r.op);
    if (to !== kind && how === "pause") return "more";
    two.current = to === "numbers" && how === "enter";
    onChange(next);
  };
  const money = attr?.type === "currency" || attr?.config.output === "currency" ? "Amount" : attr?.config.percent ? "20%" : days ? "Days" : "Number";
  switch (kind) {
    case "none": return null;
    case "text": return <Typed label={`${info.title} ${OP_LABELS[cond.op]}`} placeholder="Type something" first onEnter={onDone} autoFocus={fresh} value={typeof cond.value === "string" ? cond.value : listOf(cond.value).join(", ")} onChange={(t) => set(t.trim() ? t : undefined)} />;
    case "number": return <InDays on={days}><Typed numeric first onEnter={onDone} label={`${info.title} ${OP_LABELS[cond.op]}`} placeholder={money} autoFocus={fresh} value={show(Array.isArray(cond.value) ? cond.value[0] : cond.value)} onChange={(t, how) => amount(t, how, set)} /></InDays>;
    case "numbers": {
      const pair = Array.isArray(cond.value) ? cond.value : [cond.value, undefined];
      const put = (i: 0 | 1) => (n: number | null) => { const next = [pair[0] ?? null, pair[1] ?? null]; next[i] = n; set(next[0] === null && next[1] === null ? undefined : next); };
      return <span className="kck-range"><Typed numeric first label={`${info.title} from`} placeholder="From" autoFocus={fresh} value={show(pair[0])} onChange={(t, how) => amount(t, how, put(0))} /><span className="kck-quiet">and</span><Typed numeric onEnter={onDone} autoFocus={two.current} label={`${info.title} to`} placeholder="To" value={show(pair[1])} onChange={(t, how) => amount(t, how, put(1))} /></span>;
    }
    case "stars": case "strength": {
      const options = kind === "stars" ? [1, 2, 3, 4, 5].map((n) => ({ id: String(n), label: `${n} ${n === 1 ? "star" : "stars"}` })) : STRENGTH_LABELS.map((l, i) => ({ id: String(i), label: l as string }));
      return <Choice label={info.title} value={cond.value === undefined ? "" : String(Array.isArray(cond.value) ? cond.value[0] : cond.value)} options={options as ChoiceOption<string>[]} onChange={(v) => { set(Number(v)); if (fresh) onDone?.(); }} autoOpen={fresh} first />;
    }
    case "yesno": return <Choice first label={info.title} value={cond.value === false ? "no" : "yes"} options={[{ id: "yes", label: "ticked" }, { id: "no", label: "not ticked" }]} onChange={(v) => set(v === "yes")} />;
    case "day": return <DayInput label={info.title} value={typeof cond.value === "string" ? cond.value : undefined} onChange={set} autoOpen={fresh} onDone={fresh ? onDone : undefined} />;
    case "days": {
      const r = (cond.range && !("unit" in cond.range) ? cond.range : {}) as { from?: string; to?: string };
      const put = (k: "from" | "to", v: string | undefined) => { const next = { ...r, [k]: v }; if (!v) delete next[k]; onChange({ col: cond.col, op: cond.op, range: next }); };
      return <span className="kck-range"><DayInput moving={false} label={`${info.title} from`} value={r.from} onChange={(v) => put("from", v)} autoOpen={fresh} /><span className="kck-quiet">and</span><DayInput moving={false} label={`${info.title} to`} value={r.to} onChange={(v) => put("to", v)} /></span>;
    }
    case "relative": return <RangeInput fresh={fresh} onEnter={onDone} value={cond.range && "unit" in cond.range ? cond.range : { unit: "day", n: 30, dir: "last" }} onChange={(range) => onChange({ col: cond.col, op: cond.op, range })} />;
    case "options": case "stages": {
      const options = attr?.config.options ?? [];
      const picked = ids.map((id) => options.find((o) => o.id === id)).filter((o): o is NonNullable<typeof o> => !!o);
      const face = attr && (
        <Faced label={`${info.title}: ${picked.map((o) => o.title).join(", ") || "choose"}`} empty={picked.length ? null : kind === "stages" || attr.type === "status" ? "Choose stages" : "Choose options"} autoOpen={fresh} width={260}
          body={(close, field) => <OptionPickBody attr={attr} multi fixed value={ids} onChange={set} onDone={() => { close(); onDone?.(); }} inputRef={field} />}>
          {few(picked.map((o) => <OptionPill key={o.id} option={o} dot={attr.type === "status"} />))}
        </Faced>
      );
      if (kind === "options") return face || null;
      const r = cond.range && "unit" in cond.range ? cond.range : null;
      return (
        <span className="kck-range">{face}
          <Choice label="When" value={r ? "within" : "ever"} options={[{ id: "ever", label: "at any time" }, { id: "within", label: "within" }]} onChange={(v) => { const next = { ...cond }; if (v === "ever") delete next.range; else next.range = { unit: "day", n: 90, dir: "last" }; onChange(next); }} />
          {r && <RangeInput value={r} onChange={(range) => onChange({ ...cond, range })} />}
        </span>
      );
    }
    case "members": return (
      <Faced label={`${info.title}: ${ids.map((id) => (id === ME_TOKEN ? "current user" : crm.member(id)?.name ?? "someone who left")).join(", ") || "choose"}`} empty={ids.length ? null : "Choose teammates"} autoOpen={fresh} width={270}
        body={(close, field) => <MemberPickBody multi token me={me} value={ids} onChange={set} onDone={() => { close(); onDone?.(); }} inputRef={field} />}>
        {few(ids.map((id) => id === ME_TOKEN ? <span key={id} className="kck-member"><Icon name="user" size={14} sw={1.75} /><span className="kck-chip-text">Current user</span></span> : <MemberChip key={id} id={id} size={16} />))}
      </Faced>
    );
    case "records": {
      const objectIds = attr?.config.objects ?? [];
      return (
        <Faced label={`${info.title}: ${ids.map((id) => records.get(id)?.name ?? "a record").join(", ") || "choose"}`} empty={ids.length ? null : `Choose ${what}`} autoOpen={fresh} width="min(340px, calc(100vw - 16px))"
          body={(close, field) => <RecordPickBody multi objectIds={objectIds} value={ids} onChange={set} onDone={() => { close(); onDone?.(); }} inputRef={field} />}>
          {few(ids.map((id) => <span key={id} className="kck-member"><RecordAvatar record={records.get(id)} size={16} /><span className="kck-chip-text">{records.get(id)?.name ?? "…"}</span></span>))}
        </Faced>
      );
    }
    case "lists": return (
      <Faced label={`Lists: ${ids.map((id) => crm.list(id)?.name ?? "a deleted list").join(", ") || "choose"}`} empty={ids.length ? null : "Choose lists"} autoOpen={fresh} width={260}
        body={(close, field) => <ListsBody src={src} value={ids} onChange={set} onDone={() => { close(); onDone?.(); }} field={field} />}>
        {few(ids.map((id) => <span key={id} className="kck-chip-text">{crm.list(id)?.name ?? "A deleted list"}</span>))}
      </Faced>
    );
  }
}
/** Another attribute or comparison can leave nothing to compare with: the value then asks for it, as a new condition does.
 *  `turn` makes a new box of it. The comparison itself mustn't: ">50k" typed in the box changes it while the cursor is there. */
export function useAsking(onChange: (c: Condition) => void, fresh?: boolean): { asking: boolean; turn: number; change(c: Condition): void } {
  const crm = useCrm();
  const [at, setAt] = useState<{ turn: number; asking: boolean } | null>(null);     // null until something is changed
  return { asking: at ? at.asking : !!fresh, turn: at?.turn ?? 0, change: (c) => { onChange(c); setAt((x) => ({ turn: (x?.turn ?? 0) + 1, asking: !isComplete(c, crm.evalCtx()) })); } };
}
export function OpChoice({ cond, info, onChange }: { cond: Condition; info: ColumnInfo; onChange(c: Condition): void }) {
  const options = useMemo(() => opsFor(info.type, info).map((op) => ({ id: op, label: OP_LABELS[op] ?? op })), [info]);
  const all = options.some((o) => o.id === cond.op) ? options : [{ id: cond.op, label: OP_LABELS[cond.op] ?? cond.op }, ...options];
  if (all.length === 1) return null;
  return <Choice label={`How ${info.title} compares`} className="kck-op" value={cond.op} options={all} onChange={(op) => onChange(withOp(cond, info, op))} />;
}
export function ColumnChoice({ src, cond, info, onChange }: { src: Src; cond: Condition; info: ColumnInfo | null; onChange(c: Condition): void }) {
  const crm = useCrm(), { since } = useFilterPlace();
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null), field = useRef<HTMLInputElement>(null);
  return (
    <>
      <button ref={btn} type="button" className="kck-select kck-col" aria-haspopup="dialog" aria-expanded={open} aria-label={`Attribute: ${info?.title ?? "deleted"}`} onClick={() => setOpen(true)}>
        {info ? <AttrIcon type={info.type} size={14} /> : <Icon name="alert" size={14} sw={1.75} />}<span>{info?.title ?? "Deleted attribute"}</span><Icon name="chevronDown" size={12} sw={1.75} />
      </button>
      <Pop open={open} anchorRef={btn} onClose={() => setOpen(false)} label="Attribute to filter by" initialFocus={field} width="min(300px, calc(100vw - 16px))">
        {open && <ColumnPickBody src={src} since={since} current={cond.col} inputRef={field} onDone={() => setOpen(false)} onPick={(col) => {
          const next = columnInfo(col, crm.evalCtx());
          if (!next) return;
          // the same kind of thing keeps its comparison
          const keep = info && next.type === info.type && opsFor(next.type, next).includes(cond.op) && !["select", "status", "record"].includes(next.type);
          onChange(keep ? { ...cond, col } : freshCondition(col, next));
        }} />}
      </Pop>
    </>
  );
}
