/* ============================================================
   KANBO CRM — Campaigns: files dragged over the page and let go of on it.
   In the email itself a picture goes to a place (Designer.tsx). Everywhere
   else on the page only a whole design is taken, with a frame round all of
   it to say so.
   ============================================================ */
import { useState, type DragEvent } from "react";
import { isMailFile } from "./mailFile";
import { isPicture } from "./PictureField";

/** A ZIP, a folder, or a page of code: it comes in whole, not picture by picture. (Asked in the drop itself: afterwards nobody can tell) */
export const isWhole = (f: File): boolean => isMailFile(f) && !isPicture(f);
export const holdsWhole = (dt: DataTransfer): boolean => Array.from(dt.items ?? []).some((i) => i.webkitGetAsEntry?.()?.isDirectory) || Array.from(dt.files).some(isWhole);
export const hasFiles = (e: DragEvent): boolean => Array.from(e.dataTransfer?.types ?? []).includes("Files");
/** What's over it, as far as the browser says before it's let go. */
export const kindsOver = (e: DragEvent): string[] => Array.from(e.dataTransfer.items ?? []).filter((i) => i.kind === "file").map((i) => i.type), pictureKind = (t: string): boolean => t.startsWith("image/");

/** `take`: what was let go of here, when nothing inside has taken it. A picture has no place here, and the browser mustn't open it over the page either. */
export function useLetGo(take: (e: DragEvent<HTMLElement>) => void, readOnly?: boolean) {
  const [over, setOver] = useState(false);
  const seen = (e: DragEvent<HTMLElement>) => {
    if (e.defaultPrevented || !hasFiles(e)) return;
    e.preventDefault();
    if (e.type === "drop") { if (!readOnly) take(e); return; }
    const kinds = kindsOver(e), pictures = kinds.every(pictureKind);
    e.dataTransfer.dropEffect = readOnly || (pictures && kinds.length) ? "none" : "copy"; setOver(!readOnly && !pictures);
  };
  // (what takes it inside may keep the news of it to itself)
  return { over, on: { onDragOver: seen, onDrop: seen, onDropCapture: () => setOver(false), onDragLeave: (e: DragEvent<HTMLElement>) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false); } } };
}
