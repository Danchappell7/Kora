/* ============================================================
   KANBO CRM — Campaigns (/crm/campaigns): marketing email to many
   people. The campaigns, the people, the audiences and the settings,
   and one campaign on a page of its own.
   Each part is its own piece of code: one that doesn't load, or falls
   over, leaves the others standing.
   ============================================================ */
import { Suspense, useEffect, useState, type ReactNode } from "react";
import { ErrorBoundary } from "../../../components/ErrorBoundary";
import { waitWords } from "../../../lib/campaignsAdmin";
import { chunk, lazyComponent, prefetchWhenIdle } from "../../../lib/lazyLoad";
import { isKanboAdmin } from "../../access";
import type { CrmRoute } from "../../contracts";
import { useCrm } from "../../data/store";
import { CrmPage, Skeleton } from "../../kit";
import { crmPath, go } from "../../router";
import { leaveForKanbo } from "../../shell/leave";
import { Notice } from "../email/parts";
import { Button, EmptyState, Icon, Tabs } from "../email/ui";
import { CampaignList } from "./CampaignList";
import { CanvaBack } from "./CanvaBack";
import { heldBy, hourWords, waitReason, whoSends } from "./campaignModel";
import { canvaTrip } from "./useCanva";
import { useSetup, useStopped, type NoSetup } from "./useSetup";
import type { CampaignSetup } from "../../../../supabase/functions/_shared/campaigns/types";
import "../email/email.css";
import "./campaigns.css";

const contacts = chunk(() => import("./Contacts")), audiences = chunk(() => import("./Audiences")), settings = chunk(() => import("./Settings")), view = chunk(() => import("./CampaignView")), starting = chunk(() => import("./NewCampaign")), importing = chunk(() => import("./importJob"));
const Contacts = lazyComponent(contacts, (m) => m.Contacts, "Contacts");
const Audiences = lazyComponent(audiences, (m) => m.Audiences, "Audiences");
const CampaignSettings = lazyComponent(settings, (m) => m.CampaignSettings, "CampaignSettings");
const CampaignView = lazyComponent(view, (m) => m.CampaignView, "CampaignView");
const NewCampaign = lazyComponent(starting, (m) => m.NewCampaign, "NewCampaign");

export type CampaignsRoute = Extract<CrmRoute, { page: "campaigns" }>;
const icon = <Icon name="megaphone" size={16} sw={1.75} />;
/** Ids here are whole numbers. */
const numberOf = (id: string | undefined): number | undefined => (id && /^[1-9]\d{0,14}$/.test(id) ? Number(id) : undefined);

export function CampaignsPage({ route }: { route: CampaignsRoute }): JSX.Element {
  // (first of all, before anything can go wrong: an error report carries the address)
  const [trip, setTrip] = useState(canvaTrip), s = useSetup(), setup = s.data;
  const stopped = useStopped(setup, s.readAt, s.reload);
  const there = !!setup, [none, setNone] = useState(false);
  useEffect(() => (there ? prefetchWhenIdle([view, starting, contacts, audiences, settings]) : undefined), [there]);
  if (trip) return <CrmPage title="Campaigns" icon={icon}><CanvaBack trip={trip} onDone={() => setTrip(null)} /></CrmPage>;
  if (s.no) return <NotHere why={s.no} retry={s.reload} />;
  const said = setup && <Held setup={setup} stopped={stopped} importing={route.tab === "contacts" && route.id === "import"} />, coming = setup && <Importing reload={s.reload} />;
  if (route.id && !route.tab && route.id !== "new") {
    if (!setup) return <CrmPage title="Campaign" crumbs={[{ label: "Campaigns", to: { page: "campaigns" } }]}><Waiting state={s.state} error={s.error} retry={s.reload} label="Loading the campaign" /></CrmPage>;
    return (
      <ErrorBoundary inline name="This campaign" key={route.id}>
        <Suspense fallback={<CrmPage title="Campaign" crumbs={[{ label: "Campaigns", to: { page: "campaigns" } }]}><Skeleton rows={6} label="Loading the campaign" /></CrmPage>}>
          <CampaignView key={route.id} id={numberOf(route.id)} view={route.view} setup={setup} reload={s.reload} notice={<>{said}{coming}</>} stopped={stopped} />
        </Suspense>
      </ErrorBoundary>
    );
  }
  const tab = route.tab ?? "campaigns", openId = route.tab ? numberOf(route.id) : undefined;
  const toTab = (id: string) => go(id === "campaigns" ? { page: "campaigns" } : { page: "campaigns", tab: id as "contacts" });
  return (
    <CrmPage title="Campaigns" icon={icon}
      actions={tab === "campaigns" && setup && <Button variant={none ? "secondary" : "primary"} size="sm" icon="plus" onClick={() => go({ page: "campaigns", id: "new" })}>New campaign</Button>}
      toolbar={<Tabs size="sm" mode="nav" label="Campaigns" value={tab} onChange={toTab} items={[
        { id: "campaigns", label: "Campaigns", href: crmPath({ page: "campaigns" }) },
        { id: "contacts", label: "Contacts", href: crmPath({ page: "campaigns", tab: "contacts" }) },
        { id: "audiences", label: "Audiences", href: crmPath({ page: "campaigns", tab: "audiences" }) },
        { id: "settings", label: "Settings", href: crmPath({ page: "campaigns", tab: "settings" }) },
      ]} />}>
      {said}{(tab === "campaigns" || tab === "settings") && coming /* (the other two have their own) */}
      {!setup ? <Waiting state={s.state} error={s.error} retry={s.reload} label="Loading Campaigns" /> : (
        <ErrorBoundary inline name={{ campaigns: "The list of campaigns", contacts: "Contacts", audiences: "Audiences", settings: "Settings" }[tab]} key={tab}>
          <Suspense fallback={<Skeleton rows={8} label="Loading" />}>
            {tab === "contacts" ? <Contacts setup={setup} reload={s.reload} openId={openId} />
              : tab === "audiences" ? <Audiences setup={setup} reload={s.reload} openId={openId} />
                : tab === "settings" ? <CampaignSettings setup={setup} reload={s.reload} openId={openId} />
                  : <CampaignList setup={setup} onNone={setNone} />}
          </Suspense>
        </ErrorBoundary>
      )}
      {route.id === "new" && setup && (
        <ErrorBoundary inline name="New campaign"><Suspense fallback={null}><NewCampaign setup={setup} onClose={() => go({ page: "campaigns" }, { replace: true })} /></Suspense></ErrorBoundary>
      )}
    </CrmPage>
  );
}
export default CampaignsPage;

