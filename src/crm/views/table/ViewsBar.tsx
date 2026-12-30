/* ============================================================
   KANBO CRM views: the row of tabs over a table or board. Pick one,
   make one, and (from the open one's menu) rename, copy, share, move
   or delete it. Drag a tab to move it.
   ============================================================ */
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { siteOrigin } from "../../../lib/native";
import type { Attribute, CrmView, Id } from "../../../../supabase/functions/_shared/crm/types";
import { useToast } from "../../../components/Toast";
import { Icon } from "../../../components/primitives/Icon";
import { Segmented } from "../../../components/primitives";
import { Button, IconButton, Toggle } from "../../../components/primitives/kit";
import type { CrmRoute, MenuItem } from "../../contracts";
import { Menu, useConfirm } from "../../kit";
import { Pop, useFontsIn } from "../../kit/base";
import { CrmLink, crmPath, plainClick } from "../../router";
import { canBoard, type BoardConfig } from "./boardModel";
import { NAME } from "./columns";
import { DRAG_START } from "./dragMath";
import type { Collection } from "./useCollection";
import { useDragSession } from "./useDragSession";
import { setDraft, type ViewDraft } from "./viewDraft";

export interface ViewsBarProps {
  c: Collection; views: CrmView[]; view: CrmView; draft: ViewDraft;
  /** the view is only an idea so far: nothing's been saved for this object or list */ provisional: boolean;
  routeOf(id: Id): CrmRoute; onOpen(id: Id): void;
}

export function viewPosition(views: CrmView[], to: number, moving: Id): number {
  const rest = views.filter((v) => v.id !== moving), a = rest[to - 1]?.position, b = rest[to]?.position;
  if (a == null && b == null) return 1;
  if (a == null) return b! - 1;
  if (b == null) return a + 1;
  return a < b ? (a + b) / 2 : a + 0.5;
}

