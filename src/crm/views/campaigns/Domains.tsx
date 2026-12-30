/* ============================================================
   KANBO CRM — Campaigns' settings: the domains email is sent from.
   Each needs a few DNS records, which somebody else often puts in: so
   every one can be copied by itself, all of them go in one message, and
   what's been found shows here without anybody asking.
   ============================================================ */
import { useCallback, useEffect, useRef, useState } from "react";
import type { Brand, DnsRecord, SendingDomain } from "../../../../supabase/functions/_shared/campaigns/types";
import { num } from "../../../../supabase/functions/_shared/campaigns/words";
import { isPublicDomain } from "../../../../supabase/functions/_shared/crm/sync";
import { Button, IconButton, Sheet } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import { useCrm } from "../../data/store";
import { RelTime, useConfirm } from "../../kit";
import { errorText } from "../email/lib";
import { Block, Field, Note, escapeTo } from "../settings/bits";
import { listed, State, useCopy, useRun, type PartProps } from "./Settings.bits";

const LOOK_EVERY = 30_000, LOOK_FOR = 10 * 60_000, THREE_DAYS = 72 * 3_600_000;
/** From this many people on, the big mail services want the last record too, and a campaign without it is stopped (_shared/campaigns/checks.ts). */
const MANY = 5_000;

