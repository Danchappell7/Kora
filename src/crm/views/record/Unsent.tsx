/* ============================================================
   KANBO CRM: what somebody was writing on a record when it went. It
   can't be sent there any more, but their words don't go with it: a
   comment to copy, a note to carry on with somewhere else.
   ============================================================ */
import { useEffect, useReducer } from "react";
import type { Id } from "../../../../supabase/functions/_shared/crm/types";
import { Button } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import { useCrm } from "../../data/store";
import { useOverlays } from "../../shell/overlays";
import { halfWritten } from "./comments";
import { DRAFT_MOVED, draftLeft, draftSlot, moveDraft } from "./noteDrafts";
import { noteText } from "./NoteEditor";

export function Unsent({ recordId }: { recordId: Id }): JSX.Element | null {
  const crm = useCrm(), overlays = useOverlays(), toast = useToast(), me = crm.me.id;
  const [, look] = useReducer((n: number) => n + 1, 0);
  useEffect(() => { window.addEventListener(DRAFT_MOVED, look); return () => window.removeEventListener(DRAFT_MOVED, look); }, []);
  const comments = halfWritten(me, recordId), note = draftLeft(me, recordId);
  const words = note ? [note.draft.title.trim(), noteText(note.draft.body, (id) => crm.member(id)?.name)].filter(Boolean).join("\n") : "";
  if (!comments.length && !words) return null;
  const copy = async (t: string) => { try { await navigator.clipboard.writeText(t); toast.success("Copied"); } catch { toast.error("Your browser didn't allow copying. Select the words and copy them."); } };
  // (it opens as any loose note with unsaved words does: they're put back in)
  const carryOn = () => { if (note) moveDraft(me, note.slot, draftSlot(null, null), recordId); overlays.newNote(); };
  return (
    <section className="kcr-unsent" aria-label="What you were writing">
      {comments.map((t, i) => (
        <div key={i}>
          <h2>Your comment wasn't sent</h2>
          <p className="kcr-words">{t}</p>
          <Button size="sm" icon="copy" onClick={() => void copy(t)}>Copy the words</Button>
        </div>
      ))}
      {words && (
        <div>
          <h2>Your note is kept on this device</h2>
          <p className="kcr-words">{words}</p>
          <Button size="sm" icon="notes" onClick={carryOn}>Carry on with it</Button>
        </div>
      )}
    </section>
  );
}
