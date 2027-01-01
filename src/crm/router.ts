/* ============================================================
   KANBO CRM — addresses. /crm and everything under it: which page an
   address opens, the address of a page, the current one as a hook, and
   a real link. No router library: the History API, like Kanbo's own
   (lib/nav.ts leaves /crm alone; Root's gate opens this area for it).

     /crm                          Home
     /crm/notifications · /crm/ask(/<chat>) · /crm/tasks(/<id>)
     /crm/notes(/<id>) · /crm/emails(/outbox|/templates)(?open=<id>) · /crm/calls(/<id>)
     /crm/reports(/<id>)
     /crm/campaigns(/new|/<id>(/report|/design)) · /crm/campaigns/contacts(/<id>) · /crm/campaigns/audiences(/<id>) · /crm/campaigns/settings(/<brand>)
     /crm/sequences(/<id>(/people|/settings))
     /crm/workflows(/<id>(/runs|/settings)(?run=<id>))
     /crm/o/<object>(?view=<id>) · /crm/o/<object>/<record>(/<tab>)
     /crm/l/<list>(?view=<id>)
     /crm/import(/history|/notes|/tasks)(?object=<slug>|?list=<id>)(&draft=<id>)
     /crm/settings(/<section>(/<id>(/<sub>)))
   ============================================================ */
import { createElement, forwardRef, useSyncExternalStore, type AnchorHTMLAttributes, type MouseEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { beforeLeaving } from "../lib/beforeLeaving";
import { pageGoing } from "../lib/pageGoing";
import { afterStep, moved, overPage, ownStep } from "../lib/backSteps";
import type { CrmRoute } from "./contracts";

export type { CrmRoute };

export const CRM_ROOT = "/crm";
const SECTIONS = ["general", "objects", "lists", "email", "members", "templates", "rules", "data"] as const;
type Section = typeof SECTIONS[number];

const enc = encodeURIComponent;
const dec = (s: string): string => { try { return decodeURIComponent(s); } catch { return s; } };
const oneOf = <T extends string>(list: readonly T[], v: string | undefined): v is T => !!v && (list as readonly string[]).includes(v);
const query = (q: Record<string, string | undefined>): string => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v) p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : "";
};

/** Is this address the CRM's? ("/crm" and everything under it, never "/crmx") */
export function isCrmAddress(pathname: string): boolean {
  return pathname === CRM_ROOT || pathname.startsWith(`${CRM_ROOT}/`);
}

export function crmPath(r: CrmRoute): string {
  const at = (...seg: (string | undefined)[]) => [CRM_ROOT, ...seg.filter((s): s is string => !!s).map(enc)].join("/");
  switch (r.page) {
    case "home": return CRM_ROOT;
    case "notifications": return at(r.page);
    case "tasks": case "ask": case "notes": case "calls": case "reports": return at(r.page, r.id);
    case "emails": return at("emails", r.tab && r.tab !== "all" ? r.tab : undefined) + query({ open: r.open });
    case "campaigns": return at("campaigns", r.tab, r.id, r.id && !r.tab ? r.view : undefined);
    case "sequences": return at("sequences", r.id, r.id && r.tab && r.tab !== "steps" ? r.tab : undefined);
    case "workflows": return at("workflows", r.id, r.id && r.tab && r.tab !== "editor" ? r.tab : undefined) + (r.id ? query({ run: r.runId }) : "");
    case "object": return at("o", r.slug) + query({ view: r.view });
    case "record": return at("o", r.slug, r.id, r.tab && r.tab !== "overview" ? r.tab : undefined);
    case "list": return at("l", r.id) + query({ view: r.view });
    case "import": return at("import", r.tab) + query({ object: r.objectSlug, list: r.listId, draft: r.draftId });
    case "settings": return at("settings", r.section === "general" && !r.id ? undefined : r.section, r.id, r.id ? r.sub : undefined);
  }
}

/** The page at an address; anything unknown is Home. */
export function parseCrmPath(pathname: string, search: string): CrmRoute {
  const seg = pathname.replace(/\/{2,}/g, "/").replace(/\/+$/, "").split("/").slice(2).map(dec);
  const q = new URLSearchParams(search);
  const [page, a, b, c] = seg;
  switch (page) {
    case "notifications": return { page };
    case "tasks": case "ask": case "notes": case "calls": case "reports": return a ? { page, id: a } : { page };
    case "emails": {
      const open = q.get("open") || undefined;
      return { page, ...(oneOf(["all", "outbox", "templates"] as const, a) && a !== "all" ? { tab: a } : {}), ...(open ? { open } : {}) };
    }
    case "campaigns":
      if (oneOf(["contacts", "audiences", "settings"] as const, a)) return { page, tab: a, ...(b ? { id: b } : {}) };
      return a ? { page, id: a, ...(oneOf(["report", "design"] as const, b) ? { view: b } : {}) } : { page };
    case "sequences":
      if (!a) return { page };
      return oneOf(["steps", "people", "settings"] as const, b) && b !== "steps" ? { page, id: a, tab: b } : { page, id: a };
    case "workflows": {
      if (!a) return { page };
      const run = q.get("run") || undefined;
      return { page, id: a, ...(oneOf(["editor", "runs", "settings"] as const, b) && b !== "editor" ? { tab: b } : {}), ...(run ? { runId: run } : {}) };
    }
    case "o": {
      if (!a) return { page: "home" };
      if (b) return { page: "record", slug: a, id: b, ...(c && c !== "overview" ? { tab: c } : {}) };
      const view = q.get("view") || undefined;
      return { page: "object", slug: a, ...(view ? { view } : {}) };
    }
    case "l": {
      if (!a) return { page: "home" };
      const view = q.get("view") || undefined;
      return { page: "list", id: a, ...(view ? { view } : {}) };
    }
    case "import": {
      const objectSlug = q.get("object") || undefined, listId = q.get("list") || undefined, draftId = q.get("draft") || undefined;
      return { page, ...(oneOf(["history", "notes", "tasks"] as const, a) ? { tab: a } : {}), ...(objectSlug ? { objectSlug } : {}), ...(listId ? { listId } : {}), ...(draftId ? { draftId } : {}) };
    }
    case "settings":
      if (!oneOf(SECTIONS, a)) return { page, section: "general" };
      return { page, section: a as Section, ...(b ? { id: b } : {}), ...(b && c ? { sub: c } : {}) };
    default: return { page: "home" };
  }
}

