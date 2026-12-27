/* A list of email addresses and websites: what's kept out, what's hidden. */
import { useId, useState, type KeyboardEvent, type ReactNode } from "react";
import { Button, IconButton } from "../../../components/primitives";
import { count, nf } from "./bits";

/** "@Example.com " → "example.com"; null when it's neither an address nor a website. */
export function tidyAddress(raw: string): string | null {
  const t = raw.trim().toLowerCase().replace(/^mailto:/, "").replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/^\*?[@.]/, "").replace(/[/?#].*$/, "");
  return /^[^\s@,]+@[^\s@,]+\.[^\s@,.]{2,}$/.test(t) || /^(?=.{4,253}$)([\p{L}\p{N}]([\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+[\p{L}]{2,}$/u.test(t) ? t : null;
}

/** Several at once, with spaces, commas or lines between them: the ones that can go on a list, and the ones that can't. */
export function readAddresses(text: string): { good: string[]; bad: string[] } {
  const parts = text.split(/[\s,;]+/).filter(Boolean), good = parts.map(tidyAddress);
  return { good: [...new Set(good.filter((x): x is string => !!x))], bad: parts.filter((_, i) => !good[i]) };
}
export const notAddresses = (bad: string[]): string => `${bad.slice(0, 3).join(", ")} ${bad.length === 1 ? "isn't" : "aren't"} an email address or a website.`;
/** A mailbox's own list, asked for as it's connected and kept in Settings: the same words and field in both. */
export const KEEP_OUT = { label: "Keep out of this mailbox", placeholder: "name@example.com or example.com", empty: "Nothing is kept out yet.", max: 500 };
export const KEEP_OUT_SAYS = "Only you can see this list. Email with these addresses or websites never reaches the CRM from here: family, a doctor, a recruiter.";

export interface AddressListProps { /** what the list is, for the field's name */ label: string; value: string[]; /** the new list, and what's new in it; resolves to nothing when it couldn't be saved */ onChange(v: string[], fresh: string[]): Promise<unknown>; disabled: boolean; placeholder: string; empty: string; max?: number; /** what's in the field and not added yet, for a form that saves it too */ onTyping?(text: string): void }
/** Addresses and websites, added one or many at a time and taken out one by one. */
export function AddressList({ label, value, onChange, disabled, placeholder, empty, max = 5000, onTyping }: AddressListProps) {
  const [text, typed] = useState("");
  const setText = (t: string) => { typed(t); onTyping?.(t); };
  const [error, setError] = useState<ReactNode>(null), errId = useId();
  const [busy, setBusy] = useState(false);
  // one change at a time, each on top of what the last one saved
  const put = async (next: string[], fresh: string[]) => { if (busy) return undefined; setBusy(true); try { return await onChange(next, fresh); } finally { setBusy(false); } };
  const add = async () => {
    if (busy) return;
    const { good, bad } = readAddresses(text), fresh = good.filter((x) => !value.includes(x));
    if (!good.length && !bad.length) return;
    if (value.length + fresh.length > max) { setError(`It holds up to ${nf(max)}. Take some out first.`); return; }
    if (fresh.length && !(await put([...value, ...fresh], fresh))) return;
    setText(bad.join(" "));
    setError(bad.length ? notAddresses(bad) : null);
  };
  const onKey = (e: KeyboardEvent) => { if (e.key === "Enter") { e.preventDefault(); void add(); } };
  return (
    <>
      {value.length ? <ul className="kcx-plain kcx-tags">{value.map((v) => <li key={v}><span>{v}</span>{!disabled && <IconButton size="sm" icon="x" label={`Remove ${v}`} onClick={() => { void put(value.filter((x) => x !== v), []); }} />}</li>)}</ul> : <p className="kcx-hint">{empty}</p>}
      {!disabled && (
        <div className="kcx-addrow">
          <input className="kfield" aria-label={`${label}: an address or website`} aria-invalid={!!error || undefined} aria-describedby={error ? errId : undefined} placeholder={placeholder} value={text} onChange={(e) => { setText(e.target.value); setError(null); }} onKeyDown={onKey} />
          <Button disabled={!text.trim()} loading={busy} onClick={() => { void add(); }}>Add</Button>
        </div>
      )}
      {error && <p id={errId} className="kcx-error" role="alert">{error}</p>}
      {value.length > 5 && <p className="kcx-hint">{count(value.length, "entry", "entries")}</p>}
    </>
  );
}
