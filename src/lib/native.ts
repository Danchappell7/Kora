/* ============================================================
   KANBO — inside the iPhone and Android app. [app/]
   The app is this same code, packed in a small native shell (Capacitor: app/ in
   this repository). The shell puts window.Capacitor on the page before our code
   runs, so isNative() can be asked anywhere; on the website it's always false,
   and nothing in here does anything or is even in its download.

   The phone's own functions are called by name (phone("Share", "share", …)), not
   through the plugins' own packages: the website's download stays as it is, and
   their versions stand in one place, app/package.json.
   ============================================================ */

import { toTop } from "./appBar";
import { closeMenus } from "./backCloses";
import { crmThemeChoice, kanboThemeChoice } from "./crmTheme";
import { hearEdgeSwipes } from "./edgeSwipe";
import { goingAndBack } from "./pageGoing";
import { publicPageOf } from "./publicPages";
import { hearCalls } from "./rang";
import { keepUnsent } from "./unsentKept";
import { askedFor, backFromAway, keepWhileAway } from "./whileAway";

type Data = Record<string, unknown>;
interface Shell {
  isNativePlatform?(): boolean;
  getPlatform?(): string;
  nativePromise?(plugin: string, method: string, options?: Data): Promise<Data | undefined>;
  addListener?(plugin: string, event: string, heard: (data: Data) => void): unknown;
}
const shell = (): Shell | undefined => (globalThis as { Capacitor?: Shell }).Capacitor;

/** Built for the website, the answer is no before anything runs, and the builder leaves out all that only a phone needs. (The demo and the tests ask.) */
const MAY_BE = import.meta.env.DEV || import.meta.env.VITE_NATIVE === "1";
export const isNative = (): boolean => MAY_BE && shell()?.isNativePlatform?.() === true;
export const platform = (): "ios" | "android" | "web" => (isNative() ? (shell()!.getPlatform?.() === "ios" ? "ios" : "android") : "web");

/* Android's shell notes where a page's answers go only after it has passed on that page's first message. When the phone answered quicker than that, the
   answer went to the page before, and whoever had asked waited for ever: signed out, the fresh page stayed grey, now and then. So the first message of a
   page asks nothing. (Said as this file is read: lib/supabase asks for the sign-in as soon as it is.) */
if (platform() === "android") try { (globalThis as { androidBridge?: { postMessage(words: string): void } }).androidBridge?.postMessage('{"type":"kanbo"}'); } catch { /* an older web view: its answers can't go astray */ }

/** The iPad has the iPhone's app. (Should its page ever be given a computer's name, as Safari's are there, that's an iPad as well.) */
export const isIPad = (): boolean => platform() === "ios" && /iPad|Macintosh/.test(navigator.userAgent);
/** What to call what somebody holds: "still on this phone". */
export const inHand = (): "iPad" | "phone" => (isIPad() ? "iPad" : "phone");

/** One of the phone's own functions. Rejects on the website, and in an app too old to have it. */
export async function phone(plugin: string, method: string, options: Data = {}): Promise<Data> {
  const s = shell();
  if (!isNative() || !s?.nativePromise) throw new Error("Only in the app");
  return (await s.nativePromise(plugin, method, options)) ?? {};
}
/** The same, for things that may quietly not happen (a vibration, the colour of the clock). */
const ask = (plugin: string, method: string, options?: Data): void => { phone(plugin, method, options).catch(() => { /* this phone, or this version of the app, can't */ }); };
const hear = (plugin: string, event: string, heard: (data: Data) => void): void => { try { shell()?.addListener?.(plugin, event, heard); } catch { /* not in this version of the app */ } };
/** …the same for the rest of Kanbo, which can stop listening. */
export function onPhone(plugin: string, event: string, heard: (data: Data) => void): () => void { let on = true; if (isNative()) hear(plugin, event, (d) => { if (on) heard(d); }); return () => { on = false; }; }

/* ---------------- addresses ---------------- */

/** Where Kanbo lives on the web, and the front of the app's own addresses (another app, or a sign-in, sends people back with it). */
export const SITE = "https://www.kanbo.co.uk";
export const APP_FRONT = "uk.co.kanbo.app://open";

