/* ============================================================
   KANBO CRM — the sidebar: which workspace, search, what to make;
   the pages; every object and list with its icon and a +, the lists
   in the team's order, their own or A to Z; Favourites (folders, drag to
   reorder, or Alt+arrows and the row's menu); and at the foot an import
   that's running, Ask Kanbo, Settings and Back to Kanbo.
   As a rail (`rail`) it's the icons alone, each with its name as a tip.
   The phone's drawer is this same sidebar.
   ============================================================ */
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type SyntheticEvent, type DragEvent, type KeyboardEvent, type ReactNode } from "react";
import { Icon, IconButton, Kbd } from "../../components/primitives";
import type { IconName } from "../../data/types";
import type { CrmList, Favorite, Id } from "../../../supabase/functions/_shared/crm/types";
import { dayWords } from "../../lib/crmPlan";
import { isNative } from "../../lib/native";
import type { CrmRoute, MenuItem } from "../contracts";
import { aiShown } from "../data/backend";
import { useCrm, useRecord, useRecordNames, useSide } from "../data/store";
import { Menu, ObjectIcon, RecordAvatar } from "../kit";
import { CrmLink, go, plainClick, useCrmRoute } from "../router";
import { applyMoves, groupFavorites, moveFavorite, moveFolder, renameFolder, type FavMove } from "./favorites";
import { isHere, listsFor, objectsFor, PLACES, placesFor, writableObjects, type Place } from "./nav";
import { linkedTo, THEMES } from "./commands";
import { leaveForKanbo, openKanboSettings } from "./leave";
import { useOverlays } from "./overlays";
import { ImportSign } from "./importing";
import { warm } from "./pages";
import { kanboHref, orderLists, placeList, startedKey, useListPrefs, usePutAway, type ListOrder } from "./prefs";
import { useShell } from "./ShellContext";

const place = (id: string): Place => PLACES.find((p) => p.id === id)!;
/** (these are at the foot) */
const FOOT = new Set(["ask", "settings"]);

const alt = typeof navigator !== "undefined" && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent) ? "⌥" : "Alt ";

/* ---------------- what the + makes ---------------- */
export function useCreateMenu(): MenuItem[] {
  const crm = useCrm();
  const ov = useOverlays();
  const route = useCrmRoute();
  const can = writableObjects(crm), slug = route.page === "object" || route.page === "record" ? route.slug : route.page === "list" ? crm.object(crm.list(route.id)?.objectId ?? "")?.slug : undefined;
  const byKey = can.find((o) => o.slug === slug) ?? can[0];       // the one R makes on this page
  // about the record that's open, as the keys beside them are (keys.ts)
  const about = () => { const recordIds = ov.target()?.recordIds; return recordIds?.length ? { recordIds } : {}; };
  // (the phone app's: its own scanner reads it)
  const scan: MenuItem[] = isNative() && can.some((o) => o.slug === "people") ? [{ id: "scan", label: "Scan a card", icon: "card", onSelect: () => ov.scanCard() }] : [];
  return [
    ...scan, ...can.map((o, i): MenuItem => ({ id: `o-${o.id}`, label: o.singular, icon: o.icon, hint: o === byKey ? "R" : undefined, divider: i === 0 && scan.length > 0, onSelect: () => ov.createRecord({ objectId: o.id, ...linkedTo(crm, o.id, ov.target()) }) })),
    { id: "task", label: "Task", icon: "tasks", hint: "T", divider: true, onSelect: () => ov.newTask(about()) },
    { id: "note", label: "Note", icon: "notes", hint: "N", onSelect: () => { const ids = about().recordIds; ov.newNote(ids?.length === 1 ? { recordId: ids[0] } : {}); } },
    { id: "email", label: "Email", icon: "mail", hint: "C", onSelect: () => ov.compose(about()) },
    ...(crm.campaigns ? [{ id: "campaign", label: "Campaign", icon: "megaphone", onSelect: () => go({ page: "campaigns", id: "new" }) }] : []),
    { id: "call", label: "Call", icon: "phone", onSelect: () => ov.logCall(about()) },
    { id: "list", label: "List", icon: "list", divider: true, onSelect: () => ov.newList() },
    { id: "import", label: "Import a CSV", icon: "layers", onSelect: () => go({ page: "import" }) },
  ];
}

/* ---------------- one row ---------------- */
function Row({ to, icon, label, count, rail, nested, onDone, action, hint }: {
  to: CrmRoute; icon: ReactNode; label: string; count?: number; rail?: boolean; nested?: boolean; onDone?(): void; action?: ReactNode; hint?: string;
}) {
  const here = isHere(to, useCrmRoute());
  return (
    <div className="kcs-item" data-has-action={!!action && !rail || undefined}>
      <CrmLink to={to} className="kcs-link" data-nested={nested || undefined} aria-current={here ? "page" : undefined} {...warm(to)}
        aria-label={count ? `${label}, ${count} unread` : rail ? label : undefined} data-tip={rail ? label : undefined} title={!rail && hint ? hint : undefined}
        onClick={(e) => { if (plainClick(e)) onDone?.(); }}>
        <span className="kcs-link-ico" aria-hidden="true">{icon}</span>
        {!rail && <span className="kcs-link-label">{label}</span>}
        {!!count && <span className="kcs-count" aria-hidden="true">{count > 99 ? "99+" : count}</span>}
      </CrmLink>
      {!rail && action}
    </div>
  );
}
const glyph = (name: IconName) => <Icon name={name} size={16} sw={1.75} />;