export function ViewsBar({ c, views, view, draft, provisional, routeOf, onOpen }: ViewsBarProps) {
  const { crm } = c, toast = useToast(), confirm = useConfirm();
  const bar = useRef<HTMLDivElement>(null), menuAt = useRef<HTMLButtonElement>(null), newAt = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState(false), [making, setMaking] = useState(false), [renaming, setRenaming] = useState<Id | null>(null);
  const [drag, setDrag] = useState<{ id: Id; to: number } | null>(null);
  const press = useDragSession(), suppress = useRef(false);
  const canShare = c.level >= 2, mine = view.personal || provisional, canChange = mine || canShare;
  const fav = crm.favorites.some((f) => f.kind === "view" && f.refId === view.id);
  useLayoutEffect(() => { bar.current?.querySelector<HTMLElement>("[data-on]")?.scrollIntoView?.({ block: "nearest", inline: "nearest" }); }, [view.id, views.length]);

  // more tabs than fit: a menu of them all, so none has to be scrolled for
  const allAt = useRef<HTMLButtonElement>(null), [listing, setListing] = useState(false), [crowded, setCrowded] = useState(false), fonts = useFontsIn();
  useLayoutEffect(() => {
    const el = bar.current;
    if (!el) return;
    const read = () => setCrowded(el.scrollWidth > el.clientWidth + 2);
    read();
    if (typeof ResizeObserver !== "function") return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [views, draft.dirty, renaming, fonts]);

  const save = (v: Partial<CrmView> & { id?: Id }) => crm.act.model((b) => b.saveView(v)).catch(() => null);
  const place = (id: Id, to: number) => { const p = viewPosition(views, to, id); void save({ id, position: p }); };
  const rename = (id: Id, name: string | null) => {
    setRenaming(null);
    window.setTimeout(() => { if (document.activeElement === document.body) bar.current?.querySelector<HTMLElement>(`a[data-view="${CSS.escape(id)}"]`)?.focus(); }, 0);
    const t = name?.trim(), was = views.find((v) => v.id === id); if (t && was && t !== was.name) void save({ id, name: t }); };
  const copy = async () => {
    const made = await save({ ...base(c), name: nextName(`${view.name} copy`, views), kind: draft.kind, config: draft.config, personal: view.personal || !canShare, position: Math.max(0, ...views.map((v) => v.position)) + 1 });
    if (made) onOpen(made.id);
  };
  const remove = async () => {
    const yes = await confirm({ title: `Delete “${view.name}”?`, body: view.personal ? "Only the view goes. Every record stays where it is." : "It goes for everyone. Only the view goes: every record stays where it is.", action: "Delete view", danger: true });
    if (!yes) return;
    const next = views.find((v) => v.id !== view.id);
    if (next) onOpen(next.id);                                                  // first, so the page never finds itself on a view that's gone
    try { await crm.act.model((b) => b.deleteView(view.id)); } catch { onOpen(view.id); return; }
    setDraft(view.id, null);
    window.setTimeout(() => { if (document.activeElement === document.body) bar.current?.querySelector<HTMLElement>("[data-on] a[data-view]")?.focus(); }, 0);
    const { id: _id, ...rest } = view;
    toast.action(`Deleted “${view.name}”`, "Undo", () => { void save(rest).then((v) => { if (v) onOpen(v.id); }); }, {});
  };
  const at = views.findIndex((v) => v.id === view.id), boards = boardAttrs(c);
  const items: MenuItem[] = [
    { id: "rename", label: "Rename", icon: "pen", disabled: !canChange || provisional, onSelect: () => setRenaming(view.id) },
    { id: "copy", label: "Duplicate", icon: "copy", onSelect: () => { void copy(); } },
    ...(draft.kind === "board" ? [{ id: "kind", label: "Show as a table", icon: "list", onSelect: () => draft.setKind("table", { groupBy: null }) }]
      : boards.length ? [{ id: "kind", label: "Show as a board", icon: "board", onSelect: () => draft.setKind("board", { groupBy: { attr: boards.find((a) => a.id === draft.config.groupBy?.attr && !draft.config.groupBy.via?.length)?.id ?? boards[0].id }, hiddenGroups: undefined, collapsedGroups: undefined }) }] : []),
    { id: "link", label: "Copy link", icon: "link", disabled: provisional, onSelect: () => { void navigator.clipboard?.writeText(siteOrigin() + crmPath(routeOf(view.id))).then(() => toast.toast("Link copied."), () => toast.error("The link couldn't be copied.")); } },
    { id: "fav", label: fav ? "Remove from favourites" : "Add to favourites", icon: "star", disabled: provisional, onSelect: () => { void crm.act.toggleFavorite("view", view.id); } },
    ...(canShare && !provisional ? [{ id: "share", label: view.personal ? "Share with everyone" : "Make it only mine", icon: view.personal ? "users" : "lock", disabled: !view.personal && view.createdBy != null && view.createdBy !== crm.me.id && !crm.isAdmin, onSelect: () => { void save({ id: view.id, personal: !view.personal }); } } as MenuItem] : []),
    { id: "left", label: "Move left", icon: "arrowLeft", divider: true, disabled: !canChange || at <= 0, onSelect: () => place(view.id, at - 1) },
    { id: "right", label: "Move right", icon: "arrowRight", disabled: !canChange || at < 0 || at >= views.length - 1, onSelect: () => place(view.id, at + 1) },
    { id: "delete", label: "Delete", icon: "trash", danger: true, divider: true, disabled: !canChange || provisional || views.length < 2, onSelect: () => { void remove(); } },
  ];

  const down = (v: CrmView) => (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0 || e.pointerType === "touch" || !(v.personal || canShare)) return;
    const x0 = e.clientX;
    let started = false, to = -1;
    press(e, {
      move: (x) => {
        if (!started && Math.abs(x - x0) < DRAG_START * 2) return;
        started = true; suppress.current = true;
        const tabs = [...(bar.current?.querySelectorAll<HTMLElement>("[data-view]") ?? [])].filter((t) => t.dataset.view !== v.id);
        to = tabs.findIndex((t) => { const r = t.getBoundingClientRect(); return x < r.left + r.width / 2; });
        if (to < 0) to = tabs.length;
        setDrag({ id: v.id, to });
      },
      end: (cancelled) => { setDrag(null); window.setTimeout(() => { suppress.current = false; }, 0); if (started && !cancelled && to !== views.findIndex((x) => x.id === v.id)) place(v.id, to); },
    });
  };
  const keys = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    const tabs = [...(bar.current?.querySelectorAll<HTMLElement>("a[data-view]") ?? [])], i = tabs.indexOf(document.activeElement as HTMLElement);
    if (i < 0) return;
    e.preventDefault();
    tabs[(i + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length].focus();
  };
  const rest = drag ? views.filter((v) => v.id !== drag.id) : views;
  return (
    <div className="kct-views">
      <nav ref={bar} className="kct-viewtabs" aria-label="Views" onKeyDown={keys}>
        {views.map((v) => {
          const on = v.id === view.id, kind = on ? draft.kind : v.kind;
          const before = drag && rest[drag.to]?.id === v.id, after = drag && drag.to >= rest.length && rest[rest.length - 1]?.id === v.id;
          if (renaming === v.id) return <Rename key={v.id} value={v.name} onDone={(n) => rename(v.id, n)} />;
          return (
            <span key={v.id} className="kct-viewtab" data-on={on || undefined} data-dropbefore={before || undefined} data-dropafter={after || undefined} data-lifted={drag?.id === v.id || undefined}>
              <CrmLink to={routeOf(v.id)} replace className="kct-viewlink" data-view={v.id} aria-current={on ? "page" : undefined} draggable={false} onPointerDown={down(v)}
                onClick={(e) => { if (suppress.current) { e.preventDefault(); return; } if (plainClick(e)) { e.preventDefault(); if (on && canChange && e.detail === 2) setRenaming(v.id); else if (!on) onOpen(v.id); } }}>
                <Icon name={kind === "board" ? "board" : "list"} size={14} sw={1.75} /><span className="kct-viewname">{v.name}</span>
                {v.personal && <span className="kct-viewmine" title="Only you can see this view"><Icon name="lock" size={11} sw={2} /><span className="sr-only">Only you</span></span>}
                {on && draft.dirty && <span className="kct-viewdot" title="Unsaved changes"><span className="sr-only">, unsaved changes</span></span>}
              </CrmLink>
              {on && <button ref={menuAt} type="button" className="kct-viewmore" aria-label={`Options for ${v.name}`} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(true)}><Icon name="chevronDown" size={14} sw={2} /></button>}
            </span>
          );
        })}
      </nav>
      {crowded && <button ref={allAt} type="button" className="kct-allviews" aria-haspopup="menu" aria-expanded={listing} aria-label={`All ${views.length} views`} onClick={() => setListing(true)}>{views.length}<Icon name="chevronDown" size={12} sw={2} /></button>}
      <Menu anchorRef={allAt as RefObject<HTMLElement>} open={listing} onClose={() => setListing(false)} label="All views" items={views.map((v): MenuItem => ({ id: v.id, label: v.name, icon: v.kind === "board" ? "board" : "list", checked: v.id === view.id, ...(v.personal ? { hint: "Only you" } : {}), onSelect: () => { if (v.id !== view.id) onOpen(v.id); } }))} />
      <IconButton ref={newAt} icon="plus" size="sm" label="New view" aria-haspopup="dialog" aria-expanded={making} onClick={() => setMaking(true)} />
      <Menu anchorRef={menuAt as RefObject<HTMLElement>} open={menu} onClose={() => setMenu(false)} items={items} label={`${view.name} view`} />
      <NewView open={making} anchorRef={newAt} onClose={() => setMaking(false)} c={c} views={views} canShare={canShare} onMade={onOpen} from={view} />
    </div>
  );
}

