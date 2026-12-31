/* What's open over the page, newest last: every dialog, menu and sheet says so here. On a phone, in the CRM and in the app, each is
   a step of the browser's history, so Back closes it (backSteps.ts). Anywhere else that's off, and nothing happens. */
import { useLayoutEffect, useRef, type RefObject } from "react";

/** `el`: what it is on the screen, where it says so. `menu`: a small one, that nobody has written anything in. */
export const open: { close(): void; el?(): HTMLElement | null; menu?: boolean }[] = [];
let changed: () => void = () => {};
/** For backSteps.ts: told when something opens or closes. */
export function onOpenChange(tell: () => void): void { changed = tell; }

/** While `isOpen`, Back closes this rather than leaving the page. `close` is what its own Close button does. `box`: a panel that can go
 *  with the finger, where one swipes back (edgeSwipe.ts). */
export function useBackCloses(isOpen: boolean, close: () => void, box?: RefObject<HTMLElement | null>, menu?: boolean): void {
  const latest = useRef(close);
  latest.current = close;
  useLayoutEffect(() => {
    if (!isOpen) return;
    const mine = { close: () => latest.current(), el: () => box?.current ?? null, menu };
    open.push(mine); changed();
    return () => { open.splice(open.indexOf(mine), 1); changed(); };
  }, [isOpen, box, menu]);
}

/** Somebody goes somewhere else in one step (a notice, a link from outside): a menu would be left lying over it. */
export function closeMenus(): void { for (const one of open.filter((o) => o.menu)) one.close(); }