function Section({ id, title, action, children, rail }: { id: string; title: string; action?: ReactNode; children: ReactNode; rail?: boolean }) {
  const { sidebar } = useShell();
  const open = !sidebar.prefs.closed.includes(id);
  if (rail) return <div className="kcs-sec" role="group" aria-label={title}>{children}</div>;
  return (
    <section className="kcs-sec" aria-label={title}>
      <div className="kcs-sec-head">
        <button type="button" className="kcs-sec-toggle" aria-expanded={open} onClick={() => sidebar.toggle(id)}>
          <span>{title}</span><Icon name={open ? "chevronDown" : "chevronRight"} size={12} sw={2} />
        </button>
        {action}
      </div>
      {open && <div className="kcs-sec-body">{children}</div>}
    </section>
  );
}
function Plus({ label, onClick }: { label: string; onClick(): void }) {
  return <button type="button" className="kcs-plus" aria-label={label} data-tip={label} onClick={onClick}><Icon name="plus" size={14} sw={2} /></button>;
}

/* ---------------- the sidebar ---------------- */
export function Sidebar({ rail = false, onNavigate }: { rail?: boolean; /** the phone's drawer closes behind a choice */ onNavigate?(): void }) {
  const crm = useCrm();
  const ov = useOverlays();
  const shell = useShell();
  const done = () => onNavigate?.();
  const [createOpen, setCreateOpen] = useState(false);
  const createRef = useRef<HTMLButtonElement>(null);
  const create = useCreateMenu();
  // toasts sit beside it, not over Settings and Back to Kanbo (shell.css)
  const wide = shell.phone ? 0 : rail ? 56 : shell.sidebar.prefs.width;
  useLayoutEffect(() => {
    document.body.style.setProperty("--kcs-side-w", `${wide}px`);
    return () => { document.body.style.removeProperty("--kcs-side-w"); };
  }, [wide]);
  const objects = objectsFor(crm);
  const canAdd = new Set(writableObjects(crm).map((o) => o.id));
  // the page that's open stays in sight here, however they got to it (⌘K, a key, a link on a page)
  const list = useRef<HTMLElement>(null);
  const route = useCrmRoute();
  useEffect(() => {
    const box = list.current?.getBoundingClientRect(), here = [...(list.current?.querySelectorAll('[aria-current="page"]') ?? [])];
    const seen = (el: Element) => { const r = el.getBoundingClientRect(); return r.top >= box!.top && r.bottom <= box!.bottom; };
    if (here.length && !here.some(seen)) here[0].scrollIntoView?.({ block: "nearest" });
  }, [route]);
  const row = (p: Place) => <Row key={p.id} to={p.route} icon={glyph(p.icon)} label={p.label} rail={rail} onDone={done} count={p.id === "notifications" ? crm.unread : undefined} />;

  // the rail's names: beside the icon, outside the list (which would clip a tip of its own)
  const [tip, setTip] = useState<{ text: string; top: number } | null>(null);
  const name = (e: SyntheticEvent) => {
    const el = (e.target as Element).closest?.<HTMLElement>("[data-tip]"), box = e.currentTarget.getBoundingClientRect();
    if (!el) { setTip(null); return; }
    const r = el.getBoundingClientRect(), zoom = zoomOf(e.currentTarget as HTMLElement);
    setTip({ text: el.dataset.tip ?? "", top: (r.top + r.height / 2 - box.top) / zoom });
  };
  const tips = rail ? { onPointerOver: name, onFocus: name, onPointerLeave: () => setTip(null), onBlur: () => setTip(null), onClick: () => setTip(null) } : {};

  return (
    <div className="kcs-sb" data-rail={rail || undefined} {...tips}>
      {rail && tip && <span className="kcs-rail-tip" aria-hidden="true" style={{ top: tip.top }}>{tip.text}</span>}
      <Switcher rail={rail} onDone={done} />
      <div className="kcs-quick">
        <button type="button" className="kcs-search" aria-label="Search" aria-keyshortcuts="/ Meta+K" data-tip={rail ? "Search" : undefined} onClick={() => { done(); ov.openPalette(); }}>
          <Icon name="search" size={16} sw={1.75} />{!rail && <><span>Search</span><Kbd>⌘K</Kbd></>}
        </button>
        <button ref={createRef} type="button" className="kcs-new" aria-label="Create" aria-haspopup="menu" aria-expanded={createOpen} data-tip="Create" onClick={() => setCreateOpen(true)}>
          <Icon name="plus" size={16} sw={2} />
        </button>
        <Menu anchorRef={createRef} open={createOpen} onClose={() => setCreateOpen(false)} label="Create" align="start"
          items={create.map((i) => ({ ...i, onSelect: () => { done(); i.onSelect?.(); } }))} />
      </div>

      <nav ref={list} className="kcs-scroll" aria-label="CRM">
        <div className="kcs-sec-body">{placesFor(crm).filter((p) => !FOOT.has(p.id)).map(row)}</div>
        {/* records and lists straight after the places: on a short window they'd be out of sight below favourites */}
        <Section id="records" title="Records" rail={rail}
          action={crm.isAdmin ? <Plus label="New object" onClick={() => { done(); ov.newObject(); }} /> : undefined}>
          {objects.map((o) => (
            <Row key={o.id} to={{ page: "object", slug: o.slug }} icon={<ObjectIcon icon={o.icon} color={o.color} size={18} />} label={o.plural} rail={rail} onDone={done}
              action={canAdd.has(o.id) ? <Plus label={`New ${o.singular.toLowerCase()}`} onClick={() => { done(); ov.createRecord({ objectId: o.id }); }} /> : undefined} />
          ))}
          {!objects.length && !rail && <p className="kcs-hint">Nothing is shared with you yet. Ask an admin for access.</p>}
        </Section>
        <Lists rail={rail} onDone={done} />
        {!rail && <Favourites onDone={done} />}
      </nav>

      <div className="kcs-foot">
        <ImportSign as={rail ? "rail" : "row"} onDone={done} />
        {!rail && <Trial />}
        {!aiShown(crm) ? null : shell.phone && route.page !== "ask"
          // about the page they're on, on top of it; the page of its own is one tap further
          ? <div className="kcs-item"><button type="button" className="kcs-link" aria-haspopup="dialog" onClick={() => { done(); ov.openAsk(); }}><span className="kcs-link-ico" aria-hidden="true">{glyph("kanbo")}</span><span className="kcs-link-label">Ask Kanbo</span></button></div>
          : row(place("ask"))}
        {row(place("settings"))}
        <div className="kcs-item kcs-foot-last">
          <a className="kcs-link" href={kanboHref()} aria-label={rail ? "Back to Kanbo" : undefined} data-tip={rail ? "Back to Kanbo" : undefined}
            onClick={(e) => { if (!plainClick(e)) return; e.preventDefault(); done(); shell.leave(); }}>
            <span className="kcs-link-ico" aria-hidden="true">{glyph("arrowLeft")}</span>{!rail && <span className="kcs-link-label">Back to Kanbo</span>}
          </a>
          {!shell.phone && <IconButton size="sm" icon={rail ? "chevronRight" : "chevronLeft"} label={rail ? "Show the sidebar" : "Hide the sidebar"} onClick={shell.toggleSidebar} aria-keyshortcuts="[" />}
        </div>
      </div>
    </div>
  );
}

