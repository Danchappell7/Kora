/* Settings › Rules: what must be filled in, and when. Checked by the database on every save, whoever or whatever makes it. */
import { useMemo, useRef, useState } from "react";
import type { Id, Rule } from "../../../../supabase/functions/_shared/crm/types";
import { countConditions } from "../../../../supabase/functions/_shared/crm/filter";
import { Button, EmptyState, IconButton, Segmented, Sheet } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import { useCrm, useLookups, useRows } from "../../data/store";
import { ObjectIcon, OptionPill, RecordChip, useConfirm } from "../../kit";
import { Block, Field, Note, Switch, count, lower, useSave } from "./bits";
import { RuleWhen } from "./RuleWhen";
import { breaks, canAskFor, hasChoices, neverFires, neverTrue, ruleSentence } from "./rulesModel";

export function RulesSection() {
  const crm = useCrm();
  const toast = useToast();
  const confirm = useConfirm();
  const [busy, save] = useSave();
  const [editing, setEditing] = useState<Rule | "new" | null>(null);
  const ctx = crm.evalCtx();
  const mine = crm.objects.filter((o) => o.enabled && crm.level({ objectId: o.id }) === 3);
  const groups = crm.objects.filter((o) => crm.rules.some((r) => r.objectId === o.id));
  const remove = async (r: Rule) => {
    if (!(await confirm({ title: `Delete “${r.name}”?`, body: "Records can be saved without it from now on.", action: "Delete", danger: true }))) return;
    if (await save((b) => b.deleteRule(r.id).then(() => true))) toast.success("Rule deleted");
  };
  return (
    <Block title="Rules" body="Ask for the right details at the right moment: a value before a deal is won, a reason when it's lost. A change that breaks a rule isn't saved, and Kanbo says what's missing."
      action={crm.rules.length > 0 && mine.length > 0 && <Button variant="primary" size="sm" icon="plus" onClick={() => setEditing("new")}>New rule</Button>}>
      {!crm.rules.length && <EmptyState size="sm" title="No rules yet" body={mine.length ? "For example: when Stage is Won, Value must be filled in." : "People with full access to an object can add them."} action={mine.length > 0 && <Button variant="primary" onClick={() => setEditing("new")}>New rule</Button>} />}
      {groups.map((o) => (
        <div key={o.id} className="kcx-group">
          <h3 className="kcx-h3"><ObjectIcon icon={o.icon} color={o.color} size={16} />{o.plural}</h3>
          <ul className="kcx-plain kcx-table">
            {crm.rules.filter((r) => r.objectId === o.id).map((r) => {
              const can = crm.level({ objectId: o.id }) === 3;
              return (
                <li key={r.id} className="kcx-rule" data-off={r.enabled ? undefined : ""}>
                  <button type="button" className="kcx-open" disabled={!can} onClick={() => setEditing(r)}><strong>{r.name}</strong><span>{ruleSentence(r, ctx)}</span>{neverFires(r.when, ctx) && <span className="kcx-rule-dead">It checks something rules can't see, so it never stops anyone. Open it to put that right.</span>}</button>
                  {can && <><Switch checked={r.enabled} disabled={busy} label={`${r.name} is on`} onChange={(enabled) => { void save((b) => b.saveRule({ id: r.id, enabled })); }} /><IconButton size="sm" icon="trash" label={`Delete ${r.name}`} onClick={() => { void remove(r); }} /></>}
                </li>
              );
            })}
          </ul>
        </div>
      ))}
      {editing && <RuleDialog rule={editing === "new" ? undefined : editing} objects={mine.map((o) => o.id)} onClose={() => setEditing(null)} />}
    </Block>
  );
}

function RuleDialog({ rule, objects, onClose }: { rule?: Rule; objects: Id[]; onClose(): void }) {
  const crm = useCrm();
  const toast = useToast();
  const [busy, save] = useSave();
  const [objectId, setObjectId] = useState<Id>(rule?.objectId ?? crm.object("deals")?.id ?? objects[0]);
  const at = objects.includes(objectId) || rule ? objectId : objects[0];
  const [name, setName] = useState(rule?.name ?? "");
  const [when, setWhen] = useState(rule?.when ?? null);
  const [attributeId, setAttribute] = useState<Id>(rule?.attributeId ?? "");
  const [must, setMust] = useState<Rule["must"]>(rule?.must ?? "filled");
  const [values, setValues] = useState<string[]>(rule?.values ?? []);
  const [tried, setTried] = useState(false);
  const attrs = crm.attrsOf({ objectId: at }).filter(canAskFor);
  const attr = attrs.find((a) => a.id === attributeId);
  const how = must === "one_of" && !hasChoices(attr) ? "filled" : must;
  const draft = { when, attributeId, must: how, values };
  const ctx = crm.evalCtx();
  const { rows, state } = useRows({ objectId: at }), look = useLookups();
  const broken = useMemo(() => (attributeId && !(how === "one_of" && !values.length) ? rows.filter((r) => breaks(r, { when, attributeId, must: how, values }, look.ctx)) : []), [rows, when, attributeId, how, values, look]);
  const object = crm.object(at);
  const bad = !attr ? "Choose what the rule asks for." : how === "one_of" && !values.length ? "Choose at least one option." : null;
  const dead = neverTrue(when, ctx).length > 0;
  const auto = attr ? `${attr.title} ${how === "filled" ? "needed" : how === "empty" ? "left empty" : "limited"}` : "";
  const field = useRef<HTMLSelectElement>(null);

  const put = async () => {
    setTried(true);
    if (bad) { field.current?.focus(); return; }
    if (dead) return;
    const made = await save((b) => b.saveRule({ ...(rule ? { id: rule.id } : {}), objectId: at, name: name.trim() || auto, when: countConditions(when, ctx) ? when : null, attributeId, must: how, values: how === "one_of" ? values : [], enabled: rule?.enabled ?? true }));
    if (made) { toast.success(rule ? "Rule saved" : "Rule is on"); onClose(); }
  };
  return (
    <Sheet open onClose={onClose} label={rule ? `Rule: ${rule.name}` : "New rule"} title={rule ? "Edit rule" : "New rule"} width={600} initialFocus={field}
      footer={<><Button onClick={onClose} disabled={busy}>Cancel</Button><Button variant="primary" loading={busy} onClick={() => { void put(); }}>{rule ? "Save rule" : "Switch it on"}</Button></>}>
      <div className="kcx-form">
        {!rule && <Field label="For">{(p) => <select {...p} className="kfield" value={at} onChange={(e) => { setObjectId(e.target.value); setWhen(null); setAttribute(""); setValues([]); }}>{objects.map((id) => <option key={id} value={id}>{crm.object(id)?.plural}</option>)}</select>}</Field>}
        <div className="kcx-field">
          <span className="kcx-label">When</span>
          <RuleWhen key={at} src={{ objectId: at }} value={when} onChange={setWhen} />
          {!countConditions(when, ctx) && <p className="kcx-hint">With no conditions, it applies to every one of the {lower(object?.plural ?? "records")}.</p>}
          {tried && dead && <p className="kcx-error" role="alert">Put the conditions marked above right first.</p>}
        </div>
        <Field label="Then" error={tried ? bad : null}>{(p) => <select {...p} ref={field} className="kfield" value={attributeId} onChange={(e) => { setAttribute(e.target.value); setValues([]); }}><option value="">Choose an attribute</option>{attrs.map((a) => <option key={a.id} value={a.id}>{a.title}</option>)}</select>}</Field>
        {attr && <Segmented ariaLabel={`${attr.title} must be`} value={how} onChange={setMust} options={[{ value: "filled" as const, label: "must be filled in" }, { value: "empty" as const, label: "must be empty" }, ...(hasChoices(attr) ? [{ value: "one_of" as const, label: "must be one of" }] : [])]} />}
        {attr && how === "one_of" && (
          <div className="kcx-pills" role="group" aria-label={`Allowed for ${attr.title}`}>
            {(attr.config.options ?? []).filter((o) => !o.archived).map((o) => <button key={o.id} type="button" className="kcx-pick" aria-pressed={values.includes(o.id)} onClick={() => setValues((v) => (v.includes(o.id) ? v.filter((x) => x !== o.id) : [...v, o.id]))}><OptionPill option={o} /></button>)}
          </div>
        )}
        <Field label="Name" optional hint="Shown to people when it stops them.">{(p) => <input {...p} className="kfield" value={name} maxLength={80} placeholder={auto || "Value needed to win"} onChange={(e) => setName(e.target.value)} />}</Field>
        {attr && !bad && !dead && (
          <Note tone={broken.length ? "warn" : "info"}>
            <p>{ruleSentence(draft, ctx)}</p>
            {state === "ready" && look.state() === "ready" && (broken.length
              ? <p>{count(broken.length, `of the ${lower(object?.plural ?? "records")} breaks`, `of the ${lower(object?.plural ?? "records")} break`)} it now. They stay as they are, and can be changed elsewhere, but need this put right the next time it matters.</p>
              : <p>None of the {count(rows.length, lower(object?.singular ?? "record"), lower(object?.plural ?? "records"))} here break it.</p>)}
            {broken.length > 0 && <div className="kcx-pills">{broken.slice(0, 5).map((r) => <RecordChip key={r.record.id} id={r.record.id} />)}{broken.length > 5 && <span className="kcx-hint">and {broken.length - 5} more</span>}</div>}
          </Note>
        )}
      </div>
    </Sheet>
  );
}
