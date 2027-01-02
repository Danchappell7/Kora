/* ============================================================
   KANBO CRM — the area at /crm. Root's gate shows it to someone who is
   signed in; this asks the rest (access.ts: approved, not suspended,
   paid up, in a workspace of their own team), picks the workspace and
   its data, and shows the shell. Every way it can't open has a page
   that says why and what to do next.
   ============================================================ */
import { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type ReactNode } from "react";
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
import { askNow, useAskAgain, useAskOnReturn, useCrmAnswered, useHeard } from "../lib/crmPlan";
import { crmReady } from "../lib/crmReady";
import { CRM_LEFT } from "../lib/crmSetup";
import { chunk, lazyComponent } from "../lib/lazyLoad";
import { reportError } from "../lib/monitoring";
import { isNative } from "../lib/native";
import { offerScan } from "../lib/scanOffer";
import { clearUndo } from "../lib/undoStack";
import { busyHere } from "../lib/whileAway";
import { isKanboAdmin, isOfflineNow, useCrmAccess, type Access, type CrmWorkspace } from "./access";
import { holdForMenu } from "./holdMenu";
import { onNotificationClick, openNotice, type Places } from "./notificationClicks";
import { useCrmRoute } from "./router";
import type { CrmBackend, CrmError } from "./data/backend";
import { closing, type LostCell } from "./data/closing";
import { withCopy } from "./data/copy";
import { thePhone } from "./data/copyShelf";
import { CrmProvider } from "./data/store";
import { createSupabaseBackend } from "./data/supabaseBackend";
import { Closed } from "./shell/Closed";
import { goOnToTask, leaveForKanbo } from "./shell/leave";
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
  // "closed" is only said on an answer of now, or where nobody can be asked. Until then nothing is drawn that somebody could be in the middle of
  const ready = access.state === "ready", { heard, again } = useHeard(access.uid, ready && !!workspace?.closed, inTheMiddle), sure = heard === "yes" || heard === "offline";
  const { changed, goOn, opened, show, hold, lost, lose } = useInTheMiddle(ready ? workspace : null, sure), closed = !!workspace?.closed !== changed;
  const shut = !ready || closed;
  useAskOnReturn(changed && !closed ? access.uid : null);      // (the strip. The closed page does it itself)
  useEffect(() => { if (shut) document.title = "CRM · Kanbo"; }, [shut]);
  // a notification clicked while the CRM is open goes there in place, in the workspace it's about
  const places = useRef<Places>({ here: null, mine: [], choose: access.choose });
  places.current = { here: workspace?.id ?? null, mine: access.workspaces.map((w) => w.id), choose: access.choose };
  useEffect(() => onNotificationClick((path) => openNotice(path, places.current)), []);
  useScanOffer(access, opened);
  const { landed, uid } = access, id = workspace?.id, onClosed = ready && closed && sure, wasClosed = useRef(false);
  useEffect(() => { if (id && (opened || onClosed)) landed?.(id); if (onClosed) wasClosed.current = true; }, [id, opened, onClosed, landed]);
  // (it opened in place of that page: the keyboard carries on in it)
  useEffect(() => {
    if (!opened || !wasClosed.current) return;
    wasClosed.current = false;
    if (!document.activeElement || document.activeElement === document.body) document.getElementById("main")?.focus({ preventScroll: true });
  }, [opened]);
  const team = useMemo(() => (id ? closing(uid, id, workspace!.name, { writing: inTheMiddle, hold, lost: lose }) : undefined), [uid, id, workspace?.name, hold, lose]);
  // on an iPhone, holding a finger down opens what a right click does
  useEffect(() => holdForMenu(), []);

  if (access.state === "loading") return <FullLoader />;
  if (access.state === "waiting" || access.state === "suspended") return <Waiting access={access} />;
  if (access.state === "unpaid") return <Unpaid access={access} />;
  if (access.state === "failed") return <Failed offline={access.offline} onRetry={access.retry} />;
  if (access.state === "none" && access.paid && isNative()) {
    // (0069, in the app: nothing there sends anybody to get themselves a CRM)
    return <Notice art="briefcase" title="You don’t have the CRM" quiet body="Your tasks, projects and calendar are in Kanbo."><Button variant="primary" onClick={() => leaveForKanbo()}>Back to Kanbo</Button></Notice>;
  }
  if (access.state === "none") {
    return (
      <Notice art="briefcase" title="Start with a workspace" body={access.paid ? "The CRM belongs to a workspace, so your team can share it. It’s a paid part of Kanbo: create a workspace, and you can ask for it here."
        : "Your CRM belongs to a workspace, so your team can share it. Create one in Kanbo, then come back here."}>
        {/* (Kanbo's own New workspace window; App.tsx reads the address) */}
        <Button variant="primary" onClick={() => leaveForKanbo("/today?workspace=new")}>Create a workspace in Kanbo</Button>
        <Button variant="ghost" onClick={access.retry}>I've made one</Button>
      </Notice>
    );
  }
  if (access.state === "guest" || !workspace) return <Guest names={access.guestOf} />;
  if (closed && !changed && !sure) return heard === "soon" ? <FullLoader /> : <Unchecked access={access} onAgain={again} />;
  if (closed) return <>{!changed && <OnToTask />}<Closed access={access} workspace={workspace} offline={heard === "offline"} onOpen={changed ? goOn : undefined} /></>;
  return (
    <ErrorBoundary name="crm" onHome={() => leaveForKanbo()} homeLabel="Back to Kanbo">
      <CrmProvider key={workspace.id} workspaceId={workspace.id} backend={dataFor(workspace.id, access.uid)} loading={<FullLoader />} closing={team}
        failed={(e, retry) => <BootFailed error={e} retry={retry} access={access} />}>
        <Opened id={workspace.id} show={show} />
        <Shell access={access} theme={theme} shut={changed ? goOn : undefined} lost={lost} />
      </CrmProvider>
    </ErrorBoundary>
  );
}

