/* ============================================================
   KANBO CRM KIT: an email's words with their formatting: bold, italic,
   links and lists, with {{tokens}} as chips. The browser edits the text (so
   undo, spelling and phone keyboards work); what's typed or pasted is read
   back through cleanMailHtml, which is also what the server keeps, and the
   plain text goes with it every time.
     ⌘B bold · ⌘I italic · ⌘K link · ⌘⇧8 bullets · ⌘⇧7 numbers · "- " and
     "1. " start a list · { a value · ⌥↓ beside a value says what it is
   ============================================================ */
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type FormEvent, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from "react";
import { cleanHref, cleanMailHtml, escapeHtml, mailHtmlText, textToMailHtml } from "../../../supabase/functions/_shared/crm/mailHtml";
import { Button } from "../../components/primitives";
import { Icon } from "../../components/primitives/Icon";
import { Pop, cx, isMac, stop, useEscape } from "./base";
import { PickList, type PickItem } from "./PickList";
import { TokenDetails } from "./TokenDetails";
import { braces, tokenParts, tokenTest, tokenWords, withWords } from "./tokens";
import type { TokenFieldProps } from "./types";
import { closedMark } from "../views/record/noteMarks";

const NIL = /[\u200b\ufeff]/g;
const isChip = (n: Node | null | undefined): n is HTMLElement => n instanceof HTMLElement && n.dataset.token !== undefined;

/** Between two paragraphs or a list's lines: how the code is laid out, and neither words nor a line. */
const layout = (n: Text): boolean => !/[^ \t\r\n]/.test(n.data) && !!(n.previousSibling || n.nextSibling) && [n.previousSibling, n.nextSibling].every((x) => !x || /^(?:P|UL|OL|LI|BLOCKQUOTE)$/.test(x.nodeName));
const textsOf = (root: Node): Text[] => { const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), out: Text[] = []; while (walk.nextNode()) out.push(walk.currentNode as Text); return out; };

/** What the box holds, as an email may carry it, with chips as their {{tokens}}. */
export function readRich(box: Node): string {
  const copy = box.cloneNode(true) as HTMLElement;
  copy.querySelectorAll<HTMLElement>("[data-token]").forEach((c) => c.replaceWith(c.dataset.token!));
  // the box keeps a line begun with Shift+Enter as the bare character, which an email shows as a space
  for (const n of textsOf(copy)) if (n.data.includes("\n")) n.replaceWith(...(layout(n) ? [] : n.data.split("\n").flatMap((x, i) => (i ? [document.createElement("br"), x] : [x]))));
  return cleanMailHtml(copy.innerHTML.replace(NIL, ""));
}
/** The other way: clean HTML as the box's own nodes, tokens as chips. */
function nodesOf(html: string, chip: (token: string) => HTMLElement): DocumentFragment {
  const t = document.createElement("template");
  t.innerHTML = cleanMailHtml(html);
  for (const n of textsOf(t.content)) {
    if (layout(n)) { n.remove(); continue; }
    const parts = tokenParts(n.data);
    if (!parts.some((p) => p.token)) continue;
    const bits = parts.map((p): Node => (p.token ? chip(p.text) : document.createTextNode(p.text)));
    if (isChip(bits[bits.length - 1])) bits.push(document.createTextNode("\u200b"));       // somewhere for the cursor after it
    n.replaceWith(...bits);
  }
  return t.content;
}
const run = (command: string, value?: string): boolean => { try { return typeof document.execCommand === "function" && document.execCommand(command, false, value); } catch { return false; } };
const ask = (command: string): boolean => { try { return typeof document.queryCommandState === "function" && document.queryCommandState(command); } catch { return false; } };

