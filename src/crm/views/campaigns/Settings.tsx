/* ============================================================
   KANBO CRM — Campaigns' settings (/crm/campaigns/settings): brands,
   sending domains, who may write and send, what unsubscribing stops, where
   people came in, and this month's emails. What's still to do before the first
   campaign comes first, until it's done. Owners and admins change things
   here; anybody else who's in Campaigns can look. Only their own Canva is
   everybody's to connect.
   ============================================================ */
import { useCallback, useEffect, useRef, useState } from "react";
import type { CampaignSetup, SendingDomain, Uuid } from "../../../../supabase/functions/_shared/campaigns/types";
import { num, people } from "../../../../supabase/functions/_shared/campaigns/words";
import { Button, Icon, Meter } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import { useCrm } from "../../data/store";
import { MemberChip, PickList, Pop } from "../../kit";
import { CrmLink, go } from "../../router";
import { errorText } from "../email/lib";
import { Block, Choices, Note } from "../settings/bits";
import { Brands, BrandSheet } from "./Brands";
import { AddDomain, Domains } from "./Domains";
import { Doors, Files, NewDoor } from "./Doors";
import { halfIn } from "./campaignModel";
import { brandNeeds, listed, liveBrands, useChosen, type PartProps } from "./Settings.bits";
import { useCanva } from "./useCanva";
import "./settings.css";

type Open = { what: "brand"; id: number | null } | { what: "domain" } | { what: "door" };

/** `openId`: the brand to open */
export function CampaignSettings({ setup, reload, openId }: { setup: CampaignSetup; reload(): void; openId?: number }): JSX.Element {
  const admin = setup.can === "admin", toast = useToast();
  const [open, setOpen] = useState<Open | null>(null), [typed, setTyped] = useState("");
  const there = openId !== undefined && setup.brands.some((b) => b.id === openId);
  const now: Open | null = open ?? (there ? { what: "brand", id: openId! } : null);
  const shut = useCallback(() => { setOpen(null); if (openId !== undefined) go({ page: "campaigns", tab: "settings" }, { replace: true }); }, [openId]);
  const added = (d: SendingDomain, box: string) => {
    setTyped(box); shut(); setSeek(d.id); reload();
    toast.success(d.state === "ready" ? `${d.domain} is ready to send from.` : `Next, put the records for ${d.domain} in its DNS.`);
  };
  // to its records, as soon as they're on the page
  const [seek, setSeek] = useState<number | null>(null);
  useEffect(() => {
    const at = seek === null ? null : document.getElementById(`domain-${seek}`);
    if (at) { at.scrollIntoView({ block: "start" }); setSeek(null); }
  }, [seek, setup]);
  const part: PartProps = { setup, reload, admin }, brand = now?.what === "brand" ? setup.brands.find((b) => b.id === now.id) ?? null : null;
  return (
    <div className="kcm-s kcx-main">
      {!admin && <><Canva /><Note>Only an owner or admin can change these.</Note></>}
      {admin && <Ready {...part} onOpen={setOpen} />}
      {/* while there's none of them, the steps above say it all */}
      {(setup.brands.length > 0 || !admin) && <Brands {...part} onOpen={(id) => setOpen({ what: "brand", id })} />}
      {(setup.domains.length > 0 || !admin) && <Domains {...part} onAdd={() => setOpen({ what: "domain" })} />}
      <People {...part} />
      <Files {...part} />
      <Doors {...part} onAdd={() => setOpen({ what: "door" })} />
      {admin && <Canva />}
      <Month {...part} />
      {now?.what === "brand" && (now.id === null || brand) && <BrandSheet key={now.id ?? "new"} brand={brand} setup={setup} admin={admin} typed={typed} onClose={shut} onSaved={reload} onAddDomain={() => setOpen({ what: "domain" })} />}
      {now?.what === "domain" && admin && <AddDomain onClose={shut} onAdded={added} onRefused={reload} />}
      {now?.what === "door" && admin && <NewDoor setup={setup} onClose={shut} onMade={reload} />}
    </div>
  );
}

