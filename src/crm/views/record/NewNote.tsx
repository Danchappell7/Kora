/* ============================================================
   KANBO CRM: a new note, from anywhere (N). It saves as you write, so
   there's no Save to forget; closing it keeps it.
   ============================================================ */
import { useRef, useState } from "react";
import type { CrmNote, Id } from "../../../../supabase/functions/_shared/crm/types";
import { Button, Sheet } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import { go } from "../../router";
import { onEscape } from "./activity";
import { NotePane } from "./notes";

export interface NewNoteProps { recordId?: Id; /** and about these too */ linkedIds?: Id[]; /** the meeting it's about */ interactionId?: Id; title?: string; onClose(): void }

export function NewNote({ recordId, linkedIds, interactionId, title, onClose }: NewNoteProps): JSX.Element {
  const toast = useToast();
  const [made, setMade] = useState<CrmNote | null>(null);
  const gone = useRef(false);
  const close = () => {
    if (made && !gone.current) toast.action("Note saved", "Open", () => go({ page: "notes", id: made.id }));
    onClose();
  };
  return (
    <Sheet open onClose={close} label="New note" side="right" width={640} footer={<><span className="kcr-quiet">Saves as you write</span><span className="kcr-grow" /><Button variant="primary" onClick={close}>Done</Button></>}>
      <div onKeyDown={(e) => onEscape(e, close)}><NotePane note={null} recordId={recordId ?? null} linkedIds={linkedIds} interactionId={interactionId ?? null} title={title} autoFocus onSaved={setMade} onDeleted={() => { gone.current = true; onClose(); }} /></div>
    </Sheet>
  );
}
export default NewNote;
