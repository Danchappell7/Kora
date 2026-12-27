/* ============================================================
   KANBO CRM: "looks like the same company as Acme Ltd". One quiet line
   on a record that seems to be here twice, with a way to compare the two
   or to say they're not the same (and never be asked again).
   ============================================================ */
import type { CrmRecord, DuplicatePair, Id } from "../../../../supabase/functions/_shared/crm/types";
import { formatPhone } from "../../../../supabase/functions/_shared/crm/values";
import { Button, Icon } from "../../../components/primitives";
import { useCrm, useRecordNames, useSide } from "../../data/store";
import { RecordChip } from "../../kit";
import { useOverlays } from "../../shell/overlays";
import { useDeleteWithUndo, useGone } from "./around";
import { clip } from "./dates";
import { closeName } from "./duplicates";

export const WHY: Record<DuplicatePair["why"], string> = { email: "Same email address", domain: "Same website", phone: "Same phone number", name: "Same name" };
export const pairKey = (a: Id, b: Id): string => `twins:${[a, b].sort().join(":")}`;
const sameWords = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();       // (not only the same without its "Ltd")
/** What the two share, when it says more than their names do. */
export const sharedValue = (p: DuplicatePair): string => (p.why === "name" ? "" : p.why === "phone" ? formatPhone(p.value) : p.value);

/** "Not the same": gone from every screen now, told to the server once its Undo has passed. */
export function useNotTheSame(): (a: Id, b: Id, name: string, done?: () => void) => void {
  const crm = useCrm();
  const drop = useDeleteWithUndo();
  return (a, b, name, done) => drop({ id: pairKey(a, b), message: name ? `Noted: two different ones called ${clip(name, 40)}` : "Noted: they're not the same", commit: () => crm.backend.notDuplicates(a, b), done });
}

export function SameAs({ record, canWrite }: { record: CrmRecord; canWrite: boolean }): JSX.Element | null {
  const crm = useCrm();
  const overlays = useOverlays();
  const gone = useGone();
  const notSame = useNotTheSame();
  // asked again only when something that could match has changed, not on every edit
  const keys = crm.attrsOf({ objectId: record.objectId }).filter((a) => a.type === "email" || a.type === "domain" || a.type === "phone").map((a) => record.values[a.id] ?? null);
  const side = useSide<DuplicatePair[]>(canWrite ? `rec:twins:${record.id}:${record.name}:${JSON.stringify(keys)}` : "rec:twins:none", (b) => (canWrite ? b.duplicates({ objectId: record.objectId, recordId: record.id, limit: 5 }) : Promise.resolve([])));
  const pairs = (side.data ?? []).map((p) => ({ p, other: p.a === record.id ? p.b : p.a })).filter((x) => !gone.has(pairKey(x.p.a, x.p.b)));
  const known = useRecordNames(pairs.map((x) => x.other));
  // (merged into this one, or deleted, since: it's this record now, or nobody)
  const live = pairs.filter((x) => { const r = known.get(x.other); return r && r.id !== record.id; });
  const first = live[0];
  if (!canWrite || !first) return null;
  const other = known.get(first.other)!, one = crm.object(record.objectId)?.singular.toLowerCase() ?? "record";
  return (
    <div className="kcr-same" role="note">
      <Icon name="copy" size={14} sw={1.75} />
      <span className="kcr-same-t">{first.p.why === "name" ? `Has ${sameWords(record.name, other.name) ? "the same" : "nearly the same"} name as another ${one},` : `Looks like the same ${one} as`} <RecordChip id={other.id} record={other} />{first.p.why !== "name" && <span className="kcr-when">{WHY[first.p.why]}</span>}{live.length > 1 && <span className="kcr-when">and {live.length - 1} more</span>}</span>
      <span className="kcr-same-b">
        <Button size="sm" onClick={() => { const [stays, goes] = other.createdAt < record.createdAt ? [other, record] : [record, other]; overlays.mergeRecords(stays.id, goes.id); }}>Compare</Button>
        <Button size="sm" variant="ghost" onClick={() => notSame(record.id, other.id, closeName(record.name, other.name) === "same" ? record.name : "", side.reload)}>Not the same</Button>
      </span>
    </div>
  );
}
