/* ============================================================
   KANBO CRM KIT: a date, in words or on the calendar. "next friday", "3 jan",
   "in 2 weeks" in the field; down from the field goes to the month, where
   arrows move by day and week, Page Up and Down by month, Enter chooses.
   With a time, the same field takes "tomorrow 3pm", and choosing a day leaves
   the picker open for the time. However it's left, what was typed counts:
   only Escape drops it.
   ============================================================ */
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type MutableRefObject, type RefObject } from "react";
import { addDays, addMonths, weekday } from "../../../supabase/functions/_shared/crm/time";
import { readWhen } from "../../../supabase/functions/_shared/crm/values";
import { useCrm } from "../data/store";
import { Icon } from "../../components/primitives/Icon";
import { useToast } from "../../components/Toast";
import { Pop, useCoarse, useEscape } from "./base";
import { dayText } from "./atoms";
import { momentOf, monthGrid, movingWords, parseTime, wallClock } from "./dates";
import type { DatePickerProps } from "./types";

const DAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"], DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
/** Seven days across: 32px or so for a mouse, 40 for a finger. */
export const useDateWidth = (): number | string => (useCoarse() ? "min(304px, calc(100vw - 16px))" : 288);
/** What closing without a choice comes to: words typed but not entered count, and ones that can't be read are named. */
export interface DateLeft { value: string | null; unread?: string }
/** For whoever closes the pane on a click away: `ref` goes to the pane, `take()` is the value to keep (undefined before there's a pane). */
export function useDateLeft(): { ref: MutableRefObject<(() => DateLeft) | null>; take(): string | null | undefined } {
  const { error } = useToast();
  const ref = useRef<(() => DateLeft) | null>(null);
  const take = () => { const l = ref.current?.(); if (l?.unread) error(`Kanbo can't read “${l.unread}” as a date, so nothing changed.`); return l?.value; };
  return { ref, take };
}
export interface DatePaneProps {
  value: string | null; withTime?: boolean; clearable?: boolean; min?: string; initialText?: string; label?: string;
  /** a choice was made: null clears */ onPick(v: string | null, move?: "down" | "right" | "left"): void;
  /** with a time: a day or a time was chosen, and the other may follow */ onDraft?(v: string): void;
  left?: MutableRefObject<(() => DateLeft) | null>;
  inputRef?: RefObject<HTMLInputElement>; /** the shortcuts (Today, Tomorrow…) */ quick?: boolean;
  /** filters: "45 days ago" and the like stay as words, so they move with today */ moving?: boolean;
}
export function DatePane({ value, withTime, clearable = true, min, initialText, label = "Date", onPick, onDraft, left, inputRef, quick: shortcuts = true, moving }: DatePaneProps) {
  const crm = useCrm();
  const { tz, now } = crm.evalCtx();
  const today = wallClock(now, tz).day;
  const start = value ? (withTime ? wallClock(value, tz) : { day: value.slice(0, 10), time: "" }) : { day: "", time: "" };
  const [text, setText] = useState(initialText ?? "");
  const [cursor, setCursor] = useState(start.day || today);
  const [time, setTime] = useState(start.time || "09:00");
  const [timeText, setTimeText] = useState(start.time || "09:00");
  const [bad, setBad] = useState(false);
  const own = useRef<HTMLInputElement>(null), field = inputRef ?? own, grid = useRef<HTMLDivElement>(null), means = useId();
  const days = useMemo(() => monthGrid(cursor), [cursor]);
  const toGrid = useRef(false);
  useEffect(() => { if (toGrid.current) { toGrid.current = false; grid.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus(); } }, [cursor]);

  /** what the words mean: a day, and a time when they say one */
  const meant = useMemo((): { day: string; time?: string } | null => {
    const w = text.trim() ? readWhen(text, now, tz, true) : null;
    if (w?.at) { const c = wallClock(w.at, tz); return withTime ? c : { day: c.day }; }
    return w?.date ? { day: w.date } : null;
  }, [text, now, tz, withTime]);
  useEffect(() => { if (!meant) return; setCursor(meant.day); if (meant.time) { setTime(meant.time); setTimeText(meant.time); } }, [meant]);
  const tooEarly = (d: string) => !!min && d < min.slice(0, 10);
  const words = moving && meant ? movingWords(text) : null;
  const made = (day: string, at = time) => (withTime ? momentOf(day, at, tz) : day);

  const readTime = (): string => { const t = parseTime(timeText) ?? time; setTime(t); setTimeText(t); return t; };
  /** a day from the calendar or a shortcut. With a mouse and a time, there may be more to say, so it stays open. */
  const choose = (day: string, e?: MouseEvent) => {
    if (tooEarly(day)) return;
    const v = made(day, readTime());
    if (withTime && onDraft && e && e.detail > 0) { setText(""); setCursor(day); onDraft(v); } else onPick(v, e && e.detail > 0 ? undefined : "down");
  };
  const end = (): DateLeft => {
    if (text.trim()) return words ? { value: words } : meant && !tooEarly(meant.day) ? { value: made(meant.day, meant.time) } : { value, unread: text.trim() };
    const t = parseTime(timeText);
    return { value: withTime && start.day && t && t !== start.time ? momentOf(start.day, t, tz) : value };
  };
  useEffect(() => { if (left) left.current = end; });
  const done = (move?: "down" | "right" | "left") => { const l = end(); if (l.unread) { setBad(true); field.current?.focus(); } else onPick(l.value, move); };

  const onField = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter") { e.preventDefault(); done("down"); }
    else if (e.key === "Tab" && (text.trim() || !withTime)) { e.preventDefault(); done(e.shiftKey ? "left" : "right"); }
    else if (e.key === "ArrowDown") { e.preventDefault(); grid.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus(); }
  };
  const onGrid = (e: KeyboardEvent) => {
    const to = e.key === "ArrowLeft" ? addDays(cursor, -1) : e.key === "ArrowRight" ? addDays(cursor, 1) : e.key === "ArrowUp" ? addDays(cursor, -7) : e.key === "ArrowDown" ? addDays(cursor, 7)
      : e.key === "PageUp" ? addMonths(cursor, e.shiftKey ? -12 : -1) : e.key === "PageDown" ? addMonths(cursor, e.shiftKey ? 12 : 1) : e.key === "Home" ? addDays(cursor, -weekday(cursor)) : e.key === "End" ? addDays(cursor, 6 - weekday(cursor)) : null;
    if (to) { e.preventDefault(); toGrid.current = true; setCursor(to); }
    else if ((e.key === "Backspace" || e.key === "Delete") && clearable) { e.preventDefault(); onPick(null); }
    else if (/^[a-z0-9]$/i.test(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey) { e.stopPropagation(); field.current?.focus(); }
  };
  const monday = addDays(today, 7 - weekday(today));
  const quick = [
    { label: "Today", day: today }, { label: "Tomorrow", day: addDays(today, 1) }, { label: "Next week", day: monday }, { label: "In a month", day: addMonths(today, 1) },
  ].filter((x) => !tooEarly(x.day));
  const inWords = (d: string) => dayText(d, tz, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  const month = dayText(`${cursor.slice(0, 7)}-01`, tz, { month: "long", year: "numeric" });
  const step = (n: number) => setCursor(addMonths(cursor, n));
  const early = !!meant && tooEarly(meant.day);
  return (
    <div className="kck-date">
      <div className="kck-date-top">
        <input ref={field} className="kfield kck-date-field" type="text" value={text} aria-label={`${label}, in words`} aria-invalid={bad || early || undefined} aria-describedby={bad || early ? means : undefined} autoComplete="off" spellCheck={false}
          placeholder={start.day ? dayText(start.day, tz, { weekday: "short", day: "numeric", month: "short", year: "numeric" }) : withTime ? "tomorrow 3pm, 3 Jan 09:30…" : "next friday, 3 Jan, in 2 weeks…"}
          onChange={(e) => { setText(e.target.value); setBad(false); }} onKeyDown={onField} />
        <div id={means} className="kck-date-means" aria-live="polite" data-bad={bad || early || undefined}>
          {early ? `Choose ${inWords(min!.slice(0, 10))} or later.`
            : meant ? <>{inWords(meant.day)}{withTime && ` at ${meant.time ?? time}`}{words && ", moving with today"} <kbd className="kkbd">↵</kbd></>
              : bad ? "Kanbo can't read that as a date. Try “3 Jan” or “next friday”." : null}
        </div>
      </div>
      {shortcuts && <div className="kck-date-quick" role="group" aria-label="Shortcuts">
        {quick.map((x) => <button key={x.label} type="button" className="kck-mini" onClick={(e) => choose(x.day, e)}>{x.label}</button>)}
      </div>}
      <div className="kck-date-head">
        <button type="button" className="kck-nav" aria-label="Previous month" onClick={() => step(-1)}><Icon name="chevronLeft" size={14} sw={1.75} /></button>
        <span aria-live="polite">{month}</span>
        <button type="button" className="kck-nav" aria-label="Next month" onClick={() => step(1)}><Icon name="chevronRight" size={14} sw={1.75} /></button>
      </div>
      <div ref={grid} className="kck-cal" role="grid" aria-label={month} onKeyDown={onGrid}>
        <div role="row" className="kck-cal-row">{DAYS.map((d, i) => <span key={d} role="columnheader" aria-label={DAY_NAMES[i]}>{d}</span>)}</div>
        {[0, 1, 2, 3, 4, 5].map((w) => (
          <div key={w} role="row" className="kck-cal-row">
            {days.slice(w * 7, w * 7 + 7).map((d) => (
              <button key={d} type="button" role="gridcell" className="kck-day" tabIndex={d === cursor ? 0 : -1} disabled={tooEarly(d)}
                aria-selected={d === start.day} aria-current={d === today ? "date" : undefined} data-out={d.slice(0, 7) !== cursor.slice(0, 7) || undefined} data-at={meant?.day === d || undefined}
                aria-label={inWords(d)} onClick={(e) => choose(d, e)}>{Number(d.slice(8))}</button>
            ))}
          </div>
        ))}
      </div>
      {(withTime || (clearable && value)) && (
        <div className="kck-date-foot">
          {withTime && (
            <label className="kck-date-time"><span>Time</span>
              {/* the words' day is taken as this is reached, so the time here can differ from theirs */}
              <input className="kfield" data-size="sm" value={timeText} aria-label="Time" inputMode="numeric"
                onFocus={(e) => { e.currentTarget.select(); if (meant && !early && onDraft) { onDraft(made(meant.day, meant.time)); setText(""); } }}
                onChange={(e) => setTimeText(e.target.value)}
                onBlur={() => { const was = start.time, t = readTime(); if (start.day && t !== was) onDraft?.(momentOf(start.day, t, tz)); }}
                onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); const d = start.day || cursor; if (!tooEarly(d)) onPick(made(d, readTime()), "down"); } }} />
            </label>
          )}
          {clearable && value && <button type="button" className="kck-link" onClick={() => onPick(null)}>Clear</button>}
          {withTime && <button type="button" className="kck-link" onClick={() => done()}>Done</button>}
        </div>
      )}
    </div>
  );
}

