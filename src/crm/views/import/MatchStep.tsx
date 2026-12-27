/* Step 3: how to recognise what's already here, and what to do about gaps. */
import { useState } from "react";
import type { AttrType, Attribute, Id, Value } from "../../../../supabase/functions/_shared/crm/types";
import { Button, IconButton } from "../../../components/primitives";
import { ValueField } from "../../kit";
import { isDerived } from "../settings/attributeModel";
import { Choices, Field, lower } from "../settings/bits";
import { matchChoices, type ImportEnv, type ImportOptions, type Plan } from "./engine";

/** "Email addresses" holds several; a row is recognised by one of them. */
const ONE_OF: Partial<Record<AttrType, string>> = { email: "email address", phone: "phone number", domain: "domain" };
const single = (a: Attribute): string => (a.multi && ONE_OF[a.type]) || lower(a.title);

export function MatchStep({ env, plan, options, onOptions, onBack, onNext }: { env: ImportEnv; plan: Plan; options: ImportOptions; onOptions(o: ImportOptions): void; onBack(): void; onNext(): void }) {
  const one = lower(env.object.singular), many = lower(env.object.plural);
  const choices = matchChoices(plan);
  const set = (p: Partial<ImportOptions>) => onOptions({ ...options, ...p });
  const by = choices.find((c) => (typeof c === "string" ? c : c.id) === options.match);
  const byWords = !by ? "" : by === "$name" ? "name" : typeof by === "string" ? "record ID" : single(by);
  // attributes that hold several values, apart from the one rows are matched by (that one always gains)
  const lists = plan.lanes.filter((l) => l.scope === "object" && !l.isNew && l.attr.multi && l.attr.id !== options.match).map((l) => l.attr);
  const several = options.several ?? (options.match === "$record_id" ? "replace" : "add");
  const couldMatch = env.attrs.filter((a) => a.unique && !a.archived && !plan.lanes.some((l) => l.attr.id === a.id));

  const linkedOne = [...new Set(plan.through.map((l) => lower(l.object.singular)))].join(" or "), linkedTitles = [...new Set(plan.through.map((l) => lower(l.attr.title)))];

  // attributes the file doesn't fill: required ones and ones Kanbo fills in by itself ask, others can be added
  const filled = new Set(plan.lanes.map((l) => l.attr.id));
  const open = (list: Attribute[]) => list.filter((a) => !filled.has(a.id) && !isDerived(a) && !a.archived);
  const must = (a: Attribute) => a.required && !isDerived(a) && a.type !== "name" && a.slug !== "name";
  const usual = (a: Attribute) => a.defaultValue !== null && a.defaultValue !== undefined && a.defaultValue !== false && !isDerived(a);
  // ...even when the file has a column for it: some of its cells may be empty
  const withMust = (list: Attribute[]) => { const o = open(list); return [...o, ...list.filter((a) => (must(a) || usual(a)) && !a.archived && !o.includes(a))]; };
  const mine = withMust(env.attrs), entry = withMust(env.listAttrs);
  const [extra, setExtra] = useState<Id[]>(() => Object.entries({ ...options.fixed, ...options.fixedEntry }).flatMap(([id, v]) => (v === null ? [] : [id])));
  const shown = [...entry, ...mine].filter((a) => must(a) || extra.includes(a.id));
  const rest = [...entry, ...mine].filter((a) => !shown.includes(a) && a.type !== "name" && !a.unique && a.slug !== "name");
  const put = (a: Attribute, v: Value | null | undefined) => {
    const slot = a.listId ? "fixedEntry" : "fixed";
    const { [a.id]: _gone, ...others } = options[slot];
    // (nothing, for one that's usually filled in, has to be said)
    set({ [slot]: v === null || v === undefined ? (usual(a) ? { ...others, [a.id]: null } : others) : { ...others, [a.id]: v } });
  };
  const missing = options.match && options.mode === "update" ? [] : shown.filter((a) => must(a) && ((a.listId ? options.fixedEntry : options.fixed)[a.id] ?? null) === null);

  return (
    <div className="kcx-form kcx-step">
      <Choices<string> label={`Tell which rows are ${many} you already have by`} value={options.match ?? "none"} onChange={(v) => set({ match: v === "none" ? null : v })} options={[
        ...choices.map((c) => (c === "$name" ? { value: c, title: "Name", body: `A row with the same name is the same ${one}, unless its ${env.object.slug === "people" ? "email or company" : env.object.slug === "companies" ? "domain" : "company"} says otherwise.` } : typeof c === "string" ? { value: c, title: "Record ID", body: "The surest way, from a file you exported from Kanbo." } : !c.unique ? { value: c.id, title: c.title, body: `Only a row with the same ${single(c)} is the same ${one}. For files where names and addresses may have changed.` } : { value: c.id, title: c.title, body: `A row with the same ${single(c)} is the same ${one}. So is one with the same name, if the ${one} here has no ${single(c)} yet.` })),
        { value: "none", title: "Don't look", body: choices.length ? `Every row makes a new ${one}, even one you already have.` : `Every row makes a new ${one}.` },
      ]} />
      {plan.oldLane && options.match && options.match !== "$record_id" && options.match !== plan.oldLane.attr.id && <p className="kcx-hint">The IDs {many} had where this file came from are looked at first. They're kept in {plan.oldLane.attr.title}, so importing the file again finds the ones it made.</p>}
      {!choices.length && couldMatch.length > 0 && <p className="kcx-hint">To update {many} you already have, the file needs a column with {couldMatch.slice(0, 2).map((a) => lower(a.title)).join(" or ")}.</p>}

      {options.match && (
        <>
          <Choices<ImportOptions["mode"]> label="Then" value={options.mode} onChange={(mode) => set({ mode })} options={[
            { value: "both", title: "Update the ones you have, add the rest", body: "What most imports want." },
            { value: "create", title: "Only add new ones", body: `Rows whose ${byWords || "value"} is already here are skipped, and nothing existing changes.` },
            { value: "update", title: "Only update the ones you have", body: "Rows Kanbo doesn't recognise are skipped." },
          ]} />
          {options.mode !== "create" && lists.length > 0 && <Choices<"add" | "replace"> label={`For ${lists.slice(0, 2).map((a) => lower(a.title)).join(" and ")}${lists.length > 2 ? ` and ${lists.length - 2} more` : ""}, which hold several values`} value={several} onChange={(v) => set({ several: v })} options={[{ value: "add", title: "Add the file's to what's there" }, { value: "replace", title: "Put the file's in place of what's there" }]} />}
          {options.mode !== "create" && <Choices<ImportOptions["emptyCells"]> label="When a cell is empty" value={options.emptyCells} onChange={(emptyCells) => set({ emptyCells })} options={[{ value: "keep", title: "Keep what's there" }, { value: "clear", title: "Clear it", body: "For files that are the whole truth, such as an export you've edited." }]} />}
        </>
      )}
      {plan.through.length > 0 && <Choices<NonNullable<ImportOptions["linked"]>> label={`When a ${linkedOne} is here already, and the file has its ${linkedTitles.slice(0, 3).join(", ")}${linkedTitles.length > 3 ? ` and ${linkedTitles.length - 3} more` : ""}`} value={options.linked ?? "fill"} onChange={(linked) => set({ linked })} options={[{ value: "fill", title: "Fill in what it doesn't have", body: "What's there stays." }, { value: "replace", title: "Put the file's in place of what's there" }, { value: "leave", title: "Leave it alone", body: "Only ones this import makes get it." }]} />}
      {env.listId && <Choices<ImportOptions["already"]> label={`When a ${one} is already in the list`} value={options.already} onChange={(already) => set({ already })} options={[{ value: "update", title: "Update its entry" }, { value: "again", title: "Add it again", body: "For lists where the same one can appear more than once." }]} />}
      <Choices<ImportOptions["onBad"]> label="When a value can't be read, such as “soon” in a date" value={options.onBad} onChange={(onBad) => set({ onBad })} options={[{ value: "blank", title: "Leave it empty and keep the row", body: "You get a file of what was left out at the end." }, { value: "row", title: "Leave the whole row out" }]} />

      {(shown.length > 0 || rest.length > 0) && (
        <div className="kcx-field">
          <span className="kcx-label">When a new row doesn't say</span>
          {shown.map((a) => (
            <div key={a.id} className="kcx-fixed">
              <ValueField attr={a} layout="stack" value={(a.listId ? options.fixedEntry : options.fixed)[a.id] ?? null} onChange={(v: Value | null) => put(a, v)} />
              {!must(a) && <IconButton size="sm" icon="x" label={`Don't set ${a.title}`} onClick={() => { put(a, null); setExtra((x) => x.filter((id) => id !== a.id)); }} />}
            </div>
          ))}
          {rest.length > 0 && <Field label="Set another" optional hint="For what the file doesn't say, such as who owns them or where they came from.">{(p) => <select {...p} className="kfield kcx-narrow" value="" onChange={(e) => setExtra((x) => [...x, e.target.value])}><option value="">Choose an attribute</option>{rest.map((a) => <option key={a.id} value={a.id}>{a.title}</option>)}</select>}</Field>}
          {missing.length > 0 && <p className="kcx-hint">{missing.map((a) => a.title).join(" and ")} {missing.length === 1 ? "is" : "are"} required. New rows without {missing.length === 1 ? "it" : "them"} in the file can't be saved.</p>}
        </div>
      )}
      <div className="kcx-step-foot"><Button size="lg" onClick={onBack}>Back</Button><Button variant="primary" size="lg" iconRight="arrowRight" onClick={onNext}>Next: check</Button></div>
    </div>
  );
}
