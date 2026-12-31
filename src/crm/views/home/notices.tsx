/* KANBO CRM — notifications, as Home and the Notifications page both show them. One can be opened, read or unread, deleted
   (it goes at once, and for good when its Undo does) and, where it asks something, answered where it is. */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type MouseEvent } from "react";
import { Button, Icon, IconButton } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import type { IconName } from "../../../data/types";
import { useSwipeRow } from "../../../lib/gestures";
import { useSafety } from "../../../lib/safety";
import type { CrmNotice, Id } from "../../../../supabase/functions/_shared/crm/types";
import { useCrm, useSide } from "../../data/store";
import { MemberChip, Menu, RelTime } from "../../kit";
import { crmPath, go, isCrmAddress, parseCrmPath, plainClick } from "../../router";
import { useOverlays } from "../../shell/overlays";
import { sayError } from "../record/around";

const ICON: Record<CrmNotice["kind"], IconName> = { mention: "message", reply: "reply", assigned: "tasks", shared: "users", workflow: "zap", sequence: "send", import: "layers", email_request: "mail" };
/** how many show at first, and how far back they can go */
const LIMIT = 200, MOST = 1000;

/* deleted here, their Undo still on screen (or gone for good): left out wherever notifications show */
let away: ReadonlySet<Id> = new Set();
const watching = new Set<() => void>();
const setAway = (next: ReadonlySet<Id>) => { away = next; for (const f of [...watching]) f(); };
const watchAway = (cb: () => void) => { watching.add(cb); return () => { watching.delete(cb); }; };
/** One Undo for however many go in a row: the ids it would bring back. */
let going: Id[] | null = null;
/** the ones among them nobody had read, and the call that read them */
let wasUnread: Id[] = [], reading: Promise<unknown> = Promise.resolve();
/* a delete sent as the page goes (a reload, a closed tab) may never arrive: it's written down first, and asked for again
   the next time notifications are read here */
const LEFT = "kanbo-crm-deletes:notices";
const leftOf = (key: string): Id[] => { try { const v: unknown = JSON.parse(localStorage.getItem(key) ?? "[]"); return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []; } catch { return []; } };
const keepLeft = (key: string, ids: Id[]) => { try { if (ids.length) localStorage.setItem(key, JSON.stringify(ids)); else localStorage.removeItem(key); } catch { /* private mode: only this page tries */ } };

