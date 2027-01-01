/* ============================================================
   KANBO — PageHeader: one 56px row per page (title and meta on
   the left; page actions, "Search or ask Kanbo" and the New task
   split button on the right), an optional 2px momentum line and
   an optional 44px tabs row. There is no separate top bar.
   Phones get a 52px row (44px once the page scrolls) with search
   and the account button; the switcher and tabs scroll sideways
   in a 40px row underneath.
   `Topbar` stays exported as a thin alias for the old call sites.
   ============================================================ */
import { useEffect, useRef, useState } from "react";
import type { CSSProperties, ReactNode, RefObject } from "react";
import { Icon, Avatar, KanboLogo, Segmented, Button, IconButton, Kbd, Tabs, ProjectCover, ProjectTile, projectIdentity, type TabItem, type ProjectLike } from "./primitives";
import { Popover } from "./primitives/Popover";
import { getMember } from "../data/data";
import { FROM_TEMPLATE_MENU } from "./templates/menu";
import type { IconName } from "../data/types";

/** Under `query`, rows matching `row` show the search as its icon. */
const foldSearch = (query: string, row: string) =>
  `${query} { ${row} .kph-search { display: none; } ${row} .kph-search-ico { display: inline-grid; } }`;

/** Under `query`, rows matching `row` draw New task as a square + (its name
 *  stays in aria-label, and the tooltip says it). */
const compactCreate = (query: string, row: string) => `${query} {
  ${row} .kph-create-main { width: var(--h-md, 32px); padding: 0; justify-content: center; }
  ${row} .kph-create-main .kbtn-label { display: none; }
  ${row} .kph-create-main::after { content: attr(data-tip); }
}`;

/* The header's layout lives beside it (like the Sidebar's). Tokens that are
   new in Paper & Navy are read with a fallback, so it renders correctly
   before and after the token pass. */