/** What somebody typed or pasted, as the domain and what's before the @: "News <news@x.example>", "https://www.x.example/", "x.example". Null: neither an address nor a domain. */
export function readAddress(text: string): { box: string; domain: string } | null {
  const t = text.trim().replace(/^.*<([^<>]+)>$/, "$1").replace(/^mailto:/i, "").trim().toLowerCase(), at = t.lastIndexOf("@"), box = at < 0 ? "" : t.slice(0, at);
  if (at >= 0 && !/^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/.test(box)) return null;
  let domain = (at < 0 ? t.replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/[/?#].*$/, "") : t.slice(at + 1)).replace(/\.+$/, "");
  if (/[^\x20-\x7e]/.test(domain)) { try { domain = new URL(`http://${domain}`).hostname; } catch { return null; } }     // (letters with accents are written another way in DNS)
  return domain.length <= 253 && /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/.test(domain) ? { box, domain } : null;
}

const GROUPS: { what: DnsRecord["what"]; title: string }[] = [
  { what: "signature", title: "Show that the email is really from you" },
  { what: "bounces", title: "Bring back what couldn’t be delivered" },
  { what: "policy", title: "Says what to do with email that only pretends to be from you" },
];
const FOUND: Record<DnsRecord["state"], { tone: "ok" | "wait" | "bad"; words: string }> = {
  found: { tone: "ok", words: "Found" }, missing: { tone: "wait", words: "Not found yet" }, wrong: { tone: "bad", words: "Something else is there" }, unknown: { tone: "wait", words: "Couldn’t look" },
};
/** It was there once, or it wouldn't be broken. */
const GONE = { tone: "bad", words: "Not there any more" } as const;
const needed = (d: SendingDomain) => d.records.filter((r) => !r.optional), left = (d: SendingDomain) => needed(d).filter((r) => r.state !== "found");
/** Two policies, and mail services go by neither. One of their own is as good as ours. */
const twoPolicies = (r: DnsRecord) => r.what === "policy" && r.state === "wrong" && (r.found?.match(/v=DMARC1/gi)?.length ?? 0) > 1;
const policyThere = (r: DnsRecord) => r.what === "policy" && r.state === "wrong" && !twoPolicies(r), noPolicy = (d: SendingDomain) => d.records.find((r) => r.what === "policy" && (r.state === "missing" || twoPolicies(r)));
/** The commonest mistake: their DNS puts the domain on the end of every name by itself, so it's in there twice. What was found is then that name (domains.ts), and this is the part to take off. */
const twice = (r: DnsRecord): string | null => (r.state === "wrong" && r.found?.toLowerCase().startsWith(`${r.name.toLowerCase()}.`) ? r.found.slice(r.name.length) : null);

/** One message for whoever looks after the website: what's still to do, and what usually goes wrong. */
export function domainLetter(d: SendingDomain): string {
  const todo = d.records.filter((r) => r.state !== "found" && !policyThere(r)), all = todo.length ? todo : d.records;
  const one = (r: DnsRecord, i: number) => [`${i + 1}. ${r.type}`, `   Name: ${r.name}`, ...(twoPolicies(r) ? ["   (There are two of these now, and mail services go by neither. Take one of them out.)"] : [
    `   Value: ${r.value}`, ...(r.priority !== undefined ? [`   Priority: ${r.priority}`] : []),
    ...(twice(r) ? [`   (It’s in there now as ${r.found}. Only its name has to change: take ${twice(r)} off the end.)`] : r.state === "wrong" && r.found ? [`   (There now: ${r.found}. This goes in its place.)`] : []),
    ...(r.optional ? ["   (Only if there’s no TXT record at that name yet. There must never be two.)"] : [])])].join("\n");
  return [
    "Hello,", "",
    d.state === "broken" ? `Our newsletters can’t be sent from ${d.domain} any more, because something in its DNS has changed. Could you put ${all.length === 1 ? "this record" : "these records"} back?`
      : `${d.state === "ready" ? `We send our newsletters from ${d.domain}.` : `We’re setting up ${d.domain} to send our newsletters.`} Could you ${all.every(twoPolicies) ? "put this right in" : `add ${all.length === 1 ? "this record" : "these records"} to`} its DNS?`,
    `${all.length === 1 ? "It doesn’t" : "They don’t"} change our website, or the email we already get.`, "",
    all.map(one).join("\n\n"), "",
    "Two things that often go wrong:",
    "- Some DNS providers add the domain to the end of a name by themselves. If yours does, leave it off, or it’s in there twice.",
    "- If yours can put a record behind a proxy, leave that off for these.", "",
    "Thank you.",
  ].join("\n");
}

export function Domains({ setup, reload, admin, onAdd }: PartProps & { onAdd(): void }) {
  const list = setup.domains;
  return (
    <Block id="domains" title="Sending domains" body="The part after the @ in the address your email comes from. It needs a few records in its DNS, once, so that mail services believe it’s you."
      action={admin && list.length > 0 && <Button size="sm" icon="plus" onClick={onAdd}>Add a domain</Button>}>
      {!list.length ? (
        <div className="kcm-s-empty"><p>There’s none yet, so nothing can be sent.</p>{admin && <Button icon="plus" onClick={onAdd}>Add a domain</Button>}</div>
      ) : <ul className="kcx-plain kcm-s-domains">{list.map((d) => <li key={d.id}><DomainCard given={d} brands={setup.brands.filter((b) => b.domainId === d.id && !b.archivedAt)} many={setup.contacts >= MANY} admin={admin} reload={reload} /></li>)}</ul>}
    </Block>
  );
}

function DomainCard({ given, brands, many, admin, reload }: { given: SendingDomain; brands: Brand[]; /** enough people for the last record to matter */ many: boolean; admin: boolean; reload(): void }) {
  const crm = useCrm(), toast = useToast(), confirm = useConfirm(), copy = useCopy(), [busy, run] = useRun();
  const [fresh, setFresh] = useState<SendingDomain | null>(null), [open, setOpen] = useState<boolean | null>(null), [said, setSaid] = useState("");
  // what a check found is newer than what the page was read with, until the page has been read again
  const d = fresh && Date.parse(fresh.checkedAt ?? "") >= (Date.parse(given.checkedAt ?? "") || 0) ? fresh : given, todo = left(d), policy = noPolicy(d), none = !d.records.length, show = !none && (open ?? d.state !== "ready");
  const looking = useRef(false), backend = useRef(crm.backend);
  backend.current = crm.backend;

  const took = useCallback((now: SendingDomain, was: SendingDomain["state"]) => {
    setFresh(now);
    if (now.state === was) return;
    if (now.state === "ready") toast.success(`${now.domain} is ready to send from.`);
    reload();
  }, [reload, toast]);
  const check = async () => {
    if (looking.current) return;
    looking.current = true; setSaid("");
    const got = await run("check", (b) => b.mktCheckDomain(d.id), "It couldn’t be checked. Try again in a minute.");
    looking.current = false;
    if (!got) return;
    took(got.ok, d.state);
    const n = left(got.ok).length;
    setSaid(got.ok.state === "ready" ? "Checked. Everything’s there." : n ? `Checked. ${num(n)} still to come.` : "Checked. They’re all there, and it’s being confirmed. That takes a few minutes.");
  };
  // until it's ready, and while somebody's looking, it looks by itself
  useEffect(() => {
    if (!admin || d.state === "ready") return;
    const until = Date.now() + LOOK_FOR;
    const t = window.setInterval(() => {
      if (Date.now() > until) { window.clearInterval(t); return; }
      if (document.visibilityState !== "visible" || looking.current) return;
      looking.current = true;
      backend.current.mktCheckDomain(d.id).then((now) => took(now, d.state), () => { /* the button says why, if it goes on */ }).finally(() => { looking.current = false; });
    }, LOOK_EVERY);
    return () => window.clearInterval(t);
  }, [admin, d.id, d.state, took]);

  const remove = async () => {
    if (brands.length) { toast.error(`${listed(brands.map((b) => b.name))} ${brands.length === 1 ? "is sent from it. Give it" : "are sent from it. Give them"} another domain first.`); return; }
    if (!(await confirm({ title: `Remove ${d.domain}?`, body: "Nothing can be sent from it any more. Its records can then be taken out of the DNS.", action: "Remove it", danger: true }))) return;
    if (await run("remove", (b) => b.mktRemoveDomain(d.id), "It wasn’t removed. Try again.")) { toast.success(`${d.domain} removed.`); reload(); }
  };
  const old = d.state === "waiting" && Date.now() - Date.parse(d.createdAt) > THREE_DAYS;
  return (
    <article className="kcm-s-domain" id={`domain-${d.id}`} aria-label={d.domain}>
      <header>
        <h3>{d.domain}</h3>
        {d.state === "ready" ? <State tone="ok">Ready</State> : d.state === "broken" ? <State tone="bad">Stopped working</State> : <State tone="wait">{none ? "Not finished" : todo.length ? `Waiting for ${num(todo.length)} ${todo.length === 1 ? "record" : "records"}` : "Being confirmed"}</State>}
        <span className="kcm-s-domain-acts">
          {d.state === "ready" && <Button size="sm" variant="ghost" aria-expanded={show} onClick={() => setOpen(!show)}>{show ? "Hide its records" : "Show its records"}</Button>}
          {admin && <Button size="sm" variant={d.state === "ready" ? "ghost" : "secondary"} icon="refresh" loading={busy === "check"} onClick={() => void check()}>Check again</Button>}
          {admin && <IconButton size="sm" icon="trash" label={`Remove ${d.domain}`} disabled={!!busy} onClick={() => void remove()} />}
        </span>
      </header>
      <p className="kcx-hint">{brands.length ? `${listed(brands.map((b) => b.name))} ${brands.length === 1 ? "is" : "are"} sent from it. ` : "No brand is sent from it yet. "}{d.checkedAt && <>Checked <RelTime iso={d.checkedAt} />.</>}</p>
      {said && <p className="kcx-hint" role="status">{said}</p>}
      {none && <Note tone="warn">The sending service didn’t answer when it was added, so its records aren’t here yet. {admin ? "Press “Check again” to get them." : "An owner or admin can get them with “Check again”."}</Note>}
      {d.state === "broken" && (todo.length ? <Note tone="error">It worked, and then {todo.length === 1 ? "a record went" : "some of its records went"} or changed. Nothing is sent from it until {todo.length === 1 ? "that’s" : "they’re"} back.</Note>
        : <Note tone="warn">Something in its DNS had gone or changed. It’s all there again, and being confirmed, which mostly takes a few minutes. Nothing is sent from it until then.</Note>)}
      {old && !none && <Note tone="warn">{todo.length ? "It’s been more than three days. Look at each record next to what’s in the DNS, letter by letter: most often the domain is in the name twice." : "It’s been more than three days, and it still isn’t confirmed. Ask Kanbo to look at it."}</Note>}
      {d.state === "ready" && policy && <Note tone={many ? "warn" : undefined}>{twoPolicies(policy) ? <>There are two {policy.type} records at {policy.name}, and mail services go by neither. Until one of them is taken out,</> : <>Its last record isn’t there, the {policy.type} at {policy.name}. Without it,</>} nothing can go to {num(MANY)} people or more at once: the big mail services would turn it away.</Note>}
      {(show || (d.state === "ready" && policy)) && (
        <>
          {(d.state === "waiting" || todo.length > 0 || policy) && (
            <div className="kcm-s-how">
              {d.state === "waiting" && <p>{todo.length ? "Put these in where your domain’s DNS is looked after: usually where you bought it, or with whoever made your website. They’re mostly found within minutes, and can take a few hours. They don’t change your website or your own email." : "They’re all there. Now it’s being confirmed, which mostly takes a few minutes."}</p>}
              {(todo.length > 0 || policy) && <Button size="sm" icon="copy" onClick={() => void copy(domainLetter(d), "The message")}>Copy it all for whoever looks after it</Button>}
            </div>
          )}
          {show && <Records d={d} />}
          {show && todo.length > 0 && <p className="kcx-hint">Some DNS providers add your domain to the end of a name by themselves. If yours does, leave that part off, or it’s in there twice.</p>}
        </>
      )}
    </article>
  );
}

function Records({ d }: { d: SendingDomain }) {
  const copy = useCopy();
  return (
    <table className="kcm-s-records">
      <caption className="sr-only">DNS records for {d.domain}</caption>
      <thead><tr><th scope="col">Type</th><th scope="col">Name</th><th scope="col">Value</th><th scope="col">There now</th></tr></thead>
      {GROUPS.map((g) => {
        const rows = d.records.filter((r) => r.what === g.what);
        return rows.length > 0 && (
          <tbody key={g.what}>
            <tr className="kcm-s-group"><th colSpan={4} scope="rowgroup">{g.title}{rows.every((r) => r.optional) && <small>needed to write to {num(MANY)} people or more</small>}</th></tr>
            {rows.map((r) => {
              // a policy of their own is fine: what matters is that there's never a second one
              const own = policyThere(r), end = twice(r), two = twoPolicies(r), f = own ? { tone: "ok" as const, words: "You have your own" } : two ? { tone: "bad" as const, words: "There are two" } : end ? { tone: "bad" as const, words: "Its name isn’t right" } : d.state === "broken" && r.state === "missing" && !r.optional ? GONE : FOUND[r.state];
              return (
                <tr key={`${r.type} ${r.name}`} data-state={own ? "found" : r.state}>
                  <th scope="row">{r.type}{r.priority !== undefined && <small>priority {r.priority}</small>}</th>
                  <td data-th="Name"><span><code>{r.name}</code><IconButton size="sm" icon="copy" label={`Copy the name of ${r.type} ${r.name}`} onClick={() => void copy(r.name, "The name")} /></span></td>
                  <td data-th="Value"><span><code>{r.value}</code><IconButton size="sm" icon="copy" label={`Copy the value of ${r.type} ${r.name}`} onClick={() => void copy(r.value, "The value")} /></span></td>
                  <td data-th="There now"><State tone={f.tone}>{f.words}</State>{r.found && r.state === "wrong" && !end && <code className="kcm-s-instead">{r.found}</code>}{own && <small>Leave it as it is, and don’t add this one.</small>}{two && <small>Mail services go by neither. Take one of them out.</small>}{end && <small>The domain is in it twice: take {end} off the end.</small>}</td>
                </tr>
              );
            })}
          </tbody>
        );
      })}
    </table>
  );
}

/** Asked for as an address, because that's what people know, and kept exactly as it is: a changed domain starts again with nobody trusting it. */
export function AddDomain({ onClose, onAdded, onRefused }: { onClose(): void; onAdded(d: SendingDomain, box: string): void; /** it may be on the list all the same, without its records */ onRefused(): void }) {
  const crm = useCrm(), [text, setText] = useState(""), [error, setError] = useState<string | null>(null), [busy, setBusy] = useState(false), field = useRef<HTMLInputElement>(null);
  const read = readAddress(text);
  const add = async () => {
    if (busy) return;
    const bad = !read ? (text.trim() ? "That isn’t an address. It looks like news@northwind.example." : "Type the address first.") : isPublicDomain(read.domain) ? `Nobody can send newsletters from ${read.domain}. Use an address on your own website’s domain.` : null;
    if (bad || !read) { setError(bad); field.current?.focus(); return; }
    setBusy(true); setError(null);
    try { onAdded(await crm.backend.mktAddDomain(read.domain), read.box); } catch (e) { setError(errorText(e, "It wasn’t set up. Try again.")); setBusy(false); onRefused(); }
  };
  const close = () => { if (!busy) onClose(); };
  return (
    <Sheet open onClose={close} label="Add a domain" title="Add a domain" width={480} initialFocus={field}
      footer={<><Button onClick={close} disabled={busy}>Cancel</Button><Button variant="primary" loading={busy} onClick={() => void add()}>Get its records</Button></>}>
      <form className="kcx-form" onSubmit={(e) => { e.preventDefault(); void add(); }} onKeyDown={escapeTo(close, !text.trim())}>
        <Field label="What address do your newsletters come from now?" error={error} hint={read && !error ? <>The domain is <strong>{read.domain}</strong>.</> : "Keep it the same, so mail services go on trusting it."}>
          {(p) => <input {...p} ref={field} className="kfield" type="text" inputMode="email" autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="news@northwind.example" value={text} onChange={(e) => { setText(e.target.value); setError(null); }} />}
        </Field>
        <p className="kcx-hint">Never sent any? Make up an address on a part of your own domain, like hello@news.northwind.example. Your everyday email stays apart from it, and replies can still come to it.</p>
        {busy && <p className="kcx-hint" role="status">Asking for its records. This takes a few seconds.</p>}
      </form>
    </Sheet>
  );
}
