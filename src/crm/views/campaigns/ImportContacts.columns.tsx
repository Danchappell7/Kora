/* KANBO CRM — Campaigns, importing contacts: what each column of a file is, as Kanbo reads it, to be checked and put right. Whatever says who's unsubscribed is spelled out answer by answer; what's left out is listed too. */
import { useState, type ReactNode } from "react";
import { besides, change, DAY, labelOf, proves, readDay, saying, saysHere, settled, yesesTo, type Ask, type Column, type DayOrder, type For, type Meaning, type Speaks, type Verdict } from "../../../../supabase/functions/_shared/campaigns/columns";
import type { ContactField, FieldType, SourceMeans } from "../../../../supabase/functions/_shared/campaigns/types";
import { num, people } from "../../../../supabase/functions/_shared/campaigns/words";
import { formatDay } from "../../../../supabase/functions/_shared/crm/time";
import { Button } from "../../../components/primitives";
import { Choice } from "../../kit";
import { Note } from "../settings/bits";
import { useStay } from "./Rules";

type Option = { id: string; label: string; group?: string };
const WHO = "Who they are", SAID = "What they’ve said", KEPT = "Kept about them";
const WHAT: Option[] = [
  { id: "email", label: "Their address", group: WHO }, { id: "first", label: "First name", group: WHO }, { id: "last", label: "Last name", group: WHO }, { id: "name", label: "Full name", group: WHO }, { id: "was", label: "The address they had before", group: WHO },
  { id: "said:status", label: "Whether they agreed", group: SAID }, { id: "said:no", label: "Who’s unsubscribed", group: SAID }, { id: "said:never", label: "Who’s never to be emailed", group: SAID }, { id: "said:words", label: "Only where it says they’ve unsubscribed", group: SAID },
  { id: "agreed_at", label: "The day they agreed", group: SAID }, { id: "seen_at", label: "The day they clicked", group: SAID }, { id: "robot", label: "Whether a machine did it", group: SAID },
];
const TYPES: { id: FieldType; label: string }[] = [{ id: "text", label: "Words" }, { id: "number", label: "A number" }, { id: "date", label: "A date" }, { id: "checkbox", label: "Yes or no" }];
const VERDICTS: { id: Verdict; label: string }[] = [{ id: "yes", label: "They agreed" }, { id: "no", label: "They’ve unsubscribed" }, { id: "never", label: "Never to be emailed" }, { id: "neither", label: "They haven’t agreed" }, { id: "nothing", label: "Nothing about email" }];
export const verdictWords = (v: Verdict): string => VERDICTS.find((x) => x.id === v)!.label;
const idOf = (c: Column): string => (c.doubt ? "" : c.means === "said" ? `said:${c.speaks}` : c.means === "field" ? (c.field?.key ? `field:${c.field.key}` : "new") : c.means);
/** The word or two under a column's name that say what's in it. */
const some = (c: Column): string => (c.filled ? c.values.slice(0, 3).map((v) => (v.value.length > 44 ? `${v.value.slice(0, 43)}…` : v.value)).join(" · ") : "Nothing in it");
const isDay = (c: Column) => c.means === "agreed_at" || c.means === "seen_at" || (c.means === "field" && c.field?.type === "date");
export const colId = (at: number): string => `kcm-p-col-${at}`;

