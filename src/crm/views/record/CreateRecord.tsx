/* ============================================================
   KANBO CRM: a new record. The few details that matter, the rest one
   click away, and a word if it looks like one that's here already. Which
   ones, and in what order, is the workspace's to choose (Settings, New
   record). Into a list: the list's own details too.
   ⌘Enter makes it; "Make another" keeps the form open.
   ============================================================ */
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import type { Attribute, CrmRecord, Id, NameValue, RecordForm, Value, Values } from "../../../../supabase/functions/_shared/crm/types";
import { domainOf, workDomain } from "../../../../supabase/functions/_shared/crm/sync";
import { isEmpty, personName } from "../../../../supabase/functions/_shared/crm/values";
import { Button, EmptyState, Icon, IconButton, Sheet, Toggle } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import { CrmError, newUuid } from "../../data/backend";
import { useCrm } from "../../data/store";
import { mayAddBack, Menu, ObjectIcon, RecordChip, useConfirm, useEscape } from "../../kit";
import { crmPath, go } from "../../router";
import { isSend, MOD_ENTER } from "./bits";
import { clip, isoDay, plural } from "./dates";
import { duplicateQueries, likelyDuplicates, typedName, type Likely } from "./duplicates";
import { FormField } from "./FormField";
import { planOf } from "../settings/formModel";
import { isNameAttr } from "./pageConfig";

export interface CreateRecordProps { objectId?: Id; values?: Values; listId?: Id; entryValues?: Values; onClose(): void; onCreated?(r: CrmRecord): void; /** filled in from a business card: what of it is left over (ScanCard.tsx) */ card?: string[] }

const LAST = "kanbo-crm-last-object";
const listOf = (v: Value | null | undefined): string[] => (Array.isArray(v) ? v : typeof v === "string" && v ? [v] : []);
const FIRST: Record<string, string[]> = {
  people: ["email_addresses", "company", "job_title", "phone_numbers"], companies: ["domains", "owner", "categories"], deals: ["stage", "value", "associated_company", "associated_people", "owner", "close_date"],
};
const CAN_FILL = (a: Attribute) => !a.archived && !["formula", "interaction", "strength"].includes(a.type) && !(a.config.ai && a.type !== "select");

/** The form's fields when nobody has chosen them: the ones to show at once, and the rest. */
export function formFields(slug: string, attrs: Attribute[], preset: Values): { first: Attribute[]; rest: Attribute[] } {
  const can = attrs.filter(CAN_FILL);
  const lead = FIRST[slug] ?? [];
  const isFirst = (a: Attribute) => isNameAttr(a) || a.required || lead.includes(a.slug) || !isEmpty(preset[a.id]);
  let first = can.filter(isFirst);
  // an object of your own: its first few
  if (!lead.length) first = [...first, ...can.filter((a) => !first.includes(a)).slice(0, Math.max(0, 5 - first.length))];
  const order = (a: Attribute) => (isNameAttr(a) ? -2 : a.required ? -1 : lead.includes(a.slug) ? lead.indexOf(a.slug) : 50 + a.position);
  return { first: [...first].sort((a, b) => order(a) - order(b)), rest: can.filter((a) => !first.includes(a)) };
}
/** A list's own fields: the ones its form asks for, or all of them. */
export function entryFields(attrs: Attribute[], form: RecordForm | null | undefined, preset: Values): { first: Attribute[]; rest: Attribute[] } {
  if (!form) return { first: attrs.filter(CAN_FILL), rest: [] };
  const { ask, rest } = planOf(form, attrs, preset);
  return { first: ask, rest };
}
/** A board needs a column to land in: the first stage, when the list has no other default. */
export function startEntry(attrs: Attribute[], preset: Values, me: Id): Values {
  const out = startValues(attrs, preset, me), stage = attrs.find((a) => a.type === "status" && !a.archived), first = stage?.config.options?.find((o) => !o.archived);
  return stage && first && isEmpty(out[stage.id]) ? { ...out, [stage.id]: first.id } : out;
}
/** "Wren Abara" typed into First is a first and a last name. */
export function wholeName(v: Value): Value {
  const n = v as NameValue;
  return typeof n === "object" && n && "first" in n && n.first?.trim().includes(" ") && !n.last?.trim() ? personName(n.first) : v;
}
export function startValues(attrs: Attribute[], preset: Values, me: Id): Values {
  const out: Values = {};
  for (const a of attrs) {
    const d = a.defaultValue;
    if (!CAN_FILL(a) || d == null) continue;
    if (typeof d === "object" && !Array.isArray(d) && "token" in d) out[a.id] = d.token === "me" ? (a.multi ? [me] : me) : a.type === "timestamp" ? new Date().toISOString() : isoDay(new Date());
    else out[a.id] = d as Value;
  }
  return { ...out, ...preset };
}

