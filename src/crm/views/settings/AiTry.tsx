/* An AI attribute, tried on a few real records before it's let loose on all of them. The answers are written where they belong, as they would be from a table. */
import { useMemo, useState } from "react";
import type { Attribute, Id, Row, Value } from "../../../../supabase/functions/_shared/crm/types";
import { formatValue, isEmpty } from "../../../../supabase/functions/_shared/crm/values";
import { Button } from "../../../components/primitives";
import { useCrm, useWrong } from "../../data/store";
import { OptionPill, RecordAvatar } from "../../kit";
import { count, lower } from "./bits";
import { valueIn } from "./attributeModel";

const FEW = 3;
/** The server's own limits for one go (serverAi.ts): looking on the web takes longer. */
const MOST = { research: 40, other: 200 };
const keyOf = (r: Row): Id => r.entry?.id ?? r.record.id;

/** Records without an answer first, the ones with most to read before the rest: the fairest test. */
export function samplesFor(rows: readonly Row[], attr: Pick<Attribute, "id" | "listId">): Row[] {
  const known = (r: Row) => Object.values(r.record.values).reduce<number>((n, v) => n + (isEmpty(v ?? null) ? 0 : 1), 0);
  return rows.map((r) => ({ r, empty: isEmpty(valueIn(r, attr) ?? null), n: known(r) })).sort((a, b) => Number(b.empty) - Number(a.empty) || b.n - a.n).map((x) => x.r);
}

export function AiTry({ attr, rows, ready, dirty, save, noun }: {
  attr: Attribute; rows: Row[]; ready: boolean;
  /** what's on screen isn't what's saved: trying it saves it first */
  dirty: boolean; save(): Promise<Attribute | null>;
  noun: { one: string; many: string };
}) {
  const crm = useCrm();
  // chosen once: the answers coming back mustn't reshuffle them
  const [from, setFrom] = useState(0);
  const [order, setOrder] = useState<Id[] | null>(null);
  const pool = useMemo(() => samplesFor(rows, attr), [rows, attr]);
  const sample = (order ? order.map((id) => rows.find((r) => keyOf(r) === id)).filter((r): r is Row => !!r) : pool.slice(from, from + FEW));
  const [busy, setBusy] = useState<"few" | "all" | null>(null);
  const [got, setGot] = useState<Map<Id, Value | null> | null>(null);
  const [said, setSaid] = useWrong<{ ok: boolean; text: string } | null>(null);
  const ctx = crm.evalCtx();
  const most = attr.config.ai?.kind === "research" ? MOST.research : MOST.other;
  const empty = pool.filter((r) => isEmpty(valueIn(r, attr) ?? null) && !(got?.has(keyOf(r)) && !isEmpty(got.get(keyOf(r)) ?? null)));

  const run = async (these: Row[], what: "few" | "all") => {
    if (busy || !these.length) return;
    setBusy(what); setSaid(null);
    if (what === "few") setOrder(these.map(keyOf));
    try {
      const a = dirty ? await save() : attr;
      if (!a) return;
      const r = await crm.backend.fillAttribute(a.id, these.map((x) => ({ recordId: x.record.id, ...(a.listId && x.entry ? { entryId: x.entry.id } : {}) })));
      if (what === "few") {
        const now = new Map<Id, Value | null>();
        if (a.listId) for (const x of these) { const e = (await crm.backend.entriesOfRecord(x.record.id)).find((y) => y.id === x.entry?.id); if (x.entry) now.set(x.entry.id, e?.values[a.id] ?? null); }
        else for (const x of await crm.backend.recordsById(these.map((y) => y.record.id))) now.set(x.id, x.values[a.id] ?? null);
        setGot(now);
        setSaid(r.failed ? { ok: r.done > 0, text: `${r.done ? `${count(r.done, "answer")}. ` : ""}${r.failed} couldn't be filled: there wasn't enough to go on.` } : { ok: true, text: "Not right? Change the instruction and try again." });
      } else setSaid({ ok: true, text: `Filled ${count(r.done, noun.one, noun.many)}.${r.failed ? ` There wasn't enough to go on for ${r.failed}.` : ""}` });
    } catch (e) { setSaid({ ok: false, text: e instanceof Error && e.message ? e.message : "That didn't work. Try again in a moment." }); } finally { setBusy(null); }
  };

  if (!rows.length) return <div className="kcx-field"><span className="kcx-label">Try it</span><p className="kcx-hint">{ready ? `Add ${lower(noun.one)} records to try it on.` : `Loading ${noun.many} to try it on…`}</p></div>;
  const face = (r: Row) => {
    const v = got?.has(keyOf(r)) ? got.get(keyOf(r))! : valueIn(r, attr) ?? null;
    if (busy === "few") return <span className="kcx-empty">Working…</span>;
    if (isEmpty(v)) return <span className="kcx-empty">{got ? "No answer" : "Empty"}</span>;
    const option = attr.type === "select" && typeof v === "string" ? attr.config.options?.find((o) => o.id === v) : undefined;
    return option ? <OptionPill option={option} /> : formatValue(attr, v, ctx);
  };
  const some = sample.some((r) => !got && !isEmpty(valueIn(r, attr) ?? null));
  return (
    <div className="kcx-field kcx-try" role="group" aria-label="Try it on real records">
      <span className="kcx-label">Try it on real {noun.many}</span>
      <table className="kcx-mini" aria-label="Its answers"><tbody>
        {sample.map((r) => <tr key={keyOf(r)}><th scope="row"><span className="kcx-rowname"><RecordAvatar record={r.record} size={16} />{r.record.name || "No name"}</span></th><td className="kcx-answer">{face(r)}</td></tr>)}
      </tbody></table>
      <div className="kcx-acts">
        <Button size="sm" icon="sparkles" loading={busy === "few"} disabled={!!busy} onClick={() => { void run(sample, "few"); }}>{dirty ? "Save and try it" : got ? "Try it again" : "Try it"}</Button>
        {pool.length > FEW && <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => { setOrder(null); setGot(null); setSaid(null); setFrom((n) => (n + FEW >= pool.length ? 0 : n + FEW)); }}>Others</Button>}
        {got && !dirty && empty.length > 0 && <Button size="sm" variant="ghost" loading={busy === "all"} disabled={!!busy} onClick={() => { void run(empty.slice(0, most), "all"); }}>{empty.length > most ? `Fill the next ${most}` : `Fill the other ${empty.length}`}</Button>}
      </div>
      <p className={said && !said.ok ? "kcx-error" : "kcx-hint"} role="status">{said?.text ?? (some ? "This writes over what's there now on these records." : "The answers are kept on these records.")}</p>
    </div>
  );
}
