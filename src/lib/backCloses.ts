/* What's open over the page, newest last: every dialog, menu and sheet says so here. On a phone, in the CRM and in the app, each is
   a step of the browser's history, so Back closes it (backSteps.ts). Anywhere else that's off, and nothing happens. */
import { useLayoutEffect, useRef } from "react";

export const open: { close(): void }[] = [];
let changed: () => void = () => {};
/** For backSteps.ts: told when something opens or closes. */
export function onOpenChange(tell: () => void): void { changed = tell; }

/** While `isOpen`, Back closes this rather than leaving the page. `close` is what its own Close button does. */
export function useBackCloses(isOpen: boolean, close: () => void): void {
  const latest = useRef(close);
  latest.current = close;
  useLayoutEffect(() => {
    if (!isOpen) return;
    const mine = { close: () => latest.current() };
    open.push(mine); changed();
    return () => { open.splice(open.indexOf(mine), 1); changed(); };
  }, [isOpen]);
}