/** A click file is the only kind with a machine's clicks in it. */
export function ColumnsStep({ columns, wide, onChange, fields, means, to, asks, apart, onApart }: { columns: Column[]; /** they've come to look at what's left out */ wide: boolean; onChange(c: Column[]): void; fields: ContactField[]; means: SourceMeans; /** people who agreed: to hear from whom */ to?: For; /** what still has to be answered, once somebody's tried to go on */ asks: Ask[] | null; /** columns of other people that are a file of their own by now */ apart: number[]; onApart(c: Column): void }): JSX.Element {
  // which of the two lists a column's in stays put while they work: a line that jumped away would take the keyboard with it
  const [used] = useState(() => new Set(columns.filter((c) => c.means !== "out" || c.doubt).map((c) => c.at)));
  const [open, setOpen] = useState(wide || columns.length - used.size <= 4), left = columns.filter((c) => !used.has(c.at)), still = left.filter((c) => c.means === "out"), keepable = still.filter((c) => c.filled && c.why !== "theirs"), yeses = to ? yesesTo(columns, to) : [], moot = settled(columns);
  const line = (c: Column) => <Line key={c.at} c={c} yes={yeses.find((y) => y.at === c.at)} brand={to?.brand ?? ""} moot={moot} columns={columns} fields={fields} means={means} onChange={onChange} asks={asks?.filter((a) => a.at === c.at) ?? []} apart={apart.includes(c.at)} onApart={() => onApart(c)} />;
  const keep = () => onChange(keepable.reduce((all, c) => change(all, c.at, "field"), columns));
  const noAddress = asks?.find((a) => a.what === "email");
  return (
    <>
      {noAddress && <p className="kcm-p-error">{noAddress.words}</p>}
      <ul className="kcm-p-cols">{columns.filter((c) => used.has(c.at)).map(line)}</ul>
      {left.length > 0 && (
        <details className="kcm-p-left" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
          <summary>{still.length ? `${num(still.length)} ${still.length === 1 ? "column is" : "columns are"} left out` : "Nothing else is left out"}</summary>
          {open && (
            <>
              {still.length > 0 && <p className="kcm-p-hint">Kanbo doesn’t keep these unless you say so. Keep the ones you’d choose people by, or put in an email.</p>}
              {keepable.length > 1 && <Button size="sm" onClick={keep}>Keep {num(keepable.length)} of them</Button>}
              <ul className="kcm-p-cols">{left.map(line)}</ul>
            </>
          )}
        </details>
      )}
    </>
  );
}

function Line({ c, yes, brand, moot, columns, fields, means, onChange, asks, apart, onApart }: { c: Column; /** a yes in it needn't be one to this brand */ yes?: { named: string | null }; brand: string; /** whatever it says, everybody in the file has unsubscribed */ moot: boolean; columns: Column[]; fields: ContactField[]; means: SourceMeans; onChange(c: Column[]): void; asks: Ask[]; apart: boolean; onApart(): void }) {
  const put = (next: Column) => onChange(columns.map((x) => (x.at === c.at ? next : x))), id = idOf(c), twin = columns.some((x) => x !== c && x.header === c.header);
  const pick = (v: string) => {
    if (v === id && !c.unclear) return;
    const [kind, rest] = v.split(":") as [string, string | undefined];
    onChange(kind === "said" ? change(columns, c.at, "said", { speaks: rest as Speaks }) : kind === "field" ? change(columns, c.at, "field", { field: fields.find((f) => f.key === rest) }) : v === "new" ? change(columns, c.at, "field") : change(columns, c.at, v as Meaning));
  };
  const options = [...WHAT.filter((o) => (o.id !== "said:words" || c.hits.length > 0) && (o.id !== "robot" || means === "seen" || c.means === "robot")), ...fields.map((f): Option => ({ id: `field:${f.key}`, label: f.label, group: KEPT })), { id: "new", label: "Something new about them", group: KEPT }, { id: "out", label: "Leave it out", group: "Or" }];
  const noes = c.means === "out" && !c.elsewhere && !c.doubt ? c.hits.reduce((n, h) => n + h.n, 0) : 0, besidesN = besides(c) ? saying(c, "no") + saying(c, "never") : 0, said = c.means === "said", unknown = !!c.doubt || (said && [...Object.values(c.verdicts), c.rest].includes(null)), idle = moot && unknown, named = c.header !== `Column ${c.at + 1}`, stay = useStay<HTMLLIElement>();
  return (
    <li {...stay} id={colId(c.at)} className="kcm-p-col" data-out={c.means === "out" && !c.doubt ? "" : undefined} data-ask={asks.length ? "" : undefined}>
      <div className="kcm-p-col-name"><strong>{c.header}{twin && <span className="kck-quiet"> (column {c.at + 1})</span>}</strong><span title={some(c)}>{some(c)}</span></div>
      <Choice label={`What “${c.header}” is`} value={id} options={options} onChange={(v) => pick(v)} className="kcm-p-col-what" />
      <div className="kcm-p-col-more">
        {asks.filter((a) => a.what !== "email").map((a) => <p key={a.what} className="kcm-p-error">{a.words}</p>)}
        {c.second && <Note tone="warn"><p>There are {people(c.filled)} under it who aren’t the ones on the same lines: a list of its own, beside the first. Kanbo reads one person to a line.</p><p><button type="button" className="kck-link" onClick={onApart}>Make it a file of its own</button></p></Note>}
        {idle && <p className="kcm-p-hint">It changes nothing here: everybody in this file has unsubscribed, or can’t be emailed, whatever it says.</p>}
        {yes && !moot && <Note tone="warn"><p>{yes.named ? `It’s called after ${yes.named}.` : `More than one column here says ${said ? "who" : "when they"} agreed.`} Is {said ? "a yes in this one a yes" : "a day in this one the day they agreed"} to emails from {brand}?</p><p className="kcm-p-either"><button type="button" className="kck-link" onClick={() => put({ ...c, counts: true })}>Yes, it counts</button><button type="button" className="kck-link" onClick={() => pick("out")}>No, leave it out</button></p></Note>}
        {apart && c.means === "out" && <p className="kcm-p-hint">It comes next, as a file of its own.</p>}
        {!idle && (c.doubt || (c.unclear && [...Object.values(c.verdicts), c.rest].some((v) => v === "yes" || v === null))) && !c.second && c.means !== "field" && <p className="kcm-p-hint">{c.doubt ? `${named ? "Its name says it" : "It has no name, and what’s in it"} could be about who agreed or unsubscribed. Kanbo can’t tell. If it isn’t,` : "Kanbo can’t tell what its answers say about email. If it’s about something else,"} <button type="button" className="kck-link kcm-p-inline" onClick={() => pick("out")}>leave it out</button>.</p>}
        {c.elsewhere && c.means === "out" && <p className="kcm-p-hint">It isn’t about email, so it says nothing about who agreed or unsubscribed.</p>}
        {c.why === "theirs" && c.means === "out" && <p className="kcm-p-hint">It’s the other place’s own workings.</p>}
        {noes > 0 && <Note tone="warn"><p>Going by what it says, {people(noes)} in it {noes === 1 ? "has" : "have"} unsubscribed, such as “{c.hits[0].value.slice(0, 80)}”. Left out, that isn’t kept.</p><p><button type="button" className="kck-link" onClick={() => onChange(change(columns, c.at, "said", { speaks: "words" }))}>Count them as unsubscribed</button></p></Note>}
        {besidesN > 0 && <p className="kcm-p-hint">Going by what it says, {people(besidesN)} in it {besidesN === 1 ? "has" : "have"} unsubscribed, such as “{c.hits[0].value.slice(0, 80)}”. That’s kept as well.</p>}
        {c.means === "field" && !c.field?.key && c.field && <NewField c={c} onChange={(f) => put({ ...c, field: f })} />}
        {said && !idle && <Answers c={c} onChange={put} asked={asks.some((a) => a.what === "answers")} onKeep={() => onChange(change(columns, c.at, "field"))} />}
        {isDay(c) && <Days c={c} onChange={put} />}
      </div>
    </li>
  );
}

