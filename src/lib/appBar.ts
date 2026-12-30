/* ============================================================
   KANBO — the app's one bottom bar. [native.ts]
   On the website the CRM has a bar of its own on a phone. In the iPhone and
   Android app it's the same five wherever you are: Today, My tasks, +, Inbox,
   CRM. Kanbo draws it (MobileNav) and so does the CRM (crm/shell/Shell.tsx),
   and only one of them is on the page at a time: here is what each has to
   know of the other.
   ============================================================ */
import { seenTop } from "./seen";

/** Unread in the Inbox, as Kanbo last knew it: the CRM's side has no way to count it. */
export const inboxSeen = { count: 0 };

const LEFT = "kanbo-crm-left";
/** Where the CRM was left: its button goes back there. (A second tap goes to its Home, as phones do.) */
export function crmLeftAt(): string {
  try { const p = sessionStorage.getItem(LEFT); if (p && /^\/crm([/?]|$)/.test(p)) return p; } catch { /* storage blocked */ }
  return "/crm";
}
export function leaveCrmAt(path: string): void { try { sessionStorage.setItem(LEFT, path); } catch { /* its Home, then */ } }

/** Up to the top of what's in the middle of the screen: the page, a list in it, or the panel over it. For a tap on the place you're
 *  in, and on the clock. */
export function toTop(): void {
  const calm = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches, from = seenTop();
  let el: Element | null = document.elementFromPoint?.(window.innerWidth / 2, from + (window.innerHeight - from) / 2) ?? null;
  while (el && el.scrollTop <= 0) el = el.parentElement;
  el?.scrollTo?.({ top: 0, behavior: calm ? "auto" : "smooth" });
}