/** Reminders sent while the team had the CRM lead to the task's page in it: with the CRM closed the task is in Kanbo. (Before anything is painted.) */
function OnToTask() {
  const route = useCrmRoute(), task = route.page === "tasks" ? route.id : undefined;
  useLayoutEffect(() => { if (task) goOnToTask(task); }, [task]);
  return null;
}

/** It opened, so it's on: what Kanbo's own pages draw first next time, and how a later "not there" is known to be a switching off. */
function Opened({ id, show }: { id: string; show(id: string | null): void }) { useEffect(() => { noteCrm("on"); show(id); return () => show(null); }, [id, show]); return null; }

/** "Scan a card" on the app's icon (lib/scanOffer.ts), said from here as well: whoever starts Kanbo with it never comes by Kanbo's own pages
 *  (App.tsx). Nothing before the database has answered, and no yes before there's a CRM at all. */
function useScanOffer(access: Access, opened: string | null): void {
  const { state, workspaces, paid } = access, answered = useCrmAnswered(access.uid, workspaces.map((w) => w.id).join(","));
  const offer = !answered || state === "loading" || state === "failed" || state === "unpaid" ? null : state !== "ready" || !workspaces.some((w) => !w.closed) ? false : paid || opened ? true : null;
  useEffect(() => { if (offer !== null) offerScan(offer); }, [offer]);
}

/** Words that aren't finished, a window, or anything else that would be lost: also in a text they've just stepped out of. */
const inTheMiddle = (): boolean => busyHere() || [...document.querySelectorAll<HTMLElement>("[contenteditable=true]")].some((e) => !!e.textContent?.trim());
/** How long a change that was refused keeps its page, while nobody can say why. */
const HELD_MS = 5 * 60_000;
/** 0069: a team's CRM opens or closes while somebody is writing, in it or in the form that asks for it, or as what they've just done in it is
 *  refused. What's on the screen stays then, and says that it has `changed`, until they go on themselves. */