const HEADER_CSS = `
.kph { position: sticky; top: 0; z-index: var(--z-header, 10); flex-shrink: 0; min-width: 0; }
/* desktop: always on the page colour, so nothing ever shows through the row,
   with Navy's halo pinned to the window just where the backdrop draws it (the
   row starts past the sidebar, hence "fixed"), so the row shows no seam */
.kph:not([data-mobile]) { container: kph / inline-size; background: var(--halo, none) fixed, var(--bg); }
.kph-row { display: flex; align-items: center; gap: 12px; min-width: 0; height: var(--header-h, 56px); padding: 0 var(--gutter, 32px); }
.kph:not([data-mobile]):not([data-tabs]):not([data-momentum]) > .kph-row { box-shadow: inset 0 -1px 0 var(--hairline); }
/* the title block (leading, h1, meta) and, on a project, its add-on */
.kph-heading { display: flex; align-items: center; flex: 1 1 auto; min-width: 0; }
.kph-lead { display: flex; align-items: center; gap: 12px; flex: 1 1 auto; min-width: 0; }
.kph-leading { display: inline-flex; align-items: center; flex-shrink: 0; }
.kph .kph-title {
  flex: 0 1 auto; min-width: 0; margin: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-wrap: nowrap;
  font: 600 16px/24px var(--font-head); letter-spacing: -0.014em; color: var(--ink);
}
/* the title keeps its room and a long meta gives way (it starts from zero and
   takes what's left) */
.kph-meta { flex: 1 1 0%; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: 400 13px/20px var(--font-ui); font-variant-numeric: tabular-nums; color: var(--ink-3); }
/* The page's h1 outranks its add-on (status, progress, people). Beside one,
   the title block keeps its natural width, capped at the whole heading, and
   the add-on has what's left: so when the row runs short the add-on gives up
   its room first, and the title only starts to truncate once that's gone. An
   add-on that no longer fits whole isn't drawn cut: it hides (visibility, so
   the layout never changes under it, and its pill can't take focus unseen). */
.kph[data-addon] .kph-lead { flex: 0 0 auto; max-width: 100%; }
.kph[data-addon] .kph-meta { flex: 0 1 auto; }
.kph-addon { display: flex; align-items: center; gap: 8px; flex: 0 1 auto; min-width: 0; padding: 6px 0 6px 12px; overflow: hidden; }
.kph-addon[data-clipped] { visibility: hidden; }
/* page controls, then search and New task, on the right */
.kph-aux, .kph-end, .kph-actions { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
.kph-aux, .kph-end { margin-left: auto; }
.kph-aux + .kph-end { margin-left: 0; }
.kph-sep { flex-shrink: 0; width: 1px; height: 16px; margin-left: 4px; background: var(--hairline-strong); }

/* Search or ask Kanbo: a plain 240px field that opens the palette */
.kph-search {
  display: inline-flex; align-items: center; gap: 8px; flex-shrink: 0; width: 240px; height: var(--h-md, 32px); padding: 0 6px 0 10px;
  border: 0; border-radius: var(--r-sm, 6px); background: var(--field-bg); box-shadow: inset 0 0 0 1px var(--hairline-strong); color: var(--ink-4); cursor: pointer; text-align: left;
  font: 400 13px/20px var(--font-ui, var(--font-display));
  transition: box-shadow var(--d-1, 90ms) var(--ease), color var(--d-1, 90ms) var(--ease);
}
.kph-search:hover { box-shadow: inset 0 0 0 1px var(--field-border-hover); color: var(--ink-3); }
.kph-search > svg { color: var(--icon-quiet, var(--ink-4)); }
.kph-search-text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kph .kph-search-ico { display: none; }

/* New task: a primary split button */
.kph-create { display: inline-flex; align-items: stretch; flex-shrink: 0; }
.kph .kph-create-main { position: relative; border-right: 0; border-top-right-radius: 0; border-bottom-right-radius: 0; }
.kph .kph-create-main:focus-visible { z-index: 1; }
/* (its tooltip only appears once its words have gone) */
.kph .kph-create-main::after { content: none; }
.kph .kph-create-more {
  width: 28px; padding: 0; border-top-left-radius: 0; border-bottom-left-radius: 0;
}
.kph .kph-create-more svg { transition: transform var(--d-2, 160ms) var(--ease); }
.kph .kph-create-more[aria-expanded="true"] svg { transform: rotate(180deg); }

/* A narrow header gives way by its own width, not the window's: from 1280px
   the task panel docks and takes 480px of the column, so a 1280px window
   with a task open leaves the header about 570px wide. In order (widths
   measured on Today, a project and Projects, with room to spare):
   1. "Search or ask Kanbo" folds into its icon: under 1180px beside a title
      add-on, 920px with a switcher or page actions, 720px on any page;
   2. the title add-on goes, under 960px (the project's About has it all);
   3. the meta goes rather than end as a stub: under 700px with a switcher and
      actions, 590px with either;
   4. New task keeps its + and its name but loses its words: under 780px
      beside an add-on (the project's name comes first), 610px with a
      switcher and actions, 500px with either, 480px on any page;
   5. under 600px beside an add-on, the separator and leading glyph go.
   The title, page controls, search and New task always share one 56px row. */
${foldSearch("@container kph (max-width: 1179px)", ".kph[data-addon]")}
${foldSearch("@container kph (max-width: 919px)", ".kph[data-busy]")}
${foldSearch("@container kph (max-width: 719px)", ".kph")}
@container kph (max-width: 959px) { .kph .kph-addon { display: none; } }
@container kph (max-width: 699px) { .kph[data-crowded] .kph-meta { display: none; } }
@container kph (max-width: 589px) { .kph[data-busy] .kph-meta { display: none; } }
${compactCreate("@container kph (max-width: 779px)", ".kph[data-addon]")}
${compactCreate("@container kph (max-width: 609px)", ".kph[data-crowded]")}
${compactCreate("@container kph (max-width: 499px)", ".kph[data-busy]")}
${compactCreate("@container kph (max-width: 479px)", ".kph")}
@container kph (max-width: 599px) { .kph[data-addon] .kph-sep, .kph[data-addon] .kph-leading { display: none; } }
/* (a browser without container queries folds the search by the window's width) */
@supports not (container-type: inline-size) {
  ${foldSearch("@media (max-width: 1279px)", ".kph[data-busy]")}
  ${foldSearch("@media (max-width: 1023px)", ".kph")}
}

/* momentum: 2px, the day's done share in the accent */
.kph-momentum { position: relative; height: 2px; overflow: hidden; background: var(--fill-1); }
.kph-momentum-fill {
  position: absolute; inset: 0 auto 0 0; max-width: 100%; border-radius: 0 2px 2px 0;
  background: var(--accent);
  transition: width var(--d-3, 240ms) var(--ease);
}
.kph-tabs > .ktabs { padding: 0 var(--gutter, 32px); }

/* tooltips hang below the header's icon buttons (above, they'd leave the window) */
.kph [data-tip]::after { top: calc(100% + 8px); bottom: auto; }

/* ---- phone ---- */
.kph-sentinel { flex-shrink: 0; height: 8px; margin-bottom: -8px; pointer-events: none; }
/* At rest the halo shows through. From the first pixel of scroll the header
   sits at the top of the window and turns opaque at once (no fade, so content
   never shows through it), drawing the halo sized and placed as the window's
   backdrop draws it, so the switch is invisible. */
.kph[data-mobile][data-scrolled] { background: var(--halo, none) 0 0 / 100vw 100vh no-repeat, var(--bg); }
/* After 8px it tightens from 52 to 44px. The 8px it gives up moves into its
   bottom margin, so the page below never moves and its scroll height never
   changes: a page only just taller than the window can't bounce the header
   between its two heights. */
.kph[data-mobile] { transition: margin-bottom var(--d-2, 160ms) var(--ease); }
.kph[data-mobile][data-stuck="true"] { margin-bottom: 8px; }
.kph[data-mobile] > .kph-row { height: 52px; gap: 10px; padding: 0 var(--gutter, 16px); transition: height var(--d-2, 160ms) var(--ease); }
.kph[data-mobile] .kph-lead { gap: 10px; }
.kph[data-mobile] .kph-title { font-size: 17px; line-height: 24px; transition: font-size var(--d-2, 160ms) var(--ease); }
.kph[data-mobile] .kph-meta { font-size: 12px; }
.kph[data-mobile][data-stuck="true"] > .kph-row { height: 44px; }
.kph[data-mobile][data-stuck="true"] .kph-title { font-size: 16px; }
.kph[data-mobile] .kph-end { gap: 4px; margin-right: -6px; }
.kph-glyph { display: inline-flex; flex-shrink: 0; }
.kph-me {
  position: relative; display: grid; place-items: center; flex-shrink: 0; width: 32px; height: 32px; padding: 0;
  border: 0; border-radius: 50%; background: transparent; color: var(--ink-3); cursor: pointer;
}
.kph-me-fallback { display: grid; place-items: center; width: 28px; height: 28px; border-radius: 50%; background: var(--fill-2); }
.kph[data-mobile] :is(.kibtn, .kph-me)::before {
  content: ""; position: absolute; left: 50%; top: 50%; width: 44px; height: 44px; translate: -50% -50%;
}
.kph-sub {
  display: flex; align-items: center; gap: 8px; height: 40px; padding: 0 var(--gutter, 16px);
  overflow-x: auto; overflow-y: hidden; scrollbar-width: none; overscroll-behavior-x: contain;
}
.kph-sub::-webkit-scrollbar { display: none; }
.kph-sub > * { flex-shrink: 0; }
.kph[data-mobile] .kph-tabs > .ktabs { height: 40px; padding: 0 var(--gutter, 16px); }
.kph[data-mobile]:not([data-tabs]) > :last-child { box-shadow: inset 0 -1px 0 var(--hairline); }
.kph[data-mobile][data-momentum]:not([data-tabs]) > .kph-momentum:last-child { box-shadow: none; }

/* ---- a project page: its identity header ----
   The cover band (140px) runs behind the header row; the 64px tile overlaps
   its bottom edge, half on and half off, ringed in the page colour; the name
   (24px), actions and meta line sit beside the tile, under the band. No
   words ever sit on the cover itself: the row's controls on it are opaque. */
.kph-hero { position: relative; }
.kph-hero > .kph-cover { position: absolute; top: 0; left: 0; right: 0; }
.kph-hero > .kph-row { position: relative; z-index: 1; }
.kph-hero-body {
  position: relative; z-index: 1; display: flex; flex-direction: column; gap: 2px; min-width: 0;
  margin-top: calc(var(--kph-cover-h, 140px) - var(--header-h, 56px));
  padding: 6px var(--gutter, 32px) 10px calc(var(--gutter, 32px) + 80px);
}
.kph-hero-line { display: flex; align-items: center; gap: 16px; min-width: 0; min-height: 36px; }
.kph[data-hero] .kph-hero-line .kph-title { font: 600 24px/32px var(--font-head); letter-spacing: -0.019em; }
.kph-hero-line > .kph-actions { margin-left: auto; }
.kph-hero-meta { display: flex; align-items: center; gap: 12px; min-width: 0; min-height: 28px; overflow: hidden; }
.kph-hero-meta > .kph-meta { flex: 0 1 auto; padding-top: 0; }
/* the way back to the directory, and search: opaque on the cover */
.kph-crumb {
  display: inline-flex; align-items: center; gap: 2px; flex-shrink: 0; height: 28px; padding: 0 10px 0 4px;
  border-radius: var(--r-sm, 6px); background: var(--surface-raised); box-shadow: var(--e1);
  font: 500 12px/16px var(--font-ui, var(--font-display)); color: var(--ink-2); text-decoration: none;
  transition: color var(--d-1, 90ms) var(--ease), background var(--d-1, 90ms) var(--ease);
}
.kph-crumb > svg { color: var(--icon-quiet, var(--ink-4)); }
.kph-crumb:hover { color: var(--ink); background: linear-gradient(var(--fill-1), var(--fill-1)), var(--surface-raised); }
.kph[data-hero] .kph-hero .kph-search { background: var(--surface-raised); box-shadow: var(--e1); color: var(--ink-3); }
.kph[data-hero] .kph-hero .kph-search:hover { background: linear-gradient(var(--fill-1), var(--fill-1)), var(--surface-raised); }
.kph[data-hero] .kph-hero .kph-search-ico { background: var(--surface-raised); box-shadow: var(--e1); }
/* a narrow column (a docked task panel) keeps the name: Draft update folds first */
@container kph (max-width: 759px) { .kph[data-hero] .kph-hero-line .kpj-hide-phone { display: none; } }
/* phone: the band scrolls away above the sticky header; its tile overlaps the
   header row, so the name starts clear of it until the header sticks, when a
   20px tile takes its place */
.kph-mcover { position: relative; }
.kph[data-mobile][data-hero] .kph-lead { transition: padding-left var(--d-2, 160ms) var(--ease); }
.kph[data-mobile][data-hero]:not([data-scrolled]) .kph-lead { padding-left: 76px; }
.kph[data-mobile][data-hero]:not([data-scrolled]) .kph-leading { display: none; }

@media (prefers-reduced-motion: reduce) {
  .kph, .kph-row, .kph-title, .kph-lead, .kph-momentum-fill, .kph .kph-create-more svg { transition: none !important; }
}
`;

