/** Whether Kanbo has only just been opened and nobody has touched it yet: what's asked "as it opens" may still be asked when a slow
 *  start is over, but not once they've begun with something. */
const SOON_MS = 12_000;
let begun = false;
const begin = () => { begun = true; };
if (typeof window !== "undefined") for (const hand of ["pointerdown", "keydown"] as const) window.addEventListener(hand, begin, true);

/** (`performance.now()` counts from when this page began: a page that was put away for an hour and comes back hasn't just been opened.) */
export const justOpened = (): boolean => !begun && performance.now() < SOON_MS;
