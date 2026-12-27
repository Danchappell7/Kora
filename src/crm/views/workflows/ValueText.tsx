/* ============================================================
   KANBO CRM — text with values in it. A value from an earlier step sits in
   the line as a chip with its name on ("Deal › Name"), never as code. "{" or
   the button opens the list; pressing a chip says what it is, what to use
   when it's empty, and lets another take its place. What's kept is still
   plain text with {{tokens}}, which is also what copying gives.
   The browser edits the text (so undo, spelling and other keyboards work);
   this only draws it again when the value comes from somewhere else.
   ============================================================ */
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent, type MouseEvent } from "react";
import { wholeToken, type TokenFormat } from "../../../../supabase/functions/_shared/crm/tokens";
import type { TokenOption } from "../../../../supabase/functions/_shared/crm/workflow";
import { Popover } from "../../../components/primitives/Popover";
import { PickField, Picker } from "./Picker";
import { formatsFor, formatWords, tokenText, valueOptions } from "./values";

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const TOKEN = /\{\{\s*[^{}|]+?\s*(?:\|[^{}]*)?\}\}/g, NIL = /\u200b/g;
const isChip = (n: Node | null | undefined): n is HTMLElement => n instanceof HTMLElement && !!n.dataset.token;

/** The text an editable box holds, its chips as {{tokens}}. */
export function readText(box: Node): string {
  let out = "";
  const walk = (n: Node, first: boolean) => {
    if (n.nodeType === 3) { out += (n.textContent ?? "").replace(NIL, "").replace(/\u00a0/g, " "); return; }
    if (isChip(n)) { out += n.dataset.token; return; }
    if (n.nodeName === "BR") { out += "\n"; return; }
    if (!first && /^(DIV|P|LI)$/.test(n.nodeName) && !out.endsWith("\n")) out += "\n";
    n.childNodes.forEach((c, i) => walk(c, i === 0 && first));
  };
  box.childNodes.forEach((c, i) => walk(c, i === 0));
  // the browser keeps a last <br> so the caret has a line to sit on
  let last: Node | null = box.lastChild;
  while (last && last.nodeType === 3 && !(last.textContent ?? "").replace(NIL, "")) last = last.previousSibling;
  if (last?.nodeName === "BR") out = out.slice(0, -1);
  return out;
}
const chipFor = (doc: Document, token: string, words: string): HTMLElement => {
  const s = doc.createElement("span");
  s.contentEditable = "false"; s.className = "kcw-chip"; s.dataset.token = token; s.textContent = words; s.title = words;
  return s;
};
function draw(box: HTMLElement, value: string, words: (token: string) => string) {
  const doc = box.ownerDocument, bits: Node[] = [];
  const text = (t: string) => t.split("\n").forEach((line, i) => { if (i) bits.push(doc.createElement("br")); if (line) bits.push(doc.createTextNode(line)); });
  let at = 0;
  for (const m of value.matchAll(TOKEN)) { text(value.slice(at, m.index)); bits.push(chipFor(doc, m[0], words(m[0]))); at = m.index! + m[0].length; }
  text(value.slice(at));
  if (value.endsWith("\n")) bits.push(doc.createElement("br"));
  if (isChip(bits[bits.length - 1])) bits.push(doc.createTextNode("\u200b"));        // somewhere for the caret after it
  box.replaceChildren(...bits);
}
const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** What to use when a value's empty. A token's own text loses the space at its end, so what's typed is kept here. */
function Instead({ value, onChange, onDone }: { value: string; onChange(v: string): void; onDone(): void }) {
  const [text, setText] = useState(value);
  return <input className="kcw-in" value={text} placeholder="Nothing" maxLength={200} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); onDone(); } }} onChange={(e) => { setText(e.target.value); onChange(e.target.value.trim()); }} />;
}