/* ---------------- menu item (shared with the Sidebar's account menu) ---------------- */

const MENU_ITEM: CSSProperties = {
  display: "flex", alignItems: "center", gap: 10, width: "100%", height: 32, padding: "0 8px",
  border: 0, borderRadius: "var(--r-sm, 6px)", background: "transparent", cursor: "pointer", textAlign: "left",
  color: "var(--ink)", font: "500 13px/20px var(--font-ui, var(--font-display))", whiteSpace: "nowrap",
};

/** One row of a chrome menu (inside a Popover): a 16px quiet icon, the label
 *  and an optional shortcut. Popover supplies the hover and focus styles. */
export function MenuItem({ icon, label, kbd, onClick }: {
  icon?: IconName;
  label: string;
  /** a shortcut hint, shown on the right (visual only) */
  kbd?: string;
  onClick: () => void;
}) {
  return (
    <button type="button" role="menuitem" style={MENU_ITEM} onClick={onClick}>
      {icon && <Icon name={icon} size={16} sw={1.75} style={{ color: "var(--icon-quiet, var(--ink-4))" }} />}
      <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" }}>{label}</span>
      {kbd && <span aria-hidden="true" style={{ display: "inline-flex" }}><Kbd>{kbd}</Kbd></span>}
    </button>
  );
}

