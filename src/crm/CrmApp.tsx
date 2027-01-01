/* ============================================================
   KANBO CRM — the area at /crm. Root's gate shows it to someone who is
   signed in; this asks the rest (access.ts: approved, not suspended,
   paid up, in a workspace of their own team), picks the workspace and
   its data, and shows the shell. Every way it can't open has a page
   that says why and what to do next.
   ============================================================ */
import { Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useAuth } from "../auth/AuthProvider";
import { Paywall } from "../components/Billing";
import { ErrorBoundary } from "../components/ErrorBoundary";
import { FullLoader } from "../components/FullLoader";
import { AppBg, Button, EmptyState } from "../components/primitives";
import { useToast } from "../components/Toast";
import type { EmptyArtKind } from "../components/primitives/EmptyArt";
import { store } from "../data/store";
import type { Plan } from "../data/types";
import { PendingApproval } from "../entryChunks";
import { applyAppearance, loadAppearance } from "../lib/appearance";
import { isSupabaseConfigured } from "../lib/backend";
import { scanFromAddress } from "../lib/cards";
import { crmHeard, noteCrm, signedOutAt, useForgetOnSignOut } from "../lib/crmLocal";
import { crmReady } from "../lib/crmReady";
import { CRM_LEFT } from "../lib/crmSetup";
import { chunk, lazyComponent } from "../lib/lazyLoad";
import { reportError } from "../lib/monitoring";
import { isNative } from "../lib/native";
import { clearUndo } from "../lib/undoStack";
import { isKanboAdmin, isOfflineNow, useCrmAccess, type Access } from "./access";
import { holdForMenu } from "./holdMenu";
import { onNotificationClick, openNotice, type Places } from "./notificationClicks";
import type { CrmBackend, CrmError } from "./data/backend";
import { withCopy } from "./data/copy";
import { thePhone } from "./data/copyShelf";
import { CrmProvider } from "./data/store";
import { createSupabaseBackend } from "./data/supabaseBackend";
import { leaveForKanbo } from "./shell/leave";
import { useCrmTheme } from "./shell/prefs";
import { Shell } from "./shell/Shell";
import "./shell/shell.css";

export interface CrmAppProps { /** tests hand one in */ backend?: CrmBackend }

// one per page load, so the demo's edits survive a trip to Kanbo and back
let shared: CrmBackend | null = null;
/** The real one is one per workspace: each knows only its own, so work still finishing in the workspace someone has just
 *  left can never send what's written in the next one to the wrong place. */
const real = new Map<string, CrmBackend>();
function realFor(workspaceId: string, uid: string): CrmBackend {
  // (in the app with what was last read kept on the phone: that's one person's, until they sign out)
  const shelf = isNative() ? thePhone() : null, since = shelf ? signedOutAt() : "", key = shelf ? `${uid}|${workspaceId}|${since}` : workspaceId;
  let b = real.get(key);
  if (!b) { b = createSupabaseBackend(); if (shelf) b = withCopy(b, `${uid}|${workspaceId}`, shelf, () => signedOutAt() === since); real.set(key, b); }
  return b;
}
type WithData = { children(data: CrmBackend): JSX.Element };
/** The sample workspace, its own chunk: nobody with a real account downloads it. */
const DemoData = lazyComponent(chunk(() => import("./data/demoInKanbo")),
  (m) => function DemoData({ children }: WithData) { return children((shared ??= m.openSample())); }, "CrmDemo");

export default function CrmApp({ backend }: CrmAppProps) {
  useForgetOnSignOut();
  if (backend) return <Area dataFor={() => backend} />;
  if (isSupabaseConfigured) return <Area dataFor={realFor} />;
  return <Suspense fallback={<FullLoader />}><DemoData>{(data) => <Area dataFor={() => data} />}</DemoData></Suspense>;
}

