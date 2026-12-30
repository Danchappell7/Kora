/* ============================================================
   KANBO CRM — Campaigns: one person. What they've agreed to and
   unsubscribed from, with its proof, their details, what they got and
   what happened. Nobody here can subscribe them again: only they can, on
   their own page.
   ============================================================ */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { Brand, CampaignSetup, ContactConsent, ContactDetail, ContactField, ContactRow, Person } from "../../../../supabase/functions/_shared/campaigns/types";
import { num, people } from "../../../../supabase/functions/_shared/campaigns/words";
import { formatDay } from "../../../../supabase/functions/_shared/crm/time";
import { parseNumber } from "../../../../supabase/functions/_shared/crm/values";
import { useToast } from "../../../components/Toast";
import { Button, Icon, IconButton, Pill, Sheet, Toggle } from "../../../components/primitives";
import type { CrmBackend } from "../../data/backend";
import { useCrm } from "../../data/store";
import { DatePicker, Menu, RelTime, Skeleton, useConfirm } from "../../kit";
import { addressesIn } from "../../lib/addresses";
import { CrmLink } from "../../router";
import { Check, Choices, Field, Note, escapeTo } from "../settings/bits";
import { TYPED } from "./importJob";
import { useLate, useStay, wordsOf } from "./Rules";
import "./people.css";

/* ------------------------------ where somebody stands, in a few words ------------------------------ */
export interface Standing { tone: "ok" | "neutral" | "warn" | "signal"; words: string }
export const theirName = (p: Person): string => `${p.firstName} ${p.lastName}`.trim() || p.email;
/** Why nothing at all reaches them; null when something can. */
export function stopped(c: ContactRow): Standing | null {
  switch (c.state) {
    case "bounced": return { tone: "warn", words: "Address doesn’t work" };
    case "complained": return { tone: "signal", words: "Reported spam" };
    case "blocked": return { tone: "neutral", words: "Never to be emailed" };
    case "moved": return { tone: "neutral", words: "Old address" };
    default: return c.stopped ? { tone: "neutral", words: "Stopped everything" } : null;
  }
}
export function standing(c: ContactRow, brandId: number): Standing {
  const said = c.brands[brandId];
  return stopped(c) ?? (said === "subscribed" ? { tone: "ok", words: "Can get emails" } : said ? { tone: "neutral", words: "Unsubscribed" } : { tone: "warn", words: "Hasn’t agreed" });
}
export const brandsOf = (setup: CampaignSetup): Brand[] => setup.brands.filter((b) => !b.archivedAt);
const list = (names: string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);

/** What the database writes down about somebody, in the words used everywhere else. */
const DID: Record<string, string> = { "said no": "Unsubscribed", "said yes again": "Subscribed again", complained: "Reported an email as spam", "changed address": "Changed their address" };
const BASIS = { consent: "They asked for it", soft_opt_in: "They’re a customer, and could say no when they gave their address", company: "They’re a company" } as const;
/** The proof, as somebody would say it if they were asked. */
export function proofOf(k: ContactConsent): string {
  const from = k.source ? `“${k.source.name}”` : null, typed = !!k.source?.name.startsWith(TYPED);
  if (k.status === "subscribed") return k.how === "page" ? "Agreed on their own preferences page." : k.how === "hand" ? `Added by hand${from ? `: ${from}` : ""}.` : k.how === "door" ? `Came in from ${from ?? "another system"}.` : typed ? "Typed in by somebody here." : `In the file ${from ?? "somebody imported"}.`;
  switch (k.how) {
    case "page": return "Unsubscribed on their preferences page.";
    case "one_click": return "Pressed Unsubscribe in their email app.";
    case "reply": return "Asked to stop in a reply.";
    case "complaint": return "Reported an email as spam.";
    case "hand": return `Unsubscribed by somebody here${from ? `, in ${from}` : ""}.`;
    case "door": return `Unsubscribed through ${from ?? "another system"}.`;
    default: return typed ? "Unsubscribed before: somebody here typed it in." : `Unsubscribed before: it was in the file ${from ?? "somebody imported"}.`;
  }
}

