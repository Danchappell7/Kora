/* ============================================================
   KANBO CRM — one conversation. Read live from the mailbox it's in,
   never stored. What its owner shares decides what shows: who and when,
   the subject too, or everything. The owner changes that here.
   HTML is shown exactly as Kanbo Mail shows it (lib/mail/mailFrame).
   ============================================================ */
import { useEffect, useMemo, useRef, useState } from "react";
import { Button, Icon, IconButton, Pill, Popover } from "./ui";
import { useToast } from "../../../components/Toast";
import { emailSrcDoc, foldsQuotes, formatSize, hasRemoteContent } from "../../../lib/mail/mailFrame";
import type { CrmNotice, Id, Interaction, ShareLevel } from "../../../../supabase/functions/_shared/crm/types";
import type { ThreadMessage } from "../../data/backend";
import { useCrm, useSide } from "../../data/store";
import { MemberChip, MemberPicker, RecordChip } from "../../kit";
import { go } from "../../router";
import { useOverlays } from "../../shell/overlays";
import { useWho } from "./ConversationList";
import { dock, mailChanged } from "./drafts";
import { openReceived, opensHere } from "./files";
import { errorText, PROTECTED_LINE, replySubject, SETUP_LINE, shareFor, whenLabel } from "./lib";
import { needsReconnect, Notice, SharePicker } from "./parts";
import { forwardSubject, useThread } from "./quote";
import "./email.css";

export interface ThreadViewProps {
  interaction: Interaction;
  /** replying opens the composer unless this is given */
  onReply?(last: ThreadMessage | null, all: boolean): void;
  /** the same conversation's other emails, so sharing covers them all */
  siblings?: Interaction[];
  /** inside a record's page the title and the record's own chip would repeat what's around it */
  embedded?: boolean;
  onBack?(): void;
}

