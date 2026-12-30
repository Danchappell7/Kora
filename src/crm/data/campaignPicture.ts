/* ============================================================
   KANBO CRM — is this a picture an email can carry? Asked before one
   is stored, by the demo and the real thing alike. What a file calls
   itself isn't believed: a phone's photo renamed .jpg would arrive as a
   broken square for everybody it's sent to, so its first bytes say.
   ============================================================ */
import { CrmError } from "./backend";

export interface PictureKind { ext: "png" | "jpg" | "gif"; mime: "image/png" | "image/jpeg" | "image/gif" }
export const PICTURE_MAX = 5 * 1024 * 1024;
const starts = (b: Uint8Array, ...want: number[]) => want.every((x, i) => b[i] === x);

export async function pictureKind(file: Blob): Promise<PictureKind> {
  if (file.size > PICTURE_MAX) throw new CrmError("CRM_LIMIT", "That picture is over 5 MB. Make it smaller, or save it as a JPEG, and try again.");
  const b = await new Promise<Uint8Array>((ok, bad) => {
    const r = new FileReader();
    r.onload = () => ok(new Uint8Array(r.result as ArrayBuffer));
    r.onerror = () => bad(new CrmError("UNKNOWN", "That picture couldn’t be read. Try choosing it again."));
    r.readAsArrayBuffer(file.slice(0, 12));
  });
  if (starts(b, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return { ext: "png", mime: "image/png" };
  if (starts(b, 0xff, 0xd8, 0xff)) return { ext: "jpg", mime: "image/jpeg" };
  if (starts(b, 0x47, 0x49, 0x46, 0x38)) return { ext: "gif", mime: "image/gif" };
  throw new CrmError("CRM_INVALID", "Use a PNG, JPEG or GIF picture. Some mail apps can’t show any other kind.");
}