function NewField({ c, onChange }: { c: Column; onChange(f: ContactField): void }) {
  const f = c.field!, names = f.label.trim();
  return (
    <div className="kcm-p-col-field">
      <label><span className="kck-sr">What to call “{c.header}”</span><input className="kfield" data-size="sm" value={f.label} maxLength={80} autoComplete="off" aria-invalid={names ? undefined : true} onChange={(e) => onChange({ ...f, label: e.target.value })} onBlur={() => { if (!names) onChange({ ...f, label: labelOf(c.header) }); }} /></label>
      <Choice label={`What “${names || c.header}” holds`} value={f.type} options={TYPES} onChange={(t) => onChange({ ...f, type: t })} />
    </div>
  );
}

/** 03/04/2026 is two days, and only somebody who knows the file can say which. */
function Days({ c, onChange }: { c: Column; onChange(c: Column): void }) {
  const eg = c.order === undefined ? undefined : c.values.find((v) => { const [a, b] = [readDay(v.value, "day"), readDay(v.value, "month")]; return a && b && a.slice(0, 10) !== b.slice(0, 10); })?.value, [ask, setAsk] = useState(c.order === null);
  if (!eg) return null;
  const is = (o: DayOrder) => formatDay(readDay(eg, o)!.slice(0, 10));
  if (c.order && !ask) return <p className="kcm-p-hint">“{eg}” is read as {is(c.order)}. <button type="button" className="kck-link kcm-p-inline" onClick={() => setAsk(true)}>That’s wrong</button></p>;
  return (
    <fieldset className="kcm-p-order">
      <legend>In this file, “{eg}” is</legend>
      {(["day", "month"] as const).map((o) => <label key={o}><input type="radio" name={`order-${c.at}`} checked={c.order === o} onChange={() => onChange({ ...c, order: o })} />{is(o)}</label>)}
    </fieldset>
  );
}