/* ------------------------------ before the first one ------------------------------ */
/** What's left before anything can be sent, in the order that wastes the least time: the DNS can take hours, so it's first. Gone once a brand is ready. */
function Ready({ setup, onOpen }: PartProps & { onOpen(o: Open): void }) {
  const brands = liveBrands(setup), needs = brands.map((b) => brandNeeds(b, setup.domains));
  // (a domain that's broken once worked, so this isn't the first time either: what's wrong shows where it is)
  if (needs.some((n) => !n.length) || setup.month.sent > 0 || setup.domains.some((d) => d.state === "broken")) return null;
  // the brand that's nearest to it
  const at = needs.reduce((best, n, i) => (n.length < (needs[best]?.length ?? 99) ? i : best), 0), b = brands[at], left = needs[at] ?? ["domain", "company", "noes"];
  const ready = setup.domains.some((d) => d.state === "ready"), waiting = setup.domains.some((d) => d.state === "waiting"), look = () => document.getElementById("domains")?.scrollIntoView({ block: "start" });
  const steps: { done: boolean; title: string; body: string; act?: { words: string; run(): void } }[] = [
    { done: ready, title: "Set up the domain it’s sent from", body: ready ? "" : waiting ? "Its records are still being looked for. You can go on with the rest meanwhile." : "It needs records in your DNS, which can take a few hours to be found. So start here.", act: setup.domains.length ? { words: "See its records", run: look } : { words: "Add a domain", run: () => onOpen({ what: "domain" }) } },
    { done: !!b && !left.some((n) => n === "domain" || n === "address" || n === "company"), title: b ? `Finish ${b.name}` : "Add your brand", body: b ? "Who it’s from, how it looks, and your company’s name and address." : "Its name, how its emails look, and who they’re from.", act: { words: b ? "Open it" : "Add a brand", run: () => onOpen({ what: "brand", id: b?.id ?? null }) } },
    { done: !!b?.noesIn, title: "Import everybody who’s unsubscribed", body: "The list of them from where you sent before. Or say, in the brand, that nobody ever has.", act: { words: "Import contacts", run: () => go({ page: "campaigns", tab: "contacts", id: "import" }) } },
  ];
  const next = steps.findIndex((s) => !s.done && !(s === steps[0] && waiting));
  return (
    <Block title="Before the first campaign" id="ready">
      <ol className="kcm-s-steps">
        {steps.map((s, i) => (
          <li key={i} data-done={s.done || undefined}>
            <span className="kcm-s-step-n" aria-hidden="true">{s.done ? <Icon name="check" size={13} sw={2.25} /> : i + 1}</span>
            <div><strong>{s.title}{s.done && <span className="sr-only"> (done)</span>}</strong>{!s.done && s.body && <span>{s.body}</span>}</div>
            {!s.done && s.act && <Button size="sm" variant={i === next ? "primary" : "secondary"} onClick={s.act.run}>{s.act.words}</Button>}
          </li>
        ))}
      </ol>
    </Block>
  );
}

/* ------------------------------ who, and what unsubscribing stops ------------------------------ */
interface Team { writers: Uuid[]; senders: Uuid[]; oneCompany: boolean }
const teamOf = ({ writers, senders, oneCompany }: CampaignSetup): Team => ({ writers, senders, oneCompany });
const without = (xs: Uuid[], id: Uuid) => xs.filter((x) => x !== id);
const allow = (id: Uuid, to: "write" | "send" | "none") => (t: Team): Team => ({ ...t, writers: to === "write" ? [...without(t.writers, id), id] : without(t.writers, id), senders: to === "send" ? [...without(t.senders, id), id] : without(t.senders, id) });

