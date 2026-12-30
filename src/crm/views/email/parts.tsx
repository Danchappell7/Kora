/* ============================================================
   KANBO CRM — email: the pieces every email and sequence screen
   shares. Filled-in text, a preview of the email as it will arrive,
   the address field, stepping through people, and how a mailbox is
   getting on. (Bringing one in is connect.tsx.)
   ============================================================ */
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Button, Icon, IconButton, Meter } from "../../../components/primitives";
import type { CrmMailbox, CrmObject, CrmRecord, Id, MailFile, ShareLevel } from "../../../../supabase/functions/_shared/crm/types";
import type { Crm } from "../../contracts";
import { useCrm, useRows, useSide } from "../../data/store";
import { RecordAvatar } from "../../kit";
import { CrmLink } from "../../router";
import { setCalendarTrip } from "./calendarTrip";
import { errorText, emailsOf, isEmail, mergeRecipients, parseRecipients, resolveTargets, SETUP_LINE, type Recipient, type Target } from "./lib";
import { noteConnectFrom } from "../../../lib/mail/connectFrom";
import { leaveFor } from "../../../lib/native";
import { formatSize } from "../../../lib/mail/mailFrame";
import { isFormatted, RichView } from "./rich";
import { fillParts, tokenLabel, type TokenScope } from "./tokens";
import "./email.css";

const EMPTY_TARGETS: Target[] = [];
/** The people behind these records (a company or deal stands for the people linked to it). */
export function useTargets(ids: Id[]): { targets: Target[]; state: "loading" | "ready" | "error"; error: string | null; retry(): void } {
  const crm = useCrm();
  const key = ids.join(",");
  const side = useSide(`email-targets:${key}`, () => resolveTargets(crm, ids));
  return { targets: ids.length ? side.data ?? EMPTY_TARGETS : EMPTY_TARGETS, state: ids.length ? side.state : "ready", error: side.error, retry: side.reload };
}

export const myMailboxes = (crm: Pick<Crm, "mailboxes" | "me">): CrmMailbox[] => crm.mailboxes.filter((m) => m.userId === crm.me.id);
export const sendingMailboxes = (crm: Pick<Crm, "mailboxes" | "me">): CrmMailbox[] => myMailboxes(crm).filter((m) => m.enabled);

/* ---------------- text with its tokens filled ---------------- */
export function FilledText({ text, scope, empty }: { text: string; scope: TokenScope; empty?: string }) {
  if (!text.trim()) return empty ? <span className="kce-quiet">{empty}</span> : null;
  return <>{fillParts(text, scope).map((p, i) => (p.kind === "text" ? <span key={i}>{p.text}</span>
    : p.kind === "missing" ? <mark key={i} className="kce-fill" data-kind="missing" title={`${tokenLabel(p.path!)} is empty for this person`}>{tokenLabel(p.path!)}</mark>
      : <mark key={i} className="kce-fill" data-kind={p.kind} title={p.kind === "fallback" ? `${tokenLabel(p.path!)} is empty, so this is used instead` : tokenLabel(p.path!)}>{p.text}</mark>))}</>;
}

export interface Signature { id: string; name: string; html: string | null; text: string }
/** The signature an email from here ends with: the one chosen, else the mailbox's usual one. "": none. */
export function signatureFor(box: Pick<CrmMailbox, "signature" | "signatures" | "defaultSignature">, chosen?: string): Signature | null {
  if (chosen === "") return null;
  const all = box.signatures ?? [], usual = box.signature.trim();
  const hit = (chosen ? all.find((s) => s.id === chosen) : undefined) ?? all.find((s) => s.id === box.defaultSignature);
  return hit ? { id: hit.id, name: hit.name, html: hit.html, text: "" } : usual ? { id: "", name: "", html: null, text: usual } : null;
}

