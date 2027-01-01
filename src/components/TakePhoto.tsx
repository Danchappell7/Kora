/* ============================================================
   KANBO — "Take a photo", in the Android app. [app/]
   An iPhone's file picker offers the camera by itself. Android's, in
   an app, only picks: there an input that asks for the camera opens it
   at once, so taking one is a button of its own. Nowhere else is there
   anything to see (`take` is undefined).
   ============================================================ */
import { useRef, type ReactNode } from "react";
import { platform } from "../lib/native";

/** The longest side a photo keeps. */
const MOST = 2560;

/** Drawn again: upright, no bigger than it's any use, and without the place it was taken, which a camera may write into it.
 *  The name a camera gives (JPEG_20270101_185012_88.jpg) says nothing to anybody, so it gets the day and the time. */
export async function tidyPhoto(f: File, now = new Date()): Promise<File> {
  const name = `Photo ${now.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}, ${now.toTimeString().slice(0, 5).replace(":", ".")}.jpg`;
  try {
    const picture = await createImageBitmap(f, { imageOrientation: "from-image" }), less = Math.min(1, MOST / Math.max(picture.width, picture.height));
    const canvas = Object.assign(document.createElement("canvas"), { width: Math.round(picture.width * less), height: Math.round(picture.height * less) });
    canvas.getContext("2d")!.drawImage(picture, 0, 0, canvas.width, canvas.height); picture.close();
    const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", 0.85));
    if (blob) return new File([blob], name, { type: "image/jpeg" });
  } catch { /* too big for this phone to draw: as it is */ }
  return new File([f], name, { type: f.type || "image/jpeg" });
}

/** `take` opens the camera; `input` has to be on the page. `self`: the camera at the front first. */
export function useTakePhoto(onPhoto: (files: File[]) => void, self = false): { take: (() => void) | undefined; input: ReactNode } {
  const ref = useRef<HTMLInputElement>(null);
  if (platform() !== "android") return { take: undefined, input: null };
  return {
    take: () => ref.current?.click(),
    input: <input ref={ref} type="file" accept="image/*" capture={self ? "user" : "environment"} hidden aria-label="Take a photo" onChange={(e) => {
      const f = e.target.files?.[0]; e.target.value = ""; if (f) void tidyPhoto(f).then((p) => onPhoto([p]));
    }} />,
  };
}