/* ------------------------------ "Unsubscribe people…" ------------------------------ */
const BATCH = 1000, few = (all: string[]) => `${all.slice(0, 3).join(", ")}${all.length > 3 ? ` and ${num(all.length - 3)} more` : ""}`;
/** Marks them, and gives back the ones that weren't written down: the answer says how many were, and halving finds which. */
async function mark(backend: CrmBackend, emails: string[], brandId: number | null): Promise<string[]> {
  const kept = await backend.mktSayNo(emails, brandId), half = Math.ceil(emails.length / 2);
  if (kept >= emails.length) return [];
  return kept ? [...(await mark(backend, emails.slice(0, half), brandId)), ...(await mark(backend, emails.slice(half), brandId))] : emails;
}
/** Marks one person, or everybody whose address is typed or pasted here. It's for good on this side, so it says so first. */
export function SayNo({ setup, who, brandId, onClose, onDone }: { setup: CampaignSetup; /** missing: they're asked for */ who?: { emails: string[]; name: string }; brandId?: number | null; onClose(): void; onDone(): void }) {
  const crm = useCrm(), toast = useToast(), all = brandsOf(setup), one = setup.oneCompany && all.length > 1;
  const brands = one ? all.slice(0, 1) : all;
  const [text, setText] = useState(""), [scope, setScope] = useState<string>(String((brandId && brands.find((b) => b.id === brandId)?.id) || (brands.length === 1 ? brands[0].id : brands.length ? "" : "all")));
  const [busy, setBusy] = useState(false), [done, setDone] = useState(0), [error, setError] = useState<string | null>(null), [odd, setOdd] = useState<string | null>(null), box = useRef<HTMLTextAreaElement>(null);
  const read = useMemo(() => (who ? { good: who.emails, bad: [] } : addressesIn(text, scope !== "all")), [who, text, scope]), n = read.good.length, clean = !text.trim() || !!who;
  const save = async () => {
    if (busy) return;
    if (!n) { setOdd(read.bad.length ? `Email can’t be sent to ${few(read.bad)}. Put ${read.bad.length === 1 ? "it" : "them"} right first.` : "Put at least one address in."); box.current?.focus(); return; }
    if (!scope) { setError("Choose what to unsubscribe them from."); return; }
    setBusy(true); setError(null); setOdd(null);
    let at = 0; const left: string[] = [];
    try {
      for (; at < n; at += BATCH) { left.push(...(await mark(crm.backend, read.good.slice(at, at + BATCH), scope === "all" ? null : Number(scope)))); setDone(Math.min(n, at + BATCH)); }
      const kept = n - left.length, rest = [...left, ...read.bad];
      if (kept) onDone();
      if (!rest.length) { toast.success(`${who ? who.name : people(n)} won’t ${scope === "all" ? "be emailed again" : `get ${one ? "any more campaigns" : `campaigns from ${all.find((b) => String(b.id) === scope)?.name ?? "it"}`}`}`); onClose(); return; }
      // one that nobody wrote down doesn't go when the sheet does
      setBusy(false); setText(rest.join("\n")); (who ? setError : setOdd)(`${kept ? (kept === 1 ? "The other one is unsubscribed. " : `The other ${num(kept)} are unsubscribed. `) : ""}Nothing is written down for ${few(rest)}: email can’t be sent there.${who ? "" : ` Put ${rest.length === 1 ? "it" : "them"} right, or close this.`}`); box.current?.focus();
    } catch (e) { setBusy(false); setError(at ? `${num(at)} of ${num(n)} are unsubscribed, the rest aren’t. ${wordsOf(e)} Press the button again to go on.` : wordsOf(e)); if (at) onDone(); }
  };
  const key = (e: KeyboardEvent<HTMLElement>) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void save(); } else escapeTo(onClose, clean && !busy)(e); }, title = who ? `Unsubscribe ${who.name}` : "Unsubscribe people";
  return (
    <Sheet open onClose={() => { if (!busy) onClose(); }} label={title} title={title} width={520} initialFocus={who ? undefined : box as never}
      footer={<><Button variant="ghost" disabled={busy} onClick={onClose}>{done ? "Close" : "Cancel"}</Button><Button variant="primary" loading={busy} onClick={() => void save()}>{n > 1 ? `Unsubscribe ${people(n)}` : "Unsubscribe them"}</Button></>}>
      <div className="kcm-p-form" onKeyDown={key}>
        {!who && (
          <Field label="Their addresses" error={odd} hint={!n && !read.bad.length ? "One or many, typed or pasted from anywhere. Somebody who isn’t in Contacts is kept too, so that no import can subscribe them." : <span role="status">{[n === 1 ? "1 address" : n ? `${num(n)} addresses` : "", read.bad.length ? `Email can’t be sent to ${few(read.bad)}` : ""].filter(Boolean).join(". ")}</span>}>
            {(p) => <textarea {...p} ref={box} className="kfield" rows={4} spellCheck={false} autoCapitalize="off" value={text} onChange={(e) => { setText(e.target.value); setError(null); setOdd(null); }} />}
          </Field>
        )}
        <Choices label="Unsubscribe them from" value={scope} onChange={(v) => { setScope(v); setError(null); }} options={[
          ...brands.map((b) => ({ value: String(b.id), title: one ? "Campaigns, from all your brands" : `Campaigns from ${b.name}`, body: one ? `${list(all.map((x) => x.name))} are one company, so whoever unsubscribes from one unsubscribes from all. Emails somebody here writes to them still go.` : "Emails somebody here writes to them still go." })),
          { value: "all", title: "Everything", body: "Campaigns, sequences and group emails, from everybody here." },
        ]} />
        <Note>Only they can subscribe again, on their own preferences page. No import, and nobody here, can do it for them.</Note>
        {busy && n > BATCH && <p className="kcm-p-hint" role="status">{num(done)} of {num(n)}</p>}
        {error && <p className="kcm-p-error" role="alert">{error}</p>}
      </div>
    </Sheet>
  );
}