/** A hairline between groups of menu items. */
export function MenuSeparator() {
  return <div role="separator" style={{ height: 1, margin: "4px 0", background: "var(--hairline)" }} />;
}

/* ---------------- PageHeader ---------------- */

export interface PageHeaderProps {
  title: string;
  meta?: string;
  leading?: ReactNode;
  titleAddon?: ReactNode;
  /** items with `spring`: a task dragged over one and held there picks it (Today's Day / Week) */
  switcher?: { items: { id: string; label: string; spring?: boolean }[]; value: string; onChange: (id: string) => void; label: string; onIntent?: (id: string) => void };
  actions?: ReactNode;
  tabs?: TabItem[];
  tabValue?: string;
  onTab?: (id: string) => void;
  tabsLabel?: string;
  tabsTrailing?: ReactNode;
  /** 0..1: the 2px progress line under the header (Today) */
  momentum?: number | null;
  /** the momentum line's accessible name, e.g. "Today's work done, 2 of 7" */
  momentumLabel?: string;
  onSearch: () => void;
  /** null hides New task (guests). Menu items without a handler are left out. */
  create: { onNewTask: () => void; onQuickCapture?: () => void; onFromTemplate?: () => void; onPasteNotes?: () => void; onImport?: () => void; onNewProject?: () => void } | null;
  isMobile?: boolean;
  onOpenSettings?: () => void;
  userId?: string;
  /** phone: a menu button before the title (the old drawer trigger; the bottom bar's More replaces it) */
  onMenu?: () => void;
  /** A project page wears its identity: the cover band runs behind the header
   *  row, the tile overlaps the band's bottom edge, and the title (28px), the
   *  actions and `titleAddon` (the meta line) sit under it. `crumb` leads back
   *  to the directory. (Phones: the band scrolls away above the sticky row.) */
  identity?: { project: ProjectLike; crumb?: { label: string; href: string; onClick: () => void } };
}

