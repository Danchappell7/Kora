import { afterEach, describe, expect, it, vi } from "vitest";
import { linkFiles, PAGES } from "./appLinks";
import { __resetNativeForTests, arrive, onArrive, SITE } from "./native";
import { routeOf } from "./nav";
import { PUBLIC_PAGES } from "./publicPages";
import { parseCrmPath } from "../crm/router";
import { APP_IDS } from "../../supabase/functions/_shared/appIds";
import manifest from "../../app/android/app/src/main/AndroidManifest.xml?raw";
import entitlements from "../../app/ios/App/App/App.entitlements?raw";

const ID = "0a0a0a0a-0000-4000-8000-000000000001", CLAIM = "I".repeat(43), KEY = Array(32).fill("AB").join(":");
const IDS = { team: "ABCDE12345", bundle: "uk.co.kanbo.app", android: [KEY] };
/** What's sent to people: a task, a project, a page of the CRM, an invitation to somebody who has an account. */
const OPENS = ["/today", "/today/week", "/inbox", "/tasks", "/tasks/waiting?due=today", "/projects", "/projects/goals", `/p/${ID}`, `/p/${ID}/updates`, "/team/pulse",
  "/crm", `/crm?ws=${ID}`, "/crm/o/people", `/crm/o/companies/${ID}/comments?ws=${ID}`, `/crm/l/${ID}`, `/crm/tasks/${ID}?ws=${ID}`, "/crm/notifications", `/crm/emails?open=${ID}`, "/crm/settings/email", `/crm/campaigns/${ID}/report`];
/** …and these at the front, which an Android phone tells apart from Android 15. */
const AT_THE_FRONT = [`/?task=${ID}`, `/?task=${ID}&comment=${ID}`, `/?claim=${CLAIM}`];
/** Somebody on the way back to the browser that sent them off, and the website's own pages. */
const STAYS = ["/", "", "/?token_hash=x&type=invite", `/?token_hash=x&type=invite&claim=${CLAIM}`, "/?token_hash=x&type=recovery", "/?code=abc", "/?error=access_denied&error_description=x", "/#access_token=x&type=recovery",
  "/#apple=1&state=web.x&id_token=x", "/?email_confirm=x", "/?calendar=finish&calendar_state=x&calendar_code=x", "/?mail=finish&mail_state=x", "/?photo=finish&photo_code=x", "/?billing=success",
  "/crm/campaigns?canva=finish&canva_state=x&canva_code=x", ...PUBLIC_PAGES, "/admin", "/f/abc", "/e/o/x", "/unsubscribe?m=x", "/oauth/authorize?client_id=x", "/mcp", "/link/slack?t=x", "/calendar", "/forms", "/api/logo", "/.well-known/assetlinks.json"];

/** As Apple describes it: the first rule that fits counts, and none is a no. (Something that isn't in the address counts as empty here: the stricter reading.) */
type Rule = { "/"?: string; "?"?: Record<string, string>; exclude?: boolean };
const like = (pattern: string, s: string): boolean => new RegExp("^" + pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/[*?]/g, (c) => (c === "*" ? ".*" : ".")) + "$").test(s);
const iphone = (address: string): boolean => {
  const u = new URL(address, SITE), file = linkFiles(IDS)[".well-known/apple-app-site-association"] as { applinks: { details: { components: Rule[] }[] } };
  const rule = file.applinks.details[0].components.find((r) => like(r["/"] ?? "*", u.pathname) && Object.entries(r["?"] ?? {}).every(([k, v]) => like(v, u.searchParams.get(k) ?? "")));
  return !!rule && !rule.exclude;
};
/** As Android describes it: the paths first, any of them; then, from Android 15, the groups in their order, where everything in one must fit. */
const filter = [...new DOMParser().parseFromString(manifest, "text/xml").querySelectorAll("intent-filter")].find((f) => f.getAttribute("android:autoVerify") === "true")!;
const android = (address: string, version: 14 | 15): boolean => {
  const u = new URL(address, SITE), asked = u.search.slice(1).split("&");
  const fits = (d: Element): boolean => [...d.attributes].every(({ name, value }) => name === "android:path" ? u.pathname === value : name === "android:pathPrefix" ? u.pathname.startsWith(value)
    : name === "android:queryPrefix" ? asked.some((q) => q.startsWith(value)) : expect.fail(`this test doesn't know ${name}`));
  const all = [...filter.children], paths = all.filter((e) => e.tagName === "data" && !e.hasAttribute("android:scheme") && !e.hasAttribute("android:host"));
  if (paths.some(fits)) return true;
  const group = version < 15 ? undefined : all.find((e) => e.tagName === "uri-relative-filter-group" && [...e.children].every(fits));
  return group?.getAttribute("android:allow") === "true";
};