/* ------------------------------ the panel ------------------------------ */
export function ContactPanel({ id, setup, reload, onClose, onChanged }: { id: number; setup: CampaignSetup; reload(): void; onClose(): void; /** their row as it is now; null: they've been forgotten */ onChanged(id: number, row: ContactRow | null): void }) {
  const crm = useCrm(), late = useLate<ContactDetail>(`c${id}`, () => crm.backend.mktContact(id), 0), d = late.data, c = d?.contact;
  const tell = useRef(onChanged), dirty = useRef(false), confirm = useConfirm();
  tell.current = onChanged;
  useEffect(() => { if (c) tell.current(c.id, c); }, [c]);
  const leave = async () => { if (!dirty.current || await confirm({ title: "Leave without saving?", body: "What you’ve changed in their details isn’t saved yet.", action: "Leave", cancel: "Stay" })) onClose(); };
  return (
    <Sheet open side="right" width={500} onClose={() => void leave()} label={c ? theirName(c) : "One person"} title={c ? theirName(c) : "One person"}>
      {late.error ? <div className="kcm-p-panel"><Note tone="error">{late.error} <button type="button" className="kck-link" onClick={late.again}>Try again</button></Note></div>
        : !d || !c ? <Skeleton kind="text" rows={8} label="Reading what we know about them" />
          : <Person_ key={c.id} d={d} setup={setup} again={late.again} reload={reload} onDirty={(on) => { dirty.current = on; }} onGone={() => { dirty.current = false; onChanged(c.id, null); onClose(); }} />}
    </Sheet>
  );
}

