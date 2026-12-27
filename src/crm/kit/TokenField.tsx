/* ============================================================
   KANBO CRM KIT: text with {{tokens}}. A real input (so labels, undo, spell
   check and paste all behave) over a copy of its text that paints the tokens.
   A token reads as its name ("First name"); pressing it, or ⌥↓ beside it, says
   what to use when there isn't one. "{" or the button opens the list and what
   you type narrows it. A token moves and goes as one letter; one Kanbo doesn't
   know is underlined and named. With `rich` it's RichField instead.
   ============================================================ */
import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject, type UIEvent } from "react";
import { flushSync } from "react-dom";
import type { Attribute, Id } from "../../../supabase/functions/_shared/crm/types";
import type { Crm } from "../contracts";
import { Pop, stop, useEscape } from "./base";
import { PickList, type PickItem } from "./PickList";
import { RichField } from "./RichField";
import { TokenDetails } from "./TokenDetails";
import { braces, tokenParts, tokenTest, tokenWords, withWords } from "./tokens";
import type { TokenDef, TokenFieldProps } from "./types";
export { tokenParts, tokenTest };

const either = (all: string[]) => all.length < 2 ? all.join("") : `${all.slice(0, -1).join(", ")} or ${all[all.length - 1]}`;

export function TokenField(p: TokenFieldProps) { return p.rich ? <RichField {...p} /> : <PlainField {...p} />; }

