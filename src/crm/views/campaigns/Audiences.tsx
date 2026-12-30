/* ============================================================
   KANBO CRM — Campaigns, Audiences: groups of people to send to or to
   leave out. A list is filled by hand or by a file; rules fill
   themselves, and are looked at again each time something is sent.
   ============================================================ */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { rulesProblem } from "../../../../supabase/functions/_shared/campaigns/rules";
import type { Audience, CampaignSetup, Rules } from "../../../../supabase/functions/_shared/campaigns/types";
import { num, people } from "../../../../supabase/functions/_shared/campaigns/words";
import { useToast } from "../../../components/Toast";
import { Button, EmptyState, Icon, IconButton, Sheet } from "../../../components/primitives";
import { useCrm } from "../../data/store";
import { Menu, RelTime, useConfirm } from "../../kit";
import { addressesIn } from "../../lib/addresses";
import { CrmLink, go } from "../../router";
import { Field, Note, escapeTo } from "../settings/bits";
import { ContactPanel, SayNo, brandsOf } from "./ContactPanel";
import { PeopleList, bringIn, usePeople } from "./Contacts";
import { ImportStrip } from "./importJob";
import { NO_RULES, RulesSheet, aboutCampaign, rulesSentence, useLate, useSentCampaigns, useStay, wordsOf } from "./Rules";
import "./people.css";

const at = (id?: number | "new") => ({ page: "campaigns", tab: "audiences", ...(id ? { id: String(id) } : {}) }) as const;
/** Counting is the dearest thing the database does here: one at a time, however many are on the page. */
let line: Promise<unknown> = Promise.resolve();
const inLine = <T,>(fn: () => Promise<T>): Promise<T> => { const mine = line.then(fn, fn); line = mine.catch(() => {}); return mine; };

function Size({ a, setup }: { a: Audience; setup: CampaignSetup }) {
  const crm = useCrm(), stay = useStay<HTMLSpanElement>(), rules = a.kind === "rules" && !rulesProblem(a.rules ?? NO_RULES, setup.fields);
  const late = useLate<number>(rules ? JSON.stringify([a.id, a.updatedAt, setup.contacts]) : null, () => inLine(async () => (await crm.backend.mktContacts({ audience: a.id, limit: 1 })).total ?? 0), 0);
  if (a.people !== null) return <>{people(a.people)}</>;
  return !rules ? <span className="kck-quiet">–</span> : <span {...stay} tabIndex={-1}>{late.error ? <button type="button" className="kck-link" title={late.error} onClick={late.again}>Count them again</button> : late.data === null ? <span className="kck-quiet">Counting…</span> : <span data-old={late.working || undefined}>{people(late.data)}</span>}</span>;
}
/** What fills it, as a sentence. */
function Filled({ a, setup }: { a: Audience; setup: CampaignSetup }) {
  const { campaigns, ready } = useSentCampaigns(aboutCampaign(a.rules)), rules = a.rules ?? NO_RULES, bad = a.kind === "rules" ? rulesProblem(rules, setup.fields) : null;
  if (a.kind === "list") return <>A list</>;
  return bad ? <span className="kcm-p-error">{bad}</span> : <>{rulesSentence(rules, { fields: setup.fields, ...(ready && aboutCampaign(rules) ? { campaigns } : {}) })}</>;
}

/* ------------------------------ a name, for a new one or another one ------------------------------ */
function NameSheet({ title, start = "", go: words, body, onSave, onClose }: { title: string; start?: string; go: string; body?: ReactNode; onSave(name: string): Promise<void>; onClose(): void }) {
  const [t, setT] = useState(start), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), box = useRef<HTMLInputElement>(null);
  const save = async () => { if (busy) return; if (!t.trim()) { setError("Give it a name."); box.current?.focus(); return; } setBusy(true); setError(null); try { await onSave(t.trim()); } catch (e) { setError(wordsOf(e)); setBusy(false); } };
  return (
    <Sheet open onClose={() => { if (!busy) onClose(); }} label={title} title={title} width={440}
      footer={<><Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} onClick={() => void save()}>{words}</Button></>}>
      <form className="kcm-p-form" onSubmit={(e) => { e.preventDefault(); void save(); }} onKeyDown={escapeTo(onClose, !busy && t === start)}>
        {body && <p className="kcm-p-hint">{body}</p>}
        <Field label="Name" error={error}>{(p) => <input {...p} ref={box} data-autofocus="" className="kfield" value={t} maxLength={200} autoComplete="off" onChange={(e) => { setT(e.target.value); setError(null); }} />}</Field>
      </form>
    </Sheet>
  );
}

