/* Who can connect Gmail today: Kanbo's own rule for Mail (App.tsx). The demo, Kanbo's admin (who sets it up), and anyone who
   has connected a mailbox. Google lets only Kanbo's test users connect Gmail until it has reviewed the app, so everyone else
   is told what to ask for before they're sent to a door they can't open yet. */
import { isNative, writeTo } from "../../../lib/native";
import { isKanboAdmin } from "../../access";
import type { Id } from "../../../../supabase/functions/_shared/crm/types";
import type { Crm } from "../../contracts";

/** `accounts`: the mailboxes they've connected in Kanbo, once that's known. Undefined until it can be said. */
export function mayConnect(crm: Pick<Crm, "backend" | "mailboxes" | "me">, accounts?: readonly unknown[]): boolean | undefined {
  if (crm.backend.kind === "demo" || isKanboAdmin() || crm.mailboxes.some((m) => m.userId === crm.me.id)) return true;
  return accounts ? accounts.length > 0 : undefined;
}
/** Is email a part of this CRM for them? On the website always: they're told whom to ask. The phone app offers nobody what they can't
 *  have, so there it is only once somebody here has a mailbox or they may connect one; until then Email opens the phone's own mail app. */
export const emailHere = (crm: Partial<Pick<Crm, "backend" | "mailboxes" | "me">>): boolean =>
  !isNative() || !!crm.mailboxes?.length || (!!crm.backend && mayConnect(crm as Pick<Crm, "backend" | "mailboxes" | "me">) === true);
/** …which writes to the same people: a company or a deal has no address of its own, so to the people linked to it. */
export async function inPhonesMail(crm: Pick<Crm, "peek" | "attrsOf" | "attr" | "object">, q: { recordIds?: Id[]; to?: string[]; subject?: string }): Promise<void> {
  const { emailsOf, linkedPeople } = await import("./lib");
  const first = (id: Id): string[] => { const r = crm.peek(id); return r ? emailsOf(crm, r).slice(0, 1) : []; };
  const to = q.to?.length ? q.to : (q.recordIds ?? []).flatMap((id) => { const own = first(id), r = crm.peek(id); return own.length || !r ? own : linkedPeople(crm, r).flatMap(first); });
  writeTo(to, q.subject);
}
export const ASK_FIRST = "Kanbo can only connect Gmail for people its admin has added at Google. Ask them to add your address first.";
