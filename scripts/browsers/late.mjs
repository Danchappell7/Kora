// Pages opened while another stylesheet is still on its way (the typeface's, on a slow line). Safari leaves a page without its own styles
// until that one is in too, unless it's made to look again (src/styles/arrived.ts): played without that, and with it. serve.mjs holds it back.
import { nap } from "./hands.mjs";
const PAGES = [["/calendar", ".kcg-scroll"], ["/today", "#root main"], ["/docs", "#root main"], ["/crm/o/companies", "#root main, #root [role=main]"], ["/terms", "#root > *"]];
export async function late(p, site, me, say) {
  for (const [path, sel] of PAGES) for (const how of ["without", "with"]) {
    await p.goto(`${site}/__plain.html`);
    await p.evaluate((h) => { localStorage.clear(); sessionStorage.clear(); localStorage.setItem("kanbo-what-moved-v1", "1"); sessionStorage.setItem("__late", h); }, how);
    await p.goto(site + path); await p.waitForSelector(sel, { timeout: 20000 }).catch(() => say(`     ${path}: no ${sel}`)); await nap(1500);
    const [bare, hours] = await p.evaluate(() => [Math.round(window.__bare), Math.round(document.querySelector(".kcg-scroll")?.scrollTop ?? -1)]);
    const words = `${path}, ${how} the cure: ${bare} ms without its styles${hours < 0 ? "" : `, the hours stand at ${hours} px`}`;
    say(`     ${words}`); if (how === "with") me.ok("a page has its styles while another stylesheet is on its way", bare < 60 && (hours < 0 || hours > 300), words);
    if (path === "/calendar") await me.shot(`late-${how}`);
  }
  await p.goto(`${site}/__plain.html`); await p.evaluate(() => sessionStorage.clear());
}
