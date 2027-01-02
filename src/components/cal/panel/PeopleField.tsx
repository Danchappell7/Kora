/* KANBO — Calendar: who's in an event, what they've said, and asking more people in. */
import { useEffect, useRef, useState } from "react";
import type { EventPerson } from "../../../data/types";
import { answersWords, findPeople, isEmail, nameOf, onlyMeans, readPeople, sameEmail, writeTo, type Guest } from "../../../lib/cal/people";
import { Icon, PersonFace } from "../../primitives";
import type { CalPerson } from "../parts";
import { asked, Item, Pick, useList } from "./bits";

const SAID = { yes: "Yes", no: "No", maybe: "Maybe", asked: "" } as const, FEW = 6;
export function PeopleField({ guests, known, people, title, can, onChange, mine }: {
  /** as the form has them; known: what the calendar says about each (their answers) */
  guests: Guest[]; known: EventPerson[]; people: CalPerson[]; title: string; can: boolean; onChange(g: Guest[]): void; /** your own address, in something new */ mine?: string;
}) {
  const [q, setQ] = useState(""), [on, setOn] = useState(false), [all, setAll] = useState(false), [left, setLeft] = useState(""), box = useRef<HTMLInputElement>(null), typed = q.trim();
  const found = [...findPeople(q, people, [...guests.map((g) => g.email), ...(mine ? [mine] : [])]), ...(isEmail(typed) && !guests.some((g) => sameEmail(g.email, typed)) && !people.some((p) => sameEmail(p.email, typed)) ? [{ id: "", name: typed, email: typed }] : [])];
  const add = (some: Guest[]) => { const next = some.filter((s) => !guests.some((g) => sameEmail(g.email, s.email))); if (next.length) onChange([...guests, ...next]); };
  const keys = useList(found, (x) => { add([x.id ? { email: x.email, name: x.name } : { email: x.email }]); setQ(""); });
  // (addresses pasted or typed with a comma go in by themselves; what isn't one stays in the box)
  const type = (v: string) => { const r = /[,;\n]/.test(v) || (/\s/.test(v.trim()) && v.includes("@")) ? readPeople(v) : null; if (r?.people.length) { add(r.people); setQ(r.rest); } else setQ(v); setOn(true); setLeft(""); keys.setAt(0); };
  /** about to be sent: what's still in the box is taken in, if it can only mean one. false: it can't, and the box says so */
  const settle = (): boolean => {
    const r = readPeople(q), hits = r.rest ? onlyMeans(r.rest, people.filter((p) => isEmail(p.email) && !(mine && sameEmail(p.email, mine)))) : [];
    if (r.people.length || hits?.length) add([...r.people, ...(hits ?? []).map((p) => ({ email: p.email, name: p.name }))]);
    setQ(hits ? "" : r.rest); setOn(false); if (hits) { setLeft(""); return true; }
    setLeft(r.rest); box.current?.focus(); return false;
  }, now = useRef(settle); now.current = settle;
  useEffect(() => { if (!can) return; const mineNow = () => now.current(); asked.now = mineNow; return () => { if (asked.now === mineNow) asked.now = null; }; }, [can]);
  const shown = all || guests.length <= FEW + 1 ? guests : guests.slice(0, FEW), about = (g: Guest) => known.find((k) => sameEmail(k.email, g.email)), said = answersWords(known);
  return (
    <div className="kcp-people">
      {guests.length > 0 && <p className="kcp-peoplesum">{guests.length === 1 ? "1 person" : `${guests.length} people`}{said && `: ${said}`}
        <a className="kcp-link" href={writeTo(guests.filter((g) => !about(g)?.self && !sameEmail(g.email, mine ?? "")).map((g) => g.email), title)}>Email them</a></p>}
      <ul>{shown.map((g) => {
        const k = about(g), who = people.find((p) => sameEmail(p.email, g.email)), name = who?.name || nameOf(g), r = k?.rsvp ?? (k?.declined ? "no" : undefined), fixed = k?.organizer || k?.self;
        const line = <><PersonFace id={who?.id} name={name} size={20} /><span className="kcp-itemtext" dir="auto" data-no={r === "no" || undefined}>{name}{k?.self && " (you)"}</span>
          <small>{[k?.organizer && "Organiser", g.optional && "Optional"].filter(Boolean).join(", ")}</small>{r && SAID[r] && <span className="kcp-said" data-said={r}>{r !== "maybe" && <Icon name={r === "yes" ? "check" : "x"} size={12} sw={2.25} />}{SAID[r]}</span>}</>;
        return <li key={g.email} title={`${g.email}${k?.note ? `: “${k.note}”` : ""}`}>{can && !fixed
          ? <Pick label={name} text={line} quiet width={200}>{(close) => <><Item on={!!g.optional} many onClick={() => { onChange(guests.map((x) => (x === g ? { ...x, optional: x.optional ? undefined : true } : x)).map(({ optional, ...x }) => (optional ? { ...x, optional } : x))); close(); }}>Needn't be there</Item><Item icon="x" onClick={() => { onChange(guests.filter((x) => x !== g)); close(); }}>Take out</Item></>}</Pick>
          : <span className="kcp-person">{line}</span>}{k?.note && <p className="kcp-hint">“{k.note}”</p>}</li>;
      })}</ul>
      {guests.length > FEW + 1 && <button type="button" className="kcp-link" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${guests.length}`}</button>}
      {can && <div className="kcp-who">
        <input ref={box} className="kfield kcp-bare" role="combobox" aria-invalid={!!left || undefined} aria-describedby={left ? "kcp-left" : undefined} aria-expanded={on && found.length > 0} aria-controls="kcp-ask" aria-activedescendant={on && found.length ? `kcp-ask-${keys.at}` : undefined} aria-label="Ask somebody" placeholder={guests.length ? "Ask somebody else" : "Ask people"} value={q} inputMode="email" autoCapitalize="none" autoComplete="off"
          onFocus={() => setOn(true)} onBlur={() => { setOn(false); const r = readPeople(q); if (r.people.length) { add(r.people); setQ(r.rest); } }} onChange={(e) => type(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Escape" && (q || on)) { e.stopPropagation(); setQ(""); setOn(false); setLeft(""); } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !keys.moved) e.preventDefault(); else if (e.key === "Enter" && !typed && !keys.moved) e.preventDefault(); else if (e.key === "Backspace" && !q && guests.length && !about(guests[guests.length - 1])) onChange(guests.slice(0, -1)); else if (on || e.key === "Enter") { if (!keys.onKey(e) && e.key === "Enter") e.preventDefault(); } }} />
        {on && found.length > 0 && <div className="kcp-found" id="kcp-ask" role="listbox" aria-label="People">{found.map((x, i) => (
          <button key={x.email} id={`kcp-ask-${i}`} type="button" role="option" aria-selected={i === keys.at} tabIndex={-1} className="kmenu-item" data-at={i === keys.at} onMouseDown={(e) => e.preventDefault()} onClick={() => { add([x.id ? { email: x.email, name: x.name } : { email: x.email }]); setQ(""); }}><PersonFace id={x.id} name={x.name} size={20} /><span className="kcp-itemtext" dir="auto">{x.name}</span></button>))}</div>}
        {left ? <p id="kcp-left" role="alert" className="kcp-timebad">“{left}” hasn’t been added. Pick somebody from the list, or type their whole email address.</p> : on && typed.length > 1 && !found.length && <p className="kcp-hint">{typed.includes("@") ? "Go on: that isn't a whole address yet." : "Nobody here by that name. An email address works too."}</p>}
      </div>}
    </div>
  );
}
