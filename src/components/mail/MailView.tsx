/* ============================================================
   KANBO — Mail (0061): your mailboxes inside Kanbo.
   Left: the account and its views (Important, News, Notifications,
   your own views like "Investor updates", All, Starred, Sent, Drafts,
   Spam, Bin). Middle: threads, newest first, with search. Right: the
   open thread, its attachments and a reply box. C composes.
   Keys (never while typing, never after the app's G): J/K move,
   Enter opens, E archive, # bin, ! spam, U unread, S star, R reply,
   A reply all, C compose, / search, Esc closes the thread.
   Nothing is stored by Kanbo: every list and thread is read live.
   ============================================================ */
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Button, Icon } from "../primitives";
import { useToast } from "../Toast";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { ONE_PANE, PHONE } from "../../lib/breakpoints";
import { gmailLink, mailApi, MailError, type MailAccount, type MailAttachment, type MailDraft, type MailMessage, type MailOp, type MailPage, type MailThreadRow } from "../../lib/mail/mailApi";
import {
  dayGroup, emailSrcDoc, foldsQuotes, formatSize, fullName, hasRemoteContent, initial, listTime, loadSplits, otherPerson, replyTargets, saveSplits, shortName, type MailSplit,
} from "../../lib/mail/mailFrame";
import "./mail.css";

export interface MailViewProps {
  /** start connecting a mailbox (the app sends the browser to Google) */
  onConnect: (hint?: string) => void;
  /** addresses whose calendar is already in Kanbo */
  calendarEmails?: string[];
  /** add this address's calendar (Google, straight to that account) */
  onAddCalendar?: (email: string) => void;
  /** make a Kanbo task from a thread */
  onMakeTask?: (title: string, notes: string) => void;
  /** open the CRM with this person ready to add (left out where there's no CRM, or they may not add people to it) */
  onAddToCrm?: (who: { name: string; email: string }) => void;
  dark?: boolean;
}

const BUILT_IN: { id: string; label: string; icon: "inbox" | "bell" | "sparkles" | "star" | "send" | "notes" | "alert" | "trash" | "layers"; count?: boolean }[] = [
  { id: "important", label: "Important", icon: "inbox", count: true },
  { id: "news", label: "News", icon: "sparkles", count: true },
  { id: "notifications", label: "Notifications", icon: "bell", count: true },
];
const MORE: typeof BUILT_IN = [
  { id: "all", label: "All", icon: "layers", count: true },
  { id: "starred", label: "Starred", icon: "star" },
  { id: "sent", label: "Sent", icon: "send" },
  { id: "drafts", label: "Drafts", icon: "notes", count: true },
  { id: "spam", label: "Spam", icon: "alert" },
  { id: "bin", label: "Bin", icon: "trash" },
];
const ACCOUNT_KEY = "kanbo-mail-account";
const EMPTY_DRAFT: MailDraft = { to: "", cc: "", bcc: "", subject: "", text: "" };

/** Does this thread still belong in the view after `op`? */
function staysAfter(op: MailOp, view: string): boolean {
  if (op === "read" || op === "unread" || op === "star") return true;
  if (op === "unstar") return view !== "starred";
  if (op === "trash") return false;
  if (op === "untrash") return view !== "bin";
  if (op === "spam") return false;
  if (op === "notspam") return view !== "spam";
  if (op === "archive") return !["important", "news", "notifications", "all"].includes(view);
  return true;
}

/** The list: every email Gmail has listed, in its order (dates won't do: one you've answered keeps its place), and the row that
 *  came for each (null: it has left the view since; none: Google wouldn't give it just then). `at`: the email the keys were left on. */
type Listed = { ids: string[]; rows: Map<string, MailThreadRow | null>; at: string };
const NONE: Listed = { ids: [], rows: new Map(), at: "" };
const rowsOf = (l: Listed) => l.ids.flatMap((id) => l.rows.get(id) ?? []);
/** Which row the keys are on: the email they were left on, or the next one down once that has gone. */
const keysOn = (l: Listed) => l.ids.slice(0, Math.max(0, l.ids.indexOf(l.at))).filter((id) => l.rows.get(id)).length;

/** A page that came, or just the emails asked for. One that has been in the list isn't put back: it may have been archived since. */
function takeIn(l: Listed, r: MailPage, asked: string[] = []): Listed {
  const ids = r.ids ?? r.threads.map((t) => t.id), on = rowsOf(l)[keysOn(l)]?.id;
  const next = {
    // (one asked for that isn't there any more goes)
    ids: [...l.ids.filter((id) => !asked.includes(id) || ids.includes(id)), ...ids.filter((id) => !l.ids.includes(id))],
    rows: new Map([...r.threads.map((t) => [t.id, t] as const), ...l.rows]), at: l.at,
  };
  // the keys stay on the email they're on, though another may have come in just above it
  return on && rowsOf(next)[keysOn(next)]?.id !== on ? { ...next, at: on } : next;
}

