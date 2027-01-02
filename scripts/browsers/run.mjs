// node scripts/browsers/run.mjs <safari|firefox|chrome> <built website> <folder for notes and pictures> [only parts whose name holds these words]
import { mkdirSync, writeFileSync } from "node:fs";
import { parts } from "./calendar.mjs";
import { open } from "./driver.mjs";
import { guest } from "./guest.mjs";
import { late } from "./late.mjs";
import { hands, nap } from "./hands.mjs";
import { pages } from "./pages.mjs";
import { serve } from "./serve.mjs";
const [name, root, out, only = ""] = process.argv.slice(2); mkdirSync(out, { recursive: true });
const notes = [], say = (l) => { console.log(l); notes.push(l); writeFileSync(`${out}/notes.txt`, notes.join("\n") + "\n"); };
const site = await serve(root), { p, close } = await open(name); say(p.about);
const me = hands(p, out, say), wrong = async () => { const l = await p.evaluate(() => (window.__wrong ?? []).splice(0)).catch((e) => [String(e.message)]); for (const w of l ?? []) me.ok(`nothing goes wrong in the page`, false, w); };
/** A page opened anew, in a browser that remembers nothing of the last one. */
const fresh = async (path, wait) => { await p.letGo(); await p.goto(site + path); await p.evaluate(() => { localStorage.clear(); sessionStorage.clear(); localStorage.setItem("kanbo-what-moved-v1", "1"); }); await p.goto(site + path); if (wait) await p.waitForSelector(wait); await nap(1500); const top = await p.evaluate(() => document.querySelector(".kcg-scroll")?.scrollTop ?? null); if (top !== null) say(`     the hours stand at ${Math.round(top)} px${top ? "" : `: ${(await p.evaluate(() => window.__hours)).join("  |  ")}`}`); };
const go = async (what, path, wait, f) => { if (only && !what.includes(only)) return; say(`\n== ${what}`); const from = Date.now(); try { await fresh(path, wait); await f(me); } catch (e) { me.ok(what, false, String(e.message).slice(0, 500)); await me.shot(`stopped-${what.replace(/\W+/g, "-").slice(0, 30)}`); } await wrong(); say(`     (${Math.round((Date.now() - from) / 1000)} s)`); };
// (a page with nothing of Kanbo's on it first: what's wrong there too is the machine's)
await p.goto(`${site}/__plain.html`); await nap(800); await me.shot("plain");
say(`the window: ${JSON.stringify(await p.evaluate(() => [innerWidth, innerHeight, devicePixelRatio]))}, less motion: ${await p.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches)}, a mouse: ${await p.evaluate(() => matchMedia("(hover: hover) and (pointer: fine)").matches)}`);
if (!only || "late styles".includes(only)) { say("\n== opened while another stylesheet is on its way"); await late(p, site, me, say).catch((e) => me.ok("late styles", false, String(e.message).slice(0, 300))); }
for (const [what, f] of Object.entries(parts)) await go(what, "/calendar", ".kcb-open", f);
await go("a guest books a time", "/book/demo", ".kbook", guest);
for (const [k, [path, ...words]] of Object.entries(pages)) await go(`page ${k}`, path, "#root > *", async () => { for (const w of words) await me.press(w); await me.shot(`page-${k}`); });
say(`\nbad: ${me.bad()}`); await close(); process.exit(0);
