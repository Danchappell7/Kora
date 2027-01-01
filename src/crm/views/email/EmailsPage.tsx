/* ============================================================
   KANBO CRM — Emails: every conversation the team has with people in
   the CRM, the outbox, and templates. J and K (or the arrows, in the
   list) move, Enter goes into the email, R replies, A replies to all, F
   forwards. The list is one stop for Tab.
   ============================================================ */
import { useEffect, useMemo, useRef, useState } from "react";
import type { Id, Interaction } from "../../../../supabase/functions/_shared/crm/types";
import type { CrmRoute } from "../../contracts";
import { CrmError } from "../../data/backend";
import { useCrm, useRecordNames, useSide } from "../../data/store";
import { CrmPage, MemberPicker, RecordPicker, Skeleton } from "../../kit";
import { crmPath, go } from "../../router";
import { useOverlays } from "../../shell/overlays";
import { useMediaQuery } from "../../../hooks/useMediaQuery";
import { ONE_PANE } from "../../../lib/breakpoints";
import { dayGroup } from "../../../lib/mail/mailFrame";
import { ConversationRow, useConversations } from "./ConversationList";
import { useDrafts, usePutAway } from "./drafts";
import { conversations, shareFor, type Conversation } from "./lib";
import { Outbox, useOutbox } from "./Outbox";
import { ConnectMailbox, NeedMailbox } from "./connect";
import { myMailboxes, Notice, SetupNotice, SyncStatus } from "./parts";
import { Templates } from "./Templates";
import { ThreadView } from "./ThreadView";
import { Button, EmptyState, Icon, IconButton, Kbd, Popover, Segmented, Tabs } from "./ui";
import "./email.css";

export interface EmailsPageProps { route: Extract<CrmRoute, { page: "emails" }> }
export function EmailsPage({ route }: EmailsPageProps): JSX.Element {
  const crm = useCrm();
  const overlays = useOverlays();
  const tab = route.tab ?? "all";
  const outbox = useOutbox({ mine: true, limit: 300 });
  const away = usePutAway();
  const failed = (outbox.data ?? []).filter((o) => o.status === "failed" && !away.has(o.id)).length, waiting = (outbox.data ?? []).filter((o) => o.status === "queued").length;
  const drafts = useDrafts(`${crm.workspaceId}:${crm.me.id}`).length;
  return (
    <CrmPage title="Emails" icon={<Icon name="mail" size={16} sw={1.75} />} fill={tab === "all"}
      actions={<Button variant="primary" size="sm" icon="pen" onClick={() => overlays.compose()}>Write</Button>}
      toolbar={<Tabs size="sm" mode="nav" label="Emails" value={tab} onChange={(id) => go({ page: "emails", tab: id as "all" | "outbox" | "templates" })} items={[
        { id: "all", label: "Conversations", href: crmPath({ page: "emails" }) },
        { id: "outbox", label: "Outbox", count: failed || waiting || drafts || undefined, tone: failed ? "signal" : undefined, href: crmPath({ page: "emails", tab: "outbox" }) },
        { id: "templates", label: "Templates", href: crmPath({ page: "emails", tab: "templates" }) },
      ]} />}>
      {tab === "outbox" ? <Outbox /> : tab === "templates" ? <Templates /> : <Conversations asked={route.open} />}
    </CrmPage>
  );
}
export default EmailsPage;

const NOT_NOW = "kanbo-crm-mailbox-later";
const TYPING = 'input, textarea, select, [contenteditable="true"], [role="dialog"], [role="menu"], [role="listbox"]';
type Whose = "all" | "mine";
interface Narrow { record?: Id; member?: Id; way?: "in" | "out"; days?: number }
const WHEN = [{ days: 7, label: "Last 7 days" }, { days: 30, label: "Last 30 days" }, { days: 90, label: "Last 90 days" }, { days: 365, label: "Last year" }];
const NONE: Id[] = [];

