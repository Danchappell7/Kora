/* What's open over the page, newest last: every dialog, menu and sheet says so here. On a phone the CRM turns each into a step
   of the browser's history, so Back closes it (crm/backSteps.ts). In the rest of Kanbo nobody is listening, and nothing happens. */
import { useLayoutEffect, useRef } from "react";

export const open: { close(): void }[] = [];
let changed: () => void = () => {};
/** The CRM's code, once it's here: told when something opens or closes. */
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
