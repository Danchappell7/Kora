/* ============================================================
   KANBO CRM KIT: the list every picker is made of. A search field over a
   list: type to narrow, up and down to move, Enter to pick, Tab to take the
   highlighted one and move on. Long lists draw only what's in view.
   ============================================================ */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { Icon } from "../../components/primitives/Icon";
import { cx, rank, useCoarse } from "./base";

export interface PickItem {
  id: string; label: string;
  /** more words search finds it by */ keywords?: string;
  group?: string; lead?: ReactNode; /** drawn instead of the label */ content?: ReactNode; meta?: ReactNode;
  disabled?: boolean; /** ticked */ on?: boolean; /** has more inside */ drill?: boolean;
  /** stays whatever is typed ("Create …", "Clear") */ always?: boolean; danger?: boolean;
  /** a guess at what was meant ("Similar names"): only ever chosen on purpose, never for an Enter that came before the answer or a Tab on the way past */ near?: boolean;
}
export type PickHow = "click" | "enter" | "tab";
export interface PickListProps {
  items: PickItem[]; label: string;
  /** controlled search: the caller filters. Left out, the list filters itself. */
  query?: string; onQuery?(q: string): void; ownFilter?: boolean; initialQuery?: string;
  placeholder?: string; searchable?: boolean; multi?: boolean;
  onPick(item: PickItem, how: PickHow, shift: boolean): void;
  onDrill?(item: PickItem): void;
  /** left arrow or backspace in an empty search */ onBack?(): void;
  /** Tab: true when the highlighted item was typed for or moved to, so it should be taken */
  onTab?(shift: boolean, item: PickItem | undefined): void;
  /** ⌘Enter */ onSubmit?(): void;
  loading?: boolean; empty?: ReactNode; header?: ReactNode; footer?: ReactNode;
  /** controls beside a row, outside the option itself */ trailing?(item: PickItem): ReactNode;
  onMove?(from: string, to: string): void;
  inputRef?: RefObject<HTMLInputElement>; maxHeight?: number; startAt?: string; inputMode?: "text" | "search";
  onKey?(e: KeyboardEvent<HTMLElement>): void;
}
type Line = { kind: "group"; text: string } | { kind: "item"; item: PickItem; n: number };
const GROUP_H = 28;

export function filterItems(items: PickItem[], q: string): PickItem[] {
  if (!q.trim()) return items;
  const scored = items.map((it, i) => ({ it, i, r: it.always ? 9 : Math.max(rank(it.label, q), it.keywords && rank(it.keywords, q) ? 1 : 0) })).filter((x) => x.r > 0);
  const groupBest = new Map<string, number>();
  for (const x of scored) if (!x.it.always) groupBest.set(x.it.group ?? "", Math.max(groupBest.get(x.it.group ?? "") ?? 0, x.r));
  return scored.sort((a, b) => {
    if (!!a.it.always !== !!b.it.always) return a.it.always ? 1 : -1;
    const g = (groupBest.get(b.it.group ?? "") ?? 0) - (groupBest.get(a.it.group ?? "") ?? 0);
    if ((a.it.group ?? "") !== (b.it.group ?? "") && g) return g;
    if ((a.it.group ?? "") !== (b.it.group ?? "")) return a.i - b.i;
    return b.r - a.r || a.i - b.i;
  }).map((x) => x.it);
}