/* ------------------------------ onto a list, by address ------------------------------ */
const BATCH = 1000;
function AddPeople({ a, onClose, onDone }: { a: Audience; onClose(): void; onDone(): void }) {
  const crm = useCrm(), toast = useToast(), box = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState(""), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), [unknown, setUnknown] = useState<{ added: number; who: string[] } | null>(null);
  const read = useMemo(() => addressesIn(text, true), [text]), n = read.good.length;
  const save = async () => {
    if (busy) return;
    if (!n) { setError("Put at least one address in."); box.current?.focus(); return; }
    setBusy(true); setError(null);
    let added = 0, i = 0; const who: string[] = [];
    try {
      for (; i < n; i += BATCH) { const r = await crm.backend.mktChangeList(a.id, { addEmails: read.good.slice(i, i + BATCH) }); added += r.added; who.push(...r.unknown); }
      onDone();
      if (who.length) { setUnknown({ added, who }); setBusy(false); return; }
      toast.success(added ? `${people(added)} added to ${a.name}` : `They’re all on ${a.name} already`); onClose();
    } catch (e) { setBusy(false); if (i) onDone(); setError(i ? `The first ${num(i)} are in, the rest aren’t. ${wordsOf(e)}` : wordsOf(e)); }
  };
  return (
    <Sheet open onClose={() => { if (!busy) onClose(); }} label={`Add people to ${a.name}`} title={`Add people to ${a.name}`} width={480} initialFocus={box as never}
      footer={unknown ? <Button variant="primary" onClick={onClose}>Done</Button> : <><Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} onClick={() => void save()}>{n > 1 ? `Add ${people(n)}` : "Add them"}</Button></>}>
      {unknown ? (
        <div className="kcm-p-form">
          <Note tone="warn">{unknown.added ? `${people(unknown.added)} added. ` : ""}{unknown.who.length === 1 ? "1 address isn’t" : `${num(unknown.who.length)} addresses aren’t`} in Contacts, so {unknown.who.length === 1 ? "it’s" : "they’re"} not on the list. Import them first: that’s where you say how they agreed.</Note>
          <ul className="kcm-p-plain" aria-label="Not in Contacts">{unknown.who.slice(0, 200).map((e) => <li key={e}>{e}</li>)}{unknown.who.length > 200 && <li>and {num(unknown.who.length - 200)} more</li>}</ul>
          <Button size="sm" onClick={bringIn}>Import contacts</Button>
        </div>
      ) : (
        <div className="kcm-p-form" onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void save(); } else escapeTo(onClose, !busy && !text.trim())(e); }}>
          <Field label="Their addresses" error={error} hint={n || read.bad.length ? <span role="status">{n === 1 ? "1 address" : `${num(n)} addresses`}{read.bad.length ? `. Not an address: ${read.bad.slice(0, 3).join(", ")}${read.bad.length > 3 ? ` and ${num(read.bad.length - 3)} more` : ""}` : ""}</span> : "Of people who are in Contacts already. One or many, typed or pasted from anywhere."}>
            {(p) => <textarea {...p} ref={box} className="kfield" rows={6} spellCheck={false} autoCapitalize="off" value={text} onChange={(e) => { setText(e.target.value); setError(null); }} />}
          </Field>
        </div>
      )}
    </Sheet>
  );
}

/* ------------------------------ the page ------------------------------ */
export function Audiences({ setup, reload, openId }: { setup: CampaignSetup; reload(): void; openId?: number }): JSX.Element {
  const a = openId ? setup.audiences.find((x) => x.id === openId) : undefined, [made, setMade] = useState<number | null>(null);
  // one made a moment ago isn't in what the page read before it
  useEffect(() => { if (a && made === a.id) setMade(null); }, [a, made]);
  if (openId && !a) return made === openId ? <p className="kcm-p-hint" role="status">Making it…</p> : <EmptyState size="sm" title="That audience isn’t here any more" body="Somebody may have deleted it." action={<Button onClick={() => go(at(), { replace: true })}>See the others</Button>} />;
  return a ? <One key={a.id} a={a} setup={setup} reload={reload} /> : <All setup={setup} reload={reload} onMade={(id) => { setMade(id); reload(); go(at(id)); }} />;
}

