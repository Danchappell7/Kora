/* ============================================================
   KANBO CRM — Campaigns: every campaign with where it is and what came
   of it. What's going out first, then drafts, then what was sent. Read
   again by itself while something is on its way.
   ============================================================ */
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { num, pausedWords, people, percent, rates, statusWords } from "../../../../supabase/functions/_shared/campaigns/words";
import type { CampaignRow, CampaignSetup, Totals } from "../../../../supabase/functions/_shared/campaigns/types";
import type { MenuItem } from "../../contracts";
import { useCrm } from "../../data/store";
import { Choice, Menu, RelTime, Skeleton } from "../../kit";
import { fold } from "../../kit/base";
import { CrmLink, go } from "../../router";
import { Notice } from "../email/parts";
import { Button, Icon, IconButton, Meter, Pill } from "../email/ui";
import { asRead, brandOf, forWords, isGoing, liveBrands, PAGE, TONE, whenWords } from "./campaignModel";
import { useCampaignActions } from "./useCampaignActions";
import { useAgain, useTemplates } from "./useSetup";

const LOOK_MS = 20_000;
interface Got { rows: CampaignRow[]; more: boolean; pages: number }

/** The campaigns, a page at a time. All that's shown is read again together, so nothing slips between two pages when one is added or deleted. */
function useCampaigns() {
  const pages = useRef(1), [busy, setBusy] = useState(false);
  const side = useAgain<Got>("mkt-campaigns", async (b) => {
    const want = pages.current;
    let rows: CampaignRow[] = [], more = true;
    try {
      for (let i = 0; more && i < want; i++) {
        const next = await b.mktCampaigns({ before: rows[rows.length - 1]?.id ?? null });
        rows = rows.concat(next); more = next.length >= PAGE;
      }
    } finally { setBusy(false); }
    return { rows, more, pages: want };
  });
  const { reload } = side;
  const read = (n: number) => { if (n <= pages.current && !side.error) return; pages.current = Math.max(n, pages.current); setBusy(true); reload(); };
  const going = side.data?.rows.some(isGoing) ?? false;
  useEffect(() => {
    if (!going) return;
    const look = () => { if (document.visibilityState !== "hidden") reload(); };
    const t = window.setInterval(look, LOOK_MS);
    window.addEventListener("focus", look);
    return () => { window.clearInterval(t); window.removeEventListener("focus", look); };
  }, [going, reload]);
  return { ...side, busy, more: () => read(pages.current + 1), all: () => read(200) };
}

const GROUPS: { id: string; title: string; has(c: CampaignRow): boolean }[] = [
  { id: "going", title: "Going out", has: isGoing },
  { id: "draft", title: "Drafts", has: (c) => c.status === "draft" },
  { id: "done", title: "Sent", has: (c) => c.status === "sent" || c.status === "cancelled" },
];
/** Sending, then stopped, then waiting for its time (the soonest first); drafts by when they were last touched; sent ones newest first. */
const order = (id: string) => (a: CampaignRow, b: CampaignRow): number => {
  if (id === "draft") return b.updatedAt.localeCompare(a.updatedAt);
  if (id === "done") return (b.startedAt ?? b.finishedAt ?? b.updatedAt).localeCompare(a.startedAt ?? a.finishedAt ?? a.updatedAt);
  const rank = (c: CampaignRow) => (c.status === "paused" ? 0 : c.status === "sending" ? 1 : 2);
  return rank(a) - rank(b) || (a.sendAt ?? "").localeCompare(b.sendAt ?? "");
};