/** The email as it will arrive. */
export function EmailPreview({ subject, body, html, scope, to, from, signature, footer, files }: {
  subject: string; body: string; html?: string | null; scope: TokenScope; to: ReactNode; from?: string; signature?: Signature | string | null; footer?: string; files?: MailFile[];
}) {
  const sig = typeof signature === "string" ? (signature.trim() ? { html: null, text: signature } : null) : signature;
  return (
    <div className="kce-preview">
      <dl className="kce-preview-head">
        {from && <div><dt>From</dt><dd>{from}</dd></div>}
        <div><dt>To</dt><dd>{to}</dd></div>
        <div><dt>Subject</dt><dd className="kce-preview-subject"><FilledText text={subject} scope={scope} empty="No subject" /></dd></div>
      </dl>
      <div className="kce-preview-body" data-rich={isFormatted(html) || undefined}>{isFormatted(html) ? <RichView html={html!} scope={scope} /> : <FilledText text={body} scope={scope} empty="Nothing written yet." />}</div>
      {sig && <div className="kce-preview-sig" data-rich={!!sig.html || undefined}>{sig.html ? <RichView html={sig.html} /> : sig.text}</div>}
      {footer?.trim() && <div className="kce-preview-foot">{footer}</div>}
      {!!files?.length && <ul className="kce-files">{files.map((f) => <li key={f.id} className="kce-file"><Icon name="paperclip" size={13} /><b>{f.name}</b><span>{formatSize(f.size)}</span></li>)}</ul>}
    </div>
  );
}

/** Previous and next through the people an email is for. */
export function PersonStepper({ people, index, onIndex, label = "Previewing as" }: { people: { id: Id; name: string }[]; index: number; onIndex(i: number): void; label?: string }) {
  if (!people.length) return null;
  const i = Math.min(index, people.length - 1);
  return (
    <div className="kce-stepper">
      <span className="kce-stepper-label">{label}</span>
      {people.length > 1
        ? <select className="kfield" data-size="sm" aria-label={label} value={i} onChange={(e) => onIndex(Number(e.target.value))}>{people.map((p, n) => <option key={p.id} value={n}>{p.name}</option>)}</select>
        : <b>{people[i].name}</b>}
      {people.length > 1 && (
        <span className="kce-stepper-nav">
          <IconButton size="sm" icon="chevronLeft" label="Previous person" onClick={() => onIndex((i - 1 + people.length) % people.length)} />
          <span className="kce-num">{i + 1} of {people.length}</span>
          <IconButton size="sm" icon="chevronRight" label="Next person" onClick={() => onIndex((i + 1) % people.length)} />
        </span>
      )}
    </div>
  );
}

export function Notice({ tone = "info", children, action }: { tone?: "info" | "warn" | "error"; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="kce-notice" data-tone={tone} role={tone === "error" ? "alert" : undefined}>
      <Icon name={tone === "info" ? "mail" : "alert"} size={14} sw={1.75} /><div>{children}</div>{action && <span className="kce-notice-act">{action}</span>}
    </div>
  );
}
export const SetupNotice = () => <Notice>{SETUP_LINE}</Notice>;

