/* Clicking away from what you typed saves it. When it doesn't suit the attribute there's nothing to save, and that has to be said rather than let the words vanish. */
import { useEffect, useRef, type MutableRefObject } from "react";

export const unreadText = (text: string, title: string): string => `“${text.length > 40 ? `${text.slice(0, 39)}…` : text}” isn't something ${title} can hold, so it stays as it was.`;

/** `ended` is false while an editor is open, and turns true once it has said save or cancel. `left` gets text that did neither. */
export function useUnread(open: boolean, ended: MutableRefObject<boolean>, left: (text: string) => void): void {
  const say = useRef(left); say.current = left;
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => {
      const at = document.activeElement as HTMLInputElement | null, to = e.target as Element | null, box = document.querySelector("[data-kct-editor]");
      if (e.button || ended.current || !box || to?.closest?.("[data-kct-editor],[data-kpop]")) return;
      const typed = (at && box.contains(at) ? at : box.querySelector<HTMLInputElement>("input,textarea"))?.value?.trim() ?? "";
      if (at && box.contains(at)) at.blur();
      if (!ended.current && typed) { ended.current = true; say.current(typed); }
    };
    document.addEventListener("pointerdown", down, true);
    return () => document.removeEventListener("pointerdown", down, true);
  }, [open, ended]);
}