/** A soft colour per sender, the same every time (hue from their address). */
function avatarStyle(email?: string): React.CSSProperties {
  let h = 0;
  for (const ch of (email ?? "").toLowerCase()) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return { "--kmail-av-h": String(h) } as React.CSSProperties;
}

const typing = (t: EventTarget | null) => {
  const el = t instanceof HTMLElement ? t : null;
  return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
};

export function MailView({ onConnect, calendarEmails = [], onAddCalendar, onMakeTask, onAddToCrm, dark = false }: MailViewProps) {
  const toast = useToast();
  const narrow = useMediaQuery(PHONE);
  /** no room beside the sidebar for three panes: your views and the list, then the email over both, as on a phone */
  const one = useMediaQuery(ONE_PANE) || narrow;
  const [accounts, setAccounts] = useState<MailAccount[] | null>(null);
  const [accountsError, setAccountsError] = useState<MailError | null>(null);
  const [accountId, setAccountId] = useState<string>(() => { try { return localStorage.getItem(ACCOUNT_KEY) || ""; } catch { return ""; } });
  const [view, setView] = useState("important");
  const [splits, setSplits] = useState<MailSplit[]>([]);
  const [searchDraft, setSearchDraft] = useState("");
  const [q, setQ] = useState("");
  const [listed, setListed] = useState<Listed | null>(null);
  const [nextPage, setNextPage] = useState<string | null>(null);
  const [listError, setListError] = useState("");
  const [signedOut, setSignedOut] = useState(false); // it's Google that wants signing in to: trying again won't help
  /** an empty list means an empty view (an older mail function can't promise that) */
  const [sure, setSure] = useState(true);
  const [busy, setBusy] = useState<"" | "more" | "again">("");
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [openId, setOpenId] = useState<string | null>(null);
  const [messages, setMessages] = useState<MailMessage[] | null>(null);
  const [threadError, setThreadError] = useState("");
  const [compose, setCompose] = useState<MailDraft | null>(null);
  const [reply, setReply] = useState<MailDraft | null>(null);
  const [newSplit, setNewSplit] = useState<{ name: string; query: string } | null>(null);
  /** J/K moved the cursor: show it (a mouse click hides it again) */
  const [kbdNav, setKbdNav] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const threadRef = useRef<HTMLDivElement>(null);
  const replyRef = useRef<HTMLTextAreaElement>(null);
  const listReq = useRef(0), threadReq = useRef(0);
  const lastG = useRef(0);

  const account = accounts?.find((a) => a.id === accountId) ?? accounts?.[0] ?? null;
  const me = account?.accountEmail ?? "";
  const apiView = view.startsWith("split:") ? `q:${splits.find((s) => `split:${s.id}` === view)?.query ?? ""}` : view;
  const viewLabel = [...BUILT_IN, ...MORE].find((v) => v.id === view)?.label ?? splits.find((s) => `split:${s.id}` === view)?.name ?? "Mail";
  const lead = onAddToCrm && messages ? otherPerson(messages, (accounts ?? []).map((a) => a.accountEmail)) : null;

  /* ---------- accounts ---------- */
  const loadAccounts = useCallback(() => {
    setAccountsError(null);
    mailApi.accounts().then(setAccounts, (e) => { setAccounts([]); setAccountsError(e instanceof MailError ? e : new MailError("Couldn't load your mailboxes.")); });
  }, []);
  useEffect(loadAccounts, [loadAccounts]);
  useEffect(() => {
    if (!account) return;
    if (account.id !== accountId) setAccountId(account.id);
    try { localStorage.setItem(ACCOUNT_KEY, account.id); } catch { /* fine */ }
    setSplits(loadSplits(account.id)); setCounts({});
  }, [account?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ---------- the list ---------- */
  const threads = useMemo(() => listed && rowsOf(listed), [listed]), cursor = listed ? keysOn(listed) : 0;
  const missing = listed?.ids.filter((id) => !listed.rows.has(id)) ?? [];
  const setRow = (id: string, t: MailThreadRow | null) => setListed((l) => l && { ...l, rows: new Map(l.rows).set(id, t) });
  const keysTo = (at: string) => setListed((l) => l && { ...l, at });
  const loadList = useCallback(() => {
    if (!account) return;
    const req = ++listReq.current;
    setListError(""); setSignedOut(false);
    setListed(null); setNextPage(null); setBusy("");
    mailApi.threads(account.id, apiView, q).then((r) => {
      if (req !== listReq.current) return;
      setListed(takeIn(NONE, r)); setNextPage(r.nextPage); setSure(!!r.ids);
    }, (e) => {
      if (req !== listReq.current) return;
      setListed(NONE); setListError(e instanceof Error ? e.message : "Couldn't load your mail.");
      setSignedOut(e instanceof MailError && e.reason === "reconnect");
    });
    // (a count Google wouldn't give keeps the number it had)
    mailApi.counts(account.id).then((c) => { if (req === listReq.current) setCounts((was) => ({ ...was, ...c })); }, () => { /* counts are a nicety */ });
  }, [account?.id, apiView, q]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(loadList, [loadList]);
  const reloadRef = useRef(loadList); // the view on screen now, for an Undo pressed after moving on
  reloadRef.current = loadList;

  /** Load more asks for the next page. Try again asks for just the emails that didn't come: they're then the only
   *  ones to use up what Google allows each minute, and new mail can't have pushed them off the page. */
  const loadRest = async (why: "more" | "again") => {
    if (!account || busy) return;
    const req = listReq.current, only = why === "again" ? missing.slice(0, 50) : undefined; // (as many as the function takes)
    setBusy(why);
    try {
      const r = await mailApi.threads(account.id, apiView, q, only ? undefined : nextPage ?? undefined, only);
      if (req !== listReq.current) return;
      setListed((l) => l && takeIn(l, r, r.ids && only)); // (an older function sends the first page instead: that says nothing about these)
      if (!only) setNextPage(r.nextPage);
      setSure((s) => s && !!r.ids);
    } catch (e) {
      if (req === listReq.current) toast.error(e instanceof Error ? e.message : "Couldn't load more.");
    } finally {
      if (req === listReq.current) setBusy("");
    }
  };

  /* ---------- a thread ---------- */
  const open = useCallback((id: string) => {
    if (!account) return;
    const req = ++threadReq.current;
    setOpenId(id); setMessages(null); setThreadError(""); setReply(null); keysTo(id);
    mailApi.thread(account.id, id).then((m) => { if (req === threadReq.current) setMessages(m); },
      (e) => { if (req === threadReq.current) setThreadError(e instanceof Error ? e.message : "Couldn't open that email."); });
    const row = threads?.find((t) => t.id === id);
    if (row?.unread) {
      setRow(id, { ...row, unread: false });
      // the counts beside the views follow straight away (Gmail's own catch up on the next load)
      setCounts((c) => {
        const next = { ...c };
        for (const k of new Set([view, ...(row.inInbox && view !== "all" ? ["all"] : [])])) if (next[k] > 0) next[k] -= 1;
        return next;
      });
      mailApi.modify(account.id, [id], "read").catch(() => { /* stays unread in Gmail; harmless */ });
    }
  }, [account?.id, threads]); // eslint-disable-line react-hooks/exhaustive-deps

  // a thread opens on its newest message (the earlier ones fold above it); again once
  // the newest message's frame has measured itself, in case anything above it grew
  useEffect(() => {
    const box = threadRef.current;
    if (!box || !messages) return;
    const toNewest = () => {
      const cards = box.querySelectorAll<HTMLElement>(".kmail-msg");
      const last = cards[cards.length - 1];
      box.scrollTop = cards.length > 1 && last ? Math.max(0, last.offsetTop - 12) : 0;
    };
    toNewest();
    const t = window.setTimeout(toNewest, 450);
    return () => window.clearTimeout(t);
  }, [messages]);

  /* ---------- changing threads ---------- */
  const DONE: Partial<Record<MailOp, string>> = { archive: "Archived", trash: "Moved to Bin", spam: "Marked as spam", unread: "Marked unread", notspam: "Not spam", untrash: "Restored", inbox: "Moved to Inbox" };
  const UNDO: Partial<Record<MailOp, MailOp>> = { archive: "inbox", trash: "untrash", spam: "notspam" };
  const act = useCallback((op: MailOp, id = openId ?? threads?.[cursor]?.id) => {
    if (!account || !id || !threads) return;
    const stays = staysAfter(op, view);
    const idx = threads.findIndex((t) => t.id === id), t = threads[idx], req = listReq.current;
    if (t) setRow(id, stays ? { ...t, unread: op === "unread" ? true : op === "read" ? false : t.unread, starred: op === "star" ? true : op === "unstar" ? false : t.starred } : null);
    if (!stays && openId === id) {
      // on to the next thread, like a mail app
      const next = threads[idx + 1] ?? threads[idx - 1];
      if (next && !one) open(next.id); else { setOpenId(null); setMessages(null); }
    }
    if (op === "unread" && openId === id) { setOpenId(null); setMessages(null); }
    mailApi.modify(account.id, [id], op).then(() => {
      const msg = DONE[op], undo = UNDO[op];
      if (msg && undo) toast.action(msg, "Undo", () => { mailApi.modify(account.id, [id], undo).then(() => reloadRef.current(), () => toast.error("Couldn't undo that.")); });
      else if (msg) toast.success(msg);
    }, (e) => {
      if (t && req === listReq.current) setRow(id, t); // back in its place as it was, and under the keys unless they've moved on
      toast.error(e instanceof Error ? e.message : "Couldn't change that email.");
    });
  }, [account?.id, threads, openId, cursor, view, one, open]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ---------- writing ---------- */
  const startReply = useCallback((all: boolean) => {
    const last = messages?.[messages.length - 1];
    if (!last || !openId) return;
    const t = replyTargets(last, me, all);
    setReply({ ...EMPTY_DRAFT, to: t.to, cc: t.cc, subject: "", text: "", threadId: openId });
    window.setTimeout(() => replyRef.current?.focus(), 0);
  }, [messages, openId, me]);

  const send = async (d: MailDraft, done: () => void) => {
    if (!account) return;
    try {
      await mailApi.send(account.id, d);
      toast.success("Sent");
      done();
      if (d.threadId && openId === d.threadId) { mailApi.thread(account.id, d.threadId).then(setMessages, () => {}); }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't send that. Try again.");
    }
  };

  /* ---------- keys ---------- */
  const keysRef = useRef<(e: KeyboardEvent) => void>(() => {});
  keysRef.current = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return;
    if (typing(e.target) || compose || newSplit) return;
    if (document.querySelector('[aria-modal="true"], [data-kpop]')) return;
    if (e.key === "g") { lastG.current = Date.now(); return; }
    if (Date.now() - lastG.current < 900) { lastG.current = 0; return; } // the app's G then …
    const list = threads ?? [];
    const take = () => { e.preventDefault(); e.stopPropagation(); };
    const go = (i: number) => {
      take(); setKbdNav(true); const t = list[i]; if (t && openId) open(t.id); else if (t) keysTo(t.id);
      document.activeElement?.closest<HTMLElement>(".kmail-searching button")?.blur(); // (Enter is for the emails again)
    };
    switch (e.key) {
      case "j": case "ArrowDown": go(Math.min(list.length - 1, cursor + 1)); return;
      case "k": case "ArrowUp": go(Math.max(0, cursor - 1)); return;
      // (on the line above the list, Enter presses the button they've tabbed to: a click doesn't leave the focus on it)
      case "Enter": if (list[cursor] && !openId && !(e.target as Element).closest?.(".kmail-searching")) { take(); open(list[cursor].id); } return;
      case "Escape": if (openId) { take(); setOpenId(null); setMessages(null); } return;
      case "e": take(); act(view === "all" || view === "important" || view === "news" || view === "notifications" ? "archive" : "inbox"); return;
      case "#": take(); act(view === "bin" ? "untrash" : "trash"); return;
      case "!": take(); act(view === "spam" ? "notspam" : "spam"); return;
      case "u": take(); act("unread"); return;
      case "s": take(); { const t = list.find((x) => x.id === (openId ?? list[cursor]?.id)); act(t?.starred ? "unstar" : "star"); } return;
      case "r": if (openId) { take(); startReply(false); } return;
      case "a": if (openId) { take(); startReply(true); } return;
      case "c": take(); setCompose({ ...EMPTY_DRAFT }); return;
      case "/": take(); searchRef.current?.focus(); return;
    }
  };
  useEffect(() => {
    const h = (e: KeyboardEvent) => keysRef.current(e);
    window.addEventListener("keydown", h, true); // before the app's own C and /
    return () => window.removeEventListener("keydown", h, true);
  }, []);

  /* ---------- views ---------- */
  const pickView = (id: string) => { setView(id); setQ(""); setSearchDraft(""); setOpenId(null); setMessages(null); };
  const addSplit = (e: FormEvent) => {
    e.preventDefault();
    if (!account || !newSplit) return;
    const name = newSplit.name.trim().slice(0, 40), query = newSplit.query.trim().slice(0, 400);
    if (!name || !query) return;
    const s = { id: Math.random().toString(36).slice(2, 10), name, query };
    const next = [...splits, s];
    setSplits(next); saveSplits(account.id, next); setNewSplit(null); pickView(`split:${s.id}`);
  };
  const removeSplit = (id: string) => {
    if (!account) return;
    const next = splits.filter((s) => s.id !== id);
    setSplits(next); saveSplits(account.id, next);
    if (view === `split:${id}`) pickView("important");
  };

  const groups = useMemo(() => {
    const out: { key: string; label: string; rows: { t: MailThreadRow; i: number }[] }[] = [];
    (threads ?? []).forEach((t, i) => {
      const label = dayGroup(t.date);
      const g = out[out.length - 1];
      // (a day can come up twice: one you've answered today keeps its place among last week's)
      if (g && g.label === label) g.rows.push({ t, i }); else out.push({ key: label + out.filter((x) => x.label === label).length, label, rows: [{ t, i }] });
    });
    return out;
  }, [threads]);

  /* ---------- no mailbox yet ---------- */
  if (accounts === null) return <div className="kmail kmail-loading" role="status"><span className="kspin" aria-hidden="true" />Loading your mail…</div>;
  if (!account) {
    const off = accountsError?.reason === "not_deployed";
    return (
      <div className="kmail-empty">
        <span className="kmail-empty-ico"><Icon name="mail" size={28} sw={1.5} /></span>
        <h2>Your email, inside Kanbo</h2>
        <p>{off ? "Mail is almost ready: it switches on once Kanbo's mail update is installed." : "Connect Gmail to read, reply and turn emails into tasks without leaving Kanbo. You can add several accounts, and their calendars too."}</p>
        {accountsError && !off && <p className="kmail-err">{accountsError.message}</p>}
        {!off && <Button variant="primary" icon="mail" onClick={() => onConnect()}>Connect Gmail</Button>}
        <p className="kmail-fine">Outlook is next. Kanbo reads your mail from Google when you open it and never keeps a copy.</p>
      </div>
    );
  }

  const openRow = threads?.find((t) => t.id === openId) ?? null;
  const showList = !one || !openId;
  const showPane = !one || !!openId;
  const hasCalendar = calendarEmails.some((e) => e.toLowerCase() === me.toLowerCase());

  return (
    <div className="kmail" data-reading={(one && !!openId) || undefined}>
      {/* ---------- views ---------- */}
      {showList && (
        <nav className="kmail-rail" aria-label="Mail views">
          <label className="kmail-acct" data-multi={accounts.length > 1 || undefined} title={me}>
            <span className="kmail-acct-av" aria-hidden="true" style={avatarStyle(me)}>{me[0]?.toUpperCase()}</span>
            <span className="kmail-acct-mail">{me}</span>
            {accounts.length > 1 && <Icon name="chevronDown" size={14} className="kmail-acct-chev" />}
            {accounts.length > 1 && (
              <select aria-label="Mailbox" value={account.id} onChange={(e) => { setAccountId(e.target.value); pickView("important"); }}>
                {accounts.map((a) => <option key={a.id} value={a.id}>{a.accountEmail}</option>)}
              </select>
            )}
          </label>
          <div className={narrow ? "kmail-views kmail-views-row" : "kmail-views"}>
            {[...BUILT_IN, ...splits.map((s) => ({ id: `split:${s.id}`, label: s.name, icon: "layers" as const, split: s })), { id: "sep", label: "", icon: "layers" as const }, ...MORE].map((v) => v.id === "sep" ? (
              narrow ? null : <div key="sep" className="kmail-views-sep" role="separator" />
            ) : (
              <div key={v.id} className="kmail-view-wrap">
                <button type="button" className="kmail-view" data-active={view === v.id || undefined} aria-current={view === v.id ? "page" : undefined} onClick={() => pickView(v.id)}>
                  <span className="kmail-view-label">{v.label}</span>
                  {"count" in v && v.count && (counts[v.id] ?? 0) > 0 && <span className="kmail-view-count">{counts[v.id]}</span>}
                </button>
                {"split" in v && v.split && !narrow && (
                  <button type="button" className="kmail-view-x" aria-label={`Remove the ${v.label} view`} onClick={() => removeSplit(v.split.id)}><Icon name="x" size={12} /></button>
                )}
              </div>
            ))}
          </div>
          {newSplit ? (
            <form className="kmail-split-form" onSubmit={addSplit}>
              <input autoFocus aria-label="View name" placeholder="Name, e.g. Investor updates" value={newSplit.name} onChange={(e) => setNewSplit({ ...newSplit, name: e.target.value })} />
              <input aria-label="Gmail search for this view" placeholder='Search, e.g. from:@fund.vc OR subject:"investor update"' value={newSplit.query} onChange={(e) => setNewSplit({ ...newSplit, query: e.target.value })} />
              <div className="kmail-split-acts">
                <Button size="sm" variant="ghost" type="button" onClick={() => setNewSplit(null)}>Cancel</Button>
                <Button size="sm" variant="primary" type="submit" disabled={!newSplit.name.trim() || !newSplit.query.trim()}>Add view</Button>
              </div>
            </form>
          ) : !narrow && (
            <button type="button" className="kmail-addview" onClick={() => setNewSplit({ name: "", query: "" })}><Icon name="plus" size={14} />New view</button>
          )}
          {!narrow && (
            <div className="kmail-rail-foot">
              {!hasCalendar && onAddCalendar && (
                <button type="button" className="kmail-addview" onClick={() => onAddCalendar(me)}><Icon name="calendarPlus" size={14} />Add this calendar</button>
              )}
              <button type="button" className="kmail-addview" onClick={() => onConnect()}><Icon name="plus" size={14} />Add a mailbox</button>
            </div>
          )}
        </nav>
      )}

      {/* ---------- threads ---------- */}
      {showList && (
        <section className="kmail-list" aria-label={viewLabel}>
          <form className="kmail-search" role="search" onSubmit={(e) => { e.preventDefault(); setQ(searchDraft.trim()); setOpenId(null); }}>
            <Icon name="search" size={15} />
            <input ref={searchRef} type="search" placeholder={view === "important" || view === "all" ? "Search all mail" : `Search ${viewLabel}`} aria-label="Search mail"
              value={searchDraft} onChange={(e) => { setSearchDraft(e.target.value); if (!e.target.value) setQ(""); }}
              onKeyDown={(e) => { if (e.key === "Escape") { e.currentTarget.blur(); } }} />
          </form>
          {q && <div className="kmail-searching">Results for “{q}” <button type="button" onClick={() => { setQ(""); setSearchDraft(""); }}>Clear</button></div>}
          {missing.length > 0 && (
            <div className="kmail-searching" role="status">Some emails couldn't be loaded.{" "}
              <button type="button" disabled={busy === "more"} aria-busy={busy === "again" || undefined} onClick={(e) => { if (e.detail) e.currentTarget.blur(); void loadRest("again"); }}>{busy === "again" ? "Trying again…" : "Try again"}</button>
            </div>
          )}
          <div className="kmail-rows" role="list">
            {threads === null && Array.from({ length: 6 }, (_, i) => <div key={i} className="kmail-skel" aria-hidden="true" />)}
            {threads !== null && listError && (signedOut
              ? <div className="kmail-pad kmail-out" role="alert"><p>{listError}</p><Button size="sm" variant="primary" onClick={() => onConnect(me)}>Sign in again</Button></div>
              : <p className="kmail-err kmail-pad">{listError} <button type="button" className="kmail-link" onClick={loadList}>Try again</button></p>)}
            {threads !== null && !listError && threads.length === 0 && !missing.length && !nextPage && (
              <p className="kmail-none">{!sure ? <>No emails to show. <button type="button" className="kmail-link" onClick={loadList}>Try again</button></>
                : q ? "Nothing matches that search." : "Nothing here. Enjoy the quiet."}</p>
            )}
            {groups.map((g) => (
              <div key={g.key} role="presentation">
                <div className="kmail-day">{g.label}</div>
                {g.rows.map(({ t, i }) => (
                  <button key={t.id} type="button" role="listitem" className="kmail-row" data-unread={t.unread || undefined}
                    data-open={t.id === openId || undefined} data-cursor={(kbdNav && i === cursor) || undefined} onClick={() => { setKbdNav(false); open(t.id); }}>
                    <span className="kmail-av" aria-hidden="true" style={avatarStyle(t.participants[0]?.email)}>{initial(t.participants[0])}</span>
                    <span className="kmail-row-main">
                      <span className="kmail-row-top">
                        <span className="kmail-who">{t.participants.map(shortName).join(", ") || "(no one)"}{t.count > 1 && <span className="kmail-n">{t.count}</span>}</span>
                        <span className="kmail-meta">
                          {t.starred && <Icon name="star" size={12} aria-label="Starred" />}
                          {t.attachment && <Icon name="paperclip" size={12} aria-label="Attachment" />}
                          {t.unread && <span className="kmail-dot" aria-label="Unread" />}
                          <time>{listTime(t.date)}</time>
                        </span>
                      </span>
                      <span className="kmail-subj">{t.subject || "(no subject)"}</span>
                      <span className="kmail-snip">{t.snippet}</span>
                    </span>
                  </button>
                ))}
              </div>
            ))}
            {nextPage && <div className="kmail-more"><Button size="sm" variant="ghost" loading={busy === "more"} disabled={busy === "again"} onClick={() => void loadRest("more")}>Load more</Button></div>}
          </div>
        </section>
      )}

      {/* ---------- the open thread ---------- */}
      {showPane && (
        <section className="kmail-pane" aria-label={openRow?.subject || "Email"}>
          {!openId ? (
            <div className="kmail-pick">
              <Icon name="inbox" size={22} sw={1.5} />
              <p>Pick a thread to read it here.</p>
              <p className="kmail-keys">J / K to move · E archive · R reply · C compose · / search</p>
            </div>
          ) : (
            <>
              <header className="kmail-head">
                {one && <Button size="sm" variant="ghost" icon="arrowLeft" onClick={() => { setOpenId(null); setMessages(null); }}>Back</Button>}
                <h2 className="kmail-title">{messages?.[0]?.subject || openRow?.subject || "(no subject)"}</h2>
                <div className="kmail-acts">
                  {view === "bin" ? <Button size="sm" variant="ghost" icon="undo" onClick={() => act("untrash")}>Restore</Button>
                    : view === "spam" ? <Button size="sm" variant="ghost" icon="inbox" onClick={() => act("notspam")}>Not spam</Button>
                    : ["important", "news", "notifications", "all"].includes(view) || openRow?.inInbox
                      ? <Button size="sm" variant="ghost" icon="archive" aria-label="Archive" onClick={() => act("archive")} title="Archive (E)" />
                      : <Button size="sm" variant="ghost" icon="inbox" aria-label="Move to Inbox" title="Move to Inbox" onClick={() => act("inbox")} />}
                  {view !== "bin" && <Button size="sm" variant="ghost" icon="trash" aria-label="Delete" title="Delete (#)" onClick={() => act("trash")} />}
                  {view !== "spam" && view !== "bin" && <Button size="sm" variant="ghost" icon="alert" aria-label="Spam" title="Spam (!)" onClick={() => act("spam")} />}
                  <Button size="sm" variant="ghost" icon="star" aria-label={openRow?.starred ? "Unstar" : "Star"} aria-pressed={!!openRow?.starred} title="Star (S)" onClick={() => act(openRow?.starred ? "unstar" : "star")} />
                  <Button size="sm" variant="ghost" icon="mail" aria-label="Mark unread" title="Mark unread (U)" onClick={() => act("unread")} />
                  {(lead || onMakeTask) && messages?.length ? <span className="kmail-make">
                    {lead && onAddToCrm && <Button size="sm" variant="secondary" icon="briefcase" title={`Find ${fullName(lead)} in the CRM, or add them`} onClick={() => onAddToCrm(lead)}>Add to CRM</Button>}
                    {onMakeTask && <Button size="sm" variant="secondary" icon="tasks" onClick={() => {
                      const first = messages[0], last = messages[messages.length - 1];
                      onMakeTask(first.subject || "Email", `From ${fullName(last.from)}${last.from ? ` <${last.from.email}>` : ""}\n\n${(last.text || last.snippet).slice(0, 1500)}\n\nOpen in Gmail: ${gmailLink(me, openId)}`);
                    }}>Make a task</Button>}
                  </span> : null}
                </div>
              </header>
              <div className="kmail-thread" ref={threadRef}>
                {threadError && <p className="kmail-err">{threadError}</p>}
                {!messages && !threadError && <div className="kmail-skel kmail-skel-tall" aria-hidden="true" />}
                {messages?.map((m, i) => (
                  <MessageCard key={m.id} m={m} index={i} accountId={account.id} startOpen={i === messages.length - 1 || m.unread} dark={dark} />
                ))}
                {messages && (
                  reply ? (
                    <Composer draft={reply} onChange={setReply} onCancel={() => setReply(null)} onSend={(d) => send(d, () => setReply(null))} textRef={replyRef} inline me={me} />
                  ) : (
                    <div className="kmail-replybar">
                      <Button size="sm" icon="reply" onClick={() => startReply(false)} title="Reply (R)">Reply</Button>
                      {(messages[messages.length - 1]?.to.length ?? 0) + (messages[messages.length - 1]?.cc.length ?? 0) > 1 && <Button size="sm" variant="ghost" onClick={() => startReply(true)} title="Reply all (A)">Reply all</Button>}
                      <a className="kmail-link" href={gmailLink(me, openId)} target="_blank" rel="noreferrer">Open in Gmail</a>
                    </div>
                  )
                )}
              </div>
            </>
          )}
        </section>
      )}

      <button type="button" className="kmail-fab" aria-label="Compose (C)" title="Compose (C)" onClick={() => setCompose({ ...EMPTY_DRAFT })}><Icon name="pen" size={20} /></button>
      {compose && (
        <div className="kmail-compose" role="dialog" aria-label="New email">
          <div className="kmail-compose-head"><span>New email</span><span className="kmail-from">from {me}</span>
            <button type="button" className="kmail-x" aria-label="Close" onClick={() => setCompose(null)}><Icon name="x" size={14} /></button></div>
          <Composer draft={compose} onChange={setCompose} onCancel={() => setCompose(null)} onSend={(d) => send(d, () => setCompose(null))} me={me} />
        </div>
      )}
    </div>
  );
}

/* ---------- one message ---------- */
function MessageCard({ m, index, accountId, startOpen, dark }: { m: MailMessage; index: number; accountId: string; startOpen: boolean; dark: boolean }) {
  const [openState, setOpen] = useState(startOpen);
  const [images, setImages] = useState(false);
  const folds = useMemo(() => foldsQuotes(m, index), [m, index]);
  const [quotes, setQuotes] = useState(false);
  const [height, setHeight] = useState(120);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const toast = useToast();
  const remote = !!m.html && hasRemoteContent(m.html);
  const srcDoc = useMemo(() => emailSrcDoc(m, { images, dark, hideQuotes: folds && !quotes }), [m, images, dark, folds, quotes]);
  const fit = () => {
    // same-origin srcdoc without scripts: Kanbo can measure it, the email can't run anything
    const doc = frameRef.current?.contentDocument;
    if (doc?.documentElement) setHeight(Math.min(20_000, Math.max(60, doc.documentElement.scrollHeight + 4)));
  };
  const save = async (a: MailAttachment) => {
    try {
      const blob = await mailApi.attachment(accountId, m.id, a);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url; link.download = a.filename; link.rel = "noopener";
      document.body.appendChild(link); link.click(); link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
    } catch (e) { toast.error(e instanceof Error ? e.message : "Couldn't open that attachment."); }
  };
  return (
    <article className="kmail-msg" data-open={openState || undefined}>
      <button type="button" className="kmail-msg-head" aria-expanded={openState} onClick={() => setOpen(!openState)}>
        <span className="kmail-av" aria-hidden="true" style={avatarStyle(m.from?.email)}>{initial(m.from)}</span>
        <span className="kmail-msg-who">
          <span className="kmail-msg-name"><b>{fullName(m.from) || "(unknown sender)"}</b>{m.from?.name && <span className="kmail-msg-addr">{m.from.email}</span>}</span>
          <span className="kmail-msg-to">{openState ? `to ${m.to.map((a) => a.name || a.email).join(", ")}${m.cc.length ? `, cc ${m.cc.map((a) => a.name || a.email).join(", ")}` : ""}` : m.snippet}</span>
        </span>
        <time className="kmail-msg-time">{new Date(m.date).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</time>
      </button>
      {openState && (
        <div className="kmail-msg-body">
          {remote && !images && (
            <div className="kmail-images">Images are hidden to stop senders tracking you. <button type="button" className="kmail-link" onClick={() => setImages(true)}>Show images</button></div>
          )}
          <iframe ref={frameRef} title={`Email from ${fullName(m.from)}`} className="kmail-frame" style={{ height }} srcDoc={srcDoc}
            sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox" referrerPolicy="no-referrer" onLoad={() => { fit(); window.setTimeout(fit, 400); }} />
          {folds && (
            <button type="button" className="kmail-quotes" aria-expanded={quotes} onClick={() => setQuotes(!quotes)}>
              <Icon name="more" size={14} />{quotes ? "Hide quoted text" : "Show quoted text"}
            </button>
          )}
          {m.attachments.length > 0 && (
            <ul className="kmail-files">
              {m.attachments.map((a) => (
                <li key={a.id}><button type="button" className="kmail-file" onClick={() => save(a)}><Icon name="paperclip" size={13} />{a.filename}<span>{formatSize(a.size)}</span></button></li>
              ))}
            </ul>
          )}
        </div>
      )}
    </article>
  );
}

/* ---------- writing an email ---------- */
function Composer({ draft, onChange, onSend, onCancel, inline, textRef, me }: {
  draft: MailDraft; onChange: (d: MailDraft) => void; onSend: (d: MailDraft) => Promise<void>; onCancel: () => void;
  inline?: boolean; textRef?: React.RefObject<HTMLTextAreaElement>; me: string;
}) {
  const [busy, setBusy] = useState(false);
  const [copies, setCopies] = useState(!!draft.cc || !!draft.bcc);
  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (busy || !draft.to.trim() && !draft.cc.trim() && !draft.bcc.trim()) return;
    setBusy(true);
    try { await onSend(draft); } finally { setBusy(false); }
  };
  const set = (k: keyof MailDraft) => (e: { target: { value: string } }) => onChange({ ...draft, [k]: e.target.value });
  return (
    <form className={inline ? "kmail-composer kmail-composer-inline" : "kmail-composer"} onSubmit={submit}
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === "Enter") { e.preventDefault(); void submit(); }
        if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onCancel(); }
      }}>
      <label className="kmail-field"><span>To</span><input value={draft.to} onChange={set("to")} autoFocus={!inline} autoComplete="email" multiple type="text" />
        {!copies && <button type="button" className="kmail-link" onClick={() => setCopies(true)}>Cc / Bcc</button>}</label>
      {copies && <label className="kmail-field"><span>Cc</span><input value={draft.cc} onChange={set("cc")} type="text" /></label>}
      {copies && <label className="kmail-field"><span>Bcc</span><input value={draft.bcc} onChange={set("bcc")} type="text" /></label>}
      {!inline && <label className="kmail-field"><span>Subject</span><input value={draft.subject} onChange={set("subject")} /></label>}
      <textarea ref={textRef} className="kmail-text" aria-label="Message" value={draft.text} onChange={set("text")} rows={inline ? 6 : 12} placeholder={inline ? "Write your reply…" : ""} />
      <div className="kmail-composer-foot">
        <span className="kmail-fine">Sends from {me} · ⌘↵ to send</span>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>Discard</Button>
        <Button type="submit" size="sm" variant="primary" icon="send" loading={busy} disabled={!draft.to.trim() && !draft.cc.trim() && !draft.bcc.trim()}>Send</Button>
      </div>
    </form>
  );
}
