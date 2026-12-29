/* Settings › Email: one of your own mailboxes. What it shares, what it keeps out, its signatures and addresses, older email, and taking it out. */
import { useEffect, useRef, useState } from "react";
import type { CrmMailbox, Id, MailSignature, ShareLevel } from "../../../../supabase/functions/_shared/crm/types";
import { Button, Icon, IconButton, Meter, Pill, Sheet, Toggle } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import type { CrmBackend } from "../../data/backend";
import { useCrm, useSide } from "../../data/store";
import { MemberChip, MemberPicker, RelTime, Skeleton, TokenField, useConfirm } from "../../kit";
import { ConnectCalendar, wantsCalendar } from "../email/calendar";
import { FirstRead, needsReconnect, Reconnect, SharePicker, useLooks, useMailboxSync } from "../email/parts";
import { AddressList, KEEP_OUT, KEEP_OUT_SAYS } from "./AddressList";
import { Check, Choices, Field, Note, count, escapeTo, useInPlace, useSave } from "./bits";
import { signaturesOf, wordsOf } from "./signatures";
import { textToMailHtml } from "../../../../supabase/functions/_shared/crm/mailHtml";

export const SHARE_SAY: Record<ShareLevel, string> = { metadata: "Shares who and when", subject: "Shares subject lines", full: "Shares everything" };

/* ------------------------------------------------------------------ one mailbox */

export function Mailbox({ mailbox: m }: { mailbox: CrmMailbox }) {
  const crm = useCrm();
  const toast = useToast();
  const [busy, save] = useSave();
  const { failed, done, retry } = useMailboxSync();
  useLooks(); // (its calendar being on its way is noted in the tab Google came back to)
  const [open, setOpen] = useState(false), [removing, setRemoving] = useState(false);
  const error = failed.find((f) => f.id === m.id)?.error ?? m.error;
  const put: Put = (patch) => save((b) => b.saveMailbox({ id: m.id, mailAccountId: m.mailAccountId ?? "", ...patch }));
  const sync = async () => {
    // (one that got nowhere is told by when it was last checked, which hasn't moved. That's read first: this page's own copy may be from a few checks ago)
    const read = await save(async (b) => ({ was: (await b.boot(m.workspaceId)).mailboxes.find((x) => x.id === m.id), now: await b.syncMailbox(m.id) }));
    if (!read) { void crm.act.model(async () => undefined).catch(() => undefined); return; } // (if its sign-in has run out, the card then says so, with Connect again)
    const { was, now } = read, at = (x?: CrmMailbox) => Date.parse(x?.lastSyncAt ?? "") || 0;
    if (now.progress < 100 && !now.olderTo) toast.toast(`Kanbo is still reading ${m.address} for the first time: ${now.progress}% so far. Emails show as they're found.`, "info");
    else if (at(now) === at(was)) toast.toast(`Kanbo couldn't finish checking ${m.address} just now. It looks again every few minutes.`, "info");
    else toast.success(`${m.address} is up to date`);
  };
  return (
    <div className="kcx-card">
      <div className="kcx-card-head">
        <button type="button" className="kcx-disclose kcx-card-title" aria-expanded={open} onClick={() => setOpen((v) => !v)}><Icon name={open ? "chevronDown" : "chevronRight"} size={14} /><strong>{m.address}</strong></button>
        <span className="kcx-card-meta">{m.enabled ? (m.progress < 100 ? (m.olderTo ? "Bringing in older email" : "Reading it for the first time") : <>{SHARE_SAY[m.share]}{m.lastSyncAt ? <>, checked <RelTime iso={notAhead(m.lastSyncAt)} /></> : ""}</>) : "Paused"}</span>
      </div>
      {error && <Note tone="error">{needsReconnect(error) ? <>Kanbo lost its connection to this mailbox, so no new email is coming in. <Reconnect mailbox={m} onBack={() => retry(m.id)} link="kcx-link" /></>
        : <>{error} <button type="button" className="kcx-link" onClick={() => retry(m.id)}>Try again</button></>}</Note>}
      {done.some((x) => x.id === m.id) && <div role="status"><Note><FirstRead mailbox={m} link="kcx-link" /></Note></div>}
      {crm.functions && wantsCalendar(m) && !error && <Note>Its calendar isn't connected, so your meetings don't show. <ConnectCalendar mailbox={m} className="kcx-link" /></Note>}
      {m.enabled && m.progress < 100 && !error && <Meter label={m.olderTo ? `Older email from ${m.address}` : `First sync of ${m.address}`} value={m.progress} tone="accent" showValue />}
      {open && (
        <div className="kcx-form kcx-card-body">
          <SharePicker value={m.share} disabled={busy} onChange={(share) => { void put({ share }); }} />
          {m.share !== "full" && (
            <Teammates label="People who can read everything" hint="They can open and read these emails, whatever the setting above." value={m.shareWith} stop="Stop sharing with" onChange={(shareWith) => put({ shareWith })} />
          )}
          <Signatures mailbox={m} busy={busy} put={put} />
          <KeepOut mailbox={m} />
          <OtherAddresses mailbox={m} />
          <Teammates label="People who can send sequences from it" hint={m.senders?.length ? "Replies still come to you, and they can't read your email. Taken off, what they have running from here pauses." : "Let a teammate put people in a sequence that sends as you. Replies come to you, and they can't read your email."} value={m.senders ?? []} stop="Stop sending by" onChange={(senders) => put({ senders })} />
          <OlderEmail mailbox={m} />
          <Toggle label="Keep this mailbox up to date" description="Off: what's here stays, nothing new comes in, and you can't send from it." checked={m.enabled} disabled={busy} onChange={(enabled) => { void put({ enabled }); }} />
          <div className="kcx-acts"><Button size="sm" icon="refresh" disabled={!m.enabled || busy} onClick={() => { void sync(); }}>Check for new email now</Button><Button size="sm" variant="ghost" icon="trash" onClick={() => setRemoving(true)}>Take it out of the CRM</Button></div>
        </div>
      )}
      {removing && <RemoveMailbox mailbox={m} onClose={() => setRemoving(false)} />}
    </div>
  );
}

