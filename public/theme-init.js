/* ============================================================
   KANBO — pre-paint theme. Loaded from index.html as a same-origin
   classic script (the CSP's script-src 'self' blocks inline scripts),
   so a look somebody picked never flashes the other one before React mounts —
   including on /privacy and /terms, which never mount the app.
   It also keeps <meta name="theme-color"> (the mobile status bar and
   browser chrome) in step with the theme, including later in-app toggles.
   A public request form (/f/<token>), a booking link (/book/, /booking/) and the CRM's /unsubscribe page are
   for people outside Kanbo: they follow their system (Paper unless it's dark), never a saved app theme.
   Kanbo and its CRM (/crm) each have a choice of their own (light, dark or this device's), and open
   light until somebody picks: the same two rules as src/lib/crmTheme.ts, which says why "kanbo-theme" hardly counts.
   (when this file changes, so does the number after its name in index.html: sw.js would paint once more with its old copy)
   ============================================================ */
(function () {
  var root = document.documentElement;
  // the browser chrome matches each theme's canvas (--bg in kanbo.css)
  var CHROME = { light: "#FFFFFF", dark: "#18191B" };
  var mq = null;
  try { mq = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null; } catch (e) { /* ignore */ }
  var publicForm = false;
  try { publicForm = /^\/(f\/|book(ing)?\/|unsubscribe\/?$)/.test(window.location.pathname); } catch (e) { /* ignore */ }

  function read(key) {
    try { return localStorage.getItem(key); } catch (e) { return null; }
  }
  // asked each time: people cross between Kanbo and the CRM without a reload
  function inCrm() {
    try { return /^\/crm(\/|$)/i.test(window.location.pathname); } catch (e) { return false; }
  }
  function picked() {
    if (inCrm()) return read("kanbo-crm-theme");
    return read("kanbo-app-theme") || (read("kanbo-theme") === "system" ? "system" : null);
  }
  // this device's: light unless it's dark (and light when it can't tell)
  function system() { return mq && mq.matches ? "dark" : "light"; }
  // light until they pick; a public page is this device's
  function look() {
    var pref = publicForm ? "system" : picked();
    return pref === "dark" ? "dark" : pref === "system" ? system() : "light";
  }
  function paintChrome() {
    var colour = CHROME[root.getAttribute("data-theme") === "light" ? "light" : "dark"];
    var metas = document.querySelectorAll('meta[name="theme-color"]');
    for (var i = 0; i < metas.length; i++) metas[i].setAttribute("content", colour);
  }

  root.setAttribute("data-theme", look());
  paintChrome();

  // the app flips data-theme when the user toggles it — follow along
  if (typeof MutationObserver === "function") {
    new MutationObserver(paintChrome).observe(root, { attributes: true, attributeFilter: ["data-theme"] });
  }
  // "system" follows the OS live (re-read, in case the app has since saved an explicit choice)
  if (mq) {
    var follow = function () { if (publicForm || picked() === "system") root.setAttribute("data-theme", look()); };
    if (mq.addEventListener) mq.addEventListener("change", follow);
    else if (mq.addListener) mq.addListener(follow);
  }
})();
