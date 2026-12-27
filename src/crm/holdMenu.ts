/* ============================================================
   KANBO CRM: hold a finger on something for its menu.
   A right click, and a long press on Android, say "contextmenu".
   iPhones and iPads never do. This says it for them, so every menu
   that opens on a right click opens on a hold there too.
   ============================================================ */
const HOLD_MS = 480, MOVED = 10;
const WRITING = "input, textarea, select, [contenteditable]:not([contenteditable='false'])";

/** iPhones and iPads, whatever browser: an iPad says it's a Mac, but no Mac has a touch screen. */
export const isIos = (n: Pick<Navigator, "userAgent" | "maxTouchPoints"> = navigator): boolean =>
  /iP(hone|ad|od)/.test(n.userAgent) || (/Macintosh/.test(n.userAgent) && n.maxTouchPoints > 1);

export function holdForMenu(doc: Document = document, ios = isIos()): () => void {
  if (!ios) return () => {};
  let timer = 0, x = 0, y = 0, opened = false;
  const stop = () => { window.clearTimeout(timer); timer = 0; };
  const start = (e: TouchEvent) => {
    stop(); opened = false;
    const on = e.target;
    // (in a text box a hold is for choosing words, and two fingers are a pinch)
    if (e.touches.length !== 1 || !(on instanceof Element) || on.closest(WRITING)) return;
    ({ clientX: x, clientY: y } = e.touches[0]);
    timer = window.setTimeout(() => {
      timer = 0;
      opened = !on.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 2 }));
    }, HOLD_MS);
  };
  const move = (e: TouchEvent) => { const t = e.touches[0]; if (!t || Math.hypot(t.clientX - x, t.clientY - y) > MOVED) stop(); };
  // letting go of a hold that opened a menu isn't a tap on what's under it
  const end = (e: TouchEvent) => { stop(); if (opened) { opened = false; if (e.cancelable) e.preventDefault(); } };
  doc.addEventListener("touchstart", start, { capture: true, passive: true });
  doc.addEventListener("touchmove", move, { capture: true, passive: true });
  doc.addEventListener("touchend", end, { capture: true, passive: false });
  doc.addEventListener("touchcancel", stop, true);
  return () => {
    stop();
    doc.removeEventListener("touchstart", start, true); doc.removeEventListener("touchmove", move, true);
    doc.removeEventListener("touchend", end, true); doc.removeEventListener("touchcancel", stop, true);
  };
}