/** Email further back than what's loaded, found by its subject or by who it's with. */
function useFound(q: string, on: boolean) {
  const crm = useCrm();
  const [got, setGot] = useState<{ q: string; rows: Interaction[]; busy: boolean; failed: boolean }>({ q: "", rows: [], busy: false, failed: false });
  const text = on && q.trim().length > 1 ? q.trim() : "";
  useEffect(() => {
    if (!text) { setGot((g) => (g.q || g.busy ? { q: "", rows: [], busy: false, failed: false } : g)); return; }
    let live = true;
    const b = crm.backend;
    setGot((g) => ({ ...g, busy: true, failed: false }));
    const t = window.setTimeout(() => {
      const bySubject = b.searchActivity(text, { what: ["email"], limit: 20 }).then((hits) => Promise.all(hits.map((h) => b.interaction(h.id).catch(() => null))));
      const byPerson = b.search(text, { limit: 6 }).then((rs) => (rs.length ? b.interactions({ recordIds: rs.map((r) => r.id), kinds: ["email"], limit: 100 }) : []));
      void Promise.allSettled([bySubject, byPerson]).then((r) => {
        if (!live) return;
        const rows = r.flatMap((x) => (x.status === "fulfilled" ? x.value : [])).filter((i): i is Interaction => !!i);
        setGot({ q: text, rows, busy: false, failed: r.every((x) => x.status === "rejected") });
      });
    }, 250);
    return () => { live = false; window.clearTimeout(t); };
  }, [text, crm.backend]);
  return got;
}

