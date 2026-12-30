/* ============================================================
   KANBO CRM — Campaigns: what makes room for itself waits for a press.
   A box is left by pressing a button further down. When leaving it says why
   an address isn't one, or clears away what's done, everything under it
   moves between the press and letting go, and the button never hears of it.
   ============================================================ */
let down = false, waiting: ((later: boolean) => void)[] = [];
if (typeof document !== "undefined") {
  // (a finger's press comes as a mouse's, all in one as it's lifted)
  document.addEventListener("mousedown", () => { down = true; }, true);
  // (its click comes in the same breath as letting go, so just after that)
  const up = () => { if (!down) return; down = false; setTimeout(() => { const all = waiting; waiting = []; for (const f of all) f(true); }); };
  for (const e of ["mouseup", "dragend", "keydown"]) document.addEventListener(e, up, true);
  window.addEventListener("blur", up);
}
/** Now, or (`later`) once what's being pressed has been let go of, and has heard of it. */
export function afterPress(f: (later: boolean) => void): void { if (down) waiting.push(f); else f(false); }