/** How far the page has scrolled past the header, read from an 8px sentinel
 *  placed just above the sticky header (an IntersectionObserver, no scroll
 *  listener): `scrolled` from the first pixel (the sentinel is partly hidden;
 *  the header now sits at the top with content under it), `stuck` from the
 *  eighth (the sentinel has gone). */
function useScrollState(sentinel: RefObject<HTMLElement>): { scrolled: boolean; stuck: boolean } {
  const [state, setState] = useState({ scrolled: false, stuck: false });
  useEffect(() => {
    const el = sentinel.current;
    if (!el || typeof IntersectionObserver !== "function") return;
    // (0.9, not 1: a sentinel on a fractional pixel may never report exactly 1)
    const io = new IntersectionObserver(([entry]) => {
      const stuck = !entry.isIntersecting;
      const scrolled = stuck || entry.intersectionRatio < 0.9;
      setState((s) => (s.stuck === stuck && s.scrolled === scrolled ? s : { scrolled, stuck }));
    }, { threshold: [0, 0.9, 1] });
    io.observe(el);
    return () => io.disconnect();
  }, [sentinel]);
  return state;
}

/** Marks the title add-on data-clipped while its content is wider than the
 *  room it has, which hides it rather than drawing it cut. (Visibility only:
 *  no layout changes, so this can't feed back into the sizes it watches.) */