function All({ setup, reload, onMade }: { setup: CampaignSetup; reload(): void; onMade(id: number): void }) {
  const crm = useCrm(), stay = useStay<HTMLDivElement>(), [make, setMake] = useState<"list" | "rules" | null>(null);
  const save = async (name: string, kind: "list" | "rules", rules: Rules | null) => { const id = await crm.backend.mktSaveAudience({ name, kind, rules }); setMake(null); onMade(id); };
  const acts = <><Button size="sm" onClick={() => setMake("list")}>New list</Button><Button size="sm" variant="primary" icon="plus" onClick={() => setMake("rules")}>New from rules</Button></>;
  return (
    <div {...stay} className="kcm-p-page">
      <ImportStrip reload={reload} />
      {setup.audiences.length > 0 && <div className="kcm-p-tools"><p className="kcm-p-hint">Send to one, or leave one out. Rules fill themselves; a list is filled by you.</p><span className="kcm-p-tools-end">{acts}</span></div>}
      {!setup.audiences.length ? <EmptyState title="No audiences yet" body="An audience is a group you can send to again: people who match rules, such as everybody who hasn’t clicked in 90 days, or a list you fill yourself." action={<>{acts}</>} /> : (
        <table className="kcm-p-table kcm-p-auds" aria-label="Audiences">
          <thead><tr><th scope="col">Name</th><th scope="col">What fills it</th><th scope="col">People</th><th scope="col">Changed</th></tr></thead>
          <tbody>{setup.audiences.map((a) => (
            <tr key={a.id} onClick={(e) => { if (!(e.target as HTMLElement).closest("button, a") && !window.getSelection()?.toString()) go(at(a.id)); }}>
              <td className="kcm-p-person"><CrmLink to={at(a.id)}><Icon name={a.kind === "list" ? "list" : "filter"} size={14} sw={1.75} />{a.name}</CrmLink></td>
              <td data-th="What fills it"><Filled a={a} setup={setup} /></td><td data-th="People" className="kcm-p-numcell"><Size a={a} setup={setup} /></td><td data-th="Changed"><RelTime iso={a.updatedAt} mode="date" /></td>
            </tr>
          ))}</tbody>
        </table>
      )}
      {make === "list" && <NameSheet title="New list" go="Make the list" body="You add people to it by hand, from Contacts, or with a file." onClose={() => setMake(null)} onSave={(name) => save(name, "list", null)} />}
      <RulesSheet open={make === "rules"} title="New audience from rules" name="" start={NO_RULES} fields={setup.fields} go="Make the audience" onClose={() => setMake(null)} onDone={(r, name) => save(name!, "rules", r)} />
    </div>
  );
}

