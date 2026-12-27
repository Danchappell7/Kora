/* KANBO CRM — files on an email: what may go, how much, and opening the ones that came. */
import type { MailFile } from "../../../../supabase/functions/_shared/crm/types";
import type { CrmBackend, ThreadMessage } from "../../data/backend";
import { formatSize } from "../../../lib/mail/mailFrame";

const MB = 1024 * 1024;
export const FILES_MAX = 20;
/** all of one email's files together */
export const filesLimit = (each: boolean): number => (each ? 5 : 20) * MB;
const REFUSED = /\.(exe|bat|cmd|js|vbs|scr|msi|jar)$/i;
/** the server clears files nobody sent after a week */
export const FILES_KEEP_MS = 6.5 * 86_400_000;

export const totalSize = (fs: { size: number }[]): number => fs.reduce((n, f) => n + f.size, 0);
/** Why this one can't go, or null. `with`: what's on the email already. */
export function refuseFile(f: { name: string; size: number }, already: { size: number }[], each = false): string | null {
  const limit = filesLimit(each);
  if (REFUSED.test(f.name.trim())) return `${f.name} is a kind of file mailboxes turn away. Share a link to it instead.`;
  if (!f.size) return `${f.name} is empty.`;
  if (already.length >= FILES_MAX) return `An email can carry up to ${FILES_MAX} files.`;
  if (f.size > limit) return `${f.name} is ${formatSize(f.size)}. An email${each ? " to several people" : ""} can carry ${formatSize(limit).replace(".0", "")} in all. Share a link to it instead.`;
  if (totalSize(already) + f.size > limit) return `${f.name} would take this over ${formatSize(limit).replace(".0", "")}, the most an email${each ? " to several people" : ""} can carry.`;
  return null;
}

const SHOWS = /^(image\/(png|jpe?g|gif|webp)|application\/pdf|text\/plain)$/i;
export const opensHere = (mime: string): boolean => SHOWS.test(mime.split(";")[0].trim());
type Received = ThreadMessage["attachments"][number];
/** Opens a file that came with an email in a new tab when a browser can show it, else downloads it. */
export async function openReceived(b: CrmBackend, q: { interactionId: string; messageId: string }, a: Received): Promise<void> {
  const show = opensHere(a.mime);
  const tab = show ? window.open("", "_blank") : null; // opened on the click itself: a browser blocks one that comes later
  try {
    const url = await b.attachmentUrl({ ...q, attachmentId: a.id });
    if (tab && !tab.closed) { tab.opener = null; tab.location.href = url; }
    else {
      const link = document.createElement("a");
      link.href = url; link.download = a.name; link.rel = "noopener";
      document.body.appendChild(link); link.click(); link.remove();
    }
    if (url.startsWith("blob:")) window.setTimeout(() => URL.revokeObjectURL(url), 120_000);
  } catch (e) { tab?.close(); throw e; }
}
/** A received file put onto a new email. */
export async function copyReceived(b: CrmBackend, q: { interactionId: string; messageId: string }, a: Received): Promise<MailFile> {
  const url = await b.attachmentUrl({ ...q, attachmentId: a.id });
  try {
    const blob = await (await fetch(url)).blob();
    return await b.uploadAttachment(new File([blob], a.name, { type: a.mime || blob.type }));
  } finally { if (url.startsWith("blob:")) URL.revokeObjectURL(url); }
}
