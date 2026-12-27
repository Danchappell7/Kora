/* The page is about to be left: by Back or Forward, or because the tab is closing. Whoever has something open on it hears of it here first,
   while it's still on the screen.

   A listener of one's own is too late. Between one listener and the next, Chrome lets React draw what the last one changed, and the first
   to hear of a new address is the product's front door (Root.tsx), then the router: by the third, the page is gone and its fields with it.
   (Tests don't show it: an event sent by a script draws nothing until all have heard.) So this has to be added before any screen is drawn,
   which is why Root loads it, and after pageGoing's, so that what's saved as the tab closes is sent in the way that outlives it. */
import "./pageGoing";

let tell: () => void = () => {};
/** The CRM's code, once it's here. */
export function beforeLeaving(fn: () => void): void { tell = fn; }

if (typeof window !== "undefined") {
  window.addEventListener("popstate", () => tell());
  window.addEventListener("pagehide", () => tell());
}