/** 0069: how long a trial runs, for whoever decides about it. (Not in the phone app, which says nothing of plans.) */
function Trial() {
  const { trial, role } = useShell().workspace;
  return trial && (role === "owner" || role === "admin") && !isNative() ? <p className="kcs-hint">Trial until {dayWords(trial)}</p> : null;
}

/* ---------------- lists: the team's order, their own, or A to Z ---------------- */
const LISTS_SHOWN = 8;
const LIST_DRAG = "application/x-kanbo-crm-list";
const ORDERS: [ListOrder, string][] = [["team", "The team's order"], ["mine", "My own order"], ["az", "A to Z"]];

function Lists({ rail, onDone }: { rail: boolean; onDone(): void }) {
  const crm = useCrm();
  const ov = useOverlays();
  const route = useCrmRoute();
  const [prefs, patch] = useListPrefs(crm.workspaceId, crm.me.id);
  const lists = orderLists(listsFor(crm), prefs);
  const canAdd = new Set(writableObjects(crm).map((o) => o.id));
  // the first eight, and the open one wherever it comes
  const all = prefs.showAll || lists.length <= LISTS_SHOWN;
  const shown = all ? lists : lists.filter((l, i) => i < LISTS_SHOWN || (route.page === "list" && route.id === l.id));
  const [dragging, setDragging] = useState<Id | null>(null);
  const [over, setOver] = useState<{ before: Id | null } | null>(null);
  const [menu, setMenu] = useState<Id | "order" | null>(null);
  const [said, setSaid] = useState("");
  const anchor = useRef<HTMLElement | null>(null);
  const openMenu = (key: Id | "order") => (e: { currentTarget: EventTarget }) => { anchor.current = e.currentTarget as HTMLElement; setMenu(key); };

  /** moving one makes the order theirs, from the one they were looking at */
  const move = (id: Id, before: Id | null) => {
    const ids = lists.map((l) => l.id), next = placeList(ids, id, before);
    if (next.every((x, i) => x === ids[i])) return;
    patch({ listOrder: "mine", mine: next });
    setSaid(`Moved to ${next.indexOf(id) + 1} of ${next.length}${prefs.listOrder === "mine" ? "" : ". Lists are now in your own order"}`);
  };
  const nudge = (id: Id, by: -1 | 1) => {
    const i = lists.findIndex((l) => l.id === id), j = i + by;
    if (j < 0 || j >= lists.length) { setSaid(by < 0 ? "Already first" : "Already last"); return; }
    move(id, by < 0 ? lists[j].id : lists[j + 1]?.id ?? null);
  };
  const newIn = (l: CrmList) => (canAdd.has(l.objectId) && crm.level({ listId: l.id }) >= 2 ? `New ${(crm.object(l.objectId)?.singular ?? "record").toLowerCase()} in ${l.name}` : null);
  const add = (l: CrmList) => { onDone(); ov.createRecord({ objectId: l.objectId, listId: l.id }); };
  const rowMenu = (l: CrmList): MenuItem[] => {
    const i = lists.indexOf(l), fav = crm.favorites.some((f) => f.kind === "list" && f.refId === l.id);
    return [
      ...(newIn(l) ? [{ id: "new", label: `New ${(crm.object(l.objectId)?.singular ?? "record").toLowerCase()}`, icon: "plus", onSelect: () => add(l) } as MenuItem] : []),
      { id: "up", label: "Move up", hint: `${alt}↑`, divider: true, disabled: i <= 0, onSelect: () => nudge(l.id, -1) },
      { id: "down", label: "Move down", hint: `${alt}↓`, disabled: i >= lists.length - 1, onSelect: () => nudge(l.id, 1) },
      { id: "star", label: fav ? "Remove from favourites" : "Add to favourites", icon: "star", divider: true, onSelect: () => { void crm.act.toggleFavorite("list", l.id); } },
    ];
  };
  const orderMenu: MenuItem[] = ORDERS.map(([id, label]) => ({ id, label, checked: prefs.listOrder === id, onSelect: () => { patch({ listOrder: id, ...(id === "mine" && !prefs.mine.length ? { mine: lists.map((l) => l.id) } : {}) }); setSaid(`Lists in ${id === "az" ? "A to Z order" : id === "mine" ? "your own order" : "the team's order"}`); } }));

  /* ---- dragging (mouse); keys and the menu do the same ---- */
  const mine = (e: DragEvent) => !!dragging && e.dataTransfer.types.includes(LIST_DRAG);
  const overRow = (e: DragEvent, id: Id) => {
    if (!mine(e)) return;
    e.preventDefault(); e.dataTransfer.dropEffect = "move";
    const box = e.currentTarget.getBoundingClientRect(), i = shown.findIndex((l) => l.id === id);
    const before = e.clientY > box.top + box.height / 2 ? shown[i + 1]?.id ?? lists[lists.findIndex((l) => l.id === id) + 1]?.id ?? null : id;
    if (!over || over.before !== before) setOver({ before });
  };
  const drop = (e: DragEvent) => { if (!mine(e)) return; e.preventDefault(); if (dragging && over) move(dragging, over.before); setDragging(null); setOver(null); };
  const lastShown = shown[shown.length - 1]?.id, afterLast = lists[lists.findIndex((l) => l.id === lastShown) + 1]?.id ?? null;

  const more = lists.length - shown.length;
  const open = lists.find((l) => l.id === menu);
  return (
    <Section id="lists" title="Lists" rail={rail} action={<>
      {lists.length > 1 && <button type="button" className="kcs-plus" aria-label="Order of the lists" data-tip="Order" aria-haspopup="menu" aria-expanded={menu === "order"} onClick={openMenu("order")}><Icon name="sort" size={14} sw={2} /></button>}
      <Plus label="New list" onClick={() => { onDone(); ov.newList(); }} />
    </>}>
      <div className="kcs-sec-body" onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(null); }}>
        {shown.map((l) => {
          const row = <Row to={{ page: "list", id: l.id }} icon={<ObjectIcon icon={l.icon} color={l.color} size={18} />} label={l.name} rail={rail} onDone={onDone} action={<>
            {newIn(l) && <button type="button" className="kcs-plus" data-second="" aria-label={newIn(l)!} data-tip={newIn(l)!} onClick={() => add(l)}><Icon name="plus" size={14} sw={2} /></button>}
            <button type="button" className="kcs-plus" aria-label={`Options for ${l.name}`} aria-haspopup="menu" aria-expanded={menu === l.id} onClick={openMenu(l.id)}><Icon name="more" size={14} sw={2} /></button>
          </>} />;
          if (rail) return <div key={l.id}>{row}</div>;
          return (
            <div key={l.id} className="kcs-fav" data-dragging={dragging === l.id || undefined}
              data-drop={dragging && over ? (over.before === l.id ? "before" : l.id === lastShown && over.before === afterLast ? "after" : undefined) : undefined}
              draggable onDragStart={(e) => { e.dataTransfer.setData(LIST_DRAG, l.id); e.dataTransfer.effectAllowed = "move"; setDragging(l.id); }}
              onDragEnd={() => { setDragging(null); setOver(null); }} onDragOver={(e) => overRow(e, l.id)} onDrop={drop}
              onKeyDown={(e) => { if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return; e.preventDefault(); nudge(l.id, e.key === "ArrowUp" ? -1 : 1); }}
              onContextMenu={(e) => { e.preventDefault(); openMenu(l.id)(e); }}>{row}</div>
          );
        })}
      </div>
      {lists.length > LISTS_SHOWN && (more > 0 || prefs.showAll) && (
        <button type="button" className="kcs-link kcs-all" aria-label={rail ? (more > 0 ? `Show all ${lists.length} lists` : "Show fewer lists") : undefined} data-tip={rail ? (more > 0 ? `Show all ${lists.length}` : "Show fewer") : undefined}
          onClick={() => patch({ showAll: !prefs.showAll })}>
          <span className="kcs-link-ico" aria-hidden="true"><Icon name={more > 0 ? "chevronDown" : "chevronRight"} size={14} sw={2} /></span>{!rail && <span className="kcs-link-label">{more > 0 ? `Show all ${lists.length}` : "Show fewer"}</span>}
        </button>
      )}
      {!lists.length && !rail && <button type="button" className="kcs-hint kcs-hint-btn" onClick={() => { onDone(); ov.newList(); }}>Track a process, like hiring or a sales pipeline, with a list.</button>}
      <span className="sr-only" role="status">{said}</span>
      <Menu anchorRef={anchor as never} open={menu === "order" || !!open} onClose={() => setMenu(null)} label={open ? `Options for ${open.name}` : "Order of the lists"} items={open ? rowMenu(open) : menu === "order" ? orderMenu : []} />
    </Section>
  );
}