function Area({ dataFor }: { dataFor(workspaceId: string, uid: string): CrmBackend }) {
  useState(scanFromAddress);   // (before anything else writes the address)
  const access = useCrmAccess();
  const theme = useCrmTheme();
  const { workspace } = access;
  useEffect(() => { applyAppearance(loadAppearance()); }, []);
  // nothing to undo from one workspace (or from Kanbo) in another
  useEffect(() => { clearUndo(); }, [workspace?.id]);
  useEffect(() => { if (access.state !== "ready") document.title = "CRM · Kanbo"; }, [access.state]);
  // a notification clicked while the CRM is open goes there in place, in the workspace it's about
  const places = useRef<Places>({ here: null, mine: [], choose: access.choose });
  places.current = { here: workspace?.id ?? null, mine: access.workspaces.map((w) => w.id), choose: access.choose };
  useEffect(() => onNotificationClick((path) => openNotice(path, places.current)), []);
  // on an iPhone, holding a finger down opens what a right click does
  useEffect(() => holdForMenu(), []);

  if (access.state === "loading") return <FullLoader />;
  if (access.state === "waiting" || access.state === "suspended") return <Waiting access={access} />;
  if (access.state === "unpaid") return <Unpaid access={access} />;
  if (access.state === "failed") return <Failed offline={access.offline} onRetry={access.retry} />;
  if (access.state === "none") {
    return (
      <Notice art="briefcase" title="Start with a workspace" body="Your CRM belongs to a workspace, so your team can share it. Create one in Kanbo, then come back here.">
        {/* (Kanbo's own New workspace window; App.tsx reads the address) */}
        <Button variant="primary" onClick={() => leaveForKanbo("/today?workspace=new")}>Create a workspace in Kanbo</Button>
        <Button variant="ghost" onClick={access.retry}>I've made one</Button>
      </Notice>
    );
  }
  if (access.state === "guest" || !workspace) return <Guest names={access.guestOf} />;
  return (
    <ErrorBoundary name="crm" onHome={() => leaveForKanbo()} homeLabel="Back to Kanbo">
      <CrmProvider key={workspace.id} workspaceId={workspace.id} backend={dataFor(workspace.id, access.uid)} loading={<FullLoader />}
        failed={(e, retry) => <BootFailed error={e} retry={retry} access={access} />}>
        <Opened />
        <Shell access={access} theme={theme} />
      </CrmProvider>
    </ErrorBoundary>
  );
}

/** It opened, so it's on: what Kanbo's own pages draw first next time, and how a later "not there" is known to be a switching off. */
function Opened() { useEffect(() => noteCrm("on"), []); return null; }

/* ---------------- a page that isn't the CRM ---------------- */
function Notice({ art, title, body, children, quiet }: { art: EmptyArtKind; title: string; body: ReactNode; children?: ReactNode; /** already offers the way back */ quiet?: boolean }) {
  return (
    <div className="kcs-notice">
      <AppBg />
      <main id="main" className="kcs-notice-in">
        <h1 className="sr-only">{title}</h1>
        <EmptyState art={art} size="lg" title={title} body={body} action={<div className="kcs-notice-acts">{children}</div>} />
        {!quiet && <button type="button" className="kcs-notice-back" onClick={() => leaveForKanbo()}>Back to Kanbo</button>}
      </main>
    </div>
  );
}

function Guest({ names }: { names: string[] }) {
  const where = names.length === 1 ? names[0] : names.length > 1 ? "these workspaces" : "this workspace";
  return (
    <Notice art="users" title="The CRM is for the team" quiet
      body={`You're a guest in ${where}, and guests can't open its CRM. If you should have it, ask an owner to make you a member.`}>
      <Button variant="primary" onClick={() => leaveForKanbo()}>Back to Kanbo</Button>
    </Notice>
  );
}

function Failed({ offline, onRetry, message }: { offline: boolean; onRetry(): void; message?: string }) {
  return offline
    ? <Notice art="layers" title="You're offline" body="Your CRM will open as soon as you're back online."><Button variant="primary" onClick={onRetry}>Try again</Button></Notice>
    : <Notice art="layers" title="The CRM didn't load" body={message ?? "Something went wrong on the way. Your data is safe. Try again in a moment."}><Button variant="primary" onClick={onRetry}>Try again</Button></Notice>;
}

