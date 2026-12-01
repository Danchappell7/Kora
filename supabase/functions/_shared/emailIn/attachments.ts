// ============================================================
// KANBO — which of an email's files are copied onto the task. Pure. [C2][C5][C6]
// ============================================================
import type { Trust } from "./trust.ts";

export const MAX_FILES = 10;
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_EMAIL_BYTES = 25 * 1024 * 1024;
export const CONVERSATION_DAILY_BYTES = 50 * 1024 * 1024;
export const LOGO_BYTES = 50 * 1024;

export type SkipReason = "too_big" | "too_many" | "blocked" | "logo" | "failed" | "unconfirmed" | "budget";
export interface InAttachment { id?: string; filename?: string | null; size?: number | null; content_disposition?: string | null; content_id?: string | null; download_url?: string | null }
export interface Kept { id: string | null; name: string; safeName: string; size: number; contentType: string; url: string | null }
export interface Skipped { name: string; size: number; reason: SkipReason }

const BLOCKED = new Set(("exe bat cmd com scr js jse vbs vbe wsf wsh msi msix appx appxbundle jar ps1 psm1 sh app dmg iso img vhd vhdx " +
  "html htm xhtml svg hta lnk url scf docm xlsm pptm xlam xll one zip rar 7z cab cpl chm reg iqy slk").split(" "));

/** Blocked when the last extension or any earlier dot-segment is on the list. */
export function isBlocked(name: string): boolean {
  const parts = String(name ?? "").toLowerCase().split(".").slice(1);
  return parts.some((p) => BLOCKED.has(p.trim()));
}

/** As the app names uploads: [^\w.-] → _, at most 120, no leading dots. */
export function safeFileName(name: string): string {
  const s = String(name ?? "").replace(/[^\w.\-]+/g, "_").replace(/^\.+/, "").slice(0, 120);
  return s || "file";
}

const TYPES: Record<string, string> = {
  pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
  txt: "text/plain", csv: "text/csv", ics: "text/calendar", eml: "message/rfc822",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};
/** The content type we store and serve: from our own list, never the sender's. */
export function contentTypeFor(name: string): string {
  const ext = String(name ?? "").toLowerCase().split(".").pop() ?? "";
  return TYPES[ext] ?? "application/octet-stream";
}

export function pickAttachments(list: readonly InAttachment[], opts: { trust: Trust; budgetLeft: number; skipAll?: SkipReason | null }): { keep: Kept[]; skipped: Skipped[] } {
  const keep: Kept[] = [];
  const skipped: Skipped[] = [];
  let total = 0;
  let budget = Math.max(0, opts.budgetLeft);
  for (const a of list ?? []) {
    const name = String(a.filename ?? "file").slice(0, 200);
    const size = Math.max(0, Number(a.size) || 0);
    const skip = (reason: SkipReason) => skipped.push({ name, size, reason });
    if (opts.skipAll) { skip(opts.skipAll); continue; }
    if (opts.trust !== "confirmed") { skip("unconfirmed"); continue; }
    if (String(a.content_disposition ?? "").toLowerCase() === "inline" && size < LOGO_BYTES) { skip("logo"); continue; }
    if (isBlocked(name)) { skip("blocked"); continue; }
    if (size > MAX_FILE_BYTES) { skip("too_big"); continue; }
    if (keep.length >= MAX_FILES) { skip("too_many"); continue; }
    if (total + size > MAX_EMAIL_BYTES) { skip("too_big"); continue; }
    if (size > budget) { skip("budget"); continue; }
    total += size;
    budget -= size;
    keep.push({ id: a.id ?? null, name, safeName: safeFileName(name), size, contentType: contentTypeFor(name), url: a.download_url ?? null });
  }
  return { keep, skipped };
}