/** Our address as other people can open it: for links that are copied, sent or emailed. (In the app the page's own is "localhost".) */
export const siteOrigin = (): string => (isNative() ? SITE : window.location.origin);
/** One of our own pages, by the app's address or the website's. */
export const isOurs = (u: URL): boolean => (u.protocol === window.location.protocol && u.host === window.location.host) || (isNative() && u.origin === SITE);

/** The website's own pages: opened there, in the phone's browser. */
const isOutside = (path: string): boolean => !!publicPageOf(path) || /^\/(unsubscribe|admin|oauth|f|e|mcp)(\/|$)/i.test(path);
/** Read only while the page loads, so these need a fresh one. */
const AFRESH = ["token_hash", "claim", "error", "code", "email_confirm", "calendar", "mail", "photo", "settings", "workspace"];

/** An address sent to the app, as one of the website's. (Swapped by hand: older Android web views read an address with a front of its own differently.) */
const asOurs = (raw: string): string => (raw.toLowerCase().startsWith(APP_FRONT) ? SITE + "/" + raw.slice(APP_FRONT.length).replace(/^\/+/, "") : raw);

let ready: ((path: string) => void) | null = null, held: string | null = null;
/** Kanbo and the CRM say how to go somewhere in place. Whatever came before they were there is handed over at once. */
export function onArrive(go: (path: string) => void): () => void {
  if (!isNative()) return () => {};
  ready = go;
  if (held !== null) { const path = held; held = null; go(path); }
  return () => { if (ready === go) ready = null; };
}
/** Somebody opened a link to Kanbo: from another app, a notification, or one of our own pages. Anything that isn't ours is left alone. */
export function arrive(raw: string): void {
  let u: URL;
  try { u = new URL(asOurs(raw), SITE); } catch { return; }
  if (u.origin === SITE.replace("https", "http")) u.protocol = "https:";   // (written without the "s": the website opens it with one too)
  if (!isOurs(u)) return;
  askedFor();
  if (away && raw !== asOurs(raw)) { away(u); return; }   // (what they went to sign in for)
  if (/^#apple=/.test(u.hash)) {                            // (Apple's answer. The phone had shut Kanbo meanwhile: auth/apple.ts takes it as the page loads, if it's the one that was asked for)
    if (localStorage.getItem("kanbo-apple")) load("/?apple=1" + u.hash);
    return;
  }
  const path = u.pathname.replace(/^\/{2,}/, "/") + u.search + u.hash;
  if (isOutside(u.pathname)) openOutside(SITE + path);
  else if (AFRESH.some((k) => u.searchParams.has(k)) || u.pathname === "/link/slack") load(path);
  else {
    closeMenus();
    if (ready) ready(path); else held = path;
    if (u.pathname === "/search") keysForField(".ksr-input", 20_000);
  }
}
/** (Its own function so tests can see it: a page can't watch itself load another.) */
let load = (path: string): void => window.location.assign(path);

let realOpen: typeof window.open | null = null;
/** In the phone's own browser, or whichever app the address belongs to. */
export function openOutside(url: string): void { (realOpen ?? window.open.bind(window))(url, "_blank", "noopener"); }

/** How to say where a link goes: "Open " + this. */
export const elsewhere = (): string => (isNative() ? "in the browser" : "in a new tab");

/** The phone's own mail app, with a new email to these people. */
export function writeTo(to: string[], subject = ""): void { load(`mailto:${[...new Set(to)].map(encodeURI).join(",")}${subject && `?subject=${encodeURIComponent(subject)}`}`); }

/** An empty window is null on an iPhone, and on Android it is the app itself: writing a report into it would replace Kanbo.
 *  So in the app it's always null, our own pages open in place, and everything else opens outside. */
function guardWindows(): void {
  realOpen = window.open.bind(window);
  window.open = ((to?: string | URL) => {
    const s = String(to ?? "");
    if (!s || /^(about|blob|data|javascript):/i.test(s)) return null;
    let u: URL;
    try { u = new URL(s, window.location.href); } catch { return null; }
    if (isOurs(u)) arrive(u.pathname + u.search + u.hash); else openOutside(u.href);
    return null;
  }) as typeof window.open;
  document.addEventListener("click", (e) => {
    const a = (e.target as Element | null)?.closest?.<HTMLAnchorElement>("a[href]");
    if (!a || e.defaultPrevented) return;
    if (a.hasAttribute("download")) { e.preventDefault(); void handOver(a); return; }
    let u: URL;
    try { u = new URL(a.href, window.location.href); } catch { return; }
    if (isOurs(u) && (a.target === "_blank" || u.host !== window.location.host || isOutside(u.pathname))) { e.preventDefault(); arrive(u.pathname + u.search + u.hash); }
  }, true);
}