function useInTheMiddle(workspace: CrmWorkspace | null, sure: boolean) {
  const drawn = useRef<{ id: string; closed: boolean; held: boolean } | null>(null), [, again] = useReducer((n: number) => n + 1, 0);
  /** the one whose CRM is really on the screen: one that hasn't opened yet has nothing in it */
  const [open, setOpen] = useState<string | null>(null), isOpen = useRef(open);
  const refused = useRef(0), [lost, setLost] = useState<LostCell[]>([]);
  const goOn = useCallback(() => { drawn.current = null; refused.current = 0; setLost([]); again(); }, []);
  const hold = useCallback((on: boolean) => { refused.current = on ? Date.now() : 0; }, []), lose = useCallback((cells: LostCell[]) => {
    const key = ({ attributeId, row }: LostCell) => `${attributeId} ${row.entry?.id ?? row.record.id}`, now = new Set(cells.map(key));
    setLost((had) => [...had.filter((c) => !now.has(key(c))), ...cells]);      // (tried again: the last of it counts)
  }, []);
  const show = useCallback((id: string | null) => { isOpen.current = id; setOpen(id); }, []);
  const was = drawn.current, closed = !!workspace?.closed;
  // (on the app's closed page there's nothing to write: it opens by itself)
  const mayHold = was?.closed ? !isNative() : isOpen.current === workspace?.id;
  const changed = !!workspace && was?.id === workspace.id && was.closed !== closed && mayHold && (was.held || Date.now() - refused.current < HELD_MS || inTheMiddle());
  drawn.current = workspace && (sure || changed) ? { id: workspace.id, closed: changed ? !closed : closed, held: changed } : null;
  const id = workspace?.id;
  useEffect(() => () => { refused.current = 0; setLost([]); }, [id]);
  const told = useMemo(() => (lost.length ? { cells: lost, done: () => setLost([]) } : undefined), [lost]);
  return { changed, goOn, opened: open === id ? open : null, show, hold, lost: told, lose };
}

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
  if (error.code === "CRM_FORBIDDEN") return <NotLetIn error={error} access={access} />;
  if (error.code === "NOT_READY") return <NotOn retry={retry} />;
  return <Failed offline={false} onRetry={retry} message={error.message} />;
}

/** Their role says they could be let in, so it may be that the team hasn't got the CRM (0069): asked once more, and with that answer its
 *  page is there by itself. With no answer it says so, rather than that they aren't on the team. */
function NotLetIn({ error, access }: { error: CrmError; access: Access }) {
  const silent = useAskAgain(access.uid), out = /signed out/.test(error.message);
  const [asking, setAsking] = useState(() => !out && (!!access.paid || silent));
  useEffect(() => {
    if (out) return;
    let live = true;
    void askNow(access.uid).then(() => { if (live) setAsking(false); });
    return () => { live = false; };
  }, [access.uid, out]);
  if (asking) return <FullLoader />;
  if (silent && !out) return <Unchecked access={access} onAgain={access.retry} />;
  // (signed out, or taken out of the workspace since)
  return <Notice art="users" title="You can't open this CRM" body={error.message}><Button variant="primary" onClick={access.retry}>Try again</Button></Notice>;
}

/** Nobody has said for now whether the team has it. It goes on asking, and with the answer the right page is there by itself. */
function Unchecked({ access, onAgain }: { access: Access; onAgain(): void }) {
  useAskAgain(access.uid);
  return (
    <Notice art="layers" title="We couldn’t check that just now" body={`Kanbo didn’t hear whether ${access.workspace?.name ?? "your team"} has the CRM. Nothing is lost. It goes on trying, and the page opens by itself.`}>
      <Button variant="primary" onClick={onAgain}>Try again</Button>
    </Notice>
  );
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