function People({ setup, reload, admin }: PartProps) {
  const crm = useCrm(), toast = useToast(), [adding, setAdding] = useState(false), add = useRef<HTMLButtonElement>(null), search = useRef<HTMLInputElement>(null);
  // the three go together in one call, so they're kept together. But only what's chosen here is changed, on top of what's there by then:
  // a page that's been open for a while would otherwise give back a right that somebody else has taken away since
  const [t, choose, busy] = useChosen<Team>(teamOf(setup), setup, async (mine) => {
    try { await crm.backend.mktSavePeople(mine(teamOf(await crm.backend.mktSetup()))); reload(); } catch (e) { toast.error(errorText(e, "That wasn’t saved. Try again.")); throw e; }
  });
  const boss = (id: Uuid) => { const m = crm.member(id); return m?.role === "owner" || m?.role === "admin"; };
  const chosen = [...new Set([...t.senders, ...t.writers])].filter((id) => { const m = crm.member(id); return m && m.role !== "guest" && !boss(id); }).sort((a, b) => (crm.member(a)?.name ?? "").localeCompare(crm.member(b)?.name ?? ""));
  const team = crm.members.filter((m) => m.role === "member" && !chosen.includes(m.id)).sort((a, b) => a.name.localeCompare(b.name)), brands = liveBrands(setup);
  return (
    <>
      <Block id="people" title="Who may write and send" body="Owners and admins can do everything here. Nobody else sees Campaigns at all, until you choose them."
        action={admin && team.length > 0 && <Button ref={add} size="sm" icon="plus" aria-haspopup="dialog" aria-expanded={adding} onClick={() => setAdding(true)}>Add somebody</Button>}>
        {chosen.length ? (
          <ul className="kcx-plain kcm-s-rows" aria-busy={busy || undefined}>
            {chosen.map((id) => {
              const name = crm.member(id)?.name ?? "";
              return (
                <li key={id} className="kcm-s-person"><MemberChip id={id} />
                  {admin ? <select id={`kcm-may-${id}`} className="kfield" data-size="sm" aria-label={`What ${name} may do`} value={t.senders.includes(id) ? "send" : "write"} onChange={(e) => choose(allow(id, e.target.value as "write" | "send" | "none"))}>
                    <option value="write">May write</option><option value="send">May write and send</option><option value="none">Nothing: take them off</option>
                  </select> : <span>{t.senders.includes(id) ? "May write and send" : "May write"}</span>}
                </li>
              );
            })}
          </ul>
        ) : <p className="kcm-s-none">{team.length ? "Nobody else, so far." : "Everybody on the team is an owner or admin."}</p>}
        <p className="kcx-hint">Writing is campaigns, contacts and audiences. Sending is also pausing and stopping, and downloading people.</p>
        {/* only who can be added: picking somebody who may send already would take that away from them */}
        {admin && <Pop open={adding && team.length > 0} anchorRef={add} onClose={() => setAdding(false)} label="Add somebody" initialFocus={search} align="end" width="min(300px, calc(100vw - 16px))">
          <PickList label="Who may write" placeholder="Search teammates" inputRef={search} items={team.map((m) => ({ id: m.id, label: m.name, keywords: m.email, content: <MemberChip id={m.id} /> }))} onPick={(i) => { choose(allow(i.id, "write")); setAdding(false); window.setTimeout(() => document.getElementById(`kcm-may-${i.id}`)?.focus(), 0); }} onSubmit={() => setAdding(false)} />
        </Pop>}
      </Block>
      {brands.length > 0 && <Block id="noes" title="When somebody unsubscribes" body={brands.length < 2 ? "It makes no difference while there’s one brand." : undefined}>
        <Choices label="What it stops" value={t.oneCompany ? "all" : "one"} disabled={!admin} onChange={(v) => choose((x) => ({ ...x, oneCompany: v === "all" }))} options={[
          { value: "all", title: "Every brand", body: "Right when they all belong to one company. Somebody who unsubscribes from one hears from none of them, unless they say on the page that it’s only about that one." },
          { value: "one", title: "Only that brand", body: "Only right when each brand is a company of its own, with its own customers. Somebody who unsubscribes from one goes on hearing from the others." },
        ]} />
        {admin && brands.length > 1 && <p className="kcx-hint">A change counts from now on. Whoever has unsubscribed already stays as they are.</p>}
        <p className="kcx-hint">Either way they can choose “all emails” instead, and then your sales emails stop too. Those have <CrmLink className="kcx-link" to={{ page: "settings", section: "email" }}>a list of their own</CrmLink>.</p>
      </Block>}
    </>
  );
}