export type Notices = ReturnType<typeof useNotices>;
export function useNotices(/** further back too */ older = false) {
  const crm = useCrm();
  const toast = useToast();
  const newest = useSide<CrmNotice[]>("notices", (b) => b.notices({ limit: LIMIT }), { what: "notices" });
  const all = useSide<CrmNotice[]>(`notices:${older ? "older" : "none"}`, (b) => (older ? b.notices({ limit: MOST }) : Promise.resolve([])), { what: "notices" });
  // (the newest stay up until the rest are here)
  const side = older && all.data ? all : newest;
  const { set, reload } = side, { backend } = crm;
  const now = useRef(side.data); now.current = side.data;
  const say = useRef(toast); say.current = toast;
  const left = `${LEFT}:${crm.workspaceId}:${crm.me.id}`;
  const erase = useCallback((ids: Id[]) => {
    keepLeft(left, [...new Set([...leftOf(left), ...ids])]);
    // all at once: this may be the page's last moment, and only what's already asked for gets there
    return Promise.all(Array.from({ length: Math.ceil(ids.length / 100) }, (_, i) => backend.deleteNotices(ids.slice(i * 100, i * 100 + 100))))
      .finally(() => keepLeft(left, leftOf(left).filter((id) => !ids.includes(id))));
  }, [backend, left]);
  useEffect(() => {
    const ids = leftOf(left).filter((id) => !away.has(id));
    if (!ids.length) return;
    setAway(new Set([...away, ...ids]));
    const back = () => { const n = new Set(away); ids.forEach((id) => n.delete(id)); setAway(n); };
    // (a list still on its way is asked for again: changing it now would only call that off)
    erase(ids).then(() => { if (now.current) set((d) => d?.filter((n) => !ids.includes(n.id))); else reload(); back(); }, back);
  }, [left, erase, set, reload]);
  // a question asked of several people is answered by the first: nothing tells the others' pages, so they look now and then
  const asking = !!side.data?.some((n) => n.action?.state === "open");
  useEffect(() => {
    if (!asking) return;
    const look = () => { if (document.visibilityState !== "hidden") reload(); };
    const t = setInterval(look, 30_000);
    document.addEventListener("visibilitychange", look);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", look); };
  }, [asking, reload]);
  const read = useCallback((ids: Id[] | "all") => {
    const at = new Date().toISOString();
    if (ids !== "all" && !ids.length) return;
    set((d) => d?.map((n) => (!n.readAt && (ids === "all" || ids.includes(n.id)) ? { ...n, readAt: at } : n)));
    backend.markNoticesRead(ids).catch(() => { reload(); say.current.error("That couldn't be marked as read. Try again."); });
  }, [backend, set, reload]);
  const unread = useCallback((ids: Id[]) => {
    set((d) => d?.map((n) => (ids.includes(n.id) ? { ...n, readAt: null } : n)));
    backend.markNoticesUnread(ids).catch(() => { reload(); say.current.error("That couldn't be marked as unread. Try again."); });
  }, [backend, set, reload]);
  const remove = useCallback((ids: Id[]) => {
    if (!ids.length) return;
    // gone from sight is gone from the count too
    const fresh = (now.current ?? []).filter((n) => !n.readAt && ids.includes(n.id)).map((n) => n.id);
    if (!going) wasUnread = [];
    if (fresh.length) { wasUnread = [...wasUnread, ...fresh]; reading = backend.markNoticesRead(fresh).catch(() => { /* deleted in a moment anyway */ }); }
    const batch = [...(going ?? []), ...ids];
    going = batch;
    setAway(new Set([...away, ...ids]));
    const back = () => { const n = new Set(away); batch.forEach((id) => n.delete(id)); setAway(n); };
    say.current.action(batch.length === 1 ? "Notification deleted" : `${batch.length} notifications deleted`, "Undo", () => {
      const again = wasUnread;
      going = null; wasUnread = []; back();
      if (again.length) void reading.then(() => unread(again));
    }, {
      key: "crm-notices",
      onExpire: () => {
        if (going !== batch) return;            // more went since: they go together, with the newer Undo
        const again = wasUnread;
        going = null; wasUnread = [];
        erase(batch)
          // really gone: out of the list itself, so nothing needs remembering
          .then(() => { set((d) => d?.filter((n) => !batch.includes(n.id))); back(); }, () => { back(); if (again.length) unread(again); else reload(); say.current.error(batch.length === 1 ? "That notification couldn't be deleted. Try again." : "Those notifications couldn't be deleted. Try again."); });
      },
    });
  }, [backend, set, reload, erase, unread]);
  /** Allow or Decline, or one of an approval's choices. */
  const answer = useCallback(async (n: CrmNotice, with_: string) => {
    try { const said = await backend.answerNotice(n, with_); set((d) => d?.map((x) => (x.id === said.id ? said : x))); return true; }
    catch (e) { reload(); say.current.error(sayError(e)); return false; }
  }, [backend, set, reload]);
  const party = useRef(useOverlays().celebrate);
  const open = useCallback((n: CrmNotice) => {
    if (!n.readAt) read([n.id]);
    const to = placeOf(n);
    if (!to) return;
    const u = new URL(to, window.location.origin), route = parseCrmPath(u.pathname, u.search);
    go(route);
    // the router's addresses have no #: put it back, for the one comment it points at (unless something on the page kept them there)
    if (u.hash && window.location.pathname === new URL(crmPath(route), window.location.origin).pathname) {
      window.history.replaceState(window.history.state, "", u.pathname + u.search + u.hash);
      window.dispatchEvent(new Event("hashchange"));
    }
    if (new URL(n.link, window.location.origin).searchParams.get("celebrate") === "1") party.current();
  }, [read]);
  const gone = useSyncExternalStore(watchAway, () => away, () => away);
  const items = useMemo(() => (gone.size ? side.data?.filter((n) => !gone.has(n.id)) : side.data), [side.data, gone]);
  /** `newest`: there may be older ones than these. `most`: there may be, and this is as far back as they go here. */
  const reach: "all" | "newest" | "most" = (side.data?.length ?? 0) < (side === all ? MOST : LIMIT) ? "all" : side === all ? "most" : "newest";
  return { items, state: side.state, reload, read, unread, remove, answer, open, reach, olderError: older && !all.data ? all.error : null, reloadOlder: all.reload };
}

