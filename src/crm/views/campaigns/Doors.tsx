/* ============================================================
   KANBO CRM — Campaigns' settings: where people came in. The files
   somebody imported, each of which can be taken back, and the other
   systems that send people by themselves, each with a key of its own.
   ============================================================ */
import { useRef, useState } from "react";
import type { Basis, Brand, CampaignSetup, ContactField, ContactSource } from "../../../../supabase/functions/_shared/campaigns/types";
import { num, people } from "../../../../supabase/functions/_shared/campaigns/words";
import { Button, Sheet } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import { useCrm } from "../../data/store";
import { RelTime, useConfirm } from "../../kit";
import { CrmLink } from "../../router";
import { errorText } from "../email/lib";
import { Block, Choices, escapeTo, Field, Note } from "../settings/bits";
import { halfIn, stopsAll } from "./campaignModel";
import { CopyLine, Failed, liveBrands, State, useCopy, useRun, type PartProps } from "./Settings.bits";

const FEW = 5;
/** the same three, in the same words, as when a file is imported (ImportContacts.tsx) */
const HOW: Record<Basis, { short: string; title: string; body(brand: string): string }> = {
  consent: { short: "They asked for it", title: "They asked for it", body: (b) => `They ticked a box, or filled in a form, for marketing emails from ${b || "the brand"}, by its name. The box wasn’t ticked for them, and they could buy or join without it.` },
  soft_opt_in: { short: "Customers", title: "They’re customers", body: (b) => `${b || "The brand"} took their address itself, while selling them something or talking about it. It only writes about things like that, and they could say no then and in every email since. Another company’s customers don’t count, even a sister company’s.` },
  company: { short: "Companies", title: "They’re companies", body: () => "Limited companies, limited liability partnerships and public bodies, at a work address. Somebody who works for themselves is a person, so they don’t belong here." },
};

/* ------------------------------ files ------------------------------ */
const nameOfBrand = (setup: CampaignSetup, id: number | null) => setup.brands.find((b) => b.id === id)?.name ?? "";
/** What it was, in a word or two. */
const kindOf = (s: ContactSource): string => (s.means === "said_no" ? "People who unsubscribed" : s.means === "never" ? "Never to be emailed" : s.means === "seen" ? "When they last clicked" : s.basis ? HOW[s.basis].short : "Not sure they agreed, so nobody was subscribed");
// (as it was then: some of them may have unsubscribed since)
const whatCame = (s: ContactSource): string => {
  const c = s.counts, bits = [c.agreed ? `${num(c.agreed)} subscribed` : "", c.saidNo ? `${num(c.saidNo)} unsubscribed` : "", c.added ? `${num(c.added)} new` : "", c.updated ? `${num(c.updated)} known already` : "", c.forgotten ? `${num(c.forgotten)} left out: they asked to be forgotten` : "", c.notAnAddressOrTwice ? `${num(c.notAnAddressOrTwice)} ${c.notAnAddressOrTwice === 1 ? "wasn’t an address, or was" : "weren’t an address, or were"} in it twice` : ""];
  return bits.filter(Boolean).join(" · ");
};