/** Where a question to a person goes: the same address as the sign-in page's. */
const HELP_EMAIL = (import.meta.env.VITE_SUPPORT_EMAIL as string | undefined)?.trim() || "hello@kanbo.co.uk";

/* ---------------- which workspace ---------------- */
function Switcher({ rail, onDone }: { rail: boolean; onDone(): void }) {
  const crm = useCrm();
  const shell = useShell();
  const ov = useOverlays();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  const w = shell.workspace;
  const [hidden, , bringBack] = usePutAway(startedKey(crm.workspaceId, crm.me.id));
  const go_ = (fn: () => void) => () => { onDone(); fn(); };
  const help: MenuItem[] = [
    ...(shell.phone ? [] : [{ id: "keys", label: "Keyboard shortcuts", icon: "keyboard", hint: "?", onSelect: ov.openShortcuts } as MenuItem]),
    ...(hidden ? [{ id: "steps", label: "Show the setup steps", icon: "refresh", onSelect: go_(() => { bringBack(); go({ page: "home" }); }) } as MenuItem] : []),
    { id: "write", label: "Email Kanbo's team", icon: "mail", onSelect: () => { window.location.href = `mailto:${HELP_EMAIL}`; } },
  ];
  const items: MenuItem[] = [
    ...shell.workspaces.map((x): MenuItem => ({ id: x.id, label: x.name, checked: x.id === w.id, onSelect: () => { if (x.id !== w.id) { onDone(); shell.switchWorkspace(x.id); } } })),
    { id: "settings", label: "CRM settings", icon: "settings", divider: true, onSelect: go_(() => go({ page: "settings", section: "general" })) },
    ...(crm.isAdmin ? [{ id: "invite", label: "Invite people", icon: "users", onSelect: go_(() => leaveForKanbo("/people")) } as MenuItem] : []),
    { id: "account", label: "Your account", icon: "user", divider: true, onSelect: go_(() => openKanboSettings("profile")) },
    { id: "notify", label: "Notification settings", icon: "bell", onSelect: go_(() => openKanboSettings("notifications")) },
    { id: "theme", label: "Theme", icon: shell.theme === "dark" ? "moon" : "sun", sub: THEMES.map(([id, label]): MenuItem => ({ id: `theme-${id}`, label, checked: shell.themeChoice === id, onSelect: () => shell.chooseTheme(id) })) },
    { id: "help", label: "Help", icon: "message", sub: help },
    ...(shell.signOut ? [{ id: "out", label: "Sign out", icon: "logout", divider: true, onSelect: shell.signOut } as MenuItem] : []),
  ];
  return (
    <div className="kcs-ws">
      <button ref={ref} type="button" className="kcs-ws-btn" aria-haspopup="menu" aria-expanded={open} aria-label={`${w.name}: workspaces and your account`} data-tip={rail ? w.name : undefined} onClick={() => setOpen(true)}>
        <WorkspaceMark name={w.name} logoUrl={w.logoUrl} />
        {!rail && <><span className="kcs-ws-name"><b>{w.name}</b><span>CRM</span></span><Icon name="chevronDown" size={14} sw={2} /></>}
      </button>
      <Menu anchorRef={ref} open={open} onClose={() => setOpen(false)} label="Workspaces and your account" items={items} width={240} />
    </div>
  );
}
export function WorkspaceMark({ name, logoUrl }: { name: string; logoUrl: string | null }) {
  const [bad, setBad] = useState(false);
  if (logoUrl && !bad) return <img className="kcs-ws-mark" src={logoUrl} alt="" onError={() => setBad(true)} />;
  return <span className="kcs-ws-mark" aria-hidden="true">{(Array.from(name.trim())[0] ?? "K").toUpperCase()}</span>;
}

