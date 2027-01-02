/* ============================================================
   KANBO — what stays when somebody deletes their account. The website
   says one of two things, and asks which is so:
   • before database update 0067: comments stay with the name on them;
   • since: what stays says "Former member", and a tick box takes the
     comments and files along.
   Only the answer of the function that does the deleting counts. No
   answer is the first of the two: it promises less.
   (No Supabase client in here: the public pages ask too.)
   ============================================================ */
import { askAbout, openQuestion } from "./openQuestion";

/** The tick box, word for word: the public pages name it. */
export const ALSO_MINE = "Also delete my comments and the files I added";

/** The tick couldn't be honoured, so the account is still there. */
export class ContentKept extends Error {
  constructor() { super("Your comments and files can’t be deleted right now, so nothing has been deleted. Try again in a few minutes, or untick the box to delete your account without them."); }
}
/** What `delete-account` says when that's why. */
export const isContentKept = (error: unknown): boolean => error === "content_unavailable" || error === "content_failed";

/** Whether names go and the box can be ticked. null: nobody could say. Never throws.
 *  NEVER send who's asking: a `delete-account` from before this looks at neither the method nor the address, and would
 *  delete the account of whoever the request is from. */
export const loadLeaving = (deps: { fetch?: typeof fetch; timeoutMs?: number } = {}): Promise<boolean | null> =>
  askAbout("delete-account", (says) => says.names === true && says.content === true, deps);

const leaving = openQuestion(() => loadLeaving());
/** True once what stays loses the name, and the box may be offered. False until that's certain. `now`: asked again when it
 *  changes, as when the panel that deletes is opened. */
export const useNamesGo = leaving.useAnswer;
/** For tests: as if this had just been answered (null: not asked yet). */
export const resetLeaving = leaving.reset;