function useClipMark(ref: RefObject<HTMLElement>) {
  // (re-attached after each render, in case the add-on's content was
  // replaced; observing reports at once, after layout, so that's the check)
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver !== "function") return;
    const ro = new ResizeObserver(() => el.toggleAttribute("data-clipped", el.scrollWidth > el.clientWidth + 1));
    ro.observe(el);
    for (const child of Array.from(el.children)) ro.observe(child);
    return () => ro.disconnect();
  });
}

function Momentum({ value, label }: { value: number; label?: string }) {
  const pct = Math.round(Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0)) * 100);
  return (
    <div className="kph-momentum" role="progressbar" aria-label={label ?? "Today's work done"}
      aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
      <span className="kph-momentum-fill" style={{ width: `${pct}%` }} />
    </div>
  );
}

/** "+ New task" with a chevron that opens every other way to create. */
function CreateSplit({ create }: { create: NonNullable<PageHeaderProps["create"]> }) {
  const [open, setOpen] = useState(false);
  const moreRef = useRef<HTMLButtonElement>(null);
  // (closing hands focus back to the chevron before a dialog the item opens
  // takes it, so that dialog returns focus there when it closes)
  const pick = (run?: () => void) => () => { setOpen(false); run?.(); };
  return (
    <div className="kph-create" role="group" aria-label="Create">
      {/* (named even when a narrow header hides its words) */}
      <Button variant="primary" icon="plus" className="kph-create-main" aria-label="New task" data-tip="New task" aria-keyshortcuts="C" data-tour="capture"
        onClick={create.onNewTask}>New task</Button>
      <Button ref={moreRef} variant="primary" icon="chevronDown" className="kph-create-more"
        aria-label="More ways to create" aria-haspopup="menu" aria-expanded={open}
        onClick={() => setOpen((v) => !v)} />
      <Popover open={open} anchorRef={moreRef} onClose={() => setOpen(false)} align="end" label="Create" minWidth={232} style={{ padding: 4 }}>
        <MenuItem icon="plus" label="New task" kbd="C" onClick={pick(create.onNewTask)} />
        {create.onQuickCapture && <MenuItem icon="zap" label="Quick capture" kbd="Q" onClick={pick(create.onQuickCapture)} />}
        {create.onFromTemplate && <MenuItem icon={FROM_TEMPLATE_MENU.icon} label={FROM_TEMPLATE_MENU.label} onClick={pick(create.onFromTemplate)} />}
        {create.onPasteNotes && <MenuItem icon="notes" label="Paste notes → tasks" onClick={pick(create.onPasteNotes)} />}
        {create.onImport && <MenuItem icon="layers" label="Import tasks…" onClick={pick(create.onImport)} />}
        {create.onNewProject && (
          <>
            <MenuSeparator />
            <MenuItem icon="projects" label="New project" onClick={pick(create.onNewProject)} />
          </>
        )}
      </Popover>
    </div>
  );
}

/** A link that routes in place on a plain click (a modified click opens a new tab, as links do). */
function Crumb({ crumb }: { crumb: NonNullable<NonNullable<PageHeaderProps["identity"]>["crumb"]> }) {
  return (
    <a className="kph-crumb" href={crumb.href} onClick={(e) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault(); crumb.onClick();
    }}>
      <Icon name="chevronLeft" size={16} sw={1.75} />{crumb.label}
    </a>
  );
}