/* ---------------- signing in, and what's kept on the phone ---------------- */

let away: ((back: URL) => void) | null = null;
/** Signing in somewhere else (Google, a calendar) in the phone's own window: they refuse a page inside an app. The address it
 *  came back with, or null when the person closed it. */
export async function signInWindow(url: string): Promise<URL | null> {
  const byLink = new Promise<URL>((done) => { away = done; });
  try {
    const { url: back } = await phone("Kanbo", "signIn", { url });
    if (typeof back === "string") return new URL(asOurs(back));
    // an older browser opens a tab instead. Then the address comes as a link to the app, about when the tab goes
    return await Promise.race([byLink, new Promise<null>((done) => { setTimeout(done, 1000, null); })]);
  } finally { away = null; }
}
/** Apple's own sheet, on an iPhone. `nonce` is what Apple writes into its answer (src/auth/apple.ts). Null when the person closed it. */
export async function appleSheet(nonce: string): Promise<{ token: string; user: string; code?: string; name?: string } | null> {
  const a = await phone("Kanbo", "apple", { nonce });
  return typeof a.token === "string" ? (a as { token: string; user: string; code?: string; name?: string }) : null;
}
/** Off to another site to allow something (a calendar, a mailbox, a photo). On the website this page goes there and comes back
 *  to an address that's read as it loads; the app opens a window over this page. False: they closed it, and nothing has changed. */
export async function leaveFor(url: string): Promise<boolean> {
  if (!isNative()) { goingAndBack(); load(url); return true; }
  const back = await signInWindow(url);
  if (back) load(back.pathname + back.search);
  return !!back;
}
/** …and says so to the server, which then sends them back to the app instead of the website. */
export const fromPhone = (): { from?: "phone" } => (isNative() ? { from: "phone" } : {});

/** Without this answer there's no page at all, so it's asked for once more when none has come. */
const ASK_AGAIN_MS = 4000;
const surely = (ask: () => Promise<Data>): Promise<Data> => new Promise((done, fail) => {
  const again = setTimeout(() => { ask().then(done, fail); }, ASK_AGAIN_MS), then = <T,>(f: (x: T) => void) => (x: T) => { clearTimeout(again); f(x); };
  ask().then(then(done), then(fail));
});
/** The phone's own safe, for the sign-in: a web view's storage may be cleared when the phone runs low, and is copied into backups. */
export const safe = {
  getItem: async (key: string): Promise<string | null> => { try { const { value } = await surely(() => phone("Kanbo", "kept", { key })); return typeof value === "string" ? value : null; } catch { return null; } },
  setItem: async (key: string, value: string): Promise<void> => { try { await phone("Kanbo", "keep", { key, value }); } catch { /* signed in until the app is closed */ } },
  removeItem: async (key: string): Promise<void> => { try { await phone("Kanbo", "forget", { key }); } catch { /* it wasn't there */ } },
};

/* ---------------- Back ---------------- */

/** How many steps back there are. Counted here: what Android says leaves out every page reached without a touch (a link, a
 *  notification), and then Back would leave Kanbo from the middle of it. */
let step = 0;
function countSteps(): void {
  const h = window.history, push = h.pushState.bind(h), swap = h.replaceState.bind(h);
  const here = () => (h.state as { kStep?: number } | null)?.kStep, marked = (state: unknown) => ({ ...(state as object | null), kStep: step });
  step = here() ?? h.length - 1;
  h.pushState = (state, unused, url) => { step++; try { push(marked(state), unused, url); } catch (e) { step--; throw e; } };
  h.replaceState = (state, unused, url) => swap(marked(state), unused, url);
  swap(marked(h.state), "");
  // (a step without a number is a new one: a link to a place further down the same page)
  const heard = () => { const at = here(); if (at === undefined) { step++; swap(marked(h.state), ""); } else step = at; };
  window.addEventListener("popstate", heard, true);
  uncount = () => { window.removeEventListener("popstate", heard, true); h.pushState = push; h.replaceState = swap; };
}
let uncount = (): void => {};

/* ---------------- files, and paper ---------------- */

