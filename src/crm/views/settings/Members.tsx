/* Settings › People and access: what each object and list lets people do, and the same for each person. */
import type { Access, Id, Level, Member } from "../../../../supabase/functions/_shared/crm/types";
import { useState } from "react";
import { Button, EmptyState, Pill } from "../../../components/primitives";
import { useCrm } from "../../data/store";
import { LevelPicker, MemberChip, ObjectIcon } from "../../kit";
import { CrmLink } from "../../router";
import { Block, Note, describeAccess, levelOf, useSave } from "./bits";
import { HandOver, LeftBehind } from "./HandOver";
import { Gone } from "./SettingsPage";

interface Place { id: Id; kind: "objects" | "lists"; at: string; name: string; icon: string; color: Parameters<typeof ObjectIcon>[0]["color"]; access: Access; mine: Level }
function usePlaces(): { objects: Place[]; lists: Place[] } {
  const crm = useCrm();
  return {
    objects: crm.objects.filter((o) => o.enabled).sort((a, b) => a.position - b.position).map((o) => ({ id: o.id, kind: "objects", at: o.slug, name: o.plural, icon: o.icon, color: o.color, access: o.access, mine: crm.level({ objectId: o.id }) })),
    lists: crm.lists.filter((l) => !l.archived).sort((a, b) => a.position - b.position).map((l) => ({ id: l.id, kind: "lists", at: l.id, name: l.name, icon: l.icon, color: l.color, access: l.access, mine: crm.level({ listId: l.id }) })),
  };
}
const ROLE: Record<Member["role"], string> = { owner: "Owner", admin: "Admin", member: "Member", guest: "Guest" };

/** "Edits 4, views 1, can't see 2" */
export function personLine(m: Member, places: { access: Access }[]): string {
  if (m.role === "owner" || m.role === "admin") return "Full access to everything";
  if (m.role === "guest") return "Doesn't see the CRM";
  const n = [0, 0, 0, 0];
  for (const p of places) n[levelOf(p.access, m).level]++;
  if (!places.length) return "Nothing to see yet";
  for (const [l, all] of [[3, "Full access to everything"], [2, "Adds and edits everything"], [1, "Views everything"], [0, "Can't see anything"]] as const) if (n[l] === places.length) return all;
  return [n[3] && `full access to ${n[3]}`, n[2] && `adds and edits ${n[2]}`, n[1] && `views ${n[1]}`, n[0] && `can't see ${n[0]}`].filter(Boolean).join(", ").replace(/^./, (c) => c.toUpperCase());
}

export function MembersSection({ id }: { id?: string }) {
  const crm = useCrm();
  const { objects, lists } = usePlaces();
  if (id) { const m = crm.member(id); return m ? <Person member={m} /> : <Gone what="person" section="members" />; }
  const order = { owner: 0, admin: 1, member: 2, guest: 3 };
  const people = [...crm.members].sort((a, b) => order[a.role] - order[b.role] || a.name.localeCompare(b.name));
  const lines = (places: Place[]) => (
    <ul className="kcx-plain kcx-table">
      {places.map((p) => (
        <li key={p.id} className="kcx-access-row"><ObjectIcon icon={p.icon} color={p.color} size={20} /><CrmLink className="kcx-open" to={{ page: "settings", section: p.kind, id: p.at, sub: "access" }}>{p.name}</CrmLink><span>{describeAccess(p.access, crm.members)}</span></li>
      ))}
    </ul>
  );
  return (
    <>
      <Block title="Objects" body="Choose one to change who can see and edit it. Owners and admins always have full access.">{lines(objects)}</Block>
      <Block title="Lists" body="A list has its own access, on top of what it holds.">
        {lists.length ? lines(lists) : <EmptyState size="sm" title="No lists yet" body="When you make one, who sees it is shown here." />}
      </Block>
      <Block title="People" body={<>Everyone in the workspace. Invite people and change their role in <a className="kcx-link" href="/people">Kanbo's People page</a>.</>}>
        <ul className="kcx-plain kcx-table">
          {people.map((m) => (
            <li key={m.id} className="kcx-access-row"><MemberChip id={m.id} size={20} nameless />
              <CrmLink className="kcx-open" to={{ page: "settings", section: "members", id: m.id }}>{m.name}{m.id === crm.me.id ? " (you)" : ""}</CrmLink>
              <span>{personLine(m, [...objects, ...lists])}</span>{m.role !== "member" && <Pill tone="neutral">{ROLE[m.role]}</Pill>}
            </li>
          ))}
        </ul>
      </Block>
      {crm.isAdmin && <LeftBehind />}
    </>
  );
}

function Person({ member: m }: { member: Member }) {
  const crm = useCrm();
  const [busy, save] = useSave();
  const { objects, lists } = usePlaces();
  const fixed = m.role !== "member";
  const [handing, setHanding] = useState(false);
  const set = (p: Place, level: Level) => {
    const members = { ...p.access.members };
    if (level <= p.access.workspace) delete members[m.id]; else members[m.id] = level;
    const access = { ...p.access, members };
    void save((b): Promise<unknown> => (p.kind === "objects" ? b.saveObject({ id: p.id, access }) : b.saveList({ id: p.id, access })));
  };
  const rows = (places: Place[]) => (
    <ul className="kcx-plain kcx-table">
      {places.map((p) => {
        const { level, why } = levelOf(p.access, m);
        return (
          <li key={p.id} className="kcx-access-row"><ObjectIcon icon={p.icon} color={p.color} size={20} /><CrmLink className="kcx-open" to={{ page: "settings", section: p.kind, id: p.at, sub: "access" }}>{p.name}</CrmLink><span>{why}</span>
            <LevelPicker records value={level} label={`${m.name} and ${p.name}`} min={p.access.workspace} disabled={fixed || busy || p.mine < 3} onChange={(l) => set(p, l)} />
          </li>
        );
      })}
    </ul>
  );
  return (
    <>
      <div className="kcx-face"><MemberChip id={m.id} size={24} /><span className="kcx-face-mail">{m.email}</span><Pill tone="neutral">{ROLE[m.role]}</Pill></div>
      {m.role === "guest" ? <Note>Guests work on the projects they're invited to. They don't see the CRM at all.</Note> : fixed ? <Note>{m.role === "owner" ? "The owner" : "An admin"} has full access to everything, so there's nothing to change here.</Note>
        : <p className="kcx-body">What {m.name.split(" ")[0]} can do is what everyone can do, plus anything given to them here. To give them less than everyone, lower everyone first.</p>}
      {m.role !== "guest" && <><Block title="Objects">{rows(objects)}</Block>{lists.length > 0 && <Block title="Lists">{rows(lists)}</Block>}</>}
      {crm.isAdmin && m.role !== "guest" && <Block title="Hand over" body={`When ${m.id === crm.me.id ? "you leave or change" : `${m.name.split(" ")[0]} leaves or changes`} role: see what ${m.id === crm.me.id ? "you look" : "they look"} after, and pass it to someone else. ${m.id === crm.me.id ? "" : "Best done before taking them out of the workspace, but it works afterwards too."}`} action={<Button size="sm" onClick={() => setHanding(true)}>Hand over</Button>} />}
      {handing && <HandOver from={m.id} name={m.name} onClose={() => setHanding(false)} />}
    </>
  );
}
