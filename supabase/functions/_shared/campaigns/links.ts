/* ============================================================
   KANBO CRM — Campaigns: the links in emails. One token for each person
   and campaign, signed with the database's own link_key; it names
   nobody. Imports nothing but the constant-time compare: the public
   door loads this on every cold start.
   An email can't be called back: a token made today has to be read for
   years, so what's signed and how it's written never change.
   "<campaign>-<contact>-<24 characters>": both numbers in base 36, then the
   first 18 bytes of HMAC-SHA256(link_key, "<campaign>.<contact>"), those two
   in decimal, as base64url.
   ============================================================ */
import { constantTimeEqual } from "../slackAppVerify.ts";

const enc = new TextEncoder(), keys = new Map<string, Promise<CryptoKey>>();
/** the largest number Postgres has for a campaign (integer); a contact's (bigint) stops where JavaScript can still count */
const MOST = 2_147_483_647;
const isCampaign = (n: number): boolean => Number.isInteger(n) && n >= 0 && n <= MOST;
const isContact = (n: number): boolean => Number.isSafeInteger(n) && n >= 0;

async function signature(key: string, campaign: number, contact: number): Promise<string> {
  let k = keys.get(key);
  if (!k) {
    k = crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    keys.set(key, k);
    k.catch(() => keys.delete(key));
  }
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", await k, enc.encode(`${campaign}.${contact}`)));
  return btoa(String.fromCharCode(...mac.slice(0, 18))).replace(/\+/g, "-").replace(/\//g, "_");
}

/** campaign 0: a person's preferences link · contact 0: a test email's */
export async function linkToken(key: string, campaign: number, contact: number): Promise<string> {
  // better no email than one whose unsubscribe link can never work
  if (!key) throw new Error("There’s no key to sign links with.");
  if (!isCampaign(campaign) || !isContact(contact)) throw new RangeError(`No link can be made for campaign ${campaign}, contact ${contact}.`);
  return `${campaign.toString(36)}-${contact.toString(36)}-${await signature(key, campaign, contact)}`;
}
/** null when it isn't one of ours. One in 32 ends in "-" or "_", which a mail app that finds links in plain words can take for the end of the sentence: it's read without it too, because this link has to work. */
export async function readLinkToken(key: string, token: string): Promise<{ campaign: number; contact: number } | null> {
  if (!key) throw new Error("There’s no key to read links with.");       // (not null: that would call every link ever sent a bad one)
  const m = /^([0-9a-z]{1,6})-([0-9a-z]{1,11})-([A-Za-z0-9_-]{23,24})$/.exec(token);
  if (!m) return null;
  const campaign = parseInt(m[1], 36), contact = parseInt(m[2], 36);
  if (!isCampaign(campaign) || !isContact(contact) || campaign.toString(36) !== m[1] || contact.toString(36) !== m[2]) return null;
  const whole = await signature(key, campaign, contact);
  return constantTimeEqual(m[3].length === 23 ? whole.replace(/[-_]$/, "") : whole, m[3]) ? { campaign, contact } : null;
}

/** "https://links.example/e/u/<token>": the link in every email, and what a mail app's one click is sent to */
export const unsubscribeUrl = (host: string, token: string): string => `https://${host}/e/u/${token}`;
/** the picture that counts an open */
export const openUrl = (host: string, token: string): string => `https://${host}/e/o/${token}.gif`;
/** link number n of the campaign, from 1 */
export const clickUrl = (host: string, token: string, n: number): string => `https://${host}/e/c/${token}/${n}`;
/** the page where they choose */
export const choicesUrl = (appUrl: string, token: string): string => `${appUrl}/unsubscribe?m=${token}`;