/** Printing goes through a window of its own, which the app doesn't have. */
export const canPrint = (): boolean => !isNative();

/** (A multiple of three, so each piece is whole in base64.) */
const PIECE = 3 * 256 * 1024;
const base64 = (part: Blob): Promise<string> => new Promise((done, fail) => {
  const r = new FileReader();
  r.onload = () => done(String(r.result).replace(/^[^,]*,/, "")); r.onerror = () => fail(r.error);
  r.readAsDataURL(part);
});

/** What goes to the phone's sheet is a file in here first, and stays: other apps read it after the sheet has gone, and nobody says when they've done. */
const OUT = { path: "out", directory: "CACHE" };
let going = 0;
/** So the last one goes when the next one comes, and all of them when somebody signs out. (Not from under one that's on its way.) */
const emptyOut = async (now = false): Promise<void> => { if (now || !going) await phone("Filesystem", "rmdir", { ...OUT, recursive: true }).catch(() => { /* there was nothing yet */ }); };
/** Signed out: what the phone itself still has of theirs. (A phone that doesn't answer doesn't keep anybody signed in.) */
export async function forgetOnPhone(): Promise<void> {
  if (!isNative()) return;
  await Promise.race([Promise.all([emptyOut(true), phone("KanboCards", "forget").catch(() => { /* an older app keeps nothing */ })]), new Promise((done) => setTimeout(done, 1500))]);
}

/** The phone's own sheet for a file, with Save to Files, Mail, Messages and the rest. */
export async function saveFile(name: string, file: Blob): Promise<void> {
  // eslint-disable-next-line no-control-regex
  const path = `${OUT.path}/${name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(-120) || "Kanbo"}`, { directory } = OUT;
  await emptyOut();
  going++;
  try {
    // in pieces: the shell takes files as text, and a large one in one go would be in memory several times over
    for (let at = 0; at === 0 || at < file.size; at += PIECE) await phone("Filesystem", at ? "appendFile" : "writeFile", { path, directory, data: await base64(file.slice(at, at + PIECE)), ...(at ? {} : { recursive: true }) });
    const { uri } = await phone("Filesystem", "getUri", { path, directory });
    try { await phone("Share", "share", { files: [uri] }); } catch { /* they closed the sheet */ }
  } finally { going--; }
}
/** A page of Kanbo, sent on through the phone's own sheet: Messages, Mail, whatever they have. False: this phone couldn't, so copy the link instead. */
export async function shareLink(title: string, url: string): Promise<boolean> {
  try { await phone("Share", "share", { title, text: title, url }); return true; }
  catch (e) { return /cancel/i.test(String((e as { message?: unknown } | null)?.message ?? e)); }   // (they closed the sheet)
}
/** What's behind the page's own blob: addresses. A download is over before its address could be read again: some are taken back in the same breath. */
const blobs = new Map<string, Blob>();
function rememberBlobs(): void {
  const make = URL.createObjectURL.bind(URL), drop = URL.revokeObjectURL.bind(URL);
  URL.createObjectURL = (o: Blob | MediaSource) => { const url = make(o); if (o instanceof Blob) blobs.set(url, o); return url; };
  URL.revokeObjectURL = (url: string) => { blobs.delete(url); drop(url); };
}
/** Every download in Kanbo is a link with a name for the file. The app has no downloads, so here it's the sheet instead. */
async function handOver(a: HTMLAnchorElement): Promise<void> {
  const url = a.href, name = a.download || decodeURIComponent(new URL(url, window.location.href).pathname.split("/").pop() ?? ""), mine = blobs.get(url);
  try { await saveFile(name, mine ?? await fetch(url).then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.blob(); })); }
  catch { if (/^https:/.test(url)) openOutside(url); }
}

/* ---------------- the keyboard ---------------- */

/** Something that's opened from outside to type in (a long press on the icon) is ready for it: the caret in `field`, unless it's in one
 *  already, and the keyboard up, which Android leaves down unless that came from a touch on the page. */
export function keysForField(field?: string, patience = 8000): void {
  if (!isNative()) return;
  const until = Date.now() + patience, typing = (): boolean => /^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName ?? "");
  const look = (): void => {
    if (field && !typing()) document.querySelector<HTMLElement>(field)?.focus({ preventScroll: true });
    if (!typing()) { if (Date.now() < until) setTimeout(look, 150); } else if (platform() === "android") ask("Keyboard", "show");
  };
  look();
}

