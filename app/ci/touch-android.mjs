// Uses the app as a finger does, in the emulator that's running: opens it, taps, types, goes back, and photographs each step.
//   node app/ci/touch-android.mjs <folder for the pictures> [signin]        (the app is installed already)
// With "signin" it signs in instead, against app/ci/pretend.mjs.
// What's on the page is asked through the web view's own debugging port, which only a test build has.
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const out = process.argv[2], signin = process.argv[3] === "signin", id = "uk.co.kanbo.app", t0 = Date.now(), said = [];
mkdirSync(out, { recursive: true });
const adb = (...a) => execFileSync("adb", a, { maxBuffer: 1 << 27, stdio: ["ignore", "pipe", "ignore"] });
const sh = (...a) => adb("shell", ...a).toString();
const nap = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (what) => { said.push(`${((Date.now() - t0) / 1000).toFixed(1).padStart(6)} s  ${what}`); console.log(said.at(-1)); writeFileSync(`${out}/android-${signin ? "signin" : "touch"}.txt`, said.join("\n") + "\n"); };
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
const ask = (js, patience = 8000) => new Promise((done) => {
  const mine = ++n; waiting.set(mine, (d) => done(d.result?.result?.value ?? d.result?.exceptionDetails?.exception?.description?.slice(0, 160)));
  ws.send(JSON.stringify({ id: mine, method: "Runtime.evaluate", params: { expression: js, returnByValue: true, awaitPromise: true } }));
  setTimeout(() => { if (waiting.delete(mine)) done("no answer"); }, patience);
});
const see = () => ask(`(() => { const on = (e) => e.getClientRects().length && getComputedStyle(e).visibility !== "hidden";
  const over = [...document.querySelectorAll("[role=dialog],[role=alertdialog],[role=menu]")].filter(on).map((e) => e.getAttribute("aria-label") || document.getElementById(e.getAttribute("aria-labelledby") || "")?.innerText || e.getAttribute("role"));
  return location.pathname + location.search + "  " + ([...document.querySelectorAll("h1")].find(on)?.innerText ?? "(no heading)") + (over.length ? "  over it: " + over.join(", ") : "") + (document.documentElement.dataset.keyboard === undefined ? "" : "  keyboard"); })()`);
/** Where a control is on the screen, by the start of its name (or all of it: "=Add a task"). A choice in a list goes by its label.
 *  Only one that a finger would meet: what lies under a window that's open has the same names ("More actions" on every task in the list behind one).
 *  None: one that's further down or up is brought into sight, as a person would, and it's asked again once the page has come to rest. */
const place = (name) => ask(`(() => { const all = [...document.querySelectorAll("button,a,[role=button],[role=menuitem],input,textarea,[contenteditable],label")].filter((x) => x.getClientRects().length && getComputedStyle(x).visibility !== "hidden" && !x.closest("[inert]") && (x.tagName !== "LABEL" || x.querySelector("input[type=radio],input[type=checkbox]")))
  .filter((x) => (x.getAttribute("aria-label") || x.getAttribute("placeholder") || x.innerText || "").trim()${name[0] === "=" ? ` === ${JSON.stringify(name.slice(1))}` : `.startsWith(${JSON.stringify(name)})`}); if (!all.length) return null;
  const met = all.find((e) => { const c = e.getBoundingClientRect(), at = document.elementFromPoint(c.left + c.width / 2, c.top + Math.min(c.height / 2, 24)); return at && (e.contains(at) || at.contains(e)); });
  if (!met) { const over = [...document.querySelectorAll("[role=dialog],[role=alertdialog],[role=menu]")].filter((d) => d.getClientRects().length); (all.find((e) => over.some((d) => d.contains(e))) ?? all[0]).scrollIntoView({ block: "center", behavior: "instant" }); return "out of reach"; }
  const r = met.getBoundingClientRect(); return [(r.left + r.width / 2) * devicePixelRatio, (r.top + Math.min(r.height / 2, 24)) * devicePixelRatio]; })()`);
/** Where the page starts on the screen (under the clock on older web views, at the very top on newer ones): asked with one tap that the page is told to swallow. */
async function felt1() {
  const felt = ask(`new Promise((done) => { const kinds = ["pointerdown", "pointerup", "touchstart", "touchend", "mousedown", "mouseup", "click"], stop = (e) => { e.preventDefault(); e.stopImmediatePropagation(); if (e.type === "pointerdown") at = [e.clientX * devicePixelRatio, e.clientY * devicePixelRatio]; if (e.type === "pointerup") setTimeout(end, 700); };
    let at = null; const end = () => { for (const k of kinds) removeEventListener(k, stop, { capture: true }); done(at); }; for (const k of kinds) addEventListener(k, stop, { capture: true, passive: false }); setTimeout(end, 7000); })`);
  await nap(600); sh("input", "tap", "540", "1200"); const at = await felt;
  if (!Array.isArray(at)) { say(`that tap wasn't felt: ${at}`); return null; }
  return [Math.round(540 - at[0]), Math.round(1200 - at[1])];
}
/** Asked until two answers agree: while the app is still growing into the screen a tap is felt somewhere else. */
async function corner() {
  let last = null;
  for (let i = 0; i < 6; i++) { const now = await felt1(); if (now && last && Math.abs(now[0] - last[0]) < 3 && Math.abs(now[1] - last[1]) < 3) return now; if (last) say(`the page seems to have moved: ${last} and then ${now}`); last = now; await nap(500); }
  return last;
}
let at0 = [0, 0];
const front = () => /topResumedActivity=.*uk\.co\.kanbo/.test(sh("dumpsys", "activity", "activities"));
/** Where something of the phone's own is (a button, an icon, a line in a menu), by its words. */
const spot = (words) => {
  try { sh("uiautomator", "dump", "/sdcard/window.xml"); } catch { return null; }
  const b = new RegExp(`text="${words}"[^>]*bounds="\\[(\\d+),(\\d+)\\]\\[(\\d+),(\\d+)\\]"`).exec(sh("cat", "/sdcard/window.xml"))?.slice(1).map(Number);
  return b ? [String((b[0] + b[2]) >> 1), String((b[1] + b[3]) >> 1)] : null;
};
/** The same for a button of the phone's with a picture on it, by what it's called. */
const named = (name) => { spot(name); const b = new RegExp(`content-desc="${name}"[^>]*bounds="\\[(\\d+),(\\d+)\\]\\[(\\d+),(\\d+)\\]"`).exec(sh("cat", "/sdcard/window.xml"))?.slice(1).map(Number); return b ? [String((b[0] + b[2]) >> 1), String((b[1] + b[3]) >> 1)] : null; };
/** All the words on the phone's own screen (after `spot`, which reads it). */
const words = () => [...sh("cat", "/sdcard/window.xml").matchAll(/ (?:text|content-desc)="([^"]+)"/g)].map((m) => m[1]).join(" / ").slice(0, 400);
/** Android's own "Kanbo isn't responding": said, and told to wait, as a person would. */
const answers = async () => {
  if (!/Application Not Responding/.test(sh("dumpsys", "window", "windows"))) return;
  say("ANDROID SAYS KANBO ISN'T RESPONDING"); photo("not-responding");
  const wait = spot("Wait"); if (wait) sh("input", "tap", ...wait); await nap(5000);
};
/** A long press on Kanbo's icon among the phone's apps: where one of the things it offers is (a phone shows the longer words where they fit). */
async function onIcon(what, name, tries = 4) {
  // (every phone's home screen opens its list of apps in its own way, and one that has just been switched on is still moving its icons about)
  const up = ["swipe", "540", "1900", "540", "500", "250"];
  let seen = false;
  for (const way of [up, ["keyevent", "284"], ["swipe", "540", "1500", "540", "200", "120"], up].slice(0, tries)) {
    sh("input", "keyevent", "3"); await nap(1500); sh("input", ...way); await nap(2000);
    const icon = spot("Kanbo"); if (!icon) continue;
    seen = true; sh("input", "swipe", ...icon, ...icon, "1200"); await nap(1500);
    let line = spot(what);
    // the newest Android folds an app's own things away under one line, "Shortcuts", with a button at its end
    const fold = line ? null : spot("Shortcuts");
    if (fold) { photo(`${name}-folded`); for (const x of ["893", fold[0]]) if (!line) { sh("input", "tap", x, fold[1]); await nap(1200); line = spot(what); } }
    photo(name);
    if (line) return line;
    say(`(the icon was pressed at ${icon.join(",")}, and its menu says: ${words()})`);
  }
  say(seen ? `THE ICON DOESN'T OFFER: ${what}` : "KANBO'S ICON ISN'T AMONG THE APPS");
  return null;
}
/** …and pressed. */
async function fromIcon(what, name) { const line = await onIcon(what, name); if (line) { sh("input", "tap", ...line); await nap(1000); } }
/** "Scan a card" leads into the CRM: it's among them only while one is open to somebody who's signed in (src/lib/scanOffer.ts). The menu itself is there either way: "New task" is in it. */
async function cardOnIcon(when, wanted, name) {
  if (!(await onIcon("(?:Add a new|New) task", name, 2))) return;
  const there = /text="Scan a (?:business )?card"/.test(sh("cat", "/sdcard/window.xml"));
  say(`“Scan a card” on the icon, ${when}  ->  ${there === wanted ? (there ? "there" : "not there") : there ? "IT'S STILL THERE" : `NOT THERE: ${words()}`}`);
}
/** Kanbo has been left (by a Back too many, say): opened again, and said, so that what follows still tells something. */
const inFront = async () => { await answers(); if (front()) return; sh("am", "start", "-n", `${id}/.MainActivity`); await nap(1500); say(`KANBO HAD BEEN LEFT: opened again  ->  ${await see()}`); };
async function tap(name, wait = 1800) {
  await inFront(); let p = null; for (let i = 0; i < 20 && !Array.isArray(p); i++) { p = await place(name); if (!Array.isArray(p)) await nap(400); }
  if (!Array.isArray(p)) { say(`${p === "out of reach" ? "THERE, AND OUT OF REACH" : "NOT THERE"}: ${name}  |  ${await see()}`); return; }
  sh("input", "tap", String(Math.round(p[0] + at0[0])), String(Math.round(p[1] + at0[1]))); await nap(wait); say(`tap ${name}  ->  ${await see()}`);
}
/** The first tap after Kanbo has opened can come before a slow test machine has drawn it: then once more, and it's said. */
const settled = async (name) => { await tap(name); if (!(await see()).includes(name)) { say("(that tap came too early: once more)"); await tap(name); } };
const menu = async () => { await tap("Open menu"); await nap(1200); if (!/over it: .*Menu/.test(await see())) { say("(that tap came too early: once more)"); await tap("Open menu"); } };
const back = async () => { sh("input", "keyevent", "4"); await nap(1500); say(`Back  ->  ${await see()}`); };
const swipe = async () => { sh("input", "swipe", "2", "1300", "760", "1300", "260"); await nap(1700); say(`swipe from the edge  ->  ${await see()}`); };
const type = async (words) => { sh("input", "text", words.replaceAll(" ", "%s")); await nap(1200); say(`type "${words}"  ->  ${await see()}`); };

