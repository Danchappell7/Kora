/* ============================================================
   KANBO CRM: the keyboard on a phone or a tablet. It lies over the page:
   nothing changes size, and whatever keeps to the bottom edge (Send, Add
   deal, the end of a list) is under it. The browser does say which part can
   still be seen, so while the keyboard is up that part is written on the
   page, and shell.css keeps what's open over it (windows, an email being
   written, ⌘K, the panels) inside. Menus ask lib/seen.ts.
   ============================================================ */
import { setSeenBottom } from "../../lib/seen";

/** Less than this is a scroll bar. (The strip of shortcuts above a real keyboard is 55.) */
const LEAST = 48;
const VARS = ["--kcs-seen-top", "--kcs-seen-h", "--kcs-under"];

/** Follows it until what this returns is called. */
export function followKeyboard(): () => void {
  const view = window.visualViewport, page = document.documentElement;
  if (!view) return () => {};
  let top = 0, tall = 0, frame = 0, still = 0; // (tall: nought while there's no keyboard)
  /** Menus and the like look for their place again when the window changes size. */
  const tell = () => window.dispatchEvent(new Event("resize"));
  const down = () => {
    window.clearTimeout(still);
    if (!tall) return;
    tall = 0; setSeenBottom(null);
    delete page.dataset.kcsKeys;
    VARS.forEach((v) => page.style.removeProperty(v));
    tell();
  };
  const look = () => {
    frame = 0;
    // zoomed in, less can be seen too: that's no keyboard
    if (Math.abs(view.scale - 1) > 0.01 || window.innerHeight - view.height < LEAST) { down(); return; }
    const t = Math.max(0, Math.round(view.offsetTop)), h = Math.round(view.height), first = !tall, sized = h !== tall;
    if (!sized && t === top) return;
    top = t; tall = h;
    setSeenBottom(t + h);
    page.dataset.kcsKeys = "";
    [t, h, Math.max(0, window.innerHeight - t - h)].forEach((n, i) => page.style.setProperty(VARS[i], `${n}px`));
    window.clearTimeout(still);
    if (sized) tell(); else still = window.setTimeout(tell, 120); // (moved by a finger: once it stops)
    if (!first) return;
    // the window round it has just got shorter: what's being typed in stays in sight
    const at = document.activeElement as HTMLElement | null;
    if (at?.closest(".ksheet, .kce-win, .kcr-peek, .kcg-ask-panel, .kcg-panel")) at.scrollIntoView({ block: "nearest" });
  };
  const soon = () => { if (!frame) frame = requestAnimationFrame(look); };
  view.addEventListener("resize", soon); view.addEventListener("scroll", soon);
  soon();
  return () => { view.removeEventListener("resize", soon); view.removeEventListener("scroll", soon); cancelAnimationFrame(frame); down(); };
}
