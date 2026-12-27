/* Everything a cell, or a value on a card, has been: opened from its menu, against the thing itself. */
import type { RefObject } from "react";
import type { Id } from "../../../../supabase/functions/_shared/crm/types";
import { Pop } from "../../kit";
import { HistoryList } from "../record/details";

export interface HistoryAt { recordId: Id; attributeId: Id; entryId?: Id | null; title: string }
export function HistoryPop({ at, anchorRef, onClose }: { at: HistoryAt; anchorRef: RefObject<HTMLElement>; onClose(): void }) {
  return (
    <Pop open anchorRef={anchorRef} onClose={onClose} role="dialog" label={`History of ${at.title}`} minWidth={300}>
      {/* it takes the keyboard: the arrows read down it, and don't move the table behind it */}
      <div className="kct-hist" data-first="" tabIndex={0} role="group" aria-label={`What ${at.title} has been`} onKeyDown={(e) => { if (e.key !== "Escape" && e.key !== "Tab") e.stopPropagation(); }}>
        <HistoryList recordId={at.recordId} attributeId={at.attributeId} entryId={at.entryId} />
      </div>
    </Pop>
  );
}
