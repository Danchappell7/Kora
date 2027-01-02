/* KANBO — Calendar: a title that grows with its words. Enter keeps what's being filled in. */
import { useLayoutEffect, useRef, type KeyboardEvent, type RefObject } from "react";
export function Title({ value, onChange, onEnter, label = "Title", placeholder = "Title", box, autoFocus }: { value: string; onChange(v: string): void; onEnter(): void; label?: string; placeholder?: string; box?: RefObject<HTMLTextAreaElement>; autoFocus?: boolean }) {
  const own = useRef<HTMLTextAreaElement>(null), ref = box ?? own;
  useLayoutEffect(() => { const el = ref.current; if (!el) return; el.style.height = "auto"; el.style.height = `${el.scrollHeight}px`; }, [value, ref]);
  // (words that are there already: what's typed goes after them)
  useLayoutEffect(() => { const el = ref.current; if (el && autoFocus) el.setSelectionRange(el.value.length, el.value.length); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const key = (e: KeyboardEvent) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); onEnter(); } };
  return <textarea ref={ref} rows={1} dir="auto" className="kcp-title" aria-label={label} placeholder={placeholder} value={value} autoFocus={autoFocus} onChange={(e) => onChange(e.target.value.replace(/\n/g, " "))} onKeyDown={key} />;
}
