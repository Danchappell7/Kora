/* ============================================================
   KANBO — Calendar: its keys. They hear a key before the app does (T
   is Today here, C a new event), and leave alone what isn't theirs:
   whatever is typed in a field, pressed in a dialog or a menu, or
   follows G, which goes to another page. On a block, the arrows and
   Enter are the grid's own.
   ============================================================ */
import { useEffect, useRef } from "react";
import { hasUndo } from "../../lib/undoStack";

export interface CalKeys {
  step(by: 1 | -1): void; today(): void; fresh(): void;
  /** Esc: one thing at a time. false: there was nothing to close */
  close(): boolean | void;
  show?(v: "month" | "list" | number): void;
  /** Delete: the block it was pressed on, or what's chosen. false: nothing that goes */
  remove?(block?: string): boolean;
  /** ⌘Z, once the app has nothing newer. false: nothing left */
  undo?(): boolean;
  help?(): void; panel?(which: "left" | "right"): void; taller?(by: 1 | -1): void;
}
/** what the page's own list says (KeysList), and Settings › Shortcuts (lib/nav) */
export const CAL_KEYS: { keys: string; label: string; /** only where something new can be made; only where events can be changed */ needs?: "make" | "events" }[] = [
  { keys: "T", label: "Today" }, { keys: "← / → / K / J", label: "Earlier, later days" }, { keys: "D", label: "Day" }, { keys: "W", label: "Week" }, { keys: "M", label: "Month" }, { keys: "L", label: "List" }, { keys: "1 … 9", label: "That many days" },
  { keys: "C", label: "New event or task", needs: "make" }, { keys: "⌫", label: "Delete what's chosen", needs: "events" }, { keys: "⌘Z", label: "Take the last change back" }, { keys: "Esc", label: "Close what's open" }, { keys: "⌘⏎", label: "Save changes", needs: "make" },
  { keys: "[", label: "Calendars and tasks" }, { keys: "]", label: "What's next" }, { keys: "+ / −", label: "Taller, shorter hours" }, { keys: "?", label: "These keys" },
];
const TYPING = "input, textarea, select, [contenteditable=''], [contenteditable='true'], [role='textbox']", OVER = "[aria-modal='true'], [data-kpop], [data-tour='task-panel']";

export function useCalKeys(keys: CalKeys) {
  const now = useRef(keys); now.current = keys;
  useEffect(() => {
    let g = 0;
    const on = (e: KeyboardEvent) => {
      const at = e.target instanceof Element ? e.target : null, k = now.current, html = document.documentElement, hand = html.getAttribute("data-kcal-drag") ?? (html.hasAttribute("data-kdnd-active") ? "task" : null);
      // (something in the hand: no key does anything here, or in the app around it, but those that change how it's carried, and Esc)
      if (hand !== null) { if (!/^(Escape|Alt|Shift)$/.test(e.key) && !(hand === "keys" && e.key.startsWith("Arrow"))) { e.preventDefault(); e.stopImmediatePropagation(); } return; }
      if (e.defaultPrevented || e.altKey || e.isComposing || at?.closest(TYPING) || document.querySelector(OVER)) return;
      const take = () => { e.preventDefault(); e.stopPropagation(); };
      if (e.metaKey || e.ctrlKey) { if (e.key.toLowerCase() === "z" && !e.shiftKey && !hasUndo() && k.undo?.()) take(); return; }
      if (Date.now() - g < 900) { g = 0; return; }   // (G, then a letter: the app's)
      if (e.key === "g") { g = Date.now(); return; }
      const block = !!at?.closest(".kcal-body *, .kcp-minigrid, [role='listbox'], [role='radiogroup']"), side = !!at?.closest(".kcal-side, .kcal-detail");   // (a button in a panel isn't the block: its own Delete is there)
      if (block && /^(Arrow|Enter| |Home|End)/.test(e.key)) return;
      const one = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      if (e.key === "Escape") { if (k.close() !== false) take(); return; }
      if (e.repeat && !/^(Arrow|[jk+\-=]$)/.test(one)) return;
      const does = one === "t" ? k.today : one === "c" ? k.fresh : one === "ArrowLeft" || one === "k" ? () => k.step(-1) : one === "ArrowRight" || one === "j" ? () => k.step(1)
        : one === "d" ? () => k.show?.(1) : one === "w" ? () => k.show?.(7) : one === "m" ? () => k.show?.("month") : one === "l" ? () => k.show?.("list") : /^[1-9]$/.test(one) ? () => k.show?.(+one)
        : one === "?" ? k.help : one === "[" ? () => k.panel?.("left") : one === "]" ? () => k.panel?.("right") : one === "+" || one === "=" ? () => k.taller?.(1) : one === "-" ? () => k.taller?.(-1) : null;
      if (one === "Backspace" || one === "Delete") { if (!side && k.remove?.(at?.closest<HTMLElement>(".kcal-body [data-block]")?.dataset.block)) take(); return; }
      if (does) { take(); does(); }
    };
    window.addEventListener("keydown", on, true);
    return () => window.removeEventListener("keydown", on, true);
  }, []);
}
