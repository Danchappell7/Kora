/* ============================================================
   KANBO CRM — Campaigns: the words and sums every page shares, so that
   the list, the report and the send dialog never say two things.
   Pure.
   ============================================================ */
import type { Campaign, CampaignRow, CampaignStatus, LeftOut, PausedWhy, Totals } from "./types.ts";

/** 12,400 · "1 person", "12,400 people" */
export function num(n: number): string { return n.toLocaleString("en-GB"); }
export function people(n: number): string { return `${num(n)} ${n === 1 ? "person" : "people"}`; }
/** A share as people read it: "42%", "3.5%", "under 0.1%", "0%", and "–" while there's nothing to divide by. */
export function percent(share: number | null): string {
  if (share === null || !Number.isFinite(share)) return "–";
  const p = share * 100;
  return p <= 0 ? "0%" : p < 0.1 ? "under 0.1%" : p < 9.95 ? `${Number(p.toFixed(1))}%` : `${p > 99.5 && p < 100 ? 99 : Math.round(p)}%`;       // ("100%" only when it's everybody)
}

const STATUS: Record<CampaignStatus, string> = { draft: "Draft", scheduled: "Scheduled", sending: "Sending", paused: "Paused", sent: "Sent", cancelled: "Cancelled" };
export function statusWords(s: CampaignStatus): string { return STATUS[s] ?? "Draft"; }

/** Why it stopped and what to do about it; `needs`: who can carry on ("send": whoever may send, "admin": an owner or admin here, "kanbo": Kanbo's own admin). 0063's mkt_stop holds people to the same. */
export function pausedWords(why: PausedWhy | null, c: Pick<CampaignRow, "totals" | "expected"> & Partial<Pick<Campaign, "letGo">>): { title: string; body: string; needs: "send" | "admin" | "kanbo"; /** the button's words */ go: string } {
  const t = c.totals, sent = t?.sent ?? 0, bad = t ? t.dead + t.refused : 0;
  // it stops once and an admin here may let it go on; the second time is Kanbo's to decide
  const again = (c.letGo ?? 0) > 0, needs = again ? "kanbo" as const : "admin" as const, ask = again ? " It has stopped for this twice, so Kanbo has to let it go on." : "";
  const of = (n: number) => (n > 0 && sent > 0 ? ` So far that’s ${num(n)} of ${num(sent)}, ${percent(n / sent)}.` : "");
  switch (why) {
    case null: case undefined: case "":
      return { title: "Paused", body: "Somebody pressed Pause. Nobody else gets it until you carry on.", needs: "send", go: "Carry on" };
    case "LATE":
      return { title: "It didn’t go out on time", body: "It should have left more than two hours ago and couldn’t, so it’s waiting for you. Is it still worth sending now?", needs: "send", go: "Send it now" };
    case "AUDIENCE":
      return { title: "Who it goes to has changed", body: "An audience, a field or a campaign it depends on isn’t here any more. Take it back to a draft and choose again who gets it.", needs: "send", go: "Try again" };
    case "NOBODY":
      return { title: "There’s nobody to send it to", body: "Everybody it was for has unsubscribed, never agreed or can’t be reached. Take it back to a draft and choose again who gets it.", needs: "send", go: "Try again" };
    case "MORE_PEOPLE":
      return { title: "Far more people than you were told", body: `${c.expected ? `You were told ${people(c.expected)}` : "It has grown since you scheduled it"}${t?.people ? `${c.expected ? " and" : ":"} it’s now ${people(t.people)}` : c.expected ? ", and it’s now a lot more" : ""}. Look at who it’s for before it goes.`,
        needs: "send", go: t?.people ? `Send to ${people(t.people)}` : "Send to all of them" };
    case "MONTHLY_CAP":
      return { title: "This month’s emails are used up", body: `${t?.queued ? `${people(t.queued)} still to go. ` : ""}Ask Kanbo to raise the limit, or carry on when the next month begins.`, needs: "send", go: "Carry on" };
    case "EVENTS_DOWN":
      return { title: "We can’t see what’s bouncing", body: "It stops after the first 1,000 people when nothing comes back about them, because we couldn’t tell if something was wrong. Kanbo has to put this right.", needs: "kanbo", go: "Carry on" };
    case "BOUNCES":
      return { title: "Too many addresses don’t work", body: `More than ${again ? 5 : 2} in 100 came back.${of(bad)} Mail services judge a sender by this, so find out where these people came from before anybody else gets it.${ask}`, needs, go: "Carry on" };
    case "REFUSED":
      return { title: "Mail services are refusing it", body: `They’re turning it away because of how it’s sent, not because of who it’s for.${of(t?.refused ?? 0)} Most often a DNS record has changed: check the sending domain in Settings first.${ask}`, needs, go: "Carry on" };
    case "COMPLAINTS":
      return { title: "Too many people reported it as spam", body: `More than ${again ? 3 : 1} in 1,000 did, of those whose mail service tells us.${t?.complained ? ` So far that’s ${people(t.complained)}.` : ""} Going on can put all your emails in the spam folder. Look at who it’s for, and what they agreed to.${ask}`, needs, go: "Carry on" };
    case "RENDER":
      return { title: "One of the emails couldn’t be put together", body: "Somebody’s details wouldn’t go in. Nobody was sent half an email, and it’s Kanbo’s to put right.", needs: "kanbo", go: "Carry on" };
    case "DOMAIN": case "MAIL_FROM_DOMAIN_NOT_VERIFIED":
      return { title: "The sending domain has stopped working", body: "One of its DNS records has gone or changed. Settings shows which. Put it back, check it there, then carry on.", needs: "admin", go: "Carry on" };
    case "MESSAGE_REJECTED":
      return { title: "The email was turned away", body: "The sending service found something in it that it won’t send. Send yourself a test, and look at its links and pictures.", needs: "admin", go: "Try again" };
    case "TOO_BIG":
      return { title: "The email is too big to send", body: `With everybody’s details in it, it’s more than the sending service takes. ${sent ? "Some people have it already, so stop it for good, then make a draft for the rest and shorten that" : "Take it back to a draft and make it shorter"}.`, needs: "admin", go: "Try again" };
    case "INVALID_PARAMETER": case "FAILED":
      return { title: "The sending service wouldn’t take it", body: "It refused everybody in the lot we handed over, so nobody else was tried. Send yourself a test. If that arrives, try again. If it doesn’t, tell Kanbo.", needs: "admin", go: "Try again" };
    case "TENANT_PAUSED":
      return { title: "The sending service has stopped your emails", body: "Too many of them came back or were reported as spam. Kanbo has been told, and has to settle it with them before anything more can go.", needs: "kanbo", go: "Carry on" };
    case "SETUP": case "NOT_FOUND": case "CONFIGURATION_SET_NOT_FOUND": case "TEMPLATE_NOT_FOUND": case "INVALID_SENDING_POOL_NAME":
      return { title: "Something’s missing at our end", body: "Part of Kanbo’s own set-up for sending isn’t there. Kanbo has been told, and there’s nothing for you to do. It can carry on once that’s put right.", needs: "kanbo", go: "Carry on" };
    default:
      return { title: "It stopped by itself", body: `Something went wrong while it was going out (${why}). Nobody else gets it until somebody has looked.`, needs: "admin", go: "Carry on" };
  }
}