function Part({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return <section {...useStay<HTMLElement>()} className="kcm-p-part" aria-label={title}><div className="kcm-p-part-head"><h3>{title}</h3>{action}</div>{children}</section>;
}

function Person_({ d, setup, again, reload, onDirty, onGone }: { d: ContactDetail; setup: CampaignSetup; again(): void; reload(): void; onDirty(on: boolean): void; onGone(): void }) {
  const crm = useCrm(), toast = useToast(), confirm = useConfirm(), c = d.contact, off = stopped(c);
  const [no, setNo] = useState<{ brandId: number | null } | null>(null), [busy, setBusy] = useState(""), brands = setup.brands.filter((b) => !b.archivedAt || d.consents.some((k) => k.brandId === b.id));
  const act = async (what: string, fn: () => Promise<unknown>, said?: string) => { if (busy) return; setBusy(what); try { await fn(); if (said) toast.success(said); return true; } catch (e) { toast.error(wordsOf(e)); return false; } finally { setBusy(""); } };
  const copy = async (words: string, said: string) => { try { await navigator.clipboard.writeText(words); toast.success(said); } catch { toast.error("Your browser didn’t let Kanbo copy it. Try again."); } };
  const link = () => act("link", async () => { const url = await crm.backend.mktPreferencesLink(c.id); await copy(url, "Their link is copied. Send it to them yourself."); });
  const forget = async () => {
    if (!(await confirm({ title: `Forget ${theirName(c)}?`, body: <>Their details, what they agreed to and what they did are deleted for good, and it can’t be undone. We keep a coded note of their address, so that no import can bring them back.</>, action: "Forget them", danger: true, typed: "forget" }))) return;
    if (await act("forget", () => crm.backend.mktForget(c.id), `${c.email} is forgotten`)) onGone();
  };
  const saidNo = c.stopped || d.consents.some((k) => k.status === "unsubscribed");
  return (
    <div className="kcm-p-panel">
      <div className="kcm-p-who">
        <span className="kcm-p-mail">{c.email}</span>
        <IconButton icon="copy" size="sm" label="Copy their address" onClick={() => void copy(c.email, "Address copied")} />
      </div>
      {off && <Note tone={c.state === "complained" ? "error" : "warn"}>{c.state === "bounced" ? "Nothing reaches them: emails to this address come back. If it was changed, import them again with the new one." : c.state === "complained" ? "They reported an email as spam, so nothing goes to them any more." : c.state === "blocked" ? "They’re on a list of people who are never to be emailed." : c.state === "moved" ? "They’ve changed their address, so nothing goes to this one. The new one is in Contacts too." : "They asked for everything to stop, so nothing here goes to them: no campaigns, no sequences, no group emails."}</Note>}

      <Part title="What they’ve agreed to" action={<Button size="sm" onClick={() => setNo({ brandId: null })}>Unsubscribe them…</Button>}>
        <ul className="kcm-p-said">
          {brands.map((b) => {
            const k = d.consents.find((x) => x.brandId === b.id);
            return (
              <li key={b.id}>
                <div className="kcm-p-said-head"><strong>{b.name}</strong>{k?.status === "subscribed" ? <Pill tone="ok" icon="check">Agreed</Pill> : k ? <Pill tone="neutral" icon="x">Unsubscribed</Pill> : <Pill tone="warn">Hasn’t agreed</Pill>}</div>
                {k ? (
                  <>
                    <p>{proofOf(k)} <RelTime iso={k.status === "subscribed" ? k.agreedAt ?? k.at : k.at} mode="date" />{k.status === "subscribed" && !k.agreedAt ? " is when we heard: when they agreed isn’t known." : ""}</p>
                    {k.status === "subscribed" && k.source && <p>{k.source.basis ? `${BASIS[k.source.basis]}.` : ""}{k.source.told ? <> They were told: {/^[“"]/.test(k.source.told) ? k.source.told : `“${k.source.told}”`}</> : ""}</p>}
                  </>
                ) : <p>They won’t get campaigns from it until they agree.</p>}
              </li>
            );
          })}
          {!brands.length && <li><p>There are no brands yet. Make one in Settings.</p></li>}
        </ul>
        {saidNo && c.state === "ok" && <p className="kcm-p-hint">Only they can subscribe again. If they ask you to, <button type="button" className="kck-link kcm-p-inline" disabled={busy === "link"} onClick={() => void link()}>copy the link to their preferences page</button> and send it to them.</p>}
      </Part>

      <Details c={c} fields={setup.fields} onDirty={onDirty} onSaved={again} />

      <Part title="Lists" action={<AddToList setup={setup} ids={[c.id]} had={d.lists.map((l) => l.id)} onDone={() => { again(); reload(); }} label="Add to a list…" />}>
        {d.lists.length ? <ul className="kcm-p-chips">{d.lists.map((l) => (
          <li key={l.id} className="kcm-p-pick"><span className="kcm-p-pick-name">{l.name}</span><button type="button" className="kcm-p-pick-x" aria-label={`Take them off ${l.name}`} title="Take off" onClick={() => void act("list", () => crm.backend.mktChangeList(l.id, { remove: [c.id] })).then((ok) => { if (ok) { again(); reload(); } })}><Icon name="x" size={12} sw={1.75} /></button></li>
        ))}</ul> : <p className="kcm-p-hint">On no list.</p>}
      </Part>

      <Part title="Campaigns they got">
        {d.campaigns.length ? <ul className="kcm-p-got">{d.campaigns.map((x) => (
          <li key={x.id}><CrmLink to={{ page: "campaigns", id: String(x.id), view: "report" }}>{x.name}</CrmLink>
            <span>{x.status !== "sent" ? { queued: "Waiting to go", sending: "Going out now", failed: "Couldn’t be sent", skipped: "Left out", unsure: "It may have gone" }[x.status] : <><RelTime iso={x.at} mode="date" />{x.bouncedAt ? ", came back" : x.clickedAt ? ", clicked" : x.openedAt ? ", opened" : ""}{x.unsubscribedAt ? ", then unsubscribed" : ""}</>}</span></li>
        ))}</ul> : <p className="kcm-p-hint">None yet.</p>}
      </Part>

      {d.log.length > 0 && <Part title="What happened">
        <ul className="kcm-p-log">{d.log.map((l, i) => <li key={i}><RelTime iso={l.at} mode="date" /><span>{DID[l.what] ?? l.what}{l.brandId ? `, ${setup.brands.find((b) => b.id === l.brandId)?.name ?? "a brand"}` : ""}{l.by ? `, by ${l.by === crm.me.id ? "you" : crm.member(l.by)?.name ?? "somebody who has left"}` : ""}</span></li>)}</ul>
      </Part>}
      <p className="kcm-p-hint">Here since {formatDay(c.createdAt.slice(0, 10))}.</p>
      {setup.can === "admin" && <Button variant="danger" size="sm" icon="trash" loading={busy === "forget"} onClick={() => void forget()}>Forget this person…</Button>}
      {no && <SayNo setup={setup} who={{ emails: [c.email], name: theirName(c) }} brandId={no.brandId} onClose={() => setNo(null)} onDone={again} />}
    </div>
  );
}

/* ------------------------------ their details ------------------------------ */
type Values = Record<string, string | boolean>;
const valuesOf = (c: ContactRow, fields: ContactField[]): Values => ({ $first: c.firstName, $last: c.lastName, ...Object.fromEntries(fields.map((f) => { const v = c.attrs[f.key]; return [f.key, f.type === "checkbox" ? v === true : v === null || v === undefined ? "" : String(v)]; })) });
function Details({ c, fields, onDirty, onSaved }: { c: ContactRow; fields: ContactField[]; onDirty(on: boolean): void; onSaved(): void }) {
  const crm = useCrm(), toast = useToast(), was = useMemo(() => valuesOf(c, fields), [c, fields]);
  const [v, setV] = useState(was), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), [bad, setBad] = useState<string | null>(null), had = useRef(was);
  if (had.current !== was) { const old = had.current; had.current = was; setV((x) => Object.fromEntries(Object.keys(was).map((k) => [k, x[k] === old[k] || x[k] === undefined ? was[k] : x[k]]))); }   // read again: what's typed here stays
  const changed = Object.keys(was).filter((k) => v[k] !== was[k]), dirty = changed.length > 0, tell = useRef(onDirty);
  tell.current = onDirty;
  useEffect(() => { tell.current(dirty); return () => tell.current(false); }, [dirty]);
  const put = (k: string, x: string | boolean) => { setV((o) => ({ ...o, [k]: x })); setBad(null); setError(null); };
  const save = async () => {
    if (busy || !dirty) return;
    const attrs: Person["attrs"] = {}, patch: Partial<Pick<ContactRow, "firstName" | "lastName" | "attrs">> = {};
    for (const k of changed) {
      if (k === "$first") { patch.firstName = String(v[k]).trim(); continue; }
      if (k === "$last") { patch.lastName = String(v[k]).trim(); continue; }
      const f = fields.find((x) => x.key === k), t = v[k];
      if (!f) continue;
      if (typeof t === "boolean") attrs[k] = t;
      else if (!t.trim()) attrs[k] = null;
      else if (f.type === "number") { const n = parseNumber(t); if (!n) { setBad(k); return; } attrs[k] = n.n; }
      else attrs[k] = t.trim();
    }
    if (Object.keys(attrs).length) patch.attrs = attrs;
    setBusy(true); setError(null);
    try { await crm.backend.mktSaveContact(c.id, patch); toast.success("Saved"); onSaved(); } catch (e) { setError(wordsOf(e)); } finally { setBusy(false); }
  };
  const track = async (on: boolean) => { try { await crm.backend.mktSaveContact(c.id, { noTracking: on }); onSaved(); } catch (e) { toast.error(wordsOf(e)); } };
  return (
    <Part title="Details">
      <form className="kcm-p-details" onSubmit={(e) => { e.preventDefault(); void save(); }} onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void save(); } }}>
        <Field label="First name">{(p) => <input {...p} className="kfield" maxLength={100} autoComplete="off" value={String(v.$first)} onChange={(e) => put("$first", e.target.value)} />}</Field>
        <Field label="Last name">{(p) => <input {...p} className="kfield" maxLength={100} autoComplete="off" value={String(v.$last)} onChange={(e) => put("$last", e.target.value)} />}</Field>
        {fields.map((f) => f.type === "checkbox"
          ? <div key={f.key} className="kcm-p-wide"><Check checked={v[f.key] === true} onChange={(on) => put(f.key, on)}>{f.label}</Check></div>
          : <Field key={f.key} label={f.label} error={bad === f.key ? "That isn’t a number." : null}>{(p) => f.type === "date"
            ? <DayField id={p.id} label={f.label} value={String(v[f.key] ?? "")} onChange={(x) => put(f.key, x)} />
            : <input {...p} className="kfield" autoComplete="off" inputMode={f.type === "number" ? "decimal" : undefined} maxLength={1000} value={String(v[f.key] ?? "")} onChange={(e) => put(f.key, e.target.value)} />}</Field>)}
        {error && <p className="kcm-p-error kcm-p-wide" role="alert">{error}</p>}
        {dirty && <div className="kcm-p-wide kcm-p-acts"><Button type="submit" size="sm" variant="primary" loading={busy}>Save</Button><Button size="sm" variant="ghost" disabled={busy} onClick={() => { setV(was); setBad(null); setError(null); }}>Undo</Button></div>}
      </form>
      <Toggle checked={c.noTracking} onChange={(on) => void track(on)} label="Don’t count their opens and clicks" description="For somebody who asked not to be followed. Their emails go without the counting." />
    </Part>
  );
}
export function DayField({ id, label, value, onChange, none = "No day" }: { id: string; label: string; value: string; onChange(v: string): void; none?: string }) {
  const [open, setOpen] = useState(false), btn = useRef<HTMLButtonElement>(null), d = /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : null;
  return (
    <>
      <button ref={btn} id={id} type="button" className="kck-select kck-select-full" aria-haspopup="dialog" aria-expanded={open} aria-label={`${label}: ${d ? formatDay(d) : none.toLowerCase()}`} onClick={() => setOpen(true)}><span className={d ? undefined : "kck-quiet"}>{d ? formatDay(d) : value || none}</span><Icon name="chevronDown" size={12} sw={1.75} /></button>
      <DatePicker value={d} label={label} anchorRef={btn} open={open} onClose={() => setOpen(false)} clearable onChange={(x) => { onChange(x ? x.slice(0, 10) : ""); setOpen(false); }} />
    </>
  );
}

/* ------------------------------ onto a list ------------------------------ */
export function AddToList({ setup, ids, had = [], label, onDone }: { setup: CampaignSetup; ids: number[]; /** the lists they're on already */ had?: number[]; label: string; onDone(): void }) {
  const crm = useCrm(), toast = useToast(), btn = useRef<HTMLButtonElement>(null), nameBox = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false), [name, setName] = useState<string | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), begun = useRef<number | null>(null);
  const lists = setup.audiences.filter((a) => a.kind === "list");
  const add = async (id: number, to: string) => { const r = await crm.backend.mktChangeList(id, { add: ids }); toast.success(r.added ? `${people(r.added)} added to ${to}` : `${ids.length === 1 ? "They’re" : "They’re all"} on ${to} already`); onDone(); };
  const make = async () => {
    const t = (name ?? "").trim();
    if (!t) { setError("Give it a name."); nameBox.current?.focus(); return; }
    setBusy(true); setError(null);
    // made once, even when putting them on it fails: pressing again goes on from there
    try { begun.current = await crm.backend.mktSaveAudience({ ...(begun.current ? { id: begun.current } : {}), name: t, kind: "list", rules: null }); await add(begun.current, t); begun.current = null; setName(null); } catch (e) { setError(wordsOf(e)); } finally { setBusy(false); }
  };
  return (
    <>
      <Button ref={btn} size="sm" variant="secondary" loading={busy && name === null} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(true)}>{label}</Button>
      <Menu anchorRef={btn} open={open} onClose={() => setOpen(false)} label="Lists" align="end" items={[
        ...lists.map((l) => ({ id: String(l.id), label: l.name, icon: "list" as const, hint: l.people === null ? undefined : num(l.people), checked: had.includes(l.id) || undefined, disabled: had.includes(l.id),
          onSelect: () => { setOpen(false); setBusy(true); void add(l.id, l.name).catch((e) => toast.error(wordsOf(e))).finally(() => setBusy(false)); } })),
        { id: "new", label: "New list…", icon: "plus" as const, divider: lists.length > 0, onSelect: () => { begun.current = null; setOpen(false); setError(null); setName(""); } },
      ]} />
      {name !== null && (
        <Sheet open onClose={() => { if (!busy) setName(null); }} label="New list" title="New list" width={420}
          footer={<><Button variant="ghost" disabled={busy} onClick={() => setName(null)}>Cancel</Button><Button variant="primary" loading={busy} onClick={() => void make()}>{ids.length ? `Make it with ${people(ids.length)}` : "Make the list"}</Button></>}>
          <form className="kcm-p-form" onSubmit={(e) => { e.preventDefault(); void make(); }}><Field label="Name" error={error}>{(p) => <input {...p} ref={nameBox} data-autofocus="" className="kfield" value={name} maxLength={200} autoComplete="off" onChange={(e) => { setName(e.target.value); setError(null); }} />}</Field></form>
        </Sheet>
      )}
    </>
  );
}
