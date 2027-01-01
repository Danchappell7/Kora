/* ============================================================
   KANBO — which links to the website open the phone app.
   An iPhone reads the list in /.well-known/apple-app-site-association, an
   Android phone in the app itself (AndroidManifest.xml), once it has found us
   in /.well-known/assetlinks.json. This is the one list: the website's build
   writes both files from it (vite.config.ts), and appLinks.test.ts holds the
   manifest to it.

   A page is only on it when the app shows it itself: what the app would send
   on to the browser (native.ts, isOutside) would come straight back to it.
   And never anything somebody is being sent back with after signing in or
   allowing something: the browser that left has the other half of the secret.
   ============================================================ */
import type { AppIds } from "../../supabase/functions/_shared/appIds";

/** Somebody coming back: from a sign-in, a calendar or mailbox they connected, Canva, a payment; or an email that lets them in. */
const COMING_BACK = ["token_hash", "code", "access_token", "error", "email_confirm", "calendar", "mail", "photo", "canva", "billing"];
/** "/" opens the app only with one of these: a task, or an invitation for somebody who has an account. */
const AT_THE_FRONT = ["task", "claim"];
/** These pages, and what's under them. (/crm/campaigns/ with its stroke: Canva comes back to the page without one.) */
export const PAGES = ["/today", "/inbox", "/tasks", "/projects", "/p/", "/team",
  ...["o/", "l/", "notifications", "tasks", "emails", "notes", "calls", "ask", "reports", "sequences", "workflows", "campaigns/", "settings"].map((p) => `/crm/${p}`)];
const ONLY = ["/crm"];

/** As Apple writes it. The first that fits counts, and an address that fits none stays in the browser. "?*" is at least one letter:
 *  something that isn't in the address may count as empty. */
interface Rule { "/"?: string; "?"?: Record<string, string>; exclude?: true }
const rules = (): Rule[] => [
  ...COMING_BACK.map((k): Rule => ({ "?": { [k]: "?*" }, exclude: true })),
  ...AT_THE_FRONT.map((k): Rule => ({ "/": "/", "?": { [k]: "?*" } })),
  ...ONLY.map((p): Rule => ({ "/": p })), ...PAGES.map((p): Rule => ({ "/": `${p}*` })),
];

/** The files, by where the website has them. Without what Apple or Google knows us by, that one isn't there. (`webcredentials` and
 *  `get_login_creds`: a password saved for the website is offered in the app.) */
export function linkFiles(ids: Pick<AppIds, "team" | "bundle" | "android">): Record<string, unknown> {
  const app = `${ids.team}.${ids.bundle}`, keys = ids.android.filter((k) => /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(k));
  return {
    ...(/^[A-Z0-9]{10}$/.test(ids.team) ? { ".well-known/apple-app-site-association": { applinks: { details: [{ appIDs: [app], components: rules() }] }, webcredentials: { apps: [app] } } } : {}),
    ...(keys.length ? { ".well-known/assetlinks.json": [{ relation: ["delegate_permission/common.handle_all_urls", "delegate_permission/common.get_login_creds"],
      target: { namespace: "android_app", package_name: ids.bundle, sha256_cert_fingerprints: keys } }] } : {}),
  };
}
