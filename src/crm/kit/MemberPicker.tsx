/* KANBO CRM KIT: choosing teammates. You first, then everyone by name; guests can't see the CRM, so they aren't here. */
import { useMemo, useRef, type RefObject } from "react";
import type { Id } from "../../../supabase/functions/_shared/crm/types";
import type { MemberPickerProps } from "./types";
import { useCrm } from "../data/store";
import { Icon } from "../../components/primitives/Icon";
import { Pop } from "./base";
import { MemberAvatar } from "./atoms";
import { PickList, type PickItem } from "./PickList";

/** In a filter: whoever is looking at the view. */
export const ME_TOKEN = "$me";
export interface MemberPickBodyProps { multi?: boolean; value: Id[]; onChange(ids: Id[]): void; onDone(): void; onTab?(shift: boolean): void; inputRef?: RefObject<HTMLInputElement>; /** offers "Current user" */ token?: boolean; /** who that is, in words: whoever is looking, unless a workflow says otherwise */ me?: string; /** leaves out the person using it */ others?: boolean; initialQuery?: string }
export function MemberPickBody({ multi, value, onChange, onDone, onTab, inputRef, token, me = "whoever is looking", others, initialQuery }: MemberPickBodyProps) {
  const crm = useCrm();
  const items = useMemo<PickItem[]>(() => {
    const people = crm.members.filter((m) => (m.role !== "guest" || value.includes(m.id)) && !(others && m.id === crm.me.id)).sort((a, b) => Number(b.id === crm.me.id) - Number(a.id === crm.me.id) || a.name.localeCompare(b.name));
    return [
      ...(token ? [{ id: ME_TOKEN, label: "Current user", keywords: "me myself viewer", on: value.includes(ME_TOKEN), lead: <span className="kck-lead-icon"><Icon name="user" size={14} sw={1.75} /></span>, meta: me }] : []),
      ...people.map((m) => ({ id: m.id, label: m.id === crm.me.id ? `${m.name} (you)` : m.name, keywords: `${m.email} ${m.id === crm.me.id ? "me" : ""}`, on: value.includes(m.id), lead: <MemberAvatar id={m.id} size={20} /> })),
    ];
  }, [crm, value, token, me, others]);
  const toggle = (id: Id) => {
    if (multi) onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id]);
    else { if (value[0] !== id) onChange([id]); onDone(); }
  };
  return (
    <PickList label={multi ? "Choose teammates" : "Choose a teammate"} placeholder="Search teammates" empty={others && !items.length ? "Nobody else is on the team yet" : undefined} items={items} multi={multi} inputRef={inputRef} initialQuery={initialQuery}
      onPick={(i) => toggle(i.id)} onSubmit={onDone}
      onTab={(shift, i) => { if (i && !value.includes(i.id)) { if (multi) onChange([...value, i.id]); else onChange([i.id]); } if (onTab) onTab(shift); else onDone(); }}
      footer={value.length ? <><span>{multi && value.length > 1 ? `${value.length} chosen` : ""}</span><button type="button" className="kck-link" onClick={() => { onChange([]); if (!multi) onDone(); }}>{multi ? "Clear all" : "Clear"}</button></> : undefined} />
  );
}

export function MemberPicker({ multi, value, onChange, anchorRef, open, onClose, token, me, others }: MemberPickerProps) {
  const field = useRef<HTMLInputElement>(null);
  return (
    <Pop open={open} anchorRef={anchorRef} onClose={onClose} label="Choose teammates" initialFocus={field} fitAnchor minWidth={260} width="min(300px, calc(100vw - 16px))">
      {open && <MemberPickBody multi={multi} value={value} onChange={onChange} onDone={onClose} inputRef={field} token={token} me={me} others={others} />}
    </Pop>
  );
}