const base = (c: Collection) => (c.list ? { listId: c.list.id, objectId: null } : { objectId: c.object.id, listId: null });
export function nextName(name: string, views: { name: string }[]): string {
  const taken = new Set(views.map((v) => v.name.toLowerCase()));
  if (!taken.has(name.toLowerCase())) return name;
  for (let i = 2; ; i++) if (!taken.has(`${name} ${i}`.toLowerCase())) return `${name} ${i}`;
}

function Rename({ value, onDone }: { value: string; onDone(name: string | null): void }) {
  const ref = useRef<HTMLInputElement>(null), done = useRef(false);
  const [text, setText] = useState(value);
  const end = (v: string | null) => { if (!done.current) { done.current = true; onDone(v); } };
  useLayoutEffect(() => { ref.current?.focus(); ref.current?.select(); }, []);
  return <input ref={ref} className="kfield kct-viewrename" value={text} maxLength={80} aria-label="View name" style={{ width: `${Math.min(36, Math.max(8, text.length + 2))}ch` }} onChange={(e) => setText(e.target.value)} onBlur={() => end(text)}
    onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Enter") end(text); else if (e.key === "Escape") { e.preventDefault(); end(null); } }} />;
}

/** Boards need a status or select to stand on. */
export const boardAttrs = (c: Collection): Attribute[] => c.attrs.filter(canBoard).sort((a, b) => Number(!!b.listId) - Number(!!a.listId) || Number(b.type === "status") - Number(a.type === "status"));

