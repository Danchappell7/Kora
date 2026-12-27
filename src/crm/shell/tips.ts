/* KANBO CRM — tooltips that stay in view. CSS draws them, centred above their button (GlobalTipStyles), so one beside an
   edge, or at the top of a page, would be cut off. As the pointer arrives this looks at the room there is, and the tip
   hangs from the button's side, or below it, instead (data-tip-edge, in shell.css). */
const GAP = 6, MARGIN = 4;

/** Where something beside `el` can be seen: the window, less whatever clips it on the way up. */
function roomAround(el: Element) {
  const room = { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    const s = getComputedStyle(p);
    if (s.overflowX !== "visible" || s.overflowY !== "visible") {
      const b = p.getBoundingClientRect();
      room.left = Math.max(room.left, b.left); room.top = Math.max(room.top, b.top);
      room.right = Math.min(room.right, b.right); room.bottom = Math.min(room.bottom, b.bottom);
    }
    if (s.position === "fixed") break;        // nothing above it clips it
  }
  return room;
}

export function placeTip(el: HTMLElement): void {
  if (!el.dataset.tip || !el.offsetWidth) return;
  const tip = getComputedStyle(el, "::after");
  if (tip.display === "none") return;          // touch screens have none
  const b = el.getBoundingClientRect(), zoom = b.width / el.offsetWidth || 1, px = (v: string) => parseFloat(v) || 0;
  const w = (px(tip.width) + px(tip.paddingLeft) + px(tip.paddingRight)) * zoom, h = (px(tip.height) + px(tip.paddingTop) + px(tip.paddingBottom)) * zoom;
  const room = roomAround(el), middle = b.left + b.width / 2, edges: string[] = [];
  if (middle + w / 2 > room.right - MARGIN) edges.push("right");
  else if (middle - w / 2 < room.left + MARGIN) edges.push("left");
  if (el.dataset.tipPos !== "bottom" && b.top - GAP - h < room.top && b.bottom + GAP + h <= room.bottom) edges.push("below");
  if (edges.length) el.dataset.tipEdge = edges.join(" "); else delete el.dataset.tipEdge;
}

/** For everything in the CRM, dialogs and menus too. Returns the way to stop. */
export function keepTipsInView(): () => void {
  let last: Element | null = null;
  const on = (e: Event) => {
    const el = e.target instanceof Element ? e.target.closest<HTMLElement>("[data-tip]") : null;
    if (el && el !== last) placeTip(el);
    last = el;
  };
  document.addEventListener("pointerover", on, { passive: true });
  return () => document.removeEventListener("pointerover", on);
}