function BootFailed({ error, retry, access }: { error: CrmError; retry(): void; access: Access }) {
  const offline = error.code === "OFFLINE" || isOfflineNow();
  useEffect(() => {
    if (error.code !== "NOT_READY" && error.code !== "CRM_FORBIDDEN" && error.code !== "OFFLINE") reportError(error, { op: "crmBoot" });
  }, [error]);
  useEffect(() => {
    if (!offline) return;
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, [offline, retry]);
  if (offline) return <Failed offline onRetry={retry} />;
  // not let in, though their role said they could be: signed out, or taken out of the workspace since. Say which, and look at their role again.
  if (error.code === "CRM_FORBIDDEN") return <Notice art="users" title="You can't open this CRM" body={error.message}><Button variant="primary" onClick={access.retry}>Try again</Button></Notice>;
  if (error.code === "NOT_READY") return <NotOn retry={retry} />;
  return <Failed offline={false} onRetry={retry} message={error.message} />;
}

/** The database update isn't in. Kanbo's own admin hears which step puts it in; somebody whose browser has seen the CRM on, that
 *  it's been switched off since; everyone else, that it's coming. */
function NotOn({ retry }: { retry(): void }) {
  const [off, setOff] = useState(() => (crmHeard() ? null : false));
  useEffect(() => { if (off === null) crmReady().then((on) => setOff(!on), () => setOff(false)); }, [off]);
  if (isKanboAdmin()) {
    const { says, step, href } = CRM_LEFT.database;
    return (
      <Notice art="target" title="The CRM isn't switched on" body={`${says} That's ${step} in DEPLOYMENT.md. Your team won't see the CRM until it's done; only Kanbo's admin sees this page.`}>
        <a className="kbtn" data-variant="primary" data-size="md" href={href} target="_blank" rel="noopener noreferrer"><span className="kbtn-label">Open {step}</span><span className="sr-only"> (opens in a new tab)</span></a>
        <Button variant="secondary" onClick={retry}>Check again</Button>
      </Notice>
    );
  }
  if (off === null) return <FullLoader />;
  if (off) {
    return (
      <Notice art="target" title="The CRM is switched off" quiet body="It's been switched off for everyone. Your tasks and projects are still in Kanbo.">
        <Button variant="primary" onClick={() => leaveForKanbo()}>Back to Kanbo</Button>
      </Notice>
    );
  }
  return <Notice art="target" title="Your CRM is nearly ready" body="Kanbo is finishing the setup. There's nothing you need to do. Check back soon."><Button variant="secondary" onClick={retry}>Check again</Button></Notice>;
}

/* ---------------- the app's own gates, worded and drawn as the app does ---------------- */
function Waiting({ access }: { access: Access }) {
  const { signOut } = useAuth();
  return <Suspense fallback={<FullLoader />}><PendingApproval email={access.email} suspended={access.state === "suspended"} onSignOut={signOut} /></Suspense>;
}

function Unpaid({ access }: { access: Access }) {
  const { signOut } = useAuth();
  const [busy, setBusy] = useState<Plan | null>(null);
  const { error: say } = useToast();
  const choose = useCallback(async (plan: Plan) => {
    setBusy(plan);
    try {
      const url = await store.startCheckout(plan, access.seats);
      if (url) { window.location.href = url; return; }
      say("Checkout isn't connected yet. Please contact support.");
    } catch (e) { reportError(e, { op: "startCheckout" }); say("Checkout couldn't start. Please try again."); }
    setBusy(null);
  }, [access.seats, say]);
  const manage = useCallback(async () => {
    try {
      const url = await store.openBillingPortal();
      if (url) window.location.href = url; else say("The billing page isn't connected yet. Please contact support.");
    } catch (e) { reportError(e, { op: "manageBilling" }); say("The billing page couldn't open. Please try again."); }
  }, [say]);
  if (!access.subscription) return null;
  return <Paywall sub={access.subscription} seats={access.seats} busyPlan={busy} onChoose={choose} onManageBilling={() => { void manage(); }} onSignOut={signOut} />;
}
