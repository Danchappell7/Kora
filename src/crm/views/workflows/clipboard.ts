/* Copied steps: kept for the tab, so they paste into another workflow too. Each person's own: a tab can change hands. */
import type { Id, WorkflowBlock } from "../../../../supabase/functions/_shared/crm/types";
import { BLOCKS, blockTitle } from "../../../../supabase/functions/_shared/crm/workflow";
import type { Clip } from "./graph";

const key = (me: Id) => `kanbo.crm.workflow-steps.${me}`;
let held: { me: Id; clip: Clip } | null = null;
export function holdClip(c: Clip, me: Id): void { held = { me, clip: c }; try { sessionStorage.setItem(key(me), JSON.stringify(c)); } catch { /* it's still held in this page */ } }
export function heldClip(me: Id): Clip | null {
  if (held?.me === me) return held.clip;
  try {
    const c = JSON.parse(sessionStorage.getItem(key(me)) ?? "null") as Clip | null;
    if (c && c.blocks?.[c.root] && Object.values(c.blocks).every((b: WorkflowBlock) => b && b.type in BLOCKS && b.next && b.config)) { held = { me, clip: c }; return c; }
  } catch { /* nothing usable */ }
  return null;
}
/** "Create task" · "If and 3 more" */
export const clipWords = (c: Clip): string => { const n = Object.keys(c.blocks).length - 1; return blockTitle(c.blocks[c.root]) + (n > 0 ? ` and ${n} more` : ""); };