export function Files({ setup, reload, admin }: PartProps) {
  const toast = useToast(), confirm = useConfirm(), [busy, run] = useRun(), [all, setAll] = useState(false), crm = useCrm();
  const files = setup.sources.filter((s) => s.kind !== "door"), shown = all ? files : files.filter((s, i) => i < FEW || halfIn(s));
  const back = async (s: ContactSource) => {
    const brand = nameOfBrand(setup, s.brandId), yes = s.counts.agreed ?? 0;
    const sure = await confirm({
      title: `Take back “${s.name}”?`, action: "Take it back", danger: true,
      body: s.means === "people" ? `${yes ? `It subscribed ${people(yes)} to ${brand}. Once it’s taken back they get nothing from ${brand}, unless they’ve agreed on their own preferences page since.` : "Nobody was subscribed by it."} They stay in Contacts. Whoever has unsubscribed stays unsubscribed.`
        : "It counts as if it was never imported, but nobody it stopped emails to can get them again.",
    });
    if (!sure) return;
    const got = await run(`back:${s.id}`, (b) => b.mktUndoSource(s.id), "It wasn’t taken back. Try again.");
    if (got) { toast.success(got.ok ? `Taken back. ${people(got.ok)} can’t get emails from ${brand} any more.` : "Taken back."); reload(); }
  };
  return (
    <Block id="files" title="Imported files" body="What came in, and how those people agreed. One that turns out to be wrong can be taken back.">
      {!files.length ? <p className="kcm-s-none">None yet. <CrmLink className="kcx-link" to={{ page: "campaigns", tab: "contacts", id: "import" }}>Import contacts</CrmLink> to start.</p> : (
        <ul className="kcx-plain kcm-s-rows">
          {shown.map((s) => {
            const half = halfIn(s), who = s.createdBy ? crm.member(s.createdBy)?.name : undefined, came = whatCame(s), whose = stopsAll(s) ? "" : nameOfBrand(setup, s.brandId);
            return (
              <li key={s.id} className="kcm-s-source" data-off={s.offAt ? "" : undefined}>
                <div>
                  <strong>{s.name}</strong>
                  <span>{[kindOf(s), nameOfBrand(setup, s.brandId)].filter(Boolean).join(" · ")}{came && !s.offAt ? <><br />{came}</> : null}</span>
                  <span className="kcx-hint">{who ? `${s.createdBy === crm.me.id ? "You" : who}, ` : ""}<RelTime iso={s.createdAt} />{s.dated && s.means === "people" ? `. They agreed on ${s.dated.split("-").reverse().join("/")}, where a row didn’t say.` : ""}</span>
                  {half && <Note tone="warn">Only {num(s.rowsDone)} of its {num(s.rowsTotal ?? 0)} rows are in, so nothing goes out{whose && ` for ${whose}`} until it’s finished or taken back. Whoever started it can go on under <CrmLink className="kcx-link" to={{ page: "campaigns", tab: "contacts" }}>Contacts</CrmLink>.</Note>}
                </div>
                {s.offAt ? <State tone="off">Taken back</State>
                  // (what somebody began and couldn't finish is theirs to take back, too)
                  : (half ? admin || s.createdBy === crm.me.id : admin && s.means === "people") && <Button size="sm" variant="ghost" loading={busy === `back:${s.id}`} disabled={!!busy && busy !== `back:${s.id}`} onClick={() => void back(s)}>Take it back</Button>}
              </li>
            );
          })}
        </ul>
      )}
      {files.length > shown.length && <Button size="sm" variant="ghost" onClick={() => setAll(true)}>Show {num(files.length - shown.length)} more</Button>}
    </Block>
  );
}

/* ------------------------------ other systems ------------------------------ */
export const doorAddress = (): string => `${(import.meta.env.VITE_SUPABASE_URL as string | undefined) || "https://demo.kanbo.example"}/functions/v1/campaigns?action=in`;