function NewView({ open, anchorRef, onClose, c, views, canShare, onMade, from }: { open: boolean; anchorRef: RefObject<HTMLElement>; onClose(): void; c: Collection; views: CrmView[]; canShare: boolean; onMade(id: Id): void; from: CrmView }) {
  const boards = boardAttrs(c);
  const [name, setName] = useState(""), [kind, setKind] = useState<"table" | "board">("table"), [by, setBy] = useState(""), [personal, setPersonal] = useState(!canShare), [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (open) { setName(""); setKind("table"); setBy(boards[0]?.id ?? ""); setPersonal(!canShare); setBusy(false); } /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [open]);
  const make = async () => {
    if (busy) return;
    setBusy(true);
    const board = kind === "board" ? boards.find((a) => a.id === by) ?? boards[0] : null;
    const shown = from.config.columns.filter((x) => !x.hidden).map((x) => ({ ...x }));
    const config: BoardConfig = { columns: shown.length ? shown : [{ col: NAME }], filter: null, sorts: [], groupBy: board ? { attr: board.id } : null, ...(board?.type === "status" ? { timeInStage: true } : {}) };
    const title = name.trim() || nextName(board ? `By ${board.title.toLowerCase()}` : `${c.list ? c.list.name : c.object.plural} table`, views);
    try {
      const v = await c.crm.act.model((b) => b.saveView({ ...base(c), name: title, kind, config, personal, position: Math.max(0, ...views.map((x) => x.position)) + 1 }));
      onClose(); onMade(v.id);
    } catch { setBusy(false); }
  };
  return (
    <Pop open={open} anchorRef={anchorRef} onClose={onClose} role="dialog" label="New view" minWidth={280} initialFocus={input}>
      <form className="kct-pop" onSubmit={(e) => { e.preventDefault(); void make(); }}>
        <label className="kct-lab"><span>Name</span><input ref={input} className="kfield" value={name} maxLength={80} placeholder="My view" onChange={(e) => setName(e.target.value)} autoComplete="off" /></label>
        <Segmented ariaLabel="Kind of view" value={kind} onChange={setKind} options={[{ value: "table", label: "Table", icon: "list" }, ...(boards.length ? [{ value: "board" as const, label: "Board", icon: "board" as const }] : [])]} />
        {kind === "board" && <label className="kct-lab"><span>Columns from</span><select className="kfield" value={by} onChange={(e) => setBy(e.target.value)}>{boards.map((a) => <option key={a.id} value={a.id}>{a.title}</option>)}</select></label>}
        {!boards.length && <p className="kct-hint">Boards need a status or select attribute. Add one and you can make a board here.</p>}
        {canShare ? <Toggle checked={personal} onChange={setPersonal} label="Only for me" description={personal ? "Nobody else sees it." : "Everyone here will see it."} /> : <p className="kct-hint">This view will be yours alone.</p>}
        <div className="kct-popfoot"><Button size="sm" onClick={onClose}>Cancel</Button><Button size="sm" variant="primary" type="submit" loading={busy}>Create view</Button></div>
      </form>
    </Pop>
  );
}
