/* ============================================================
   KANBO CRM — Campaigns: one campaign, wherever it is on its way. The
   same address is the editor while it's a draft, where it's got to once
   it's been let go, and its results when it's gone.
   ============================================================ */
import { Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { siteOrigin } from "../../../lib/native";
import type { Campaign, CampaignSetup, CampaignStatus, IsoTime } from "../../../../supabase/functions/_shared/campaigns/types";
import { people, statusWords } from "../../../../supabase/functions/_shared/campaigns/words";
import { useToast } from "../../../components/Toast";
import { chunk, lazyComponent } from "../../../lib/lazyLoad";
import type { CrmRoute, MenuItem } from "../../contracts";
import { CrmError } from "../../data/backend";
import { useCrm, useWrong } from "../../data/store";
import { CrmPage, Menu, Skeleton } from "../../kit";
import { crmPath, go } from "../../router";
import { errorText } from "../email/lib";
import { Notice } from "../email/parts";
import { Button, EmptyState, IconButton, Pill } from "../email/ui";
import { useNarrow } from "../workflows/hooks";
import { brandOf, contentOf, exactWhen, goesOn, maySend, pressKept, QUICK_MS, TONE, whenWords, within } from "./campaignModel";
import { CampaignEditor } from "./CampaignEditor";
import { CampaignProgress } from "./CampaignProgress";
import { PreviewSheet } from "./Preview";
import { useCampaignActions } from "./useCampaignActions";

const report = chunk(() => import("./CampaignReport"));
const CampaignReport = lazyComponent(report, (m) => m.CampaignReport, "CampaignReport");

export interface CampaignViewProps { id: number | undefined; view?: Extract<CrmRoute, { page: "campaigns" }>["view"]; setup: CampaignSetup; reload(): void; notice?: ReactNode; stopped: string | null }
export function CampaignView({ id, view, setup, reload, notice, stopped }: CampaignViewProps): JSX.Element {
  const crm = useCrm(), toast = useToast(), { backend, me } = crm, { tz } = crm.evalCtx(), key = `${me.id}.${id}`;
  const [c, setC] = useState<Campaign | null>(null), [gone, setGone] = useState(id === undefined), [error, setError] = useWrong(null, "That didn’t load. Try again.");
  const load = useCallback(async () => {
    if (id === undefined) return;
    try { const got = await within(QUICK_MS, backend.mktCampaign(id)); setC(got); setError(null); }
    catch (e) { if (e instanceof CrmError && e.code === "CRM_NOT_FOUND") setGone(true); else setError(errorText(e, "It didn’t load.")); }
  }, [backend, id]);
  useEffect(() => { void load(); }, [load]);

  // it's gone while they watched: say so, and the numbers of the month have moved
  const was = useRef<CampaignStatus | null>(null), status = c?.status ?? null;
  useEffect(() => {
    if (was.current === "sending" && status === "sent" && c) { toast.success(`“${c.name}” has gone to ${people(c.totals?.sent ?? 0)}.`); reload(); }
    // what they pressed went with the page it was on: the keyboard goes on from the new one, a Tab away from "Stop it"
    if (was.current && status !== was.current && document.activeElement === document.body) (document.querySelector<HTMLElement>(".kcm-go-now > h2") ?? document.getElementById("main"))?.focus({ preventScroll: true });
    was.current = status;
    if (status && status !== "draft") pressKept.set(key, null);      // whatever became of the press, here's the answer
  }, [status]); // eslint-disable-line react-hooks/exhaustive-deps

  // on its way: what holds everybody's up may have changed since the page was opened (a file that's half in), so that's looked at again too
  const going = status === "scheduled" || status === "sending";
  useEffect(() => {
    if (!going) return;
    const t = window.setInterval(() => { if (document.visibilityState !== "hidden") reload(); }, 60_000);
    return () => window.clearInterval(t);
  }, [going, reload]);

  const onMoved = (there: Campaign, unsaved: boolean) => {
    const mine = !!pressKept.get(key), who = crm.members.find((m) => m.id === there.scheduledBy);
    pressKept.set(key, null); setC(there); reload();
    if (mine) toast.success("It did go through. Here’s where it is.");
    else toast.toast(`${who && who.id !== me.id ? who.name || who.email : who ? "You" : "Somebody"} sent or scheduled this while it was open here, so it can’t be changed now.${unsaved ? " Your last changes aren’t in it." : ""}`);
  };
  const here = useRef(true);
  useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);
  const onSent = async (sendAt: IsoTime, name: string) => {
    const got = await within(QUICK_MS, backend.mktCampaign(id!)).catch(() => null), soon = Date.parse(sendAt) - Date.now() < 180_000, on = goesOn(setup, stopped, tz);
    const said = (it: string) => (soon && on ? `${it} waiting to leave, and goes by itself ${on}. Until then you can stop it.` : soon ? `${it} on its way out. You have two minutes to stop it.` : null);
    setC((x) => got ?? (x && { ...x, name, status: "scheduled", sendAt }));
    // whoever went to another page as soon as they'd pressed hears it too, with the way back
    if (here.current) toast.success(said("It’s") ?? `Scheduled: it goes out ${whenWords(sendAt, tz)}.`);
    else toast.action(said(`“${name}” is`) ?? `“${name}” is scheduled: it goes out ${whenWords(sendAt, tz)}.`, "Open it", () => go({ page: "campaigns", id: String(id) }));
  };

  if (gone) return <Frame title="Campaign"><EmptyState art="inbox" title="That campaign isn’t here" body="It may have been deleted, or the link may be wrong." action={<Button onClick={() => go({ page: "campaigns" }, { replace: true })}>See all campaigns</Button>} /></Frame>;
  if (!c) return <Frame title="Campaign">{notice}{error ? <EmptyState art="inbox" title="This campaign didn’t load" body={error} action={<Button onClick={() => { setError(null); void load(); }}>Try again</Button>} /> : <Skeleton rows={6} label="Loading the campaign" />}</Frame>;
  if (c.status === "draft" && view !== "report") return <CampaignEditor {...{ view, setup, reload, notice, stopped, onMoved }} first={c} onSent={(at, name) => void onSent(at, name)} />;
  const results = view === "report" || c.status === "sent";
  return (
    <Sent c={c} setup={setup} results={results}>
      {notice}
      {results && <RanOut c={c} tz={tz} />}
      {results ? <Suspense fallback={<Skeleton rows={8} label="Loading the results" />}><CampaignReport id={c.id} setup={setup} /></Suspense>
        : <CampaignProgress c={c} setup={setup} stopped={stopped} stale={error} load={load} onChanged={async () => { await load(); reload(); }} />}
    </Sent>
  );
}