export function Doors({ setup, reload, admin, onAdd }: PartProps & { onAdd(): void }) {
  const toast = useToast(), confirm = useConfirm(), [busy, run] = useRun(), [old, setOld] = useState(false);
  const doors = setup.sources.filter((s) => s.kind === "door"), on = doors.filter((s) => !s.offAt), off = doors.filter((s) => s.offAt);
  const close = async (s: ContactSource) => {
    if (!(await confirm({ title: `Turn off “${s.name}”?`, body: "Its key stops working at once, so nobody new comes in through it, and nobody who unsubscribes there is unsubscribed here. It can’t be turned on again: you’d make a new one. Everybody who came in stays.", action: "Turn it off", danger: true }))) return;
    if (await run(`off:${s.id}`, (b) => b.mktCloseDoor(s.id), "It wasn’t turned off. Try again.")) { toast.success(`“${s.name}” is turned off.`); reload(); }
  };
  const row = (s: ContactSource) => (
    <li key={s.id} className="kcm-s-source" data-off={s.offAt ? "" : undefined}>
      <div>
        <strong>{s.name}</strong>
        <span>{[s.basis ? HOW[s.basis].short : "", nameOfBrand(setup, s.brandId)].filter(Boolean).join(" · ")}{whatCame(s) ? <><br />{whatCame(s)}</> : null}</span>
        <span className="kcx-hint">{s.lastAt ? <>Last used <RelTime iso={s.lastAt} /></> : "Not used yet"}</span>
      </div>
      {s.offAt ? <State tone="off">Turned off</State> : admin && <Button size="sm" variant="ghost" loading={busy === `off:${s.id}`} disabled={!!busy && busy !== `off:${s.id}`} onClick={() => void close(s)}>Turn it off</Button>}
    </li>
  );
  return (
    <Block id="systems" title="Other systems" body="Your website’s sign-up form, or a booking system, can send people here by itself, and tell Kanbo when somebody unsubscribes there."
      action={admin && on.length > 0 && <Button size="sm" icon="plus" onClick={onAdd}>Connect one</Button>}>
      {on.length ? <ul className="kcx-plain kcm-s-rows">{on.map(row)}</ul> : <div className="kcm-s-empty"><p>None is connected.</p>{admin && <Button size="sm" icon="plus" onClick={onAdd}>Connect one</Button>}</div>}
      {off.length > 0 && (old ? <ul className="kcx-plain kcm-s-rows">{off.map(row)}</ul> : <Button size="sm" variant="ghost" onClick={() => setOld(true)}>{off.length === 1 ? "Show one that’s turned off" : `Show ${num(off.length)} that are turned off`}</Button>)}
    </Block>
  );
}

/** A request that works as it is, with a column of theirs in it when they have one. */
export function exampleRequest(secret: string, fields: readonly ContactField[], now: Date): string {
  const f = fields[0], value = f && (f.type === "number" ? 12 : f.type === "date" ? "2026-04-03" : f.type === "checkbox" ? true : "Leeds");
  const one = { email: "ada@acme.example", first: "Ada", last: "Lovelace", at: `${now.toISOString().slice(0, 19)}Z`, ...(f ? { attrs: { [f.key]: value } } : {}) }, no = { email: "grace@acme.example", no: true };
  return `curl -X POST '${doorAddress()}' \\\n  -H 'Authorization: Bearer ${secret}' \\\n  -H 'Content-Type: application/json' \\\n  -d '${JSON.stringify({ contacts: [one, no] }, null, 2)}'`;
}
const RULES: [code: string, words: string][] = [
  ["email", "who it is. The only one that’s always needed."],
  ["first, last", "their name."],
  ["at", "when they agreed, which isn’t always when it’s sent. It’s part of your proof, and nobody can tell later without it."],
  ["no", "true for somebody who’s unsubscribed. Send it as soon as they do. They aren’t emailed again, and nothing that’s sent here later changes that."],
  ["was", "the address they had before, when they’ve changed it. Without it, Kanbo can’t know that they’d unsubscribed under the old one."],
  ["attrs", "your own columns, by their names below."],
];
/** All of it in one message, for whoever connects the two. */
export function doorLetter(secret: string, fields: readonly ContactField[], now: Date): string {
  return [
    "This sends people to our newsletter list in Kanbo.", "", `Address: ${doorAddress()}`, `Key: ${secret}`, "(The key is a password. Keep it on a server, never in a web page or an app.)", "", "An example. Put an address of your own in it to try it out:", "", exampleRequest(secret, fields, now), "",
    "For each person:", ...RULES.filter(([c]) => c !== "attrs" || fields.length).map(([c, w]) => `- ${c}: ${w}`), ...(fields.length ? ["", `The columns: ${fields.map((f) => `${f.key} (${f.label})`).join(", ")}`] : []), "",
    "Up to 1,000 people at a time, 60 times a minute, and up to 2,000 new people a day.",
    "- If the answer is 200, they’re in. It says how many there were, and how many weren’t an email address.",
    "- If it’s 429 or 503, some of them aren’t. Wait as long as its Retry-After says, then send the same again. Nobody is added twice.",
    "- If it’s anything else, its message says what’s wrong.",
  ].join("\n");
}

