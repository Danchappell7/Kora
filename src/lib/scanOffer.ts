/* ============================================================
   KANBO — "Scan a card" on the phone app's icon (a long press on it).
   It leads into the CRM, which not every team has, so the phone offers it
   only once this page has said that a CRM is open to whoever is in. The
   phone itself remembers that while Kanbo is closed (KanboPlugin.swift,
   MainActivity.java); signing out, here or elsewhere, takes it away.
   ============================================================ */
import { isNative, phone } from "./native";
import { isLeaving } from "./phoneNotices";

/** What the phone was told last, by this page. The first answer after a start is always said: the phone may have been left with an older one. */
let told: boolean | null = null;

/** Is there a CRM here for this person? Told to the phone when that has changed. An app too old to know of this keeps the list it came with. */
export function offerScan(open: boolean): void {
  if (!isNative() || open === told || (open && isLeaving())) return;   // (an answer that comes while they're signing out was for who has just gone)
  told = open;
  phone("Kanbo", "scan", { open }).catch(() => { told = null; });
}

export function __resetScanOfferForTests(): void { told = null; }