function Conversations({ asked }: { asked?: Id }) {
  const crm = useCrm();
  const overlays = useOverlays();
  const phone = useMediaQuery(ONE_PANE); // (a tablet held upright too: beside the sidebar there's room for the list, or for an email)
  const [whose, setWhose] = useState<Whose>("all");
  const [narrow, setNarrow] = useState<Narrow>({});
  const [q, setQ] = useState("");
  const ids = useMemo(() => (narrow.record ? [narrow.record] : undefined), [narrow.record]);
  const further = useRef(false);
  const found = useFound(q, further.current);
  const { list, state, error, retry, hasMore, loadMore, moreState, moreError, pages } = useConversations(ids, false, narrow.record ? undefined : found.rows);
  further.current ||= hasMore; // (it stays on once there was more, so what a search found doesn't go as older pages come in)
  // which one is open: chosen here (key), or named in the address (id: a notification, a link)
  const [at, setAt] = useState<{ key?: string; id?: Id }>(() => (asked ? { id: asked } : {}));
  const written = useRef<Id | undefined>(asked);
  // where the keyboard goes once what was chosen is on the page: its row in the list, or the email itself
  const next = useRef<{ row: string } | "email" | null>(null), last = useRef("");
  const stepped = useRef(false); // on a phone: the email that's open is a step on from the list
  useEffect(() => { if (asked !== written.current) { written.current = asked; setAt(asked ? { id: asked } : {}); if (!asked) { stepped.current = false; if (phone) next.current = { row: last.current }; } } }, [asked, phone]);
  const [skipConnect, setSkipConnect] = useState(() => { try { return localStorage.getItem(NOT_NOW) === "1"; } catch { return false; } });
  const search = useRef<HTMLInputElement>(null), pane = useRef<HTMLDivElement>(null), rows = useRef<HTMLDivElement>(null);
  const boxes = myMailboxes(crm);
  const recordName = (id: string) => crm.peek(id)?.name ?? "";
  const narrowed = Object.values(narrow).some(Boolean), choosing = !!q.trim() || whose === "mine" || narrowed;
  const shown = useMemo(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean), back = new Set(found.q === q.trim() ? found.rows.map((i) => i.id) : []);
    const since = narrow.days ? Date.now() - narrow.days * 86_400_000 : 0;
    return list.filter((c) => (whose === "all" || c.items.some((i) => i.userId === crm.me.id))
      && (!narrow.member || c.items.some((i) => i.userId === narrow.member))
      && (!narrow.way || c.latest.direction === narrow.way)
      && (!since || Date.parse(c.at) >= since)
      && (!words.length || c.items.some((i) => back.has(i.id)) || words.every((w) => `${c.latest.title ?? ""} ${c.participants.map((p) => `${p.name} ${p.email}`).join(" ")} ${c.recordIds.map(recordName).join(" ")}`.toLowerCase().includes(w))));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list, whose, q, narrow, found, crm]);
  // a filter that leaves little on the page looks further back by itself, for a while
  useEffect(() => { if (choosing && hasMore && moreState === "idle" && shown.length < 15 && pages < 10) void loadMore(); }, [choosing, hasMore, moreState, shown.length, pages, loadMore]);

  const inList = at.id ? list.find((c) => c.items.some((i) => i.id === at.id)) : undefined;
  const alone = useSide<Interaction | null>(at.id && !inList && state === "ready" ? `email-asked:${at.id}` : "email-asked:none", async (b) => {
    if (!at.id) return null;
    try { return await b.interaction(at.id); } catch (e) { if (e instanceof CrmError && e.code === "CRM_NOT_FOUND") return null; throw e; }
  });
  const lone: Conversation | undefined = at.id && !inList && alone.data?.id === at.id && alone.data.kind === "email" ? conversations([alone.data])[0] : undefined;
  const missing = !!at.id && !inList && !lone && state === "ready" && alone.state !== "loading";
  // on a wide screen the newest one they can read is open from the start; on a phone the list comes first
  const readable = (c: Conversation) => shareFor(c.latest, crm.me.id, crm.mailboxes) === "full";
  const open: Conversation | undefined = inList ?? lone ?? (at.id ? undefined : shown.find((c) => c.key === at.key) ?? (phone || at.key === "" ? undefined : shown.find(readable)));
  // the address named one they were let into, and the newest in its conversation isn't theirs to read: the one it named
  const named = at.id ? open?.items.find((i) => i.id === at.id) : undefined;
  const one = open && named && !readable(open) && shareFor(named, crm.me.id, crm.mailboxes) === "full" ? named : open?.latest;
  const index = open ? shown.findIndex((c) => c.key === open.key) : -1;
  if (open) last.current = open.key;
  const rowButtons = () => [...(rows.current?.querySelectorAll<HTMLElement>(".kce-row-main") ?? [])];
  useEffect(() => {
    const to = next.current;
    if (to && to !== "email" && !rows.current) return; // (the list is on its way back)
    next.current = null;
    const el = !to ? null : to === "email" ? pane.current?.querySelector<HTMLElement>(".kce-thread-title h2") : rowButtons()[shown.findIndex((c) => c.key === to.row)];
    el?.focus({ preventScroll: true }); (el?.closest(".kce-row") ?? el)?.scrollIntoView?.({ block: "nearest" });
  });
  const show = (c: Conversation | undefined, into = false) => {
    if (!c) return;
    setAt({ key: c.key }); next.current = into || phone ? "email" : { row: c.key };
    // (from one email to the next is still one step from the list)
    if (phone) { written.current = c.latest.id; if (!open) stepped.current = true; go({ page: "emails", open: c.latest.id }, { replace: !!open }); }
  };
  /** One up or down: from the row the keyboard is on, else from the open one. In an email, on to the next email. */
  const move = (by: 1 | -1) => {
    const all = rowButtons(), on = all.findIndex((b) => b.closest(".kce-row")!.contains(document.activeElement)), to = Math.max(0, Math.min(shown.length - 1, (on < 0 ? index : on) + by));
    if (phone && !open) { all[to]?.focus(); return; } // the list is all there is: they choose which one takes its place
    show(shown[to], !!pane.current?.contains(document.activeElement));
  };
  const toList = () => {
    if (stepped.current) { stepped.current = false; window.history.back(); return; } // it was opened from the list, which is a step back
    next.current = { row: last.current }; setAt({ key: "" }); written.current = undefined; go({ page: "emails" }, { replace: true });
  };
  // the address follows, so it can be copied, and a reload comes back here
  const openId = at.key && !phone ? open?.latest.id : undefined;
  useEffect(() => {
    if (!openId || openId === written.current) return;
    const t = window.setTimeout(() => { written.current = openId; go({ page: "emails", open: openId }, { replace: true }); }, 350);
    return () => window.clearTimeout(t);
  }, [openId]);
  // heard before the CRM's own keys, wherever the focus is: here R answers this email, not "new record"
  const goUntil = useRef(0); // G then a letter is the CRM's way to another page
  const press = (e: KeyboardEvent, what: string) => { const b = pane.current?.querySelector<HTMLButtonElement>(what); if (b) { e.preventDefault(); b.click(); } };
  const onKeyDown = (e: KeyboardEvent) => {
    const t = e.target instanceof HTMLElement ? e.target : document.body;
    if (e.defaultPrevented || e.isComposing || e.metaKey || e.ctrlKey || e.altKey || t.closest(TYPING) || document.querySelector('[aria-modal="true"]')) return;
    const k = e.key.toLowerCase();
    if (k === "g") { goUntil.current = Date.now() + 1200; return; }
    if (goUntil.current > Date.now()) { goUntil.current = 0; return; }
    if (k === "j" || (k === "arrowdown" && rows.current?.contains(t))) { e.preventDefault(); move(1); }
    else if (k === "k" || (k === "arrowup" && rows.current?.contains(t))) { e.preventDefault(); move(-1); }
    else if (k === "r") { e.preventDefault(); press(e, "[data-reply]"); }
    else if (k === "a") press(e, "[data-reply-all]");
    else if (k === "f") press(e, "[data-forward]");
    else if (k === "escape" && phone && open) { e.preventDefault(); toList(); }
  };
  const keys = useRef(onKeyDown); keys.current = onKeyDown;
  useEffect(() => { const on = (e: KeyboardEvent) => keys.current(e); window.addEventListener("keydown", on, true); return () => window.removeEventListener("keydown", on, true); }, []);
  // the open one left the list for good (deleted, or no longer theirs to see)
  useEffect(() => { if (at.key && !list.some((c) => c.key === at.key) && state === "ready" && moreState !== "busy") setAt({}); }, [at.key, list, state, moreState]);

  if (!boxes.length && !list.length && state !== "loading" && !at.id && !choosing) return <div className="kce-first"><ConnectMailbox /></div>;
  const teammates = new Set(list.map((c) => c.latest.userId)).size > 1 || crm.mailboxes.some((m) => m.userId !== crm.me.id);
  const reading = !!open || missing;
  let group = "";
  return (
    <div className="kce-mail" data-reading={(phone && reading) || undefined}>
      {(!phone || !reading) && (
        <div className="kce-list">
          <div className="kce-bar">
            <input ref={search} className="kfield" data-variant="search" type="search" placeholder="Search emails" aria-label="Search conversations" value={q} onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Escape" && q) { e.preventDefault(); e.stopPropagation(); setQ(""); } else if (e.key === "ArrowDown") { e.preventDefault(); rows.current?.querySelector<HTMLElement>(".kce-row-main")?.focus(); } }} />
            <NarrowMenu value={narrow} onChange={(n) => { setNarrow(n); if (n.member) setWhose("all"); }} teammates={teammates} />
            {teammates && <Segmented<Whose> ariaLabel="Whose email" value={whose} onChange={(w) => { setWhose(w); if (w === "mine") setNarrow((n) => ({ ...n, member: undefined })); }} options={[{ value: "all", label: "Team" }, { value: "mine", label: "Mine" }]} />}
          </div>
          {narrowed && <NarrowChips value={narrow} onChange={setNarrow} />}
          {!crm.functions && <SetupNotice />}
          <SyncStatus />
          {!boxes.length && !skipConnect && crm.functions && <NeedMailbox onLater={() => { setSkipConnect(true); try { localStorage.setItem(NOT_NOW, "1"); } catch { /* private mode */ } }}>Your own mailbox isn't here yet.</NeedMailbox>}
          <div ref={rows} className="kce-rows" role="group" aria-label="Conversations" aria-busy={found.busy || undefined}>
            {state === "loading" && !list.length ? <Skeleton rows={8} label="Loading conversations" />
              : state === "error" && !list.length ? <Notice tone="error" action={<Button size="sm" onClick={retry}>Try again</Button>}>{error}</Notice>
                : !shown.length ? (choosing
                  ? found.busy || moreState === "busy" ? <Skeleton rows={4} label="Looking further back" />
                    : <EmptyState size="sm" title="No conversations match" body={found.failed ? "Kanbo couldn't look further back just now. Check your connection and try again." : hasMore ? "Kanbo looked through the most recent ones. Load older email to look further back." : "Try fewer words, or take a filter off."} action={<Button size="sm" onClick={() => { setQ(""); setWhose("all"); setNarrow({}); }}>Show everything</Button>} />
                  : <EmptyState size="sm" art="inbox" title="No conversations yet" body={`Email with anyone in your CRM shows here, with the record it belongs to.${crm.settings.recordCreation === "none" ? "" : " People you've written to are added by themselves."}`} action={<Button icon="pen" onClick={() => overlays.compose()}>Write the first one</Button>} />)
                  : shown.map((c) => {
                    const g = dayGroup(Date.parse(c.at)), head = g !== group; group = g;
                    return <div key={c.key}>{head && <h3 className="kce-day">{g}</h3>}<ConversationRow c={c} under={g} within={narrow.record} open={c.key === open?.key} stop={phone || c.key === (index < 0 ? shown[0] : open!).key} onOpen={(keys) => show(c, keys)} /></div>;
                  })}
            {found.busy && shown.length > 0 && <p className="kce-quiet kce-more" role="status">Looking further back…</p>}
            {hasMore && shown.length + list.length > 0 && <div className="kce-more"><Button size="sm" loading={moreState === "busy"} onClick={() => void loadMore()}>Load older email</Button>{moreState === "error" && <p className="kce-field-error" role="alert">{moreError}</p>}</div>}
          </div>
        </div>
      )}
      {(!phone || reading) && (
        <div ref={pane} className="kce-pane">
          {open ? <ThreadView key={open.key} interaction={one!} siblings={open.items} onBack={phone ? toList : undefined} />
            : missing ? <div className="kce-pick"><p>{alone.state === "error" ? alone.error : "That email isn't here any more."}</p>{alone.state === "error" && <Button size="sm" variant="primary" onClick={alone.reload}>Try again</Button>}<Button size="sm" onClick={toList}>Back to your conversations</Button></div>
              : at.id ? <div className="kce-thread"><Skeleton rows={4} label="Opening the email" /></div>
                : <div className="kce-pick"><p>Choose a conversation</p><p className="kce-quiet"><Kbd>J</Kbd> <Kbd>K</Kbd> move · <Kbd>R</Kbd> reply · <Kbd>F</Kbd> forward · <Kbd>C</Kbd> write</p></div>}
        </div>
      )}
    </div>
  );
}