/** Only ever a page of this CRM: a notification can't send anyone elsewhere. */
export function safeLink(link: string): string | null {
  try { const u = new URL(link, window.location.origin); return u.origin === window.location.origin && isCrmAddress(u.pathname) ? u.pathname + u.search + u.hash : null; } catch { return null; }
}
/** Where a notice opens: a mention or reply at the record's comments, not its first tab. (?celebrate is acted on, not kept: Back or a reload shouldn't throw confetti again.) */
export function placeOf(n: Pick<CrmNotice, "kind" | "link" | "action">): string | null {
  const to = safeLink(n.link);
  if (!to) return null;
  const u = new URL(to, window.location.origin), route = parseCrmPath(u.pathname, u.search);
  u.searchParams.delete("celebrate");
  // someone asks to read an email: that email
  if (n.action?.kind === "email_access" && route.page === "emails" && !route.open) u.searchParams.set("open", n.action.interactionId);
  return (n.kind === "mention" || n.kind === "reply") && route.page === "record" && !route.tab
    ? crmPath({ ...route, tab: "comments" }) + u.hash : u.pathname + u.search + u.hash;
}

export function NoticeRow({ notice: n, acts, compact }: { notice: CrmNotice; acts: Pick<Notices, "open" | "read" | "unread" | "remove" | "answer">; compact?: boolean }) {
  const [menu, setMenu] = useState(false);
  const more = useRef<HTMLButtonElement>(null), box = useRef<HTMLDivElement>(null);
  const flip = () => (n.readAt ? acts.unread([n.id]) : acts.read([n.id]));
  // a finger: right to read or unread it, left for Delete
  const swipe = useSwipeRow({ onSwipeRight: flip, onSwipeLeft: () => {}, revealWidth: 88, hostRef: box });
  const href = placeOf(n);
  // (from before they were blocked: that they wrote stays, what they wrote doesn't)
  const hush = useSafety().blocked.has(n.actor ?? "") && (n.kind === "mention" || n.kind === "reply");
  const context = (e: MouseEvent) => { e.preventDefault(); setMenu(true); };
  const inside = <>
    <span className="kcs-notice-ico" aria-hidden="true">{n.actor ? <MemberChip id={n.actor} nameless size={20} /> : <Icon name={ICON[n.kind] ?? "bell"} size={16} sw={1.75} />}</span>
    <span className="kcs-row-main">
      <span className="kcs-row-title">{!n.readAt && <span className="sr-only">Unread: </span>}{n.title}</span>
      {n.body && !hush && <span className="kcs-row-sub">{n.body}</span>}
    </span>
    <RelTime iso={n.createdAt} className="kcs-row-side" />
  </>;
  const pulled = swipe.offset !== 0 || swipe.open;
  return (
    <div ref={box} className="kcs-news" data-notice={n.id} data-unread={!n.readAt || undefined} data-compact={compact || undefined} data-pulled={pulled || undefined}>
      {pulled && <>
        <span className="kcs-news-flip" aria-hidden="true" data-armed={(swipe.phase === "armed" && swipe.direction === "right") || undefined}><Icon name={n.readAt ? "mail" : "check"} size={18} sw={2} />{n.readAt ? "Unread" : "Read"}</span>
        <button type="button" className="kcs-news-del" tabIndex={swipe.open ? 0 : -1} onClick={() => { swipe.reset(); acts.remove([n.id]); }}><Icon name="trash" size={18} sw={1.75} />Delete</button>
      </>}
      <div className="kcs-news-in" data-glide={swipe.gliding || undefined} {...swipe.bind} onContextMenu={(e) => { swipe.bind.onContextMenu?.(e); if (!e.defaultPrevented) context(e); }}>
        <div className="kcs-news-line">
          {href ? <a className="kcs-row kcs-row-link" data-notice-open="" href={href} draggable={false} onClick={(e) => { if (!plainClick(e)) { if (!n.readAt) acts.read([n.id]); return; } e.preventDefault(); acts.open(n); }}>{inside}</a>
            : <button type="button" className="kcs-row kcs-row-link" data-notice-open="" onClick={() => acts.open(n)}>{inside}</button>}
          {!n.readAt && <IconButton className="kcs-news-read" size="sm" icon="check" label="Mark as read" onClick={flip} />}
          <IconButton ref={more} className="kcs-news-more" size="sm" icon="more" label={`More for ${n.title}`} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(true)} />
        </div>
        {n.action && <Answer notice={n} onAnswer={acts.answer} />}
      </div>
      <Menu anchorRef={more} open={menu} onClose={() => setMenu(false)} align="end" label="Notification" items={[
        ...(href ? [{ id: "open", label: "Open", icon: "arrowRight" as const, onSelect: () => acts.open(n) }] : []),
        { id: "read", label: n.readAt ? "Mark as unread" : "Mark as read", icon: n.readAt ? "mail" : "check", hint: compact ? undefined : "U", onSelect: flip },
        { id: "delete", label: "Delete", icon: "trash", danger: true, divider: true, hint: compact ? undefined : "⌫", onSelect: () => acts.remove([n.id]) },
      ]} />
    </div>
  );
}

