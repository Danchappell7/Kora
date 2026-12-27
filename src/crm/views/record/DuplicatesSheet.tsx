/* ============================================================
   KANBO CRM: every pair of an object's records that looks like the same
   one twice, surest first. Compare opens the merge on top; "Not the
   same" takes the pair off for good, once its Undo has passed.
   ============================================================ */
import { useEffect, useMemo, useRef } from "react";
import type { CrmRecord, DuplicatePair, Id } from "../../../../supabase/functions/_shared/crm/types";
import { Button, EmptyState, Sheet } from "../../../components/primitives";
import { useCrm, useNow, useRecordNames, useSide } from "../../data/store";
import { RecordAvatar, Skeleton } from "../../kit";
import { recordHint } from "../../kit/RecordPicker";
import { crmPath } from "../../router";
import { useOverlays } from "../../shell/overlays";
import { useGone } from "./around";
import { Fail } from "./bits";
import { closeName } from "./duplicates";
import { dayInSentence, plural } from "./dates";
import { pairKey, sharedValue, useNotTheSame, WHY } from "./SameAs";

export interface DuplicatesSheetProps { objectId: Id; onClose(): void }
const MOST = 100;

export function DuplicatesSheet({ objectId, onClose }: DuplicatesSheetProps): JSX.Element {
  const crm = useCrm(), { mergeRecords } = useOverlays();
  const gone = useGone();
  const now = useNow();
  const notSame = useNotTheSame();
  const object = crm.object(objectId);
  const many = object?.plural.toLowerCase() ?? "records", one = object?.singular.toLowerCase() ?? "record";
  const canWrite = crm.level({ objectId }) >= 2;
  const side = useSide<DuplicatePair[]>(`duplicates:${objectId}`, (b) => b.duplicates({ objectId, limit: MOST }));
  const { reload } = side;
  // what's kept from the last time it was open may be old
  useEffect(() => { reload(); }, [reload]);
  const list = useRef<HTMLUListElement>(null);
  const known = useRecordNames(useMemo(() => [...new Set((side.data ?? []).flatMap((p) => [p.a, p.b]))], [side.data]));
  const pairs = useMemo(() => {
    const seen = new Set<string>(), out: { p: DuplicatePair; a: CrmRecord; b: CrmRecord }[] = [];
    for (const p of side.data ?? []) {
      const x = known.get(p.a), y = known.get(p.b);
      if (!x || !y || x.id === y.id || gone.has(pairKey(p.a, p.b))) continue;      // merged, deleted, or told apart
      const k = pairKey(x.id, y.id);
      if (seen.has(k)) continue;
      seen.add(k);
      const [a, b] = x.createdAt <= y.createdAt ? [x, y] : [y, x];                 // the older one stays, unless you swap them
      out.push({ p, a, b });
    }
    return out;
  }, [side.data, known, gone]);
  const waiting = side.state === "loading" && !side.data || (!!side.data?.length && !known.size);
  const apart = (i: number, p: DuplicatePair, a: CrmRecord, b: CrmRecord) => {
    notSame(p.a, p.b, closeName(a.name, b.name) === "same" ? a.name : "", reload);
    // the keyboard stays in the list, on the pair that takes its place
    requestAnimationFrame(() => { const rows = list.current?.children; (rows?.[Math.min(i, (rows?.length ?? 1) - 1)]?.querySelector("button[data-apart]") as HTMLElement | null)?.focus(); });
  };
  const slug = object?.slug ?? "";
  const face = (r: CrmRecord) => {
    const hint = recordHint(crm, r);
    return <a className="kcr-twin" href={crmPath({ page: "record", slug, id: r.id })} target="_blank" rel="noopener"><RecordAvatar record={r} size={24} /><span className="kcr-twin-t"><span className="kcr-dupe-n">{r.name || "No name"}</span><span className="kcr-when">{hint ? `${hint}, ` : ""}added {dayInSentence(r.createdAt, now)}</span></span><span className="sr-only">opens in a new tab</span></a>;
  };
  return (
    <Sheet open onClose={onClose} label={`Possible duplicates in ${object?.plural ?? "records"}`} title="Possible duplicates" width={680}>
      {side.state === "error" && !side.data ? <Fail what="The list" message={side.error} onRetry={reload} />
        : waiting ? <Skeleton rows={4} label={`Comparing your ${many}`} />
          : !pairs.length ? <EmptyState size="sm" art="search" title="No doubles found" body={`No two ${many} share an email address, website, phone number or name.`} action={<Button size="sm" onClick={onClose}>Done</Button>} />
            : (
              <div className="kcr-twins">
                <p className="kcr-quiet" role="status">{(side.data?.length ?? 0) >= MOST ? `${plural(pairs.length, "pair")} to look at, the surest first. There may be more after these` : plural(pairs.length, "pair")}. Nothing is merged until you say so.</p>
                <ul ref={list}>
                  {pairs.map(({ p, a, b }, i) => (
                    <li key={pairKey(p.a, p.b)}>
                      <div className="kcr-twin-two">{face(a)}{face(b)}</div>
                      <div className="kcr-twin-foot">
                        <span className="kcr-twin-why">{WHY[p.why]}{sharedValue(p) && <span className="kcr-when">{sharedValue(p)}</span>}</span>
                        {canWrite && <span className="kcr-same-b"><Button size="sm" aria-label={`Compare ${a.name || one} and ${b.name || one}`} onClick={() => mergeRecords(a.id, b.id)}>Compare</Button><Button size="sm" variant="ghost" data-apart="" aria-label={`${a.name || one} and ${b.name || one} are not the same`} onClick={() => apart(i, p, a, b)}>Not the same</Button></span>}
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            )}
    </Sheet>
  );
}
export default DuplicatesSheet;
