// The built website as Vercel serves it (the same rules for what a page may load), with a clock that stands on Monday 4 January 2027, 09:53,
// and a list of everything that goes wrong in the page (window.__wrong). Built without an address for a server, it's the demo: made-up data.
import { createServer } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize } from "node:path";
const KIND = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".webmanifest": "application/manifest+json", ".ico": "image/x-icon", ".jpg": "image/jpeg", ".webp": "image/webp" };
const START = `(() => { const R = Date, off = new R("2027-01-04T09:53:00").getTime() - R.now();
  class D extends R { constructor(...a) { if (a.length) super(...a); else super(R.now() + off); } static now() { return R.now() + off; } } window.Date = D;
  addEventListener("beforeunload", (e) => e.stopImmediatePropagation());   // (no “leave this page?”: each part begins anew)
  const wrong = window.__wrong = []; addEventListener("error", (e) => wrong.push("ERROR " + (e.message || e.target && (e.target.src || e.target.href)) + " " + (e.error && e.error.stack || "").slice(0, 300)), true);
  addEventListener("unhandledrejection", (e) => wrong.push("NOT CAUGHT " + String(e.reason && e.reason.stack || e.reason).slice(0, 400)));
  addEventListener("securitypolicyviolation", (e) => wrong.push("NOT ALLOWED " + e.violatedDirective + " " + e.blockedURI));
  // what moves the Calendar's hours, and the window's size, in the first seconds
  const log = window.__hours = [], note = (w) => log.length < 80 && log.push(Math.round(performance.now()) + " " + w), real = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop"), its = (s) => Math.round(real.get.call(s)) + " of " + s.clientHeight + "/" + s.scrollHeight;
  Object.defineProperty(Element.prototype, "scrollTop", { configurable: true, get: real.get, set(v) { real.set.call(this, v); if (this.classList.contains("kcg-scroll")) note("set to " + Math.round(v) + ": " + its(this)); } });
  const size = () => note("window " + innerWidth + "x" + innerHeight); size(); addEventListener("resize", size); addEventListener("scroll", (e) => { const s = e.target; if (s.classList && s.classList.contains("kcg-scroll")) note("at " + its(s)); }, true);
  // another stylesheet that takes its time (late.mjs), and how long the page's own were there without effect
  const late = sessionStorage.getItem("__late"), come = new Set(); window.__bare = 0; document.addEventListener("load", (e) => come.add(e.target), true);
  if (late === "without") { const its = document.addEventListener; document.addEventListener = function (t, f, o) { if (t !== "load" || o !== true) its.call(this, t, f, o); }; }
  if (late) { const t = setInterval(() => { if (!document.styleSheets.length) return; clearInterval(t); const l = document.createElement("link"); l.rel = "stylesheet"; l.href = "/__late.css?" + performance.now(); document.head.append(l); }, 4);
    let was = 0; const look = (n) => { const on = [...document.styleSheets]; if (was && [...document.querySelectorAll('link[rel="stylesheet"]')].some((l) => come.has(l) && l.sheet && !on.includes(l.sheet))) window.__bare += n - was; was = n; requestAnimationFrame(look); }; requestAnimationFrame(look); }
  const say = console.error; console.error = (...a) => { wrong.push("console: " + a.map(String).join(" ").slice(0, 300)); say.apply(console, a); }; })();`;
export function serve(root, port = 4173) {
  const rules = JSON.parse(readFileSync("vercel.json", "utf8")).headers.find((h) => h.source === "/(.*)").headers.filter((h) => !/transport|https/i.test(h.key)).map((h) => [h.key, h.value.replace(/;?\s*upgrade-insecure-requests/g, "")]);
  const page = readFileSync(join(root, "index.html"), "utf8").replace(/<head>/i, '<head><script src="/__start.js"></script>');
  return new Promise((ready) => createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, "http://x").pathname), at = join(root, normalize(path));
    for (const [k, v] of rules) res.setHeader(k, v);
    if (path === "/__plain.html") { res.setHeader("content-type", KIND[".html"]); return res.end('<!DOCTYPE html><html lang="en"><body><h1>A page with nothing of Kanbo on it</h1><p>Words, and a <button>button</button></p></body></html>'); }
    if (path === "/__late.css") { res.setHeader("content-type", KIND[".css"]); return void setTimeout(() => res.end("/* late */"), 3000); }
    if (path === "/__start.js") { res.setHeader("content-type", KIND[".js"]); return res.end(START); }
    if (path !== "/" && existsSync(at) && statSync(at).isFile()) { res.setHeader("content-type", KIND[extname(at)] ?? "application/octet-stream"); return res.end(readFileSync(at)); }
    res.setHeader("content-type", KIND[".html"]); res.end(page);
  }).listen(port, "127.0.0.1", () => ready(`http://127.0.0.1:${port}`)));
}
