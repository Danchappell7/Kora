/* ============================================================
   KANBO CRM: the small form that comes up when a rule needs more before
   a change can be saved (a deal moved to Lost, and no reason yet). It
   asks for exactly that, then saves the move and the details together,
   from the board, the table, a bulk edit or the record's own page.
   ============================================================ */
import { useEffect, useMemo, useRef, useState } from "react";
import type { Attribute, Id, Value, Values } from "../../../../supabase/functions/_shared/crm/types";
import { Button, Sheet } from "../../../components/primitives";
import { useCrm } from "../../data/store";
import { ValueField } from "../../kit";
import { isSend, MOD_ENTER } from "../record/bits";
import { answerTo, completed, needed, unanswered, type Change, type Need } from "./missing";
import { plural } from "./useCollection";

export interface RuleAskProps {
  title: string; changes: Change[];
  /** saves them, with their answers; false when that didn't work and the store has said why (the form stays, with everything in it) */
  onSave(rows: { id: Id; values: Values }[]): Promise<boolean>;
  onCancel?(): void;
  /** the form has gone, and where the keyboard was before it has gone too: put it somewhere */
  onStranded?(): void;
  onClose(): void;
}

/** The attribute as this form asks for it: needed, with the rule's own words under it, and only the options the rule allows. */
const asked = (n: Need, of: string): Attribute => ({
  ...n.attr, required: true, description: [n.why.join(". "), of].filter(Boolean).join(" · ") || n.attr.description,
  ...(n.options ? { config: { ...n.attr.config, options: (n.attr.config.options ?? []).filter((o) => n.options!.includes(o.id)) } } : {}),
});

export function RuleAsk({ title, changes, onSave, onCancel, onStranded, onClose }: RuleAskProps): JSX.Element {
  const crm = useCrm(), form = useRef<HTMLFormElement>(null);
  const [answers, setAnswers] = useState<Values>({}), [bad, setBad] = useState<Record<Id, string>>({}), [tried, setTried] = useState(false), [busy, setBusy] = useState(false);
  const needs = useMemo(() => needed(changes, crm, crm.evalCtx(), answers), [changes, crm, answers]);
  const object = crm.object(changes[0].row.record.objectId), fill = needs.filter((n) => n.must !== "empty"), clear = needs.filter((n) => n.must === "empty");
  const stranded = useRef(onStranded); stranded.current = onStranded;
  useEffect(() => () => { window.setTimeout(() => { if (!document.activeElement || document.activeElement === document.body) stranded.current?.(); }, 0); }, []);
  const leave = () => { onCancel?.(); onClose(); };
  const save = async () => {
    if (busy) return;
    const left = unanswered(needs, answers), first = [...left.map((n) => n.attr.id), ...Object.keys(bad)][0];
    if (first) {
      setTried(true);
      form.current?.querySelector<HTMLElement>(`[data-need="${first}"] :is(input, textarea, button)`)?.focus();
      return;
    }
    setBusy(true);
    if (await onSave(completed(changes, needs, answers)).catch(() => false)) onClose(); else setBusy(false);
  };
  const many = changes.length > 1 && object;
  return (
    <Sheet open onClose={leave} label={title} title={title} width={440}
      footer={<><span className="kcr-grow" /><Button variant="ghost" onClick={leave}>Cancel</Button><Button variant="primary" loading={busy} kbd={MOD_ENTER} onClick={() => void save()}>Save</Button></>}>
      <form ref={form} className="kcr-form" noValidate onSubmit={(e) => { e.preventDefault(); void save(); }} onKeyDown={(e) => { if (isSend(e)) { e.preventDefault(); void save(); } }}>
        <p className="kcr-quiet">{fill.length === 1 ? "Your team asks for one more detail first." : fill.length ? `Your team asks for ${fill.length} more details first.` : "This comes with it."}</p>
        {fill.map((n, i) => (
          <div key={n.attr.id} data-need={n.attr.id}>
            <ValueField attr={asked(n, many ? `For ${n.ids.length === changes.length ? (changes.length === 2 ? "both" : `all ${changes.length}`) : plural(n.ids.length, object)}` : "")} layout="stack" value={answerTo(n, answers)} autoFocus={i === 0}
              error={bad[n.attr.id] ? null : tried && unanswered([n], answers).length ? "Fill this in first." : null}
              onInvalid={(m) => setBad(({ [n.attr.id]: _, ...rest }) => (m ? { ...rest, [n.attr.id]: m } : rest))}
              onChange={(v: Value | null) => setAnswers((a) => ({ ...a, [n.attr.id]: v }))} />
          </div>
        ))}
        {clear.map((n) => <p key={n.attr.id} className="kcr-quiet">{n.attr.title} will be cleared{n.why.length ? ` (${n.why.join(", ")})` : ""}.</p>)}
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Sheet>
  );
}
export default RuleAsk;