/* ---------------- favourites ---------------- */
interface Shown { fav: Favorite; label: string; icon: ReactNode; to: CrmRoute }

/** A favourite whose name is still on its way: its place is held, so nothing below it jumps. */
function Held({ nested }: { nested: boolean }) {
  return <div className="kcs-item" aria-hidden="true"><span className="kcs-link kcs-held" data-nested={nested || undefined}><span className="kcs-link-ico" /><span className="kcs-held-name" /></span></div>;
}
function HeldRecord({ id, nested }: { id: Id; nested: boolean }) { return useRecord(id).state === "loading" ? <Held nested={nested} /> : null; }

/** The favourites that can still be opened, with their names: one to a deleted or unshared thing isn't drawn. */
function useShownFavorites(favs: Favorite[]): { shown: Map<Id, Shown>; notesComing: boolean } {
  const crm = useCrm();
  const records = useRecordNames(favs.filter((f) => f.kind === "record").map((f) => f.refId));
  // (just these, however old. One more makes it a new question: the ones known so far stay up until it's answered)
  const noteIds = [...new Set(favs.filter((f) => f.kind === "note").map((f) => f.refId))].sort();
  const notes = useSide(`shell:fav-notes:${noteIds.join()}`, (b) => (noteIds.length ? b.notes({ ids: noteIds }) : Promise.resolve([])), { what: "notes" });
  const known = useRef(notes.data); known.current = notes.data ?? known.current;
  const out: Shown[] = [];
  for (const fav of favs) {
    const add = (label: string, icon: ReactNode, to: CrmRoute) => out.push({ fav, label, icon, to });
    switch (fav.kind) {
      case "record": {
        const r = records.get(fav.refId), o = r && crm.object(r.objectId);
        if (r && o) add(r.name || "Unnamed", <RecordAvatar record={r} size={18} />, { page: "record", slug: o.slug, id: r.id });
        break;
      }
      case "list": { const l = crm.list(fav.refId); if (l && !l.archived) add(l.name, <ObjectIcon icon={l.icon} color={l.color} size={18} />, { page: "list", id: l.id }); break; }
      case "view": {
        const v = crm.views.find((x) => x.id === fav.refId);
        const o = v?.objectId ? crm.object(v.objectId) : undefined;
        if (v?.listId) add(v.name, glyph(v.kind === "board" ? "board" : "list"), { page: "list", id: v.listId, view: v.id });
        else if (v && o) add(v.name, glyph(v.kind === "board" ? "board" : "list"), { page: "object", slug: o.slug, view: v.id });
        break;
      }
      case "note": { const n = known.current?.find((x) => x.id === fav.refId); if (n) add(n.title || "Untitled note", glyph("notes"), { page: "notes", id: n.id }); break; }
      case "dashboard": { const d = crm.dashboards.find((x) => x.id === fav.refId); if (d) add(d.name, glyph("chart"), { page: "reports", id: d.id }); break; }
      case "workflow": { const x = crm.workflows.find((y) => y.id === fav.refId); if (x) add(x.name, glyph("zap"), { page: "workflows", id: x.id }); break; }
      case "sequence": { const x = crm.sequences.find((y) => y.id === fav.refId); if (x) add(x.name, glyph("send"), { page: "sequences", id: x.id }); break; }
    }
  }
  return { shown: new Map(out.map((s) => [s.fav.id, s])), notesComing: !notes.data && notes.state === "loading" };
}