describe("links that open the app", () => {
  it("a task, a project, the CRM and an invitation do, on both phones", () => {
    for (const a of [...OPENS, ...AT_THE_FRONT]) expect([a, iphone(a), android(a, 15)]).toEqual([a, true, true]);
    for (const a of OPENS) expect([a, android(a, 14)]).toEqual([a, true]);
  });
  it("nobody on the way back from a sign-in, and none of the website's own pages", () => {
    for (const a of STAYS) expect([a, iphone(a), android(a, 15), android(a, 14)]).toEqual([a, false, false, false]);
  });
  it("an older Android phone leaves everything at the front to the browser: it can't tell a task from a sign-in", () => { for (const a of AT_THE_FRONT) expect([a, android(a, 14)]).toEqual([a, false]); });
  it("the Android app has the same pages on its list", () => {
    const paths = [...filter.querySelectorAll(":scope > data")];
    expect(paths.flatMap((d) => d.getAttribute("android:pathPrefix") ?? [])).toEqual(PAGES);
    expect(paths.flatMap((d) => d.getAttribute("android:path") ?? [])).toEqual(["/crm"]);
    expect(paths.flatMap((d) => d.getAttribute("android:host") ?? [])).toEqual([new URL(SITE).host]);
  });
  it("each is a page Kanbo has", () => {
    for (const p of PAGES) if (p.startsWith("/crm/")) expect([p, parseCrmPath(p + (p.endsWith("/") ? "x" : ""), "").page]).not.toEqual([p, "home"]); else expect([p, routeOf(p + (p.endsWith("/") ? ID : ""), "")]).not.toEqual([p, null]);
  });

  describe("in the app", () => {
    afterEach(() => { delete (globalThis as { Capacitor?: unknown }).Capacitor; __resetNativeForTests(); vi.unstubAllGlobals(); });
    it("each is shown by the app itself: sent on to the browser it would come straight back, for ever", () => {
      const opened = vi.fn(), loads: string[] = [], went: string[] = [];
      vi.stubGlobal("open", opened); vi.stubGlobal("Capacitor", { isNativePlatform: () => true, getPlatform: () => "android" });
      __resetNativeForTests((p) => loads.push(p)); onArrive((p) => went.push(p));
      for (const a of [...OPENS, ...AT_THE_FRONT]) arrive(SITE + a);
      expect(opened).not.toHaveBeenCalled();
      expect([...went, ...loads].sort()).toEqual([...OPENS, ...AT_THE_FRONT].sort());
      arrive("http://www.kanbo.co.uk/inbox"); expect(went.pop()).toBe("/inbox");
      arrive("http://www.kanbo.co.uk.elsewhere.example/inbox"); expect(went.pop()).toBe(`/?task=${ID}&comment=${ID}`);
    });
    it("the iPhone app says whose links it wants", () => { for (const what of ["applinks", "webcredentials"]) expect(entitlements).toContain(`<string>${what}:${new URL(SITE).host}</string>`); });
  });
});

describe("the two files on the website", () => {
  it("aren't there today: nothing opens the app before both companies know us", () => { expect(APP_IDS.team).toBe(""); expect(APP_IDS.android).toEqual([]); expect(linkFiles(APP_IDS)).toEqual({}); });
  it("each comes with what its own company knows us by, and never with half of it", () => {
    expect(Object.keys(linkFiles({ ...IDS, android: [] }))).toEqual([".well-known/apple-app-site-association"]);
    expect(Object.keys(linkFiles({ ...IDS, team: "" }))).toEqual([".well-known/assetlinks.json"]);
    expect(linkFiles({ ...IDS, team: "ABCDE1234", android: ["AB:CD", KEY.toLowerCase(), KEY.replace(/:/g, "")] })).toEqual({});
  });
  it("name the app as each wants it, and offer the website's saved passwords in it", () => {
    const f = linkFiles(IDS);
    expect(f[".well-known/apple-app-site-association"]).toMatchObject({ applinks: { details: [{ appIDs: ["ABCDE12345.uk.co.kanbo.app"] }] }, webcredentials: { apps: ["ABCDE12345.uk.co.kanbo.app"] } });
    expect(f[".well-known/assetlinks.json"]).toEqual([{ relation: ["delegate_permission/common.handle_all_urls", "delegate_permission/common.get_login_creds"], target: { namespace: "android_app", package_name: "uk.co.kanbo.app", sha256_cert_fingerprints: [KEY] } }]);
  });
});