/* ------------------------------ their own Canva ------------------------------ */
/** Nothing at all where it can't be connected. */
function Canva() {
  const canva = useCanva(), { data, connected, waiting } = canva;
  if (!data?.ready) return null;
  return (
    <Block id="canva" title="Canva" body={connected ? `Connected${data.name ? ` as ${data.name}` : ""}. Your designs are under “Choose from Canva”, in a new campaign and in the designer.` : "Connect your own, and choose from your designs in a new campaign or in the designer. Kanbo can look at them, and can’t change anything there."}
      action={connected ? <Button size="sm" onClick={() => void canva.leave()}>Disconnect</Button> : <Button size="sm" loading={canva.busy} onClick={() => void canva.connect()}>{waiting ? "Open Canva again" : "Connect to Canva"}</Button>}>
      {waiting ? <p className="kcx-hint" role="status">Canva is open in another tab. Connect it there and this page carries on by itself.</p> : canva.error && !connected && <Note tone="error">{canva.error}</Note>}
      <p className="kcx-hint">Only you can see your designs here: everybody connects their own. Powered by Canva.</p>
    </Block>
  );
}

/* ------------------------------ this month ------------------------------ */
function Month({ setup }: PartProps) {
  const { sent, allowance, stopsAt, waiting } = setup.month, left = Math.max(0, stopsAt - sent), short = waiting > left, over = Math.max(0, sent - allowance);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { setNow(new Date()); }, [setup]);
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });
  const stuck = setup.sources.filter(halfIn);
  return (
    <Block id="month" title="This month">
      <div className="kcm-s-month">
        <p><strong>{num(sent)}</strong> {sent === 1 ? "email" : "emails"} sent, of the {num(allowance)} your price includes.{waiting ? ` ${num(waiting)} more ${waiting === 1 ? "is" : "are"} waiting to go.` : ""}</p>
        <Meter value={sent} max={Math.max(stopsAt, 1)} marker={stopsAt > allowance ? allowance : undefined} height={6} tone={sent >= stopsAt ? "signal" : sent + waiting > allowance ? "warn" : "accent"} label={`Emails sent this month: ${num(sent)} of the ${num(stopsAt)} it stops at`} />
        <p className="kcx-hint">{stopsAt > allowance ? `Sending stops at ${num(stopsAt)}, so a mistake can’t cost you much. ` : "Sending stops there. "}It starts again on {next}.</p>
      </div>
      {over > 0 && sent < stopsAt && <Note tone="warn">That’s {num(over)} over what’s included. Ask Kanbo what the rest costs, or for a bigger number.</Note>}
      {short && <Note tone="warn">{left ? `Only ${num(left)} can still go this month, and ${people(waiting)} ${waiting === 1 ? "is" : "are"} waiting.` : "Nothing more can go this month."} Ask Kanbo to raise where it stops.</Note>}
      {stuck.length > 0 && <Note tone="warn">{listed(stuck.map((s) => `“${s.name}”`))} {stuck.length === 1 ? "is" : "are"} only partly in, and holds up what’s waiting.</Note>}
      <p className="kcx-hint">{people(setup.contacts)} in Contacts.</p>
    </Block>
  );
}