export function PageHeader({ title, meta, leading, titleAddon, switcher, actions, tabs, tabValue, onTab, tabsLabel, tabsTrailing, momentum, momentumLabel, onSearch, create, isMobile, onOpenSettings, userId, onMenu, identity }: PageHeaderProps) {
  const sentinelRef = useRef<HTMLDivElement>(null);
  const addonRef = useRef<HTMLDivElement>(null);
  const { scrolled, stuck } = useScrollState(sentinelRef);
  useClipMark(addonRef);
  const hasTabs = !!tabs && tabs.length > 0;
  const hasMomentum = momentum != null;
  const segmented = switcher && (
    <Segmented options={switcher.items.map((i) => ({ value: i.id, label: i.label, spring: i.spring }))} value={switcher.value} onChange={switcher.onChange} ariaLabel={switcher.label} onIntent={switcher.onIntent} />
  );
  const tabsRow = (trailing: ReactNode) => hasTabs && (
    <div className="kph-tabs">
      <Tabs items={tabs!} value={tabValue ?? ""} onChange={onTab ?? (() => {})} label={tabsLabel ?? title} mode="nav" trailing={trailing} />
    </div>
  );
  const searchLabel = "Search or ask Kanbo";

  if (isMobile) {
    const sub = segmented || titleAddon || (actions && !hasTabs);
    const lead = identity ? <ProjectTile project={identity.project} size={20} /> : leading;
    return (
      <>
        {identity && (
          <div className="kph-mcover">
            {/* (its picture hangs into the row below: beside the menu button, never on it) */}
            <ProjectCover project={identity.project} size="page" height={104} tile={64} reserve={false} tileInset={onMenu ? 50 : undefined} />
          </div>
        )}
        <div ref={sentinelRef} className="kph-sentinel" aria-hidden="true" />
        <header className="kph" data-mobile="" data-hero={identity ? "" : undefined} data-scrolled={scrolled || undefined} data-stuck={stuck || undefined} data-tabs={hasTabs || undefined} data-momentum={hasMomentum || undefined}>
          <div className="kph-row">
            {onMenu && <IconButton icon="menu" label="Open menu" onClick={onMenu} style={{ marginLeft: -6 }} />}
            <div className="kph-lead">
              {lead ? <span className="kph-leading">{lead}</span> : <span className="kph-glyph" aria-hidden="true"><KanboLogo size={20} /></span>}
              <h1 className="kph-title">{title}</h1>
              {meta && <span className="kph-meta">{meta}</span>}
            </div>
            <div className="kph-end">
              <IconButton icon="search" label={searchLabel} onClick={onSearch} />
              {onOpenSettings && (
                <button type="button" className="kph-me" aria-label="Settings" onClick={onOpenSettings}>
                  {userId && getMember(userId)
                    ? <Avatar id={userId} size={28} />
                    : <span className="kph-me-fallback"><Icon name="user" size={16} sw={1.75} /></span>}
                </button>
              )}
            </div>
          </div>
          {hasMomentum && <Momentum value={momentum!} label={momentumLabel} />}
          {sub && (
            <div className="kph-sub">
              {segmented}
              {titleAddon}
              {!hasTabs && actions}
            </div>
          )}
          {tabsRow(hasTabs && (tabsTrailing || actions) ? <>{tabsTrailing}{actions}</> : null)}
        </header>
        <style>{HEADER_CSS}</style>
      </>
    );
  }

  const searchField = (
    <>
      <button type="button" className="kph-search" aria-label={searchLabel} aria-keyshortcuts="Meta+K Control+K" onClick={onSearch} data-tour="search">
        <Icon name="search" size={14} sw={1.75} />
        <span className="kph-search-text">{searchLabel}</span>
        <span aria-hidden="true" style={{ display: "inline-flex" }}><Kbd>⌘K</Kbd></span>
      </button>
      <IconButton icon="search" label={searchLabel} className="kph-search-ico" aria-keyshortcuts="Meta+K Control+K" onClick={onSearch} data-tour="search" />
    </>
  );

  if (identity) {
    return (
      <>
        <div ref={sentinelRef} className="kph-sentinel" aria-hidden="true" />
        <header className="kph" data-hero="" data-tabs={hasTabs || undefined} data-momentum={hasMomentum || undefined}>
          <div className="kph-hero kp" style={projectIdentity(identity.project).style}>
            <ProjectCover project={identity.project} size="page" tile={64} reserve={false} className="kph-cover" />
            <div className="kph-row">
              <div className="kph-heading">{identity.crumb && <Crumb crumb={identity.crumb} />}</div>
              <div className="kph-end">
                {searchField}
                {create && <CreateSplit create={create} />}
              </div>
            </div>
            <div className="kph-hero-body">
              <div className="kph-hero-line">
                <h1 className="kph-title" title={title}>{title}</h1>
                {actions && <div className="kph-actions">{actions}</div>}
              </div>
              {(titleAddon || meta) && (
                <div className="kph-hero-meta">
                  {titleAddon}
                  {meta && <span className="kph-meta">{meta}</span>}
                </div>
              )}
            </div>
          </div>
          {hasMomentum && <Momentum value={momentum!} label={momentumLabel} />}
          {tabsRow(tabsTrailing)}
        </header>
        <style>{HEADER_CSS}</style>
      </>
    );
  }

  // how much the row carries decides how early it gives way (HEADER_CSS)
  const aux = !!(segmented || actions);
  return (
    <>
      <div ref={sentinelRef} className="kph-sentinel" aria-hidden="true" />
      <header className="kph" data-busy={aux || titleAddon ? "" : undefined} data-addon={titleAddon ? "" : undefined}
        data-crowded={segmented && actions ? "" : undefined} data-tabs={hasTabs || undefined} data-momentum={hasMomentum || undefined}>
        <div className="kph-row">
          <div className="kph-heading">
            <div className="kph-lead">
              {leading && <span className="kph-leading">{leading}</span>}
              <h1 className="kph-title" title={title}>{title}</h1>
              {meta && <span className="kph-meta">{meta}</span>}
            </div>
            {titleAddon && <div ref={addonRef} className="kph-addon">{titleAddon}</div>}
          </div>
          {aux && (
            <div className="kph-aux">
              {segmented}
              {actions && <div className="kph-actions">{actions}</div>}
              <span className="kph-sep" aria-hidden="true" />
            </div>
          )}
          <div className="kph-end">
            {searchField}
            {create && <CreateSplit create={create} />}
          </div>
        </div>
        {hasMomentum && <Momentum value={momentum!} label={momentumLabel} />}
        {tabsRow(tabsTrailing)}
      </header>
      <style>{HEADER_CSS}</style>
    </>
  );
}