export function ThreadView({ interaction: i, onReply, siblings, embedded, onBack }: ThreadViewProps): JSX.Element {
  const crm = useCrm();
  const overlays = useOverlays();
  const mine = i.userId === crm.me.id;
  const [shared, setShared] = useState<{ id: Id; share: ShareLevel; with: Id[] } | null>(null);
  const share = shared?.id === i.id ? shared.share : i.share, named = shared?.id === i.id ? shared.with : i.shareWith ?? NOBODY;
  const level = shareFor({ ...i, share }, crm.me.id, crm.mailboxes);
  const owner = crm.member(i.userId);
  const mailbox = crm.mailboxes.find((m) => m.id === i.mailboxId);
  const open = level === "full" && crm.functions;
  const thread = useThread(open ? i.id : null);
  const data = open ? thread.data : null;
  const messages = data && "messages" in data ? data.messages : null;
  const locked = level !== "full" || (!!data && "locked" in data);
  // the CRM never keeps the subject of an email with a protected address: its owner reads it from their mailbox
  const title = level === "metadata" ? null : i.title || (i.protected ? messages?.[0]?.subject : null) || null;

  const { who } = useWho(i, i.userId), heading = title || (i.protected ? "Protected address" : level !== "metadata" ? "(no subject)" : "Subject not shared");

  const reply = (all: boolean) => {
    const last = messages?.[messages.length - 1] ?? null;
    if (onReply) { onReply(last, all); return; }
    const box = mailbox && mailbox.userId === crm.me.id && mailbox.enabled ? mailbox : undefined;
    const me = new Set([...crm.mailboxes.filter((m) => m.userId === crm.me.id).map((m) => m.address.toLowerCase()), crm.me.email.toLowerCase()]);
    const theirs = (xs: { email: string; name: string }[]) => { const by = new Map<string, string>(); for (const a of xs) { const e = a.email.toLowerCase(); if (e && !me.has(e) && !by.get(e)) by.set(e, a.name); } return [...by].map(([email, name]) => ({ email, name })); };
    const line = (xs: { email: string; name: string }[]) => xs.map((a) => (a.name && !/[<>]/.test(a.name) ? `${a.name} <${a.email}>` : a.email));
    let to: { email: string; name: string }[], cc: typeof to = [];
    if (last) {
      const fromMe = me.has(last.from.email.toLowerCase());
      to = theirs(fromMe ? last.to : [last.from]);
      if (all) cc = theirs([...(fromMe ? [] : last.to), ...last.cc]).filter((a) => !to.some((t) => t.email === a.email));
    } else to = theirs(i.participants.filter((p) => (i.direction === "in" ? p.role === "from" : p.role === "to")));
    // a teammate's conversation can't be continued from another mailbox: it starts a new one with the same subject
    const subject = replySubject(last?.subject ?? title);
    // they wrote to one of the mailbox's other addresses, so the answer comes from there
    const alias = box && last ? box.sendAs?.find((s) => s.address.toLowerCase() !== box.address.toLowerCase() && [last.from, ...last.to, ...last.cc].some((a) => a.email.toLowerCase() === s.address.toLowerCase())) : undefined;
    if (last) dock.answer(subject, { kind: "reply", interactionId: i.id, messageId: last.id });
    overlays.compose({ to: line(to), ...(cc.length ? { cc: line(cc) } : {}), recordIds: i.recordIds.slice(0, 1), subject, threadId: box ? i.threadId : null, ...(box ? { mailboxId: box.id } : {}), ...(alias ? { fromAddress: alias.address } : {}) });
  };
  const forward = (m: ThreadMessage) => overlays.compose({ forward: { interactionId: i.id, messageId: m.id }, subject: forwardSubject(m.subject || title), ...(mailbox && mine && mailbox.enabled ? { mailboxId: mailbox.id } : {}) });
  const several = !!messages?.length && new Set(messages.flatMap((m) => [m.from, ...m.to, ...m.cc]).map((a) => a.email.toLowerCase())).size > 2;

  return (
    <article className="kce-thread" data-embedded={embedded || undefined} aria-label={`${heading}, with ${who}`}>
      <header className="kce-thread-head">
        {onBack && <IconButton icon="arrowLeft" label="Back to the list" onClick={onBack} />}
        <div className="kce-thread-title">
          {!embedded && <h2 tabIndex={-1}>{heading}</h2>}
          <p className="kce-thread-meta">
            {i.recordIds.slice(0, 4).map((id) => <RecordChip key={id} id={id} size="sm" onOpen={(x) => overlays.peekRecord(x)} />)}
            {!mine && owner && <span className="kce-quiet">In {owner.name}'s mailbox</span>}
          </p>
        </div>
        <div className="kce-thread-acts">
          {mine && (i.protected ? <span title={PROTECTED_LINE}><Pill tone="neutral" icon="lock">Protected address: only you</Pill></span>
            : <ShareButton interaction={i} share={share} named={named} siblings={siblings} onShared={(s, w) => setShared({ id: i.id, share: s, with: w })} />)}
          {!locked && !!messages?.length && <>
            <Button size="sm" icon="reply" data-reply="" title="Reply (R)" onClick={() => reply(false)}>Reply</Button>
            {several && <Button size="sm" variant="ghost" data-reply-all="" title="Reply all (A)" onClick={() => reply(true)}>Reply all</Button>}
            <Button size="sm" variant="ghost" icon="arrowUpRight" data-forward="" title="Forward (F)" onClick={() => forward(messages[messages.length - 1])}>Forward</Button>
          </>}
        </div>
      </header>
      {mine && !i.protected && <AccessAsked interaction={i} onAnswered={(w) => setShared({ id: i.id, share, with: w })} named={named} />}
      {locked ? <Locked interaction={i} level={level} ownerName={owner?.name ?? "Its owner"} />
        : !crm.functions ? <Notice>{SETUP_LINE}</Notice>
          : thread.state === "error" && !messages ? <Notice tone="error" action={<Button size="sm" onClick={thread.reload}>Try again</Button>}>{!needsReconnect(thread.error) ? thread.error ?? "That conversation didn't open."
            : mine ? <>Kanbo lost its connection to {mailbox?.address ?? "your mailbox"}. <a href="/mail" target="_blank" rel="noopener">Connect it again in Kanbo Mail</a>, then try again.</>
              : `${owner?.name ?? "Its owner"}'s mailbox isn't connected just now, so this can't be opened until they connect it again.`}</Notice>
            : !messages ? <div className="kce-thread-wait" role="status"><span className="sr-only">Opening {heading}, with {who}</span><i /><i /></div>
              : !messages.length ? <p className="kce-hint">This conversation isn't in the mailbox any more.</p>
                : <div className="kce-msgs">{messages.map((m, n) => <Message key={m.id} m={m} index={n} startOpen={n === messages.length - 1} interactionId={i.id} onForward={() => forward(m)} />)}</div>}
    </article>
  );
}
export default ThreadView;

/* ---------------- a teammate shares less ---------------- */
const NOBODY: Id[] = [];
const askedFor = new Set<string>(); // so coming back to it doesn't offer to ask again (unless its owner has since shared a bit more)
function Locked({ interaction: i, level, ownerName }: { interaction: Interaction; level: ShareLevel; ownerName: string }) {
  const crm = useCrm();
  const toast = useToast();
  const request = `${i.id}:${level}`;
  const [asked, setAsked] = useState<"no" | "busy" | "yes">(() => (askedFor.has(request) ? "yes" : "no"));
  useEffect(() => setAsked(askedFor.has(request) ? "yes" : "no"), [request]);
  const first = ownerName.split(/\s+/)[0];
  // it may have been shared since the list was read; once they've asked, it opens by itself when the answer is yes
  const { backend } = crm;
  useEffect(() => {
    if (i.protected || i.userId === crm.me.id) return;
    let live = true;
    const look = () => { if (document.visibilityState !== "hidden") backend.interaction(i.id).then((now) => { if (live && now.share !== level) mailChanged(); }, () => { /* asked again shortly, or the page is left */ }); };
    look();
    const t = asked === "yes" ? window.setInterval(look, 20_000) : 0;
    return () => { live = false; window.clearInterval(t); };
  }, [i.id, i.protected, i.userId, level, asked, backend, crm.me.id]);
  const ask = async () => {
    setAsked("busy");
    try { await crm.backend.requestAccess(i.id); askedFor.add(request); setAsked("yes"); }
    catch (e) { setAsked("no"); toast.error(errorText(e, "That request didn't send. Try again.")); }
  };
  return (
    <div className="kce-locked">
      <dl>
        {i.participants.map((p, n) => <div key={p.email ? p.email + p.role : n}><dt>{p.role === "from" ? "From" : p.role === "cc" ? "Cc" : "To"}</dt><dd>{p.name ? <>{p.name} <span className="kce-quiet">{p.email}</span></> : p.email}</dd></div>)}
        <div><dt>When</dt><dd>{whenLabel(i.at)}</dd></div>
      </dl>
      <div className="kce-locked-ask">
        <Icon name="lock" size={16} sw={1.75} />
        <p>{i.protected ? PROTECTED_LINE : level === "metadata" ? `${first} shares who they've been in touch with and when, not what was said.` : `${first} shares subject lines, not what's inside.`}</p>
        {i.protected ? null : asked === "yes" ? <Pill tone="ok" icon="check">Asked. {first} will get a notification</Pill>
          : <Button size="sm" variant="primary" loading={asked === "busy"} disabled={!crm.functions} title={crm.functions ? undefined : SETUP_LINE} onClick={() => void ask()}>Ask for access</Button>}
      </div>
    </div>
  );
}

/* ---------------- the owner decides ---------------- */
function ShareButton({ interaction: i, share, named, siblings, onShared }: { interaction: Interaction; share: ShareLevel; named: Id[]; siblings?: Interaction[]; onShared(s: ShareLevel, named: Id[]): void }) {
  const crm = useCrm();
  const toast = useToast();
  const anchor = useRef<HTMLButtonElement>(null), who = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [picking, setPicking] = useState(false);
  const people = named.filter((id) => id !== crm.me.id);
  const nth = useRef(0);
  const change = async (to: ShareLevel, names: Id[]) => {
    const mine = ++nth.current;
    onShared(to, names);
    const ids = [...new Set([i.id, ...(siblings ?? []).filter((s) => s.userId === crm.me.id && s.threadId === i.threadId && !s.protected).map((s) => s.id)])];
    try {
      await Promise.all(ids.map((id) => crm.backend.shareInteraction(id, to, names)));
      if (to !== share) toast.success(to === "full" ? "Teammates can read this conversation" : to === "subject" ? "Teammates see the subject of this conversation" : "Teammates see who and when, nothing else");
    } catch (e) { if (mine === nth.current) onShared(share, named); toast.error(errorText(e, "That didn't save. Nothing has changed.")); }
  };
  return (
    <>
      <Button ref={anchor} size="sm" variant="ghost" icon={share === "full" ? "eye" : "lock"} aria-haspopup="dialog" aria-expanded={open} disabled={!crm.functions} title={crm.functions ? "Choose what teammates can see" : SETUP_LINE} onClick={() => setOpen(!open)}>
        {share === "full" ? "Shared" : people.length ? `Shared with ${people.length}` : share === "subject" ? "Subject shared" : "Private"}
      </Button>
      <Popover open={open} anchorRef={anchor} onClose={() => { if (!picking) setOpen(false); }} align="end" role="dialog" label="Who can read this conversation" minWidth={300} style={{ width: "min(340px, calc(100vw - 16px))" }}>
        <div className="kce-sharing">
          <SharePicker value={share} onChange={(v) => void change(v, people)} label="Everyone on the team sees" />
          <div className="kce-sharing-who">
            <h4>People who can read all of it</h4>
            {people.length > 0 && <ul>{people.map((id) => (
              <li key={id}><MemberChip id={id} /><IconButton size="sm" icon="x" label={`Stop sharing with ${crm.member(id)?.name ?? "them"}`} onClick={() => void change(share, people.filter((x) => x !== id))} /></li>))}</ul>}
            {share === "full" ? <p className="kce-quiet">{people.length ? "Everyone can for now. These people still can if you share less." : "Everyone on the team can."}</p>
              : <Button ref={who} size="sm" icon="plus" aria-haspopup="dialog" aria-expanded={picking} onClick={() => setPicking(!picking)}>{people.length ? "Change who" : "Choose people"}</Button>}
            <MemberPicker multi value={people} anchorRef={who} open={picking} onClose={() => setPicking(false)} onChange={(ids) => void change(share, ids.filter((x) => x !== crm.me.id).slice(0, 50))} />
          </div>
          <button type="button" className="kce-link" onClick={() => { setOpen(false); go({ page: "settings", section: "email" }); }}>Change this for all my email</button>
        </div>
      </Popover>
    </>
  );
}

/** Someone asked to read this: answered here, where its owner can see what they'd be sharing. */
function AccessAsked({ interaction: i, named, onAnswered }: { interaction: Interaction; named: Id[]; onAnswered(named: Id[]): void }) {
  const crm = useCrm();
  const toast = useToast();
  const side = useSide<CrmNotice[]>("email-access-notices", (b) => (crm.functions ? b.notices({ limit: 100 }) : Promise.resolve([])));
  const [busy, setBusy] = useState<string | null>(null);
  const open = (side.data ?? []).filter((n) => n.action?.kind === "email_access" && n.action.state === "open" && n.action.interactionId === i.id && !named.includes(n.action.userId));
  const answer = async (n: CrmNotice, who: Id, allow: boolean) => {
    setBusy(n.id);
    try {
      const done = await crm.backend.answerNotice(n, allow ? "allow" : "decline");
      side.set((d) => d?.map((x) => (x.id === done.id ? done : x)));
      if (allow) { onAnswered([...named, who]); toast.success(`${crm.member(who)?.name ?? "They"} can read this email now`); }
    } catch (e) { side.reload(); toast.error(errorText(e, "That didn't save. Try again.")); }
    finally { setBusy(null); }
  };
  return <>{open.map((n) => {
    const who = n.action!.kind === "email_access" ? n.action!.userId : "";
    return <Notice key={n.id} action={<><Button size="sm" variant="ghost" disabled={!!busy} onClick={() => void answer(n, who, false)}>Not this one</Button> <Button size="sm" variant="primary" loading={busy === n.id} onClick={() => void answer(n, who, true)}>Let them read it</Button></>}>{crm.member(who)?.name ?? "Someone"} asked to read this email.</Notice>;
  })}</>;
}

/* ---------------- one message ---------------- */
function useDark(): boolean {
  const get = () => typeof document !== "undefined" && (document.documentElement.dataset.theme === "dark" || !!document.querySelector('[data-theme="dark"]'));
  const [dark, setDark] = useState(get);
  useEffect(() => {
    const o = new MutationObserver(() => setDark(get()));
    o.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => o.disconnect();
  }, []);
  return dark;
}
function Message({ m, index, startOpen, interactionId, onForward }: { m: ThreadMessage; index: number; startOpen: boolean; interactionId: Id; onForward(): void }) {
  const crm = useCrm();
  const [fetching, setFetching] = useState<string | null>(null);
  const toast = useToast();
  const dark = useDark();
  const [open, setOpen] = useState(startOpen);
  const [images, setImages] = useState(false);
  const [quotes, setQuotes] = useState(false);
  const [height, setHeight] = useState(120);
  const frame = useRef<HTMLIFrameElement>(null);
  const body = useMemo(() => ({ html: m.html ?? "", text: m.text }), [m]);
  const folds = useMemo(() => foldsQuotes(body, index), [body, index]);
  // a plain email is just text, so it sits on the page; only one with its own design gets its white paper
  const srcDoc = useMemo(() => { const doc = emailSrcDoc(body, { images, dark, hideQuotes: folds && !quotes }); return body.html ? doc : doc.replace("background:#ffffff", "background:transparent"); }, [body, images, dark, folds, quotes]);
  const fit = () => {
    // same-origin srcdoc without scripts: Kanbo can measure it, the email can't run anything.
    // Measured from nothing: a page is never shorter than its frame, so a tall frame would stay tall.
    const f = frame.current, doc = f?.contentDocument;
    if (!f || !doc?.documentElement) return;
    f.style.height = "0px";
    const h = Math.min(20_000, Math.max(24, doc.documentElement.scrollHeight + 2));
    f.style.height = `${h}px`; setHeight(h);
  };
  // the pane changed width: the text wraps differently
  useEffect(() => {
    if (!open || !frame.current?.parentElement || typeof ResizeObserver === "undefined") return;
    let width = 0;
    const o = new ResizeObserver(([e]) => { const w = Math.round(e.contentRect.width); if (width && w !== width) fit(); width = w; });
    o.observe(frame.current.parentElement);
    return () => o.disconnect();
  }, [open]);
  const openFile = async (a: ThreadMessage["attachments"][number]) => {
    if (fetching) return;
    setFetching(a.id);
    try { await openReceived(crm.backend, { interactionId, messageId: m.id }, a); }
    catch (e) { toast.error(errorText(e, "That file didn't open. Try again.")); }
    finally { setFetching(null); }
  };
  const names = (xs: { name: string; email: string }[]) => xs.map((a) => a.name || a.email).join(", ");
  const from = m.from.name || m.from.email || "Unknown sender";
  return (
    <section className="kce-msg" data-open={open || undefined}>
      <button type="button" className="kce-msg-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="kce-msg-who"><b>{from}</b>{open ? <span className="kce-quiet">to {names(m.to) || "nobody"}{m.cc.length ? `, cc ${names(m.cc)}` : ""}</span> : <span className="kce-quiet">{m.text.replace(/\s+/g, " ").trim().slice(0, 160)}</span>}</span>
        <time dateTime={m.at} className="kce-num">{whenLabel(m.at)}</time>
      </button>
      {open && (
        <div className="kce-msg-body">
          {!!body.html && !images && hasRemoteContent(body.html) && <p className="kce-images">Images are hidden so the sender can't track you. <button type="button" className="kce-link" onClick={() => setImages(true)}>Show images</button></p>}
          <iframe ref={frame} title={`Email from ${from}`} className="kce-frame" data-html={!!body.html || undefined} style={{ height }} srcDoc={srcDoc} sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox" referrerPolicy="no-referrer"
            onLoad={() => { fit(); window.setTimeout(fit, 400); }} />
          {!startOpen && <button type="button" className="kce-msg-forward kce-link" onClick={onForward}>Forward this one</button>}
          {folds && <button type="button" className="kce-quotes" aria-expanded={quotes} onClick={() => setQuotes(!quotes)}><Icon name="more" size={14} />{quotes ? "Hide quoted text" : "Show quoted text"}</button>}
          {m.attachments.length > 0 && (
            <ul className="kce-files">{m.attachments.map((a) => (
              <li key={a.id}><button type="button" className="kce-file" aria-label={`${opensHere(a.mime) ? "Open" : "Download"} ${a.name}`} aria-busy={fetching === a.id || undefined} onClick={() => void openFile(a)}>
                {fetching === a.id ? <span className="kspin" aria-hidden="true" /> : <Icon name="paperclip" size={13} />}<b>{a.name}</b><span>{formatSize(a.size)}</span></button></li>))}
            </ul>)}
        </div>
      )}
    </section>
  );
}