function One({ a, setup, reload }: { a: Audience; setup: CampaignSetup; reload(): void }) {
  const crm = useCrm(), toast = useToast(), confirm = useConfirm(), stay = useStay<HTMLDivElement>(), bad = a.kind === "rules" ? rulesProblem(a.rules ?? NO_RULES, setup.fields) : null, brands = brandsOf(setup);
  const ask = useMemo(() => (bad ? null : { audience: a.id, show: "all" as const, /* read again when it's changed */ rules: null }), [a.id, bad]);
  const p = usePeople(ask), [open, setOpen] = useState<number | null>(null), [sheet, setSheet] = useState<"rules" | "name" | "add" | null>(null), [no, setNo] = useState<{ emails: string[]; clear(): void } | null>(null), [more, setMore] = useState(false);
  const moreBtn = useRef<HTMLButtonElement>(null), first = useRef(a.updatedAt);
  useEffect(() => { if (first.current !== a.updatedAt) { first.current = a.updatedAt; p.again(); } }, [a.updatedAt, p]);
  const [taking, setTaking] = useState(false);
  const takeOff = async (ids: number[], untick: () => void) => {
    const again = () => { p.again(); reload(); };
    setTaking(true);
    try {
      const { removed } = await crm.backend.mktChangeList(a.id, { remove: ids });
      untick(); again();
      toast.action(`${people(removed)} taken off ${a.name}`, "Undo", () => { crm.backend.mktChangeList(a.id, { add: ids }).then(again, (e) => toast.error(wordsOf(e))); });
    } catch (e) { toast.error(wordsOf(e)); } finally { setTaking(false); }
  };
  const drop = async () => {
    if (!(await confirm({ title: `Delete “${a.name}”?`, body: a.kind === "list" ? "The list goes. The people on it stay in Contacts." : "The rules go. The people stay in Contacts.", action: "Delete it", danger: true }))) return;
    try { await crm.backend.mktDeleteAudience(a.id); toast.success(`“${a.name}” is deleted`); go(at(), { replace: true }); reload(); } catch (e) { toast.error(wordsOf(e)); }
  };
  return (
    <div {...stay} className="kcm-p-page">
      <ImportStrip reload={() => { p.again(); reload(); }} />
      <div className="kcm-p-tools kcm-p-one">
        <CrmLink className="kcm-p-back" to={at()}><Icon name="arrowLeft" size={14} sw={1.75} />Audiences</CrmLink>
        <h2 className="kcm-p-h2">{a.name}</h2>
        <span className="kcm-p-tools-end">
          {a.kind === "list" ? <Button size="sm" variant="primary" icon="plus" onClick={() => setSheet("add")}>Add people</Button> : <Button size="sm" variant="primary" icon="sliders" onClick={() => setSheet("rules")}>Change the rules</Button>}
          <IconButton ref={moreBtn} icon="more" size="sm" label="More" aria-haspopup="menu" aria-expanded={more} onClick={() => setMore(true)} />
          <Menu anchorRef={moreBtn} open={more} onClose={() => setMore(false)} label="More" align="end" items={[{ id: "name", label: "Rename…", onSelect: () => setSheet("name") }, { id: "drop", label: "Delete…", icon: "trash", danger: true, divider: true, onSelect: () => void drop() }]} />
        </span>
      </div>
      <p className="kcm-p-filled"><Filled a={a} setup={setup} /></p>
      {!bad && brands.length > 0 && <Reach a={a} setup={setup} />}
      {!bad && <PeopleList people={p} setup={setup} label={a.name} onOpen={setOpen}
        empty={<EmptyState size="sm" title={a.kind === "list" ? "Nobody on it yet" : "Nobody matches at the moment"} body={a.kind === "list" ? "Add people who are in Contacts already, or import a file and choose this list." : undefined} />}
        acts={(ids, rows, untick) => <>
          {a.kind === "list" && <Button size="sm" loading={taking} onClick={() => void takeOff(ids, untick)}>Take off this list</Button>}
          <Button size="sm" onClick={() => setNo({ emails: rows.map((r) => r.email), clear: untick })}>Unsubscribe them…</Button>
        </>} />}
      {open !== null && <ContactPanel id={open} setup={setup} reload={reload} onClose={() => setOpen(null)} onChanged={(id, row) => { p.put(id, row); if (!row) reload(); }} />}
      {no && <SayNo setup={setup} who={{ emails: no.emails, name: people(no.emails.length) }} onClose={() => setNo(null)} onDone={() => { no.clear(); p.again(); reload(); }} />}
      {sheet === "add" && <AddPeople a={a} onClose={() => setSheet(null)} onDone={() => { p.again(); reload(); }} />}
      {sheet === "name" && <NameSheet title="Rename it" start={a.name} go="Save the name" onClose={() => setSheet(null)} onSave={async (name) => { await crm.backend.mktSaveAudience({ id: a.id, name, kind: a.kind, rules: a.rules }); setSheet(null); reload(); }} />}
      <RulesSheet open={sheet === "rules"} title="Change the rules" name={a.name} start={a.rules ?? NO_RULES} fields={setup.fields} go="Save the rules" onClose={() => setSheet(null)}
        onDone={async (r, name) => { await crm.backend.mktSaveAudience({ id: a.id, name: name!, kind: "rules", rules: r }); setSheet(null); reload(); }} />
    </div>
  );
}

/** Being in it isn't the same as being able to get anything: that's by brand. */
function Reach({ a, setup }: { a: Audience; setup: CampaignSetup }) {
  const crm = useCrm(), brands = brandsOf(setup), stay = useStay<HTMLParagraphElement>();
  const late = useLate<{ id: number; name: string; get: number }[]>(JSON.stringify([a.id, a.updatedAt, a.people, setup.contacts, brands.map((b) => b.id)]), async () => {
    const out: { id: number; name: string; get: number }[] = [];
    for (const b of brands.slice(0, 6)) out.push({ id: b.id, name: b.name, get: (await inLine(() => crm.backend.mktCount(b.id, { include: [{ audience: a.id }], exclude: [] }))).get });
    return out;
  }, 0);
  if (late.error) return <p {...stay} tabIndex={-1} className="kcm-p-hint">We couldn’t count who can get emails. {late.error} <button type="button" className="kck-link" onClick={late.again}>Try again</button></p>;
  return <p {...stay} tabIndex={-1} className="kcm-p-hint" role="status" data-old={late.working || undefined}>{late.data === null ? "Counting who can get emails…" : late.data.map((x) => `${x.get ? people(x.get) : "Nobody"} can get emails from ${x.name}`).join(" · ")}</p>;
}