/** Until the page says so, or it says what's there instead. */
const until = async (re, most = 60) => { let now = ""; for (let i = 0; i < most; i++) { now = String(await see()); if (re.test(now)) return now; await nap(500); } return `NOT SEEN: ${re}  |  ${now}`; };
/** A card in front of a camera nobody holds (src/debug, TryCard.java): its picture, or what a phone reads on it. */
const lay = (file) => {
  adb("push", fileURLToPath(new URL(`./${file}`, import.meta.url)), `/data/local/tmp/${file}`);
  // (the build for the store lets nobody in as itself: there the test phone's own "root" puts it down)
  try { sh(`cat /data/local/tmp/${file} | run-as ${id} sh -c 'cat > cache/${file}'`); } catch {
    const to = `/data/user/0/${id}/cache/${file}`;
    try { sh("su", "0", "sh", "-c", `'cat /data/local/tmp/${file} > ${to} && chmod 644 ${to}'`); } catch (e) { say(`${file} COULDN'T BE PUT ON THE PHONE: ${String(e.message).slice(0, 120)}`); }
  }
  sh("am", "broadcast", "-n", `${id}/.TryCard`, "--es", "file", file);
};
/** The form a card has filled in. Google may not have brought this phone its reader: that's said, and the words are laid there instead of the picture.
 *  (Kanbo waits half a minute for the reader, Cards.java, and then it has to say why: the light has nothing to do with it.) */
async function scanned(name) {
  let now = await until(/Check the details|couldn't read that card|can't read cards yet/, 90);
  if (!/Check the details/.test(now)) { say(`${/can't read cards yet/.test(now) ? "this phone has no reader yet (it comes through Google Play), and Kanbo says so" : "THE PHONE DIDN'T READ THE PICTURE, AND KANBO DOESN'T SAY THAT ITS READER ISN'T THERE"}: on with the words  |  ${now}`); photo(`${name}-unread`); lay("card.json"); await tap("Try again", 2500); now = await until(/Check the details/); }
  await nap(1500); photo(name);
  return `${now}  |  ${await ask(`(() => { const d = [...document.querySelectorAll("[role=dialog]")].at(-1); return [...d.querySelectorAll("input,textarea")].map((x) => x.value).filter(Boolean).join(", ") + "  /  " + d.innerText.replace(/\\s+/g, " ").slice(0, 400); })()`)}`;
}
/** The CRM in somebody's hand, signed in and online: a card scanned and saved, the person rung, the call logged, and them among the phone's contacts. */
async function hand() {
  lay("card.png"); await tap("=Create"); photo("in-26-menu"); await tap("=Scan a card", 2500);
  say(`a card  ->  ${await scanned("in-26-card")}`); await tap("=Save", 3500); photo("in-26-saved");
  // (they're still on the company's page, where the way to the lists is back: a record has no menu of its own)
  await tap("=Companies", 2500); await menu(); await tap("=People", 3000); say(`in the list: ${(await ask(`document.body.innerText.includes("Ivy Chen")`)) ? "yes" : "NO"}`); photo("in-26-people"); await tap("Ivy Chen", 3000); photo("in-27-person");
  // (the button goes by the number it rings)
  await tap("Call +44", 3000); spot("Ivy"); say(`Call  ->  ${front() ? "KANBO IS STILL IN FRONT" : words()}`); photo("in-27-dialler"); await nap(12_000);
  sh("am", "start", "-n", `${id}/.MainActivity`); say(`back after that  ->  ${await until(/How did the call with Ivy go/)}`); await nap(1000); photo("in-27-asks");
  // (nothing is chosen for them: Save waits until they say how it went)
  const save = () => ask(`[...document.querySelectorAll("[role=dialog] button")].find((b) => b.innerText.trim() === "Save")?.disabled`);
  const waits = await save(); await tap("=Left a voicemail"); say(`Save waited for how it went, and no longer: ${waits === true && (await save()) === false ? "yes" : "NO"}`); await tap("Pricing for the"); await type("Spring prices"); photo("in-27-typed"); await tap("=Save", 2500); say(`and after it  ->  ${await see()}`); photo("in-27-logged");
  await tap("=More"); await tap("=Add to phone contacts", 5000); spot("Ivy"); say(`into the phone's contacts  ->  ${front() ? "KANBO IS STILL IN FRONT" : words()}`); photo("in-28-contact");
  for (let i = 0; i < 4 && !front(); i++) { sh("input", "keyevent", "4"); await nap(1200); const no = spot("Discard") ?? spot("DISCARD"); if (no) { sh("input", "tap", ...no); await nap(1200); } }
  await inFront(); await tap("=People", 2500); await menu(); await tap("Companies", 2500); await tap("Harbour & Vale", 2500);   // (where the next step begins)
}

sh("settings", "put", "secure", "show_ime_with_hard_keyboard", "1");
// (the phone's own word about "too many notifications at once" would stand over Kanbo's, and fold it away)
try { sh("settings", "put", "system", "notification_cooldown_enabled", "0"); } catch { /* an older phone has no such thing */ }
sh("am", "force-stop", id); sh("pm", "clear", id);
// a phone that has only just been switched on is busy with itself for a while: Kanbo starts on one that has settled
const idle = async () => { const now = () => sh("cat", "/proc/stat").split("\n")[0].trim().split(/\s+/).slice(1).map(Number), a = now(); await nap(2000); const b = now(); return Math.round((100 * (b[3] - a[3])) / b.reduce((n, x, i) => n + x - a[i], 0)); };
let free = 0, calm = 0; for (let i = 0; i < 40 && calm < 2; i++) { free = await idle(); calm = free > 70 ? calm + 1 : 0; } say(`the phone is ${free}% idle`);

const heading = async (wanted) => { for (let i = 0; i < 80; i++) { const now = String(await ask(`(document.querySelector("h1")?.innerText ?? "") + " | " + document.body?.innerText.replace(/\\s+/g, " ").slice(0, 90)`)); if (wanted.test(now)) return now; await nap(400); } return `NEVER CAME: ${wanted}  |  ${await see()}`; };
  // signed out: a fresh page, and on it the way in. If it isn't there soon, what this one is waiting for (round 35: it stood empty until Kanbo was started again); then started again, so that the rest is seen
  let born = 0;
  const open = async () => { sh("am", "force-stop", id); sh("am", "start", "-n", `${id}/.MainActivity`); await attach(); };
  const wayIn = async (what) => {
    for (let i = 0; i < 40; i++) { if (/Continue with Google/.test(String(await ask(`document.body?.innerText ?? ""`)))) { const now = Number(await ask("performance.timeOrigin")); say(`${what}  ->  the way in, on ${now > born ? "a fresh page" : "THE SAME PAGE"}`); return; } await nap(500); }
    say(`${what}  ->  NO WAY IN AFTER 20 s  |  ${await ask(`(async () => JSON.stringify({ born: performance.timeOrigin > ${born} ? "a fresh page" : "the same page", ready: document.readyState, seen: document.visibilityState, state: history.state, steps: history.length, page: document.getElementById("root")?.innerHTML.length ?? "no root",
      locks: await Promise.race([navigator.locks.query().then((l) => [l.held.map((x) => x.name), l.pending.map((x) => x.name)]), new Promise((r) => setTimeout(r, 2000, "no answer"))]), phone: await Promise.race([Capacitor.nativePromise("Kanbo", "kept", { key: "nothing" }).then(() => "answers", String), new Promise((r) => setTimeout(r, 3000, "says nothing"))]) }))()`, 12_000)}`);
    photo("in-11-stuck"); await open(); say(`started again  ->  ${await heading(/Continue with Google/)}`);
  };
  const leaves = async () => { born = Number(await ask("performance.timeOrigin")); };