export function CampaignList({ setup, onNone }: { setup: CampaignSetup; /** there isn't one yet, so what to do first is on the page itself */ onNone(none: boolean): void }): JSX.Element {
  const list = useCampaigns(), act = useCampaignActions(), { data } = list, none = !!data && !data.rows.length;
  useTemplates();
  useEffect(() => { onNone(none); return () => onNone(false); }, [none, onNone]);
  const [q, setQ] = useState(""), [brand, setBrand] = useState("all"), find = fold(useDeferredValue(q).trim());
  const brands = setup.brands.filter((b) => !b.archivedAt || data?.rows.some((c) => c.brandId === b.id)), several = brands.length > 1;
  const shown = useMemo(() => (data?.rows ?? []).filter((c) => (brand === "all" || String(c.brandId) === brand) && (!find || find.split(/\s+/).every((w) => fold(`${c.name} ${c.subject}`).includes(w)))), [data, brand, find]);
  const picking = !!find || brand !== "all", { all, more } = list, unread = !!data?.more;
  // looking for something means looking through all of them, not only those on the page
  useEffect(() => { if (picking && unread) all(); }, [picking, unread]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!data) return list.state === "error" ? <Notice tone="error" action={<Button size="sm" onClick={list.reload}>Try again</Button>}>Your campaigns didn’t load. {list.error}</Notice> : <Skeleton rows={8} label="Loading campaigns" />;
  if (none) return <First setup={setup} />;
  const groups = GROUPS.map((g) => ({ ...g, rows: shown.filter(g.has).sort(order(g.id)) })).filter((g) => g.rows.length);
  return (
    <div aria-busy={list.busy || undefined}>
      {list.error && <Notice tone="error" action={<Button size="sm" onClick={list.reload}>Try again</Button>}>These may be a little old: they didn’t load again. {list.error}</Notice>}
      {(data.rows.length > 5 || picking || several) && (
        <div className="kcm-list-tools">
          <input className="kfield" data-size="sm" data-variant="search" type="search" aria-label="Find a campaign" placeholder="Find a campaign" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape" && q) { e.stopPropagation(); setQ(""); } }} />
          {several && <Choice label="Brand" value={brand} onChange={setBrand} options={[{ id: "all", label: "All brands" }, ...brands.map((b) => ({ id: String(b.id), label: b.name }))]} />}
          {picking && list.busy && <span className="kcm-quiet" role="status">Looking through the older ones…</span>}
        </div>
      )}
      {!groups.length ? (
        <p className="kcm-none" role="status">{list.busy ? "Looking…" : <>Nothing {find ? <>called “{q.trim()}”</> : "for that brand"}{find && brand !== "all" ? " for that brand" : ""}. <button type="button" className="kcm-link" onClick={() => { setQ(""); setBrand("all"); }}>Show them all</button></>}</p>
      ) : (
        <div className="kcm-scroll kcm-fits"><table className="kcm-table">
          <thead><tr><th scope="col">Name</th><th scope="col">Status</th><th scope="col" className="kcm-for">For</th><th scope="col">When</th><th scope="col" data-num="">Sent</th><th scope="col" data-num="" title="People who opened it, of those it reached. An estimate: some mail apps open everything by themselves.">Opened</th><th scope="col" data-num="" title="People who pressed a link, of those it reached">Clicked</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
          {groups.map((g) => (
            <tbody key={g.id}>
              <tr className="kcm-group"><th scope="rowgroup" colSpan={8}>{g.title}</th></tr>
              {g.rows.map((c) => <Row key={c.id} c={c} setup={setup} brand={several ? brandOf(setup, c.brandId)?.name : undefined} act={act} onChanged={list.reload} />)}
            </tbody>
          ))}
        </table></div>
      )}
      {data.more && !picking && <div className="kcm-more"><Button size="sm" loading={list.busy} onClick={more}>Show older ones</Button></div>}
    </div>
  );
}

function Row({ c, setup, brand, act, onChanged }: { c: CampaignRow; setup: CampaignSetup; brand?: string; act: ReturnType<typeof useCampaignActions>; onChanged(): void }) {
  const crm = useCrm(), { tz } = crm.evalCtx(), t = c.totals, r = t && rates(t), out = c.status === "sent" || c.status === "cancelled" || !!t?.sent;
  const stop = c.status === "paused" ? pausedWords(c.pausedWhy, c).title : null;
  const half = c.status === "sending" || c.status === "paused";
  const when = c.status === "draft" ? <RelTime iso={c.updatedAt} /> : c.status === "scheduled" ? (c.sendAt ? cap(whenWords(c.sendAt, tz)) : "–") : cap(whenWords(c.startedAt ?? c.sendAt ?? c.updatedAt, tz));
  const about = [brand, asRead(c.subject, setup.fields)].filter(Boolean).join(" · "), n = peopleOf(c), whom = c.audience?.include.length ? forWords(c.audience, setup) : null;
  return (
    <tr>
      <td className="kcm-name"><CrmLink to={{ page: "campaigns", id: String(c.id) }}>{c.name || "No name"}</CrmLink>
        {stop && c.pausedWhy ? <span className="kcm-why"><Icon name="alert" size={12} sw={2} /> {stop}</span> : <span className="kcm-quiet">{about || (c.status === "draft" ? "No subject yet" : "")}</span>}</td>
      <td><Pill tone={TONE[c.status]}>{statusWords(c.status)}</Pill></td>
      <td className="kcm-for" data-th="For" data-none={(!whom && n === null) || undefined}>{whom && <span title={whom}>{whom}</span>}{n !== null && <span className={whom ? "kcm-quiet" : undefined}>{people(n)}</span>}{!whom && n === null && "–"}</td>
      <td>{c.status === "draft" && <span className="kcm-quiet">Changed </span>}{when}</td>
      <td data-num="" data-th="Sent" data-none={!out || undefined}>{!out || !t ? "–" : half ? <span className="kcm-part"><span>{num(t.sent)} <span className="kcm-quiet">of {num(t.people)}</span></span><Meter value={doneOf(t)} max={t.people} tone={c.status === "paused" ? "warn" : "accent"} height={2} width={72} label={`${num(t.sent)} of ${people(t.people)}`} /></span> : num(t.sent)}</td>
      <td data-num="" data-th="Opened" data-none={!out || undefined}>{out && r ? percent(r.opened) : "–"}</td>
      <td data-num="" data-th="Clicked" data-none={!out || undefined}>{out && r ? percent(r.clicked) : "–"}</td>
      <td><RowMenu c={c} act={act} onChanged={onChanged} /></td>
    </tr>
  );
}
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** Everybody it's been settled for: sent to, left out since, or not possible. */
const doneOf = (t: Totals) => t.people - t.queued - t.sending;
/** How many it's for, once somebody has pressed the button (null: nobody has, so nobody knows). */
const peopleOf = (c: CampaignRow): number | null => (c.status === "draft" ? null : c.totals?.people || c.expected);

