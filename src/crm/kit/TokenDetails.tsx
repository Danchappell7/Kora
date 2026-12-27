/* KANBO CRM KIT: what a value in a text is, what to say when it's empty, and the way to swap or remove it. */
import { useRef, useState, type RefObject } from "react";
import { Button } from "../../components/primitives";
import { Pop, stop, useEscape } from "./base";
import { braces } from "./tokens";

export interface TokenDetailsProps {
  open: boolean; anchorRef: RefObject<HTMLElement>; label: string; token: string; fallback?: string; /** not a value Kanbo knows here */ strange?: boolean;
  /** the words to use when it's empty; "" for none */ onWords(words: string): void; onSwap?(): void; onRemove(): void;
  /** put away, with the cursor back in the text */ onClose(): void;
}
export function TokenDetails({ open, anchorRef, label, onClose, ...p }: TokenDetailsProps) {
  const field = useRef<HTMLInputElement>(null);
  const left = useRef<(() => void) | null>(null);           // a click away keeps the words typed
  return (
    <Pop open={open} anchorRef={anchorRef} onClose={() => { left.current?.(); onClose(); }} label={label} initialFocus={field} width="min(300px, calc(100vw - 16px))">
      {open && <Details key={p.token} {...p} label={label} field={field} left={left} onClose={onClose} />}
    </Pop>
  );
}
function Details({ label, token, fallback = "", strange, onWords, onSwap, onRemove, onClose, field, left }: Omit<TokenDetailsProps, "open" | "anchorRef"> & { field: RefObject<HTMLInputElement>; left: { current: (() => void) | null } }) {
  const [words, setWords] = useState(fallback);
  const box = useRef<HTMLDivElement>(null);
  const save = () => { if (words.trim() !== fallback) onWords(words); };
  left.current = save;
  useEscape(box, onClose);
  return (
    <div ref={box} className="kck-tokd" onKeyDown={stop}>
      <div className="kck-tokd-name">{strange ? braces(token) : label}</div>
      {strange && <p className="kck-tip">Kanbo doesn't know this one, so it always comes out as the words below.</p>}
      <label>{strange ? "Say this" : "If there isn't one, say"}
        <input ref={field} className="kfield" value={words} placeholder={/first_name$/.test(token) ? "there" : "Nothing"} autoComplete="off" onChange={(e) => setWords(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); save(); onClose(); } }} />
      </label>
      <div className="kck-tokd-foot">
        <span>{onSwap && <button type="button" className="kck-link" onClick={onSwap}>Change</button>}<button type="button" className="kck-link" data-danger="" onClick={onRemove}>Remove</button></span>
        <Button size="sm" variant="primary" onClick={() => { save(); onClose(); }}>Done</Button>
      </div>
    </div>
  );
}
