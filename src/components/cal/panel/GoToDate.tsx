/* KANBO — Calendar: "Go to a date": a small field that says what it understood ( . , or a press on the month's name). On a phone the small month
   is under it, and the keyboard only comes up for somebody who wants to type. */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject, type RefObject } from "react";
import { dayNamed, namedWords } from "../../../lib/cal/dayNamed";
import { Popover } from "../../primitives/Popover";
import type { PanelProps } from "../parts";
import { useBusyDays } from "./busyDays";
import { MiniMonth } from "./MiniMonth";

/** what it can read, for somebody who hasn't typed yet, or typed something else */
const CAN = "12 March, next Friday, in 3 weeks, March 2026";

export function GoToDate({ open, anchorRef, onClose, ...p }: PanelProps & { open: boolean; anchorRef: RefObject<HTMLElement | null>; onClose(): void }) {
  // (focus goes back to where it was: the key can be pressed anywhere on the page)
  const before = useRef<Element | null>(null);
  useLayoutEffect(() => { if (open) before.current = document.activeElement; }, [open]);
  useEffect(() => {
    if (!open) return;
    const anchor = anchorRef.current;
    return () => { const was = before.current, now = document.activeElement; if (was instanceof HTMLElement && was !== document.body && was.isConnected && (!now || now === document.body || now === anchor)) was.focus({ preventScroll: true }); };
  }, [open, anchorRef]);
  const first = useRef<HTMLElement | null>(null);
  return (
    <Popover open={open} anchorRef={anchorRef} onClose={onClose} role="dialog" label="Go to a date" minWidth={260} initialFocus={first} className="kcp-dating">
      <Field {...p} first={first} onGo={(d, month) => { onClose(); p.onGo(d, month); }} />
    </Popover>
  );
}

function Field({ first, ...p }: PanelProps & { first: MutableRefObject<HTMLElement | null> }) {
  const [text, setText] = useState(""), says = useId(), box = useRef<HTMLFormElement>(null), busy = useBusyDays(p, p.narrow);
  const named = useMemo(() => dayNamed(text, p.today), [text, p.today]), typed = !!text.trim();
  useLayoutEffect(() => { first.current = box.current?.querySelector<HTMLElement>(p.narrow ? '.kcp-minigrid [tabindex="0"]' : "input") ?? null; }, [first, p.narrow]);
  return (
    <form ref={box} onSubmit={(e) => { e.preventDefault(); if (named) p.onGo(named.day, named.month); }}>
      <input className="kfield" aria-label="Go to a date" aria-describedby={says} aria-invalid={(typed && !named) || undefined} placeholder="A day, or a month" value={text} onChange={(e) => setText(e.target.value)} autoComplete="off" autoCapitalize="off" spellCheck={false} enterKeyHint="go" />
      <p id={says} aria-live="polite" data-read={!!named || undefined}>{named ? namedWords(named, p.today, true) : typed ? `Kanbo can’t read that as a day. Try ${CAN}.` : `For example: ${CAN}.`}</p>
      {p.narrow && <MiniMonth anchor={named?.day ?? p.anchor} days={named && !named.month ? [named.day] : p.days} today={p.today} prefs={p.prefs} busyDays={busy} onGo={p.onGo} />}
    </form>
  );
}