/** A date that isn't a record's own attribute, which is written out already. */
const plainDate = (t: TokenOption | undefined): boolean => t?.kind === "date" && /^(trigger\.at|(activity\.values|answers)\.[^.]+|steps\.[^.]+\.[^.]+)$/.test(t.token);
export interface ValueTextProps {
  value: string; onChange(v: string): void; tokens: TokenOption[];
  /** a token's name as people read it */ words(path: string): string;
  /** false: it points at something that isn't there any more */ knows?(token: string): boolean;
  label: string; placeholder?: string; multiline?: boolean; disabled?: boolean;
  /** people read it: a date from a step goes in as "5 Jan 2027" */ spoken?: boolean;
}
export function ValueText({ value, onChange, tokens, words, knows, label, placeholder, multiline, disabled, spoken }: ValueTextProps) {
  const box = useRef<HTMLDivElement>(null), btn = useRef<HTMLButtonElement>(null), chipAt = useRef<HTMLElement | null>(null);
  const caret = useRef<Range | null>(null);
  const [picking, setPicking] = useState<"insert" | "swap" | null>(null);
  const [chip, setChip] = useState<string | null>(null);        // the token of the chip whose details are open
  const helpId = useId();
  // the search has the focus by the time a second "{" of "{{" lands: it's part of asking, not of the search
  useEffect(() => {
    if (picking !== "insert") return;
    const eat = (e: globalThis.KeyboardEvent) => { if (e.key === "{") { e.preventDefault(); e.stopPropagation(); } };
    window.addEventListener("keydown", eat, true);
    return () => window.removeEventListener("keydown", eat, true);
  }, [picking]);
  const name = useCallback((token: string) => { const t = wholeToken(token); return t ? words(t.path) + (t.formats ? ` (${formatWords(t.formats)})` : "") + (t.fallback ? `, or “${t.fallback}”` : "") : token; }, [words]);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    if (readText(el) !== value) draw(el, value, name);
    for (const c of el.querySelectorAll<HTMLElement>("[data-token]")) {
      const w = name(c.dataset.token!);
      if (c.textContent !== w) { c.textContent = w; c.title = w; }
      if (knows && !knows(c.dataset.token!)) c.dataset.lost = ""; else delete c.dataset.lost;
    }
  }, [value, name, knows]);

  const said = () => { const el = box.current; if (el) { const t = readText(el); if (t !== value) onChange(t); } };
  const options = useMemo(() => valueOptions(tokens, chip ?? undefined), [tokens, chip]);

  /** where typing would go now, or the end */
  const keepCaret = () => {
    const s = window.getSelection(), el = box.current;
    if (!el) return;
    if (s?.rangeCount && el.contains(s.anchorNode)) caret.current = s.getRangeAt(0).cloneRange();
    else { const r = document.createRange(); r.selectNodeContents(el); r.collapse(false); caret.current = r; }
  };
  const useCaret = () => {
    const s = window.getSelection(), el = box.current;
    if (!el || !s) return;
    el.focus();
    if (caret.current && el.contains(caret.current.startContainer)) { s.removeAllRanges(); s.addRange(caret.current); }
  };
  /** Put text (chips for its tokens) where the caret is, so that the browser's own undo knows about it. */
  const put = (text: string) => {
    const el = box.current;
    if (!el) return;
    const html = (multiline ? text : text.replace(/\s*\n\s*/g, " ")).replace(/\r/g, "").split(/(\{\{[^{}]*\}\})/).map((x) => (wholeToken(x) ? chipFor(document, x, name(x)).outerHTML : escapeHtml(x).replace(/\n/g, "<br>"))).join("");
    const withRoom = /<\/span>$/.test(html) ? `${html}\u200b` : html;
    if (!(typeof document.execCommand === "function" && document.execCommand("insertHTML", false, withRoom))) {
      const s = window.getSelection(), r = s?.rangeCount && el.contains(s.anchorNode) ? s.getRangeAt(0) : null, t = document.createElement("template");
      t.innerHTML = withRoom;
      if (r) { r.deleteContents(); r.insertNode(t.content); r.collapse(false); } else el.append(t.content);
    }
    said();
  };
  const open = () => { keepCaret(); chipAt.current = null; setChip(null); setPicking("insert"); };
  const insert = (picked: string) => {
    const at = wholeToken(picked), token = spoken && at && !at.formats && plainDate(tokens.find((t) => t.token === at.path)) ? tokenText(at.path, [{ name: "date", arg: "" }], at.fallback ?? null) : picked;
    if (picking === "swap" && chipAt.current) return swap(token);
    window.setTimeout(() => { useCaret(); put(token); }, 0);
  };
  /** the chip becomes another value, or the same one with something to fall back on; null takes it out */
  const swap = (token: string | null) => {
    const c = chipAt.current;
    if (!c?.isConnected) return;
    if (token) { c.dataset.token = token; c.textContent = name(token); } else c.remove();
    said();
  };
  const details = (c: HTMLElement) => { if (disabled) return; chipAt.current = c; setChip(c.dataset.token!); };

  /** the chip right before or after the caret */
  const beside = (dir: -1 | 1): HTMLElement | null => {
    const s = window.getSelection(), el = box.current;
    if (!s?.isCollapsed || !el || !s.anchorNode || !el.contains(s.anchorNode)) return null;
    let n: Node | null = s.anchorNode;
    if (n.nodeType === 3) {
      const t = n.textContent ?? "", rest = dir < 0 ? t.slice(0, s.anchorOffset) : t.slice(s.anchorOffset);
      if (rest.replace(NIL, "")) return null;
      n = dir < 0 ? n.previousSibling : n.nextSibling;
    } else n = n.childNodes[dir < 0 ? s.anchorOffset - 1 : s.anchorOffset] ?? null;
    while (n && n.nodeType === 3 && !(n.textContent ?? "").replace(NIL, "")) n = dir < 0 ? n.previousSibling : n.nextSibling;
    return isChip(n) ? n : null;
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing) return;
    const mod = e.metaKey || e.ctrlKey;
    if (e.key === "{" && tokens.length) { e.preventDefault(); open(); return; }
    if (mod && /^[biu]$/i.test(e.key)) { e.preventDefault(); return; }
    if (e.key === "Enter") { e.preventDefault(); if (multiline && !mod) { document.execCommand?.("insertLineBreak"); said(); } return; }
    if (e.altKey && e.key === "ArrowDown") { const c = beside(-1) ?? beside(1); if (c) { e.preventDefault(); details(c); } return; }
    if ((e.key === "Backspace" || e.key === "Delete") && !mod && !e.altKey) {
      const c = beside(e.key === "Backspace" ? -1 : 1), s = window.getSelection();
      if (!c || !s?.rangeCount) return;
      e.preventDefault();
      const r = s.getRangeAt(0).cloneRange();
      if (e.key === "Backspace") r.setStartBefore(c); else r.setEndAfter(c);
      s.removeAllRanges(); s.addRange(r);
      if (!document.execCommand?.("delete")) r.deleteContents();
      said();
    }
  };
  const copy = (e: ClipboardEvent) => {
    const s = window.getSelection();
    if (!s?.rangeCount || s.isCollapsed) return;
    e.preventDefault();
    const d = document.createElement("div");
    d.append(s.getRangeAt(0).cloneContents());
    e.clipboardData.setData("text/plain", readText(d));
    if (e.type === "cut") { document.execCommand?.("delete"); said(); }
  };
  const paste = (e: ClipboardEvent) => { e.preventDefault(); put(e.clipboardData.getData("text/plain")); };
  const onClick = (e: MouseEvent) => { const c = (e.target as Element).closest?.<HTMLElement>("[data-token]"); if (c) details(c); };
  // tokens typed or pasted as code become chips once the box is left
  const onBlur = () => { const el = box.current; if (el && [...el.childNodes].some((n) => n.nodeType === 3 && (n.textContent ?? "").match(TOKEN))) draw(el, value, name); };
  useEffect(() => { if (chip !== null && !chipAt.current?.isConnected) setChip(null); }, [value, chip]);

  const become = (next: string) => { swap(next); setChip(next); };
  const cur = chip ? wholeToken(chip) : null, how = cur?.formats?.map((f) => f.name + (f.arg ? `:${f.arg}` : "")).join("|") ?? "", ways = cur ? formatsFor(tokens.find((t) => t.token === cur.path)?.kind) : [], lost = !!chip && !!knows && !knows(chip);
  return (
    <div className="kcw-vt" data-multi={multiline || undefined} data-disabled={disabled || undefined}>
      <div ref={box} className="kcw-vt-in" role="textbox" aria-label={label} aria-multiline={multiline || undefined} aria-describedby={tokens.length ? helpId : undefined} contentEditable={!disabled} suppressContentEditableWarning tabIndex={disabled ? -1 : 0}
        data-empty={value ? undefined : ""} data-placeholder={placeholder} spellCheck={!!multiline}
        onInput={said} onKeyDown={onKeyDown} onCopy={copy} onCut={copy} onPaste={paste} onClick={onClick} onBlur={onBlur}
        onDrop={(e: DragEvent) => { e.preventDefault(); const t = e.dataTransfer.getData("text/plain"); if (t) { keepCaret(); useCaret(); put(t); } }} />
      {tokens.length > 0 && !disabled && (
        <button ref={btn} type="button" className="kcw-braces" aria-label={`Insert a value into ${label.toLowerCase()}`} title="Insert a value ({)" aria-haspopup="dialog" aria-expanded={picking === "insert"} onMouseDown={(e) => { e.preventDefault(); }} onClick={open}>{"{ }"}</button>
      )}
      {tokens.length > 0 && <span id={helpId} className="sr-only">Press the open brace key to insert a value from an earlier step.</span>}
      <Picker open={picking !== null} anchorRef={picking === "swap" ? chipAt : btn} onClose={() => { setPicking(null); if (picking === "insert") window.setTimeout(useCaret, 0); }} align={picking === "swap" ? "start" : "end"} label={`Values for ${label}`} placeholder="Search values" options={options} onPick={insert} />
      <Popover open={!!cur && picking === null} anchorRef={chipAt} onClose={() => { setChip(null); window.setTimeout(() => { if (document.activeElement === document.body) box.current?.focus(); }, 0); }} role="dialog" label={cur ? words(cur.path) : ""} style={{ width: 280 }}>
        {cur && (
          <div className="kcw-vt-pop">
            <b>{words(cur.path)}</b>
            {lost && <p className="kcw-f-err">This isn't there any more. Choose another value.</p>}
            <label className="kcw-f"><span className="kcw-f-label">If it's empty, use</span>
              <Instead key={cur.path} value={cur.fallback ?? ""} onDone={() => { setChip(null); box.current?.focus(); }} onChange={(v) => { become(tokenText(cur.path, cur.formats, v)); }} /></label>
            {ways.length > 0 && !lost && <div className="kcw-f"><span className="kcw-f-label">Write it as</span>
              <PickField label="Write it as" shown={cur.formats ? cap(formatWords(cur.formats)) : "As it is"} prompt="As it is" options={[{ id: "", label: "As it is", on: !cur.formats }, ...ways.map((w) => ({ id: w.value, label: w.label, hint: w.example, on: how === w.value }))]}
                onPick={(v) => { const [name, arg = ""] = v.split(":"); become(tokenText(cur.path, v ? [{ name: name as TokenFormat["name"], arg }] : undefined, cur.fallback)); }} /></div>}
            <div className="kcw-act">
              {tokens.length > 0 && <button type="button" className="kbtn" data-variant="secondary" data-size="sm" onClick={() => setPicking("swap")}><span className="kbtn-label">Change value</span></button>}
              <button type="button" className="kbtn" data-variant="ghost" data-size="sm" onClick={() => { swap(null); setChip(null); box.current?.focus(); }}><span className="kbtn-label">Take it out</span></button>
            </div>
          </div>
        )}
      </Popover>
    </div>
  );
}
