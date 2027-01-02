// What a person does on a page, in words: the same for every journey and every browser.
import { nap } from "./driver.mjs";
export { nap };

export function hands(p, dir, say) {
  let bad = 0;
  const ok = (words, good, more = "") => { if (!good) bad++; say(`${good ? "ok  " : "BAD "} ${words}${good || !more ? "" : `   ${more}`}`); return good; };
  const shot = (n) => p.screenshot({ path: `${dir}/${n}.png` }).catch((e) => say(`no picture ${n}: ${e.message}`));
  /** What the blocks on the days are called, those that match. */
  const labels = (re) => p.evaluate((s) => [...document.querySelectorAll(".kcal-body .kcb-open")].map((e) => e.getAttribute("aria-label") ?? e.textContent).filter((l) => new RegExp(s).test(l)), re);
  const boxOf = async (re) => { const r = await p.evaluate((s) => { const e = [...document.querySelectorAll(".kcal-body .kcb-open")].find((x) => new RegExp(s).test(x.getAttribute("aria-label") ?? "")); if (!e) return null; const r = (e.closest(".kcb") ?? e).getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; }, re); if (!r) throw new Error(`no block like ${re}`); return r; };
  /** Where a minute of a day is. */
  const at = (day, min) => p.evaluate((d, m) => { const c = document.querySelector(`.kcg-day[aria-label*="${d}"]`), h = document.querySelector(".kcg-canvas").getBoundingClientRect(), r = c.getBoundingClientRect(); return { x: r.x + r.width / 2, y: h.y + (m / 1440) * h.height }; }, day, min);
  const drag = async (a, z, picture) => { await p.mouse.move(a.x, a.y); await p.mouse.down(); await nap(60); await p.mouse.move(a.x + 2, a.y + 6, { steps: 3 }); await p.mouse.move(z.x, z.y, { steps: 14 }); await nap(150); if (picture) await shot(picture); await p.mouse.up(); await nap(550); };
  const text = (t) => p.evaluate((x) => document.body.innerText.includes(x), t);
  const key = async (k) => { const ks = k.split("+"); await (ks.length > 1 ? p.keyboard.held(ks.slice(0, -1), ks.at(-1)) : p.keyboard.press(k)); await nap(380); };
  /** The last thing on the page that can be pressed and begins with these words. */
  const press = async (words, within = "body") => {
    const on = await p.evaluate((w, s) => { const l = [...document.querySelectorAll(["button", "[role=menuitem]", "[role=menuitemradio]", "[role=menuitemcheckbox]", "[role=option]", "[role=tab]", "[role=button]", "label", "a"].map((x) => `${s} ${x}`).join(","))].filter((e) => e.getBoundingClientRect().width && (e.getAttribute("aria-label") ?? e.textContent).trim().startsWith(w)); const e = l.at(-1); if (!e) return null; e.scrollIntoView({ block: "nearest" }); const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }, words, within);
    if (!on) return ok(`press “${words}”`, false, "it isn't there"); await nap(60); await p.mouse.click(...on); await nap(480); return true;
  };
  /** What has the focus, in a few words. */
  const focus = () => p.evaluate(() => { const e = document.activeElement; return !e || e === document.body ? "nothing" : `${e.tagName.toLowerCase()} “${(e.getAttribute("aria-label") ?? e.textContent ?? "").trim().slice(0, 40)}”`; });
  /** Everything that moves the focus from now on, in words; `told()` gives it back. */
  const watchFocus = () => p.evaluate(() => {
    const name = (e) => !e || e === document.body ? "nothing" : `${e.tagName?.toLowerCase()} “${(e.getAttribute?.("aria-label") ?? e.textContent ?? "").trim().slice(0, 24)}”`, said = (window.__focus = []);
    if (window.__watched) return; window.__watched = true;
    for (const t of ["focusin", "focusout"]) document.addEventListener(t, (e) => window.__focus.push(`${t === "focusin" ? "in" : "out"} ${name(e.target)}`), true);
    for (const t of ["pointerdown", "mousedown", "click"]) document.addEventListener(t, (e) => window.__focus.push(`${t} on ${name(e.target)}`), true);
    const real = HTMLElement.prototype.focus; HTMLElement.prototype.focus = function (o) { const was = document.activeElement; real.call(this, o); const now = document.activeElement; window.__focus.push(`focus() on ${name(this)}: ${now === this ? "has it" : `NOT (${name(now)}, before ${name(was)}; seen ${getComputedStyle(this).visibility}, connected ${this.isConnected}, disabled ${this.disabled}, inert ${!!this.closest("[inert]")})`}`); };
  });
  const told = () => p.evaluate(() => (window.__focus ?? []).splice(0).join("  >  "));
  return { p, ok, say, shot, watchFocus, told, labels, boxOf, at, drag, text, key, press, focus, nap, bad: () => bad };
}
