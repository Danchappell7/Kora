/* ============================================================
   KANBO CRM — the frame around every page: the sidebar (or its rail,
   or on a phone the bottom bar and its drawer), the page, the record
   beside it, and everything that opens on top. It also keeps the tab's
   title, the records you last opened, and the single keys.
   ============================================================ */
import { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { createPortal } from "react-dom";
import { ErrorBoundary } from "../../components/ErrorBoundary";
import { useAuth } from "../../auth/AuthProvider";
import { AppBg, Button, GlobalTipStyles, Icon, IconButton } from "../../components/primitives";
import { useToast } from "../../components/Toast";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { PHONE } from "../../lib/breakpoints";
import { backCloses } from "../../lib/backSteps";
import { inboxSeen, leaveCrmAt, toTop } from "../../lib/appBar";
import { chunk, lazyComponent, prefetchWhenIdle } from "../../lib/lazyLoad";
import { isNative } from "../../lib/native";
import { usePullToRefresh } from "../../lib/pullToRefresh";
import { backDown } from "../../lib/whileAway";
import type { Id } from "../../../supabase/functions/_shared/crm/types";
import type { Access } from "../access";
import type { Crm, CrmRoute } from "../contracts";
import { aiShown } from "../data/backend";
import { copyPageTurned, copyShown, onCopyShown } from "../data/copy";
import { useCrm, useRecordNames, useRefresh } from "../data/store";
import { columnInfo } from "../../../supabase/functions/_shared/crm/filter";
import { Menu, Skeleton } from "../kit";
import { CrmLink, crmPath, go, mayLeave, useCrmRoute } from "../router";
import { calendarTrip, OFFER } from "../views/email/calendarTrip";
import { displayText } from "../views/table/cellText";
import { useFinishDeletes } from "../views/record/around";
import { FromPhone } from "./FromPhone";
import { Handed } from "./Handed";
import { useShellKeys } from "./keys";
import { leaveForKanbo } from "./leave";
import { isHere, titleOf } from "./nav";
import { ImportSign } from "./importing";
import { OverlaysProvider, PeekSlot, useOverlays, usePeeking } from "./overlays";
import { PAGE_CHUNKS, PageFor, pageKey, placeKey } from "./pages";
import { clampWidth, noteRecent, SIDEBAR_DEFAULT, useCrmTheme, useSidebarPrefs } from "./prefs";
import { SetupLeft } from "./SetupLeft";
import { ShellContext, useShell, type ShellInfo } from "./ShellContext";
import { Sidebar, SidebarEdge, useCreateMenu } from "./Sidebar";
import { followKeyboard } from "./onScreenKeyboard";
import { keepTipsInView } from "./tips";
import "./shell.css";

const CalendarGuide = lazyComponent(chunk(() => import("../views/email/calendar").catch(() => ({ CalendarGuide: () => null }))), (m) => m.CalendarGuide, "CalendarGuide");
const NewMailbox = lazyComponent(chunk(() => import("../views/email/connect").catch(() => ({ NewMailbox: () => null }))), (m) => m.NewMailbox, "NewMailbox");

export function Shell({ access, theme, shut, lost }: { shut?: ShellInfo["shut"]; lost?: ShellInfo["lost"]; access: Pick<Access, "workspaces" | "workspace" | "choose">; theme: Pick<ReturnType<typeof useCrmTheme>, "theme" | "flip"> & Partial<ReturnType<typeof useCrmTheme>> }) {
  const sidebar = useSidebarPrefs();
  const phone = useMediaQuery(PHONE);
  useLayoutEffect(() => { backCloses(phone); return () => backCloses(false); }, [phone]);
  const { patch, prefs } = sidebar;
  const collapsed = useRef(prefs.collapsed); collapsed.current = prefs.collapsed;
  // a record and Ask both beside the page leave it too little: the sidebar gives way while they're there, unless it's asked back
  const [tight, setTight] = useState(false), [anyway, setAnyway] = useState(false);
  const squeezed = useRef(tight); squeezed.current = tight;
  const onTight = useCallback((on: boolean) => { setTight(on); setAnyway(false); }, []);
  const rail = prefs.collapsed || (tight && !anyway);
  const toggleSidebar = useCallback(() => { if (squeezed.current && !collapsed.current) setAnyway((a) => !a); else patch({ collapsed: !collapsed.current }); }, [patch]);
  const workspace = access.workspace!;
  // another workspace: its own Home (this one's records mean nothing there)
  const { choose } = access;
  const switchWorkspace = useCallback((id: string) => { go({ page: "home" }); choose(id); }, [choose]);
  const signOut = useSignOut();
  const { choice = theme.theme, choose: chooseTheme = theme.flip } = theme;
  const info = useMemo<ShellInfo>(() => ({
    workspaces: access.workspaces, workspace, switchWorkspace,
    theme: theme.theme, flipTheme: theme.flip, themeChoice: choice, chooseTheme, signOut, sidebar, toggleSidebar, rail, phone, leave: () => leaveForKanbo(), shut, lost,
  }), [shut, lost, access.workspaces, workspace, switchWorkspace, theme.theme, theme.flip, choice, chooseTheme, signOut, sidebar, toggleSidebar, rail, phone]);
  return (
    <ShellContext.Provider value={info}>
      <OverlaysProvider><Frame onTight={onTight} /></OverlaysProvider>
    </ShellContext.Provider>
  );
}

/** Signing out, where there's an account to sign out of. */
function useSignOut(): (() => void) | undefined {
  let auth: ReturnType<typeof useAuth> | null = null;
  try { auth = useAuth(); } catch { /* the CRM on its own, as its tests draw it */ }
  const out = auth?.configured ? auth.signOut : undefined;
  return useMemo(() => (out ? () => { if (mayLeave()) void out(); } : undefined), [out]);
}

const PULLS: ReadonlySet<CrmRoute["page"]> = new Set<CrmRoute["page"]>(["home", "object", "list", "record"]);

function Frame({ onTight }: { onTight(on: boolean): void }) {
  const crm = useCrm();
  useFinishDeletes();
  const route = useCrmRoute();
  const overlays = useOverlays();
  const { sidebar, rail = false, phone, toggleSidebar, leave } = useShell();
  const { toast } = useToast();
  const [drawer, setDrawer] = useState(false);
  const main = useRef<HTMLElement>(null);
  useEffect(() => { if (!phone) setDrawer(false); }, [phone]);          // (the sidebar is there instead)

  const recordId = route.page === "record" ? route.id : null;
  useRecordNames(useMemo(() => (recordId ? [recordId] : []), [recordId]));     // its name, for the title, as it loads
  const title = titleOf(route, crm);
  useEffect(() => { document.title = `${crm.unread > 0 ? `(${crm.unread > 99 ? "99+" : crm.unread}) ` : ""}${title} · Kanbo CRM`; }, [title, crm.unread]);
  useEffect(() => { if (recordId) noteRecent(crm.workspaceId, crm.me.id, recordId); }, [recordId, crm.workspaceId, crm.me.id]);

  // a new page, or something opened on it: from its top, and a screen reader hears where it is
  const key = pageKey(route), place = placeKey(route);
  const lastPlace = useRef(place);
  const [arrived, setArrived] = useState("");
  useLayoutEffect(() => {
    if (lastPlace.current === place) return;
    lastPlace.current = place;
    copyPageTurned();
    main.current?.scrollTo?.({ top: 0 });
    setDrawer(false);
    // what was clicked may have gone with what was here, or go with the dialog that led here: the keyboard carries on from the new page
    const carryOn = () => { if (!document.activeElement || document.activeElement === document.body) main.current?.focus({ preventScroll: true }); };
    carryOn();
    const t = window.setTimeout(carryOn, 400);
    return () => window.clearTimeout(t);
  }, [place]);
  useEffect(() => { setArrived(title); }, [place, title]);
  // (in the app: where its button in the bottom bar comes back to)
  const inApp = isNative();
  useEffect(() => { if (inApp) leaveCrmAt(crmPath(route)); }, [inApp, route]);
  // (…and as far down it as they were, when the phone had shut Kanbo meanwhile. A table sees to its own: Grid.tsx)
  useEffect(() => (inApp ? backDown(main.current) : undefined), [inApp]);

  // (in the app: these pages, pulled down from their top, are read again)
  const refresh = useRefresh();
  usePullToRefresh(main, PULLS.has(route.page) ? refresh : null, useCallback((m) => toast(m, "info"), [toast]));

  useCelebrations(crm, route, overlays.celebrate);
  useShellKeys({ crm, overlays, route, leave, toast: (m) => toast(m, "info"), toggleSidebar: phone ? () => setDrawer((d) => !d) : toggleSidebar });
  useEffect(() => prefetchWhenIdle(PAGE_CHUNKS), []);
  useEffect(() => keepTipsInView(), []);
  useEffect(() => followKeyboard(), []);

  const { prefs, patch } = sidebar;
  return (
    <div className="kcs" data-phone={phone || undefined} data-app={(phone && inApp) || undefined}>
      <AppBg />
      <GlobalTipStyles />
      <a className="kcs-skip" href="#main" onClick={(e) => { e.preventDefault(); main.current?.focus(); }}>Skip to main content</a>
      <span className="sr-only" role="status">{arrived}</span>
      {!phone && (
        <aside className="kcs-side" data-rail={rail || undefined} aria-label="Sidebar" style={rail ? undefined : { width: prefs.width }}>
          <Sidebar rail={rail} />
          {!rail && <SidebarEdge width={prefs.width} onWidth={(w) => patch({ width: clampWidth(w) })} onReset={() => patch({ width: SIDEBAR_DEFAULT })} />}
        </aside>
      )}
      <div className="kcs-body">
        <Offline />
        <HasClosed />
        <SetupLeft />
        <div className="kcs-stage">
          <main id="main" ref={main} className="kcs-main" tabIndex={-1} data-focus-ring="none">
            <ErrorBoundary key={key} inline name={`crm-${route.page}`} onHome={() => go({ page: "home" })} homeLabel="CRM home">
              <Suspense fallback={<PageLoading />}><PageFor route={route} /></Suspense>
            </ErrorBoundary>
          </main>
          {route.page !== "ask" && !phone && aiShown(crm) && <AskInHeader page={main} />}
          {phone && inApp && <AppTop page={main} here={route.page === "notifications"} drawer={drawer} onMenu={() => setDrawer(true)} />}
          <PeekSlot />
          {!phone && <MakeRoom onTight={onTight} />}
        </div>
        {phone && <ImportSign as="strip" />}
        {phone && (inApp ? <AppBar route={route} /> : <BottomBar route={route} drawer={drawer} onMore={() => setDrawer(true)} />)}
      </div>
      {phone && drawer && <Drawer onClose={() => setDrawer(false)} />}
      <Handed />
      {inApp && <FromPhone />}
      <MailboxFound />
      <CalendarToo />
    </div>
  );
}

/** Says when a record and Ask are both beside the page and there isn't the width for three (Shell folds the sidebar). */
function MakeRoom({ onTight }: { onTight(on: boolean): void }) {
  const ov = useOverlays(), beside = usePeeking(), narrow = useMediaQuery("(max-width: 1500px)");
  const tight = beside && ov.askOpen && narrow;
  useLayoutEffect(() => { onTight(tight); }, [tight, onTight]);
  return null;
}

/** Back from Google with a mailbox the CRM hasn't got yet: it's offered on whichever page they come back to, from this one
 *  place. (It keeps quiet where the page has its own way to connect one open, and asks again each time they come back.) */
function MailboxFound() {
  const crm = useCrm();
  const [ready, setReady] = useState(false);
  // its code is only worth fetching once the page itself is done
  useEffect(() => { const t = window.setTimeout(() => setReady(true), 1500); return () => window.clearTimeout(t); }, []);
  return ready && crm.functions ? <ErrorBoundary inline name="crm-new-mailbox"><Suspense fallback={null}><NewMailbox /></Suspense></ErrorBoundary> : null;
}

/** A mailbox's calendar: asked for as the mailbox joins, and looked for once they're back from Google. Its code comes only when there's something to do. */
function CalendarToo() {
  const crm = useCrm();
  const [offer, setOffer] = useState<Id | null>(null), [away, setAway] = useState(() => !!calendarTrip());
  useEffect(() => {
    const ask = (e: Event) => setOffer((e as CustomEvent<Id>).detail), look = () => { if (document.visibilityState !== "hidden") setAway(!!calendarTrip()); };
    window.addEventListener(OFFER, ask); window.addEventListener("focus", look); document.addEventListener("visibilitychange", look);
    return () => { window.removeEventListener(OFFER, ask); window.removeEventListener("focus", look); document.removeEventListener("visibilitychange", look); };
  }, []);
  return (offer || away) && crm.functions ? <ErrorBoundary inline name="crm-calendar"><Suspense fallback={null}><CalendarGuide offer={offer} onClose={() => setOffer(null)} /></Suspense></ErrorBoundary> : null;
}

/** Ask Kanbo, at the end of every page's top bar (a phone's has no room: More has it there). The bar is the page's own, so the button is placed in it once it's there. */
function AskInHeader({ page }: { page: RefObject<HTMLElement> }) {
  const ov = useOverlays(), bar = usePageBar(page, aBar);
  return bar ? createPortal(
    <Button className="kcs-ask" variant="ghost" icon="kanbo" aria-label="Ask Kanbo" data-tip="Ask Kanbo ⌘J" aria-keyshortcuts="Meta+J Control+J" aria-pressed={ov.askOpen} onClick={ov.toggleAsk}><span>Ask</span></Button>, bar) : null;
}
const aBar = (page: Element) => page.querySelector(".kck-page-head, .kcr-head-top");
function usePageBar(page: RefObject<HTMLElement>, find: (page: Element) => Element | null): Element | null {
  const [bar, setBar] = useState<Element | null>(null);
  useEffect(() => {
    const el = page.current;
    if (!el) return;
    let due = 0;
    const look = () => { due = 0; setBar(find(el)); };
    look();
    const seen = new MutationObserver(() => { due ||= requestAnimationFrame(look); });
    seen.observe(el, { childList: true, subtree: true });
    return () => { seen.disconnect(); cancelAnimationFrame(due); };
  }, [page, find]);
  return bar?.isConnected ? bar : null;
}

/** The app: the menu at the start of a page's top bar, search and notifications at its end. (A page you came into has the way back in the menu's place, and its own things to do.) */
function AppTop({ page, here, drawer, onMenu }: { page: RefObject<HTMLElement>; /** on the notifications page: no bell */ here: boolean; drawer: boolean; onMenu(): void }) {
  const ov = useOverlays(), crm = useCrm(), bar = usePageBar(page, aFirstBar);
  return bar ? createPortal(<>
    <IconButton className="kcs-top-menu" icon="menu" label="Open menu" aria-haspopup="dialog" aria-expanded={drawer} onClick={onMenu} />
    <span className="kcs-top-end">
      <IconButton icon="search" label="Search" aria-haspopup="dialog" onClick={ov.openPalette} />
      {!here && <IconButton icon="bell" label="Notifications" badge={crm.unread} onClick={() => go({ page: "notifications" })} />}
    </span>
  </>, bar) : null;
}
const aFirstBar = (page: Element) => { const bar = page.querySelector(".kck-page-head"); return bar?.querySelector(".kck-crumbs > a") ? null : bar; };

const partyKey = (userId: string) => `kanbo-crm-party:${userId}`;
/** A workflow's "Celebrate" step: confetti the next time each of the team looks. Its notice links to …?celebrate=1, so an
 *  address that says so plays it (once: Back or a reload mustn't), and so does its notice, unread, the first time it's here. */
function useCelebrations(crm: Crm, route: CrmRoute, celebrate: () => void) {
  const { backend, unread } = crm, me = crm.me.id;
  useEffect(() => {
    const u = new URL(window.location.href);
    if (u.searchParams.get("celebrate") !== "1") return;
    u.searchParams.delete("celebrate");
    window.history.replaceState(window.history.state, "", u.pathname + u.search + u.hash);
    celebrate();
  }, [route, celebrate]);
  useEffect(() => {
    if (!unread) return;
    let off = false, seen = () => {};
    backend.notices({ limit: 30 }).then((all) => {
      if (off) return;
      const party = all.filter((n) => !n.readAt && /[?&]celebrate=1(&|#|$)/.test(n.link)).map((n) => n.createdAt).sort().pop();
      if (!party) return;
      seen = () => {
        if (document.visibilityState === "hidden") return; // nobody's looking yet
        document.removeEventListener("visibilitychange", seen);
        try {
          if ((localStorage.getItem(partyKey(me)) ?? "") >= party) return;
          localStorage.setItem(partyKey(me), party);
        } catch { return; } // nowhere to remember it: better none than the same again and again
        celebrate();
      };
      document.addEventListener("visibilitychange", seen);
      seen();
    }, () => {});
    return () => { off = true; document.removeEventListener("visibilitychange", seen); };
  }, [unread, backend, me, celebrate]);
}

/** A page's code on its way: the header and rows it will most likely have, after a beat. */
function PageLoading() {
  return <div className="kcs-loading"><span className="kcs-loading-head" aria-hidden="true" /><Skeleton rows={8} label="Loading the page" /></div>;
}

/** No connection: said once, quietly. What's on screen stays, and edits say when they can't be saved. */
export function Offline() {
  const [off, setOff] = useState(() => typeof navigator !== "undefined" && navigator.onLine === false);
  useEffect(() => {
    const on = () => setOff(false), gone = () => setOff(true);
    window.addEventListener("online", on); window.addEventListener("offline", gone);
    return () => { window.removeEventListener("online", on); window.removeEventListener("offline", gone); };
  }, []);
  // (in the app, from when what was kept on the phone is: data/copy.ts)
  const from = useSyncExternalStore(onCopyShown, copyShown);
  if (!off && from === null) return null;
  return (
    <p className="kcs-offline" role="status"><Icon name="alert" size={14} sw={1.75} />{from === null ? "You're offline. You can keep reading; changes can't be saved until you're back."
      : `${off ? "You're offline." : "Can't reach Kanbo just now."} This is how it was ${keptAt(from, new Date())}. Changes need a connection.`}</p>
  );
}
/** The team's CRM closed (0069) while they were in the middle of something: what's here stays until they've taken their words with them. What was
 *  refused, and has gone from its place, can be copied here; also once the CRM is open again. */
const MOST_LOST = 50;
function HasClosed() {
  const { workspace, shut, lost } = useShell(), crm = useCrm(), toast = useToast();
  const copy = async (text: string) => { try { await navigator.clipboard.writeText(text); toast.success("Copied."); } catch { toast.error("Your browser didn’t let us copy that. Select it and copy it yourself."); } };
  const said = (lost?.cells ?? []).flatMap(({ attributeId, row }) => {
    const col = { attr: attributeId }, attr = crm.attr(attributeId), ctx = crm.evalCtx();
    return attr ? [{ what: row.record.name ? `${attr.title} of ${row.record.name}` : attr.title, text: displayText(row, col, columnInfo(col, ctx), ctx) }] : [];
  });
  if (!shut && !said.length) return null;
  return (
    <>
      <div className="kcs-offline kcs-setup" role="alert">
        <Icon name="alert" size={14} sw={1.75} />
        <span>{shut ? `${workspace.name} doesn’t have the CRM any more, so nothing you write here is saved now. Copy what you still need first.` : `${workspace.name} has the CRM again. What wasn’t saved is still here to copy.`}</span>
        <button type="button" onClick={shut ?? lost?.done}>{shut ? "Close the CRM" : "Done"}</button>
      </div>
      {said.length > 0 && (
        <div className="kcs-lost" role="status">
          <span>Not saved:</span>
          <ul tabIndex={said.length > 3 ? 0 : undefined} aria-label="What wasn’t saved">
            {said.slice(0, MOST_LOST).map(({ what, text }, i) => <li key={i}><span>{what}: {text ? <b>{text}</b> : "emptied"}</span>{text && <button type="button" aria-label={`Copy ${what}`} onClick={() => void copy(text)}>Copy</button>}</li>)}
            {said.length > MOST_LOST && <li>and {(said.length - MOST_LOST).toLocaleString("en-GB")} more</li>}
          </ul>
        </div>
      )}
    </>
  );
}
/** "at 14:05" · "yesterday at 14:05" · "on 12 December at 14:05" */
export function keptAt(from: number, now: Date): string {
  const d = new Date(from), days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(from).setHours(0, 0, 0, 0)) / 86_400_000);
  const day = days <= 0 ? "" : days === 1 ? "yesterday " : `on ${d.toLocaleDateString("en-GB", { day: "numeric", month: "long" })} `;
  return `${day}at ${d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`;
}

/* ---------------- the phone ---------------- */
function CreateSlot() {
  const [create, setCreate] = useState(false);
  const plus = useRef<HTMLButtonElement>(null);
  const items = useCreateMenu();
  return <>
    <button ref={plus} type="button" className="kcs-slot" aria-label="Create" aria-haspopup="menu" aria-expanded={create} onClick={() => setCreate(true)}><span className="kcs-slot-plus"><Icon name="plus" size={22} sw={2} /></span></button>
    <Menu anchorRef={plus} open={create} onClose={() => setCreate(false)} label="Create" side="top" items={items} />
  </>;
}

/** The app's one bottom bar, as Kanbo draws it on its side (MobileNav.tsx, lib/appBar.ts): the same five, with the CRM lit. */
function AppBar({ route }: { route: CrmRoute }) {
  const slot = (label: string, icon: "sun" | "tasks" | "inbox", to: string, count = 0) => (
    <button type="button" className="kcs-slot" aria-label={count ? `${label}, ${count} unread` : label} onClick={() => leaveForKanbo(to)}>
      <span className="kcs-slot-ico"><Icon name={icon} size={22} sw={1.75} />{count > 0 && <span className="kcs-slot-badge" aria-hidden="true">{count > 99 ? "99+" : count}</span>}</span>
      <span aria-hidden="true">{label}</span>
    </button>
  );
  return (
    <nav className="kcs-bar" aria-label="Main">
      {slot("Today", "sun", "/today")}
      {slot("My tasks", "tasks", "/tasks")}
      <CreateSlot />
      {slot("Inbox", "inbox", "/inbox", inboxSeen.count)}
      <button type="button" className="kcs-slot" aria-current="page" onClick={() => { if (route.page === "home") toTop(); else go({ page: "home" }); }}>
        <span className="kcs-slot-ico"><Icon name="briefcase" size={22} sw={1.75} /></span><span>CRM</span>
      </button>
    </nav>
  );
}

function BottomBar({ route, drawer, onMore }: { route: CrmRoute; drawer: boolean; onMore(): void }) {
  const crm = useCrm();
  const ov = useOverlays();
  const slot = (to: CrmRoute, icon: "home" | "bell", label: string, count = 0) => {
    const here = isHere(to, route);
    return (
      <CrmLink to={to} className="kcs-slot" aria-current={here ? "page" : undefined} aria-label={count ? `${label}, ${count} unread` : label}>
        <span className="kcs-slot-ico"><Icon name={icon} size={22} sw={1.75} />{count > 0 && <span className="kcs-slot-badge" aria-hidden="true">{count > 99 ? "99+" : count}</span>}</span>
        <span aria-hidden="true">{label}</span>
      </CrmLink>
    );
  };
  return (
    <nav className="kcs-bar" aria-label="Main">
      {slot({ page: "home" }, "home", "Home")}
      <button type="button" className="kcs-slot" aria-haspopup="dialog" onClick={ov.openPalette}><span className="kcs-slot-ico"><Icon name="search" size={22} sw={1.75} /></span><span>Search</span></button>
      <CreateSlot />
      {slot({ page: "notifications" }, "bell", "Notifications", crm.unread)}
      <button type="button" className="kcs-slot" aria-haspopup="dialog" aria-expanded={drawer} onClick={onMore}><span className="kcs-slot-ico"><Icon name="menu" size={22} sw={1.75} /></span><span>More</span></button>
    </nav>
  );
}

function Drawer({ onClose }: { onClose(): void }) {
  const trap = useFocusTrap<HTMLDivElement>(true, onClose);
  return (
    <div className="kcs-drawer-layer">
      <div className="kcs-drawer-scrim" onClick={onClose} aria-hidden="true" />
      <div ref={trap} className="kcs-drawer" role="dialog" aria-modal="true" aria-label="Menu"><Sidebar onNavigate={onClose} /></div>
    </div>
  );
}