type Mark = "bold" | "italic" | "insertUnorderedList" | "insertOrderedList";
const M = isMac ? "⌘" : "Ctrl+";
const TOOLS: { id: Mark; label: string; hint: string; face: ReactNode }[] = [
  { id: "bold", label: "Bold", hint: `${M}B`, face: <b aria-hidden="true">B</b> },
  { id: "italic", label: "Italic", hint: `${M}I`, face: <i aria-hidden="true">I</i> },
  { id: "insertUnorderedList", label: "Bulleted list", hint: isMac ? "⌘⇧8" : "Ctrl+Shift+8", face: <Icon name="list" size={16} sw={1.75} /> },
  { id: "insertOrderedList", label: "Numbered list", hint: isMac ? "⌘⇧7" : "Ctrl+Shift+7", face: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M10 6h11M10 12h11M10 18h11M3.5 4.5L5 3.5V9M3.5 9h3M3.5 15.2c.6-1.4 3-1 2.8.5-.1 1.1-1.8 1.8-2.8 3.3h3" /></svg> },
];

export function RichField({ value, html, onChange, tokens, placeholder, label, rows = 6, disabled }: TokenFieldProps) {
  const box = useRef<HTMLDivElement>(null), bar = useRef<HTMLDivElement>(null), btn = useRef<HTMLButtonElement>(null), spot = useRef<HTMLSpanElement>(null), search = useRef<HTMLInputElement>(null), pop = useRef<HTMLDivElement>(null);
  const last = useRef<{ text: string; html: string } | null>(null);          // what this field said last, so it isn't drawn over its own words
  const kept = useRef<Range | null>(null), chipAt = useRef<HTMLElement | null>(null);
  const [open, setOpen] = useState<"values" | "swap" | null>(null);
  const [chip, setChip] = useState<string | null>(null);
  const [link, setLink] = useState<{ href: string; words: string | null; had: boolean } | null>(null);
  const [on, setOn] = useState<Record<string, boolean>>({});
  const [empty, setEmpty] = useState(true);
  const noteId = useId();
  const knows = useMemo(() => tokenTest(tokens), [tokens]);
  const strange = useMemo(() => [...new Set(tokenParts(value).filter((p) => p.token && !knows(p.token)).map((p) => p.token!))], [value, knows]);

  const dress = useCallback((c: HTMLElement) => {
    const p = tokenParts(c.dataset.token ?? "")[0];
    if (c.contentEditable !== "false") c.contentEditable = "false";
    if (!p?.token) return;
    const known = knows(p.token), words = known ? tokenWords(p.token, tokens) : braces(p.token), face = p.fallback ? `${words}, or “${p.fallback}”` : words;
    if (c.textContent !== face) c.textContent = face;
    c.title = known ? `${words}. Press it to say what to use when there isn't one (${isMac ? "⌥↓" : "Alt+↓"}).` : "Kanbo doesn't know this one";
    if (known) delete c.dataset.strange; else c.dataset.strange = "";
  }, [knows, tokens]);
  const make = useCallback((token: string): HTMLElement => {
    const s = document.createElement("span");
    s.contentEditable = "false"; s.className = "kck-rich-chip"; s.dataset.token = token;
    dress(s);
    return s;
  }, [dress]);
  const look = useCallback(() => { const el = box.current; setEmpty(!!el && !el.textContent?.replace(NIL, "") && !el.querySelector("li,[data-token]")); }, []);

  // words from outside (a template, a draft, Kanbo AI): drawn. This field's own words coming back: left as they are.
  const incoming = html || textToMailHtml(value);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const mine = last.current && (incoming === last.current.html || (!html && value === last.current.text));
    // (nothing yet: an empty paragraph, so the first line is one like the rest)
    if (!mine) { el.replaceChildren(nodesOf(incoming, make)); if (!el.firstChild) el.innerHTML = "<p><br></p>"; last.current = { text: value, html: incoming }; }
    el.querySelectorAll<HTMLElement>("[data-token]").forEach(dress);
    look();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [incoming, value, make, dress, look]);

  const said = () => {
    const el = box.current;
    if (!el) return;
    // (undo brings chips back as the browser first had them)
    el.querySelectorAll<HTMLElement>("[data-token]").forEach((c) => { if (c.contentEditable !== "false") dress(c); });
    look();
    const next = readRich(el), text = next ? mailHtmlText(next) : "";
    if (last.current?.html === next) return;
    last.current = { text, html: next };
    onChange(text, next);
  };

  /* ---- the cursor ---- */
  const inside = (): Range | null => { const s = window.getSelection(), el = box.current; return s?.rangeCount && el && el.contains(s.anchorNode) && el.contains(s.focusNode) ? s.getRangeAt(0) : null; };
  const keep = () => {
    const r = inside(), el = box.current;
    if (r) kept.current = r.cloneRange();
    else if (el && !(kept.current && el.contains(kept.current.startContainer))) { const end = document.createRange(); end.selectNodeContents(el.lastElementChild ?? el); end.collapse(false); kept.current = end; }
  };
  const back = () => {
    const el = box.current, s = window.getSelection();
    if (!el || !s) return;
    el.focus({ preventScroll: true });
    if (kept.current && el.contains(kept.current.startContainer)) { s.removeAllRanges(); s.addRange(kept.current); }
  };
  const later = (fn: () => void) => window.setTimeout(() => { back(); fn(); }, 0);
  const marks = useCallback(() => {
    if (!inside()) return;
    const next = { bold: ask("bold"), italic: ask("italic"), insertUnorderedList: ask("insertUnorderedList"), insertOrderedList: ask("insertOrderedList"), link: !!linkHere() };
    setOn((was) => (Object.entries(next).every(([k, v]) => !!was[k] === v) ? was : next));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { document.addEventListener("selectionchange", marks); return () => document.removeEventListener("selectionchange", marks); }, [marks]);
  useEffect(() => { run("defaultParagraphSeparator", "p"); run("styleWithCSS", "false"); }, []);

  /** HTML where the cursor is, in a way the browser's undo knows about */
  const put = (fragment: DocumentFragment) => {
    const el = box.current;
    if (!el) return;
    const t = document.createElement("div");
    t.append(fragment);
    // (a chip that can't be edited yet would be put outside the paragraph: it's locked once it's in)
    t.querySelectorAll("[data-token]").forEach((c) => c.removeAttribute("contenteditable"));
    // (Chrome takes the first span put into a list line apart, leaving a value's name as plain words: it isn't first)
    const at = inside()?.startContainer;
    if (isChip(t.firstChild) && (at instanceof Element ? at : at?.parentElement)?.closest("li")) t.prepend("\u200b");
    if (!run("insertHTML", t.innerHTML)) {
      const r = inside();
      if (r) { r.deleteContents(); r.insertNode(fragmentOf(t)); r.collapse(false); } else (el.lastElementChild ?? el).append(fragmentOf(t));
    }
    el.querySelectorAll<HTMLElement>("[data-token]").forEach(dress);
    said();
  };
  const fragmentOf = (t: HTMLElement) => { const f = document.createDocumentFragment(); f.append(...t.childNodes); return f; };
  const mark = (id: Mark) => {
    const el = box.current;
    if (!el || disabled) return;
    if (!inside()) { keep(); back(); }
    if (!el.firstChild) el.innerHTML = "<p><br></p>";
    run(id); said(); marks();
  };

  /* ---- values ---- */
  const items = useMemo<PickItem[]>(() => tokens.map((t) => ({ id: t.token, label: t.label, keywords: t.token.replace(/[._]/g, " "), group: t.group })), [tokens]);
  const values = () => { keep(); setOpen("values"); };
  const shut = () => { setOpen(null); later(() => {}); };
  const pick = (token: string) => {
    const swap = open === "swap" ? chipAt.current : null;
    setOpen(null);
    later(() => {
      if (swap?.isConnected) { swap.dataset.token = withWords(token, tokenParts(swap.dataset.token ?? "")[0]?.fallback); dress(swap); after(swap); said(); return; }
      const f = document.createDocumentFragment();
      f.append(make(braces(token)), "\u200b");
      put(f);
    });
  };
  const after = (n: Node) => { const s = window.getSelection(), r = document.createRange(); r.setStartAfter(n); r.collapse(true); s?.removeAllRanges(); s?.addRange(r); kept.current = r.cloneRange(); };
  const details = (c: HTMLElement) => { if (disabled) return; chipAt.current = c; after(c); setChip(c.dataset.token!); };
  const shownChip = chip ? tokenParts(chip)[0] : undefined;
  /** the chip right beside the cursor */
  const beside = (dir?: -1 | 1): HTMLElement | null => {
    const r = inside();
    if (!r?.collapsed) return null;
    const step = (dir: -1 | 1): HTMLElement | null => {
      let n: Node | null = r.startContainer;
      if (n.nodeType === 3) {
        const t = (n as Text).data;
        if ((dir < 0 ? t.slice(0, r.startOffset) : t.slice(r.startOffset)).replace(NIL, "")) return null;
        n = dir < 0 ? n.previousSibling : n.nextSibling;
      } else n = n.childNodes[dir < 0 ? r.startOffset - 1 : r.startOffset] ?? null;
      while (n && n.nodeType === 3 && !(n as Text).data.replace(NIL, "")) n = dir < 0 ? n.previousSibling : n.nextSibling;
      return isChip(n) ? n : null;
    };
    return dir ? step(dir) : step(-1) ?? step(1);
  };

  /* ---- links ---- */
  function linkHere(): HTMLAnchorElement | null {
    const r = inside(), n = r?.commonAncestorContainer;
    return ((n instanceof Element ? n : n?.parentElement) ?? null)?.closest<HTMLAnchorElement>("a") ?? null;
  }
  const askLink = () => {
    if (disabled) return;
    if (!inside()) { keep(); back(); }
    const a = linkHere(), s = window.getSelection();
    if (a && s) { const r = document.createRange(); r.selectNodeContents(a); s.removeAllRanges(); s.addRange(r); }
    keep();
    const r = kept.current, el = box.current, frame = el?.parentElement?.getBoundingClientRect();
    // the panel opens from the words themselves
    const at = r && typeof r.getBoundingClientRect === "function" ? r.getBoundingClientRect() : null;
    if (spot.current && frame && at && (at.width || at.height)) { spot.current.style.left = `${at.left - frame.left}px`; spot.current.style.top = `${at.top - frame.top}px`; spot.current.style.height = `${at.height}px`; }
    const said = r?.toString() ?? "";
    setLink({ href: a?.getAttribute("href") ?? (cleanHref(said) && /\S+\.\S+/.test(said) ? said.trim() : ""), words: !a && (!r || r.collapsed) ? "" : null, had: !!a });
  };
  const setHref = (href: string, words: string | null) => {
    setLink(null);
    later(() => {
      if (words === null) { if (!run("createLink", href)) wrap(href); said(); return; }
      const f = document.createDocumentFragment(), a = document.createElement("a");
      a.href = href; a.textContent = words.trim() || href.replace(/^(https?:\/\/|mailto:)/i, "").replace(/\/$/, "");
      f.append(a, "\u200b");
      put(f);
    });
  };
  const wrap = (href: string) => { const r = inside(); if (!r || r.collapsed) return; const a = document.createElement("a"); a.href = href; a.append(r.extractContents()); r.insertNode(a); };
  const unlink = () => { setLink(null); later(() => { const a = linkHere(); if (!run("unlink") && a) a.replaceWith(...a.childNodes); said(); }); };

  /* ---- typing and pasting ---- */
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing || disabled) return;
    const mod = e.metaKey || e.ctrlKey, k = e.key.toLowerCase(), take = () => { e.preventDefault(); e.stopPropagation(); };
    if (e.key === "{" && tokens.length) { take(); values(); }
    else if (e.altKey && e.key === "ArrowDown") { const c = beside(); if (c) { take(); details(c); } }
    else if ((e.key === "Backspace" || e.key === "Delete" || e.key === "ArrowLeft" || e.key === "ArrowRight") && !mod && !e.altKey && !e.shiftKey) {
      // a value goes, and is passed, in one press
      const back = e.key === "Backspace" || e.key === "ArrowLeft", c = beside(back ? -1 : 1), s = window.getSelection();
      if (!c || !s) return;
      take();
      const r = inside()!;
      if (e.key.startsWith("Arrow")) { if (back) r.setStartBefore(c); else r.setStartAfter(c); r.collapse(true); s.removeAllRanges(); s.addRange(r); return; }
      if (back) r.setStartBefore(c); else r.setEndAfter(c);
      s.removeAllRanges(); s.addRange(r);
      if (!run("delete")) r.deleteContents();
      said();
    }
    else if (mod && !e.altKey && !e.shiftKey && k === "b") { take(); mark("bold"); }
    else if (mod && !e.altKey && !e.shiftKey && k === "i") { take(); mark("italic"); }
    else if (mod && !e.altKey && !e.shiftKey && k === "k") { take(); askLink(); }
    else if (mod && e.shiftKey && (e.code === "Digit8" || e.code === "Digit7")) { take(); mark(e.code === "Digit8" ? "insertUnorderedList" : "insertOrderedList"); }
    else if (e.key === " " && !mod && !e.altKey) {
      // "- " or "1. " at the start of a line begins a list
      const r = inside(), n = r?.startContainer;
      if (!r?.collapsed || n?.nodeType !== 3 || n.previousSibling || (n.parentElement !== box.current && n.parentElement?.tagName !== "P")) return;
      const lead = (n as Text).data.slice(0, r.startOffset).replace(NIL, ""), kind: Mark | null = /^[-*•]$/.test(lead) ? "insertUnorderedList" : /^1[.)]$/.test(lead) ? "insertOrderedList" : null;
      if (!kind) return;
      take();
      const s = window.getSelection()!, all = document.createRange();
      all.setStart(n, 0); all.setEnd(n, r.startOffset); s.removeAllRanges(); s.addRange(all);
      run("delete"); mark(kind);
    }
  };
  const onPaste = (e: ClipboardEvent<HTMLDivElement>) => {
    e.preventDefault(); e.stopPropagation();
    const text = e.clipboardData.getData("text/plain"), rich = e.clipboardData.getData("text/html"), r = inside(), href = /^\S+$/.test(text.trim()) && /^(https?:\/\/|mailto:)/i.test(text.trim()) ? cleanHref(text.trim()) : null;
    // an address over chosen words makes them the link
    if (href && r && !r.collapsed) { if (!run("createLink", href)) wrap(href); said(); return; }
    if (href) { const f = document.createDocumentFragment(), a = document.createElement("a"); a.href = href; a.textContent = text.trim(); f.append(a, "\u200b"); put(f); return; }
    // (where Word breaks a line of its code isn't a line of its words, unless the page it's from shows them as they're written)
    const html = rich ? cleanMailHtml(/<pre\b|white-space:\s*(?:pre|break)/i.test(rich) ? rich : rich.replace(/[ \t\r\n]+/g, " ")) : "", many = /\n/.test(text.trim());
    const f = nodesOf(html || (many ? textToMailHtml(text) : escapeHtml(text)), make);
    // one line joins the line it's put in, rather than starting its own
    const only = f.childElementCount === 1 && f.firstElementChild?.tagName === "P" && f.childNodes.length === 1 ? f.firstElementChild : null;
    if (only) f.replaceChildren(...only.childNodes);
    if (f.childNodes.length) put(f);
  };
  /** Copied words keep their values as {{tokens}}, so they can be pasted into another email or anywhere else. */
  const onCopy = (e: ClipboardEvent<HTMLDivElement>) => {
    const r = inside();
    if (!r || r.collapsed) return;
    const d = document.createElement("div");
    d.append(r.cloneContents());
    const html = readRich(d);
    if (!html) return;
    e.preventDefault(); e.stopPropagation();
    e.clipboardData.setData("text/html", html); e.clipboardData.setData("text/plain", mailHtmlText(html));
    if (e.type === "cut" && !disabled) { if (!run("delete")) r.deleteContents(); said(); }
  };
  const onClick = (e: MouseEvent<HTMLDivElement>) => { const t = e.target as HTMLElement, c = t.closest<HTMLElement>("[data-token]"); if (c) { e.preventDefault(); details(c); } else if (t.closest("a")) { e.preventDefault(); marks(); } };
  /** What a browser leaves behind (sizes, colours) isn't in the email: it goes when you leave. Only how things look: moving the
   *  words themselves would lose the cursor for a panel that has just opened, and the browser's undo with it. */
  const onBlur = () => box.current?.querySelectorAll<HTMLElement>("[style],font").forEach((n) => { n.removeAttribute("style"); if (n.tagName === "FONT") for (const a of ["size", "color", "face"]) n.removeAttribute(a); });
  /** **bold**, *italic* or _italic_, the moment the closing mark is typed. One step, so undo gives the marks back. */
  const typedMark = () => {
    const r = inside(), n = r?.startContainer, s = window.getSelection(), end = r?.startOffset ?? 0;
    if (!r?.collapsed || !s || n?.nodeType !== 3) return;
    const m = closedMark([{ text: (n as Text).data }], end), on = m?.spans.find((x) => x.marks), how = on?.marks?.[0];
    if (!m || !on || (how !== "b" && how !== "i")) return;
    const all = document.createRange();
    all.setStart(n, m.at - on.text.length); all.setEnd(n, end); s.removeAllRanges(); s.addRange(all);
    // (the empty character after it, as after a link, is where the cursor goes on: what's typed next isn't part of it)
    if (!run("insertHTML", `<${how}>${escapeHtml(on.text)}</${how}>\u200b`)) s.collapse(n, end);
  };
  /** Words typed straight into the box (Chrome drops the last paragraph when everything is deleted) get a paragraph of their own. */
  const onInput = (e: FormEvent<HTMLDivElement>) => {
    const el = box.current, r = inside();
    if (el && r?.collapsed && !(e.nativeEvent as InputEvent).isComposing) {
      let n: Node | null = r.startContainer;
      while (n && n !== el && n.parentNode !== el) n = n.parentNode;
      if (n && n !== el && (n.nodeType === 3 || /^(SPAN|B|STRONG|I|EM|U|A|FONT)$/.test(n.nodeName))) run("formatBlock", "p");
    }
    const typed = e.nativeEvent as InputEvent;
    if (typed.inputType === "insertText" && /[*_]$/.test(typed.data ?? "")) typedMark();
    said();
  };

  /* ---- the row of tools: one stop for Tab, arrows inside ---- */
  const onBar = (e: KeyboardEvent) => {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    const all = [...(bar.current?.querySelectorAll<HTMLElement>("button") ?? [])], i = all.indexOf(e.target as HTMLElement);
    if (i < 0) return;
    e.preventDefault();
    const next = all[(i + step + all.length) % all.length];
    all.forEach((b) => { b.tabIndex = b === next ? 0 : -1; });
    next.focus();
  };
  const tool = (id: string, name: string, hint: string, face: ReactNode, press: () => void, pressed?: boolean, first?: boolean) => (
    <button key={id} type="button" className="kck-rich-tool" tabIndex={first ? 0 : -1} disabled={disabled} aria-label={name} title={`${name} (${hint})`} aria-pressed={pressed} onMouseDown={(e) => e.preventDefault()} onClick={press}>{face}</button>
  );
  return (
    <div className="kck-tok" data-multi="" data-rich="">
      <div className="kck-rich-box" data-disabled={disabled || undefined}>
        <div ref={box} className={cx("kfield kck-tok-input kck-rich", empty && "kck-rich-empty")} data-placeholder={placeholder} contentEditable={!disabled} suppressContentEditableWarning role="textbox" aria-multiline="true" aria-label={label} aria-readonly={disabled || undefined}
          aria-placeholder={placeholder} aria-describedby={strange.length ? noteId : undefined} data-focus-ring="none" spellCheck style={{ minHeight: rows * 20 + 18 }}
          onInput={onInput} onKeyDown={onKeyDown} onKeyUp={marks} onMouseUp={marks} onPaste={onPaste} onCopy={onCopy} onCut={onCopy} onClick={onClick} onBlur={onBlur}
          onDrop={(e) => { if (!e.dataTransfer.files.length) window.setTimeout(said, 0); }} />
        <span ref={spot} className="kck-mark" aria-hidden="true" />
      </div>
      {!disabled && (
        <div ref={bar} className="kck-rich-bar" role="toolbar" aria-label="Formatting" onKeyDown={onBar}>
          {TOOLS.slice(0, 2).map((t, i) => tool(t.id, t.label, t.hint, t.face, () => mark(t.id), !!on[t.id], i === 0))}
          {tool("link", "Link", `${M}K`, <Icon name="link" size={16} sw={1.75} />, askLink, !!on.link)}
          {TOOLS.slice(2).map((t) => tool(t.id, t.label, t.hint, t.face, () => mark(t.id), !!on[t.id]))}
          {tokens.length > 0 && <button ref={btn} type="button" tabIndex={-1} className="kck-rich-tool kck-rich-values" aria-label={`Insert a value into ${label.toLowerCase()}`} title="Insert a value ({)" aria-haspopup="dialog" aria-expanded={!!open} onMouseDown={(e) => { e.preventDefault(); }} onClick={values}>{"{ }"}</button>}
        </div>
      )}
      {strange.length > 0 && <div id={noteId} className="kck-tok-note">Kanbo doesn't know {strange.map(braces).join(", ")}. Press {strange.length > 1 ? "each" : "it"} to say something else instead, or take it out.</div>}
      <Pop open={!!open} anchorRef={btn as RefObject<HTMLElement>} onClose={shut} align="end" label="Insert a value" initialFocus={search} width="min(300px, calc(100vw - 16px))">
        <Escaping boxRef={pop} onEscape={shut}>{open && <PickList label="Values" placeholder="Search values" items={items} inputRef={search} onPick={(i) => pick(i.id)} onTab={(_s, i) => { if (i) pick(i.id); else shut(); }} />}</Escaping>
      </Pop>
      <TokenDetails open={!!chip} anchorRef={chipAt as RefObject<HTMLElement>} token={shownChip?.token ?? ""} label={shownChip?.token ? tokenWords(shownChip.token, tokens) : "Value"} fallback={shownChip?.fallback} strange={!!shownChip?.token && !knows(shownChip.token)}
        onWords={(w) => { const c = chipAt.current; if (c && shownChip?.token) { c.dataset.token = withWords(shownChip.token, w); dress(c); said(); } }}
        onSwap={() => { setChip(null); setOpen("swap"); }}
        onRemove={() => { const c = chipAt.current; setChip(null); if (c) { after(c); c.remove(); } later(said); }}
        onClose={() => { setChip(null); later(() => {}); }} />
      <Pop open={!!link} anchorRef={spot as RefObject<HTMLElement>} onClose={() => { setLink(null); later(() => {}); }} label={link?.had ? "Change the link" : "Add a link"} width="min(320px, calc(100vw - 16px))">
        {link && <LinkForm {...link} onSet={setHref} onRemove={unlink} onCancel={() => { setLink(null); later(() => {}); }} />}
      </Pop>
    </div>
  );
}
function Escaping({ boxRef, onEscape, children }: { boxRef: RefObject<HTMLDivElement>; onEscape(): void; children: ReactNode }) {
  useEscape(boxRef, onEscape);
  return <div ref={boxRef} onKeyDown={stop}>{children}</div>;
}
function LinkForm({ href, words, had, onSet, onRemove, onCancel }: { href: string; words: string | null; had: boolean; onSet(href: string, words: string | null): void; onRemove(): void; onCancel(): void }) {
  const [to, setTo] = useState(href.replace(/^mailto:/i, "")), [say, setSay] = useState(words ?? ""), [bad, setBad] = useState(false);
  const box = useRef<HTMLDivElement>(null), id = useId();
  useEscape(box, onCancel);
  const done = () => {
    const t = to.trim(), next = cleanHref(/^[^\s@/:{}]+@[^\s@]+\.[^\s@]+$/.test(t) ? `mailto:${t}` : t);
    if (!next) { setBad(true); return; }
    onSet(next, words === null ? null : say);
  };
  const enter = (e: KeyboardEvent) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); done(); } };
  return (
    <div ref={box} className="kck-tokd" onKeyDown={(e) => { stop(e); enter(e); }}>
      <label>Link to<input data-first="" className="kfield" value={to} placeholder="acme.com or jane@acme.com" inputMode="url" autoComplete="off" autoCapitalize="off" spellCheck={false} aria-invalid={bad || undefined} aria-describedby={bad ? id : undefined} onChange={(e) => { setTo(e.target.value); setBad(false); }} /></label>
      {bad && <div id={id} className="kck-err" role="alert">Type a web or email address, like acme.com.</div>}
      {words !== null && <label>Words to show<input className="kfield" value={say} placeholder="The address itself" autoComplete="off" onChange={(e) => setSay(e.target.value)} /></label>}
      <div className="kck-tokd-foot"><span>{had && <button type="button" className="kck-link" onClick={onRemove}>Remove link</button>}</span><Button size="sm" variant="primary" onClick={done}>{had ? "Save" : "Add link"}</Button></div>
    </div>
  );
}

/** Selects some words in a TokenField inside `root`, plain or formatted, ready to type over: a [gap] left in a template. */
export function selectWords(root: ParentNode | null | undefined, words: string): boolean {
  for (const f of root?.querySelectorAll<HTMLElement>(".kck-tok-input") ?? []) {
    if (f instanceof HTMLInputElement || f instanceof HTMLTextAreaElement) {
      const at = f.value.indexOf(words);
      if (at >= 0) { f.focus(); f.setSelectionRange(at, at + words.length); return true; }
      continue;
    }
    const walk = document.createTreeWalker(f, NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) {
      const n = walk.currentNode as Text, at = n.data.indexOf(words);
      if (at < 0) continue;
      const r = document.createRange(), s = window.getSelection();
      r.setStart(n, at); r.setEnd(n, at + words.length);
      f.focus(); s?.removeAllRanges(); s?.addRange(r);
      return true;
    }
  }
  return false;
}