/** The answers in a column that count as one of these, in its own words. */
export const counted = (c: Column, ...as: Verdict[]): string[] => (besides(c) ? c.hits.map((h) => h.value) : [...c.listed.filter((x) => as.includes(c.verdicts[x.value]!)).map((x) => (x.value === DAY ? "any day" : c.several ? `number ${x.value}` : x.value)), ...(c.restN && c.rest && as.includes(c.rest) ? ["anything else"] : [])]);
const valueWords = (c: Column, v: Column["listed"][number]): ReactNode => (v.value === DAY ? <>a day, such as “{v.like}”</> : c.several ? <>number {v.value}</> : <>“{v.value}”</>);
/** What each answer in a column means. Folded away when Kanbo knows them all; open while there's one it doesn't. */
function Answers({ c, onChange, asked, onKeep }: { c: Column; onChange(c: Column): void; asked: boolean; onKeep(): void }) {
  const unknown = c.rest === null || c.listed.some((v) => c.verdicts[v.value] === null), [open, setOpen] = useState(unknown);
  const [first] = useState(() => new Set(c.listed.filter((v) => c.verdicts[v.value] === null).map((v) => v.value))), listed = [...c.listed.filter((v) => first.has(v.value)), ...c.listed.filter((v) => !first.has(v.value))];
  const show = open || asked, options = [{ id: "" as const, label: "Choose" }, ...VERDICTS];
  const one = (key: string, what: ReactNode, name: string, n: number, v: Verdict | null, set: (v: Verdict) => void) => (
    <li key={key} data-ask={v === null ? "" : undefined}><span className="kcm-p-answer">{what} <span className="kck-quiet">{people(n)}</span></span>
      <Choice label={`What ${name} means`} value={v ?? ""} options={v === null ? options : VERDICTS} onChange={(x) => { if (x) set(x as Verdict); }} /></li>
  );
  const groups = VERDICTS.map((v) => [v, c.listed.filter((x) => c.verdicts[x.value] === v.id)] as const).filter(([, l]) => l.length);
  if (!c.listed.length && !c.restN) return <p className="kcm-p-hint">There’s nothing in it, so it says nothing about anybody.</p>;
  return (
    <>
      {!show ? (
        <div className="kcm-p-means">
          {groups.map(([v, l]) => <p key={v.id} data-is={v.id}><strong>{v.label}:</strong> {l.slice(0, 4).map((x, i) => <span key={x.value}>{i ? ", " : ""}{valueWords(c, x)} <span className="kck-quiet">({num(x.n)})</span></span>)}{l.length > 4 ? ` and ${num(l.length - 4)} more` : ""}</p>)}
          {c.restN > 0 && c.rest && <p data-is={c.rest}><strong>{verdictWords(c.rest)}:</strong> anything else <span className="kck-quiet">({num(c.restN)})</span></p>}
          <button type="button" className="kck-link kcm-p-inline" onClick={() => setOpen(true)}>Change what they mean</button>
        </div>
      ) : (
        <ul className="kcm-p-answers">
          {listed.map((v) => one(v.value, valueWords(c, v), v.value === DAY ? "a day" : `“${v.value}”`, v.n, c.verdicts[v.value], (x) => onChange(saysHere(c, v.value, x))))}
          {c.restN > 0 && one("\u0000rest", "Anything else", "anything else", c.restN, c.rest, (x) => onChange(saysHere(c, null, x)))}
        </ul>
      )}
      {c.several && c.speaks === "no" && <p className="kcm-p-hint">Each number is a list or a channel in the other place. If one of them isn’t about email, say so.</p>}
      {c.speaks === "words" && <p className="kcm-p-hint">Only what’s here counts, and the rest of the column is left out. <button type="button" className="kck-link kcm-p-inline" onClick={onKeep}>Keep all of it</button></p>}
      {proves(c) && <p className="kcm-p-hint">Where it’s empty, they haven’t agreed.</p>}
    </>
  );
}