/* ---------------- the address field ---------------- */
interface Suggestion { key: string; name: string; email: string; recordId: Id | null; hint: string; record?: CrmRecord }
/** Addresses as chips. Typing searches the CRM's people and teammates; paste takes a whole list. */
export function RecipientField({ label, value, onChange, autoFocus, disabled, trailing, inputRef }: {
  label: string; value: Recipient[]; onChange(v: Recipient[]): void; autoFocus?: boolean; disabled?: boolean; trailing?: ReactNode; inputRef?: React.RefObject<HTMLInputElement>;
}) {
  const crm = useCrm();
  const uid = useId();
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const [hot, setHot] = useState(0);
  const [found, setFound] = useState<CrmRecord[]>([]);
  const own = useRef<HTMLInputElement>(null);
  const input = inputRef ?? own;
  const objectIds = useMemo(() => crm.objects.filter((o) => o.enabled && crm.attrsOf({ objectId: o.id }).some((a) => a.type === "email")).map((o) => o.id), [crm]);
  const q = text.trim();
  useEffect(() => {
    if (q.length < 1 || !objectIds.length) { setFound([]); return; }
    let live = true;
    const t = window.setTimeout(() => { crm.backend.search(q, { objectIds, limit: 8 }).then((r) => { if (live) setFound(r); }, () => { if (live) setFound([]); }); }, 90);
    return () => { live = false; window.clearTimeout(t); };
  }, [q, objectIds, crm.backend]);

  const list = useMemo<Suggestion[]>(() => {
    if (!q) return [];
    const taken = new Set(value.map((r) => r.email)), out: Suggestion[] = [];
    for (const r of found) for (const email of emailsOf(crm, r)) if (!taken.has(email)) { taken.add(email); out.push({ key: r.id + email, name: r.name, email, recordId: r.id, hint: email, record: r }); }
    const low = q.toLowerCase();
    for (const m of crm.members) if (m.email && !taken.has(m.email.toLowerCase()) && (m.name.toLowerCase().includes(low) || m.email.toLowerCase().startsWith(low))) out.push({ key: m.id, name: m.name, email: m.email.toLowerCase(), recordId: null, hint: "Teammate" });
    if (isEmail(q) && !taken.has(low)) out.push({ key: "typed", name: "", email: low, recordId: null, hint: "Use this address" });
    return out.slice(0, 9);
  }, [q, found, value, crm]);
  useEffect(() => { setHot(0); }, [q]);

  const add = (rs: Recipient[]) => { onChange(mergeRecipients(value, rs)); setText(""); setOpen(false); };
  const pick = (s: Suggestion) => { add([{ email: s.email, name: s.name, recordId: s.recordId }]); input.current?.focus(); };
  /** what's typed becomes chips where it can; the rest stays to be fixed */
  const commit = (): boolean => {
    if (!q) return false;
    const { found: rs, rest } = parseRecipients(q);
    if (!rs.length) return false;
    onChange(mergeRecipients(value, rs)); setText(rest); setOpen(false);
    return true;
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    const showing = open && list.length > 0;
    if (showing && (e.key === "ArrowDown" || e.key === "ArrowUp")) { e.preventDefault(); setHot((h) => (h + (e.key === "ArrowDown" ? 1 : -1) + list.length) % list.length); return; }
    if (showing && (e.key === "Enter" || e.key === "Tab") && !e.metaKey && !e.ctrlKey && !e.shiftKey) { e.preventDefault(); pick(list[Math.min(hot, list.length - 1)]); return; }
    if (e.key === "Enter" && !e.metaKey && !e.ctrlKey) { e.preventDefault(); commit(); return; }
    if ((e.key === "," || e.key === ";") && q) { if (commit()) e.preventDefault(); return; }
    if (e.key === "Escape" && showing) { e.preventDefault(); e.stopPropagation(); setOpen(false); return; }
    if (e.key === "Backspace" && !text && value.length) { e.preventDefault(); onChange(value.slice(0, -1)); }
  };
  const bad = !!q && !open && !isEmail(q);
  return (
    <div className="kce-to" data-disabled={disabled || undefined}>
      <label className="kce-to-label" htmlFor={`${uid}-i`}>{label}</label>
      <div className="kce-to-box" onMouseDown={(e) => { if (e.target === e.currentTarget) { e.preventDefault(); input.current?.focus(); } }}>
        {value.map((r) => (
          <span key={r.email} className="kce-addr" data-bad={!isEmail(r.email) || undefined} title={r.email}>
            <span>{r.name || r.email}</span>
            {!disabled && <button type="button" aria-label={`Remove ${r.name || r.email}`} onClick={() => { onChange(value.filter((x) => x.email !== r.email)); input.current?.focus(); }}><Icon name="x" size={10} sw={2} /></button>}
          </span>
        ))}
        <input ref={input} id={`${uid}-i`} value={text} disabled={disabled} autoFocus={autoFocus} type="text" inputMode="email" data-focus-ring="none" autoComplete="off" autoCapitalize="off" spellCheck={false}
          role="combobox" aria-expanded={open && list.length > 0} aria-controls={`${uid}-l`} aria-autocomplete="list" aria-invalid={bad || undefined} aria-describedby={bad ? `${uid}-e` : undefined} aria-activedescendant={open && list.length ? `${uid}-${hot}` : undefined}
          placeholder={value.length ? "" : "Name or email"}
          onChange={(e) => { setText(e.target.value); setOpen(true); }} onKeyDown={onKeyDown} onFocus={() => setOpen(true)}
          onBlur={() => { setOpen(false); commit(); }}
          onPaste={(e) => { const { found: rs, rest } = parseRecipients(e.clipboardData.getData("text")); if (rs.length) { e.preventDefault(); add(rs); setText(rest); } }} />
        {open && list.length > 0 && (
          <ul id={`${uid}-l`} role="listbox" aria-label={`${label}: people`} className="kce-suggest">
            {list.map((s, i) => (
              <li key={s.key} id={`${uid}-${i}`} role="option" aria-selected={i === hot} data-hot={i === hot || undefined}
                onMouseDown={(e) => { e.preventDefault(); pick(s); }} onMouseMove={() => setHot(i)}>
                {s.record ? <RecordAvatar record={s.record} size={20} /> : <span className="kce-suggest-ic"><Icon name={s.key === "typed" ? "mail" : "user"} size={12} sw={1.75} /></span>}
                <span className="kce-suggest-name">{s.name || s.email}</span><span className="kce-suggest-hint">{s.hint}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      {trailing}
      {bad && <p id={`${uid}-e`} className="kce-field-error" role="alert">“{q}” isn't an email address.</p>}
    </div>
  );
}

/** ⌘↵ (Ctrl and Enter) presses a sheet's main button, from its fields and from its other buttons. `run`: left out while that button is off. */
export function OnSend({ run, children }: { run?(): void; children: ReactNode }) {
  return <div style={{ display: "contents" }} onKeyDown={(e) => { if (run && !e.defaultPrevented && e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); run(); } }}>{children}</div>;
}

/* ---------------- what teammates see ---------------- */
export const SHARE_OPTIONS: { value: ShareLevel; title: string; body: string }[] = [
  { value: "metadata", title: "Who and when", body: "Teammates see that you were in touch, with whom and when. Nothing about what was said." },
  { value: "subject", title: "Subject lines too", body: "They also see what each email was about, and can ask you for the rest." },
  { value: "full", title: "Everything", body: "Teammates can open and read these emails in the CRM." },
];
export function SharePicker({ value, onChange, label = "What teammates see", disabled }: { value: ShareLevel; onChange(v: ShareLevel): void; label?: string; disabled?: boolean }) {
  const name = useId();
  return (
    <fieldset className="kce-share" disabled={disabled}>
      <legend>{label}</legend>
      {SHARE_OPTIONS.map((o) => (
        <label key={o.value} className="kce-share-opt" data-on={value === o.value || undefined}>
          <input type="radio" name={name} checked={value === o.value} onChange={() => onChange(o.value)} />
          <span><b>{o.title}</b><span>{o.body}</span></span>
        </label>
      ))}
    </fieldset>
  );
}

/* ---------------- to Google and back ---------------- */
const SETTING_OFF = "kanbo-crm-connecting"; // when they left for Google, so the page they come back to knows what for
const HAD = "kanbo-crm-connecting-had"; // the mailboxes Kanbo had by then, and whose CRM it was ("ws:" and the workspace)
const PRESSED = "kanbo-crm-mail-for"; // and what they pressed: "Connect again" on a mailbox, or a card that adds one (its workspace)
const GOOD_FOR = 30 * 60_000;
export const setOff = (at: number | null, had: readonly Id[] = [], ws?: Id) => {
  try {
    // (the time goes in last: without what they had, every mailbox would look like one they'd come back with)
    if (at) { localStorage.setItem(HAD, [...had, ...(ws ? [`ws:${ws}`] : [])].join(",")); localStorage.setItem(SETTING_OFF, String(at)); }
    else [SETTING_OFF, PRESSED].forEach((k) => localStorage.removeItem(k)); // (whose it was stays: see tripOver)
  } catch { /* private mode */ }
};
/** The trip noted last, if it was from this workspace's CRM. (A note that doesn't say whose, from an older page, counts for any.) `at`: 0 once it's over. */
const noted = (ws: Id): { at: number; had: string[] } | null => {
  try {
    const had = (localStorage.getItem(HAD) ?? "").split(","), whose = had.find((x) => x.startsWith("ws:"));
    return !whose || whose === `ws:${ws}` ? { at: Number(localStorage.getItem(SETTING_OFF)), had } : null;
  } catch { return null; }
};
export const trip = (ws: Id): { at: number; had: string[] } | null => { const t = noted(ws); return t && t.at > 0 ? t : null; };
/** It's been seen to, here or in another tab. Another workspace's trip takes the place of this one's, and ends in its turn, and neither says that. */
export const tripOver = (ws: Id): boolean => noted(ws)?.at === 0;
export const settingOff = (ws: Id): boolean => Date.now() - (trip(ws)?.at ?? 0) < GOOD_FOR;
export const endTrip = (ws: Id): void => { if (trip(ws)) setOff(null); };
/** How it went at Google, which App.tsx notes as it brings them back: what went wrong ("" when nothing did) and the mailbox they chose there.
 *  Kept for half an hour, or until they press something. `pressed`: what they set off with, so it's said there and nowhere else. */
export function howItWent(kind: "mail" | "calendar", pressed: Id, within = GOOD_FOR): { said: string; id: unknown } | undefined {
  try {
    const [by, at, said, id] = JSON.parse(localStorage.getItem(`kanbo-crm-${kind}-for`) ?? "[]") as unknown[];
    return (!by || by === pressed) && typeof said === "string" && Date.now() - Number(at) < within ? { said, id } : undefined;
  } catch { return undefined; }
}
/** They've been told that this mailbox's calendar comes in by itself (calendar.tsx): noted without a time, as a first read can take hours. */
const toldAt = (id: Id): number | undefined => {
  try {
    const [by, at] = JSON.parse(localStorage.getItem("kanbo-crm-calendar-for") ?? "[]") as [unknown, number];
    return by === id ? at : undefined;
  } catch { return undefined; }
};
const told = (id: Id): boolean => { const at = toldAt(id) ?? 1; return at === 0 || (at < 0 && Date.now() + at < 5 * 60_000); };
/** It's in, as this tab sees. That's noted for a few minutes (the time, as a minus): a tab that hasn't seen it yet looks for it too, rather than offer to connect it. */
export const calendarIn = (id: Id): void => setCalendarTrip(id, -Date.now());
/** It came in with no page open to see it. The note has done its job: kept for good, it would hide a calendar that stops later on. */
export const calendarCame = (m: Pick<CrmMailbox, "id" | "calendarId">): void => { if (m.calendarId && toldAt(m.id) === 0) calendarIn(m.id); };
/** Kanbo has its calendar, and the mailbox takes it on by itself, at the latest once its first read is over: useMailboxSync looks for it until it has. */
export const calendarWaits = (m: Pick<CrmMailbox, "id">): boolean => told(m.id) || howItWent("calendar", m.id)?.said === "";
/** The mailbox they've come back from Google with: the one they chose, which Kanbo may have had already, or the newest that wasn't there when they left. */
export const cameBackWith = <T extends { id: Id }>(all: readonly T[], ws: Id): T | undefined => {
  const t = settingOff(ws) ? trip(ws) : null, chose = howItWent("mail", ws)?.id;
  return t ? all.find((a) => a.id === chose) ?? [...all].reverse().find((a) => !t.had.includes(a.id)) : undefined;
};
/** This page, saying whose CRM it is: the tab Google comes back to would open the workspace chosen last, in any tab. */
export const wayBack = (ws: Id): string => { const at = new URL(window.location.href); at.searchParams.set("ws", ws); return at.pathname + at.search; };
/** Drawn again as the page is come back to, or as another tab notes something. How many times, and a way to look now. */
export function useLooks(): [number, () => void] {
  const [looks, setLooks] = useState(0);
  const look = useCallback(() => { if (document.visibilityState !== "hidden") setLooks((n) => n + 1); }, []);
  useEffect(() => {
    window.addEventListener("focus", look); document.addEventListener("visibilitychange", look); window.addEventListener("storage", look);
    return () => { window.removeEventListener("focus", look); document.removeEventListener("visibilitychange", look); window.removeEventListener("storage", look); };
  }, [look]);
  return [looks, look];
}
/** Google, in a tab of its own, so this page and anything half written stay where they are. With an address: straight to that one.
 *  `again`: the mailbox that's being connected again. Without: `had` is what's connected already, so the one they choose can be told from the rest. */
export function useGmail(again?: Id): { open(address?: string, had?: readonly Id[]): Promise<void>; busy: boolean; /** it didn't open, or it didn't go well there */ error: string | null; /** it's open in the other tab */ waiting: boolean } {
  const ws = useCrm().workspaceId, pressed = again ?? ws;
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), [waiting, setWaiting] = useState(false);
  useLooks(); // (how it went is noted in the tab Google came back to)
  const open = async (address?: string, had?: readonly Id[]) => {
    if (busy) return;
    const tab = window.open("", "_blank"); // opened on the click itself: a browser blocks one that comes later
    setBusy(true); setError(null);
    try { localStorage.setItem(PRESSED, JSON.stringify([pressed, Date.now()])); } catch { /* private mode */ }
    try {
      const { mailApi } = await import("../../../lib/mail/mailApi");
      const url = await mailApi.connectUrl("google", address);
      noteConnectFrom(wayBack(ws)); if (!again) setOff(Date.now(), had, ws);
      if (tab && !tab.closed) { tab.opener = null; tab.location.href = url; setWaiting(true); } else await leaveFor(url);
    } catch (e) { tab?.close(); setError(errorText(e, "Google didn't open. Try again.")); }
    finally { setBusy(false); }
  };
  return { open, busy, error: error ?? (howItWent("mail", pressed)?.said || null), waiting };
}

/** One line per detail that's empty, with a box for the words to use instead. */
export function Fallbacks({ paths, label, who, onSet }: { paths: string[]; label(path: string): string; who?: string; onSet(path: string, words: string): void }) {
  const [words, setWords] = useState<Record<string, string>>({});
  if (!paths.length) return null;
  const use = (p: string) => { const w = (words[p] ?? "").trim(); if (w) onSet(p, w); };
  return (
    <div className="kce-falls" role="group" aria-label="Words to use when something is empty">
      <p>{who ? `Empty for ${who}. Say this instead:` : "Where it's empty, say this instead:"}</p>
      {paths.map((p) => (
        <div key={p}>
          <label><span>{label(p)}</span><input className="kfield" data-size="sm" value={words[p] ?? ""} maxLength={120} placeholder={/first_name$/.test(p) ? "there" : "What to say instead"} aria-label={`Say this when ${label(p)} is empty`}
            onChange={(e) => setWords({ ...words, [p]: e.target.value })} onKeyDown={(e) => { if (e.key === "Enter" && !e.metaKey && !e.ctrlKey) { e.preventDefault(); use(p); } }} /></label>
          <Button size="sm" disabled={!(words[p] ?? "").trim()} onClick={() => use(p)}>Use this</Button>
        </div>))}
    </div>
  );
}

/* ---------------- a mailbox being read ---------------- */
const begun = new Set<Id>(); // first reads that began while the CRM's been open here: each says what came in, once
export const firstReadBegun = (m: Pick<CrmMailbox, "id" | "progress" | "olderTo">): void => { if (m.progress < 100 && !m.olderTo) begun.add(m.id); };
/** It's Google that wants signing in to. (A laptop that wakes before its network does is told to sign in to Kanbo again, and that passes by itself.) */
export const needsReconnect = (error: string | null | undefined): boolean => /connect(ed|ing)?\b.*again|reconnect|sign in to|expired|revoked/i.test(error ?? "");

/** Moves my mailboxes' first sync along while the page is open, and says how far it has got. */
export function useMailboxSync(): { syncing: CrmMailbox[]; failed: CrmMailbox[]; /** its first read has just finished */ done: CrmMailbox[]; retry(id: Id): void } {
  const crm = useCrm();
  const [live, setLive] = useState<Record<Id, CrmMailbox>>({});
  const [tries, setTries] = useState<Record<Id, number>>({}); // asked for by hand: it's read again however far it had got
  const boxes = sendingMailboxes(crm);
  const mine = boxes.map((m) => { const l = live[m.id]; return l && l.progress >= m.progress ? { ...m, progress: l.progress, error: l.error, lastSyncAt: l.lastSyncAt } : m; });
  // (one that lost its connection is looked at once: they may have just come back from connecting it. One whose calendar's on its way, until it's there)
  const want = crm.functions ? boxes.filter((m) => m.progress < 100 || (!m.calendarId && calendarWaits(m)) || tries[m.id] || needsReconnect(m.error)).map((m) => `${m.id}/${tries[m.id] ?? 0}`).join(",") : "";
  boxes.forEach(firstReadBegun);
  const crmRef = useRef(crm); crmRef.current = crm;
  useEffect(() => {
    if (!want) return;
    let on = true;
    const timers = new Set<number>();
    const step = async (id: Id, last: number, stuck: number, slips = 0) => {
      let next = last, has = false, short = last >= 100; // of the calendar that's on its way
      try {
        const m = await crmRef.current.backend.syncMailbox(id);
        if (!on) return;
        setLive((l) => ({ ...l, [id]: m }));
        if (m.error) return;
        next = m.progress; slips = 0;
        // it's taken on last of all, a moment after the email is in, or once whatever else is reading the mailbox lets go. After a minute and a half it isn't coming
        has = !!m.calendarId; short = !has && (next > last || stuck < 8) && calendarWaits(m);
      } catch (e) {
        if (!on) return;
        const error = errorText(e, "Couldn't read that mailbox."), lost = needsReconnect(error);
        // one look that got no answer (the wifi changed, the laptop slept) says nothing about the mailbox, which is read with or without this
        // page. The third in a row is worth saying, and it's still looked for, so the words go by themselves
        if (lost || ++slips > 2) setLive((l) => { const m = l[id] ?? crmRef.current.mailboxes.find((x) => x.id === id); return m ? { ...l, [id]: { ...m, error } } : l; });
        if (lost) return;
      }
      if (next >= 100 && !short) {
        if (told(id)) { if (has) calendarIn(id); else setCalendarTrip(null); } // (else it's to be asked for again)
        void crmRef.current.act.model(async () => undefined).catch(() => { /* it's read again as things change */ }); return;
      }
      const idle = next > last ? 0 : stuck + 1;
      if (idle > 40) return;
      timers.add(window.setTimeout(() => void step(id, next, idle, slips), Math.min(15_000, 1500 * 2 ** Math.min(idle, 4))));
    };
    want.split(",").forEach((w) => void step(w.slice(0, w.lastIndexOf("/")), -1, 0));
    return () => { on = false; timers.forEach((t) => window.clearTimeout(t)); };
  }, [want]);
  const retry = useCallback((id: Id) => { setLive((l) => { const { [id]: _gone, ...rest } = l; return rest; }); setTries((n) => ({ ...n, [id]: (n[id] ?? 0) + 1 })); }, []);
  return { syncing: mine.filter((m) => m.progress < 100 && !m.error), failed: mine.filter((m) => !!m.error), done: mine.filter((m) => m.progress >= 100 && !m.error && begun.has(m.id)), retry };
}

/** What the first read brought in, once it's done, and the way to it. */
export function FirstRead({ mailbox: m, link = "kce-link" }: { mailbox: CrmMailbox; /** the class of a link among the words around it */ link?: string }) {
  const crm = useCrm();
  useEffect(() => { begun.add(m.id); return () => { begun.delete(m.id); }; }, [m.id]); // said here, so not on the next page too
  const see = (slug: string) => { const o = crm.object(slug); return o?.enabled && crm.level({ objectId: o.id }) >= 1 ? o : undefined; };
  const people = see("people"), companies = see("companies");
  return <>Kanbo has read the last 12 months of {m.address}. {people && <CameIn people={people} companies={companies} link={link} />}</>;
}
function CameIn({ people, companies, link }: { people: CrmObject; companies?: CrmObject; link: string }) {
  const { rows, state } = useRows({ objectId: people.id });
  if (state === "ready" && !rows.length) return <>There was nobody to add yet.</>;
  return <>Your CRM now has <HowMany object={people} link={link} />{companies && <> and <HowMany object={companies} link={link} /></>}.</>;
}
function HowMany({ object: o, link }: { object: CrmObject; link: string }) {
  const { rows, state } = useRows({ objectId: o.id });
  return <CrmLink className={link} to={{ page: "object", slug: o.slug }}>{state === "ready" && `${rows.length.toLocaleString("en-GB")} `}{(state === "ready" && rows.length === 1 ? o.singular : o.plural).toLowerCase()}</CrmLink>;
}

/** Google has stopped letting Kanbo in: the way back, for that address, from right here. It's looked at again when they're back. */
export function Reconnect({ mailbox: m, onBack, link, children }: { mailbox: Pick<CrmMailbox, "id" | "address">; onBack(): void; /** a class, to sit among words */ link?: string; /** else it's a notice, saying this */ children?: ReactNode }) {
  const { open, busy, error, waiting } = useGmail(m.id);
  const back = useRef(onBack); back.current = onBack;
  useEffect(() => {
    if (!waiting) return;
    const on = () => { if (document.visibilityState !== "hidden") back.current(); };
    window.addEventListener("focus", on); document.addEventListener("visibilitychange", on);
    return () => { window.removeEventListener("focus", on); document.removeEventListener("visibilitychange", on); };
  }, [waiting]);
  const go = () => { void open(m.address); }, why = error && <span role="alert"> {error}</span>;
  return link ? <><button type="button" className={link} disabled={busy} onClick={go}>Connect again</button>{why}</>
    : <Notice tone="error" action={<Button size="sm" loading={busy} onClick={go}>Connect again</Button>}>{children}{why}</Notice>;
}

/** One line per mailbox that is still catching up, has just caught up, or stopped. */
export function SyncStatus() {
  const { syncing, failed, done, retry } = useMailboxSync();
  if (!syncing.length && !failed.length && !done.length) return null;
  return (
    <div className="kce-sync">
      {[...syncing, ...done].map((m) => (
        <div key={m.id} className="kce-sync-row" role="status">
          {m.progress >= 100 ? <span><FirstRead mailbox={m} /></span> : <>
            <span>{m.olderTo ? `Bringing in older email from ${m.address}.` : `Reading ${m.address} for the first time.`} New conversations appear as they're found.</span>
            <Meter value={m.progress} label={m.olderTo ? `Older email from ${m.address}` : `First sync of ${m.address}`} width={140} tone="accent" showValue /></>}
        </div>
      ))}
      {failed.map((m) => (needsReconnect(m.error)
        ? <Reconnect key={m.id} mailbox={m} onBack={() => retry(m.id)}>Kanbo lost its connection to {m.address}, so no new email is coming in from it.</Reconnect>
        : <Notice key={m.id} tone="error" action={<Button size="sm" onClick={() => retry(m.id)}>Try again</Button>}>{m.address}: {m.error}</Notice>))}
    </div>
  );
}

/** From: a menu when there's a choice of mailbox or address, plain text when there isn't. */
export function MailboxPicker({ value, address, onChange, label = "From" }: { value: Id | null; address?: string | null; onChange(id: Id, address: string | null): void; label?: string }) {
  const crm = useCrm();
  const uid = useId();
  const options = sendingMailboxes(crm).flatMap((m) => [{ id: m.id, address: null as string | null, label: m.address },
    ...(m.sendAs ?? []).filter((a) => a.address.toLowerCase() !== m.address.toLowerCase()).map((a) => ({ id: m.id, address: a.address, label: a.address }))]);
  if (!options.length) return null;
  const exact = address ? options.findIndex((o) => o.id === value && o.address === address) : -1;
  const at = exact >= 0 ? exact : Math.max(0, options.findIndex((o) => o.id === value));
  return (
    <div className="kce-to">
      <label className="kce-to-label" htmlFor={uid}>{label}</label>
      {options.length === 1 ? <output id={uid} className="kce-from">{options[0].label}</output>
        : <select id={uid} className="kce-from" value={at} onChange={(e) => { const o = options[Number(e.target.value)]; onChange(o.id, o.address); }}>{options.map((o, i) => <option key={o.id + (o.address ?? "")} value={i}>{o.label}</option>)}</select>}
    </div>
  );
}