if (signin) {
  await open(); say("opened  ->  " + await heading(/Continue with Google/)); at0 = await corner() ?? at0; say(`the page starts at ${at0.join(",")}`); photo("in-1-first");
  await tap("Continue with Google", 7000);
  for (let i = 0; i < 2 && front(); i++) { say(`NO WINDOW OPENED (what has the focus: ${await ask("document.activeElement?.outerHTML.slice(0, 90)")}): pressed again`); photo(`in-2-nothing-${i + 1}`); await tap("Continue with Google", 7000); }
  photo("in-2-window");
  sh("input", "tap", "540", "1300"); await nap(4000); photo("in-3-back"); say(`the window has gone: ${front()}  ->  ` + await heading(/Today/));   // the whole page in the window is its button
  await open(); say("closed and opened again  ->  " + await heading(/Today/)); await nap(1500); photo("in-4-again");
  // typing in that window: it moves up, and its buttons stay in sight
  await tap("First name"); say(`typing a name: ${await ask(`(() => { const b = [...document.querySelectorAll("button")].find((x) => x.innerText.trim() === "Skip for now"); return b ? "Skip for now ends at " + Math.round(b.getBoundingClientRect().bottom) + " of the " + innerHeight + " above the keyboard" : "no such button"; })()`)}`); photo("in-5-typing"); await back();
  // what a new person is asked first, one window after another
  for (let i = 1; i <= 6; i++) { let no = null; for (let k = 0; k < 6 && !no; k++) { for (const b of ["Skip for now", "Not now", "Later"]) if (Array.isArray(await place(b))) { no = b; break; } if (!no) await nap(500); } if (!no) break; photo(`in-5-asked-${i}`); await tap(no); }
  // a task; then flight mode, with a sign-in that has run out (pretend.mjs): closed and opened, another task, closed and opened again, and back
  const page = () => ask(`[navigator.onLine ? "online" : "offline", document.querySelector("#main > [role=status]")?.innerText.trim() || "no line", ["Order the new sign", "Call the printer"].filter((t) => document.body.innerText.includes(t)).join(" and ") || "no tasks"].join("  |  ")`);
  const add = async (words) => { await tap("=Add a task"); await type(words); sh("input", "keyevent", "66"); await nap(2000); };
  // the page can be a good while ahead of the screen on a test machine: a photo waits until what the page has drawn is really there
  const drawn = async () => { await ask(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r("drawn"))))`); await nap(3500); };
  // the CRM: what the line under its bar says, and how much of a table or a company is there
  const crm = () => ask(`[document.querySelector(".kcs-offline")?.innerText.trim() || "no line", "Harbour & Vale", "Tom Okoro", "Discovery call"].map((t, i) => (!i ? t : document.body.innerText.includes(t) ? t : "no " + t)).join("  |  ")`);
  await tap("My tasks"); await add("Order the new sign"); say(`online  ->  ${await page()}`); photo("in-6-online");
  await tap("CRM", 4000); photo("in-6-crm"); await menu(); await tap("Companies", 3000); await tap("Harbour & Vale", 3000); say(`the CRM, online  ->  ${await crm()}`); photo("in-6-crm-company"); await nap(7000);
  await hand(); sh("cmd", "connectivity", "airplane-mode", "enable"); writeFileSync(`${out}/away`, ""); await nap(3000); say(`flight mode  ->  ${await page()}`);
  sh("input", "keyevent", "3"); await nap(2000);   // (put away first, as people do: that's when it notes where they were)
  let t2 = Date.now(); await open(); say(`closed and opened, on the same company  ->  ${await heading(/^Harbour & Vale/)}  after ${((Date.now() - t2) / 1000).toFixed(1)} s`); await drawn(); say(`the CRM  ->  ${await crm()}`); photo("in-7-flight-company");
  await tap("Companies", 3000); say(`its companies  ->  ${await crm()}`); photo("in-7-flight-companies");
  await tap("Today", 3000); await open(); say(`closed and opened  ->  ${await heading(/^(My tasks|Today)/)}`); await drawn(); photo("in-7-flight");
  await tap("My tasks"); await add("Call the printer"); say(`added there  ->  ${await page()}`); photo("in-8-flight-added");
  // a comment there: it waits on its task, is still on it when Kanbo is opened again, and goes off once there's a connection
  const talk = () => ask(`[...document.querySelectorAll(".ktd-c")].map((x) => x.querySelector(".ktd-c-body")?.innerText + (x.innerText.includes("Not sent yet") ? " (not sent yet)" : "")).join(", ") || "NO COMMENTS"`);
  await tap("Order the new sign"); await tap("Add a comment"); await type("The first one is in"); await tap("Send comment"); if (/keyboard$/.test(await see())) await back(); say(`a comment there  ->  ${await talk()}`); await drawn(); photo("in-8-flight-comment"); await back();
  await open(); await heading(/^(My tasks|Today)/); await settled("My tasks"); await drawn(); say(`closed and opened again  ->  ${await page()}`); photo("in-9-flight-again");
  await tap("Order the new sign"); say(`its comment  ->  ${await talk()}`); await drawn(); photo("in-9-flight-comment"); await back();
  sh("cmd", "connectivity", "airplane-mode", "disable"); rmSync(`${out}/away`, { force: true }); await nap(12000); say(`back online  ->  ${await page()}`); photo("in-10-back-online");
  await tap("Order the new sign"); say(`its comment  ->  ${await talk()}`); await drawn(); photo("in-10-comment");
  // a teammate's comment is reported (0064): the pretend service notes what arrived
  await tap("Report Leo Grant’s comment"); await tap("Rude, hateful or bullying"); await drawn(); photo("in-10-report"); await tap("Send report"); say(`a report  ->  ${await ask(`[...document.querySelectorAll("[role=dialog]")].at(-1)?.innerText.replace(/\\s+/g, " ").slice(0, 160)`)}`); await drawn(); photo("in-10-reported"); await tap("=Done"); await back();
  // notices: switched on in Settings, as a person does. Google brings a test phone nothing, so one "comes in" from here (TryNotice.java), with what the
  // pretend service says Kanbo's server would send; its buttons are pressed while Kanbo is away, and the service notes what the phone asked for
  const asked = () => readFileSync(`${out}/android-signin-service.txt`, "utf8").split("\n").filter((l) => l.includes("the phone asks")).map((l) => l.slice(l.indexOf("asks: ") + 6)).join("  |  ") || "nothing";
  const comes = async (buttons) => {
    const n = await (await fetch(`http://localhost:9977/notice?buttons=${buttons}&title=Order%20the%20new%20sign`)).json();
    sh("am", "broadcast", "-n", `${id}/.TryNotice`, ...Object.entries(n).filter(([, v]) => v).flatMap(([k, v]) => ["--es", k, `'${v}'`])); await nap(1500); return n;
  };
  // (one that isn't at the top of the list, or lies with others of Kanbo's, is folded away: opened, as a person would)
  const shade = async (name, wanted) => {
    await nap(5000); sh("cmd", "statusbar", "expand-notifications"); await nap(2500);
    for (let i = 0; i < 3 && !spot(wanted); i++) { const fold = named("Expand"); if (!fold) break; sh("input", "tap", ...fold); await nap(1500); }
    photo(name);
  };
  const clean = async () => { sh("cmd", "statusbar", "expand-notifications"); await nap(1800); const all = spot("Clear all"); if (all) sh("input", "tap", ...all); await nap(1200); sh("cmd", "statusbar", "collapse"); await nap(800); };
  // no connection at all: in flight mode the phone still reaches this computer (adb's own line), so the service falls silent too. It answers again before the
  // phone hears that it's connected, or what waits is tried against nobody and waits half a minute longer
  const cutOff = async () => { writeFileSync(`${out}/away`, ""); sh("cmd", "connectivity", "airplane-mode", "enable"); await nap(2500); };
  const connect = async () => { rmSync(`${out}/away`, { force: true }); await nap(1500); sh("cmd", "connectivity", "airplane-mode", "disable"); };
  const press = async (what, how = spot) => { const at = how(what); if (!at) { say(`THE PHONE DOESN'T OFFER: ${what}  |  ${words()}`); return false; } sh("input", "tap", ...at); await nap(1500); return true; };
  await menu(); await tap("=Settings", 2500); await tap("Notifications", 2000); await tap("Push notifications on this device", 2500);
  if (spot("Allow")) { photo("in-12-asks"); await press("Allow"); } else say(`THE PHONE DIDN'T ASK  |  ${words()}`);
  await nap(3500); say(`notifications  ->  ${await ask(`document.querySelector('[aria-label="Push notifications on this device"]')?.getAttribute("aria-checked") === "true" ? "on" : "NOT ON"`)}`); photo("in-12-on");
  sh("input", "keyevent", "3"); await nap(1500); await clean();
  await comes("due"); photo("in-13-notice"); await shade("in-13-list", "Done"); await press("Done"); await nap(4000); say(`Done, on a notice  ->  asked: ${asked()}`);
  await clean(); await comes("talk"); await shade("in-14-list", "Reply");
  if (await press("Reply")) { sh("input", "text", "The%slarge%sone"); await nap(1000); photo("in-14-reply"); await press("Send", named); await nap(4000); say(`a reply  ->  asked: ${asked()}`); photo("in-14-sent"); }
  // without a connection it waits in the phone, and goes by itself
  await clean(); sh("cmd", "connectivity", "airplane-mode", "enable"); await nap(2500); await comes("due"); await shade("in-15-list", "Move to Tomorrow"); await press("Move to Tomorrow"); await nap(4000); say(`Move to Tomorrow, in flight mode  ->  asked: ${asked()}`);
  sh("cmd", "connectivity", "airplane-mode", "disable"); await nap(20_000); say(`a connection again  ->  asked: ${asked()}`);
  await clean(); await comes("given"); await shade("in-16-list", "Leo Grant assigned you a task"); await press("Leo Grant assigned you a task", spot); await nap(4000); say(`a press on one  ->  ${front() ? await see() : "KANBO DIDN'T OPEN"}`); photo("in-16-open"); await back();
  // "Add a task" over whatever is on the screen (Capture.java): from the tile among the quick settings, with what another app shares, and without a connection
  const tile = `${id}/${id}.AddTile`, share = (name, text) => sh("am", "start", "-a", "android.intent.action.SEND", "-t", "text/plain", "--es", "android.intent.extra.SUBJECT", `'${name}'`, "--es", "android.intent.extra.TEXT", `'${text}'`, "-n", `${id}/.Capture`);
  const window = () => { spot("Add"); return words(); };
  sh("input", "keyevent", "3"); sh("cmd", "statusbar", "add-tile", tile); await nap(2500); sh("cmd", "statusbar", "expand-settings"); await nap(3000); photo("in-17-tile"); sh("cmd", "statusbar", "click-tile", tile); await nap(4000);
  say(`the tile  ->  ${window()}`); photo("in-17-window"); sh("input", "text", "Call%sthe%sprinter%stomorrow%sat%s10"); await nap(1200); photo("in-17-typed"); await press("Add"); photo("in-17-added"); await nap(3000); say(`added there  ->  ${window()}  |  asked: ${asked()}`);
  share("Shop signs, prices", "https://signs.example/prices"); await nap(3500); say(`shared from another app  ->  ${window()}`); photo("in-18-shared"); await press("Add"); await nap(3000); say(`added  ->  asked: ${asked()}`);
  await cutOff(); share("", "Ask about the lights"); await nap(3500); await press("Add"); photo("in-19-later"); await nap(3000); say(`shared in flight mode  ->  ${window()}  |  asked: ${asked()}`);
  await connect(); await nap(20_000); say(`a connection again  ->  asked: ${asked()}`);
  await open();
  // today's tasks on the Home Screen (TodayWidget.java): offered by Kanbo, put there, a task ticked and the tick taken back
  await menu(); await tap("=Settings", 2500); await tap("Shortcuts", 2500); photo("in-21-shortcuts"); await tap("Add Today to your Home Screen", 3500);
  spot("Add"); say(`a place on the Home Screen  ->  ${words()}`); photo("in-21-offered");
  for (const yes of ["Add to home screen", "Add to Home screen", "Add automatically", "Add"]) if (spot(yes)) { await press(yes); break; }
  await nap(2500); sh("input", "keyevent", "3"); await nap(7000); spot("Today"); if (!/ left/.test(words())) { sh("input", "swipe", "900", "1200", "150", "1200", "250"); await nap(2500); spot("Today"); }
  photo("in-21-widget"); say(`on the Home Screen  ->  ${words()}`);
  if (await press('Mark [^"]+ as done', named)) { await nap(600); photo("in-22-ticked"); await nap(5000); spot("Today"); say(`ticked there  ->  ${words()}  |  asked: ${asked()}`); await press('Reopen [^"]+', named); await nap(5000); spot("Today"); say(`and taken back  ->  ${words()}`); photo("in-22-back"); }
  await open();
  // a picture shared from another app (Taking.java), made here: 4,000 by 3,000, lying on its side, with a place and a camera written in it. Kanbo's window takes it, and it's on its
  // task when Kanbo is next opened (src/lib/brought.ts): made smaller, upright, and without either. The pretend service says what came
  const drawing = async (wide, high) => Buffer.from(String(await ask(`(() => { const c = Object.assign(document.createElement("canvas"), { width: ${wide}, height: ${high} }), x = c.getContext("2d"); x.fillStyle = "#22aa66"; x.fillRect(0, 0, ${wide}, ${high}); x.fillStyle = "#ffdd33"; x.fillRect(0, 0, ${wide}, 900); return c.toDataURL("image/jpeg", 0.7).split(",")[1]; })()`, 20_000)), "base64");
  const note = (tag, kind, count, value) => { const b = Buffer.alloc(12); b.writeUInt16BE(tag, 0); b.writeUInt16BE(kind, 2); b.writeUInt32BE(count, 4); typeof value === "string" ? b.write(value, 8) : kind === 3 ? b.writeUInt16BE(value, 8) : b.writeUInt32BE(value, 8); return b; }, end = Buffer.alloc(4);
  const taken = (jpeg, turned) => {
    const exif = Buffer.concat([Buffer.from("Exif\0\0MM\0*\0\0\0\x08\0\x03", "latin1"), note(0x10f, 2, 5, 50), note(0x112, 3, 1, turned), note(0x8825, 4, 1, 56), end, Buffer.from("Acme\0\0\0\x01", "latin1"), note(1, 2, 2, "N"), end]), size = Buffer.alloc(2); size.writeUInt16BE(exif.length + 2);
    return Buffer.concat([jpeg.subarray(0, 2), Buffer.from([0xff, 0xe1]), size, exif, jpeg.subarray(2)]);
  };
  writeFileSync(`${out}/picture.jpg`, taken(await drawing(4000, 3000), 6));
  const came = () => readFileSync(`${out}/android-signin-service.txt`, "utf8").split("\n").filter((l) => /a file came|  on "/.test(l)).map((l) => l.slice(10)).join("  |  ") || "nothing", at = "/sdcard/Pictures/whiteboard.jpg";
  const gallery = async (file, at) => { adb("push", file, at); try { sh("content", "call", "--uri", "content://media", "--method", "scan_file", "--arg", at); } catch { /* then by the next line */ } sh("am", "broadcast", "-a", "android.intent.action.MEDIA_SCANNER_SCAN_FILE", "-d", `file://${at}`); await nap(3000); };
  const handed = async (address, type) => { sh("input", "keyevent", "3"); await nap(1500); sh("am", "start", "-a", "android.intent.action.SEND", "-d", address, "-t", type, "--eu", "android.intent.extra.STREAM", address, "--grant-read-uri-permission", "-n", `${id}/.Capture`); await nap(5000); };
  await gallery(`${out}/picture.jpg`, at);
  const row = /_id=(\d+)/.exec(sh("content", "query", "--uri", "content://media/external/images/media", "--projection", "_id:_display_name", "--where", `"_display_name='whiteboard.jpg'"`))?.[1], picture = `content://media/external/images/media/${row}`;
  say(row ? "a picture is among the phone's own" : "THE PICTURE ISN'T AMONG THE PHONE'S OWN");
  await handed(picture, "image/jpeg");
  say(`a picture shared  ->  ${window()}`); photo("in-26-shared"); sh("input", "text", "Hang%sthe%spicture"); await nap(1200); photo("in-26-typed"); await press("Add"); await nap(4000); say(`added  ->  asked: ${asked().split("  |  ").at(-1)}  |  files: ${came()}`);
  await open(); let line = ""; for (let i = 0; i < 40 && !/Hang the picture/.test(line = came()); i++) await nap(500); say(`Kanbo opened  ->  files: ${line}`); await nap(1200); photo("in-26-line");
  await tap("=Open", 4000); say(`on its task  ->  ${await ask(`[...document.querySelectorAll(".ktd-files img")].map((i) => i.naturalWidth + " x " + i.naturalHeight + " " + i.alt).join(", ") || "NO PICTURE"`)}`); await ask(`document.querySelector(".ktd-files")?.scrollIntoView({ block: "center" })`); await drawn(); photo("in-26-task"); await back();
  // a long one (a whole conversation in one screenshot), as a file without an ending that nobody calls a picture: it stays as wide as it was, and its place goes as well
  writeFileSync(`${out}/long`, taken(await drawing(1080, 12000), 1)); await gallery(`${out}/long`, "/sdcard/Download/conversation");
  const long = /_id=(\d+)/.exec(sh("content", "query", "--uri", "content://media/external/file", "--projection", "_id:_display_name", "--where", `"_display_name='conversation'"`))?.[1];
  if (!long) say("THE LONG PICTURE ISN'T AMONG THE PHONE'S FILES");
  else {
    await handed(`content://media/external/file/${long}`, "'*/*'"); say(`a long one shared, as a file without a name for what it is  ->  ${window()}`); sh("input", "text", "Read%sthis%sone"); await nap(1200); photo("in-26-long"); await press("Add"); await nap(4000);
    await open(); let line = ""; for (let i = 0; i < 40 && !/Read this one/.test(line = came()); i++) await nap(500); const last = line.split("  |  ").slice(-2).join("  |  "); say(`Kanbo opened  ->  ${/1080 x 12000, no place/.test(last) ? "as wide as it was" : "NOT AS IT SHOULD BE"}: ${last}`);
  }
  await leaves(); await menu(); await tap("Ada Park"); await tap("Sign out", 4000); photo("in-11-out"); await wayIn("signed out");
  await cardOnIcon("signed out", false, "in-20-icon");
  sh("input", "keyevent", "3"); await nap(1000); sh("cmd", "statusbar", "expand-settings"); await nap(3000); sh("cmd", "statusbar", "click-tile", tile); await nap(4000); say(`the tile, signed out  ->  ${window()}`); photo("in-20-signed-out"); sh("input", "keyevent", "4"); await nap(1000); spot("Today"); say(`the Home Screen, signed out  ->  ${words()}`); photo("in-23-home");
  await comes("due"); say(`signed out, one for the person before  ->  ${/pkg=uk\.co\.kanbo\.app/.test(sh("dumpsys", "notification")) ? "IT IS SHOWN" : "not shown"}`);
  await open(); say("opened after signing out  ->  " + await heading(/Continue with Google/)); await nap(2500); photo("in-24-apple");
  // …and in again, with Apple: its page in the phone's own window, and back
  await tap("Continue with Apple", 7000); photo("in-24-page"); sh("input", "tap", "540", "1300"); await nap(6000); say(`back from Apple's page, its window has gone: ${front()}  ->  ` + await heading(/Today|My tasks/)); photo("in-24-in");
  await cardOnIcon("signed in again", true, "in-24-icon");
  // an invitation that went to another address of hers, opened on this phone: she's asked, and joins with the account she's in
  sh("am", "start", "-a", "android.intent.action.VIEW", "-d", `https://www.kanbo.co.uk/?claim=${"I".repeat(43)}`, "-n", `${id}/.MainActivity`); await nap(3000);
  say("an invitation opened  ->  " + await until(/over it: Join Rillbrook/)); await nap(800); photo("in-25-asks");
  await tap("=Join Rillbrook", 5000); say("joined  ->  " + await heading(/Rillbrook/)); photo("in-25-joined");
  // what Kanbo offers by itself on Today (components/phone/PhoneOffers.tsx): signing out had switched this phone's notices off, and now there's a task with a time
  const shows = async (words) => { for (let i = 0; i < 80; i++) { const line = await ask(`document.body?.innerText.split("\\n").find((l) => l.includes(${JSON.stringify(words)})) ?? ""`); if (line && !/^\w*Error: /.test(line)) return line; await nap(500); } return `NOT SEEN: ${words}  |  ${await see()}`; };
  await add("Ring Leo tomorrow at 10"); if (Array.isArray(await place("Close"))) await tap("Close");
  // (all of its name: "Today · 07:00–22:00" is the button that opens the day's hours)
  await tap("=Today", 2500); say("its card  ->  " + await shows("Know when something needs you")); await drawn(); photo("in-26-offer");
  await tap("Turn on notifications", 4000); say(`…and pressed  ->  ${await ask(`document.querySelector(".koffer") ? "THE CARD IS STILL THERE: " + document.querySelector(".koffer").innerText.replace(/\\s+/g, " ") : "it has gone"`)}`); photo("in-26-on");
  // away for a day, and back (src/lib/whileAway.ts): on Today, with what came meanwhile. (The phone's clock stays as it is: what Kanbo noted as it went is made a day older)
  await tap("My tasks"); await fetch("http://localhost:9977/since");
  await ask(`window.addEventListener("visibilitychange", () => { const was = JSON.parse(localStorage.getItem("kanbo-app-away")); localStorage.setItem("kanbo-app-away", JSON.stringify({ ...was, at: was.at - 86400000 })); }, { once: true })`);
  // (over a minute, or Kanbo doesn't look for what's new)
  sh("input", "keyevent", "3"); await nap(64_000); sh("am", "start", "-n", `${id}/.MainActivity`); await nap(1500);
  say("back a day later  ->  " + `${await shows("Since yesterday")}  |  ${await see()}`); await drawn(); photo("in-27-since"); await tap("Since yesterday", 2500); say("its line  ->  " + await heading(/Inbox/)); photo("in-27-inbox");
  // a notice about one comment among many: pressed, its task opens there, and it's marked for a moment (lib/atComment.ts)
  const one = () => ask(`(() => { const x = [...document.querySelectorAll(".ktd-c")].find((e) => e.innerText.includes("This is the one")), r = x?.getBoundingClientRect(), b = x?.closest(".ktd-body")?.getBoundingClientRect();
    return !x ? "THE COMMENT ISN'T THERE" : (r.top >= b.top && r.bottom <= b.bottom ? "in view" : "NOT IN VIEW") + (x.dataset.marked === undefined ? ", not marked" : ", marked") + ", of " + document.querySelectorAll(".ktd-c").length; })()`);
  sh("input", "keyevent", "3"); await nap(1500); await clean(); await comes("comment"); await shade("in-26-list", "Leo Grant commented");
  if (await press("Leo Grant commented")) { let now = ""; for (let i = 0; i < 30 && !/view/.test(now); i++) { now = String(await one()); await nap(300); } say(`a notice about a comment  ->  ${now}  ->  ${front() ? await see() : "KANBO DIDN'T OPEN"}`); photo("in-26-comment"); await nap(5000); say(`a moment later  ->  ${await one()}`); await back(); }
  // the same once the phone has shut Kanbo with another task open: what's pressed comes before where they were (App.tsx, openPath)
  // (the notice has taken them back to the first team: the task made there, not Rillbrook's)
  await tap("My tasks", 2500); await tap("Call the printer", 2500); say(`another task  ->  ${await see()}`); sh("input", "keyevent", "3"); await nap(8000); sh("am", "kill", id); await nap(1000);
  try { sh("pidof", id); say("THE PHONE DIDN'T CLOSE IT"); } catch { say("the phone closed it"); }
  await clean(); await comes("comment"); await shade("in-26-shut-list", "Leo Grant commented");
  if (await press("Leo Grant commented")) { await attach(); let now = ""; for (let i = 0; i < 60 && !/view/.test(now); i++) { now = String(await one()); await nap(400); } say(`its notice, with Kanbo shut  ->  ${now}  ->  ${await see()}`); photo("in-26-shut"); await back(); }
  // a page pulled down from its top is read again (lib/pullToRefresh.ts): the service tells nobody of this task by itself
  const electrician = () => ask(`(document.body.innerText.includes("Ring the electrician") ? "there" : "not there") + (document.querySelector(".kpull") ? ", the arrow is out" : "")`);
  await tap("My tasks", 2500); await fetch("http://localhost:9977/given?title=Ring%20the%20electrician"); await nap(2500); say(`a task from a colleague, before the page is pulled down  ->  ${await electrician()}`);
  const slowly = spawn("adb", ["shell", "input", "swipe", "540", "800", "540", "1500", "2500"], { stdio: "ignore" }); await nap(2000); photo("in-27-pulled"); say(`on the way down  ->  ${await electrician()}`); await new Promise((r) => { if (slowly.exitCode !== null) r(); else slowly.on("exit", r); });
  await nap(4000); say(`let go  ->  ${await electrician()}  ->  ${await see()}`); photo("in-27-after");
  // "Take a photo" on a task opens the phone's camera by itself (an app's file picker only picks), and closing it leaves the task as it was
  await tap("My tasks"); await add("Measure the window"); if (/over it/.test(await see())) await tap("=Close");
  await tap("Measure the window"); await tap("More actions"); photo("in-30-menu"); await tap("Take a photo", 6000);
  say(`the camera: ${/topResumedActivity=.*?(\S+\/\S+)/.exec(sh("dumpsys", "activity", "activities"))?.[1] ?? "nothing"}${front() ? "  <- NOT THE CAMERA" : ""}`); photo("in-30-camera");
  sh("input", "keyevent", "4"); await nap(2500); say("closed  ->  " + await see()); photo("in-30-after");
  // the camera's own photos (KanboPlugin.photos): one from long ago goes as Kanbo starts, one from just now stays, and signing out takes them all
  const folder = `/data/media/0/Android/data/${id}/files/Pictures`, photos = () => { try { return sh("su", "0", "ls", folder).trim().split(/\s+/).filter(Boolean).join(", ") || "none"; } catch { return "NO FOLDER"; } };
  try { sh("su", "0", "touch", "-t", "202601010900", `${folder}/long-ago.jpg`); sh("su", "0", "touch", `${folder}/just-now.jpg`); } catch (e) { say(`no photos could be put there: ${String(e.message).slice(0, 120)}`); }
  say(`the camera's photos  ->  ${photos()}`);
  // links to the website (src/lib/appLinks.ts): allowed by hand, as somebody can in the phone's settings, since no website names this app yet. The phone is
  // only asked who would open each (with both categories, as when somebody presses one: without DEFAULT Android doesn't count it as a link an app may have). None is opened: that would be the real website
  try { sh("pm", "set-app-links-allowed", "--user", "0", "--package", id, "true"); sh("pm", "set-app-links-user-selection", "--user", "0", "--package", id, "true", "www.kanbo.co.uk"); } catch (e) { say(`links couldn't be allowed: ${String(e.message).slice(0, 120)}`); }
  const opens = (page) => { try { return sh("cmd", "package", "resolve-activity", "--brief", "--user", "0", "-a", "android.intent.action.VIEW", "-c", "android.intent.category.DEFAULT", "-c", "android.intent.category.BROWSABLE", "-d", `'https://www.kanbo.co.uk${page}'`).includes(`${id}/`); } catch { return null; } };
  const some = "0a0a0a0a-0000-4000-8000-000000000001";
  for (const [wanted, pages] of [[true, [`/?task=${some}`, `/?claim=${"I".repeat(43)}`, `/p/${some}`, "/inbox", "/crm", `/crm/o/people/${some}?ws=${some}`]],
    [false, ["/", "/?code=x", `/?token_hash=x&type=invite&claim=${"I".repeat(43)}`, "/?calendar=finish&calendar_code=x", "/crm/campaigns?canva=finish", "/privacy", "/delete-account", "/admin", "/f/x"]]])
    say(`links that ${wanted ? "open Kanbo" : "stay in the browser"}  ->  ${pages.map((p) => { const now = opens(p); return `${now === null ? "NOT TOLD" : now === wanted ? "yes" : "NO"} ${p.slice(0, 34)}`; }).join("  |  ")}`);
  // the day and the project, chosen in the window over another app (Places.java): what the service hears; then without a connection, and the project is
  // archived before the task gets through (pretend.mjs): it's added all the same, and Kanbo says so once
  await open(); await heading(/Today|My tasks|Rillbrook/); await nap(4000); sh("input", "keyevent", "3"); await nap(1200);
  // (the whole of a line, and nothing after its end: with ".*" it was the last line of the menu that got pressed)
  const sent = () => asked().split("  |  ").filter((l) => l.startsWith("POST /task ")).at(-1) ?? "NO TASK WAS SENT";
  const choose = async (what, is, wanted) => { if (await press(`${what}: ${is}`, named)) { photo(`in-28-${what.toLowerCase()}`); await press(wanted); } };
  share("Shop lamps", "https://lamps.example/brass"); await nap(3500); say(`shared, to choose a day and a project  ->  ${window()}`); photo("in-28-window");
  await choose("When", "No date", "Tomorrow"); say(`the keyboard stays: ${/mInputShown=true/.test(sh("dumpsys", "input_method"))}`); await choose("Where", "Personal", "Shop refit[^\"]*"); say(`chosen  ->  ${window()}`); photo("in-28-chosen");
  await press("Add"); await nap(3500); say(`added  ->  asked: ${sent()}`);
  await cutOff(); share("", "Ask about the lamps"); await nap(3500); await choose("When", "No date", "Next week"); await choose("Where", "Personal", "Shop refit[^\"]*"); await press("Add"); await nap(2500); photo("in-29-later");
  await connect(); await nap(20_000); say(`a connection again  ->  asked: ${sent()}`);
  const toast = async () => String(await ask(`[...document.querySelectorAll("[role=status],[role=alert]")].map((e) => e.innerText.replace(/\\s+/g, " ")).filter((t) => t.includes("archived")).join(" / ")`)) || "NOTHING SAID";
  sh("am", "start", "-n", `${id}/.MainActivity`); await nap(3500); say(`Kanbo says  ->  ${await toast()}`); photo("in-29-said"); await open(); await heading(/Today|My tasks|Rillbrook/); await nap(2500); say(`opened once more  ->  ${await toast()}`);
  // the Terms, once (TermsAsk.tsx), by somebody who signs in again; then the AI's question (AiAsk.tsx), as Kanbo is opened the next time: both answers go with the account
  const agreed = () => readFileSync(`${out}/android-signin-service.txt`, "utf8").split("\n").filter((l) => l.includes("Ada agreed to the")).map((l) => l.slice(l.indexOf("Ada "))).join("  |  ") || "nothing";
  await open(); await heading(/Today|My tasks/); let left = photos(); say(`…once Kanbo has started  ->  ${/just-now/.test(left) && !/long-ago/.test(left) ? "only what's new" : "NOT AS IT SHOULD BE"}: ${left}`);
  await leaves(); await menu(); await tap("Ada Park"); await tap("Sign out", 4000); await wayIn("signed out again"); left = photos(); say(`…and signed out  ->  ${left === "none" ? "none" : `STILL THERE: ${left}`}`);
  writeFileSync(`${out}/asks`, ""); await tap("Continue with Google", 7000); sh("input", "tap", "540", "1300"); await nap(4000);
  say("signed in again  ->  " + await until(/over it: Before you go on/)); await drawn(); photo("in-26-terms");
  await tap("=Agree", 3000); say(`agreed: ${agreed()}  ->  ${await heading(/Today|My tasks/)}`); photo("in-26-agreed");
  await open(); say("opened again  ->  " + await until(/over it: Use Kanbo/)); await drawn(); photo("in-27-ai"); await tap("=Use the AI", 3000); say(`agreed: ${agreed()}  ->  ${await see()}`);
  // and an app that's too old for Kanbo's server (UpdateNeeded.tsx)
  writeFileSync(`${out}/lowest`, "99"); await open(); say("a version that's too old  ->  " + await heading(/Time to update Kanbo/)); await drawn(); photo("in-28-too-old");
  rmSync(`${out}/lowest`, { force: true }); await open(); say("the number put right  ->  " + await heading(/^(My tasks|Today)/)); rmSync(`${out}/asks`, { force: true });
  // how often the answer to a fresh page's first question goes to the page before (src/lib/native.ts), on a page with nothing of Kanbo's on it and a phone that's busy: asked at once, and after the message that asks nothing
  const astray = async (before) => { let lost = 0, odd = ""; for (let i = 0; i < 60; i++) {
    const at = `?${before.length}-${i}`; await ask(`location.replace("/old-phone.html${at}")`, 1500); for (let k = 0; k < 60 && (await ask(`location.search + document.readyState`, 700)) !== `${at}complete`; k++) await nap(40);
    const got = await ask(`(() => { ${before} return Promise.race([Capacitor.nativePromise("Kanbo", "kept", { key: "nothing" }).then(() => "came", String), new Promise((r) => setTimeout(r, 1200, "lost"))]); })()`, 4000); if (got === "lost") lost++; else if (got !== "came") odd = `, and ${got}`; }
    return `${lost} of 60${odd}`; };
  sh("for i in 1 2 3 4 5 6; do (timeout 200 yes > /dev/null 2>&1 &); done"); say(`the answer to a fresh page's first question goes astray  ->  ${await astray("")} asked at once, ${await astray(`androidBridge.postMessage('{"type":"kanbo"}');`)} after the message that asks nothing`);
  try { sh("pkill", "yes"); } catch { /* they had ended */ } await open(); await heading(/Today|My tasks/);
  // a focus block (Ring.java): since she signed in again Kanbo's notices are off, so the page says once that the phone stays silent, with the way to change that
  const focusing = () => ask(`(document.querySelector(".kfocus-time")?.innerText ?? "NO FOCUS PAGE") + " " + (document.querySelector(".kfocus-state")?.innerText ?? "") + " | " + (document.querySelector(".kfocus-silent")?.innerText.replace(/\\s+/g, " ") ?? "no line")`);
  const listed = (tag) => new RegExp(`NotificationRecord\\([^)]*tag=${tag}\\b`).test(sh("dumpsys", "notification"));
  // (the block is a real one. Only how much of it has gone is changed, as a second window of Kanbo would: nobody waits for half an hour here)
  const nearly = (left) => ask(`(() => { const key = Object.keys(localStorage).find((k) => k.startsWith("kanbo-focus-session:") && JSON.parse(localStorage[k]).running); if (!key) return 0; const s = JSON.parse(localStorage[key]); s.startedAt = Date.now(); s.accMs = s.targetMin * 60000 - ${left}; localStorage.setItem(key, JSON.stringify(s)); dispatchEvent(new StorageEvent("storage", { key })); return s.startedAt + ${left}; })()`);
  sh("input", "keyevent", "3"); await nap(1000); await clean(); sh("am", "start", "-n", `${id}/.MainActivity`); await nap(2000);
  // (from a task that's late, which offers it at any hour: Today names the next thing to do only while the working day lasts, and a task with no day says nothing)
  await tap("My tasks"); await add("Paint the door 30m 2026-01-02"); if (/over it/.test(await see())) await tap("=Close"); await tap("Paint the door"); await tap("Start 30m focus", 3500); say(`a focus block  ->  ${await focusing()}  |  the countdown: ${listed("focus-countdown") ? "THERE, AND NOBODY ALLOWED IT" : "none"}`); await drawn(); photo("in-31-focus");
  await tap("Switch it on", 2500); say(`switched on  ->  ${await focusing()}  |  the countdown: ${listed("focus-countdown") ? "there" : "NOT THERE"}`);
  await tap("Pause focus timer"); await nap(1000); say(`paused  ->  the countdown: ${listed("focus-countdown") ? "STILL THERE" : "gone"}`); await tap("Resume focus timer");
  // that one notice by itself, in Settings. The names are switched off and Kanbo is left with Settings still open: they're gone from the phone's list. Switched off, it goes, and it comes back
  const doing = String(await ask(`document.querySelector(".kfocus-task")?.innerText.trim() || "NO TASK"`));
  const turn = async (label) => { const now = await ask(`(() => { const l = [...document.querySelectorAll(".ktoggle-label")].find((x) => x.textContent === ${JSON.stringify(label)}), b = l && document.getElementById(l.htmlFor); if (!b) return "NO SUCH SWITCH"; b.scrollIntoView({ block: "center" }); b.click(); return new Promise((r) => setTimeout(() => r(b.isConnected ? b.getAttribute("aria-checked") === "true" ? "on" : "off" : "gone"), 1500)); })()`); return `${label}: ${now}`; };
  const atHome = async () => { sh("input", "keyevent", "3"); await nap(1000); sh("cmd", "statusbar", "expand-notifications"); await nap(2500); spot("Focus"); const now = words(); sh("cmd", "statusbar", "collapse"); return now; };
  await tap("Exit"); await menu(); await tap("=Settings", 2500); await tap("Notifications", 3000); photo("in-31-settings");
  const less = await turn("Show names and titles"), list = await atHome(); say(`${less}, and Kanbo left from there  ->  ${list.includes(doing) ? "THE TASK'S NAME IS STILL THERE" : "no name"}, ${listed("focus-countdown") ? "the countdown is there" : "NO COUNTDOWN"}  |  ${list.slice(0, 200)}`);
  sh("am", "start", "-n", `${id}/.MainActivity`); await nap(2000); say(`${await turn("When your focus time is up")}  ->  the countdown: ${listed("focus-countdown") ? "STILL THERE" : "gone"}`);
  say(`${await turn("When your focus time is up")}, ${await turn("Show names and titles")}  ->  the countdown: ${listed("focus-countdown") ? "there" : "NOT THERE"}`); await tap("Close settings");
  const over = Number(await nearly(60_000)); await nap(1500); sh("input", "keyevent", "3"); await nap(1500); sh("cmd", "statusbar", "expand-notifications"); await nap(2500); spot("Focus"); say(`the phone's list, while it runs: ${words().slice(0, 260)}`); photo("in-31-countdown"); sh("cmd", "statusbar", "collapse");
  let told = 0; if (!over) say("NO BLOCK RAN"); else for (; !told && Date.now() < over + 120_000; await nap(1000)) if (listed("focus-end")) told = Date.now();
  // (what woke it, and how late: in the phone's own log)
  say(`its end  ->  ${told ? `said about ${((told - over) / 1000).toFixed(0)} s after` : "NOT SAID WITHIN TWO MINUTES"}  |  ${sh("logcat", "-d", "-s", "kanbo-ring").split("\n").filter((l) => l.includes("woken")).map((l) => l.slice(l.indexOf("woken"))).join(", ").trim() || "nothing woke it"}  |  the countdown: ${listed("focus-countdown") ? "STILL THERE" : "gone"}`);
  await shade("in-31-over", "Focus time is over"); if (await press("Focus time is over", spot)) { await nap(4000); say(`a press on it  ->  ${front() ? `${await see()}  |  ${await focusing()}` : "KANBO DIDN'T OPEN"}  |  the notice: ${listed("focus-end") ? "STILL THERE" : "gone"}`); await drawn(); photo("in-31-done"); }
  // a tap beside the window after writing in the notes: it stays. And words that Kanbo won't have, sent once there's a connection: they're still on the phone, with the reason, until they're deleted
  sh("input", "keyevent", "3"); await nap(1200); await cutOff(); share("", "Ask about everything"); await nap(3500);
  await press("Notes"); sh("input", "text", "Door%scode%s4411"); await nap(1200); sh("input", "tap", "540", "200"); await nap(1500); const stays = window(); say(`notes written, and a tap beside the window  ->  ${/Door code 4411/.test(stays) ? "it's still there" : `IT HAS GONE: ${stays}`}`); photo("in-33-beside");
  await press("Add"); await nap(2000); await connect(); await nap(18_000); await open(); say(`words that Kanbo won't have  ->  ${await shows("isn’t in Kanbo")}`); await nap(800); photo("in-33-refused");
  const block = () => ask(`document.querySelector('[aria-label="What you wrote"]')?.innerText.replace(/\\s+/g, " ") ?? "NOTHING"`); say(`what was written  ->  ${await block()}`); await tap("=Copy", 1500); say(`copied  ->  ${await shows("Copied.")}`); photo("in-33-copied");
  await tap("=Delete it", 2000); await open(); await heading(/Today|My tasks|Rillbrook/); await nap(3000); say(`deleted, and opened again  ->  ${(await block()) === "NOTHING" ? "it has gone" : "IT'S STILL ASKED ABOUT"}`);
  // before a meeting (Meeting.java): her calendar is there from here on (pretend.mjs), with one in about seven minutes and one she declined. Told five minutes before, with Join;
  // a press on that opens the link outside Kanbo, and a press on the notice itself opens Today
  const starts = (Math.ceil(Date.now() / 60_000) + 7) * 60_000; writeFileSync(`${out}/meeting`, String(starts));
  await open(); await heading(/Today|My tasks|Rillbrook/); await nap(7000); await menu(); await tap("=Settings", 2500); await tap("Notifications", 3000);
  const before = (min) => ask(`(() => { const l = [...document.querySelectorAll("label")].find((x) => x.textContent === "Before a meeting"), s = l && document.getElementById(l.htmlFor); if (!s) return "NO SUCH ROW"; const was = s.value; s.scrollIntoView({ block: "center" }); s.value = "${min}"; s.dispatchEvent(new Event("change", { bubbles: true })); return new Promise((r) => setTimeout(() => r(was + " -> " + s.value), 2500)); })()`);
  const names = `document.getElementById([...document.querySelectorAll(".ktoggle-label")].find((x) => x.textContent === "Show names and titles")?.htmlFor)?.getAttribute("aria-checked")`;
  say(`"Before a meeting", minutes  ->  ${await before(5)}`); if (await ask(names) !== "true") await turn("Show names and titles"); photo("in-40-meeting-settings");
  // (to be on time it needs the phone's own "Alarms & reminders": the row says so and opens that page. Allowed there, and back in Kanbo, the sentence has gone)
  const late = () => ask(`document.body.innerText.includes("Android may bring it late")`), allowed = () => sh("cmd", "appops", "get", id, "SCHEDULE_EXACT_ALARM").trim().replace(/\s+/g, " ").slice(0, 120);
  if (await late()) {
    say(`it may come late, and the row says so  |  ${allowed()}`); await tap("Alarms & reminders", 3000); say(`its button  ->  ${front() ? "STILL KANBO" : words().slice(0, 160)}`); photo("in-40-meeting-allow");
    sh("cmd", "appops", "set", id, "SCHEDULE_EXACT_ALARM", "allow"); await nap(1500); sh("am", "start", "-n", `${id}/.MainActivity`); await nap(3000); say(`allowed, and back in Kanbo  ->  ${(await late()) ? "IT STILL SAYS SO" : "the sentence has gone"}  |  ${allowed()}`);
  } else say(`nothing is said about it coming late  |  ${allowed()}`);
  await tap("Close settings");
  // (an alarm is listed under what its intent does, not under its class: "tag=*walarm*:exact", a line below "Alarm{… uk.co.kanbo.app}")
  const clocks = sh("dumpsys", "alarm").split("\n").map((l) => l.trim()), ours = clocks.flatMap((l, i) => (l.includes(`${id}}`) ? [clocks.slice(i, i + 3).join(" ")] : [])), by = (w) => ours.some((l) => l.includes(`walarm*:${w}`));
  say(`the phone is to wake Kanbo for it: ${by("exact") ? "yes, to the minute" : by("still") ? "ONLY ROUGHLY" : `NOT FOUND AMONG ITS ALARMS: ${ours.join(" / ").slice(0, 300) || "none of Kanbo's"}`}`); sh("input", "keyevent", "3"); await nap(1500);
  const met = () => /NotificationRecord\([^)]*tag=m0@/.test(sh("dumpsys", "notification")), due = starts - 300_000; let heard = 0; for (; !heard && Date.now() < starts + 60_000; await nap(1000)) if (met()) heard = Date.now();
  say(`before a meeting  ->  ${heard ? `said ${((heard - due) / 1000).toFixed(0)} s after it was due` : "NOT SAID"}  |  ${sh("logcat", "-d", "-s", "kanbo-meeting").split("\n").filter((l) => l.includes("woken")).map((l) => l.slice(l.indexOf("woken"))).join(", ").trim() || "nothing woke it"}`); photo("in-40-meeting");
  if (heard) {
    await shade("in-40-meeting-list", "Join"); const list = words(); say(`what it says  ->  ${list.match(/Design review.{0,80}/)?.[0] ?? `NO DESIGN REVIEW: ${list.slice(0, 200)}`}${/declined/.test(list) ? "  |  THE ONE SHE DECLINED IS THERE TOO" : ""}`);
    if (await press("Join")) { await nap(5000); say(`Join  ->  ${front() ? "KANBO IS IN FRONT" : `opened outside Kanbo: ${sh("dumpsys", "activity", "activities").match(/topResumedActivity=.*? (\S+\/\S+)/)?.[1] ?? "?"}`}`); photo("in-40-meeting-join"); }
    sh("input", "keyevent", "3"); await nap(1000); await shade("in-40-meeting-again", "Design review"); if (await press("Design review")) { await nap(4000); say(`a press on the notice itself  ->  ${front() ? await see() : "KANBO DIDN'T OPEN"}  |  the notice: ${met() ? "STILL THERE" : "gone"}`); photo("in-40-meeting-today"); }
  }
  sh("cmd", "statusbar", "collapse"); rmSync(`${out}/meeting`, { force: true });
  // the countdown as a Live Update (Ring.java), from Android 16: on the lock screen, and at the top of the home screen. What the phone made of it stands in its own list
  const kind = () => { const one = sh("dumpsys", "notification").split("NotificationRecord(").find((r) => /^[^)]*tag=focus-countdown\b/.test(r)); return one ? /flags=(?:0x)?[\w|]+/.exec(one)?.[0] ?? "NO FLAGS" : "NO COUNTDOWN"; };
  const level = Number(sh("getprop", "ro.build.version.sdk")), live = () => { const k = kind(); return `${k}${/^NO/.test(k) ? "" : `  ->  ${/PROMOTED_ONGOING/.test(k) ? "a Live Update" : level < 36 ? "as it always was" : "NOT A LIVE UPDATE"}`}`; };
  await tap("My tasks"); await add("Mend the gate 30m 2026-01-02"); if (/over it/.test(await see())) await tap("=Close"); await tap("Mend the gate"); await tap("Start 30m focus", 3500); say(`a focus block on Android's level ${level}  ->  ${await focusing()}  |  ${live()}`);
  sh("input", "keyevent", "3"); await nap(2500); photo("in-41-lock-home"); sh("input", "keyevent", "26"); await nap(2000); sh("input", "keyevent", "224"); await nap(2500); spot("Focus"); say(`the lock screen: ${words().slice(0, 260)}`); photo("in-41-lock");
  sh("wm", "dismiss-keyguard"); await nap(2000); sh("am", "start", "-n", `${id}/.MainActivity`); await nap(2500); await tap("Pause focus timer"); await nap(1000); say(`paused  ->  ${kind()}`);
  await tap("Resume focus timer"); await nap(1000); say(`going on  ->  ${live()}`); await tap("Reset timer"); await nap(1000); say(`stopped  ->  ${listed("focus-countdown") ? "THE COUNTDOWN IS STILL THERE" : "the countdown has gone"}`); await tap("Exit");
  // the newer buttons: an approval, one that has changed since, a task for today, and an answer in the CRM. "Approve" is there from Android 12: before that
  // a phone can't be told to unlock first. And from a locked phone, which asks for its PIN before anything is approved
  const since = async (from) => { await nap(4000); return asked().slice(from).replace(/^\s*\|\s*/, "") || "nothing"; }, sdk = +sh("getprop", "ro.build.version.sdk");
  sh("input", "keyevent", "3"); await nap(1200); await clean(); let so = asked().length; await comes("approve"); await shade("in-42-press-approve", "Approve");
  if (sdk < 31) { say(`Android ${sdk}, before 12: ${spot("Approve") ? "APPROVE IS THERE" : "no Approve, and the notice is there"}  ->  ${words().slice(0, 200)}`); }
  else {
    await press("Approve"); say(`Approve  ->  asked: ${await since(so)}`); await clean(); so = asked().length; await comes("changed"); await shade("in-42-press-changed", "Approve"); await press("Approve");
    say(`one that has changed  ->  asked: ${await since(so)}`); await shade("in-42-press-changed-told", "It has changed"); say(`and told: ${/It has changed since you were asked/.test((spot("It has changed"), words())) ? "yes" : `NO  |  ${words()}`}`);
  }
  await clean(); so = asked().length; await comes("today"); await shade("in-42-press-today", "Add to Today"); await press("Add to Today"); say(`Add to Today  ->  asked: ${await since(so)}`);
  await clean(); so = asked().length; await comes("answer"); await shade("in-42-press-crm", "Reply");
  if (await press("Reply")) { sh("input", "text", "I%swill%sring%sthem"); await nap(1000); photo("in-42-press-crm-reply"); await press("Send", named); say(`a reply in the CRM  ->  asked: ${await since(so)}`); }
  if (sdk >= 31) {
    await clean(); so = asked().length; sh("locksettings", "set-pin", "1234"); sh("input", "keyevent", "223"); await nap(2500); await comes("approve"); sh("input", "keyevent", "224"); await nap(1500); await shade("in-42-press-locked", "Approve");
    if (await press("Approve")) { const before = await since(so); photo("in-42-press-locked-pin"); sh("input", "text", "1234"); sh("input", "keyevent", "66"); say(`Approve on a locked phone  ->  before the PIN: ${before}  |  after it: ${await since(so)}`); photo("in-42-press-locked-after"); }
    say(`the PIN is off again: ${sh("locksettings", "clear", "--old", "1234").trim() || "nothing said"}`); sh("input", "keyevent", "224"); sh("wm", "dismiss-keyguard"); await nap(1500);
  }
  await clean();
  // the Calendar page under a real finger, with her week in it (pretend.mjs, "calendar"). A swipe moves the hours or brings the next days, and makes nothing; a finger that's held makes
  // something at that hour, and carries it to another one; it's in the month and the list as well, and there without a connection
  writeFileSync(`${out}/calendar`, ""); await open(); await heading(/Today|My tasks|Rillbrook/); await nap(6000); await menu(); await tap("=Calendar", 5000);
  const columns = `[...document.querySelectorAll(".kcg-day")].filter((e) => { const r = e.getBoundingClientRect(); return r.x >= 30 && r.x < innerWidth - 10; })`, hours = `document.querySelector(".kcg-canvas")`;
  const diary = () => ask(`(() => { const c = document.querySelector(".kcal"), s = document.querySelector(".kcg-scroll"); if (!c) return "NO CALENDAR"; return c.dataset.view + (s ? ": " + ${columns}.map((e) => e.getAttribute("aria-label")).join(", ") + ", from " + (s.scrollTop / ${hours}.offsetHeight * 24).toFixed(1) + " h" : "") + (document.querySelector("[role=dialog]:not([aria-hidden])") ? "  over it: A WINDOW" : ""); })()`);
  const lies = (what) => ask(`[...new Set([...document.querySelectorAll(".kcal-body [aria-label]")].map((e) => e.getAttribute("aria-label")).filter((x) => x.startsWith(${JSON.stringify(what)})))].join("  /  ") || "NOT THERE"`);
  const hour = async (col, minute) => { const at = await ask(`(() => { const d = ${columns}[${col}]?.getBoundingClientRect(), h = ${hours}?.getBoundingClientRect(); return d && h ? [(d.x + d.width / 2) * devicePixelRatio, (h.y + ${minute} / 1440 * h.height) * devicePixelRatio] : null; })()`); return Array.isArray(at) ? [Math.round(at[0] + at0[0]), Math.round(at[1] + at0[1])] : [540, 1200]; };
  const toasted = () => ask(`[...document.querySelectorAll(".ktoast")].map((e) => e.innerText.replace(/\\s+/g, " ").trim()).join(" / ") || "nothing said"`);
  const held = async (from, to, name) => { const step = (k) => from.map((v, i) => Math.round(v + ((to[i] - v) * k) / 8)).join(" "); sh(`input motionevent DOWN ${from.join(" ")}; sleep 0.9; ${[1, 2, 3, 4, 5, 6, 7, 8].map((k) => `input motionevent MOVE ${step(k)}`).join("; ")}; sleep 0.5`); if (name) photo(name); sh(`input motionevent UP ${to.join(" ")}`); await nap(1800); };
  say(`the Calendar page  ->  ${await diary()}  |  ${await lies("Team catch-up")}`); await drawn(); photo("in-43-calendar");
  for (let i = 0; i < 6; i++) { const y = (await hour(1, 15 * 60))[1]; if (y > 900 && y < 1500) break; const by = Math.max(-700, Math.min(700, 1200 - y)); sh("input", "swipe", "540", String(1200 - by / 2), "540", String(1200 + by / 2), "700"); await nap(1200); }
  say(`the hours moved with a finger  ->  ${await diary()}`);
  sh("input", "swipe", "900", "1250", "200", "1250", "250"); await nap(1800); say(`a swipe to the side  ->  ${await diary()}`); sh("input", "swipe", "200", "1250", "900", "1250", "250"); await nap(1800); say(`and back  ->  ${await diary()}`);
  const three = await hour(1, 15 * 60 + 5); await held(three, three); say(`a finger held at 15:00 tomorrow  ->  ${await see()}`); photo("in-43-held");
  await tap("Title", 1200); await type("Measure the shelf"); photo("in-43-typed"); if (/keyboard$/.test(await see())) { sh("input", "keyevent", "4"); await nap(1200); } await tap("Add task", 2500); say(`added there  ->  ${await lies("Measure the shelf")}  |  ${await toasted()}`); await drawn(); photo("in-43-added");
  const quiet = async () => { for (let i = 0; i < 15 && (await toasted()) !== "nothing said"; i++) await nap(1000); };   // (so that "Undo" is the one of what comes next)
  await quiet(); const five = await hour(1, 17 * 60 + 5); await held(await hour(1, 15 * 60 + 5), five, "in-43-carried"); say(`held, and carried two hours down  ->  ${await lies("Measure the shelf")}  |  ${await toasted()}`); photo("in-43-moved");
  await tap("=Undo", 2000); say(`Undo  ->  ${await lies("Measure the shelf")}`); await quiet();
  const on = await hour(1, 15 * 60 + 5); sh("input", "tap", ...on.map(String)); await nap(2500); say(`a tap on it  ->  ${await see()}`); photo("in-43-open"); await back(); say(`and Back  ->  ${await diary()}`);
  const view = async (name) => { await tap("Shown", 1500); await tap(`=${name}`, 2500); await drawn(); say(`${name}  ->  ${await diary()}  |  ${await lies("Measure the shelf")}  |  ${await lies("Harbour & Vale")}`); photo(`in-43-${name.replace(/\W/g, "").toLowerCase()}`); };
  await view("Month"); await view("List"); await view("3 days");
  await cutOff(); await open(); await heading(/Calendar|Today|My tasks|Rillbrook/); await nap(4000); if (!/^3 days|days/.test(String(await diary()))) { await menu(); await tap("=Calendar", 4000); } await drawn(); say(`without a connection  ->  ${await page()}  |  ${await diary()}  |  ${await lies("Measure the shelf")}  |  ${await lies("Harbour & Vale")}`); photo("in-43-flight");
  await connect(); rmSync(`${out}/calendar`, { force: true }); await nap(4000); await tap("=Today", 2500);
  // how long until Today is there with what's due: with a sign-in that has run out, with a great many tasks (pretend.mjs), and in flight mode
  const LAST = "The last of 20000 shelves", shelf = () => ask(`new Promise((done) => { const q = indexedDB.open("kanbo-crm-copy"); q.onerror = () => done("no shelf"); q.onsuccess = () => { try { const g = q.result.transaction("rows").objectStore("rows").getAll(IDBKeyRange.bound("kanbo|", "kanbo|\\uffff"));
    g.onsuccess = () => { q.result.close(); done(g.result.reduce((n, r) => n + (r.tasks?.length ?? 0), 0) + " tasks on the phone's shelf, and " + (localStorage.getItem("kanbo-offline-snapshot")?.length ?? 0) + " letters about them in the page's own storage"); }; } catch (e) { done(String(e)); } }; })`, 20_000);
  const started = async (what, words, most = 60) => {
    sh("input", "keyevent", "3"); await nap(2000); sh("am", "force-stop", id); const from = Date.now(); sh("am", "start", "-n", `${id}/.MainActivity`); await attach();
    let now = ""; while (Date.now() - from < most * 1000 && !(now = String(await ask(`document.body?.innerText.toLowerCase().includes(${JSON.stringify(words.toLowerCase())}) ? "there " + Math.round(performance.now()) + " ms after its page began" : ""`, 700))).startsWith("there")) await nap(100);
    say(`${what}  ->  ${now.startsWith("there") ? `after ${((Date.now() - from) / 1000).toFixed(1)} s (${now})` : `NOT THERE WITHIN ${most} s`}  |  ${await see()}`);
  };
  // (Kanbo opens where somebody was last, and what's measured here is Today)
  await open(); await heading(/Today|My tasks|Rillbrook/); if (!(await see()).startsWith("/today")) await tap("=Today", 2500);
  await started("one more start: Today", "Today"); writeFileSync(`${out}/many`, "20000"); await nap(5000);
  await started("20,000 tasks, read for the first time", LAST, 150); await nap(20_000); say(await shelf()); photo("in-32-many");
  await nap(50_000); await started("opened again, with a sign-in that has run out", LAST); photo("in-32-again"); await nap(10_000);
  sh("cmd", "connectivity", "airplane-mode", "enable"); writeFileSync(`${out}/away`, ""); await nap(3000);
  await started("in flight mode", LAST); say(await shelf()); photo("in-32-flight"); await tap("Search"); await type("shelf 12346"); await nap(2500); say(`one of them looked for there: ${(await ask(`document.body.innerText.includes("Count shelf 12346")`)) === true ? "found" : "NOT FOUND"}`); photo("in-32-found");
  sh("cmd", "connectivity", "airplane-mode", "disable"); rmSync(`${out}/away`, { force: true }); await nap(3000);
  process.exit(0);
}

