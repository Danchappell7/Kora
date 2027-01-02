/* ============================================================
   KANBO — what the first download can load next. The entry itself
   (main.tsx) is only React, the error boundary, toasts, monitoring and
   the stylesheet; each kind of page is its own chunk:
     /privacy, /terms,         Legal
     /support, /delete-account
     /f/<token>                the public request form
     /book/<code>,             somebody's booking link, and one
     /booking/<token>          booking for whoever made it
     /unsubscribe              the CRM's unsubscribe page
     everything else           Root: the session, then the sign-in
                               site (signed out), the app (signed in),
                               the CRM (/crm), an AI app's consent page
                               (/oauth/authorize) or /admin
   so a public page never downloads the app, and a visitor who isn't
   signed in never downloads it either.
   ============================================================ */
import { chunk, lazyComponent, type Chunk } from "./lib/lazyLoad";
import { isNative } from "./lib/native";

export const rootChunk = chunk(() => import("./Root"));
export const appChunk = chunk(() => import("./App"));
export const signInChunk = chunk(() => import("./auth/LoginScreen"));
export const adminChunk = chunk(() => import("./admin/AdminApp"));
export const legalChunk = chunk(() => import("./components/Legal"));
export const publicFormChunk = chunk(() => import("./public/PublicFormPage"));
export const bookChunk = chunk(() => import("./components/book/BookPage"));
export const unsubscribeChunk = chunk(() => import("./public/UnsubscribePage"));
export const oauthConsentChunk = chunk(() => import("./components/oauth/OAuthConsentPage"));
export const safetyChunk = chunk(() => import("./components/safety/SafetyWindow"));

export const Root = lazyComponent(rootChunk, (m) => m.default, "Root");
export const App = lazyComponent(appChunk, (m) => m.default, "App");
export const PublicSite = lazyComponent(signInChunk, (m) => m.PublicSite, "PublicSite");
export const UpdatePasswordScreen = lazyComponent(signInChunk, (m) => m.UpdatePasswordScreen, "UpdatePasswordScreen");
export const PendingApproval = lazyComponent(signInChunk, (m) => m.PendingApproval, "PendingApproval");
export const AdminApp = lazyComponent(adminChunk, (m) => m.AdminApp, "AdminApp");
export const LegalPage = lazyComponent(legalChunk, (m) => m.LegalPage, "LegalPage");
export const PublicFormPage = lazyComponent(publicFormChunk, (m) => m.default, "PublicFormPage");
export const BookPage = lazyComponent(bookChunk, (m) => m.default, "BookPage");
export const UnsubscribePage = lazyComponent(unsubscribeChunk, (m) => m.default, "UnsubscribePage");
export const OAuthConsentPage = lazyComponent(oauthConsentChunk, (m) => m.OAuthConsentPage, "OAuthConsentPage");
/** Report and Block: over Kanbo and over the CRM */
export const SafetyWindow = lazyComponent(safetyChunk, (m) => m.SafetyWindow, "SafetyWindow");

/* ---------------- the CRM: its own area, at /crm ---------------- */
const makeCrm = () => { const c = chunk(() => import("./crm/CrmApp")); return { chunk: c as Chunk, CrmApp: lazyComponent(c, (m) => m.default, "CrmApp") }; };
let crm: ReturnType<typeof makeCrm> | null = null;
/** The CRM's chunk and page. Declared on first use, so nothing that loads "every chunk" loads a whole second app. */
export const crmArea = () => (crm ??= makeCrm());

/** /crm and everything under it (never /crmx), in capitals too. lib/nav.ts leaves these addresses alone. */
export const isCrmPath = (pathname: string): boolean => /^\/crm(\/|$)/i.test(pathname);
/** /CRM typed in capitals: the same page, with its address in small letters. Before anything reads the address. */
export function tidyCrmAddress(): void {
  const { pathname, search, hash } = window.location;
  if (isCrmPath(pathname) && !pathname.startsWith("/crm")) window.history.replaceState(window.history.state, "", pathname.toLowerCase() + search + hash);
}

/** Root's gate listens for this (and for Back): the address now belongs to the other area. */
export const AREA_EVENT = "kanbo:area";
/** Between Kanbo and the CRM. In the page when nothing would be lost, so it's instant and saves on their way carry on;
 *  when something is unsaved, as an ordinary page load, so the browser asks first as it always does (the phone app asks itself).
 *  `instead`: in the place of this address, which only leads on (Back would come straight here again). */
export function switchArea(href: string, instead = false): void {
  const { pathname, search } = window.location;
  if (isCrmPath(href.split(/[?#]/)[0]) && !isCrmPath(pathname)) {
    try { sessionStorage.setItem("kanbo-crm-from", pathname + search); } catch { /* storage blocked: Back to Kanbo opens Today */ }
  }
  // (within: this page stays, and so does what's kept beside it, as the Calendar's half-written words are)
  const leaving = Object.assign(new Event("beforeunload", { cancelable: true }), { within: true });
  window.dispatchEvent(leaving);
  if (leaving.defaultPrevented) {
    if (!isNative()) { window.location.assign(href); return; }
    // (an iPhone's app would leave without a word: no browser is there to ask. A pressed notice comes this way too)
    if (!window.confirm("Leave this page? What you haven’t saved here would be lost.")) return;
  }
  window.history[instead ? "replaceState" : "pushState"]({}, "", href);
  window.dispatchEvent(new Event(AREA_EVENT));
}

/** In the phone app the session is in the phone's safe, which answers too late for this. The copy of their tasks goes when they
 *  sign out (data/store.ts), and the CRM's answer likewise (crm/access.ts). */
const APP_IN = /^(kanbo-offline-snapshot|kanbo-crm-access)$/;
/** A stored Supabase session (supabase-js keeps it as sb-<ref>-auth-token), or an
 *  OAuth return that's about to become one. Demo mode (no backend) is always "in". */
export function likelySignedIn(opts: { configured: boolean; storage?: Pick<Storage, "length" | "key"> | null; href?: string }): boolean {
  if (!opts.configured) return true;
  try {
    const s = opts.storage;
    if (s) for (let i = 0; i < s.length; i++) if ((isNative() ? APP_IN : /^sb-.+-auth-token$/).test(s.key(i) ?? "")) return true;
  } catch { /* storage blocked */ }
  const href = opts.href ?? "";
  return /[?&]code=|[#&]access_token=/.test(href);
}
