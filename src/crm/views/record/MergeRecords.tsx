/* ============================================================
   KANBO CRM: two records into one. Side by side, a value picked for
   each detail where they differ, and plain words for what moves across
   and that there's no undoing it.
   ============================================================ */
import { useEffect, useMemo, useRef, useState } from "react";
import type { Attribute, CrmRecord, Id, Value, Values } from "../../../../supabase/functions/_shared/crm/types";
import { isEmpty } from "../../../../supabase/functions/_shared/crm/values";
import { Button, EmptyState, Icon, Sheet } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import { useCrm, useRecord, useSide } from "../../data/store";
import { RecordAvatar, RelTime, Skeleton } from "../../kit";
import { Pop } from "../../kit/base";
import { RecordPickBody } from "../../kit/RecordPicker";
import { currentRoute, go } from "../../router";
import { ShownValue } from "./bits";
import { clip, plural } from "./dates";
import { duplicateQueries, likelyDuplicates, mergedHere } from "./duplicates";

export interface MergeRecordsProps { a: Id; b?: Id; onClose(): void }

export type Pick = "keep" | "drop" | "both";
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const listOf = (v: Value | null | undefined): string[] => (Array.isArray(v) ? v : typeof v === "string" ? [v] : []);
const mergeable = (a: Attribute) => !["formula", "interaction", "strength"].includes(a.type);

/** The details worth asking about: where the two differ. */
export function differing(attrs: Attribute[], keep: CrmRecord, drop: CrmRecord): Attribute[] {
  return attrs.filter((a) => mergeable(a) && !same(keep.values[a.id], drop.values[a.id]) && !(isEmpty(keep.values[a.id]) && isEmpty(drop.values[a.id])));
}
/** What's chosen until you say otherwise: both where there can be several, else the kept one's, else whatever there is. */
export const firstPick = (a: Attribute, keep: CrmRecord, drop: CrmRecord): Pick =>
  (isEmpty(keep.values[a.id]) ? "drop" : isEmpty(drop.values[a.id]) ? "keep" : a.multi ? "both" : "keep");
export function mergedValues(attrs: Attribute[], keep: CrmRecord, drop: CrmRecord, picks: Record<Id, Pick>): Values {
  const out: Values = {};
  for (const a of differing(attrs, keep, drop)) {
    const p = picks[a.id] ?? firstPick(a, keep, drop), k = keep.values[a.id] ?? null, d = drop.values[a.id] ?? null;
    // (a link to the record that's going would point at nothing)
    const both = [...new Set([...listOf(k), ...listOf(d)])].filter((x) => a.type !== "record" || (x !== keep.id && x !== drop.id));
    out[a.id] = p === "both" ? (both.length ? both : null) : p === "drop" ? d : k;
  }
  return out;
}

