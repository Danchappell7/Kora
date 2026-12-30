/* ============================================================
   KANBO CRM KIT: a menu. Up, down, Home and End move, typing a letter or two
   jumps, right opens a submenu and left leaves it, Enter picks, Escape closes
   the innermost. A long one gets a search field that also finds what's inside
   submenus, and draws only what's in view. On a touch screen submenus slide in
   place of the menu instead of flying out.
   ============================================================ */
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { MenuItem } from "../contracts";
import { Icon } from "../../components/primitives/Icon";
import { Pop, fold, rank, stop, useCoarse, useEscape } from "./base";
import { AnyIcon } from "./glyphs";
import type { MenuProps } from "./types";
import { seenTop } from "../../lib/seen";

type Shown = MenuItem & { path?: string };
const usable = (i: MenuItem) => !i.disabled && !!i.label;
/** Everything pickable, submenus included ("Move to › Won"). */
function flatten(items: MenuItem[], path = ""): Shown[] {
  return items.flatMap((i): Shown[] => i.sub?.length ? flatten(i.sub, path ? `${path} › ${i.label}` : i.label) : i.label ? [{ ...i, divider: false, path: path || undefined }] : []);
}

function MenuBody({ items, label, search, placeholder, onDone, onBack, touch, rootRef, takeFocus }: {
  items: MenuItem[]; label: string; search: boolean; placeholder?: string;
  onDone(): void; /** leave a submenu */ onBack?(): void; touch: boolean; rootRef: RefObject<HTMLElement>;
  /** a submenu opened by key (or by touch) takes focus; one opened by the pointer leaves it where it was */ takeFocus?: boolean;
}) {
  const uid = "kckm" + useId().replace(/[^a-zA-Z0-9]/g, "");
  const [q, setQ] = useState("");
  const shown = useMemo<Shown[]>(() => q.trim()
    ? flatten(items).map((i) => ({ i, r: rank(i.path ? `${i.label} ${i.path}` : i.label, q) })).filter((x) => x.r).sort((a, b) => b.r - a.r).map((x) => x.i)
    : items.length > 80 ? items.filter((i) => i.label) : items, [items, q]);
  const [active, setActive] = useState(() => { const c = shown.findIndex((i) => i.checked && usable(i)); return c >= 0 ? c : shown.findIndex(usable); });
  const [openSub, setOpenSub] = useState<string | null>(null);
  const [subByKey, setSubByKey] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const hover = useRef(0);
  const typed = useRef({ text: "", at: 0 });
  useEffect(() => () => window.clearTimeout(hover.current), []);
  // typing starts again from the best match; opening doesn't, so a menu opens on its ticked item
  const lastQ = useRef(q);
  useEffect(() => { if (lastQ.current === q) return; lastQ.current = q; setActive(shown.findIndex(usable)); setOpenSub(null); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [q]);
  useEscape(box, () => (openSub ? setOpenSub(null) : onBack ? onBack() : onDone()), !!onBack);

  /* focus: the search field, else the list itself (the highlighted item is announced through aria-activedescendant) */
  const focusHere = () => (field.current ?? list.current)?.focus({ preventScroll: true });
  useLayoutEffect(() => { if (takeFocus) focusHere(); }, [takeFocus]);
  // a submenu that closed with focus inside it hands it back
  const hadSub = useRef(false);
  useEffect(() => { if (openSub) hadSub.current = true; else if (hadSub.current && document.activeElement === document.body) focusHere(); }, [openSub]);

  const rowH = touch ? 44 : 32;
  const windowed = shown.length > 80;      // rows of one height, so no lines between them
  const [view, setView] = useState({ top: 0, h: 360 });
  const from = windowed ? Math.max(0, Math.floor(view.top / rowH) - 6) : 0;
  const to = windowed ? Math.min(shown.length, Math.ceil((view.top + (view.h || 360)) / rowH) + 6) : shown.length;
  const scroller = () => (windowed ? list.current : list.current?.closest<HTMLElement>("[data-kpop-panel],.kck-sub") ?? null);
  useLayoutEffect(() => {
    if (active < 0) return;
    if (windowed) {
      const el = list.current!;
      const top = active * rowH;        // and 4px of air above the first and below the last
      if (top < el.scrollTop) el.scrollTop = top;
      else if (el.clientHeight && top + rowH + 8 > el.scrollTop + el.clientHeight) el.scrollTop = top + rowH + 8 - el.clientHeight;
      setView({ top: el.scrollTop, h: el.clientHeight });
      return;
    }
    const row = document.getElementById(`${uid}-${active}`), sc = scroller();
    if (!row || !sc) return;
    const r = row.getBoundingClientRect(), s = sc.getBoundingClientRect();
    if (r.top < s.top) sc.scrollTop -= s.top - r.top + 6; else if (r.bottom > s.bottom) sc.scrollTop += r.bottom - s.bottom + 6;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, windowed]);

  const move = (d: number) => {
    let i = active;
    for (let k = 0; k < shown.length; k++) { i = (i + d + shown.length) % shown.length; if (usable(shown[i])) { setActive(i); return; } }
  };
  const choose = (i: Shown | undefined, byKey = false) => {
    if (!i || !usable(i)) return;
    if (i.sub?.length) { setSubByKey(byKey); setOpenSub(i.id); return; }
    onDone();
    i.onSelect?.();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    const inField = e.target === field.current;
    const cur = shown[active];
    const own = () => { e.preventDefault(); e.stopPropagation(); };
    if (e.key === "ArrowDown") { own(); move(1); }
    else if (e.key === "ArrowUp") { own(); move(-1); }
    else if ((e.key === "Home" || e.key === "End") && !(inField && q)) { own(); const order = e.key === "Home" ? shown.findIndex(usable) : shown.length - 1 - [...shown].reverse().findIndex(usable); setActive(order); }
    else if (e.key === "Enter" || (e.key === " " && !inField)) { own(); choose(cur, true); }
    else if (e.key === "ArrowRight" && cur?.sub?.length && !(inField && q)) { own(); choose(cur, true); }
    else if (e.key === "ArrowLeft" && onBack && !(inField && q)) { own(); onBack(); }
    else if (e.key === "Tab") { own(); onDone(); }
    else if (!inField && e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
      own();
      const t = typed.current, now = Date.now();
      t.text = now - t.at < 700 ? t.text + fold(e.key) : fold(e.key);
      t.at = now;
      const same = [...t.text].every((c) => c === t.text[0]);    // the same letter again: the next one that starts with it
      const want = same ? t.text[0] : t.text, start = same ? active + 1 : active;
      for (let k = 0; k < shown.length; k++) { const i = (start + k + shown.length) % shown.length; if (usable(shown[i]) && fold(shown[i].label).startsWith(want)) { setActive(i); break; } }
    }
  };
  const overItem = (i: Shown, n: number) => {
    if (n !== active) setActive(n);
    if (touch) return;
    window.clearTimeout(hover.current);
    // a beat before a submenu opens or changes, so the pointer can cut the corner towards the one that's open
    hover.current = window.setTimeout(() => { setSubByKey(false); setOpenSub(i.sub?.length && usable(i) ? i.id : null); }, openSub ? 180 : 90);
  };

  const sub = openSub ? items.find((i) => i.id === openSub) : undefined;
  if (touch && sub?.sub) {
    return (
      <div className="kck-menu" ref={box}>
        <button type="button" className="kck-mi kck-mi-back" onClick={() => setOpenSub(null)}><Icon name="chevronLeft" size={16} sw={1.75} /><span className="kck-mi-text">{sub.label}</span></button>
        <div className="kck-rule" role="separator" />
        <MenuBody items={sub.sub} label={sub.label} search={sub.sub.length > 12} onDone={onDone} onBack={() => setOpenSub(null)} touch takeFocus rootRef={rootRef} />
      </div>
    );
  }
  return (
    <div className="kck-menu" ref={box} onKeyDown={onKeyDown}>
      {search && (
        <div className="kck-search">
          <Icon name="search" size={14} sw={1.75} />
          <input ref={field} type="text" value={q} onChange={(e) => setQ(e.target.value)} placeholder={placeholder ?? "Search"} aria-label={placeholder ?? `Search ${label.toLowerCase()}`}
            role="combobox" aria-expanded="true" aria-controls={uid} aria-activedescendant={active >= 0 ? `${uid}-${active}` : undefined} autoComplete="off" spellCheck={false} data-focus-ring="none" />
        </div>
      )}
      <div ref={list} id={uid} role="menu" aria-label={label} tabIndex={search ? -1 : 0} aria-activedescendant={!search && active >= 0 ? `${uid}-${active}` : undefined}
        className="kck-mis" data-windowed={windowed || undefined} onScroll={windowed ? (e) => setView({ top: e.currentTarget.scrollTop, h: e.currentTarget.clientHeight }) : undefined}>
        {windowed && <div style={{ height: from * rowH }} aria-hidden="true" />}
        {shown.slice(from, to).map((i, k) => {
          const n = from + k;
          if (!i.label) return <div key={i.id} className="kck-rule" role="separator" />;
          return (
            <div key={i.id} role="presentation">
              {i.divider && n > 0 && !windowed && <div className="kck-rule" role="separator" />}
              <div id={`${uid}-${n}`} role={i.checked === undefined ? "menuitem" : "menuitemcheckbox"} aria-checked={i.checked} aria-disabled={i.disabled || undefined}
                aria-haspopup={i.sub?.length ? "menu" : undefined} aria-expanded={i.sub?.length ? openSub === i.id : undefined}
                className="kck-mi" data-active={n === active || undefined} data-danger={i.danger || undefined} style={{ height: rowH }}
                onPointerMove={() => overItem(i, n)} onMouseDown={(e) => e.preventDefault()} onClick={() => choose(i)}>
                {i.icon && <AnyIcon name={i.icon} />}
                <span className="kck-mi-text">{i.label}{i.path && <span className="kck-mi-path">{i.path}</span>}</span>
                {i.checked && <Icon name="check" size={14} sw={2} />}
                {i.hint && <span className="kck-mi-hint" data-keys={KEYS.test(i.hint) || undefined}>{i.hint}</span>}
                {!!i.sub?.length && <Icon name="chevronRight" size={14} sw={1.75} />}
              </div>
              {!touch && openSub === i.id && i.sub && <SubMenu itemId={`${uid}-${n}`} item={i} byKey={subByKey} rootRef={rootRef} onDone={onDone} onBack={() => { setOpenSub(null); focusHere(); }} onEnter={() => window.clearTimeout(hover.current)} />}
            </div>
          );
        })}
        {windowed && <div style={{ height: (shown.length - to) * rowH }} aria-hidden="true" />}
        {!shown.length && <div className="kck-none">Nothing matches “{q.trim()}”</div>}
      </div>
    </div>
  );
}

/** Flies out beside its item, inside the same click-away layer as the menu it came from. */
function SubMenu({ itemId, item, byKey, rootRef, onDone, onBack, onEnter }: { itemId: string; item: MenuItem; byKey: boolean; rootRef: RefObject<HTMLElement>; onDone(): void; onBack(): void; onEnter(): void }) {
  const box = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ top: number; left: number; max: number } | null>(null);
  const place = useCallback(() => {
    const a = document.getElementById(itemId)?.getBoundingClientRect(), el = box.current;
    if (!a || !el) return;
    const vw = document.documentElement.clientWidth || window.innerWidth, vh = window.innerHeight, from = seenTop() + 8, w = el.offsetWidth, h = el.scrollHeight;
    const right = a.right + 2 + w <= vw - 8;
    setAt({ left: Math.round(right ? a.right + 2 : Math.max(8, a.left - w - 2)), top: Math.round(Math.max(from, Math.min(a.top - 4, vh - 8 - Math.min(h, vh - 8 - from)))), max: vh - 8 - from });
  }, [itemId]);
  useLayoutEffect(place, [place, item]);
  const layer = rootRef.current?.closest<HTMLElement>("[data-kpop]") ?? document.body;
  return createPortal(
    <div ref={box} className="kck-sub anim-scalein" onPointerEnter={onEnter} onKeyDown={stop} style={{ top: at?.top ?? 0, left: at?.left ?? 0, maxHeight: at?.max, opacity: at ? undefined : 0 }}>
      <MenuBody items={item.sub ?? []} label={item.label} search={(item.sub?.length ?? 0) > 12} onDone={onDone} onBack={onBack} takeFocus={byKey} touch={false} rootRef={rootRef} />
    </div>, layer);
}

/** A hint that's a key to press, not a word about the thing: a phone leaves it out. */
const KEYS = /^(.|F\d+|[⌘⌥⇧⌃].*|(Ctrl|Alt|Shift)\b.*)$/u;
export function Menu({ anchorRef, open, onClose, items, align, side, label = "Menu", search, searchPlaceholder, width }: MenuProps) {
  const touch = useCoarse();
  const root = useRef<HTMLDivElement>(null);
  if (!open) return null;
  const long = search ?? items.filter((i) => i.label).length > 12;
  return (
    <Pop open anchorRef={anchorRef} onClose={onClose} role="dialog" label={label} align={align} side={side} width={width} minWidth={180}>
      <div ref={root}><MenuBody items={items} label={label} search={long} placeholder={searchPlaceholder} onDone={onClose} touch={touch} rootRef={root} /></div>
    </Pop>
  );
}
