// A browser driven through its own standard remote control (WebDriver): safaridriver, geckodriver or chromedriver, all of them on GitHub's
// machines. It answers to the few words of Puppeteer that the journeys use, so the same journey runs in every browser. No package needed.
import { execFileSync, spawn } from "node:child_process";
import { writeFileSync } from "node:fs";

export const nap = (ms) => new Promise((r) => setTimeout(r, ms));
const KEYS = { Enter: "\uE007", Escape: "\uE00C", Backspace: "\uE003", Delete: "\uE017", Tab: "\uE004", Home: "\uE011", End: "\uE010", ArrowLeft: "\uE012", ArrowUp: "\uE013", ArrowRight: "\uE014", ArrowDown: "\uE015",
  Shift: "\uE008", Control: "\uE009", Alt: "\uE00A", Meta: "\uE03D", Space: " " };
const DRIVERS = { safari: ["safaridriver", "-p"], firefox: ["geckodriver", "--port"], chrome: ["chromedriver", "--port"] };
const WANTS = { safari: { browserName: "safari" }, firefox: { browserName: "firefox", "moz:firefoxOptions": { args: ["-headless"] } },
  chrome: { browserName: "chrome", "goog:chromeOptions": { args: ["--headless=new", "--force-device-scale-factor=1"] } } };

