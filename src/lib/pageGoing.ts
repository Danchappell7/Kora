/* Is the page closing? What's asked for from then on has to go at once, and in the one way that outlives the page: there's no waiting for one
   answer before the next question. (A page brought back by the browser's Back button carries on as before.)

   Chrome calls the window's own listeners in the order they were added, "capture" or not. So this has to be added before anything that
   finishes its work as the page goes: the toasts load it (components/Toast.tsx), which is before any screen is drawn. */
let going = false;
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => { going = true; }, true);
  window.addEventListener("pageshow", () => { going = false; }, true);
}
export const pageGoing = (): boolean => going;

/** Kanbo itself goes to another site in this tab, and comes back from there (to allow a calendar or a mailbox). What the tab keeps is there then: whoever
 *  keeps what isn't saved in it (sessionStorage) needn't have the browser ask first. */
let back = false;
export function goingAndBack(): void { back = true; setTimeout(() => { back = false; }, 3000); }
export const comesBack = (): boolean => back;