function Waiting({ state, error, retry, label }: { state: string; error: string | null; retry(): void; label: string }) {
  return state === "error" ? <Notice tone="error" action={<Button size="sm" onClick={retry}>Try again</Button>}>Campaigns didn’t load. {error}</Notice> : <Skeleton rows={8} label={label} />;
}

/** Nothing can go out just now, whoever's campaign it is: said on every page of it. (`importing`: they're where files are seen to, and it says it there) */
function Held({ setup, stopped, importing }: { setup: CampaignSetup; stopped: string | null; importing: boolean }): ReactNode {
  const crm = useCrm(), { tz } = crm.evalCtx(), kanbo = isKanboAdmin(), wait = setup.waitUntil && Date.parse(setup.waitUntil) > Date.now() ? setup.waitUntil : null;
  const fix = kanbo && <Button size="sm" onClick={() => leaveForKanbo("/admin#campaigns")}>Open Kanbo’s admin</Button>;
  if (stopped === "never") return <Notice tone="warn" action={fix}>Sending isn’t switched on yet, so nothing goes out. You can write campaigns and send them once it is.</Notice>;
  if (stopped) return <Notice tone="warn" action={fix}>Sending stopped at {hourWords(stopped, tz)}. {kanbo ? "The job that runs every minute isn’t running." : "Tell Kanbo."} What’s on its way carries on by itself once that’s put right, and nobody gets it twice.</Notice>;
  if (wait) return <Notice tone="warn" action={fix}>Nothing goes out before {hourWords(wait, tz)}. {kanbo ? waitWords(setup.waitWhy) : waitReason(setup.waitWhy)}</Notice>;
  const file = importing ? undefined : heldBy(setup);
  return file ? <Notice tone="warn" action={<Button size="sm" onClick={() => go({ page: "campaigns", tab: "contacts", id: "import" })}>See to it</Button>}>“{file.name}” says who mustn’t be written to, and it hasn’t finished importing. Nothing goes out until it’s in, or taken back.</Notice> : null;
}

/** A file that's being imported goes on whatever page they're on, and each says how far it's got. (Its code comes after the page's own; if it doesn't come, Contacts says so in its place.) */
function Importing({ reload }: { reload(): void }) {
  const [, came] = useState(false), it = importing.loaded;
  useEffect(() => { let on = true; importing().then(() => { if (on) came(true); }, () => { /* next time */ }); return () => { on = false; }; }, []);
  return it && <it.ImportStrip reload={reload} />;
}

/** An address somebody typed, was sent or kept, where Campaigns isn't there for them. */
function NotHere({ why, retry }: { why: NoSetup; retry(): void }) {
  const crm = useCrm(), kanbo = isKanboAdmin(), runs = crm.me.role === "owner" || crm.me.role === "admin", who = whoSends(crm, { senders: [] }), what = "Campaigns sends one email to many people: newsletters, offers and news, with who opened it, what they pressed and who unsubscribed.";
  const admin = <Button variant="primary" onClick={() => leaveForKanbo("/admin#campaigns")}>Open Kanbo’s admin</Button>;
  const say = why === "NOT_READY"
    ? { title: "Campaigns is being set up", body: kanbo ? "Its part of the database isn’t in yet. Kanbo’s admin says what’s left to do." : `${what} It isn’t ready here yet.`, action: kanbo ? admin : <Button onClick={retry}>Look again</Button> }
    // (somebody who isn't in it can't be told whether it's on: the server says no either way)
    : !kanbo && !runs ? { title: "Campaigns isn’t open to you yet", body: `${what} ${who.charAt(0).toUpperCase()}${who.slice(1)} can add you, under Campaigns, Settings.`, action: <Button onClick={() => go({ page: "home" })}>Back to Home</Button> }
      : { title: "Campaigns isn’t switched on here", body: kanbo ? `${what} Switch it on for this workspace in Kanbo’s admin, and say how many emails a month it may send.` : `${what} Kanbo switches it on for a workspace. Ask them if you’d like it.`, action: kanbo ? admin : <Button onClick={() => go({ page: "home" })}>Back to Home</Button> };
  return <CrmPage title="Campaigns" icon={icon}><EmptyState art="inbox" title={say.title} body={say.body} action={say.action} /></CrmPage>;
}