/** What it asks, answered here: may Theo read this email, or which way a workflow should go. Then what was said. */
function Answer({ notice: n, onAnswer }: { notice: CrmNotice; onAnswer: Notices["answer"] }) {
  const crm = useCrm();
  const [busy, setBusy] = useState<string | null>(null);
  const said = useRef<HTMLSpanElement>(null);
  const a = n.action!;
  const send = async (id: string) => {
    if (busy) return;
    setBusy(id);
    const ok = await onAnswer(n, id);
    setBusy(null);
    // the buttons are gone: the keyboard, and what's read out, carry on from the answer
    if (ok) requestAnimationFrame(() => { if (!document.activeElement || document.activeElement === document.body) said.current?.focus({ preventScroll: true }); });
  };
  if (a.state !== "open") {
    const first = (id: Id | undefined) => crm.members.find((m) => m.id === id)?.name.trim().split(/\s+/)[0];
    const what = () => {
      if (a.kind === "email_access") return a.state === "declined" ? "Declined" : `Shared${first(a.userId) ? ` with ${first(a.userId)}` : ""}`;
      // the first of them to choose answers for everyone who was asked; with nobody's name on it, the wait ran out or the run was stopped
      if (a.by) return `${a.by === crm.me.id ? "You" : first(a.by) ?? "Someone"} chose ${a.choices.find((c) => c.id === a.choice)?.label ?? "an answer"}`;
      return a.state === "expired" ? "Nobody answered in time" : a.state === "cancelled" ? "No longer needed" : "No longer waiting for an answer";
    };
    return <span ref={said} tabIndex={-1} className="kcs-news-said" data-focus-ring="none"><Icon name={a.state === "declined" || (a.kind === "approval" && !a.by) ? "x" : "check"} size={14} sw={2} />{what()}</span>;
  }
  const choices = a.kind === "email_access" ? [{ id: "allow", label: "Allow" }, { id: "decline", label: "Decline" }] : a.choices;
  const asks = a.kind === "approval" && a.question && a.question !== n.title && a.question !== n.body ? a.question : null;
  return (
    <div className="kcs-news-ask" role="group" aria-label={asks ?? n.title}>
      {asks && <p>{asks}</p>}
      {choices.map((c) => <Button key={c.id} size="sm" variant={a.kind === "email_access" && c.id === "decline" ? "ghost" : "secondary"} loading={busy === c.id} disabled={!!busy && busy !== c.id} onClick={() => void send(c.id)}>{c.label}</Button>)}
    </div>
  );
}