export async function open(name, { width = 1280, height = 940, port = 4445 } = {}) {
  const [cmd, flag] = DRIVERS[name], mac = name === "safari";
  const proc = spawn(cmd, name === "chrome" ? [`${flag}=${port}`] : [flag, String(port)], { stdio: ["ignore", "ignore", "inherit"] });
  const call = async (method, path, body) => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { "content-type": "application/json" }, body: method === "POST" ? JSON.stringify(body ?? {}) : undefined });
    const said = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`${method} ${path.replace(/^\/session\/[^/]+/, "")}: ${said.value?.error} ${String(said.value?.message ?? "").split("\n")[0].slice(0, 260)}`);
    return said.value;
  };
  for (let i = 0; ; i++) { try { await call("GET", "/status"); break; } catch (e) { if (i > 80) throw e; await nap(250); } }
  const { sessionId, capabilities } = await call("POST", "/session", { capabilities: { alwaysMatch: WANTS[name] } });
  const s = (method, path, body) => call(method, `/session/${sessionId}${path}`, body);
  await s("POST", "/timeouts", { script: 30000, pageLoad: 60000, implicit: 0 });

  /** A function with its arguments, or an expression as text, in the page. (Put in as it is: the page's own rules allow no eval.) */
  const evaluate = async (what, ...args) => {
    const inner = typeof what === "function" ? `(${what}).apply(null, given)` : `(${what})`;
    const r = await s("POST", "/execute/async", { args, script: `const given = [].slice.call(arguments, 0, -1), done = arguments[arguments.length - 1];
      (async () => ${inner})().then((v) => done({ v: v === undefined ? null : v }), (e) => done({ e: String(e && e.stack || e) }));` });
    if (r?.e) throw new Error("in the page: " + r.e.slice(0, 400));
    return r?.v;
  };
  const size = async (w, h) => {   // (the page's own size, whatever the window has round it)
    for (let i = 0; i < 2; i++) {
      const [iw, ih, ow, oh] = await evaluate(() => [innerWidth, innerHeight, outerWidth, outerHeight]);
      if (iw === w && ih === h) return; await s("POST", "/window/rect", { x: 0, y: 0, width: w + (ow - iw), height: h + (oh - ih) }); await nap(400);
    }
  };
  // (a mouse button stays down from one call to the next. A key let go in a call of its own stays down in Safari, so what's held goes in one call)
  let x = 0, y = 0;
  const pointer = (actions) => s("POST", "/actions", { actions: [{ type: "pointer", id: "mouse", parameters: { pointerType: "mouse" }, actions }] });
  const keys = (actions) => s("POST", "/actions", { actions: [{ type: "key", id: "keys", actions }] });
  const to = (nx, ny, duration = 0) => ({ type: "pointerMove", duration, x: Math.round(nx), y: Math.round(ny), origin: "viewport" });
  const button = (type, b = 0) => ({ type, button: b });
  const key = (k) => (k === "Meta" && !mac ? KEYS.Control : KEYS[k] ?? k);   // (⌘ on a Mac is Ctrl elsewhere)
  const p = {
    name, mac, evaluate, size,
    about: `${capabilities.browserName} ${capabilities.browserVersion} on ${capabilities.platformName}`,
    goto: (url) => s("POST", "/url", { url }),
    $: async (sel) => (await evaluate((q) => !!document.querySelector(q), sel)) || null,
    $eval: (sel, fn) => evaluate(`((q, f) => { const e = document.querySelector(q); if (!e) throw Error("nothing at " + q); return f(e); })(${JSON.stringify(sel)}, ${fn})`),
    $$eval: (sel, fn) => evaluate(`((q, f) => f([...document.querySelectorAll(q)]))(${JSON.stringify(sel)}, ${fn})`),
    waitForSelector: async (sel, { timeout = 30000 } = {}) => { const end = Date.now() + timeout; while (!(await p.$(sel))) { if (Date.now() > end) throw new Error(`nothing at ${sel} after ${timeout} ms`); await nap(150); } },
    // (on a Mac without a screen of its own Safari's picture of itself is empty, so there it's the whole screen's)
    screenshot: async ({ path }) => { if (mac) execFileSync("screencapture", ["-x", path]); else writeFileSync(path, Buffer.from(await s("GET", "/screenshot"), "base64")); },
    mouse: {
      move: async (nx, ny, { steps = 1 } = {}) => { const a = []; for (let i = 1; i <= steps; i++) a.push(to(x + (nx - x) * i / steps, y + (ny - y) * i / steps, steps > 1 ? 12 : 0)); [x, y] = [nx, ny]; await pointer(a); },
      down: ({ button: b = 0 } = {}) => pointer([button("pointerDown", b)]),
      up: ({ button: b = 0 } = {}) => pointer([button("pointerUp", b)]),
      click: async (nx, ny, { button: b = 0 } = {}) => { [x, y] = [nx, ny]; await pointer([to(nx, ny), button("pointerDown", b), { type: "pause", duration: 30 }, button("pointerUp", b)]); },
      wheel: async (nx, ny, dy) => { [x, y] = [nx, ny]; await s("POST", "/actions", { actions: [{ type: "wheel", id: "wheel", actions: [{ type: "scroll", x: Math.round(nx), y: Math.round(ny), deltaX: 0, deltaY: dy, duration: 120, origin: "viewport" }] }] }); },
    },
    keyboard: {
      type: (text) => keys([...text].flatMap((c) => [{ type: "keyDown", value: c }, { type: "keyUp", value: c }])),
      press: (k) => keys([{ type: "keyDown", value: key(k) }, { type: "keyUp", value: key(k) }]),
      /** One key while others are held: "Meta", "z". */
      held: (mods, k) => keys([...mods, k].map((x) => ({ type: "keyDown", value: key(x) })).concat([k, ...[...mods].reverse()].map((x) => ({ type: "keyUp", value: key(x) })))),
    },
    /** From one place to another with the button down and a key held. */
    dragHeld: async (mod, a, z) => {
      const way = [to(a.x, a.y), button("pointerDown"), { type: "pause", duration: 60 }, ...Array.from({ length: 16 }, (_, i) => to(a.x + (z.x - a.x) * (i + 1) / 16, a.y + (z.y - a.y) * (i + 1) / 16, 15)), { type: "pause", duration: 150 }, button("pointerUp")], wait = { type: "pause", duration: 0 };
      await s("POST", "/actions", { actions: [{ type: "key", id: "keys", actions: [{ type: "keyDown", value: key(mod) }, ...way.map(() => wait), { type: "keyUp", value: key(mod) }] },
        { type: "pointer", id: "mouse", parameters: { pointerType: "mouse" }, actions: [wait, ...way, wait] }] }); [x, y] = [z.x, z.y];
    },
    click: async (sel) => { const at = await evaluate((q) => { const r = document.querySelector(q).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }, sel); await p.mouse.click(...at); },
    letGo: () => s("DELETE", "/actions").catch(() => undefined),
  };
  await size(width, height);
  return { p, close: async () => { await s("DELETE", "").catch(() => undefined); proc.kill(); } };
}
