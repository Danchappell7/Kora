/* ============================================================
   KANBO CRM — the keys that work on every page. A page, a table or a
   menu always gets its key first (they mark it handled); these never
   fire while someone is typing, while a dialog has the keyboard, or
   from inside a table's cells unless rows are ticked.
   ============================================================ */
import { useEffect, useRef } from "react";
import { undoLast } from "../../lib/undoStack";
import type { Crm, CrmRoute } from "../contracts";
import { aiShown } from "../data/backend";
import { go } from "../router";
import { nextPart } from "../views/table/beside";
import { goKey, writableObjects } from "./nav";
import type { ShellOverlays } from "./overlays";

const G_MS = 1200;
export function isTyping(el: EventTarget | null): boolean {
  const h = el instanceof HTMLElement ? el : null;
  if (!h) return false;
  if (h.isContentEditable || h.closest('[contenteditable="true"],[role="textbox"],[role="combobox"]')) return true;
  if (h.tagName === "INPUT") return !/^(button|checkbox|radio|range|color|file|submit|reset|image)$/.test((h as HTMLInputElement).type);
  return h.tagName === "TEXTAREA" || h.tagName === "SELECT";
}
const inGrid = (el: EventTarget | null): boolean => el instanceof HTMLElement && !!el.closest('[role="grid"],[role="treegrid"]');

export interface KeyDeps { crm: Crm; overlays: ShellOverlays; route: CrmRoute; toggleSidebar(): void; leave(): void; toast(message: string): void }

export function useShellKeys(deps: KeyDeps): void {
  const ref = useRef(deps);
  ref.current = deps;
  useEffect(() => {
    let g = 0;   // until when a letter after G counts
    const on = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      const { crm, overlays: ov, route, toggleSidebar, leave, toast } = ref.current;
      const mod = e.metaKey || e.ctrlKey;
      const modal = () => !!document.querySelector('[aria-modal="true"]');
      if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
        if (ov.paletteOpen) { e.preventDefault(); return; }
        // (an editor uses ⌘K for its links, and says so by handling it; any other field gives way)
        e.preventDefault();
        if (!modal()) ov.openPalette();
        return;
      }
      if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "j") {
        if ((modal() && !ov.askOpen) || !aiShown(crm)) return;
        e.preventDefault();
        // on Ask's own page there's nothing to open beside it: straight to the box
        if (route.page === "ask") document.querySelector<HTMLElement>("#main textarea")?.focus(); else ov.toggleAsk();
        return;
      }
      if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "z" && !isTyping(e.target) && !modal()) {
        e.preventDefault();
        const label = undoLast();
        if (label !== false) toast(label ? `Undone: ${label}` : "Nothing to undo");
        return;
      }
      if (e.key === "F6" && !mod && !e.altKey) { if (!modal() && nextPart(e.shiftKey)) e.preventDefault(); return; }
      if (mod || e.altKey || isTyping(e.target)) return;
      if (modal()) { g = 0; return; }
      if (e.key === "Escape") { if (document.querySelector('[role="menu"],[role="listbox"]')) return; ov.closePeek(); return; }
      if (g > Date.now()) {
        g = 0;
        const to = goKey(e.key, crm);
        if (!to) return;
        e.preventDefault();
        if (to === "kanbo") leave(); else go(to);
        return;
      }
      g = 0;
      const target = ov.target();
      // a table's cell takes letters for itself (typing starts an edit) unless rows are ticked
      if (inGrid(e.target) && target?.from !== "selection" && e.key !== "?" && e.key !== "/") return;
      const ids = target?.recordIds ?? [];
      const act = (fn: () => void) => { e.preventDefault(); fn(); };
      switch (e.key) {
        case "/": return act(() => ov.openPalette());
        case "?": return act(() => ov.openShortcuts());
        case "[": return act(toggleSidebar);
        case "g": case "G": g = Date.now() + G_MS; return;
        case "n": return act(() => ov.newNote(ids.length === 1 ? { recordId: ids[0] } : {}));
        case "t": return act(() => ov.newTask(ids.length ? { recordIds: ids } : {}));
        case "c": return act(() => ov.compose(ids.length ? { recordIds: ids } : {}));
        case "r": {
          const slug = route.page === "object" || route.page === "record" ? route.slug : route.page === "list" ? crm.object(crm.list(route.id)?.objectId ?? "")?.slug : undefined;
          const can = writableObjects(crm);
          const o = can.find((x) => x.slug === slug) ?? can[0];
          if (o) act(() => ov.createRecord(route.page === "list" ? { objectId: o.id, listId: route.id } : { objectId: o.id }));
          return;
        }
        case "e": {
          const src = target?.src;
          const objectId = !ids.length ? undefined : src ? ("objectId" in src ? src.objectId : crm.list(src.listId)?.objectId) : crm.peek(ids[0])?.objectId;
          return act(() => { if (objectId) ov.addToList(ids, objectId); else toast("Open a record or tick some rows first, then press E to add them to a list."); });
        }
      }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);
}
