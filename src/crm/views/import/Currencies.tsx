/* Amounts that aren't in the attribute's own currency: how many, and what's to become of them. On the columns, and again on the check. */
import { useId, useRef, useState } from "react";
import { CURRENCIES, formatMoney } from "../../../../supabase/functions/_shared/crm/values";
import { Button, Segmented } from "../../../components/primitives";
import { Sheet } from "../../../components/primitives/kit";
import { count } from "../settings/bits";
import type { Money } from "./amounts";
import { laneTitle, type ColumnPlan, type Lane, type ThroughLane } from "./engine";
import { moneyName, readNumber, type Marks } from "./read";

type Chosen = ColumnPlan["currencies"];
const without = (c: Chosen, code: string): Chosen => { const { [code]: _gone, ...rest } = c ?? {}; return Object.keys(rest).length ? rest : undefined; };

export function Currencies({ title, money, chosen, onChange }: { /** the attribute's */ title: string; money: Money; chosen: Chosen; onChange(c: Chosen): void }) {
  if (!money.other.length) return null;
  // ranges go by their numbers: there's nothing to convert, but it has to be said
  if (money.ranges) return <p className="kcx-hint">{money.other.map((o) => `${count(o.n, "row is", "rows are")} in ${moneyName(o.code)}`).join(" and ")}, and {title} is in {moneyName(money.own)}. They go by their numbers, without converting: “{money.other[0].eg}” goes in as the same range in {moneyName(money.own)}.</p>;
  return <>{money.other.slice(0, 8).map((o) => <One key={o.code} title={title} own={money.own} o={o} how={chosen?.[o.code]} set={(how) => onChange(how === undefined ? without(chosen, o.code) : { ...chosen, [o.code]: how })} />)}</>;
}

function One({ title, own, o, how, set }: { title: string; own: string; o: Money["other"][number]; how: "same" | number | undefined; set(how: "same" | number | undefined): void }) {
  const [rated, setRated] = useState(typeof how === "number"), [raw, setRaw] = useState(typeof how === "number" ? String(how) : "");
  const id = useId(), field = useRef<HTMLInputElement>(null), name = moneyName(o.code), mine = moneyName(own);
  const rateOf = (t: string): number | undefined => { const n = readNumber(t, "."); return n !== null && n > 0 ? n : undefined; };
  const eg = readNumber(o.eg), rate = rateOf(raw);
  return (
    <div className="kcx-foreign">
      <p className="kcx-hint">{count(o.n, "amount is", "amounts are")} in {name}, such as “{o.eg}”. {title} is in {mine}.</p>
      <div className="kcx-inline">
        <select className="kfield" data-size="sm" aria-label={`What to do with the ${name}`} value={rated ? "rate" : how === "same" ? "same" : "empty"} onChange={(e) => {
          const v = e.target.value;
          setRated(v === "rate");
          set(v === "same" ? "same" : v === "rate" ? rate : undefined);
          if (v === "rate") requestAnimationFrame(() => field.current?.focus());
        }}>
          <option value="empty">Leave them empty</option>
          <option value="same">Bring the numbers in as they are</option>
          <option value="rate">Convert them at a rate</option>
        </select>
        {rated && <label className="kcx-rate"><span>1 {o.code} is</span><input ref={field} className="kfield" data-size="sm" inputMode="decimal" autoComplete="off" value={raw} aria-invalid={raw.trim() && !rate ? true : undefined} aria-describedby={id} onChange={(e) => { setRaw(e.target.value); set(rateOf(e.target.value)); }} /><span>{own}</span></label>}
      </div>
      {rated ? <p id={id} className="kcx-hint">{rate ? (eg !== null ? `“${o.eg}” goes in as ${formatMoney(Math.round(eg * rate * 100) / 100, own)}.` : "") : raw.trim() ? "Type the rate as a number, such as 0.79. Until then they're left empty." : "Type a rate. Until then they're left empty."}</p>
        : how === "same" && <p className="kcx-hint">“{o.eg}” goes in as {eg === null ? "it is" : formatMoney(eg, own)}, without converting.</p>}
    </div>
  );
}

/** Amounts with no sign: they don't say what they're in, so the page says what they're taken for. */
export function Unsaid({ money, chosen, onChange }: { money: Money; chosen: string | undefined; onChange(code: string | undefined): void }) {
  const [mine] = useState(money.own), first = [...new Set([mine, "GBP", "USD", "EUR"])], one = money.unsaid === 1;
  if (!money.unsaid && !chosen) return null;
  return (
    <label className="kcx-inline"><span className="kcx-hint">{chosen ? "Kanbo takes amounts that don't say their currency for" : `${count(money.unsaid!, "amount doesn't", "amounts don't")} say ${one ? "its" : "their"} currency. Kanbo takes ${one ? "it" : "them"} for`}</span>
      <select className="kfield" data-size="sm" aria-label="Currency of amounts that don't say" value={chosen ?? mine} onChange={(e) => onChange(e.target.value === mine ? undefined : e.target.value)}>
        {[...first, ...CURRENCIES.filter((c) => !first.includes(c))].map((c) => <option key={c} value={c}>{moneyName(c)}</option>)}
      </select></label>
  );
}

/** The numbers of a column that could be read two ways, by the mark in them. */
export const twoWays = (marks: Marks | undefined): { mark: "." | ","; n: number; eg: string; decimal: boolean }[] =>
  Object.entries(marks ?? {}).flatMap(([k, m]) => (m.sure ? [] : [{ mark: k.slice(-1) as "." | ",", n: m.n, eg: m.eg, decimal: m.decimal }])).sort((a, b) => b.n - a.n);

/** "9.500" is nine and a half, or nine thousand five hundred: only the person knows. */
export function TwoWays({ column, marks, onChange }: { column: ColumnPlan; marks: Marks | undefined; onChange(d: ColumnPlan["decimal"]): void }) {
  const open = twoWays(marks);
  if (!open.length) return null;
  const { mark, eg, decimal } = open[0], plain = eg.replace(/[^\d.,]/g, ""), say = (n: number | null) => (n ?? 0).toLocaleString("en-GB", { maximumFractionDigits: 3 });
  const now = column.decimal ? (column.decimal === mark ? mark : "none") : decimal ? mark : "none";
  return (
    <div className="kcx-inline"><span className="kcx-hint">“{eg}” could be read two ways.</span><Segmented ariaLabel={`What “${eg}” is`} value={now} onChange={(v) => onChange(v as ColumnPlan["decimal"])} options={[{ value: "none", label: say(readNumber(plain, "none")) }, { value: mark, label: say(readNumber(plain, mark)) }]} /></div>
  );
}

/** The same choice, on the check. */
export function CurrencySheet({ lane, money, chosen, onClose, onDone }: { lane: Lane | ThroughLane; money: Money; chosen: Chosen; onClose(): void; onDone(c: Chosen): void }) {
  const [draft, setDraft] = useState<Chosen>(chosen), title = laneTitle(lane);
  return (
    <Sheet open onClose={onClose} label={`Other currencies in ${title}`} title={`Other currencies in ${title}`} width={520}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" onClick={() => onDone(draft)}>Done</Button></>}>
      <div className="kcx-values"><Currencies title={lane.attr.title} money={money} chosen={draft} onChange={setDraft} /></div>
    </Sheet>
  );
}
