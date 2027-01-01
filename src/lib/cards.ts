/* ============================================================
   KANBO — business cards, and the phone's own contacts, in the phone
   app (its side: app/ios/App/App/Cards.swift, Cards.java). The phone
   takes the picture and reads the words off it; what comes here is only
   those words and their places. The picture is neither kept nor sent.
   Nothing is ever read from the phone's contacts.
   ============================================================ */
import type { CardLine } from "./cardText";
import { isNative, onPhone, phone, platform, saveFile } from "./native";

const ask = (method: string, options?: Record<string, unknown>) => phone("KanboCards", method, options);

/** Nothing has been scanned since this page was loaded. */
let fresh = true;
export function __freshPageForTests(): void { fresh = true; }

/** The phone's own scanner. Null: they closed it. Or why it couldn't: the camera isn't allowed, there was nothing to read, or (Android) Google
 *  hasn't brought this phone its reader yet. */
export function scanCard(): Promise<Read> { fresh = false; return read("scan"); }
type Why = "no_camera" | "not_readable" | "not_ready";
export type Read = CardLine[] | null | Why;
const whyNot = (said: unknown): Why => (["no_camera", "not_ready"] as const).find((w) => String(said).includes(w)) ?? "not_readable";
async function read(method: string, options?: Record<string, unknown>): Promise<Read> {
  try {
    const { lines, why } = await ask(method, options);
    if (!Array.isArray(lines)) return null;
    return lines.length ? (lines as CardLine[]) : whyNot(why);
  } catch (e) { return whyNot((e as { message?: unknown } | null)?.message ?? e); }
}
/** The phone may shut Kanbo behind its scanner, or the page alone. Then the card was read for nobody, and the phone has kept the words (Cards.java): is there one?
 *  Asked once, as the CRM opens, and never after a scan from this same page. */
export async function cardWaits(): Promise<boolean> {
  if (!fresh || !isNative()) return false;
  fresh = false;
  try { return (await ask("left")).there === true; } catch { return false; }
}
/** …that card, as soon as it's read. The phone forgets it with this. */
export const waitingCard = (): Promise<Read> => read("left", { take: true });
/** The picture is taken, and the phone is reading it. */
export const onReading = (f: () => void): (() => void) => onPhone("KanboCards", "reading", f);
/** The phone's settings, at Kanbo's page. */
export const openPhoneSettings = (): void => { ask("settings").catch(() => { /* an older app: they know where it is */ }); };

/* ---------------- "Scan a card", from Kanbo's icon ---------------- */
/** Its address: /crm?scan=1. */
const SCAN = "scan";
/** …when. Somebody who meets a page that says they have no CRM isn't asked for a card an hour later. */
let asked = 0;
const GOOD_FOR = 5 * 60_000, heard = new Set<() => void>();
export function askToScan(): void { asked = Date.now(); heard.forEach((f) => f()); }
export const isScanAddress = (u: URL): boolean => isNative() && u.searchParams.get(SCAN) === "1";
/** The CRM opens at that address: taken off it, and kept until there's a CRM to scan into. */
export function scanFromAddress(): void {
  const u = new URL(window.location.href);
  if (!isScanAddress(u)) return;
  u.searchParams.delete(SCAN);
  window.history.replaceState(window.history.state, "", u.pathname + u.search + u.hash);
  asked = Date.now();
}
/** Calls `go` for each time it's asked for, and for one that came before. */
export function onScanAsked(go: () => void): () => void {
  const look = () => { const at = asked; asked = 0; if (at && Date.now() - at < GOOD_FOR) go(); };
  heard.add(look); look();
  return () => { heard.delete(look); };
}

/* ---------------- the phone's contacts ---------------- */
export interface Contact { name: string; first: string; last: string; company: string; job: string; phones: string[]; emails: string[] }
const safe = (s: string): string => s.replace(/\\/g, "\\\\").replace(/\r?\n/g, "\\n").replace(/[,;]/g, "\\$&");
/** A contact card, as every phone reads one. */
export const contactCard = (c: Contact): string => [
  "BEGIN:VCARD", "VERSION:3.0", `N:${safe(c.last)};${safe(c.first || (c.last ? "" : c.name))};;;`, `FN:${safe(c.name)}`,
  ...(c.company ? [`ORG:${safe(c.company)}`] : []), ...(c.job ? [`TITLE:${safe(c.job)}`] : []),
  ...c.phones.map((n) => `TEL;TYPE=VOICE:${safe(n)}`), ...c.emails.map((e) => `EMAIL;TYPE=INTERNET:${safe(e)}`), "END:VCARD", "",
].join("\r\n");
/** Android's own form for a new contact, filled in. An iPhone's would need to be let into all their contacts, so there it's a contact card in
 *  the phone's sheet, where Contacts is one of the places it can go. */
export async function addToContacts(c: Contact): Promise<void> {
  if (platform() === "android") { try { await ask("contact", { ...c }); return; } catch { /* no contacts on this phone: the card then */ } }
  await saveFile(`${c.name || "Contact"}.vcf`, new Blob([contactCard(c)], { type: "text/vcard" }));
}
