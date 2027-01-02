/* KANBO — Calendar: pick teammates, or an address, and see when they're busy beside your own days. */
import { useEffect, useRef, useState } from "react";
import { findPeople, isEmail } from "../../../lib/cal/people";
import { IconButton, PersonFace } from "../../primitives";
import type { PanelProps } from "../parts";
import { Fold, useList } from "./bits";

export function Teammates(p: PanelProps) {
  const [q, setQ] = useState(""), [on, setOn] = useState(false), { mates } = p;
  const typed = q.trim(), found = [...findPeople(q, p.people, [...(mates?.all.map((m) => m.email) ?? []), ...p.people.filter((x) => x.id === p.me).map((x) => x.email)]), ...(isEmail(typed) && !p.people.some((x) => x.email.toLowerCase() === typed.toLowerCase()) ? [{ id: "", name: typed, email: typed }] : [])];
  const take = (x: { email: string }) => { mates?.add(x.email); setQ(""); }, keys = useList(found, take);
  // (it's the last thing in the panel: who's found comes into view)
  const list = useRef<HTMLDivElement>(null), open = on && found.length > 0;
  useEffect(() => { if (open) list.current?.scrollIntoView?.({ block: "nearest" }); }, [open, found.length]);
  // (the calendar that only reads can't ask about anybody else's)
  if (!mates || !p.data.writes || !p.data.accounts.length) return null;
  return (
    <Fold name="mates" title="Teammates" folded={p.prefs.folded} onFold={(folded) => p.onPrefs({ folded })}>
      <div className="kcp-who" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOn(false); }}>
        <input className="kfield kcp-find" data-size="sm" data-variant="search" role="combobox" aria-expanded={on && found.length > 0} aria-controls="kcp-who" aria-activedescendant={on && found.length ? `kcp-who-${keys.at}` : undefined} aria-label="See when somebody is busy" placeholder="Name or email" value={q} onFocus={() => setOn(true)} onChange={(e) => { setQ(e.target.value); setOn(true); keys.setAt(0); }}
          onKeyDown={(e) => { if (e.key === "Escape" && (q || on)) { e.stopPropagation(); setQ(""); setOn(false); } else keys.onKey(e); }} />
        {on && found.length > 0 && <div ref={list} className="kcp-found" id="kcp-who" role="listbox" aria-label="People">{found.map((x, i) => (
          <button key={x.email} id={`kcp-who-${i}`} type="button" role="option" aria-selected={i === keys.at} tabIndex={-1} className="kmenu-item" data-at={i === keys.at} onMouseDown={(e) => e.preventDefault()} onClick={() => take(x)}><PersonFace id={x.id} name={x.name} size={20} /><span className="kcp-itemtext" dir="auto">{x.name}</span></button>))}</div>}
        {on && typed && !found.length && <p className="kcp-hint">Nobody here by that name. An email address works too.</p>}
      </div>
      <ul>{mates.all.map((m) => (
        <li key={m.email} className="kcp-mate">
          <span className="kcp-matename" title={m.email}><span className="kcp-dot" style={{ "--c": m.color } as React.CSSProperties} aria-hidden="true" /><span className="kcp-itemtext" dir="auto">{m.name}</span></span>
          <IconButton icon="star" size="sm" pressed={m.pinned} label={m.pinned ? `Don't keep ${m.name} here` : `Keep ${m.name} here`} onClick={() => mates.pin(m.email, !m.pinned)} /><IconButton icon="x" size="sm" label={`Take away ${m.name}`} onClick={() => mates.drop(m.email)} />
          {m.shown !== true && <p className="kcp-hint" role="status">{m.shown === null ? "Asking their calendar…" : m.shown === "failed" ? "Couldn't ask just now. Kanbo will try again." : "Their calendar isn't shared with you, so their times can't be shown."}</p>}
        </li>))}</ul>
      {!mates.all.length && !on && <p className="kcp-hint">See when somebody is busy beside your own days.</p>}
    </Fold>
  );
}