const DRAG_TYPE = "application/x-kanbo-crm-favourite";
type Over = { folder: string | null; before: Id | null } | null;
const sameOver = (a: Over, b: Over) => a?.folder === b?.folder && a?.before === b?.before && !a === !b;

function Favourites({ onDone }: { onDone(): void }) {
  const crm = useCrm();
  const { sidebar } = useShell();
  const [draft, setDraft] = useState<Favorite[] | null>(null);       // moved here, still being saved
  const favs = draft ?? crm.favorites;
  const { shown, notesComing } = useShownFavorites(favs);
  const { loose, folders } = groupFavorites(favs);
  const [dragging, setDragging] = useState<Id | null>(null);
  const [over, setOver] = useState<Over>(null);
  const [menu, setMenu] = useState<string | null>(null);              // the row or folder whose menu is open
  const [renaming, setRenaming] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  const anchor = useRef<HTMLElement | null>(null);

  const save = (moves: FavMove[], say = "") => {
    if (!moves.length) return;
    const next = applyMoves(favs, moves);
    setDraft(next); setSaid(say);
    crm.act.model(async (b) => { for (const m of moves) await b.saveFavorite(m); })
      .catch(() => { /* the store has said so, and the old order comes back */ })
      .finally(() => setDraft((cur) => (cur === next ? null : cur)));
  };
  const siblings = (folder: string | null) => (folder ? folders.find((f) => f.name === folder)?.items ?? [] : loose);
  /** one place up or down among its neighbours */
  const nudge = (fav: Favorite, by: -1 | 1) => {
    const sibs = siblings(fav.folder), i = sibs.findIndex((f) => f.id === fav.id), j = i + by;
    if (j < 0 || j >= sibs.length) { setSaid(by < 0 ? "Already first" : "Already last"); return; }
    save(moveFavorite(favs, fav.id, { folder: fav.folder, before: by < 0 ? sibs[j].id : sibs[j + 1]?.id ?? null }), `Moved to ${j + 1} of ${sibs.length}`);
  };
  const newFolder = (fav: Favorite) => {
    let name = "New folder";
    for (let n = 2; folders.some((f) => f.name === name); n++) name = `New folder ${n}`;
    save(moveFavorite(favs, fav.id, { folder: name, before: null }), "Folder made");
    setRenaming(name);
  };

  const itemMenu = (fav: Favorite): MenuItem[] => {
    const sibs = siblings(fav.folder), i = sibs.findIndex((f) => f.id === fav.id);
    return [
      { id: "up", label: "Move up", hint: `${alt}↑`, disabled: i <= 0, onSelect: () => nudge(fav, -1) },
      { id: "down", label: "Move down", hint: `${alt}↓`, disabled: i < 0 || i >= sibs.length - 1, onSelect: () => nudge(fav, 1) },
      { id: "folder", label: "Move to folder", icon: "folder", divider: true, sub: [
        ...folders.filter((f) => f.name !== fav.folder).map((f): MenuItem => ({ id: `f-${f.name}`, label: f.name, icon: "folder", onSelect: () => save(moveFavorite(favs, fav.id, { folder: f.name, before: null }), `Moved to ${f.name}`) })),
        { id: "new", label: "New folder", icon: "plus", onSelect: () => newFolder(fav) },
      ] },
      ...(fav.folder ? [{ id: "out", label: `Take out of ${fav.folder}`, icon: "arrowLeft", onSelect: () => save(moveFavorite(favs, fav.id, { folder: null, before: null }), "Taken out of the folder") } as MenuItem] : []),
      { id: "remove", label: "Remove from favourites", icon: "star", divider: true, onSelect: () => { void crm.act.toggleFavorite(fav.kind, fav.refId); } },
    ];
  };
  const folderMenu = (name: string): MenuItem[] => {
    const i = folders.findIndex((f) => f.name === name);
    return [
      { id: "rename", label: "Rename", icon: "pen", onSelect: () => setRenaming(name) },
      { id: "up", label: "Move up", disabled: i <= 0, onSelect: () => save(moveFolder(favs, name, -1), "Folder moved up") },
      { id: "down", label: "Move down", disabled: i >= folders.length - 1, onSelect: () => save(moveFolder(favs, name, 1), "Folder moved down") },
      { id: "undo", label: "Remove folder, keep what's in it", icon: "x", divider: true, onSelect: () => save(renameFolder(favs, name, null), "Folder removed") },
    ];
  };

  /* ---- dragging (mouse); keys and the menu do the same ---- */
  const mine = (e: DragEvent) => !!dragging && e.dataTransfer.types.includes(DRAG_TYPE);
  const hover = (e: DragEvent, to: Over) => { if (!mine(e)) return; e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = "move"; if (!sameOver(over, to)) setOver(to); };
  const drop = (e: DragEvent) => {
    if (!mine(e)) return;
    e.preventDefault(); e.stopPropagation();
    if (dragging && over) save(moveFavorite(favs, dragging, over), "Moved");
    setDragging(null); setOver(null);
  };
  const overRow = (e: DragEvent, fav: Favorite) => {
    const box = e.currentTarget.getBoundingClientRect();
    const sibs = siblings(fav.folder);
    const after = e.clientY > box.top + box.height / 2;
    hover(e, { folder: fav.folder, before: after ? sibs[sibs.findIndex((f) => f.id === fav.id) + 1]?.id ?? null : fav.id });
  };

  const openMenu = (key: string) => (e: { currentTarget: HTMLElement }) => { anchor.current = e.currentTarget; setMenu(key); };
  const item = (fav: Favorite, nested: boolean) => {
    const s = shown.get(fav.id);
    if (!s) return fav.kind === "record" ? <HeldRecord key={fav.id} id={fav.refId} nested={nested} /> : fav.kind === "note" && notesComing ? <Held key={fav.id} nested={nested} /> : null;
    const sibs = siblings(fav.folder);
    const mark = dragging && over && over.folder === fav.folder
      ? over.before === fav.id ? "before" : over.before === null && sibs[sibs.length - 1]?.id === fav.id ? "after" : undefined : undefined;
    return (
      <div key={fav.id} className="kcs-fav" data-dragging={dragging === fav.id || undefined} data-drop={mark}
        draggable onDragStart={(e) => { e.dataTransfer.setData(DRAG_TYPE, fav.id); e.dataTransfer.effectAllowed = "move"; setDragging(fav.id); }}
        onDragEnd={() => { setDragging(null); setOver(null); }} onDragOver={(e) => overRow(e, fav)} onDrop={drop}
        onKeyDown={(e: KeyboardEvent) => {
          if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
          e.preventDefault(); nudge(fav, e.key === "ArrowUp" ? -1 : 1);
        }}
        onContextMenu={(e) => { e.preventDefault(); openMenu(fav.id)({ currentTarget: e.currentTarget as HTMLElement }); }}>
        <Row to={s.to} icon={s.icon} label={s.label} nested={nested} onDone={onDone}
          action={<button type="button" className="kcs-plus" aria-label={`Options for ${s.label}`} aria-haspopup="menu" aria-expanded={menu === fav.id} onClick={openMenu(fav.id)}><Icon name="more" size={14} sw={2} /></button>} />
      </div>
    );
  };
  const openFav = menu?.startsWith("folder:") ? null : favs.find((f) => f.id === menu);
  const openFolder = menu?.startsWith("folder:") ? menu.slice(7) : null;

  return (
    <Section id="favourites" title="Favourites">
      <div onDragOver={(e) => { if (loose.length === 0 && !e.defaultPrevented) hover(e, { folder: null, before: null }); }} onDrop={drop}
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(null); }}>
        {loose.map((f) => item(f, false))}
        {dragging && loose.length === 0 && <p className="kcs-drop-out" data-over={over?.folder === null || undefined}>Drop here to take it out of its folder</p>}
        {folders.map((f) => {
          const key = `fav:${f.name}`, closed = sidebar.prefs.closed.includes(key);
          return (
            <div key={f.name} className="kcs-folder" role="group" aria-label={f.name}>
              <div className="kcs-item" data-has-action="true" data-over={(dragging && over?.folder === f.name && over.before === null) || undefined}
                onDragOver={(e) => hover(e, { folder: f.name, before: null })} onDrop={drop}>
                {renaming === f.name ? (
                  <FolderName name={f.name} onDone={(name) => {
                    setRenaming(null);
                    if (name && name !== f.name) { if (closed) sidebar.toggle(key); save(renameFolder(favs, f.name, name), `Folder renamed ${name}`); }
                  }} />
                ) : <>
                  <button type="button" className="kcs-link" aria-expanded={!closed} onClick={() => sidebar.toggle(key)}>
                    <span className="kcs-link-ico" aria-hidden="true"><Icon name="folder" size={16} sw={1.75} /></span>
                    <span className="kcs-link-label">{f.name}</span>
                    <span className="kcs-link-chev" aria-hidden="true"><Icon name={closed ? "chevronRight" : "chevronDown"} size={12} sw={2} /></span>
                  </button>
                  <button type="button" className="kcs-plus" aria-label={`Options for the folder ${f.name}`} aria-haspopup="menu" aria-expanded={openFolder === f.name} onClick={openMenu(`folder:${f.name}`)}><Icon name="more" size={14} sw={2} /></button>
                </>}
              </div>
              {!closed && f.items.map((x) => item(x, true))}
            </div>
          );
        })}
        {favs.length === 0 && <p className="kcs-hint">Star a record, list, view or report to keep it here.</p>}
      </div>
      <span className="sr-only" role="status">{said}</span>
      <Menu anchorRef={anchor as never} open={!!(openFav || openFolder)} onClose={() => setMenu(null)} label="Options" items={openFav ? itemMenu(openFav) : openFolder ? folderMenu(openFolder) : []} />
    </Section>
  );
}