type Put = (patch: Partial<Pick<CrmMailbox, "share" | "shareWith" | "signature" | "enabled" | "signatures" | "defaultSignature" | "senders">>) => Promise<CrmMailbox | undefined>;
/** The server's clock can be a moment ahead of this one: "checked in a moment" helps nobody. */
const notAhead = (iso: string) => (Date.parse(iso) > Date.now() ? new Date().toISOString() : iso);
const said = (e: unknown, or: string) => (e instanceof Error && e.message ? e.message : or);

/** Some of the team: chips, and a way to add. Guests aren't in the CRM, so they aren't offered. */
function Teammates({ label, hint, value, stop, onChange }: { label: string; hint: string; value: Id[]; /** "Stop sharing with", before a name */ stop: string; onChange(ids: Id[]): Promise<unknown> }) {
  const crm = useCrm();
  const add = useRef<HTMLButtonElement>(null);
  const [adding, setAdding] = useState(false);
  const [ids, put] = useInPlace(value, onChange);
  const shown = ids.filter((id) => crm.member(id));
  return (
    <div className="kcx-field" role="group" aria-label={label}>
      <span className="kcx-label">{label}</span>
      <div className="kcx-people">
        {shown.map((id) => <span key={id} className="kcx-person-chip"><MemberChip id={id} size={16} /><IconButton size="sm" icon="x" label={`${stop} ${crm.member(id)!.name}`} onClick={() => put(ids.filter((x) => x !== id))} /></span>)}
        <Button ref={add} size="sm" variant="ghost" icon="plus" onClick={() => setAdding(true)}>Add someone</Button>
        <MemberPicker others anchorRef={add} open={adding} onClose={() => setAdding(false)} multi value={ids} onChange={(next: Id[]) => put(next.filter((x) => x !== crm.me.id && crm.member(x)?.role !== "guest"))} />
      </div>
      <p className="kcx-hint">{hint}</p>
    </div>
  );
}

