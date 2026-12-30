// Uses the app as a finger does, in the emulator that's running: opens it, taps, types, goes back, and photographs each step.
//   node app/ci/touch-android.mjs <folder for the pictures>        (the app is installed already)
// What's on the page is asked through the web view's own debugging port, which only a test build has.
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";

const out = process.argv[2], id = "uk.co.kanbo.app", t0 = Date.now(), said = [];
mkdirSync(out, { recursive: true });
const adb = (...a) => execFileSync("adb", a, { maxBuffer: 1 << 27, stdio: ["ignore", "pipe", "ignore"] });
const sh = (...a) => adb("shell", ...a).toString();
const nap = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (what) => { said.push(`${((Date.now() - t0) / 1000).toFixed(1).padStart(6)} s  ${what}`); console.log(said.at(-1)); writeFileSync(`${out}/android-touch.txt`, said.join("\n") + "\n"); };
const photo = (name) => writeFileSync(`${out}/android-touch-${name}.png`, adb("exec-out", "screencap", "-p"));

let ws = null, n = 0; const waiting = new Map();
async function attach() {
  for (let i = 0; i < 40; i++) {
    try {
      const pid = sh("pidof", id).trim();
      adb("forward", "tcp:9333", `localabstract:webview_devtools_remote_${pid}`);
      const page = (await (await fetch("http://localhost:9333/json")).json()).find((p) => p.type === "page");
      ws = new WebSocket(page.webSocketDebuggerUrl);
      await new Promise((done, fail) => { ws.onopen = done; ws.onerror = () => fail(new Error("no line")); });
      ws.onmessage = (m) => { const d = JSON.parse(m.data); waiting.get(d.id)?.(d); waiting.delete(d.id); };
      return;
    } catch { await nap(500); }
  }
  throw new Error("couldn't reach the page");
}
const ask = (js) => new Promise((done) => {
  const mine = ++n; waiting.set(mine, (d) => done(d.result?.result?.value ?? d.result?.exceptionDetails?.exception?.description?.slice(0, 160)));
  ws.send(JSON.stringify({ id: mine, method: "Runtime.evaluate", params: { expression: js, returnByValue: true, awaitPromise: true } }));
  setTimeout(() => { if (waiting.delete(mine)) done("no answer"); }, 8000);
});
const see = () => ask(`(() => { const on = (e) => e.getClientRects().length && getComputedStyle(e).visibility !== "hidden";
  const over = [...document.querySelectorAll("[role=dialog],[role=alertdialog],[role=menu]")].filter(on).map((e) => e.getAttribute("aria-label") || document.getElementById(e.getAttribute("aria-labelledby") || "")?.innerText || e.getAttribute("role"));
  return location.pathname + location.search + "  " + ([...document.querySelectorAll("h1")].find(on)?.innerText ?? "(no heading)") + (over.length ? "  over it: " + over.join(", ") : "") + (document.documentElement.dataset.keyboard === undefined ? "" : "  keyboard"); })()`);
/** Where a control is on the screen, by the start of its name. */
const place = (name) => ask(`(() => { const e = [...document.querySelectorAll("button,a,[role=button],[role=menuitem],input,textarea,[contenteditable]")].filter((x) => x.getClientRects().length && getComputedStyle(x).visibility !== "hidden" && !x.closest("[inert]"))
  .find((x) => (x.getAttribute("aria-label") || x.getAttribute("placeholder") || x.innerText || "").trim().startsWith(${JSON.stringify(name)})); if (!e) return null;
  const r = e.getBoundingClientRect(); return [(r.left + r.width / 2) * devicePixelRatio, (r.top + Math.min(r.height / 2, 24)) * devicePixelRatio]; })()`);
/** Where the page starts on the screen (under the clock on older web views, at the very top on newer ones): asked with one tap that the page is told to swallow. */
async function corner() {
  const felt = ask(`new Promise((done) => { const kinds = ["pointerdown", "pointerup", "touchstart", "touchend", "mousedown", "mouseup", "click"], stop = (e) => { e.preventDefault(); e.stopImmediatePropagation(); if (e.type === "pointerdown") at = [e.clientX * devicePixelRatio, e.clientY * devicePixelRatio]; if (e.type === "pointerup") setTimeout(end, 700); };
    let at = null; const end = () => { for (const k of kinds) removeEventListener(k, stop, { capture: true }); done(at); }; for (const k of kinds) addEventListener(k, stop, { capture: true, passive: false }); setTimeout(end, 7000); })`);
  await nap(600); sh("input", "tap", "540", "1200"); const at = await felt;
  if (!Array.isArray(at)) { say(`that tap wasn't felt: ${at}`); return null; }
  return [Math.round(540 - at[0]), Math.round(1200 - at[1])];
}
let at0 = [0, 0];
const front = () => /topResumedActivity=.*uk\.co\.kanbo/.test(sh("dumpsys", "activity", "activities"));
/** Android's own "Kanbo isn't responding": said, and told to wait, as a person would. */
const answers = async () => {
  if (!/Application Not Responding/.test(sh("dumpsys", "window", "windows"))) return;
  say("ANDROID SAYS KANBO ISN'T RESPONDING"); photo("not-responding"); sh("uiautomator", "dump", "/sdcard/window.xml");
  const b = /text="Wait"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(sh("cat", "/sdcard/window.xml"))?.slice(1).map(Number);
  if (b) sh("input", "tap", String((b[0] + b[2]) >> 1), String((b[1] + b[3]) >> 1)); await nap(5000);
};
/** Kanbo has been left (by a Back too many, say): opened again, and said, so that what follows still tells something. */
const inFront = async () => { await answers(); if (front()) return; sh("am", "start", "-n", `${id}/.MainActivity`); await nap(1500); say(`KANBO HAD BEEN LEFT: opened again  ->  ${await see()}`); };
async function tap(name, wait = 1800) {
  await inFront(); let p = null; for (let i = 0; i < 20 && !p; i++) { p = await place(name); if (!p) await nap(400); }
  if (!Array.isArray(p)) { say(`NOT THERE: ${name}  |  ${await see()}`); return; }
  sh("input", "tap", String(Math.round(p[0] + at0[0])), String(Math.round(p[1] + at0[1]))); await nap(wait); say(`tap ${name}  ->  ${await see()}`);
}
const back = async () => { sh("input", "keyevent", "4"); await nap(1500); say(`Back  ->  ${await see()}`); };
const swipe = async () => { sh("input", "swipe", "2", "1300", "760", "1300", "260"); await nap(1700); say(`swipe from the edge  ->  ${await see()}`); };
const type = async (words) => { sh("input", "text", words.replaceAll(" ", "%s")); await nap(1200); say(`type "${words}"  ->  ${await see()}`); };