/* ---------------- the current address ---------------- */

const NAV_EVENT = "kanbo:crm-nav";
let memo: { key: string; route: CrmRoute } | null = null;
/** The page this address opens (the same object while the address is the same). */
export function currentRoute(): CrmRoute {
  const { pathname, search } = window.location;
  const key = pathname + search;
  if (memo?.key !== key) memo = { key, route: parseCrmPath(pathname, search) };
  return memo.route;
}
let hearing = 0;   // how many are drawn from the address: none, and the CRM isn't on the screen
function subscribe(cb: () => void): () => void {
  hearing++;
  window.addEventListener("popstate", cb);
  window.addEventListener(NAV_EVENT, cb);
  return () => { hearing--; window.removeEventListener("popstate", cb); window.removeEventListener(NAV_EVENT, cb); };
}
/** What's being typed counts as finished, just as it does when somebody clicks elsewhere: the field is left, and a panel over the page
 *  gets the click beside it that closes it. Each is drawn before the next, which works from what the last one said. */
function finishTyping(): void {
  const at = document.activeElement as HTMLElement | null;
  const typing = !!at?.matches("input, textarea, select, [contenteditable], [role=slider], [data-kpop] *");
  if (at && typing) {
    // In a tab behind another, or a window behind another, Chrome takes the field's focus away without telling it: then it's told here.
    let heard = false;
    const hear = () => { heard = true; };
    at.addEventListener("focusout", hear);
    flushSync(() => { at.blur(); if (!heard) at.dispatchEvent(new FocusEvent("focusout", { bubbles: true })); });
    at.removeEventListener("focusout", hear);
  }
  for (const panel of [...document.querySelectorAll<HTMLElement>("[data-kpop]")].reverse()) flushSync(() => panel.click());
  // One that's still there may belong to something that stays as the page changes (the Ask panel beside it): the cursor goes back in it.
  if (at && typing && !pageGoing() && at.isConnected && document.activeElement === document.body) at.focus({ preventScroll: true });
}
beforeLeaving(() => {
  // (a step back that stays on the page, as a phone's does from something open over it, leaves nothing: backSteps.ts sees to that)
  if (hearing && (pageGoing() || (!ownStep() && memo?.key !== window.location.pathname + window.location.search))) finishTyping();
});
export function useCrmRoute(): CrmRoute {
  return useSyncExternalStore(subscribe, currentRoute, currentRoute);
}

/** Something on the page may not want to be left (unsaved work): it can say no. Returns the clean-up. */
type Guard = (to: CrmRoute | null) => boolean;
const guards = new Set<Guard>();
export function guardNavigation(g: Guard): () => void { guards.add(g); return () => { guards.delete(g); }; }

/** Ask the same of leaving the CRM altogether (Back to Kanbo). The guard hears null for where to. */
export function mayLeave(): boolean { for (const g of guards) if (!g(null)) return false; return true; }

/** Go to a page of the CRM. Going where you already are does nothing to Back. `hash`: with the # of the address it's from (one comment on a record). */
export function go(r: CrmRoute, opts: { replace?: boolean; hash?: string } = {}): void {
  if (afterStep(() => go(r, opts))) return;
  const to = crmPath(r);
  if (!opts.replace) for (const g of guards) if (!g(r)) return;
  const here = window.location.pathname + window.location.search, whole = to + (opts.hash ?? "");
  if (opts.replace || to === here) window.history.replaceState(window.history.state, "", whole);
  else window.history[overPage() ? "replaceState" : "pushState"]({}, "", whole);   // (on a phone, from something open over the page: Back returns to the page)
  moved();
  window.dispatchEvent(new Event(NAV_EVENT));
}

/** Is a click ours to handle, or the browser's (a new tab, a new window, a download)? */
export function plainClick(e: Pick<MouseEvent, "metaKey" | "ctrlKey" | "shiftKey" | "altKey" | "button" | "defaultPrevented">): boolean {
  return !e.defaultPrevented && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0;
}

export interface CrmLinkProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> { to: CrmRoute; replace?: boolean; children?: ReactNode }
/** A real link: ⌘-click, middle-click and "Copy link address" all work. onClick may preventDefault to take over. */
export const CrmLink = forwardRef<HTMLAnchorElement, CrmLinkProps>(function CrmLink({ to, replace, onClick, children, ...rest }, ref) {
  return createElement("a", {
    ...rest, ref, href: crmPath(to),
    onClick: (e: MouseEvent<HTMLAnchorElement>) => {
      onClick?.(e);
      if (!plainClick(e) || (rest.target && rest.target !== "_self")) return;
      e.preventDefault();
      go(to, { replace });
    },
  }, children);
});
