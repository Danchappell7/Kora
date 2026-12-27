/* Who can connect Gmail today: Kanbo's own rule for Mail (App.tsx). The demo, Kanbo's admin (who sets it up), and anyone who
   has connected a mailbox. Google lets only Kanbo's test users connect Gmail until it has reviewed the app, so everyone else
   is told what to ask for before they're sent to a door they can't open yet. */
import { isKanboAdmin } from "../../access";
import type { Crm } from "../../contracts";

/** `accounts`: the mailboxes they've connected in Kanbo, once that's known. Undefined until it can be said. */
export function mayConnect(crm: Pick<Crm, "backend" | "mailboxes" | "me">, accounts?: readonly unknown[]): boolean | undefined {
  if (crm.backend.kind === "demo" || isKanboAdmin() || crm.mailboxes.some((m) => m.userId === crm.me.id)) return true;
  return accounts ? accounts.length > 0 : undefined;
}
export const ASK_FIRST = "Kanbo can only connect Gmail for people its admin has added at Google. Ask them to add your address first.";