sh("settings", "put", "secure", "show_ime_with_hard_keyboard", "1");
sh("am", "force-stop", id); sh("pm", "clear", id);
const film = spawn("adb", ["shell", "screenrecord", "--time-limit", "170", "--size", "540x1200", "--bit-rate", "1500000", "/sdcard/kanbo.mp4"], { stdio: "ignore" });
sh("am", "start", "-n", `${id}/.MainActivity`); say("started, as on the very first day");
await attach(); say("reached the page");
let was = ""; for (let i = 0; i < 240; i++) {
  const now = await ask(`[document.readyState, document.visibilityState, document.querySelector("h1")?.innerText ?? "no heading", document.body.innerText.replace(/\\s+/g, " ").slice(0, 50), performance.getEntriesByType("resource").length + " files"].join(" | ")`);
  if (now !== was) { say(now); was = now; } if (/\| Today \|/.test(now)) break; await nap(250);
}
say("busy for: " + await ask(`new Promise((done) => { new PerformanceObserver((l) => done(l.getEntries().map((e) => Math.round(e.startTime) + "+" + Math.round(e.duration)).join(" ") || "never long")).observe({ type: "longtask", buffered: true }); setTimeout(() => done("not told"), 2000); })`));
await nap(1500); for (let i = 0; i < 4; i++) { await answers(); const c = await corner(); if (c) { at0 = c; break; } } photo("1-today");
say("the page starts at " + at0.join(",") + " of " + sh("wm", "size").trim() + "; " + await ask(`"hover " + matchMedia("(hover: hover)").matches + ", finger " + matchMedia("(pointer: coarse)").matches + ", clock " + getComputedStyle(document.body).paddingTop + ", " + innerWidth + "x" + innerHeight + ", its bar takes " + (innerWidth - document.documentElement.clientWidth) + "px, " + navigator.userAgent.match(/Chrome\\S+/)`));
await tap("My tasks"); photo("2-tasks");
await tap("Finalise Q3 launch"); photo("3-task"); await back();
await tap("Finalise Q3 launch"); await swipe(); photo("4-swiped");
await tap("Open menu"); photo("5-menu"); await tap("Projects"); photo("6-projects"); await back();
await tap("Add a task"); photo("7-new"); await type("Call the printer tomorrow"); photo("8-typed"); await back(); await back(); photo("9-after");
await tap("CRM", 3500); photo("10-crm"); await tap("Open menu"); await tap("Companies", 2500); photo("11-companies"); await tap("Gantry Works", 2500); photo("12-company");
await tap("Note", 2500); await type("They open in spring"); photo("13-note"); await back(); await back(); say(await see());
await tap("CRM"); await tap("Search"); await type("harbour"); photo("14-search"); await back(); await back();
await tap("Today", 2500); photo("15-today");
for (let i = 0; i < 25 && front(); i++) { sh("input", "keyevent", "4"); await nap(600); if (i === 24) say("still here after 25 presses of Back"); }
photo("16-left"); say("left with Back");
film.kill("SIGINT"); await nap(2500); try { sh("pkill", "-2", "screenrecord"); } catch { /* it had stopped */ } await nap(1500);
try { adb("pull", "/sdcard/kanbo.mp4", `${out}/android-film.mp4`); } catch { say("no film"); }
// and how long an ordinary start takes, now that the phone has settled and has run it before
sh("am", "force-stop", id); const t1 = Date.now(); sh("am", "start", "-n", `${id}/.MainActivity`); await attach();
for (let i = 0; i < 120 && !/^Today/.test(await ask(`document.querySelector("h1")?.innerText ?? ""`)); i++) await nap(100);
say(`a second start: Today after ${((Date.now() - t1) / 1000).toFixed(1)} s`);
process.exit(0);
