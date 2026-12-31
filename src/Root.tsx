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
   So a visitor who isn't signed in never downloads the app, and a
   signed-in person never downloads the sign-in site. While the
   session is restored, and while either one's code arrives, the app's
   loading silhouette shows, as it always has.
   ============================================================ */
import { Suspense, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import "./lib/beforeLeaving"; // (before anything here listens for Back)
import { AuthProvider, useAuth } from "./auth/AuthProvider";
import { FullLoader } from "./components/FullLoader";
import { AdminApp, App, AREA_EVENT, crmArea, isCrmPath, OAuthConsentPage, PublicSite, SafetyWindow, UpdatePasswordScreen } from "./entryChunks";
import { forgetOAuthRequest, isOAuthAuthorizePath, takeOAuthRequest } from "./lib/oauthRequest";
import { rememberSlackLink, slackLinkTokenFromUrl } from "./lib/slackLinkToken";
import { emailConfirmTokenFromUrl, rememberEmailConfirm } from "./lib/emailInKanbo";
import { crmTheme, kanboTheme, paintTheme } from "./lib/crmTheme";
import { loadSafety, useSafetyAsk } from "./lib/safety";

export default function Root({ admin = false }: { admin?: boolean }) {
  return (
    <AuthProvider>
      {admin ? <Suspense fallback={null}><AdminApp /></Suspense> : <><Gate /><Safety /></>}
    </AuthProvider>
  );
}

/** Report and Block (0064), over whichever area is open: who this person has blocked, and the window for either. */
function Safety() {
  const { user } = useAuth(), uid = user?.id ?? null, ask = useSafetyAsk(), used = useRef(false);
  useEffect(() => { void loadSafety(uid); }, [uid]);
  if (ask) used.current = true;
  return used.current ? <Suspense fallback={null}><SafetyWindow ask={ask} /></Suspense> : null;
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