function RowMenu({ c, act, onChanged }: { c: CampaignRow; act: ReturnType<typeof useCampaignActions>; onChanged(): void }) {
  const anchor = useRef<HTMLButtonElement>(null), [open, setOpen] = useState(false);
  const items: MenuItem[] = [
    ...(c.totals?.sent && c.status !== "sent" ? [{ id: "report", label: "See the results so far", icon: "chart", onSelect: () => go({ page: "campaigns", id: String(c.id), view: "report" }) }] : []),
    { id: "copy", label: "Duplicate", icon: "copy", onSelect: () => void act.copy(c) },
    { id: "template", label: "Keep as a template", icon: "archive", onSelect: () => void act.template(c) },
    ...(c.status === "draft" ? [{ id: "delete", label: "Delete", icon: "trash", danger: true, divider: true, onSelect: () => void act.remove(c).then((ok) => { if (ok) onChanged(); }) }] : []),
  ];
  return <><IconButton ref={anchor} size="sm" icon="more" label={`More for ${c.name}`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)} /><Menu anchorRef={anchor} open={open} onClose={() => setOpen(false)} align="end" label={c.name} items={items} /></>;
}

/** Nothing here yet: what it's for, and the three things between now and a first campaign. */
function First({ setup }: { setup: CampaignSetup }) {
  const admin = setup.can === "admin", brand = liveBrands(setup).find((b) => b.fromEmail && setup.domains.some((d) => d.id === b.domainId && d.state === "ready"));
  const started = liveBrands(setup).length > 0;
  const steps: { done: boolean; title: string; body: string; act?: string; run(): void }[] = [
    { done: !!brand, title: "The brand it’s from", body: brand ? `${brand.name}, from ${brand.fromEmail}.` : `${started ? "Its domain isn’t ready to send from yet." : "Its name, its look and the address people see."}${admin ? "" : " An owner or admin does this."}`, act: admin ? started ? "Finish setting it up" : "Set it up" : undefined, run: () => go({ page: "campaigns", tab: "settings" }) },
    { done: setup.contacts > 0, title: "The people who’d like to hear from you", body: setup.contacts > 0 ? `${people(setup.contacts)} here so far.` : "Import a file, with who agreed and who has unsubscribed.", act: "Import contacts", run: () => go({ page: "campaigns", tab: "contacts", id: "import" }) },
    { done: false, title: "The email", body: "Start from one of ours, start from scratch, or paste one in. Nothing is sent until you say so.", act: "Make the first one", run: () => go({ page: "campaigns", id: "new" }) },
  ];
  const next = steps.find((s) => !s.done && s.act);
  return (
    <section className="kcm-first">
      <h2>One email, to everybody who’d like it</h2>
      <p>Newsletters, offers and news. Make it from blocks, choose who gets it, see the exact number before it goes, and then who opened it and what they pressed.</p>
      <ol>{steps.map((s, i) => (
        <li key={s.title} data-done={s.done || undefined}>
          <span className="kcm-mark" aria-hidden="true">{s.done ? <Icon name="check" size={12} sw={2.5} /> : i + 1}</span>
          <span><b>{s.title}{s.done && <span className="sr-only">, done</span>}</b><span>{s.body}</span></span>
          {!s.done && s.act && <Button size="sm" variant={s === next ? "primary" : "secondary"} onClick={s.run}>{s.act}</Button>}
        </li>
      ))}</ol>
    </section>
  );
}
