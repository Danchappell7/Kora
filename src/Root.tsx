/* ============================================================
   KANBO — the product's front door, loaded straight after the entry:
   the session (AuthProvider), then exactly one of
     • a password or confirmation link   UpdatePasswordScreen
     • the sign-in site                  PublicSite
     • an AI app asking to connect       OAuthConsentPage (its own chunk)
     • the CRM                           CrmApp at /crm (its own chunk)
     • the app                           App (its own chunk)
     • /admin                            AdminApp
   in the same order App checks them (App keeps its own checks too).
   Before any of the last four: the Terms, once (TermsFirst), and an
   invitation to another address (InviteQuestion). In the phone app one
   page stands in for all of it when the app is too old (UpdateNeeded).
   So a visitor who isn't signed in never downloads the app, and a
   signed-in person never downloads the sign-in site. While the
   session is restored, and while either one's code arrives, the app's
   loading silhouette shows, as it always has.
   ============================================================ */
import { Suspense, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import "./lib/beforeLeaving"; // (before anything here listens for Back)
import { AuthProvider, useAuth } from "./auth/AuthProvider";
import { AppleConnected } from "./auth/AppleConnected";
import { InviteQuestion } from "./auth/InviteQuestion";
import { FullLoader } from "./components/FullLoader";
import { TermsFirst } from "./components/TermsAsk";
import { UpdateNeeded } from "./components/UpdateNeeded";
import { AdminApp, App, AREA_EVENT, crmArea, isCrmPath, OAuthConsentPage, PublicSite, safetyChunk, SafetyWindow, UpdatePasswordScreen } from "./entryChunks";
import { forgetOAuthRequest, isOAuthAuthorizePath, takeOAuthRequest } from "./lib/oauthRequest";
import { rememberSlackLink, slackLinkTokenFromUrl } from "./lib/slackLinkToken";
import { emailConfirmTokenFromUrl, rememberEmailConfirm } from "./lib/emailInKanbo";
import { rememberSettingsLink } from "./lib/settingsLink";
import { crmTheme, kanboTheme, paintTheme } from "./lib/crmTheme";
import { keepZone } from "./lib/deviceZone";
import { isNative } from "./lib/native";
import { keepMeetings } from "./lib/beforeMeeting";
import { forgetSoon, keepSoon, soonChunk, useSoon } from "./lib/soon";
import { keepPhone, leftElsewhere, quietRing } from "./lib/phoneNotices";
import { offerScan } from "./lib/scanOffer";
import { keepAgreements } from "./lib/agreements";
import { useTooOld, watchVersion } from "./lib/appVersion";
import { endAsk, keepSafety, useSafety, useSafetyAsk } from "./lib/safety";
import { prefetchWhenIdle } from "./lib/lazyLoad";
import { Brought } from "./components/Brought";
import { Placed } from "./components/Placed";
import { ErrorBoundary } from "./components/ErrorBoundary";

export default function Root({ admin = false }: { admin?: boolean }) {
  return (
    <AuthProvider>
      {admin ? <Suspense fallback={null}><AdminApp /></Suspense> : <Current><TermsFirst><InviteQuestion><Gate /></InviteQuestion></TermsFirst><AppleConnected /><Safety /><Zone /><Soon /></Current>}
    </AuthProvider>
  );
}

/** In the phone app: Kanbo, unless this version is too old for its server. */
function Current({ children }: { children: ReactNode }) {
  const old = useTooOld();
  useEffect(() => watchVersion(), []);
  return old ? <UpdateNeeded /> : <>{children}</>;
}

/** Report and Block (0064), over whichever area is open: who this person has blocked, and the window for either. */
function Safety() {
  const { user } = useAuth(), uid = user?.id ?? null;
  return <SafetyOf key={uid ?? "nobody"} uid={uid} />;
}
function SafetyOf({ uid }: { uid: string | null }) {
  // one that's open already is the one's who has just gone, with their words in it: never drawn for the next, and put away
  const open = useSafetyAsk(), [before] = useState(open), ask = open === before ? null : open;
  const { on } = useSafety(), used = useRef(false);
  useLayoutEffect(() => () => endAsk(), []);
  useEffect(() => keepSafety(uid), [uid]);
  // the window is there before it's asked for: Report is often pressed where the signal is poor. And if it can't be had after
  // all, that's said in its place, over the page that's open, not instead of it.
  useEffect(() => (on && uid ? prefetchWhenIdle([safetyChunk]) : undefined), [on, uid]);
  if (ask) used.current = true;
  if (!used.current) return null;
  const close = () => { used.current = false; endAsk(); };          // (not only shut: drawn again, it would fail again)
  return <ErrorBoundary inline floating name="safety" onHome={close} homeLabel="Close"><Suspense fallback={null}><SafetyWindow ask={ask} me={uid} /></Suspense></ErrorBoundary>;
}

/** Where they are (0065): a task due at 15:00 rings at 15:00 there. */
function Zone() {
  const { user } = useAuth(), uid = user?.id ?? null;
  useEffect(() => keepZone(uid), [uid]);
  useEffect(() => keepPhone(uid), [uid]);
  useEffect(() => keepMeetings(uid), [uid]);
  useEffect(() => keepAgreements(uid), [uid]);
  // (in the app: asked with the sign-in, so that its bar knows by the time it's drawn. The website's link to the CRM is always there)
  useEffect(() => { if (uid && isNative()) void import("./lib/crmPlan").then((m) => m.askNow(uid), () => { /* the bar asks */ }); }, [uid]);
  return isNative() ? <><Brought key={uid ?? "nobody"} uid={uid} /><Placed uid={uid} /></> : null;
}

/** Before a meeting, on the website: in a corner of whichever area is open. */
function Soon() {
  const { user } = useAuth(), uid = user?.id ?? null, { cards, now } = useSoon(), Card = soonChunk.loaded?.SoonCard;
  useEffect(() => keepSoon(uid), [uid]);
  return Card && cards.length ? <Card cards={cards} now={now} /> : null;
}

/** Kanbo or its CRM, by the address: Back and Forward cross between them too. */
function onAreaChange(cb: () => void): () => void {
  window.addEventListener("popstate", cb);
  window.addEventListener(AREA_EVENT, cb);
  return () => { window.removeEventListener("popstate", cb); window.removeEventListener(AREA_EVENT, cb); };
}
const inCrm = () => isCrmPath(window.location.pathname);

export function Gate() {
  const auth = useAuth();
  const crm = useSyncExternalStore(onAreaChange, inCrm, inCrm);
  // the CRM has its own light or dark (light to begin with), from its loader on; Kanbo's is back as they leave
  useLayoutEffect(() => { if (!crm) return; paintTheme(crmTheme()); return () => paintTheme(kanboTheme()); }, [crm]);
  // 0049: a Slack app link (/link/slack?t=…) opened signed out: keep its token through signing in
  // (a Google sign-in comes back to the home page), so the app opens "Link Slack…" straight after
  const signedOut = auth.configured && !auth.loading && !auth.user;
  useEffect(() => {
    if (!signedOut) return;
    const t = slackLinkTokenFromUrl(window.location.href);
    if (t) rememberSlackLink(t);
    // 0060: the link Kanbo emails to confirm an extra address, likewise
    const e = emailConfirmTokenFromUrl(window.location.href);
    if (e) rememberEmailConfirm(e);
    void quietRing();                // (a block that runs is theirs, not the next person's: nor is its end)
    void leftElsewhere();            // (and the phone's own window doesn't name their projects any more)
    forgetSoon();                    // (on the website: what their meetings are called, and the notices of them)
    offerScan(false);                // (nor does its icon lead into their CRM)
    rememberSettingsLink();          // (0064: the email about a report opens Settings › Reports)
  }, [signedOut]);
  // 0050: an AI app's "connect to Kanbo" (/oauth/authorize?…): kept through signing in, out of the
  // address bar at once, then asked instead of opening the app. Null: nobody's asking.
  const [oauthQuery, setOauthQuery] = useState<string | null>(takeOAuthRequest);
  const closeOAuth = () => {
    forgetOAuthRequest();
    setOauthQuery(null);
    if (isOAuthAuthorizePath(window.location.pathname)) {
      try { window.history.replaceState(window.history.state, "", "/"); } catch { /* not a browser */ }
    }
  };
  if (auth.recovery) return <Suspense fallback={<FullLoader />}><UpdatePasswordScreen /></Suspense>;
  // still restoring the session: a loader, never a flash of the marketing site
  if (auth.configured && auth.loading) return <FullLoader />;
  if (auth.configured && !auth.user) return <Suspense fallback={<FullLoader />}><PublicSite /></Suspense>;
  if (oauthQuery !== null) return <Suspense fallback={<FullLoader />}><OAuthConsentPage query={oauthQuery} email={auth.user?.email ?? null} onClose={closeOAuth} /></Suspense>;
  if (crm) { const { CrmApp } = crmArea(); return <Suspense key="crm" fallback={<FullLoader />}><CrmApp /></Suspense>; }
  return <Suspense key="app" fallback={<FullLoader />}><App /></Suspense>;
}
