/* KANBO: on the iPhone, a swipe from the left edge goes back. The phone says where the finger is (app/ios/App/App/CapacitorView.swift).

   A panel that covers the page goes with the finger, and the page is there beneath it. Let go past the middle, or quickly, and it leaves,
   closed as Back closes it. For anything else (a menu, a sheet, a page with another behind it) an arrow comes out of the edge, as on
   Android, and Back happens on letting go.

   The iPhone's web view has a swipe of its own. It isn't used: it slides a photograph of the step before over the page, and where that
   step is this page with nothing open (backSteps.ts), the photograph still shows what was. */
import { open } from "./backCloses";

export type Swiped = "start" | "move" | "back" | "stay";

const MS = 200, FAR = 52;
/** From here on, letting go means back. (On an iPad two fifths of the page would be an arm's length. CapacitorView.swift decides by the same.) */
const farEnough = (): number => Math.min(window.innerWidth * 0.4, 200);
let panel: HTMLElement | null = null, arrow: HTMLElement | null = null;
const calm = (): boolean => window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches === true;

/** The newest thing open, if it covers the page from edge to edge. */
function covering(): HTMLElement | null {
  const el = open[open.length - 1]?.el?.(), r = el?.getBoundingClientRect();
  return el && r && r.left < 2 && r.top < 2 && r.right > window.innerWidth - 2 && r.bottom > window.innerHeight - 2 ? el : null;
}

/** The finger that's down, and what it's on. */
let finger: { on: EventTarget | null; id: number } | null = null;
const pressed = (e: PointerEvent) => { finger = { on: e.target, id: e.pointerId }; };
/** The page has felt this finger too, and may have begun something with it (a row that's swiped to complete it). It's going back, so that's off. */
function callOff(): void {
  const f = finger; finger = null;
  if (f?.on && typeof PointerEvent === "function") f.on.dispatchEvent(new PointerEvent("pointercancel", { pointerId: f.id, pointerType: "touch", isPrimary: true, bubbles: true }));
}

/** `x`: how far the finger has come. `y`: how far down the screen it is. */
export function swiped(what: Swiped, x = 0, y = 0): void {
  if (what === "start") { callOff(); panel = covering(); }
  if (panel) follow(panel, what, x); else point(what, x, y);
}

function follow(el: HTMLElement, what: Swiped, x: number): void {
  const s = el.style, ms = calm() ? 0 : MS;
  if (what === "start" || what === "move") {
    s.transition = "none"; s.transform = `translateX(${x}px)`; s.boxShadow = "-1px 0 0 var(--hairline), 0 0 28px oklch(0.2 0.006 265 / 0.16)";
    return;
  }
  panel = null;
  const home = () => { s.transform = ""; s.boxShadow = ""; window.setTimeout(() => { s.transition = ""; }, ms); };
  s.transition = ms ? `transform ${ms}ms cubic-bezier(0.2, 0.7, 0.2, 1)` : "none";
  if (what === "stay") { home(); return; }
  s.transform = "translateX(100%)";
  window.setTimeout(() => {
    window.history.back();
    // it may ask first, or not be ready to go: then it's needed where it was
    window.setTimeout(() => { if (el.isConnected) home(); }, 400);
  }, ms);
}

function point(what: Swiped, x: number, y: number): void {
  if (what === "start") {
    arrow?.remove();
    arrow = document.createElement("div");
    arrow.className = "kedge"; arrow.setAttribute("aria-hidden", "true");
    arrow.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 12H5"/><path d="m11 18-6-6 6-6"/></svg>';
    arrow.style.top = `${y}px`;
    document.body.append(arrow);
  }
  if (!arrow) return;
  if (what === "start" || what === "move") {
    arrow.style.translate = `${Math.min(x / 2, FAR)}px -50%`;
    arrow.toggleAttribute("data-on", x > farEnough());
    return;
  }
  const gone = arrow; arrow = null;
  gone.toggleAttribute("data-on", what === "back"); gone.dataset.gone = ""; gone.style.translate = "0 -50%";
  window.setTimeout(() => gone.remove(), MS);
  if (what === "back") window.history.back();
}

/** In the iPhone app, before anything is drawn. */
export function hearEdgeSwipes(): void {
  (window as Window & { kanboEdge?: typeof swiped }).kanboEdge = swiped;
  document.addEventListener("pointerdown", pressed, { capture: true, passive: true });
}