function PlainField({ value, onChange, tokens, multiline, placeholder, label, rows = 6, disabled }: TokenFieldProps) {
  const field = useRef<HTMLInputElement & HTMLTextAreaElement>(null), paint = useRef<HTMLDivElement>(null), btn = useRef<HTMLButtonElement>(null), search = useRef<HTMLInputElement>(null), pop = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const range = useRef({ from: value.length, to: value.length });      // where a chosen token goes
  const noteId = useId();
  const knows = useMemo(() => tokenTest(tokens), [tokens]);
  const parts = useMemo(() => tokenParts(value), [value]);
  const strange = useMemo(() => parts.filter((p) => p.token && !knows(p.token)), [parts, knows]);
  const blank = [...new Set(strange.filter((p) => !p.fallback).map((p) => p.token!))], always = strange.filter((p, i) => p.fallback && strange.findIndex((x) => x.text === p.text) === i);
  const items = useMemo<PickItem[]>(() => tokens.map((t) => ({ id: t.token, label: t.label, keywords: t.token.replace(/[._]/g, " "), group: t.group })), [tokens]);

  const spans = useMemo(() => { let at = 0; return parts.map((p) => { const from = at; at += p.text.length; return { ...p, from, to: at }; }); }, [parts]);
  /** the token pressed or beside the cursor, whose words are being set */
  const [about, setAbout] = useState<{ from: number; to: number } | null>(null);
  const mine = about ? spans.find((s) => s.token && s.from === about.from) : undefined;
  const chip = useRef<HTMLElement | null>(null), over = useRef<number | null>(null);
  const details = (s: { from: number; to: number }) => { if (disabled) return; chip.current = paint.current?.querySelector<HTMLElement>(`[data-at="${s.from}"]`) ?? null; setAbout({ from: s.from, to: s.to }); };
  // a token that breaks over two lines can't show its name in one place: it shows itself
  useLayoutEffect(() => { paint.current?.querySelectorAll<HTMLElement>("mark").forEach((m) => { if (m.getClientRects && m.getClientRects().length > 1) m.dataset.split = ""; else delete m.dataset.split; }); }, [value]);
  /** the cursor is never inside a token: it goes to the nearer end, and a press there is a press on the token */
  const onSelect = (e: { currentTarget: HTMLInputElement | HTMLTextAreaElement }) => {
    const f = e.currentTarget, a = f.selectionStart ?? 0, b = f.selectionEnd ?? a;
    if (a !== b) return;
    const s = spans.find((x) => x.token && a > x.from && a < x.to);
    if (!s) return;
    over.current = s.from;
    const n = a - s.from < s.to - a ? s.from : s.to;
    f.setSelectionRange(n, n);
  };
  const onClick = () => { const s = over.current === null ? undefined : spans.find((x) => x.token && x.from === over.current); over.current = null; if (s) details(s); };

  const sync = (e?: UIEvent) => { const p = paint.current, f = (e?.currentTarget as HTMLElement | undefined) ?? field.current; if (p && f) { p.scrollTop = f.scrollTop; p.scrollLeft = f.scrollLeft; } };
  useLayoutEffect(() => sync(), [value]);
  const caretTo = (n: number) => { const f = field.current; if (f) { f.focus(); f.setSelectionRange(n, n); } };
  const replace = (from: number, to: number, text: string) => {
    const f = field.current;
    // typed in by the browser where it can be, so its undo has it
    if (f) { f.focus(); f.setSelectionRange(from, to); try { if (typeof document.execCommand === "function" && document.execCommand(text ? "insertText" : "delete", false, text)) { caretTo(from + text.length); return; } } catch { /* by hand, then */ } }
    flushSync(() => onChange(value.slice(0, from) + text + value.slice(to)));
    caretTo(from + text.length);
  };

  const show = (from: number, to: number) => { range.current = { from, to }; setOpen(true); };
  const close = useCallback(() => setOpen(false), []);
  const insert = (token: string) => { setOpen(false); replace(range.current.from, range.current.to, `{{${token}}}`); };
  useEscape(pop, () => { setOpen(false); caretTo(range.current.to); }, open);

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement & HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    const f = e.currentTarget, a = f.selectionStart ?? 0, b = f.selectionEnd ?? a;
    if (e.key === "{" && tokens.length) {
      e.preventDefault();
      const from = value[a - 1] === "{" ? a - 1 : a;
      show(from, b);
      return;
    }
    if (e.altKey && e.key === "ArrowDown" && a === b) { const s = spans.find((x) => x.token && (x.to === a || x.from === a)); if (s) { e.preventDefault(); e.stopPropagation(); details(s); } return; }
    if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && !e.metaKey && !e.ctrlKey && !e.altKey) {
      // past a token in one step, as past a letter; ⇧ takes it in
      const right = e.key === "ArrowRight", back = f.selectionDirection === "backward", head = back ? a : b, anchor = back ? b : a;
      if (!e.shiftKey && a !== b) return;
      const s = spans.find((x) => x.token && (right ? x.from === head : x.to === head));
      if (!s) return;
      e.preventDefault();
      const to = right ? s.to : s.from;
      if (!e.shiftKey) f.setSelectionRange(to, to); else f.setSelectionRange(Math.min(anchor, to), Math.max(anchor, to), to < anchor ? "backward" : "forward");
      return;
    }
    if (a !== b || (e.key !== "Backspace" && e.key !== "Delete") || e.metaKey || e.ctrlKey || e.altKey) return;
    let at = 0;
    for (const p of parts) {
      const end = at + p.text.length;
      if (p.token && (e.key === "Backspace" ? a > at && a <= end : a >= at && a < end)) { e.preventDefault(); replace(at, end, ""); return; }
      at = end;
    }
  };
  const common = {
    ref: field, className: "kfield kck-tok-input", value, placeholder, "aria-label": label, "aria-describedby": strange.length ? noteId : undefined, onKeyDown, onSelect, onClick, onMouseDown: () => { over.current = null; }, readOnly: disabled || undefined, onScroll: sync, autoComplete: "off", "data-focus-ring": "none",
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange(e.target.value),
  };
  return (
    <div className="kck-tok" data-multi={multiline || undefined}>
      <div className="kck-tok-box">
        {multiline ? <textarea {...common} rows={rows} spellCheck /> : <input {...common} type="text" />}
        <div ref={paint} className="kck-tok-paint" aria-hidden="true">
          {spans.map((p, i) => p.token
            ? <mark key={i} data-at={p.from} data-strange={!knows(p.token) || undefined}>{p.text}{knows(p.token) && <b>{tokenWords(p.token, tokens)}{p.fallback ? ` or ${p.fallback}` : ""}</b>}</mark>
            : <span key={i}>{p.text}</span>)}{"\u200b"}
        </div>
        {tokens.length > 0 && !disabled && (
          // (not a stop for Tab, as beside a formatted box: Tab from an email's subject goes to its message, and "{" opens this from the keys)
          <button ref={btn} type="button" tabIndex={-1} className="kck-tok-btn" aria-label={`Insert a value into ${label.toLowerCase()}`} title="Insert a value ({)" aria-haspopup="dialog" aria-expanded={open}
            onMouseDown={(e) => { e.preventDefault(); const f = field.current; range.current = f && document.activeElement === f ? { from: f.selectionStart ?? value.length, to: f.selectionEnd ?? value.length } : { from: value.length, to: value.length }; }}
            onClick={() => { if (range.current.from > value.length) range.current = { from: value.length, to: value.length }; setOpen(true); }}>{"{ }"}</button>
        )}
      </div>
      {strange.length > 0 && (
        <div id={noteId} className="kck-tok-note">
          {blank.length > 0 && <div>Kanbo doesn't know {either(blank.map(braces))}, so {blank.length > 1 ? "they" : "it"} will come out blank.</div>}
          {always.map((p) => <div key={p.text}>Kanbo doesn't know {braces(p.token!)}, so it will always say “{p.fallback}”.</div>)}
        </div>
      )}
      <Pop open={open} anchorRef={btn as RefObject<HTMLElement>} onClose={close} align="end" label="Insert a value" initialFocus={search} width="min(300px, calc(100vw - 16px))">
        <div ref={pop} onKeyDown={stop}>{open && <PickList label="Values" placeholder="Search values" items={items} inputRef={search} onPick={(i) => insert(i.id)} onTab={(_s, i) => { if (i) insert(i.id); else { setOpen(false); caretTo(range.current.to); } }} />}</div>
      </Pop>
      <TokenDetails open={!!mine} anchorRef={chip as RefObject<HTMLElement>} token={mine?.token ?? ""} label={mine?.token ? tokenWords(mine.token, tokens) : "Value"} fallback={mine?.fallback} strange={!!mine?.token && !knows(mine.token)}
        onWords={(w) => { if (mine?.token) replace(mine.from, mine.to, withWords(mine.token, w)); }}
        onSwap={() => { if (!mine) return; setAbout(null); show(mine.from, mine.to); }}
        onRemove={() => { if (!mine) return; setAbout(null); replace(mine.from, mine.to, ""); }}
        onClose={() => { const at = mine?.from; setAbout(null); if (at !== undefined) window.setTimeout(() => { const v = field.current?.value ?? "", t = tokenParts(v.slice(at))[0]; caretTo(at + (t?.token ? t.text.length : 0)); }, 0); }} />
    </div>
  );
}

/** Everything about a record a message can use: its own attributes, one step through each relationship, and who owns it. */
export function tokensFor(crm: Crm, objectId: Id): TokenDef[] {
  const object = crm.object(objectId);
  if (!object) return [];
  const out: TokenDef[] = [];
  const SKIP = new Set<Attribute["type"]>(["interaction", "strength"]);
  const own = (id: Id, group: string, path = "", lead = "", inner = false) => {
    const put = (token: string, label: string) => out.push({ token: path + token, label: lead + label, group });
    const attrs = crm.attrsOf({ objectId: id });
    if (attrs.some((a) => a.type === "name")) { put("first_name", "First name"); put("last_name", "Last name"); put("full_name", "Full name"); }
    for (const a of attrs) {
      if (SKIP.has(a.type) || a.type === "name") continue;
      if (a.type === "user") {
        if (inner) continue;
        put(`${a.slug}.name`, `${a.title} › Name`); put(`${a.slug}.first_name`, `${a.title} › First name`); put(`${a.slug}.email`, `${a.title} › Email`);
      } else if (a.type === "record") { if (!inner) put(a.slug, a.title); }
      else put(a.slug, a.title);
    }
  };
  own(objectId, object.singular);
  for (const a of crm.attrsOf({ objectId })) {
    const target = a.type === "record" ? a.config.objects?.[0] : undefined;
    if (target && crm.object(target)) own(target, a.title, `${a.slug}.`, `${a.title} › `, true);
  }
  return out;
}
