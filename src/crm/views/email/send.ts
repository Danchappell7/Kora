/* ============================================================
   KANBO CRM — sending, with ten seconds to change your mind.
   The email is queued on the server straight away with a short hold, so
   closing the tab doesn't lose it; Undo cancels it there and brings the
   draft back as it was. If the queueing fails, the draft comes back too.
   ============================================================ */
import type { OutboxItem } from "../../../../supabase/functions/_shared/crm/types";
import type { CrmBackend, OutgoingEmail } from "../../data/backend";
import type { useToast } from "../../../components/Toast";
import { errorText, plural, UNDO_HOLD_MS, UNDO_MS, whenLabel } from "./lib";
import { dock, dropDraft, mailChanged, saveDraft, type ComposeQuery, type Draft } from "./drafts";

/** Long enough for a refusal to come back first, so nobody is told it's on its way and then that it isn't. */
const SAY_AFTER_MS = 500;
export interface SendDeps { backend: CrmBackend; toast: ReturnType<typeof useToast>; compose(q: ComposeQuery): void }

function follow(deps: SendDeps, draft: Draft, sent: Promise<OutboxItem[]>, sendAt: string | null, message: (n: number | null) => string, after?: (items: OutboxItem[]) => void) {
  const { toast, backend, compose } = deps;
  let undone = false, failed = false;
  const undo = async () => {
    if (failed) return;
    undone = true;
    let items: OutboxItem[];
    try { items = await sent; } catch { return; } // the failure has already put the draft back
    const results = await Promise.allSettled(items.map((o) => backend.cancelEmail(o.id)));
    const gone = results.filter((r) => r.status === "rejected").length;
    mailChanged();
    if (items.length && gone === items.length) { toast.error(items.length === 1 ? "That email had already gone." : "Those emails had already gone."); return; }
    dock.reopen(draft, compose);
    if (gone) toast.error(`${plural(gone, "email")} had already gone. The rest are stopped.`);
  };
  let said = false;
  const say = () => { if (said || failed) return; said = true; window.clearTimeout(slow); toast.action(message(null), "Undo", () => { void undo(); }, UNDO_MS); };
  const slow = window.setTimeout(say, SAY_AFTER_MS);
  sent.then((items) => {
    say();
    mailChanged();
    if (undone) return;
    dropDraft(draft.id);
    after?.(items);
    if (!sendAt) window.setTimeout(mailChanged, UNDO_HOLD_MS + 3000);
  }, (e) => {
    failed = true; window.clearTimeout(slow);
    dock.reopen(draft, compose, `${errorText(e, "That didn't send.")} Your email is still here.`);
    toast.error("That email didn't send. It's open again.");
  });
}
/** A time that was chosen, or a short hold for Undo. */
const when = (sendAt: string | null): Pick<OutgoingEmail, "sendAt" | "holdMs"> => (sendAt ? { sendAt } : { holdMs: UNDO_HOLD_MS });

export function sendOne(deps: SendDeps, draft: Draft, m: OutgoingEmail, sendAt: string | null, to: string): void {
  saveDraft(draft); // kept until the server has it
  const p = deps.backend.sendEmail({ ...m, ...when(sendAt) }).then((o) => [o]);
  follow(deps, draft, p, sendAt, () => (sendAt ? `Email to ${to} will go ${whenLabel(sendAt)}` : `Email to ${to} is on its way`));
}
export function sendEach(deps: SendDeps, draft: Draft, m: Omit<OutgoingEmail, "to" | "cc" | "bcc" | "threadId" | "recordId">, recordIds: string[], sendAt: string | null): void {
  saveDraft(draft);
  const p = deps.backend.sendMass({ ...m, ...when(sendAt) }, recordIds);
  follow(deps, draft, p, sendAt, () => (sendAt ? `${plural(recordIds.length, "email")} will start going ${whenLabel(sendAt)}` : `${plural(recordIds.length, "email")} on the way, one at a time`),
    (items) => { const left = recordIds.length - items.length; if (left > 0) deps.toast.toast(`${plural(left, "person was", "people were")} left out: they've unsubscribed, bounced before or have no address.`); });
}
