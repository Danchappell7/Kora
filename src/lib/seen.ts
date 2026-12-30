/* How far down the window can be seen. That's its own height, but for the keyboard on a phone or a tablet, which lies over the
   page without the page hearing of it. While the CRM is open it says how far that leaves (crm/shell/onScreenKeyboard.ts), and
   menus keep above it. In the rest of Kanbo nobody does, and this is the window's own height. */
import { isNative } from "./native";

let upTo = Infinity;
export function setSeenBottom(y: number | null): void { upTo = y ?? Infinity; }
export const seenBottom = (): number => Math.min(upTo, window.innerHeight);
/** …and how far down it starts: in the iPhone and Android app the clock lies over the top of the page, which makes room for it (styles/native.css). */
export const seenTop = (): number => (isNative() ? parseFloat(getComputedStyle(document.body).paddingTop) || 0 : 0);
