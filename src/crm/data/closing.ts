/* ============================================================
   KANBO CRM — a team's CRM that closes while it's open here (0069: a
   trial ends, or Kanbo's admin switches it off). The database refuses
   from then on, whatever is asked of it, as it does somebody who isn't
   on the team. So whatever is refused is asked about once more, in this
   one place (engine.ts sends every call through it): is it that, or
   isn't it theirs to do? When it's that, the page stays with what they
   were doing (CrmApp.tsx), says so (shell/Shell.tsx), and nothing is
   read again: every list would come back empty. Whoever only looks isn't
   refused, though: the database says there's nothing. So that is asked
   about, too, before anybody is told that they have none.
   ============================================================ */
import { askAfterRefusal, askNow, hear, planNow } from "../../lib/crmPlan";
import type { Id, Row } from "../../../supabase/functions/_shared/crm/types";
import { CrmError, CrmShut } from "./backend";

/** A value that was refused because of it, as it would have been. */
export interface LostCell { attributeId: Id; row: Row }

export interface Closing {
  /** The last answer says it's closed: what anything hears that would only look. */
  shut(): CrmShut | null;
  /** `change` (or a look) was refused: why, in words that are true. */
  refused(e: CrmError, change: boolean): Promise<CrmError>;
  /** A look that began at `since` found nothing: is that because it's closed? */
  empty(since: number): Promise<CrmShut | null>;
  /** All of it was refused, with the page open: does the page stay? */
  stays(): Promise<boolean>;
  /** Before everything is read again. */
  closed(): Promise<boolean>;
  /** What was typed, and has gone from its place. */
  lost(cells: LostCell[]): void;
  /** Once it's open again, `f` hears what was said of it meanwhile, which isn't so any more. */
  reopened(f: (said: string) => void): () => void;
}

/** `writing`: would something be lost if the page went? `hold`: a change of theirs was refused (or it was something else after all). */
export function closing(uid: string, ws: Id, name: string, on: { writing(): boolean; hold(on: boolean): void; lost(cells: LostCell[]): void }): Closing {
  const paid = () => planNow(uid).plan.paid, shut = () => paid() && planNow(uid).plan.teams[ws]?.open === false;
  return {
    shut: () => (shut() ? new CrmShut(name) : null),
    async refused(e, change) {
      // (signed out: nobody can be asked. And a row that's closed to somebody isn't "refused" but "not there")
      if (/signed out/.test(e.message) || !(e.code === "CRM_FORBIDDEN" || (e.code === "CRM_NOT_FOUND" && paid()))) return e;
      if (change) on.hold(true);      // (before the answer is here: the page would go with it)
      const sure = paid(), asked = askAfterRefusal(uid).then((plan) => { if (plan && plan !== "soon" && !shut()) on.hold(false); return plan; });
      // (with the switch off, as far as anyone knew, the refusal is what it always was, and nobody waits to hear it)
      if (!sure) return e;
      const plan = await asked;
      if (shut()) return new CrmShut(name);
      return plan || e.code !== "CRM_FORBIDDEN" ? e : new CrmError("CRM_FORBIDDEN", "That didn’t work, and Kanbo couldn’t check why just now. Try again in a moment.");
    },
    // (an answer that came since the look began is as good as one of now: a page full of nothing is one question. And with none, nothing is what there is)
    async empty(since) { if (paid() && !shut() && planNow(uid).at <= since) await askNow(uid); return shut() ? new CrmShut(name) : null; },
    async stays() { if (shut()) return true; const plan = await askNow(uid); return plan ? shut() : on.writing(); },
    // (with nothing being written nobody waits for that: the answer changes the page by itself)
    async closed() { if (!shut() && paid() && on.writing()) await askNow(uid); return shut(); },
    lost: on.lost,
    reopened(f) { let was = shut(); return hear(() => { const is = shut(), opened = was && !is; was = is; if (opened) f(new CrmShut(name).message); }); },
  };
}
