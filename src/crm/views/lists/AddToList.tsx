/* Add one or many records to a list: pick it, fill in its first details if you like, done. Says which are in it already. */
import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { CrmList, Id, Value, Values } from "../../../../supabase/functions/_shared/crm/types";
import { Button, EmptyState, Icon, Sheet } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import { useCrm, useRecordNames, useRows, useSide } from "../../data/store";
import { ObjectIcon, Skeleton, ValueField } from "../../kit";
import { CreateList } from "./CreateList";
import { Check, count, escapeTo, lower } from "../settings/bits";
import { planOf, usualPlan } from "../settings/formModel";
import { go } from "../../router";
import "./lists.css";

export interface AddToListProps { recordIds: Id[]; objectId: Id; onClose(): void }

export function AddToList({ recordIds, objectId, onClose }: AddToListProps) {
  const crm = useCrm();
  const object = crm.object(objectId);
  const lists = crm.lists.filter((l) => l.objectId === objectId && !l.archived && crm.level({ listId: l.id }) >= 2).sort((a, b) => a.position - b.position);
  const [picked, setPicked] = useState<CrmList | null>(null);
  const [making, setMaking] = useState(false);
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const field = useRef<HTMLInputElement>(null);
  const one = recordIds.length === 1 ? recordIds[0] : null;
  const names = useRecordNames(one ? [one] : []);
  // for one record, its lists are a single quick question; for many, the list itself is counted once it's chosen
  const mine = useSide(`kcx:entries:${one ?? "none"}`, (b) => (one ? b.entriesOfRecord(one) : Promise.resolve([])));
  const inList = new Set((mine.data ?? []).map((e) => e.listId));
  const f = q.trim().toLowerCase();
  const shown = lists.filter((l) => !f || l.name.toLowerCase().includes(f));
  const who = one ? names.get(one)?.name || lower(object?.singular ?? "record") : count(recordIds.length, lower(object?.singular ?? "record"), lower(object?.plural ?? "records"));

  if (making) return <CreateList objectId={objectId} onClose={onClose} />;
  if (picked) return <Details list={picked} recordIds={recordIds} who={who} onBack={() => setPicked(null)} onClose={onClose} />;
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setActive((a) => (shown.length ? (Math.min(a, shown.length - 1) + (e.key === "ArrowDown" ? 1 : -1) + shown.length) % shown.length : 0)); }
    else if (e.key === "Enter" && shown[Math.min(active, shown.length - 1)]) { e.preventDefault(); setPicked(shown[Math.min(active, shown.length - 1)]); }
  };
  return (
    <Sheet open onClose={onClose} label={`Add ${who} to a list`} title={`Add ${who} to a list`} width={460} initialFocus={field}
      footer={lists.length ? <Button variant="ghost" icon="plus" className="kcx-foot-left" onClick={() => setMaking(true)}>New list</Button> : undefined}>
      {!lists.length ? (
        <EmptyState size="sm" title={`No lists of ${lower(object?.plural ?? "records")} yet`} body="Make one from a template and this will be its first entry." action={<Button variant="primary" icon="plus" onClick={() => setMaking(true)}>New list</Button>} />
      ) : (
        <>
          <input ref={field} className="kfield kcx-full" data-variant="search" placeholder="Find a list" aria-label="Find a list" role="combobox" aria-expanded aria-controls="kcx-lists" aria-activedescendant={shown.length ? `kcx-l-${Math.min(active, shown.length - 1)}` : undefined} value={q} onChange={(e) => { setQ(e.target.value); setActive(0); }} onKeyDown={onKey} />
          <ul id="kcx-lists" role="listbox" aria-label="Lists" className="kcx-listpick">
            {shown.map((l, i) => (
              <li key={l.id} id={`kcx-l-${i}`} role="option" aria-selected={i === Math.min(active, shown.length - 1)} onMouseEnter={() => setActive(i)} onClick={() => setPicked(l)}>
                <ObjectIcon icon={l.icon} color={l.color} size={20} /><span className="kcx-listpick-name">{l.name}</span>{inList.has(l.id) && <span className="kcx-listpick-in"><Icon name="check" size={14} />Already in it</span>}
              </li>
            ))}
          </ul>
          {!shown.length && <p className="kcx-hint">No list is called “{q.trim()}”.</p>}
        </>
      )}
    </Sheet>
  );
}

