/* ============================================================
   KANBO — inside the iPhone and Android app. [app/]
   The app is this same code, packed in a small native shell (Capacitor: app/ in
   this repository). The shell puts window.Capacitor on the page before our code
   runs, so isNative() can be asked anywhere; on the website it's always false,
   and nothing in here does anything.

   The phone's own functions are called by name (phone("Share", "share", …)), not
   through the plugins' own packages: the website's download stays as it is, and
   their versions stand in one place, app/package.json.
   ============================================================ */

import { toTop } from "./appBar";

type Data = Record<string, unknown>;
interface Shell {
  isNativePlatform?(): boolean;
  getPlatform?(): string;
  nativePromise?(plugin: string, method: string, options?: Data): Promise<Data | undefined>;
  addListener?(plugin: string, event: string, heard: (data: Data) => void): unknown;
}
const shell = (): Shell | undefined => (globalThis as { Capacitor?: Shell }).Capacitor;

export const isNative = (): boolean => shell()?.isNativePlatform?.() === true;
export const platform = (): "ios" | "android" | "web" => (isNative() ? (shell()!.getPlatform?.() === "ios" ? "ios" : "android") : "web");

/** One of the phone's own functions. Rejects on the website, and in an app too old to have it. */
export async function phone(plugin: string, method: string, options: Data = {}): Promise<Data> {
  const s = shell();
  if (!isNative() || !s?.nativePromise) throw new Error("Only in the app");
  return (await s.nativePromise(plugin, method, options)) ?? {};
}
/** The same, for things that may quietly not happen (a vibration, the colour of the clock). */
const ask = (plugin: string, method: string, options?: Data): void => { phone(plugin, method, options).catch(() => { /* this phone, or this version of the app, can't */ }); };
const hear = (plugin: string, event: string, heard: (data: Data) => void): void => { try { shell()?.addListener?.(plugin, event, heard); } catch { /* not in this version of the app */ } };

/* ---------------- addresses ---------------- */

/** Where Kanbo lives on the web, and the front of the app's own addresses (another app, or a sign-in, sends people back with it). */
export const SITE = "https://www.kanbo.co.uk";
export const APP_FRONT = "uk.co.kanbo.app://open";

/** Our address as other people can open it: for links that are copied, sent or emailed. (In the app the page's own is "localhost".) */
export const siteOrigin = (): string => (isNative() ? SITE : window.location.origin);
/** One of our own pages, by the app's address or the website's. */
export const isOurs = (u: URL): boolean => (u.protocol === window.location.protocol && u.host === window.location.host) || (isNative() && u.origin === SITE);

/** The website's own pages: opened there, in the phone's browser. */
const OUTSIDE = /^\/(privacy|terms|unsubscribe|admin|oauth|f|e|mcp)(\/|$)/i;
/** Read only while the page loads, so these need a fresh one. */
const AFRESH = ["token_hash", "error", "email_confirm", "calendar", "mail", "photo", "settings", "workspace"];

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
  // (swapped by hand: older Android web views read an address with a front of its own differently)
  try { u = new URL(raw.toLowerCase().startsWith(APP_FRONT) ? SITE + "/" + raw.slice(APP_FRONT.length).replace(/^\/+/, "") : raw, SITE); } catch { return; }
  if (!isOurs(u)) return;
  const path = u.pathname.replace(/^\/{2,}/, "/") + u.search + u.hash;
  if (OUTSIDE.test(u.pathname)) openOutside(SITE + path);
  else if (AFRESH.some((k) => u.searchParams.has(k)) || u.pathname === "/link/slack") load(path);
  else if (ready) ready(path);
  else held = path;
}
/** (Its own function so tests can see it: a page can't watch itself load another.) */
let load = (path: string): void => window.location.assign(path);

let realOpen: typeof window.open | null = null;
/** In the phone's own browser, or whichever app the address belongs to. */
export function openOutside(url: string): void { (realOpen ?? window.open.bind(window))(url, "_blank", "noopener"); }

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
    if (isOurs(u) && (a.target === "_blank" || u.host !== window.location.host || OUTSIDE.test(u.pathname))) { e.preventDefault(); arrive(u.pathname + u.search + u.hash); }
  }, true);
}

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

/** The phone's own sheet for a file, with Save to Files, Mail, Messages and the rest. */
export async function saveFile(name: string, file: Blob): Promise<void> {
  // eslint-disable-next-line no-control-regex
  const path = `out/${name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(-120) || "Kanbo"}`, directory = "CACHE";
  // in pieces: the shell takes files as text, and a large one in one go would be in memory several times over
  for (let at = 0; at === 0 || at < file.size; at += PIECE) await phone("Filesystem", at ? "appendFile" : "writeFile", { path, directory, data: await base64(file.slice(at, at + PIECE)), ...(at ? {} : { recursive: true }) });
  const { uri } = await phone("Filesystem", "getUri", { path, directory });
  try { await phone("Share", "share", { files: [uri] }); } catch { /* they closed the sheet */ }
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

/* ---------------- the start ---------------- */

/** Before anything is drawn. Does nothing on the website. */
export function startNative(): void {
  if (!isNative()) return;
  const page = document.documentElement;
  page.dataset.native = platform();
  rememberBlobs();
  guardWindows();
  countSteps();

  // vibration: iPhones have none for pages, and Android's is coarse. Every place in Kanbo asks through this.
  try {
    Object.defineProperty(navigator, "vibrate", { configurable: true, value: (p: number | number[]) => {
      if (Array.isArray(p)) ask("Haptics", "notification", { type: "SUCCESS" }); else if (p > 0) ask("Haptics", "impact", { style: p > 15 ? "MEDIUM" : "LIGHT" });
      return true;
    } });
  } catch { /* it stays as it is */ }

  // the clock and the battery: dark on a light page, light on a dark one
  const paint = () => ask("SystemBars", "setStyle", { style: page.dataset.theme === "dark" ? "DARK" : "LIGHT" });
  paint();
  new MutationObserver(paint).observe(page, { attributes: true, attributeFilter: ["data-theme"] });

  // the bar at the bottom gives way to the keyboard (native.css)
  hear("Keyboard", "keyboardWillShow", () => { page.dataset.keyboard = ""; });
  hear("Keyboard", "keyboardWillHide", () => { delete page.dataset.keyboard; });

  hear("SystemBars", "statusTap", toTop);

  hear("App", "appUrlOpen", (d) => { if (typeof d.url === "string") arrive(d.url); });
  // Android's Back: a step back, and from the first page out of the app as in every other
  hear("App", "backButton", () => { if (step > 0) window.history.back(); else ask("App", "minimizeApp"); });

  // the start picture goes once there's something to see (and by itself after six seconds, whatever happens here)
  const root = document.getElementById("root"), shown = () => requestAnimationFrame(() => requestAnimationFrame(() => ask("SplashScreen", "hide", { fadeOutDuration: 200 })));
  if (!root || root.childElementCount) shown();
  else { const seen = new MutationObserver(() => { if (root.childElementCount) { seen.disconnect(); shown(); } }); seen.observe(root, { childList: true }); }
}

/** Tests only. */
export function __resetNativeForTests(loads?: (path: string) => void): void {
  uncount(); uncount = () => {}; step = 0;
  ready = null; held = null; realOpen = null; load = loads ?? ((path) => window.location.assign(path));
}
