/* ============================================================
   KANBO CRM — is this a picture an email can carry? Asked before one
   is stored, by the demo and the real thing alike. What a file calls
   itself isn't believed: a phone's photo renamed .jpg would arrive as a
   broken square for everybody it's sent to, so its first bytes say.
   And its name, which comes from what's in it. The demo's pictures,
   which have nowhere to go, are kept here too.
   ============================================================ */
import { CrmError, newUuid } from "./backend";

export interface PictureKind { ext: "png" | "jpg" | "gif"; mime: "image/png" | "image/jpeg" | "image/gif" }
export const PICTURE_MAX = 5 * 1024 * 1024;
const starts = (b: Uint8Array, ...want: number[]) => want.every((x, i) => b[i] === x);
const read = <T,>(file: Blob, as: "readAsArrayBuffer" | "readAsDataURL") => new Promise<T>((ok, bad) => {
  const r = new FileReader();
  r.onload = () => ok(r.result as T);
  r.onerror = () => bad(new CrmError("UNKNOWN", "That picture couldn’t be read. Try choosing it again."));
  r[as](file);
});

export async function pictureKind(file: Blob): Promise<PictureKind> {
  if (file.size > PICTURE_MAX) throw new CrmError("CRM_LIMIT", "That picture is over 5 MB. Make it smaller, or save it as a JPEG, and try again.");
  const b = new Uint8Array(await read<ArrayBuffer>(file.slice(0, 12), "readAsArrayBuffer"));
  if (starts(b, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return { ext: "png", mime: "image/png" };
  if (starts(b, 0xff, 0xd8, 0xff)) return { ext: "jpg", mime: "image/jpeg" };
  if (starts(b, 0x47, 0x49, 0x46, 0x38)) return { ext: "gif", mime: "image/gif" };
  throw new CrmError("CRM_INVALID", "Use a PNG, JPEG or GIF picture. Some mail apps can’t show any other kind.");
}
/** Its name in an address: made from what's in it (SHA-256, the first half), written like a uuid, so the same picture is the same address each time it's brought in. */
export async function pictureName(file: Blob): Promise<string> {
  if (!globalThis.crypto?.subtle) return newUuid();                    // (a page that isn't https can't reckon one)
  const sum = new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(await read<ArrayBuffer>(file, "readAsArrayBuffer"))));
  return [...sum.subarray(0, 16)].map((x, i) => `${[4, 6, 8, 10].includes(i) ? "-" : ""}${x.toString(16).padStart(2, "0")}`).join("");
}

/* ---------- the demo has nowhere to put one ---------- */
const kept = new Map<string, string>();
/** The picture itself as its address, which is what a block gets. An email's code would be far too long with it in, so there a short one stands in for it (`shown` puts the picture back). */
export async function keepPicture(file: Blob, forCode?: boolean): Promise<string> {
  const { ext, mime } = await pictureKind(file), itself = (await read<string>(file, "readAsDataURL")).replace(/^data:[^;,]*/, `data:${mime}`);
  if (!forCode) return itself;
  const address = `https://pictures.kanbo.example/${await pictureName(file)}.${ext}`;
  kept.set(address, itself);
  return address;
}
/** An email's code, or one picture's address, as it can be looked at: the demo's pictures where their stand-ins are. Changes nothing anywhere else. */
export const shown = (html: string): string => (kept.size ? html.replace(/https:\/\/pictures\.kanbo\.example\/[0-9a-f-]{36}\.(?:png|jpg|gif)/g, (address) => kept.get(address) ?? address) : html);
