/* What a new record's form asks for, and in what order. Each change saves at once; the form on the right is what people will see. */
import type { ReactNode } from "react";
import type { Attribute, RecordForm } from "../../../../supabase/functions/_shared/crm/types";
import { Button, EmptyState, Pill, Segmented } from "../../../components/primitives";
import { AttrIcon } from "../../kit";
import { Block, Grip, SortList, Switch, count, lower, moved, useInPlace } from "./bits";
import { FORM_MOST, formOf, mustAsk, planOf, type FormPlan } from "./formModel";

export function FormEditor({ title, body, attrs, form, usual, canEdit, onSave, button, heading, action }: {
  title: string; body: ReactNode; attrs: readonly Attribute[]; form: RecordForm | null | undefined;
  /** what's asked while nobody has chosen */ usual: FormPlan; canEdit: boolean; onSave(form: RecordForm | null): Promise<unknown>;
  /** the preview's own title and button */ heading: string; button: string; action?: ReactNode;
}) {
  const [now, put] = useInPlace<RecordForm | null>(form ?? null, onSave);
  const plan = now ? planOf(now, attrs) : usual;
  const { ask } = plan, off = [...plan.rest, ...plan.out];
  const leftOut = plan.out.length > 0;
  // what isn't here to move (a relationship to something that's switched off, or isn't this person's to open) is asked for, or left out, as it was
  const away = (now?.attrs ?? []).filter((x) => !attrs.some((a) => a.id === x.id));
  const save = (a: readonly Attribute[], gone: boolean, rest: readonly Attribute[]) => put({ attrs: [...formOf(a, gone ? rest : []).attrs, ...away] });
  const set = (a: Attribute, on: boolean) => (on ? save([...ask, a], leftOut, off.filter((x) => x.id !== a.id)) : save(ask.filter((x) => x.id !== a.id), leftOut, [...off, a]));
  const row = (a: Attribute, on: boolean, grip: ReactNode) => (
    <div className="kcx-attr">
      {grip}<AttrIcon type={a.type} size={16} /><span className="kcx-attr-title kcx-open" title={a.title.length > 40 ? a.title : undefined}>{a.title}</span>
      <span className="kcx-attr-type">{mustAsk(a) ? <Pill tone="neutral">{a.required ? "Required" : "Always asked"}</Pill> : null}</span>
      <Switch checked={on} disabled={!canEdit || (on && mustAsk(a)) || (!on && ask.length >= FORM_MOST)} label={`Ask for ${a.title}`} onChange={(v) => set(a, v)} />
    </div>
  );
  if (!ask.length && !off.length) return <Block title={title} body={body}><EmptyState size="sm" title="Nothing to ask for yet" body="Add an attribute and it can go on the form." /></Block>;
  return (
    <Block title={title} body={body} action={action}>
      <div className="kcx-formcols">
        <div className="kcx-form">
          <SortList className="kcx-table" items={ask} keyOf={(a) => a.id} nameOf={(a) => a.title} label="Asked for, in this order" disabled={!canEdit} onMove={(from, to) => save(moved(ask, from, to), leftOut, off)}>
            {(a, handle) => row(a, true, canEdit && ask.length > 1 ? <Grip {...handle} /> : null)}
          </SortList>
          {off.length > 0 && (
            <div className="kcx-group">
              <div className="kcx-relate-side"><h3 className="kcx-h3">Not asked at first</h3>
                {canEdit && <Segmented ariaLabel="The rest go" value={leftOut ? "out" : "more"} onChange={(v) => save(ask, v === "out", off)} options={[{ value: "more", label: "Under “more details”" }, { value: "out", label: "Leave them out" }]} />}</div>
              <ul className="kcx-plain kcx-table" aria-label="Not asked at first">{off.map((a) => <li key={a.id}>{row(a, false, null)}</li>)}</ul>
              <p className="kcx-hint">{leftOut ? `Left out of the form, and still there to fill in afterwards.${plan.rest.length ? ` ${plan.rest.map((a) => a.title).join(", ")} ${plan.rest.length === 1 ? "is" : "are"} new, so under “more details” for now.` : ""}` : "One click away on the form, for whoever needs them."}</p>
            </div>
          )}
          {ask.length >= FORM_MOST && <p className="kcx-hint">A form can ask for up to {FORM_MOST}.</p>}
          {canEdit && now && <div className="kcx-acts"><Button size="sm" variant="ghost" onClick={() => put(null)}>Go back to the usual form</Button></div>}
        </div>
        <div className="kcx-formprev" role="img" aria-label={`The form: ${ask.map((a) => a.title).join(", ") || "nothing"}${!leftOut && off.length ? `, then ${count(off.length, "more detail")}` : ""}.`}>
          <b>{heading}</b>
          {ask.slice(0, 12).map((a) => <span key={a.id}><i>{a.title}{a.required ? " *" : ""}</i><em data-tall={a.type === "select" || a.type === "status" ? "" : undefined} /></span>)}
          {ask.length > 12 && <small>and {ask.length - 12} more</small>}
          {plan.rest.length > 0 && <small>Show {count(plan.rest.length, "more detail")}</small>}
          <strong>{button}</strong>
        </div>
      </div>
    </Block>
  );
}
export const newOf = (singular: string): string => `New ${lower(singular)}`;