export function MergeRecords({ a, b, onClose }: MergeRecordsProps): JSX.Element {
  const [pair, setPair] = useState<{ keep: Id; drop: Id | null }>({ keep: a, drop: b ?? null });
  const one = useRecord(pair.keep), two = useRecord(pair.drop);
  const [busy, setBusy] = useState(false);
  const [picks, setPicks] = useState<Record<Id, Pick>>({});
  const crm = useCrm();
  const toast = useToast();
  const keep = one.record, drop = pair.drop ? two.record : undefined;
  const object = keep && crm.object(keep.objectId);
  const attrs = object ? crm.attrsOf({ objectId: object.id }) : [];
  const swap = () => {
    if (!pair.drop) return;
    // the same values stay chosen, seen from the other side
    setPicks((p) => Object.fromEntries(Object.entries(p).map(([k, v]) => [k, v === "both" ? v : v === "keep" ? "drop" : "keep"])));
    setPair({ keep: pair.drop, drop: pair.keep });
  };
  const merge = async () => {
    if (!keep || !drop || !object || busy) return;
    setBusy(true);
    mergedHere.add(drop.id);
    try {
      const saved = await crm.act.mergeRecords(keep.id, drop.id, mergedValues(attrs, keep, drop, picks));
      toast.success(`Merged into ${saved.name || object.singular.toLowerCase()}`);
      const at = currentRoute();
      if (at.page === "record" && at.id === drop.id) go({ page: "record", slug: object.slug, id: saved.id }, { replace: true });
      onClose();
    } catch { mergedHere.delete(drop.id); setBusy(false); /* the store has said why; every choice is still here */ }
  };
  const title = object ? `Merge two ${object.plural.toLowerCase()}` : "Merge records";
  const already = !!keep && keep.id === drop?.id && !busy;   // by somebody else, with this open
  const ready = keep && drop && object && keep.objectId === drop.objectId && !already;
  return (
    <Sheet open onClose={onClose} label={title} title={title} width={760} footer={ready ? (
      <><span className="kcr-merge-warn"><Icon name="alert" size={14} sw={1.9} />This can't be undone.</span><span className="kcr-grow" /><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="danger" loading={busy} onClick={() => void merge()}>Merge into {clip(keep.name, 24) || "this one"}</Button></>
    ) : undefined}>
      {one.state === "error" || (pair.drop && two.state === "error") ? <EmptyState size="sm" title="One of these isn't here any more" body="It may have been deleted." action={<Button onClick={onClose}>Close</Button>} />
        : already ? <EmptyState size="sm" title="These are one record now" body={`They were merged into ${keep.name || "one"} while this was open.`} action={<Button onClick={onClose}>Close</Button>} />
        : !keep || (pair.drop && !drop) ? <Skeleton rows={6} label="Loading both records" />
          : !drop ? <Choose record={keep} attrs={attrs} onPick={(id) => setPair({ keep: keep.id, drop: id })} />
            : keep.objectId !== drop.objectId ? <EmptyState size="sm" title="These are two different kinds" body="Only two records of the same kind can be merged." action={<Button onClick={() => setPair({ keep: keep.id, drop: null })}>Choose another</Button>} />
              : <Compare keep={keep} drop={drop} attrs={attrs} picks={picks} onPick={(id, p) => setPicks({ ...picks, [id]: p })} onSwap={swap} />}
    </Sheet>
  );
}

/** Which one is the double? The likeliest first, or search for it. */
function Choose({ record, attrs, onPick }: { record: CrmRecord; attrs: Attribute[]; onPick(id: Id): void }) {
  const crm = useCrm();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null), field = useRef<HTMLInputElement>(null);
  const side = useSide(`rec:dupes:${record.id}`, async (b) => {
    const found = (await Promise.all(duplicateQueries(record.values, attrs).map((q) => b.search(q, { objectIds: [record.objectId], limit: 10 })))).flat();
    return likelyDuplicates(record.values, attrs, found, [record.id]);
  });
  const many = crm.object(record.objectId)?.plural.toLowerCase() ?? "records";
  // ready to go: on the likeliest one, or straight into the search when nothing looks like a double
  const list = useRef<HTMLUListElement>(null), begun = useRef(false);
  const count = side.data?.length;
  useEffect(() => {
    if (begun.current || (count === undefined && side.state === "loading")) return;
    begun.current = true;
    const t = window.setTimeout(() => { if (count) list.current?.querySelector("button")?.focus(); else setOpen(true); }, 60);
    return () => window.clearTimeout(t);
  }, [count, side.state]);
  return (
    <div className="kcr-choose">
      <p>Which record is the same as <b>{record.name || "this one"}</b>?</p>
      {side.state === "loading" && !side.data ? <Skeleton rows={2} label="Looking for the double" /> : side.data?.length ? (
        <ul ref={list}>{side.data.map((l) => <li key={l.record.id}><button type="button" onClick={() => onPick(l.record.id)}><RecordAvatar record={l.record} size={24} /><span className="kcr-dupe-n">{l.record.name || "No name"}</span><span className="kcr-quiet">{l.why}</span></button></li>)}</ul>
      ) : side.state === "error" ? <p className="kcr-quiet" role="alert">Kanbo couldn't look for doubles. <button type="button" className="kcr-textbtn" onClick={side.reload}>Try again</button></p>
        : <p className="kcr-quiet">Nothing here looks like a double. Search for it instead.</p>}
      <Button ref={ref} icon="search" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>Search {many}</Button>
      <Pop anchorRef={ref} open={open} onClose={() => setOpen(false)} label={`Search ${many}`} minWidth={300} width="min(360px, calc(100vw - 16px))" initialFocus={field}>
        <RecordPickBody objectIds={[record.objectId]} value={[]} exclude={[record.id]} inputRef={field} onDone={() => setOpen(false)} onChange={(ids) => { setOpen(false); if (ids[0]) onPick(ids[0]); }} />
      </Pop>
    </div>
  );
}