/* ------------------------------------------------------------ signatures */

const MOST = 10, LONGEST = 20_000;
function Signatures({ mailbox: m, busy, put }: { mailbox: CrmMailbox; busy: boolean; put: Put }) {
  const confirm = useConfirm();
  const { list, usual } = signaturesOf(m);
  const [open, setOpen] = useState<MailSignature | "new" | null>(null);
  const store = (next: MailSignature[], defaultSignature: string | null) => put({ signatures: next, defaultSignature, signature: wordsOf(next.find((x) => x.id === defaultSignature)) });
  const remove = async (x: MailSignature) => {
    if (!(await confirm({ title: `Delete “${x.name}”?`, body: "Emails already sent keep it.", action: "Delete", danger: true }))) return;
    const next = list.filter((y) => y.id !== x.id);
    void store(next, usual === x.id ? next[0]?.id ?? null : usual);
  };
  return (
    <div className="kcx-field" role="group" aria-label="Signatures">
      <span className="kcx-label">Signatures</span>
      <p className="kcx-hint">{list.length && !usual ? "New emails start with none. You can choose one as you write." : list.length > 1 ? "New emails start with the usual one. You can choose another as you write." : "Goes under every email you send from the CRM."}</p>
      {list.length > 0 && (
        <ul className="kcx-plain kcx-table">{list.map((x) => (
          <li key={x.id} className="kcx-access-row"><button type="button" className="kcx-open" onClick={() => setOpen(x)}>{x.name}</button><span className="kcx-clip">{wordsOf(x).split("\n").filter(Boolean).join(" · ") || "Empty"}</span>
            {x.id === usual ? <Pill tone="neutral">Usual</Pill> : <Button size="sm" variant="ghost" disabled={busy} onClick={() => { void store(list, x.id); }}>Make it the usual one</Button>}
            <IconButton size="sm" icon="trash" label={`Delete ${x.name}`} disabled={busy} onClick={() => { void remove(x); }} /></li>))}
        </ul>
      )}
      <div className="kcx-acts">
        <Button size="sm" variant="ghost" icon="plus" disabled={list.length >= MOST} onClick={() => setOpen("new")}>{list.length ? "Add another" : "Write a signature"}</Button>
        {list.length > 0 && usual && <Button size="sm" variant="ghost" disabled={busy} onClick={() => { void store(list, null); }}>Start emails with none</Button>}
      </div>
      {open && <EditSignature signature={open === "new" ? null : open} taken={list} usual={open === "new" ? !list.length : open.id === usual} onClose={() => setOpen(null)}
        onSave={(x, isUsual) => store(list.some((y) => y.id === x.id) ? list.map((y) => (y.id === x.id ? x : y)) : [...list, x], isUsual ? x.id : usual === x.id ? null : usual)} />}
    </div>
  );
}
function EditSignature({ signature: x, taken, usual, onClose, onSave }: { signature: MailSignature | null; taken: MailSignature[]; usual: boolean; onClose(): void; onSave(x: MailSignature, usual: boolean): Promise<unknown> }) {
  const crm = useCrm();
  const [id] = useState(() => x?.id ?? `s${Date.now().toString(36)}`);
  const [name, setName] = useState(x?.name ?? (taken.length ? "" : "My signature")), [html, setHtml] = useState(() => x?.html ?? (taken.length ? "" : textToMailHtml(crm.me.name)));
  const [on, setOn] = useState(usual), [busy, setBusy] = useState(false), [tried, setTried] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const twin = taken.some((y) => y.id !== x?.id && y.name.trim().toLowerCase() === name.trim().toLowerCase());
  const problem = !name.trim() ? "Give it a name, so you can tell them apart." : twin ? "You have one with this name." : null;
  const [was] = useState({ name, html, on });
  const dirty = name !== was.name || html !== was.html || on !== was.on;
  const save = async () => {
    setTried(true);
    if (problem) { field.current?.focus(); return; }
    if (html.length > LONGEST) return;
    setBusy(true);
    const ok = await onSave({ id, name: name.trim(), html }, on);
    setBusy(false);
    if (ok) onClose();
  };
  return (
    <Sheet open onClose={() => { if (!busy) onClose(); }} label={x ? `Signature: ${x.name}` : "New signature"} title={x ? "Signature" : "New signature"} width={520} initialFocus={field}
      footer={<><Button onClick={onClose} disabled={busy}>Cancel</Button><Button variant="primary" loading={busy} onClick={() => { void save(); }}>Save</Button></>}>
      <form className="kcx-form" onSubmit={(e) => { e.preventDefault(); void save(); }} onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !busy) { e.preventDefault(); void save(); } else escapeTo(onClose, !dirty)(e); }}>
        <Field label="Name" hint="Only you see this." error={tried || twin ? problem : null}>{(p) => <input {...p} ref={field} className="kfield" value={name} maxLength={60} placeholder="Short" onChange={(e) => setName(e.target.value)} />}</Field>
        <div className="kcx-field"><span className="kcx-label" aria-hidden="true">Signature</span><TokenField rich multiline label="Signature" rows={5} tokens={[]} value={wordsOf({ html })} html={html} placeholder="Your name, what you do, and where to find you" onChange={(_, next) => setHtml(next ?? "")} />{html.length > LONGEST && <p className="kcx-error" role="alert">That's too long for a signature. Take some of it out.</p>}</div>
        <Check checked={on} onChange={setOn}>Start new emails with it</Check>
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Sheet>
  );
}