/** On a phone no keyboard slides up over the calendar: its day has the focus, and a letter from a real keyboard goes to the field. */
export function useDayFocus(box: RefObject<HTMLElement>): RefObject<HTMLElement> {
  return useState<RefObject<HTMLElement>>(() => ({ get current() { return box.current?.querySelector<HTMLElement>('.kck-day[tabindex="0"]') ?? null; } }))[0];
}
export function DatePicker({ value, onChange, anchorRef, open, onClose, withTime, label = "Date", clearable, min, initialText }: DatePickerProps) {
  const field = useRef<HTMLInputElement>(null), box = useRef<HTMLDivElement>(null);
  const touch = useCoarse(), day = useDayFocus(box);
  const { ref, take } = useDateLeft();
  useEscape(box, onClose, open);
  return (
    <Pop open={open} anchorRef={anchorRef} onClose={() => { const v = take(); if (v !== undefined && v !== value) onChange(v); onClose(); }} label={label} initialFocus={touch ? day : field} width={useDateWidth()}>
      {open && <div ref={box}><DatePane value={value} withTime={withTime} label={label} clearable={clearable} min={min} initialText={initialText} inputRef={field} left={ref} onDraft={onChange} onPick={(v) => { if (v !== value) onChange(v); onClose(); }} /></div>}
    </Pop>
  );
}