function Compare({ keep, drop, attrs, picks, onPick, onSwap }: { keep: CrmRecord; drop: CrmRecord; attrs: Attribute[]; picks: Record<Id, Pick>; onPick(id: Id, p: Pick): void; onSwap(): void }) {
  const rows = differing(attrs, keep, drop);
  const agreed = attrs.filter((a) => mergeable(a) && !isEmpty(keep.values[a.id]) && !rows.includes(a)).length;
  const moves = useMoves(drop);
  return (
    <div className="kcr-merge">
      <div className="kcr-merge-heads">
        <Head r={keep} label="Stays" />
        <Button size="sm" icon="refresh" onClick={onSwap}>Swap</Button>
        <Head r={drop} label="Goes" />
      </div>
      {rows.length === 0 ? <p className="kcr-quiet">Their details are the same.</p> : (
        <div className="kcr-merge-rows">
          {rows.map((a) => {
            const now = picks[a.id] ?? firstPick(a, keep, drop);
            const options: [Pick, CrmRecord | null][] = [["keep", keep], ["drop", drop], ...(a.multi && !isEmpty(keep.values[a.id]) && !isEmpty(drop.values[a.id]) ? [["both", null] as [Pick, null]] : [])];
            return (
              <fieldset key={a.id} className="kcr-merge-row" data-n={options.length}>
                <legend>{a.title}</legend>
                {options.map(([p, r]) => (
                  <label key={p} data-on={now === p || undefined}>
                    <input type="radio" name={`merge-${a.id}`} checked={now === p} onChange={() => onPick(a.id, p)} aria-label={p === "both" ? `${a.title}: keep both` : `${a.title} from ${r!.name || (p === "keep" ? "the one that stays" : "the one that goes")}`} />
                    {r ? <span className="kcr-inert"><ShownValue attr={a} value={r.values[a.id]} record={r} compact={a.type !== "text"} /></span> : <span>Keep both</span>}
                  </label>
                ))}
              </fieldset>
            );
          })}
        </div>
      )}
      {agreed > 0 && rows.length > 0 && <p className="kcr-quiet">{plural(agreed, "other detail")} the same in both.</p>}
      <p className="kcr-merge-say">
        <b>{drop.name || "The other one"}</b> will be deleted. {moves ? <>Its {moves} move to <b>{keep.name || "the one that stays"}</b>, along with its email, meetings, history and places in lists.</> : <>Its email, meetings, notes, tasks, files, comments, history and places in lists move to <b>{keep.name || "the one that stays"}</b>.</>}
      </p>
    </div>
  );
}
function Head({ r, label }: { r: CrmRecord; label: string }) {
  return <div className="kcr-merge-head"><span className="kcr-merge-l">{label}</span><span className="kcr-merge-n"><RecordAvatar record={r} size={22} /><b>{r.name || "No name"}</b></span><span className="kcr-when">Added <RelTime iso={r.createdAt} /></span></div>;
}

/** "3 notes, 2 tasks and 1 file", counted from what's there. Null until known, or when there's nothing to count. */
function useMoves(drop: CrmRecord): string | null {
  const side = useSide(`rec:moves:${drop.id}`, async (b) => {
    const [notes, tasks, files, comments, calls] = await Promise.all([b.notes({ recordId: drop.id }), b.tasks({ recordId: drop.id, includeDone: true }), b.files(drop.id), b.comments(drop.id), b.calls({ recordId: drop.id })]);
    return [[notes.length, "note"], [tasks.length, "task"], [files.length, "file"], [comments.length, "comment"], [calls.length, "call"]] as [number, string][];
  });
  const { reload } = side;
  useEffect(() => { reload(); }, [reload]);
  return useMemo(() => {
    const parts = (side.data ?? []).filter(([n]) => n > 0).map(([n, w]) => plural(n, w));
    return parts.length ? parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}` : null;
  }, [side.data]);
}
export default MergeRecords;