/* ---------------- narrowing the list ---------------- */
function NarrowMenu({ value, onChange, teammates }: { value: Narrow; onChange(n: Narrow): void; teammates: boolean }) {
  const crm = useCrm();
  const anchor = useRef<HTMLButtonElement>(null), rec = useRef<HTMLButtonElement>(null), who = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState<"record" | "member" | null>(null);
  const objects = useMemo(() => crm.objects.filter((o) => o.enabled && crm.level({ objectId: o.id }) > 0).map((o) => o.id), [crm]);
  const names = useRecordNames(value.record ? [value.record] : NONE);
  const n = Object.values(value).filter(Boolean).length;
  return (
    <>
      <IconButton ref={anchor} size="sm" icon="filter" label={n ? `Filter conversations, ${n} on` : "Filter conversations"} badge={n || undefined} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)} />
      <Popover open={open} anchorRef={anchor} onClose={() => { if (!pick) setOpen(false); }} align="end" role="dialog" label="Filter conversations" minWidth={280} style={{ width: "min(300px, calc(100vw - 16px))" }}>
        <div className="kce-narrow">
          <div><span>With</span><button ref={rec} type="button" className="kfield" data-size="sm" aria-haspopup="dialog" aria-expanded={pick === "record"} aria-label={`With: ${(value.record && names.get(value.record)?.name) || "anyone"}`} onClick={() => setPick("record")}>{(value.record && names.get(value.record)?.name) || "Anyone"}</button></div>
          {teammates && <div><span>In the mailbox of</span><button ref={who} type="button" className="kfield" data-size="sm" aria-haspopup="dialog" aria-expanded={pick === "member"} aria-label={`In the mailbox of: ${value.member ? crm.member(value.member)?.name : "anyone"}`} onClick={() => setPick("member")}>{value.member ? crm.member(value.member)?.name ?? "Someone who left" : "Anyone"}</button></div>}
          <label><span>Last email</span><select className="kfield" data-size="sm" value={value.way ?? ""} onChange={(e) => onChange({ ...value, way: (e.target.value || undefined) as Narrow["way"] })}><option value="">Either way</option><option value="in">From them</option><option value="out">From us</option></select></label>
          <label><span>When</span><select className="kfield" data-size="sm" value={value.days ?? ""} onChange={(e) => onChange({ ...value, days: Number(e.target.value) || undefined })}><option value="">Any time</option>{WHEN.map((w) => <option key={w.days} value={w.days}>{w.label}</option>)}</select></label>
          {n > 0 && <Button size="sm" variant="ghost" onClick={() => onChange({})}>Take them all off</Button>}
        </div>
        <RecordPicker objectIds={objects} value={value.record ? [value.record] : NONE} anchorRef={rec} open={pick === "record"} onClose={() => setPick(null)} onChange={(ids) => { onChange({ ...value, record: ids[ids.length - 1] }); setPick(null); }} />
        <MemberPicker value={value.member ? [value.member] : NONE} anchorRef={who} open={pick === "member"} onClose={() => setPick(null)} onChange={(ids) => { onChange({ ...value, member: ids[0] }); setPick(null); }} />
      </Popover>
    </>
  );
}
function NarrowChips({ value, onChange }: { value: Narrow; onChange(n: Narrow): void }) {
  const crm = useCrm();
  const names = useRecordNames(value.record ? [value.record] : NONE);
  const chips: { key: keyof Narrow; text: string }[] = [
    ...(value.record ? [{ key: "record" as const, text: `With ${names.get(value.record)?.name ?? "a record"}` }] : []),
    ...(value.member ? [{ key: "member" as const, text: `${crm.member(value.member)?.name ?? "Someone"}'s mailbox` }] : []),
    ...(value.way ? [{ key: "way" as const, text: value.way === "in" ? "Last email from them" : "Last email from us" }] : []),
    ...(value.days ? [{ key: "days" as const, text: WHEN.find((w) => w.days === value.days)?.label ?? "" }] : []),
  ];
  return <div className="kce-chips">{chips.map((c) => <button key={c.key} type="button" className="kce-offer" aria-label={`Take off: ${c.text}`} onClick={() => onChange({ ...value, [c.key]: undefined })}>{c.text}<Icon name="x" size={10} sw={2} /></button>)}</div>;
}