function Details({ list, recordIds, who, onBack, onClose }: { list: CrmList; recordIds: Id[]; who: string; onBack(): void; onClose(): void }) {
  const crm = useCrm();
  const toast = useToast();
  const { rows, state, retry } = useRows({ listId: list.id });
  const [values, setValues] = useState<Values>(() => {
    // a board needs a column to land in: start in the first stage
    const status = crm.attrsOf({ listId: list.id }).find((a) => a.type === "status");
    const first = status?.config.options?.find((o) => !o.archived);
    return status && first && status.defaultValue === null ? { [status.id]: first.id } : {};
  });
  const [again, setAgain] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<Id, string>>({});
  const [all, setAll] = useState(false), [touched, setTouched] = useState(false);
  const mine = crm.attrsOf({ listId: list.id }), form = crm.list(list.id)?.form;
  // the list says what to ask, in what order; what starts filled in shows too, unless it's been left out
  const { ask, rest } = form ? planOf(form, mine) : usualPlan(mine, "list");
  const attrs = [...ask, ...(all ? rest : [])];
  const there = useMemo(() => new Set(rows.map((r) => r.record.id)), [rows]);
  const already = recordIds.filter((id) => there.has(id));
  const adding = again ? recordIds : recordIds.filter((id) => !there.has(id));

  const box = useRef<HTMLFormElement>(null);
  const add = async () => {
    if (busy || state !== "ready") return;
    const bad: Record<Id, string> = {};
    for (const a of attrs) if (a.required && a.defaultValue === null && (values[a.id] === undefined || values[a.id] === null)) bad[a.id] = `${a.title} is required`;
    setErrors(bad);
    if (Object.keys(bad).length || !adding.length) return;
    setBusy(true);
    const clean = Object.fromEntries(Object.entries(values).filter(([, v]) => v !== null && v !== undefined));
    try {
      const made: Id[] = [];
      for (let i = 0; i < adding.length; i += 500) made.push(...(await crm.act.saveEntries(list.id, adding.slice(i, i + 500).map((recordId) => ({ recordId, values: clean })))).map((e) => e.id));
      onClose();
      toast.action(`${adding.length === 1 && recordIds.length === 1 ? who : count(adding.length, "record")} added to ${list.name}`, "Open list", () => go({ page: "list", id: list.id }), { key: "kcx-added" });
    } catch { setBusy(false); /* the store has said why */ }
  };
  return (
    <Sheet open onClose={onClose} label={`Add ${who} to ${list.name}`} title={`Add to ${list.name}`} width={460} initialFocus={box}
      footer={<><Button variant="ghost" icon="arrowLeft" className="kcx-foot-left" onClick={onBack} disabled={busy}>Lists</Button><Button onClick={onClose} disabled={busy}>Cancel</Button><Button variant="primary" loading={busy} disabled={state !== "ready" || !adding.length} onClick={() => { void add(); }}>{adding.length > 1 ? `Add ${adding.length}` : "Add"}</Button></>}>
      <form ref={box} tabIndex={-1} className="kcx-form kcx-start" onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey || e.target === box.current)) { e.preventDefault(); void add(); } else escapeTo(onClose, !touched && !busy)(e); }} onSubmit={(e) => { e.preventDefault(); void add(); }}>
        {state === "error" && <p className="kcx-error" role="alert">The list didn't load. <button type="button" className="kcx-link" onClick={retry}>Try again</button></p>}
        {state === "loading" && !rows.length && <Skeleton rows={2} />}
        {state === "ready" && already.length > 0 && (
          <div className="kcx-already">
            <p>{recordIds.length === 1 ? `${who} is already in ${list.name}.` : `${count(already.length, "of these is", "of these are")} already in ${list.name}, so ${already.length === 1 ? "it's" : "they're"} left as ${already.length === 1 ? "it is" : "they are"}.`}</p>
            <Check checked={again} onChange={setAgain}>{recordIds.length === 1 ? "Add it again, as a separate entry" : "Add them again too, as separate entries"}</Check>
          </div>
        )}
        {adding.length > 0 && attrs.length + rest.length > 0 && (
          <>
            {recordIds.length > 1 && <p className="kcx-hint">These go on all {adding.length}.</p>}
            {attrs.map((a) => <ValueField key={a.id} attr={a} layout="stack" value={values[a.id] ?? null} error={errors[a.id]} onChange={(v: Value | null) => { setTouched(true); setValues((x) => ({ ...x, [a.id]: v })); setErrors(({ [a.id]: _, ...others }) => others); }} />)}
            {!all && rest.length > 0 && <Button size="sm" variant="ghost" className="kcx-self" onClick={() => setAll(true)}>Show {count(rest.length, "more detail")}</Button>}
          </>
        )}
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Sheet>
  );
}