export function PickList(p: PickListProps) {
  const uid = "kckl" + useId().replace(/[^a-zA-Z0-9]/g, "");
  const coarse = useCoarse();
  const rowH = coarse ? 44 : 32;
  const [ownQ, setOwnQ] = useState(p.initialQuery ?? "");
  const q = p.query ?? ownQ;
  const filterHere = p.ownFilter ?? p.onQuery === undefined;
  const items = useMemo(() => filterHere ? filterItems(p.items, q) : p.items, [p.items, q, filterHere]);

  const lines = useMemo(() => {
    const out: Line[] = [];
    let g: string | undefined, n = 0;
    for (const item of items) {
      if (item.group && item.group !== g) out.push({ kind: "group", text: item.group });
      g = item.group;
      out.push({ kind: "item", item, n: n++ });
    }
    return out;
  }, [items]);
  const tops = useMemo(() => { const t: number[] = []; let y = 0; for (const l of lines) { t.push(y); y += l.kind === "group" ? GROUP_H : rowH; } t.push(y); return t; }, [lines, rowH]);

  const firstUsable = () => { const i = items.findIndex((x) => !x.disabled); return i < 0 ? 0 : i; };
  const [active, setActive] = useState(() => { const at = items.findIndex((x) => x.id === p.startAt); if (at >= 0) return at; const on = p.multi ? -1 : items.findIndex((x) => x.on); return on >= 0 ? on : firstUsable(); });
  const [touched, setTouched] = useState(false);     // moved or typed: Tab then takes the highlighted item
  const activeId = useRef(items[active]?.id);
  activeId.current = items[active]?.id ?? activeId.current;
  // typing starts again from the best match; a list that only grew keeps your place
  const lastQ = useRef(q);
  useLayoutEffect(() => {
    if (lastQ.current !== q) { lastQ.current = q; setActive(firstUsable()); if (scroller.current) scroller.current.scrollTop = 0; return; }
    if (active >= items.length) setActive(Math.max(0, items.length - 1));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, q]);

  /* only the lines in view */
  const scroller = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ top: 0, h: p.maxHeight ?? 320 });
  const total = tops[lines.length];
  const windowed = lines.length > 80;
  let from = 0, to = lines.length;
  if (windowed) {
    while (from < lines.length && tops[from + 1] < view.top - 160) from++;
    to = from;
    while (to < lines.length && tops[to] < view.top + (view.h || 320) + 160) to++;
  }
  const onScroll = () => { const el = scroller.current; if (el && windowed) setView({ top: el.scrollTop, h: el.clientHeight }); };
  const byKey = useRef(false);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const i = lines.findIndex((l) => l.kind === "item" && l.n === active);
    if (i < 0) return;
    const top = i > 0 && lines[i - 1].kind === "group" ? tops[i - 1] : tops[i], bottom = tops[i + 1];
    if (top < el.scrollTop) el.scrollTop = top;
    else if (el.clientHeight && bottom + 8 > el.scrollTop + el.clientHeight) el.scrollTop = bottom + 8 - el.clientHeight;   // 8: the list's 4px above, and 4 below
    if (windowed) setView({ top: el.scrollTop, h: el.clientHeight });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, lines.length]);

  const move = (d: number) => {
    if (!items.length) return;
    byKey.current = true; setTouched(true);
    let i = active;
    for (let k = 0; k < items.length; k++) { i = (i + d + items.length) % items.length; if (!items[i].disabled) break; }
    setActive(i);
  };
  const pick = (item: PickItem | undefined, how: PickHow, shift = false) => { if (item && !item.disabled) p.onPick(item, how, shift); };
  // Enter before the search has answered: it's taken when the answer comes, for the words it was pressed on
  const early = useRef<string | null>(null);
  useEffect(() => {
    if (early.current === null) return;
    if (early.current !== q) { early.current = null; return; }
    if (p.loading) return;
    early.current = null;
    pick(items.find((x) => !x.always && !x.near && !x.disabled), "enter");      // a match, never "Create" or a guess: those are always seen first
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, q, p.loading]);

  const combo = p.searchable !== false;
  const own = useRef<HTMLInputElement>(null);
  const input = p.inputRef ?? own;
  // a short list without a search still goes to what's typed, as a select does
  const ahead = useRef({ text: "", at: 0 });
  const jump = (key: string) => {
    const now = Date.now(), text = (now - ahead.current.at < 900 ? ahead.current.text : "") + key.toLowerCase();
    ahead.current = { text, at: now };
    const find = (t: string, words: boolean) => items.findIndex((x) => !x.disabled && (words ? ` ${x.label.toLowerCase()}`.includes(` ${t}`) : x.label.toLowerCase().startsWith(t)));
    const i = [find(text, false), find(text, true)].find((n) => n >= 0);
    if (i !== undefined) { byKey.current = true; setTouched(true); setActive(i); }
  };
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    p.onKey?.(e);
    if (e.defaultPrevented || e.nativeEvent.isComposing) return;
    const inField = e.target === input.current;
    const cur = items[active];
    const emptyQ = !q, box = input.current;
    const atEnd = !inField || !box || (box.selectionStart === box.value.length && box.selectionEnd === box.value.length);
    if (e.key === "ArrowDown") { e.preventDefault(); e.altKey && p.onMove && cur && items[active + 1] ? (p.onMove(cur.id, items[active + 1].id), setActive(active + 1)) : move(1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); e.altKey && p.onMove && cur && items[active - 1] ? (p.onMove(cur.id, items[active - 1].id), setActive(active - 1)) : move(-1); }
    else if (e.key === "PageDown") { e.preventDefault(); setTouched(true); setActive(Math.min(items.length - 1, active + 8)); }
    else if (e.key === "PageUp") { e.preventDefault(); setTouched(true); setActive(Math.max(0, active - 8)); }
    else if ((e.key === "Home" || e.key === "End") && (!inField || emptyQ)) { e.preventDefault(); setTouched(true); setActive(e.key === "Home" ? firstUsable() : items.length - 1); }
    else if (e.key === "Enter") { e.preventDefault(); if ((e.metaKey || e.ctrlKey) && p.onSubmit) p.onSubmit(); else if (cur?.drill && !p.onPick) p.onDrill?.(cur); else if (p.loading && q.trim() && (!cur || cur.disabled || cur.always)) early.current = q; else pick(cur, "enter", e.shiftKey); }
    else if (e.key === "ArrowRight" && cur?.drill && p.onDrill && atEnd) { e.preventDefault(); p.onDrill(cur); }
    else if ((e.key === "ArrowLeft" || e.key === "Backspace") && emptyQ && p.onBack) { e.preventDefault(); p.onBack(); }
    else if (e.key === "Tab" && p.onTab) { e.preventDefault(); p.onTab(e.shiftKey, (touched || !!q) && !(cur?.near && !byKey.current) ? cur : undefined); }
    else if (!combo && e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey && (e.key !== " " || (ahead.current.text && Date.now() - ahead.current.at < 900))) { e.preventDefault(); jump(e.key); }
    else if (e.key === " " && !inField) { e.preventDefault(); pick(cur, "enter"); }
  };
  useEffect(() => { if (p.searchable === false && document.activeElement === document.body) scroller.current?.focus({ preventScroll: true }); }, [p.searchable]);

  const optId = (n: number) => `${uid}-${n}`;
  const pointer = (n: number) => { if (byKey.current) { byKey.current = false; return; } if (n !== active) setActive(n); };
  return (
    <div className="kck-list" data-coarse={coarse || undefined} onKeyDown={onKeyDown}>
      {p.header}
      {combo && (
        <div className="kck-search">
          <Icon name="search" size={14} sw={1.75} />
          <input ref={input} type="text" role="combobox" aria-expanded="true" aria-controls={uid} aria-autocomplete="list" aria-label={p.placeholder ?? p.label}
            aria-activedescendant={items.length ? optId(active) : undefined} autoComplete="off" autoCorrect="off" spellCheck={false} data-focus-ring="none" data-1p-ignore="" data-lpignore="true"
            value={q} placeholder={p.placeholder ?? "Search"} onChange={(e) => { setTouched(true); if (p.query === undefined) setOwnQ(e.target.value); p.onQuery?.(e.target.value); }} />
          {p.loading && <span className="kspin kck-spin" role="status" aria-label="Searching" />}
        </div>
      )}
      <div ref={scroller} id={uid} role="listbox" aria-label={p.label} aria-multiselectable={p.multi || undefined} aria-busy={p.loading || undefined}
        tabIndex={combo ? -1 : 0} aria-activedescendant={!combo && items.length ? optId(active) : undefined}
        className="kck-scroll" style={{ maxHeight: p.maxHeight ?? 320 }} onScroll={onScroll}>
        {windowed && <div style={{ height: tops[from] }} aria-hidden="true" />}
        {lines.slice(from, to).map((l) => l.kind === "group"
          ? <div key={`g:${l.text}`} className="kck-group" role="presentation">{l.text}</div>
          : (
            <div key={l.item.id} className="kck-line" role="presentation" data-active={l.n === active || undefined} style={{ height: rowH }} onPointerMove={() => pointer(l.n)}>
              <div id={optId(l.n)} role="option" aria-selected={!!l.item.on} aria-disabled={l.item.disabled || undefined} aria-setsize={windowed ? items.length : undefined} aria-posinset={windowed ? l.n + 1 : undefined}
                className={cx("kck-opt", l.item.danger && "kck-opt-danger")} data-on={l.item.on || undefined}
                onMouseDown={(e) => e.preventDefault()} onClick={(e) => pick(l.item, "click", e.shiftKey)}>
                {p.multi && !l.item.always && <span className="kck-box" data-on={l.item.on || undefined} aria-hidden="true">{l.item.on && <Icon name="check" size={12} sw={2.5} />}</span>}
                {l.item.lead}
                <span className="kck-opt-text">{l.item.content ?? <span>{l.item.label}</span>}</span>
                {l.item.meta != null && <span className="kck-opt-meta">{l.item.meta}</span>}
                {!p.multi && l.item.on && <Icon name="check" size={14} sw={2} />}
              </div>
              {l.item.drill && p.onDrill && <button type="button" tabIndex={-1} className="kck-drill" aria-label={`See what's inside ${l.item.label}`} onMouseDown={(e) => e.preventDefault()} onClick={() => p.onDrill!(l.item)}><Icon name="chevronRight" size={14} sw={1.75} /></button>}
              {p.trailing?.(l.item)}
            </div>
          ))}
        {windowed && <div style={{ height: Math.max(0, total - tops[to]) }} aria-hidden="true" />}
        {!items.length && !p.loading && <div className="kck-none">{p.empty ?? (q ? `Nothing matches “${q.trim()}”` : "Nothing here yet")}</div>}
        {!items.length && p.loading && <div className="kck-none" aria-hidden="true">{[70, 55, 62].map((w) => <span key={w} className="kck-sk" style={{ width: `${w}%` }} />)}</div>}
      </div>
      {p.footer && <div className="kck-foot">{p.footer}</div>}
    </div>
  );
}
