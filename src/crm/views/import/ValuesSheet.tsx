/* Everything one column says, once each: put a value right here and it's right in every row that has it. */
import { useId, useMemo, useRef, useState } from "react";
import { OPTION_COLORS, type AttrOption, type Id, type Value } from "../../../../supabase/functions/_shared/crm/types";
import { findOption, formatValue } from "../../../../supabase/functions/_shared/crm/values";
import { Button, Icon, IconButton } from "../../../components/primitives";
import { Sheet } from "../../../components/primitives/kit";
import { useCrm, useRecordNames } from "../../data/store";
import { OptionPill, PickList, Pop, RecordPicker, useConfirm, type PickItem } from "../../kit";
import { Note, count, lower, nf } from "../settings/bits";
import { canAddOptions, laneTitle, readValue, valuesOf, type FileTable, type FileValue, type ImportEnv, type Lane, type Replacement, type ThroughLane } from "./engine";

const MOST = 1000, PAGE = 100;
type Draft = Record<string, Replacement & { /** as it was typed */ raw?: string; error?: string }>;

export function ValuesSheet({ table, col, lane, env, said, onClose, onDone }: {
  table: FileTable; col: number; lane: Lane | ThroughLane; env: ImportEnv;
  /** what the check found wrong, by value */ said?: ReadonlyMap<string, string>;
  onClose(): void; onDone(r: Record<string, Replacement> | undefined): void;
}) {
  const crm = useCrm(), confirm = useConfirm(), uid = useId();
  const plan = lane.cols.find((c) => c.col === col)!.plan;
  const [all] = useState(() => valuesOf(table, col, lane, env, said));
  const [draft, setDraft] = useState<Draft>(() => ({ ...plan.replacements }));
  const [find, setFind] = useState(""), [many, setMany] = useState(PAGE);
  const first = useRef<HTMLInputElement>(null);
  const listed = all.slice(0, MOST), q = find.trim().toLowerCase();
  const seen = q ? listed.filter((v) => v.text.toLowerCase().includes(q)) : listed;
  const bad = all.filter((v) => v.error && !draft[v.text]), wrong = Object.values(draft).filter((d) => d.error).length;
  const set = (text: string, d: Draft[string] | null) => setDraft((was) => { const { [text]: _gone, ...rest } = was; return d ? { ...rest, [text]: d } : rest; });
  const done = () => {
    const out = Object.fromEntries(Object.entries(draft).map(([k, { raw: _r, error: _e, ...r }]) => [k, r as Replacement]));
    onDone(Object.keys(out).length ? out : undefined);
  };
  const [began] = useState(draft);
  const away = async () => {
    const keys = new Set([...Object.keys(began), ...Object.keys(draft)]), n = [...keys].filter((k) => began[k] !== draft[k]).length;
    if (!n || (await confirm({ title: `Leave ${count(n, "change")} behind?`, body: "The values stay as they were before you opened this.", action: "Leave them", cancel: "Keep editing" }))) onClose();
  };
  const end = useRef<HTMLButtonElement>(null);
  // (the button goes once it's pressed, so on to the next thing)
  const empty = () => { setDraft((was) => ({ ...was, ...Object.fromEntries(bad.map((v) => [v.text, { value: null }])) })); end.current?.focus(); };
  return (
    <Sheet open onClose={() => void away()} label={`Values in ${table.headers[col]}`} title={`Values in ${table.headers[col]}`} width={640} initialFocus={listed.length > 8 ? first : undefined}
      footer={<><Button onClick={() => void away()}>Cancel</Button><Button ref={end} variant="primary" disabled={wrong > 0} onClick={done}>Done</Button></>}>
      <div className="kcx-values">
        <p className="kcx-body">{count(all.length, "different value")}, going to {laneTitle(lane)}. What you choose here applies to every row that says the same. The file itself doesn't change.</p>
        {bad.length > 0 && <Note tone="warn"><p>{count(bad.length, "value")} can't be used as {bad.length === 1 ? "it is" : "they are"}.</p><div className="kcx-acts"><Button size="sm" onClick={empty}>Leave {bad.length === 1 ? "it" : "them all"} empty</Button></div></Note>}
        {listed.length > 8 && <div className="kcx-values-find"><Icon name="search" size={14} /><input ref={first} type="search" className="kfield" data-size="sm" aria-label="Find a value" placeholder="Find a value" value={find} onChange={(e) => { setFind(e.target.value); setMany(PAGE); }} /></div>}
        {!all.length && <p className="kcx-hint">This column is empty.</p>}
        {q && !seen.length && <p className="kcx-hint">No value has “{find.trim()}” in it.</p>}
        <ul className="kcx-plain kcx-values-list" aria-label="Values">
          {seen.slice(0, many).map((v, i) => {
            const d = draft[v.text];
            return (
              <li key={v.text} data-bad={(v.error && !d) || d?.error ? "" : undefined}>
                <div className="kcx-value-from"><span title={v.text.length > 60 ? v.text : undefined}>{v.text}</span><span className="kcx-hint">{count(v.count, "row")}</span></div>
                <Icon name="arrowRight" size={14} sw={1.5} className="kcx-col-arrow" />
                <div className="kcx-value-to">
                  <Stand v={v} d={d} lane={lane} env={env} crm={crm} set={(x) => set(v.text, x)} plan={plan} errId={`${uid}${i}`} />
                  {d?.error ? <p id={`${uid}${i}`} className="kcx-error" role="alert">{d.error}</p> : v.error && !d ? <p className="kcx-hint">{v.error}</p> : null}
                </div>
                {d ? <IconButton size="sm" icon="undo" label={`Put ${v.text.slice(0, 40)} back as it was`} onClick={() => set(v.text, null)} /> : <span className="kcx-value-gap" />}
              </li>
            );
          })}
        </ul>
        {seen.length > many && <Button size="sm" variant="ghost" onClick={() => setMany((n) => n + PAGE * 2)}>Show more ({nf(seen.length - many)} left)</Button>}
        {all.length > MOST && <p className="kcx-hint">These are the {nf(MOST)} that matter most, of {nf(all.length)}. The others go in as they are.</p>}
        {wrong > 0 && <p className="kcx-hint" role="status">{count(wrong, "value")} you typed can't be read yet.</p>}
      </div>
    </Sheet>
  );
}

const PICKED = new Set(["select", "status", "user", "checkbox", "record"]);
function Stand({ v, d, lane, env, crm, plan, set, errId }: { /** where the message under it is */ errId: string; v: FileValue; d?: Draft[string]; lane: Lane | ThroughLane; env: ImportEnv; crm: ReturnType<typeof useCrm>; plan: Lane["cols"][number]["plan"]; set(d: Draft[string] | null): void }) {
  const { attr } = lane;
  if (PICKED.has(attr.type)) return <Picked v={v} d={d} lane={lane} env={env} set={set} />;
  // everything else is read from words, so it's put right in words. Nothing there: left empty.
  const words = attr.type === "name" || attr.type === "location";
  const type = (raw: string) => {
    const t = raw.trim();
    if (raw === v.text && !v.error) return set(null);
    if (!t) return set({ value: null, raw });
    if (words || attr.type === "text") return set({ value: t, raw });
    // typed here, not in the file: "1.234" is what it is anywhere else in Kanbo
    const r = readValue({ ...attr, multi: false }, t, { ...plan, decimal: ".", marks: undefined }, env);
    set("error" in r ? { value: null, raw, error: r.error } : { value: r.value, raw });
  };
  const show = (x: Value) => (typeof x === "string" ? (attr.type === "date" || attr.type === "timestamp" ? formatValue(attr, x, crm.evalCtx()) : x) : formatValue({ ...attr, multi: false }, x, crm.evalCtx()));
  const raw = d ? d.raw ?? (d.value === null || d.value === undefined ? "" : show(d.value)) : v.text;
  const read = d ? (d.error ? null : d.value ?? null) : v.value;
  const said = !words && attr.type !== "text" && read !== null && read !== undefined ? show(read) : "";
  return (
    <>
      <input className="kfield" data-size="sm" aria-label={`What ${v.text.slice(0, 60)} should be`} aria-invalid={d?.error ? true : undefined} aria-describedby={d?.error ? errId : undefined} placeholder="Left empty" value={raw} onChange={(e) => type(e.target.value)} />
      {said && said !== raw.trim() && <span className="kcx-hint">Read as {said}</span>}
    </>
  );
}

function Picked({ v, d, lane, env, set }: { v: FileValue; d?: Draft[string]; lane: Lane; env: ImportEnv; set(d: Draft[string] | null): void }) {
  const { attr } = lane, choice = attr.type === "select" || attr.type === "status";
  const [open, setOpen] = useState<"list" | "record" | null>(null), [q, setQ] = useState("");
  const btn = useRef<HTMLButtonElement>(null), id = useId();
  const fresh = [...lane.newOptions.values()], options = (attr.config.options ?? []).filter((o) => !o.archived);
  const ids = Array.isArray(d?.value) ? d!.value as Id[] : [], names = useRecordNames(ids);
  const mayAdd = choice && (lane.isNew || canAddOptions(env, attr));
  const other = attr.type === "record" ? env.objectOf(attr.config.objects?.[0] ?? "") : undefined;
  const now = (): { key: string; face: JSX.Element } => {
    if (d?.option) return { key: `new:${d.option.title}`, face: <><OptionPill option={{ title: d.option.title, color: d.option.color }} /><em className="kcx-new">new</em></> };
    if (d && (d.value === null || d.value === undefined)) return { key: "empty", face: <span className="kcx-quiet">Left empty</span> };
    const val = d ? d.value : v.value;
    if (choice) { const o = d ? findOption(attr, String(val)) : v.fresh ?? (val ? findOption(attr, String(val)) : undefined); return o ? { key: d ? o.id : "as-is", face: <><OptionPill option={o as AttrOption} />{!d && v.fresh && <em className="kcx-new">new</em>}</> } : { key: "as-is", face: <span className="kcx-quiet">Choose an option</span> }; }
    if (attr.type === "user") { const m = env.members.find((x) => x.id === val); return { key: d ? String(val) : "as-is", face: m ? <span>{m.name}</span> : <span className="kcx-quiet">Choose a teammate</span> }; }
    if (attr.type === "checkbox") return { key: d ? String(val) : "as-is", face: val === null || val === undefined ? <span className="kcx-quiet">Choose yes or no</span> : <span>{val ? "Yes" : "No"}</span> };
    return d ? { key: "record", face: <span>{ids.map((id) => names.get(id)?.name ?? "…").join(", ")}</span> } : { key: "as-is", face: v.error ? <span className="kcx-quiet">Choose {other ? `a ${lower(other.singular)}` : "a record"}</span> : <span>As it is</span> };
  };
  const at = now();
  const items = useMemo((): PickItem[] => {
    if (!open) return [];
    const typed = q.trim(), title = (typed || v.text).slice(0, 200), has = [...options, ...fresh].some((o) => o.title.trim().toLowerCase() === title.toLowerCase());
    return [
      ...(v.error ? [] : [{ id: "as-is", label: attr.type === "record" ? "As it is" : `As it is: ${v.fresh?.title ?? (choice ? findOption(attr, String(v.value))?.title : undefined) ?? v.text}`, on: at.key === "as-is", lead: <Icon name="check" size={14} /> }]),
      { id: "empty", label: "Leave empty", on: at.key === "empty", lead: <Icon name="x" size={14} /> },
      ...(mayAdd && !has ? [{ id: "new", label: `New option “${title}”`, lead: <Icon name="plus" size={14} />, always: true, on: at.key === `new:${title}` }] : []),
      ...options.map((o) => ({ id: `o:${o.id}`, label: o.title, content: <OptionPill option={o} />, group: "Options", on: at.key === o.id })),
      ...fresh.map((o) => ({ id: `f:${o.id}`, label: o.title, content: <OptionPill option={o} />, group: "New with this import", on: at.key === `new:${o.title}` })),
      ...(attr.type === "user" ? env.members.map((m) => ({ id: `o:${m.id}`, label: m.name, keywords: m.email, group: "Teammates", on: at.key === m.id })) : []),
      ...(attr.type === "checkbox" ? [{ id: "o:true", label: "Yes", on: at.key === "true" }, { id: "o:false", label: "No", on: at.key === "false" }] : []),
      ...(other ? [{ id: "find", label: `Choose ${/^[aeiou]/i.test(other.singular) ? "an" : "a"} ${lower(other.singular)} that's here`, lead: <Icon name="search" size={14} />, always: true, on: at.key === "record" }] : []),
    ];
  }, [open, q, at.key]);   // eslint-disable-line react-hooks/exhaustive-deps
  const pick = (id: string) => {
    if (id === "find") { setOpen("record"); return; }
    setOpen(null); setQ(""); btn.current?.focus();
    if (id === "as-is") return set(null);
    if (id === "empty") return set({ value: null });
    if (id === "new") { const title = (q.trim() || v.text).slice(0, 200); return set({ option: { title, color: OPTION_COLORS[(options.length + fresh.length) % OPTION_COLORS.length] } }); }
    if (id.startsWith("f:")) { const o = fresh.find((x) => x.id === id.slice(2)); return o && set({ option: { title: o.title, color: o.color } }); }
    const x = id.slice(2);
    set({ value: attr.type === "checkbox" ? x === "true" : x });
  };
  return (
    <>
      <button ref={btn} type="button" className="kcx-target-btn" aria-haspopup="listbox" aria-expanded={open !== null} id={id} aria-label={`What ${v.text.slice(0, 60)} should be:`} aria-labelledby={`${id} ${id}v`} onClick={() => setOpen("list")}><span id={`${id}v`}>{at.face}</span><Icon name="chevronDown" size={14} sw={1.75} /></button>
      <Pop open={open === "list"} anchorRef={btn} onClose={() => { setOpen(null); setQ(""); }} label={`What ${v.text} should be`} align="start" minWidth={260} fitAnchor>
        <PickList label="What it should be" placeholder={choice ? "Find or add an option" : "Find"} items={items} query={q} onQuery={setQ} ownFilter searchable={attr.type !== "checkbox" && attr.type !== "record"} startAt={at.key === "empty" ? "empty" : undefined} onPick={(i) => pick(i.id)} onTab={() => setOpen(null)} />
      </Pop>
      {other && <RecordPicker objectIds={attr.config.objects ?? []} multi={attr.multi} value={ids} open={open === "record"} anchorRef={btn} onClose={() => setOpen(null)} onChange={(x) => set(x.length ? { value: x } : null)} />}
    </>
  );
}
/** "Values", with how many have been changed. */
export const changedCount = (r?: Record<string, Replacement>): number => Object.keys(r ?? {}).length;