/** A whole line, its number in it: "1,204 people have unsubscribed". */
export function leftOutWords(why: LeftOut | "too_late" | "gone", n: number): string {
  const one = n === 1, has = one ? "has" : "have";
  switch (why) {
    case "unsubscribed": return `${people(n)} ${has} unsubscribed`;
    case "never_agreed": return `${people(n)} ${has} never agreed to hear from this brand`;
    case "bounced": return `${people(n)} can’t be reached: their address doesn’t work`;
    case "complained": return `${people(n)} reported an earlier email as spam`;
    case "blocked": return `${people(n)} ${one ? "is" : "are"} never to be emailed`;
    case "moved": return one ? "1 old address, of somebody who’s changed theirs" : `${num(n)} old addresses, of people who’ve changed theirs`;
    case "too_late": return `${people(n)} ${one ? "wasn’t" : "weren’t"} reached before it had to stop`;
    case "gone": return `${people(n)} ${has} been deleted since`;
    default: return `${people(n)} ${one ? "was" : "were"} left out`;
  }
}

/** `delivered` is how many people it reached: sent, less every bounce (each one means the mail service gave up on it). The rest are shares of 0 to 1, null while
 *  there's nothing to divide by: opens, clicks, unsubscribes and spam reports are out of delivered; bounces out of sent, without those held back (they never left). */
export function rates(t: Totals): { delivered: number; opened: number | null; clicked: number | null; unsubscribed: number | null; bounced: number | null; complained: number | null } {
  const delivered = Math.max(0, t.sent - t.dead - t.refused - t.soft - t.held), left = t.sent - t.held;
  const of = (n: number) => (delivered > 0 ? Math.min(1, n / delivered) : null);
  return { delivered, opened: of(t.opened), clicked: of(t.clicked), unsubscribed: of(t.unsubscribed), bounced: left > 0 ? Math.min(1, (t.dead + t.refused + t.soft) / left) : null, complained: of(t.complained) };
}