/** What has to be kept as proof isn't the same for the three. */
const TOLD: Record<Basis, { label: string; hint: string; like(brand: string): string; missing: string }> = {
  consent: { label: "What do they read when they agree?", hint: "Word for word, as it is on the form. It’s kept with each person, in case anybody ever asks.", like: (b) => `Yes, email me news and offers from ${b}. I can stop at any time.`, missing: "Write down what they read when they agree. It’s your proof." },
  soft_opt_in: { label: "What are they told when you take their address?", hint: "Word for word, and how they can say no there and then. It’s kept with each person, in case anybody ever asks.", like: (b) => `${b} will email you about things like this one. Tick here if you’d rather we didn’t.`, missing: "Write down what they’re told. It’s your proof." },
  company: { label: "Where do the addresses come from?", hint: "It’s kept with each one, in case anybody ever asks.", like: (b) => `Companies that asked ${b} for a brochure on the website.`, missing: "Write down where they come from. It’s your proof." },
};

export function NewDoor({ setup, onClose, onMade }: { setup: CampaignSetup; onClose(): void; /** it's there now, whatever happens to this dialog */ onMade(): void }) {
  const crm = useCrm(), confirm = useConfirm(), copy = useCopy(), brands = liveBrands(setup), [now] = useState(() => new Date());
  const [name, setName] = useState(""), [brandId, setBrandId] = useState<number | null>(brands.length === 1 ? brands[0]!.id : null), [basis, setBasis] = useState<Basis | "">(""), [told, setTold] = useState("");
  const [bad, setBad] = useState<Partial<Record<"name" | "brand" | "basis" | "told", string>>>({}), [failed, setFailed] = useState<string | null>(null), [busy, setBusy] = useState(false), [secret, setSecret] = useState<string | null>(null), [kept, setKept] = useState(false);
  const field = useRef<HTMLInputElement>(null), form = useRef<HTMLFormElement>(null), proof = TOLD[basis || "consent"];
  const make = async () => {
    if (busy || !brands.length) return;
    const wrong = { ...(!name.trim() ? { name: "Give it a name, so you know it later." } : {}), ...(!brandId ? { brand: "Choose the brand they’re for." } : {}), ...(!basis ? { basis: "Choose one. If none of them is true, you may not write to these people." } : {}), ...(!told.trim() ? { told: proof.missing } : {}) };
    if (Object.keys(wrong).length) { setBad(wrong); window.setTimeout(() => form.current?.querySelector<HTMLElement>("[aria-invalid], [data-bad] input")?.focus(), 0); return; }
    setBusy(true); setFailed(null);
    try { const made = await crm.backend.mktNewDoor({ brandId: brandId!, name: name.trim(), basis: basis as Basis, told: told.trim() }); setSecret(made.secret); onMade(); } catch (e) { setFailed(errorText(e, "It wasn’t made. Try again.")); } finally { setBusy(false); }
  };
  const close = async () => {
    if (busy) return;
    if (secret && !kept && !(await confirm({ title: "Close without copying the key?", body: "It’s shown only this once. Without it you’d have to turn this one off and make another.", action: "Close", cancel: "Go back", danger: true }))) return;
    onClose();
  };
  const took = async (text: string, what: string) => { if (await copy(text, what)) setKept(true); };
  if (secret) {
    return (
      <Sheet open onClose={() => void close()} label={`${name.trim()}: its key`} title={name.trim()} width={640} footer={<Button variant="primary" onClick={() => void close()}>Done</Button>}>
        <div className="kcx-form">
          <Note tone="warn">Copy the key now. It’s a password, and it’s shown only this once.</Note>
          <div onCopy={() => setKept(true)}><CopyLineTaken label="The key" value={secret} onTake={(v) => void took(v, "The key")} /></div>
          <CopyLine label="Where to send people" value={doorAddress()} what="The address" />
          <div className="kcm-s-example">
            <div><span className="kcx-label">An example. Put an address of your own in it to try it out.</span><Button size="sm" variant="ghost" icon="copy" onClick={() => void took(exampleRequest(secret, setup.fields, now), "The example")}>Copy</Button></div>
            <pre tabIndex={0} aria-label="An example request">{exampleRequest(secret, setup.fields, now)}</pre>
          </div>
          <dl className="kcm-s-rules">{RULES.filter(([c]) => c !== "attrs" || setup.fields.length).map(([c, w]) => <div key={c}><dt><code>{c}</code></dt><dd>{w}</dd></div>)}</dl>
          {setup.fields.length > 0 && <p className="kcx-hint">Your columns: {setup.fields.map((f, i) => <span key={f.key}>{i > 0 && ", "}<code>{f.key}</code> ({f.label})</span>)}.</p>}
          <div className="kcx-acts"><Button icon="copy" onClick={() => void took(doorLetter(secret, setup.fields, now), "Everything")}>Copy it all for whoever connects it</Button></div>
        </div>
      </Sheet>
    );
  }
  const touched = !!(name.trim() || told.trim() || basis);
  return (
    <Sheet open onClose={() => void close()} label="Connect another system" title="Connect another system" width={560} initialFocus={field}
      footer={<><Button onClick={() => void close()} disabled={busy}>Cancel</Button><Button variant="primary" loading={busy} disabled={!brands.length} onClick={() => void make()}>Make its key</Button></>}>
      <form ref={form} className="kcx-form" onSubmit={(e) => { e.preventDefault(); void make(); }} onKeyDown={escapeTo(() => void close(), !touched)}>
        {failed && <Failed>{failed}</Failed>}
        <Field label="What is it?" error={bad.name}>{(p) => <input {...p} ref={field} className="kfield" maxLength={200} value={name} placeholder="The website’s sign-up form" onChange={(e) => { setName(e.target.value); setBad(({ name: _, ...b }) => b); }} />}</Field>
        {brands.length > 1 && <Field label="Which brand are they for?" error={bad.brand}>{(p) => <BrandSelect {...p} brands={brands} value={brandId} onChange={(id) => { setBrandId(id); setBad(({ brand: _, ...b }) => b); }} />}</Field>}
        {!brands.length && <Note tone="warn">Add a brand first: people always agree to hear from somebody.</Note>}
        <div data-bad={bad.basis ? "" : undefined}>
          <Choices<Basis | ""> label="Why may you write to the people it sends?" value={basis} onChange={(b) => { setBasis(b); setBad(({ basis: _, ...x }) => x); }} options={(Object.keys(HOW) as Basis[]).map((b) => ({ value: b, title: HOW[b].title, body: HOW[b].body(nameOfBrand(setup, brandId)) }))} />
          {bad.basis && <p className="kcx-error" role="alert">{bad.basis}</p>}
        </div>
        <Field label={proof.label} error={bad.told} hint={proof.hint}>{(p) => <textarea {...p} className="kfield" rows={3} maxLength={2000} value={told} placeholder={proof.like((brands.find((b) => b.id === brandId) ?? brands[0])?.name ?? "Northwind Studio")} onChange={(e) => { setTold(e.target.value); setBad(({ told: _, ...b }) => b); }} />}</Field>
      </form>
    </Sheet>
  );
}
function BrandSelect({ brands, value, onChange, ...p }: { id: string; brands: Brand[]; value: number | null; onChange(id: number | null): void }) {
  return <select {...p} className="kfield" value={value ?? ""} onChange={(e) => onChange(Number(e.target.value) || null)}><option value="">Choose a brand</option>{brands.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>;
}
/** CopyLine for the key, which has to know that it was taken. */
function CopyLineTaken({ label, value, onTake }: { label: string; value: string; onTake(v: string): void }) {
  return (
    <div className="kcm-s-copyline">
      <label htmlFor="kcm-s-key" className="kcx-label">{label}</label>
      <div>
        <input id="kcm-s-key" className="kfield" readOnly value={value} spellCheck={false} autoComplete="off" onFocus={(e) => e.currentTarget.select()} />
        <Button icon="copy" onClick={() => onTake(value)}>Copy the key</Button>
      </div>
    </div>
  );
}