function Frame({ title, children, actions, crumbs = [] }: { title: ReactNode; children: ReactNode; actions?: ReactNode; crumbs?: { label: string; to: CrmRoute }[] }) {
  return <CrmPage crumbs={[{ label: "Campaigns", to: { page: "campaigns" } }, ...crumbs]} title={title} actions={actions}>{children}</CrmPage>;
}

/** Its time was up before everybody had had it: how many, and what to do for them. (One that finished in time may have left somebody out too, but each for a reason of their own: then there's nothing to offer.) */
function RanOut({ c, tz }: { c: Campaign; tz: string }) {
  const { backend } = useCrm(), act = useCampaignActions(), [n, setN] = useState(0);
  const late = c.status === "sent" && !!c.stopAt && !!c.finishedAt && Date.parse(c.finishedAt) >= Date.parse(c.stopAt) && !!c.totals?.skipped;
  useEffect(() => {
    if (!late) return;
    let on = true;
    backend.mktReport(c.id).then((r) => { if (on) setN(r.out.too_late ?? 0); }, () => { /* the results below say that they didn't load */ });
    return () => { on = false; };
  }, [backend, c.id, late]);
  if (!late || !n) return null;
  return <div className="kcm-notes kcm-over"><Notice tone="warn" action={<Button size="sm" loading={act.busy === c.id} onClick={() => void act.rest(c)}>Make a draft for {n === 1 ? "that person" : "them"}</Button>}>It was only to go out until {exactWhen(c.stopAt!, tz)}, and {people(n)} hadn’t had it by then.</Notice></div>;
}

/** The header of one that can't be changed any more. */
function Sent({ c, setup, results, children }: { c: Campaign; setup: CampaignSetup; results: boolean; children: ReactNode }) {
  const toast = useToast(), act = useCampaignActions(), phone = useNarrow(), here = { page: "campaigns", id: String(c.id) } as const;
  const anchor = useRef<HTMLButtonElement>(null), [menu, setMenu] = useState(false), [see, setSee] = useState(false);
  const deep = results && c.status !== "sent";      // the results of one that's still going: the way back is where it is
  const items: MenuItem[] = [
    ...(phone && results ? [{ id: "see", label: "See the email", icon: "eye", onSelect: () => setSee(true) }] : []),
    { id: "copy", label: "Duplicate", icon: "copy", onSelect: () => void act.copy(c) },
    { id: "template", label: "Keep as a template", icon: "archive", onSelect: () => void act.template(c) },
    { id: "link", label: "Copy its link", icon: "link", onSelect: () => void navigator.clipboard?.writeText(siteOrigin() + crmPath(here)).then(() => toast.success("Link copied"), () => toast.error("The link didn’t copy. Copy it from the address bar.")) },
  ];
  return (
    <Frame title={deep ? "Results so far" : c.name} crumbs={deep ? [{ label: c.name, to: here }] : []} actions={<>
      <Pill tone={TONE[c.status]}>{statusWords(c.status)}</Pill>
      {!phone && results && <Button size="sm" onClick={() => setSee(true)}>See the email</Button>}
      {!phone && maySend(setup) && !results && <Button size="sm" loading={act.busy === c.id} onClick={() => void act.copy(c)}>Duplicate</Button>}
      <IconButton ref={anchor} size="sm" icon="more" label="More" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)} /><Menu anchorRef={anchor} open={menu} onClose={() => setMenu(false)} align="end" label="Campaign" items={items} />
    </>}>
      {children}
      {see && <PreviewSheet content={contentOf(c)} brand={brandOf(setup, c.brandId)} fields={setup.fields} onClose={() => setSee(false)} />}
    </Frame>
  );
}