function FolderName({ name, onDone }: { name: string; onDone(name: string | null): void }) {
  const [v, setV] = useState(name);
  const over = useRef(false);
  const finish = (x: string | null) => { if (over.current) return; over.current = true; onDone(x?.trim() || null); };
  return (
    <input className="kcs-folder-name" value={v} autoFocus aria-label="Folder name" maxLength={60} onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setV(e.target.value)} onBlur={() => finish(v)}
      onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); finish(v); } else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); finish(null); } }} />
  );
}

/* ---------------- its edge: drag, or arrow keys, for the width ---------------- */
/** Kanbo's text size zooms the page: how many pointer pixels one of ours takes. */
const zoomOf = (el: HTMLElement | null): number => (el && el.offsetWidth ? el.getBoundingClientRect().width / el.offsetWidth || 1 : 1);
export function SidebarEdge({ width, onWidth, onReset }: { width: number; onWidth(w: number): void; onReset(): void }) {
  const start = useRef<{ x: number; w: number; zoom: number } | null>(null);
  return (
    <div className="kcs-edge" role="separator" aria-orientation="vertical" aria-label="Sidebar width" aria-valuenow={width} aria-valuemin={200} aria-valuemax={360} tabIndex={0}
      style={{ "--w": `${width}px` } as CSSProperties}
      onPointerDown={(e) => { if (e.button !== 0) return; e.preventDefault(); e.currentTarget.setPointerCapture?.(e.pointerId); start.current = { x: e.clientX, w: width, zoom: zoomOf(e.currentTarget.parentElement) }; e.currentTarget.dataset.active = "true"; }}
      onPointerMove={(e) => { const s = start.current; if (s) onWidth(Math.round(s.w + (e.clientX - s.x) / s.zoom)); }}
      onPointerUp={(e) => { start.current = null; delete e.currentTarget.dataset.active; }}
      onPointerCancel={(e) => { start.current = null; delete e.currentTarget.dataset.active; }}
      onDoubleClick={onReset}
      onKeyDown={(e) => {
        const by = e.key === "ArrowLeft" ? -16 : e.key === "ArrowRight" ? 16 : 0;
        if (by) { e.preventDefault(); onWidth(width + by); } else if (e.key === "Home") { e.preventDefault(); onReset(); }
      }} />
  );
}