sh("am", "start", "-n", `${id}/.MainActivity`); say("started, as on the very first day");
await attach(); say("reached the page");
let was = ""; for (let i = 0; i < 240; i++) {
  const now = await ask(`[document.readyState, document.visibilityState, document.querySelector("h1")?.innerText ?? "no heading", document.body.innerText.replace(/\\s+/g, " ").slice(0, 50), performance.getEntriesByType("resource").length + " files"].join(" | ")`);
  if (now !== was) { say(now); was = now; } if (/\| Today \|/.test(now)) break; await nap(250);
}
const film = spawn("adb", ["shell", "screenrecord", "--time-limit", "170", "--size", "540x1200", "--bit-rate", "1500000", "/sdcard/kanbo.mp4"], { stdio: "ignore" });
// how much of that was Kanbo at work, and how much was waiting for a turn on the test machine: the page's own thread knows
try {
  const pid = sh("pidof", "-s", "com.google.android.webview:sandboxed_process0:org.chromium.content.app.SandboxedProcessService0:0").trim() || /(\d+) \S*sandboxed_process/.exec(sh("ps", "-A", "-o", "PID,NAME"))?.[1];
  const [, ran, waited] = /CrRendererMain (\d+) (\d+)/.exec(sh("su", "0", "sh", "-c", `'for t in /proc/${pid}/task/*; do echo $(cat $t/comm) $(cat $t/schedstat); done'`)) ?? [];
  say(ran ? `the page's thread worked for ${(ran / 1e9).toFixed(1)} s and waited for a turn for ${(waited / 1e9).toFixed(1)} s` : `no such thread in ${pid}`);
} catch (e) { say(`the page's thread couldn't be asked: ${String(e.message).slice(0, 120)}`); }
say("busy for: " + await ask(`new Promise((done) => { new PerformanceObserver((l) => done(l.getEntries().map((e) => Math.round(e.startTime) + "+" + Math.round(e.duration)).join(" ") || "never long")).observe({ type: "longtask", buffered: true }); setTimeout(() => done("not told"), 2000); })`));
await nap(1500); for (let i = 0; i < 4; i++) { await answers(); const c = await corner(); if (c) { at0 = c; break; } } photo("1-today");
say("the page starts at " + at0.join(",") + " of " + sh("wm", "size").trim() + "; " + await ask(`"hover " + matchMedia("(hover: hover)").matches + ", finger " + matchMedia("(pointer: coarse)").matches + ", clock " + getComputedStyle(document.body).paddingTop + ", " + innerWidth + "x" + innerHeight + ", its bar takes " + (innerWidth - document.documentElement.clientWidth) + "px, " + navigator.userAgent.match(/Chrome\\S+/)`));
await tap("My tasks"); photo("2-tasks");
await tap("Finalise Q3 launch"); photo("3-task"); await back();
await tap("Finalise Q3 launch"); await swipe(); photo("4-swiped");
// the same swipe over the list itself: back a page, and the task under the finger is left alone
const ticked = async () => say((await ask(`document.body.innerText.includes("Completed “")`)) ? "THE TASK UNDER THE FINGER WAS COMPLETED" : "no task was completed by that");
await swipe(); await ticked(); await tap("My tasks");
await menu(); photo("5-menu"); await tap("Projects"); photo("6-projects"); await back();
await tap("Add a task"); photo("7-new"); await type("Call the printer tomorrow"); photo("8-typed"); await back(); await back(); photo("9-after");
await tap("My tasks"); say(`the task typed before going back is ${(await ask(`document.body.innerText.includes("Call the printer tomorrow")`)) ? "there" : "LOST"}`); // (now: the demo begins afresh after the CRM)
await tap("CRM", 3500); photo("10-crm"); await menu(); await tap("Companies", 2500); photo("11-companies"); await tap("Gantry Works", 2500); photo("12-company");
await tap("Add a note", 2500); await type("They open in spring"); photo("13-note"); await back(); await back(); say(await see());
await tap("CRM"); await tap("Search"); await type("harbour"); photo("14-search"); await back(); await back();
// half a comment, and the phone closes the app while something else is in front (src/lib/whileAway.ts). Its storage is written down within seconds
const runs = () => { try { return !!sh("pidof", id).trim(); } catch { return false; } };
await tap("My tasks");
await tap("Finalise Q3 launch"); await tap("Add a comment"); await type("Still writing");
sh("input", "keyevent", "3"); await nap(8000); sh("am", "kill", id); await nap(1000); say(`the phone closed it: ${!runs()}`);
sh("am", "start", "-n", `${id}/.MainActivity`); await attach(); say("opened again  ->  " + await heading(/My tasks/)); await nap(1500);
say(`the comment says "${await ask(`document.querySelector('[aria-label="Add a comment"]')?.value ?? "(it isn't open)"`)}"  ->  ${await see()}`); photo("17-again"); await back();
await tap("Today", 2500); photo("15-today");
for (let i = 0; i < 25 && front(); i++) { sh("input", "keyevent", "4"); await nap(600); if (i === 24) say("still here after 25 presses of Back"); }
await nap(1200); photo("16-left"); say("left with Back");
// a long press on the icon: a new task while Kanbo is open behind it, with the keyboard up; then with Kanbo closed; and the Inbox, which that empty window makes way for
const newTask = async () => { for (let i = 0; i < 40; i++) { const now = String(await see()); if (/Quick add a task.*keyboard/.test(now)) return now; await nap(400); } return `NO WINDOW WITH A KEYBOARD  |  ${await see()}`; };
await fromIcon("(?:Add a new|New) task", "18-icon"); say(`a new task from the icon  ->  ${await newTask()}`); await type("Order more chairs"); photo("18-icon-new"); sh("input", "keyevent", "66"); await nap(1500);
await tap("My tasks"); say(`it is ${(await ask(`document.body.innerText.includes("Order more chairs")`)) ? "among the tasks" : "LOST"}`);
sh("am", "force-stop", id); await fromIcon("(?:Add a new|New) task", "19-icon"); await attach(); say(`the same with Kanbo closed  ->  ${await newTask()}`); await nap(1500); photo("19-icon-new");
await fromIcon("(?:Open your )?Inbox", "20-icon"); await nap(1500); say(`the Inbox from the icon  ->  ${await see()}`); photo("20-icon-inbox");
await fromIcon("Search(?: Kanbo)?", "21-icon"); await nap(2500); say(`the search from the icon  ->  ${await see()}`); photo("21-icon-search");
lay("card.png"); await fromIcon("Scan a (?:business )?card", "22-icon"); say(`a card, from the icon  ->  ${await scanned("22-icon-card")}`);
film.kill("SIGINT"); await nap(2500); try { sh("pkill", "-2", "screenrecord"); } catch { /* it had stopped */ } await nap(1500);
try { adb("pull", "/sdcard/kanbo.mp4", `${out}/android-film.mp4`); } catch { say("no film"); }
// and how long an ordinary start takes, now that the phone has settled and has run it before
sh("am", "force-stop", id); const t1 = Date.now(); sh("am", "start", "-n", `${id}/.MainActivity`); await attach();
for (let i = 0; i < 120 && !/^Today/.test(await ask(`document.querySelector("h1")?.innerText ?? ""`, 700)); i++) await nap(100);
say(`a second start: Today after ${((Date.now() - t1) / 1000).toFixed(1)} s`);
process.exit(0);