/* ------------------------------------------------------------ this mailbox's own keep-out list */

function KeepOut({ mailbox: m }: { mailbox: CrmMailbox }) {
  const crm = useCrm();
  const toast = useToast();
  const confirm = useConfirm();
  const base = { id: m.id, mailAccountId: m.mailAccountId ?? "" };
  // the list never travels with the mailbox, so nobody else is sent it: a save that changes nothing gives it back to its owner
  const side = useSide<string[]>(`kcx:keep-out:${m.id}`, (b) => b.saveMailbox(base).then((x) => x.blockList ?? []));
  const [fresh, setFresh] = useState(false), [busy, setBusy] = useState(false);
  const store = async (blockList: string[], added: string[]) => {
    try {
      const kept = (await crm.backend.saveMailbox({ ...base, blockList })).blockList ?? [];
      side.set(() => kept);
      // somebody is counting on this one: it only says so when the list that came back is the one asked for
      if (kept.length !== blockList.length || blockList.some((x) => !kept.includes(x))) throw new Error("The list didn't save. Try again.");
      setFresh(added.length > 0); return true;
    } catch (e) { toast.error(said(e, "That didn't save. Try again.")); return false; }
  };
  const list = side.data ?? [];
  const clear = async () => {
    if (!(await confirm({ title: list.length === 1 ? `Take out what's here from ${list[0]}?` : "Take out what's here from everyone on this list?", body: "Emails and meetings with them that came from this mailbox leave the CRM, for good. A conversation with other people in it stays, without them. Teammates' own email stays, and nothing in the mailbox itself changes.", action: "Take it out", danger: true }))) return;
    setBusy(true);
    const more = { blockList: list, removeFiled: true };
    try { await crm.backend.saveMailbox({ ...base, ...more }); setFresh(false); toast.success("What was here from them is out"); }
    catch (e) { toast.error(said(e, "That didn't work. Try again.")); } finally { setBusy(false); }
  };
  return (
    <div className="kcx-field" role="group" aria-label={KEEP_OUT.label}>
      <span className="kcx-label">{KEEP_OUT.label}</span>
      <p className="kcx-hint">{KEEP_OUT_SAYS}</p>
      {side.state === "error" && !side.data ? <Note tone="error">{side.error} <button type="button" className="kcx-link" onClick={side.reload}>Try again</button></Note>
        : !side.data ? <Skeleton rows={1} /> : <AddressList {...KEEP_OUT} value={side.data} onChange={store} disabled={false} />}
      {list.length > 0 && <><p className="kcx-hint" role="status">{fresh ? "New email with them stays out from now on. " : ""}What's already in the CRM from them stays, unless you take it out.</p>
        <div className="kcx-acts"><Button size="sm" variant="ghost" loading={busy} onClick={() => { void clear(); }}>Remove what's already here</Button></div></>}
    </div>
  );
}

/* ------------------------------------------------------------ other addresses, older email */

function OtherAddresses({ mailbox: m }: { mailbox: CrmMailbox }) {
  const crm = useCrm();
  const [busy, setBusy] = useState(false), [got, setGot] = useState<{ address: string; name: string }[] | null>(null), [error, setError] = useState<string | null>(null);
  const others = (got ?? m.sendAs ?? []).filter((x) => x.address.toLowerCase() !== m.address.toLowerCase());
  const look = async () => {
    setBusy(true); setError(null);
    try { setGot(await crm.backend.sendAsAddresses(m.id)); } catch (e) { setError(said(e, "Those couldn't be read. Try again.")); } finally { setBusy(false); }
  };
  return (
    <div className="kcx-field" role="group" aria-label="Other addresses to send from">
      <span className="kcx-label">Other addresses to send from</span>
      {others.length > 0 && <ul className="kcx-plain kcx-tags">{others.map((x) => <li key={x.address} className="kcx-tag-plain">{x.address}</li>)}</ul>}
      <p className="kcx-hint" role="status">{others.length ? "Choose one beside From when you write an email." : got ? "Google has no others for this mailbox. Add one in Gmail's settings, under “Send mail as”, then look again." : "If Gmail lets you send as another address, such as hello@, the CRM can too."}</p>
      {error && <p className="kcx-error" role="alert">{error}</p>}
      <div className="kcx-acts"><Button size="sm" variant="ghost" icon="refresh" loading={busy} disabled={!m.enabled} onClick={() => { void look(); }}>{others.length || got ? "Look again" : "Look for them"}</Button></div>
    </div>
  );
}

const YEARS = [2, 3, 5] as const;
/** The day a number of years before today, as "2024-12-26" (the 29th of February becomes the 28th). */
export function yearsBack(n: number, now = new Date()): string {
  const y = now.getFullYear() - n, m = now.getMonth(), d = Math.min(now.getDate(), new Date(y, m + 1, 0).getDate());
  return `${y}-${String(m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}
const monthOf = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
function OlderEmail({ mailbox: m }: { mailbox: CrmMailbox }) {
  const crm = useCrm();
  const toast = useToast();
  // a little slack: "2 years" asked for yesterday isn't earlier than what's here
  const left = YEARS.filter((n) => !m.olderTo || Date.parse(yearsBack(n)) < Date.parse(m.olderTo) - 31 * 86_400_000);
  const [pick, setPick] = useState<number | null>(null);
  const years = pick && left.some((n) => n === pick) ? pick : left[0];
  const [busy, save] = useSave();
  const running = m.progress < 100;
  const go = async () => { if (years && (await save((b: CrmBackend) => b.olderEmail(m.id, yearsBack(years)).then(() => true)))) toast.success("On its way. It comes in behind the scenes, so you can carry on."); };
  return (
    <div className="kcx-field" role="group" aria-label="Older email">
      <span className="kcx-label">Older email</span>
      <p className="kcx-hint">{m.olderTo ? `Email is here back to ${monthOf(m.olderTo)}.` : "The CRM started with the last 12 months."}{left.length && !running ? " Bring in more and first contact, connections and timelines go back further." : ""}</p>
      {left.length > 0 && !running && (
        <div className="kcx-addrow"><select className="kfield" aria-label="How far back" value={years} onChange={(e) => setPick(Number(e.target.value))}>{left.map((n) => <option key={n} value={n}>{n} years, to {monthOf(yearsBack(n))}</option>)}</select>
          <Button loading={busy} disabled={!m.enabled} onClick={() => { void go(); }}>Bring it in</Button></div>
      )}
    </div>
  );
}

/** What goes with a mailbox: people part-way through a sequence it sends, and emails still waiting. */
export function goesWith(n: { sequences: string[]; people: number; waiting: number } | undefined): string | null {
  if (!n || (!n.people && !n.waiting)) return null;
  const names = n.sequences.length <= 2 ? n.sequences.join(" and ") : `${n.sequences.slice(0, 2).join(", ")} and ${n.sequences.length - 2} more`;
  return [
    n.people ? `${count(n.people, "person", "people")} part-way through ${names} ${n.people === 1 ? "stops" : "stop"} there, for good: it's the mailbox sending to them.` : "",
    n.waiting ? `${count(n.waiting, "email")} waiting to go from it ${n.waiting === 1 ? "is" : "are"} deleted.` : "",
  ].filter(Boolean).join(" ");
}
export function RemoveMailbox({ mailbox: m, onClose }: { mailbox: CrmMailbox; onClose(): void }) {
  const crm = useCrm();
  const [waiting, setWaiting] = useState<Parameters<typeof goesWith>[0]>();
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    void Promise.all([crm.backend.enrollments({}), crm.backend.outbox({ mine: m.userId === crm.me.id, limit: 500 })]).then(([people, out]) => {
      const on = people.filter((e) => e.mailboxId === m.id && (e.status === "active" || e.status === "paused"));
      setWaiting({ people: on.length, sequences: [...new Set(on.map((e) => crm.sequences.find((s) => s.id === e.sequenceId)?.name ?? "a sequence"))], waiting: out.filter((o) => o.mailboxId === m.id && o.status === "queued").length });
    }, () => { /* the words below still say what happens */ });
  }, [crm, m]);
  const lost = goesWith(waiting);
  const toast = useToast();
  const [busy, save] = useSave();
  const [history, setHistory] = useState<"keep" | "delete">("keep");
  const run = async () => { if (await save((b) => b.removeMailbox(m.id, history === "delete").then(() => true))) { toast.success(`${m.address} is out of the CRM`); onClose(); } };
  return (
    <Sheet open onClose={onClose} label={`Take out ${m.address}`} title={`Take out ${m.address}`} width={460}
      footer={<><Button onClick={onClose} disabled={busy}>Cancel</Button><Button variant="danger" loading={busy} onClick={() => { void run(); }}>Take it out</Button></>}>
      <div className="kcx-form">
        <p className="kcx-body">Nothing in the mailbox itself changes.</p>
        <Note tone="warn">
          <p><strong>Sequences it's sending end, and anything waiting to go from it is deleted.</strong> Connecting it again later doesn't bring them back.</p>
          {lost && <p role="status">{lost}</p>}
          {m.enabled && m.userId === crm.me.id && <p>Only want a pause? Switch off “Keep this mailbox up to date” instead.</p>}
        </Note>
        <Choices<"keep" | "delete"> label="What's already on your records" value={history} onChange={setHistory} options={[
          { value: "keep", title: "Keep who and when", body: "The conversations stay on the timeline of each person, company and deal. Nobody can open them any more." },
          { value: "delete", title: "Delete it all", body: "Every email and meeting that came only from this mailbox goes, for good. Connections and last contact dates are worked out again." },
        ]} />
      </div>
    </Sheet>
  );
}