/* ---------------- Topbar (legacy alias) ---------------- */

/** The old top bar's props, drawn by PageHeader. The bell (now the Inbox
 *  badge), the theme button (now in the sidebar footer) and the breadcrumb
 *  kicker are gone: those props are still accepted and ignored. A caller
 *  that passes `onMenu` is on a phone. */
export function Topbar({ title, subtitle, children, onNewTask, onNewProject, onCommand, onMenu, canCreateProject = true }: {
  title?: string;
  subtitle?: string;
  /** (ignored) */
  breadcrumb?: string;
  /** drawn with the page actions */
  children?: ReactNode;
  /** without it there's no New task (guests) */
  onNewTask?: () => void;
  onNewProject?: () => void;
  onCommand: () => void;
  /** (ignored: the Inbox badge replaced the bell) */
  onBell?: () => void;
  onMenu?: () => void;
  /** (ignored: the theme button lives in the sidebar footer) */
  theme?: "light" | "dark";
  toggleTheme?: () => void;
  hasUnread?: boolean;
  unreadCount?: number;
  /** false hides "New project" (guests can view and comment, not create) */
  canCreateProject?: boolean;
}) {
  return (
    <PageHeader title={title ?? ""} meta={subtitle} actions={children} onSearch={onCommand}
      create={onNewTask ? { onNewTask, onNewProject: canCreateProject ? onNewProject : undefined } : null}
      isMobile={!!onMenu} onMenu={onMenu} />
  );
}
