/* Deleting what an import added. What goes, and what that takes apart, is counted first, so the question can say it in numbers.
   The past imports and the end of a run ask in the same words. */
import type { ReactNode } from "react";
import type { Id } from "../../../../supabase/functions/_shared/crm/types";
import { useToast } from "../../../components/Toast";
import type { Crm } from "../../contracts";
import { CrmError } from "../../data/backend";
import { useCrm } from "../../data/store";
import type { WouldUndo } from "../../data/wave3";
import { useConfirm } from "../../kit";
import { count, lower, nf } from "../settings/bits";
import type { Made } from "./drafts";

export interface Added {
  /** the past import; null when it couldn't be kept there, and `ids` is what goes */ importId: Id | null; ids?: Id[];
  name: string; /** how many, and what they're called */ n: number; one: string; many: string;
  /** made to link to: among those n, or beside them when only `ids` go */ links?: number;
  updated?: number; made?: Made | null; /** some of the file never went in */ unfinished?: boolean;
}

const and = (x: string[]) => (x.length > 1 ? `${x.slice(0, -1).join(", ")} and ${x[x.length - 1]}` : x[0] ?? "");
const all = (x: (string | false | null | undefined | 0)[]) => x.filter(Boolean).join(" ");

/** The question. `look`: what would happen, or null when that couldn't be counted. */
export function question(crm: Pick<Crm, "object">, a: Added, look: WouldUndo | null): { title: string; body: ReactNode } {
  const go = look?.removed ?? a.n, what = (n: number) => count(n, a.one, a.many), whole = !!a.importId;
  const tied = look ? [...look.linked.map((l) => { const o = crm.object(l.objectId); return count(l.count, lower(o?.singular ?? "record"), lower(o?.plural ?? "records")); }), ...(look.entries ? [count(look.entries, "list entry", "list entries")] : [])] : [];
  const alone = !!look && look.linked.reduce((n, l) => n + l.count, look.entries) === 1;
  const goes = all([
    whole && !!a.links && go === a.n && a.n > a.links && `That's ${nf(a.n - a.links)} from its rows and ${nf(a.links)} made to link to.`,
    tied.length > 0 && `${and(tied)} ${alone ? "is" : "are"} linked to ${go === 1 ? "it" : "them"}, and ${alone ? "stays" : "stay"} without that link.`,
    !!look?.activity && `${count(look.activity, "email or meeting", "emails and meetings")} with nobody else here ${look.activity === 1 ? "goes" : "go"} too.`,
    !look && "Anything linked to them stays, without that link.",
    !look && whole && "So does anything someone has changed or used since.",
  ]);
  const stays = all([
    !!look?.kept && `${nf(look.kept)} ${look.kept === 1 ? "has" : "have"} been changed or used since, so ${look.kept === 1 ? "it stays" : "they stay"}.`,
    !whole && !!a.links && `The ${count(a.links, "record")} made to link to ${a.links === 1 ? "stays" : "stay"} too.`,
    !!a.updated && `The ${nf(a.updated)} it updated ${a.updated === 1 ? "stays as it is" : "stay as they are"} now.`,
    !!a.made && a.made.attributes + a.made.options > 0 && `The ${and([...(a.made.attributes ? [count(a.made.attributes, "attribute")] : []), ...(a.made.options ? [count(a.made.options, "option")] : [])])} it made ${a.made.attributes + a.made.options === 1 ? "stays" : "stay"} too.`,
  ]);
  const parts = [goes, stays, a.unfinished ? "The rest of the file can't be carried on with afterwards." : ""].filter(Boolean);
  return { title: `Delete ${go < a.n ? `${nf(go)} of the ${what(a.n)}` : `the ${what(go)}`} “${a.name.slice(0, 60)}” added?`, body: parts.map((p) => <p key={p}>{p}</p>) };
}

/** a count that takes longer than this isn't worth waiting for */
const WAIT = 6000;
const inTime = <T,>(p: Promise<T>): Promise<T | null> => { let t: ReturnType<typeof setTimeout>; return Promise.race([p, new Promise<null>((r) => { t = setTimeout(() => r(null), WAIT); })]).finally(() => clearTimeout(t)); };

/** Counts, asks, deletes, and says what happened. "tried": something may have changed all the same. */
export function useTakeBack(): (a: Added) => Promise<"done" | "tried" | "no"> {
  const crm = useCrm(), toast = useToast(), confirm = useConfirm();
  return async (a) => {
    const { backend } = crm;
    let look: WouldUndo | null = null;
    if (a.importId) try { look = await inTime(backend.wouldUndo(a.importId)); } catch (e) {
      // it can't be deleted, and that's why; anything else only means there are no numbers
      if (e instanceof CrmError && e.code.startsWith("CRM_")) { toast.error(e.message); return "tried"; }
    }
    if (look && !look.removed) { toast.toast(look.kept ? `Nothing to delete: ${look.kept === 1 ? "it has" : `all ${nf(look.kept)} have`} been changed or used since.` : "Nothing to delete: what it added has gone already."); return "tried"; }
    if (!(await confirm({ ...question(crm, a, look), action: "Delete them", danger: true }))) return "no";
    try {
      let removed = a.ids?.length ?? 0, kept = 0;
      if (a.importId) ({ removed, kept } = await backend.undoImport(a.importId));
      else for (let i = 0; i < (a.ids?.length ?? 0); i += 500) await backend.deleteRecords(a.ids!.slice(i, i + 500));
      toast.success(`${count(removed, a.one, a.many)} deleted${kept ? `. ${count(kept, "has", "have")} been changed or used since, and stayed` : ""}`);
      return "done";
    } catch (e) { toast.error(e instanceof Error && e.message ? e.message : "They weren't all deleted. Try again."); return "tried"; }
  };
}
