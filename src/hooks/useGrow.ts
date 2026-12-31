/* A textarea as tall as its words. Measured when the words change, and again when its width does or a font arrives: a
   phone turned, a panel docked, and above all the first moments of a page, when it can be laid out before its styles
   are there. (An iPhone without a signal: a task's title measured then was drawn cut in half, and stayed that way.) */
import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

/** `most`: no taller than this, and then it scrolls. */
export function useGrow(ref: RefObject<HTMLTextAreaElement>, words: string, most = Infinity): void {
  const fit = (el: HTMLTextAreaElement) => {
    if (!el.clientWidth) return;            // not on the page
    el.style.height = "auto";
    const full = el.scrollHeight;
    if (!full) return;
    el.style.height = `${Math.min(full, most)}px`;
    if (most !== Infinity) el.style.overflowY = full > most ? "auto" : "hidden";
  };
  useLayoutEffect(() => { if (ref.current) fit(ref.current); }, [words]);         // eslint-disable-line react-hooks/exhaustive-deps

  // whichever field is there now (read-only pages have none, and it can come back)
  const watched = useRef<{ el: HTMLTextAreaElement; stop(): void } | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (watched.current?.el === el) return;
    watched.current?.stop(); watched.current = null;
    if (!el || typeof ResizeObserver === "undefined") return;
    let width = 0, frame = 0;
    // (in the next frame: a size changed while sizes are being told is an error in the browser's log)
    const again = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => fit(el)); };
    const ro = new ResizeObserver(() => { if (el.clientWidth !== width) { width = el.clientWidth; again(); } });
    ro.observe(el);
    const fonts = (document as Document & { fonts?: FontFaceSet }).fonts;
    fonts?.addEventListener?.("loadingdone", again);
    watched.current = { el, stop: () => { cancelAnimationFrame(frame); ro.disconnect(); fonts?.removeEventListener?.("loadingdone", again); } };
  });
  useEffect(() => () => { watched.current?.stop(); watched.current = null; }, []);
}