/* ---------------- the start ---------------- */

/** How long the start picture waits for the page before it makes way for the grey outline. */
const START_MS = 2000;

const STILL = "kanbo-still";
/** Settings › Shortcuts › Vibrate: this phone's own choice, on until somebody turns it off. */
export const vibrates = (): boolean => { try { return localStorage.getItem(STILL) !== "1"; } catch { return true; } };
export function setVibrates(on: boolean): void { try { if (on) localStorage.removeItem(STILL); else localStorage.setItem(STILL, "1"); } catch { /* it stays as it was */ } }

/** Before anything is drawn. Does nothing on the website. */
export function startNative(): void {
  if (!isNative()) return;
  const page = document.documentElement;
  page.dataset.native = platform();
  backFromAway();
  // (on Today already: at its top, where the day begins)
  keepWhileAway(() => { if (/^\/(today)?$/.test(window.location.pathname)) toTop(); arrive("/today"); });
  hearCalls();
  void keepUnsent(safe);
  rememberBlobs();
  guardWindows();
  countSteps();
  if (platform() === "ios") hearEdgeSwipes();

  // vibration: iPhones have none for pages, and Android's is coarse. Every place in Kanbo asks through this, and Settings can turn it off.
  try {
    Object.defineProperty(navigator, "vibrate", { configurable: true, value: (p: number | number[]) => {
      if (!vibrates()) return false;
      if (Array.isArray(p)) ask("Haptics", "notification", { type: "SUCCESS" }); else if (p > 0) ask("Haptics", "impact", { style: p > 15 ? "MEDIUM" : "LIGHT" });
      return true;
    } });
  } catch { /* it stays as it is */ }

  // the clock and the battery: dark on a light page, light on a dark one. The keyboard, the date pickers and the phone's own
  // menus go by what's chosen in this area, so "the same as my phone" still changes when the phone does
  const paint = () => {
    const dark = page.dataset.theme === "dark";
    ask("SystemBars", "setStyle", { style: dark ? "DARK" : "LIGHT" });
    ask("Kanbo", "look", { theme: /^\/crm(\/|$)/.test(window.location.pathname) ? crmThemeChoice() : kanboThemeChoice(), paper: dark ? "#18191b" : "#ffffff" });
  };
  paint();
  new MutationObserver(paint).observe(page, { attributes: true, attributeFilter: ["data-theme"] });

  // the bar at the bottom gives way to the keyboard (native.css)
  hear("Keyboard", "keyboardWillShow", () => { page.dataset.keyboard = ""; });
  hear("Keyboard", "keyboardWillHide", () => { delete page.dataset.keyboard; });
  // (put away while Kanbo is out of sight, Android doesn't say so: the bar would stay away until the next time)
  document.addEventListener("visibilitychange", () => { if (document.hidden && platform() === "android") delete page.dataset.keyboard; });

  hear("SystemBars", "statusTap", toTop);

  hear("App", "appUrlOpen", (d) => { if (typeof d.url === "string") arrive(d.url); });
  // Android's Back: a step back, and from the first page out of the app as in every other
  hear("App", "backButton", () => { if (step > 0) window.history.back(); else ask("App", "minimizeApp"); });

  // the start picture goes once the page is there: from the picture straight to it, without its grey outline (FullLoader) flashing by in
  // between, and never before the phone has said how much of the edges it keeps. When the page is slow the outline does show, after START_MS
  // (and the picture goes by itself after six seconds, whatever happens here)
  const root = document.getElementById("root"); let late = !root;
  const look = () => {
    if (root && !(root.childElementCount && (late || !root.querySelector("[data-loading]")))) return;
    seen.disconnect(); clearTimeout(slow);
    requestAnimationFrame(() => requestAnimationFrame(() => ask("SplashScreen", "hide", { fadeOutDuration: 200 })));
  };
  const seen = new MutationObserver(look), slow = setTimeout(() => { late = true; look(); }, START_MS);
  if (root) seen.observe(root, { childList: true, subtree: true });
  look();
}

/** Tests only. */
export function __resetNativeForTests(loads?: (path: string) => void): void {
  uncount(); uncount = () => {}; step = 0;
  ready = null; held = null; going = 0; away = null; realOpen = null; load = loads ?? ((path) => window.location.assign(path));
}