export function CreateRecord({ objectId, values: preset = {}, listId, entryValues, onClose, onCreated, card }: CreateRecordProps): JSX.Element | null {
  const crm = useCrm();
  const toast = useToast();
  const confirm = useConfirm();
  const choices = crm.objects.filter((o) => o.enabled && crm.level({ objectId: o.id }) >= 2);
  const [id, setId] = useState<Id | null>(() => {
    if (objectId) return objectId;
    if (listId) return crm.list(listId)?.objectId ?? null;
    let last: string | null = null;
    try { last = localStorage.getItem(LAST); } catch { /* blocked */ }
    return (choices.find((o) => o.id === last) ?? choices[0])?.id ?? null;
  });
  const object = id ? crm.object(id) : undefined;
  const attrs = useMemo(() => (id ? crm.attrsOf({ objectId: id }) : []), [crm, id]);
  const list = listId ? crm.list(listId) : undefined;
  const listAttrs = useMemo(() => (listId ? crm.attrsOf({ listId }) : []), [crm, listId]);
  const [values, setValues] = useState<Values>(() => ({ ...startValues(attrs, preset, crm.me.id), ...startEntry(listAttrs, entryValues ?? {}, crm.me.id) }));
  // the record was made but didn't get into the list: only that is left to do
  const [stuck, setStuck] = useState<CrmRecord | null>(null);
  const [errors, setErrors] = useState<Record<Id, string>>({});
  const [failure, setFailure] = useState<{ text: string; recordId?: Id } | null>(null);
  const [busy, setBusy] = useState(false);
  const [all, setAll] = useState(false);
  const [another, setAnother] = useState(false);
  // its id is chosen once: pressing Add again after an answer got lost finds the one that was made, instead of making a second
  const ticket = useRef<{ id: Id; /** what went, when no answer came back */ sent: Values | null }>({ id: newUuid(), sent: null });
  const [round, setRound] = useState(0);
  const [choosing, setChoosing] = useState(false);
  const chooser = useRef<HTMLButtonElement>(null);
  const [likely, setLikely] = useState<{ key: string; list: Likely[] }>({ key: "", list: [] });
  const touched = useRef(!!card);
  const form = useRef<HTMLFormElement>(null);
  const { first, rest } = useMemo(() => {
    if (!object?.form) return formFields(object?.slug ?? "", attrs, preset);
    const plan = planOf(object.form, attrs, preset);
    return { first: plan.ask, rest: plan.rest };
  }, [object, attrs, preset]); // eslint-disable-line react-hooks/exhaustive-deps
  const own = useMemo(() => entryFields(listAttrs, list?.form, entryValues ?? {}), [listAttrs, list?.form, entryValues]);
  const everyAttr = [...attrs, ...listAttrs], later = [...rest, ...own.rest];

  /* is it here already? */
  const queries = useMemo(() => duplicateQueries(values, attrs), [values, attrs]);
  const key = `${id}|${queries.join("|")}`;
  const latest = useRef({ values, attrs }); latest.current = { values, attrs };
  useEffect(() => {
    if (!id || !queries.length) { setLikely({ key, list: [] }); return; }
    let live = true;
    const t = window.setTimeout(async () => {
      const found = (await Promise.all(queries.map((q) => crm.backend.search(q, { objectIds: [id], limit: 8 }).catch(() => [] as CrmRecord[])))).flat();
      if (live) setLikely({ key, list: likelyDuplicates(latest.current.values, latest.current.attrs, found, [ticket.current.id]) });   // (not itself, when it got in and the answer was lost)
    }, 300);
    return () => { live = false; window.clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  /* whose address is it? A new person joins the company their email address belongs to: say which, before saving */
  const mailAttr = object?.slug === "people" ? attrs.find((a) => a.slug === "email_addresses") : undefined;
  const homeAttr = object?.slug === "people" ? attrs.find((a) => a.slug === "company" && a.type === "record") : undefined;
  const domain = mailAttr && homeAttr && isEmpty(values[homeAttr.id]) ? listOf(values[mailAttr.id]).filter(workDomain).map(domainOf)[0] ?? null : null;
  const [home, setHome] = useState<{ domain: string; record: CrmRecord | null } | null>(null);
  useEffect(() => {
    const co = crm.object("companies"), sites = co && crm.attrsOf({ objectId: co.id }).find((a) => a.slug === "domains");
    if (!domain || !co || !sites) { setHome(null); return; }
    let live = true;
    crm.backend.search(workDomain(`x@${domain}`) ?? domain, { objectIds: [co.id], limit: 10 }).then((found) => {
      if (live) setHome({ domain, record: found.find((r) => listOf(r.values[sites.id]).some((d) => d === domain || domain.endsWith(`.${d}`))) ?? null });
    }, () => { if (live) setHome(null); });
    return () => { live = false; };
  }, [crm, domain]);
  const joins = home && home.domain === domain ? home : null;

  const set = (a: Attribute, v: Value | null) => {
    touched.current = true;
    setFailure(null);
    setValues((x) => ({ ...x, [a.id]: v }));
    if (errors[a.id]) setErrors((e) => { const n = { ...e }; delete n[a.id]; return n; });
  };
  const pickObject = (next: Id) => {
    // the words already typed for the name come along
    const name = typedName(values, attrs), to = crm.attrsOf({ objectId: next }), attr = to.find(isNameAttr);
    ticket.current = { id: newUuid(), sent: null };
    setId(next); setErrors({}); setFailure(null); setAll(false); setRound((r) => r + 1);
    setValues({ ...startValues(to, {}, crm.me.id), ...(name && attr ? { [attr.id]: attr.type === "name" ? { first: name.split(" ")[0], last: name.split(" ").slice(1).join(" "), full: name } : name } : {}) });
  };
  const close = async () => {
    if (touched.current && !stuck && !busy && !(await confirm({ title: `Discard this new ${object?.singular.toLowerCase() ?? "record"}?`, body: "What you've filled in will be lost.", action: "Discard", danger: true, cancel: "Keep editing" }))) return;
    onClose();
  };
  // the first Escape leaves an untouched form, even from the box it starts in
  useEscape(form, () => void close());
  const done = (made: CrmRecord) => {
    touched.current = false;
    ticket.current = { id: newUuid(), sent: null };
    setStuck(null);
    if (another) {
      toast.success(`${clip(made.name) || object!.singular} added`);
      setValues({ ...startValues(attrs, preset, crm.me.id), ...startEntry(listAttrs, entryValues ?? {}, crm.me.id) }); setErrors({}); setRound((r) => r + 1); setBusy(false);
      return;
    }
    if (!onCreated) toast.action(`${clip(made.name) || object!.singular} added${listId ? ` to ${list?.name ?? "the list"}` : ""}`, "Open", () => go({ page: "record", slug: object!.slug, id: made.id }));
    onClose();
  };
  /** the rest, with the keyboard on the first of them (the button it was on has gone) */
  const showAll = () => {
    const at = rest.length ? first.length : first.length + own.first.length;
    setAll(true);
    requestAnimationFrame(() => form.current?.querySelectorAll(".kcr-formfield")[at]?.querySelector<HTMLElement>("button, input, textarea")?.focus());
  };
  const filled = (of: Attribute[]) => Object.fromEntries(of.filter((a) => !isEmpty(values[a.id])).map((a) => [a.id, a.type === "name" ? wholeName(values[a.id]!) : values[a.id]!])) as Values;
  const enter = async (made: CrmRecord, again = false) => {
    try {
      // (it may have got there since: from the store's own "Try again")
      if (again && (await crm.backend.entriesOfRecord(made.id)).some((e) => e.listId === listId)) { done(made); return; }
      await crm.act.saveEntries(listId!, [{ recordId: made.id, values: filled(listAttrs) }]); done(made); }
    catch (e) { setStuck(made); setBusy(false); setFailure({ text: `${clip(made.name) || object!.singular} was added, but not to ${list?.name ?? "the list"}. ${e instanceof CrmError ? e.message : "Try again."}` }); }
  };
  const lacking = (of: Attribute[]): Record<Id, string> => Object.fromEntries(of.filter((a) => a.required && CAN_FILL(a) && isEmpty(values[a.id])).map((a) => [a.id, "Fill this in"]));
  /** says what's missing, with the keyboard on the first of it; false when nothing is */
  const stop = (missing: Record<Id, string>): boolean => {
    if (!Object.keys(missing).length) return false;
    setErrors(missing);
    if (later.some((a) => missing[a.id])) setAll(true);
    requestAnimationFrame(() => form.current?.querySelector<HTMLElement>("[aria-invalid='true'], input")?.focus());
    return true;
  };
  /** "Is it this one?" It is, and it was wanted in a list: that one goes in, with what's been filled in for the list, and no second one is made */
  const addThis = async (r: CrmRecord) => {
    if (busy || stop(lacking(listAttrs))) return;
    setBusy(true); setFailure(null);
    try {
      if ((await crm.backend.entriesOfRecord(r.id)).some((e) => e.listId === listId)) { setBusy(false); setFailure({ text: `${clip(r.name) || "It"} is in ${list?.name ?? "the list"} already.` }); return; }
      await crm.act.saveEntries(listId!, [{ recordId: r.id, values: filled(listAttrs) }]); onCreated?.(r); done(r); }
    catch (e) { setBusy(false); setFailure({ text: e instanceof CrmError ? e.message : "That didn't save. Try again." }); }
  };
  const submit = async () => {
    if (!object || busy) return;
    if (stuck) { setBusy(true); setFailure(null); await enter(stuck, true); return; }
    const missing = lacking(everyAttr);
    const name = attrs.find(isNameAttr);
    const keys = attrs.filter((a) => a.type === "email" || a.type === "domain");
    if (name && isEmpty(values[name.id]) && keys.every((a) => isEmpty(values[a.id]))) missing[name.id] = "Give it a name";
    if (stop(missing)) return;
    setBusy(true); setFailure(null);
    const given = filled(attrs), t = ticket.current, before = t.sent;
    if (!(await mayAddBack(crm, object.id, given))) { setBusy(false); return; }
    try {
      let [made] = await crm.act.saveRecords(object.id, [{ id: t.id, create: true, values: given }], { quiet: true });
      // (it was in after all, and something was changed before trying again)
      if (before && JSON.stringify(before) !== JSON.stringify(given)) {
        const cleared = Object.fromEntries(Object.keys(before).filter((k) => !(k in given)).map((k) => [k, null]));
        [made] = await crm.act.saveRecords(object.id, [{ id: made.id, values: { ...given, ...cleared } }], { quiet: true });
      }
      try { localStorage.setItem(LAST, object.id); } catch { /* blocked */ }
      onCreated?.(made);
      if (listId) await enter(made); else done(made);
    } catch (e) {
      setBusy(false);
      if (e instanceof CrmError && e.code === "OFFLINE") t.sent ??= given;
      const at = e instanceof CrmError ? e.detail?.attributeId : undefined;
      const text = e instanceof CrmError ? e.message : "That didn't save. Try again.";
      if (at && attrs.some((a) => a.id === at)) { setErrors({ [at]: text }); if (rest.some((a) => a.id === at)) setAll(true); }
      setFailure({ text, recordId: e instanceof CrmError ? e.detail?.recordId : undefined });
    }
  };

  if (!object) return <Sheet open onClose={onClose} label="New record" title="New record"><EmptyState size="sm" title="You can't add records here" body="Ask a workspace admin for write access to an object." /></Sheet>;
  const one = object.singular.toLowerCase();
  const field = (a: Attribute, i: number) => (
    <Fragment key={`${round}:${a.id}`}>
      <FormField attr={a} value={values[a.id] ?? null} error={errors[a.id]} autoFocus={i === 0 && !card} onChange={(v) => set(a, v)} />
      {a === mailAttr && joins && (joins.record
        ? <p className="kcr-joins" role="status"><span>Goes with</span><span className="kcr-inert" {...{ inert: "" }}><RecordChip id={joins.record.id} record={joins.record} /></span><span>unless you choose another company.</span></p>
        : crm.settings.createCompanies && <p className="kcr-joins" role="status">A company for {joins.domain} is added with it, unless you choose one.</p>)}
    </Fragment>
  );
  return (
    <Sheet open onClose={() => void close()} label={card ? "Check the details" : `New ${one}`} title={card ? "Check the details" : `New ${one}`} width={520} footer={
      <>
        {!stuck && !card && <Toggle checked={another} onChange={setAnother} label="Make another" />}<span className="kcr-grow" />
        <Button variant="ghost" onClick={() => void close()}>{stuck ? "Leave it" : "Cancel"}</Button><Button variant="primary" loading={busy} kbd={MOD_ENTER} onClick={() => void submit()}>{stuck ? "Try again" : card ? "Save" : `Add ${one}`}</Button>
      </>}>
      <form ref={form} className="kcr-form" onSubmit={(e) => { e.preventDefault(); void submit(); }}
        // ⌘Enter lets the field being typed in save itself first, then submits
        onKeyDownCapture={(e) => { if (isSend(e)) { e.preventDefault(); e.stopPropagation(); (document.activeElement as HTMLElement | null)?.blur?.(); window.setTimeout(() => form.current?.requestSubmit(), 0); } }}>
        {!objectId && !listId && choices.length > 1 && (
          <div className="kcr-objpick">
            <button ref={chooser} type="button" className="kcr-pick" aria-haspopup="menu" aria-expanded={choosing} onClick={() => setChoosing(true)}><ObjectIcon icon={object.icon} color={object.color} size={18} /><span>{object.singular}</span><Icon name="chevronDown" size={14} sw={2} /></button>
            <Menu anchorRef={chooser} open={choosing} onClose={() => setChoosing(false)} label="Kind of record" items={choices.map((o) => ({ id: o.id, label: o.singular, checked: o.id === id, onSelect: () => pickObject(o.id) }))} />
          </div>
        )}
        {listId && !stuck && <p className="kcr-quiet">It goes straight into {list?.name ?? "the list"}.</p>}
        {card && !stuck && <p className="kcr-quiet">Read from the card. Nothing is saved until you tap Save.</p>}
        {failure && <p className="kcr-alert kcr-alert-top" role="alert"><Icon name="alert" size={14} sw={1.9} /><span>{failure.text}</span>{failure.recordId && <RecordChip id={failure.recordId} />}</p>}
        {!stuck && first.map(field)}
        {!stuck && likely.key === key && likely.list.length > 0 && (
          <div className="kcr-dupes" role="status">
            <p><Icon name="alert" size={14} sw={1.9} />{likely.list.some((l) => l.sure) ? `You already have this ${one}` : `Is it ${likely.list.length === 1 ? "this one" : "one of these"}?`}</p>
            <ul>{likely.list.map((l) => <li key={l.record.id}><a href={crmPath({ page: "record", slug: object.slug, id: l.record.id })} target="_blank" rel="noopener"><span className="kcr-dupe-n">{l.record.name || "No name"}</span><span>{l.why}</span><Icon name="arrowUpRight" size={12} sw={2} /><span className="sr-only">opens in a new tab</span></a>
              {listId && <Button size="sm" disabled={busy} aria-label={`Add ${l.record.name || "this one"} to ${list?.name ?? "the list"}`} onClick={() => void addThis(l.record)}>Add this one</Button>}</li>)}</ul>
          </div>
        )}
        {all && !stuck && rest.map((a) => field(a, 1))}
        {listId && own.first.length + (all ? own.rest.length : 0) > 0 && (
          <fieldset className="kcr-ownlist"><legend className="kcr-h">In {list?.name ?? "the list"}</legend>{[...own.first, ...(all ? own.rest : [])].map((a) => field(a, 1))}</fieldset>
        )}
        {card && card.length > 0 && !stuck && <OnCard lines={card} />}
        {later.length > 0 && !all && !stuck && <button type="button" className="kcr-textbtn" onClick={showAll}>Show {plural(later.length, "more detail")}</button>}
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Sheet>
  );
}
export default CreateRecord;

/** What the card says and nobody could place: theirs to copy into where it belongs. */
function OnCard({ lines }: { lines: string[] }) {
  const toast = useToast();
  const copy = (line: string) => navigator.clipboard.writeText(line).then(() => toast.success("Copied"), () => toast.error("That couldn't be copied."));
  return (
    <section className="kcr-oncard" aria-labelledby="kcr-oncard"><h3 className="kcr-h" id="kcr-oncard">Also on the card</h3>
      <ul>{lines.map((l) => <li key={l}><span>{l}</span><IconButton icon="copy" size="sm" label={`Copy ${l}`} onClick={() => void copy(l)} /></li>)}</ul>
    </section>
  );
}
