/** Used with a finger: giving a field the focus opens the phone's keyboard over half the page, so that's only for a window that's about typing. */
export const byTouch = (): boolean => typeof window !== "undefined" && !!window.matchMedia?.("(pointer: coarse)")?.matches;
