/* ============================================================
   KANBO — phone bottom bar: Today · My tasks · [+] · Inbox · More.
   Sits in the main column below the scrolling view, so it never
   overlaps content. More opens the sidebar drawer (projects, Team,
   Search, Settings, the workspace switcher). 56px plus the safe
   area, on --bg-deep, with no blur.
   In the iPhone and Android app the last place is the CRM instead, and
   the drawer opens from the page's top (lib/appBar.ts).
   The centre + opens the phone's quick add (QuickAddSheet, through
   onQuickAdd) when the app gives one, else Quick capture. Neither for
   read-only people: the app passes neither, and the + isn't drawn.
   ============================================================ */
import { Icon } from "./primitives";
import type { Route } from "../app-types";
import { CRM_LINK, PLACES, placeOf, type PlaceId } from "../lib/nav";
import { toTop } from "../lib/appBar";
import { prefetchCapture, prefetchProps } from "../lazyViews";

const MOBILE_CSS = `
.kmnav {
  position: relative; z-index: 6; flex-shrink: 0; display: flex; align-items: stretch;
  padding: 0 max(4px, calc((100% - 680px) / 2)) env(safe-area-inset-bottom, 0px); background: var(--bg-deep); box-shadow: inset 0 1px 0 var(--hairline);
}
.kmnav-slot {
  position: relative; flex: 1 1 0; min-width: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2px;
  height: 56px; padding: 0; border: 0; background: transparent; cursor: pointer; color: var(--ink-3);
  font: 500 11px/16px var(--font-ui, var(--font-display)); -webkit-tap-highlight-color: transparent;
  transition: color var(--d-1, 90ms) var(--ease);
}
.kmnav-slot[data-active="true"] { color: var(--accent-text, var(--accent)); font-weight: 500; }
.kmnav-slot:active:not([data-active="true"]) { color: var(--ink); }
.kmnav-slot:focus-visible { outline-offset: -4px; border-radius: var(--r-md, 8px); }
.kmnav-ico { position: relative; display: grid; place-items: center; width: 24px; height: 24px; }
.kmnav-label { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kmnav-badge {
  position: absolute; top: -5px; left: 14px; display: inline-grid; place-items: center; min-width: 18px; height: 18px; padding: 0 5px;
  border-radius: 999px; background: var(--accent-fill, var(--accent)); color: var(--on-accent);
  font: 500 11px/1 var(--font-mono); font-variant-numeric: tabular-nums; box-shadow: 0 0 0 2px var(--bg-deep);
}
/* a plain primary fill: the glow belongs to the one hero action on the page */
.kmnav-plus {
  display: grid; place-items: center; box-sizing: border-box; width: 48px; height: 40px; border: 1px solid var(--accent-edge); border-radius: var(--r-md, 8px);
  background: var(--accent-fill); color: var(--on-accent);
  transition: background-color var(--d-1, 90ms) var(--ease), transform var(--d-1, 90ms) var(--ease);
}
.kmnav-slot:active .kmnav-plus { background: var(--accent-hover); transform: translateY(0.5px); }
@media (prefers-reduced-motion: reduce) { .kmnav-slot:active .kmnav-plus { transform: none; } }
`;

const place = (id: PlaceId) => PLACES.find((p) => p.id === id)!;

export function MobileNav({ route, setRoute, inboxCount, onCapture, onQuickAdd, onQuickAddIntent, onMore, moreOpen = false, crm }: {
  route: Route;
  setRoute: (r: Route) => void;
  inboxCount: number;
  /** the centre +: quick capture (hidden without it and onQuickAdd, e.g. for guests) */
  onCapture?: () => void;
  /** the centre +: the phone's quick add sheet (QuickAddSheet). Wins over onCapture when both are given. */
  onQuickAdd?: () => void;
  /** a finger landed on the + (fetch the quick add sheet's code before the tap ends) */
  onQuickAddIntent?: () => void;
  /** More: opens the sidebar drawer (hidden without it) */
  onMore?: () => void;
  /** the drawer More opens is open (More's aria-expanded) */
  moreOpen?: boolean;
  /** in the app: the CRM takes More's place. Null: it isn't known yet whether it does, and the place is kept free */
  crm?: { unread: number; open(): void } | null;
  /** a Personal workspace (no team). The bar's slots are the same either way;
   *  the drawer's Team group reads Insights. */
  personal?: boolean;
}) {
  const here = placeOf(route);
  const slot = (id: "today" | "tasks" | "inbox") => {
    const { icon, label, route: to } = place(id);
    const active = here === id;
    const unread = id === "inbox" && inboxCount > 0;
    return (
      <button key={id} type="button" className="kmnav-slot" data-active={active || undefined} aria-current={active ? "page" : undefined}
        aria-label={unread ? `${label}, ${inboxCount} unread` : label} onClick={() => { if (active) toTop(); setRoute(to); }} {...prefetchProps(to)}
        // a task held over Today opens it (lib/dnd spring-loading)
        data-kdnd-spring={id === "today" ? "" : undefined}>
        <span className="kmnav-ico">
          <Icon name={icon} size={22} sw={1.75} />
          {unread && <span className="kmnav-badge" aria-hidden="true">{inboxCount > 99 ? "99+" : inboxCount}</span>}
        </span>
        <span className="kmnav-label" aria-hidden="true">{label}</span>
      </button>
    );
  };
  // Projects and Team live behind More: say so, to the eye and to screen
  // readers ("current"), while you're in one of them
  const inMore = here === "projects" || here === "team";
  return (
    <nav className="kmnav" aria-label="Primary">
      <style>{MOBILE_CSS}</style>
      {slot("today")}
      {slot("tasks")}
      {onQuickAdd ? (
        <button type="button" className="kmnav-slot" aria-label="Add a task" aria-haspopup="dialog" onClick={onQuickAdd} onPointerDown={onQuickAddIntent}>
          <span className="kmnav-plus"><Icon name="plus" size={22} sw={2} /></span>
        </button>
      ) : onCapture && (
        <button type="button" className="kmnav-slot" aria-label="Quick capture" aria-keyshortcuts="Q" onClick={onCapture} onPointerDown={prefetchCapture}>
          <span className="kmnav-plus"><Icon name="plus" size={22} sw={2} /></span>
        </button>
      )}
      {slot("inbox")}
      {crm === null ? <span className="kmnav-slot" aria-hidden="true" /> : crm ? (
        <button type="button" className="kmnav-slot" aria-label={crm.unread > 0 ? `${CRM_LINK.label}, ${crm.unread} unread` : CRM_LINK.label} onClick={crm.open}>
          <span className="kmnav-ico">
            <Icon name={CRM_LINK.icon} size={22} sw={1.75} />
            {crm.unread > 0 && <span className="kmnav-badge" aria-hidden="true">{crm.unread > 99 ? "99+" : crm.unread}</span>}
          </span>
          <span className="kmnav-label" aria-hidden="true">{CRM_LINK.label}</span>
        </button>
      ) : onMore && (
        <button type="button" className="kmnav-slot" data-active={inMore || undefined} aria-current={inMore ? "true" : undefined}
          aria-label="More" aria-haspopup="dialog" aria-expanded={moreOpen} onClick={onMore}>
          <span className="kmnav-ico"><Icon name="menu" size={22} sw={1.75} /></span>
          <span className="kmnav-label" aria-hidden="true">More</span>
        </button>
      )}
    </nav>
  );
}
