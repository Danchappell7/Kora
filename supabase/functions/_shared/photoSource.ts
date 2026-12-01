// ============================================================
// Copying someone's own photo into Kanbo: only from Google's and LinkedIn's
// photo hosts, over https, and only bytes that really are an image.
// ============================================================

/** Google account photos and LinkedIn member photos, nothing else. */
export function photoHostAllowed(raw: unknown): boolean {
  if (typeof raw !== "string" || raw.length > 2048) return false;
  let u: URL;
  try { u = new URL(raw); } catch { return false; }
  if (u.protocol !== "https:" || u.username || u.password || u.port) return false;
  // the photo hosts themselves, not every *.googleusercontent.com (some serve anyone's content)
  return /^lh[3-6]\.googleusercontent\.com$/.test(u.hostname.toLowerCase()) || u.hostname.toLowerCase() === "media.licdn.com";
}

/** Google's photo links carry their size (=s96-c): ask for a sharper one. */
export function sizedGooglePhoto(url: string): string {
  return /=s\d+(-c)?$/.test(url) ? url.replace(/=s\d+(-c)?$/, "=s400-c") : url;
}

/** What the bytes are (by their first bytes, not by what the server says). */
export function imageKind(b: Uint8Array): { type: string; ext: string } | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { type: "image/jpeg", ext: "jpg" };
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return { type: "image/png", ext: "png" };
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return { type: "image/webp", ext: "webp" };
  if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return { type: "image/gif", ext: "gif" };
  return null;
}
