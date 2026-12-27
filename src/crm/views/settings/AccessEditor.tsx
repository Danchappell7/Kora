/* Who can see and change an object or a list. Each change saves at once; the line on top says what it comes to. */
import { useRef, useState } from "react";
import type { Access, Id, Level } from "../../../../supabase/functions/_shared/crm/types";
import { Button, IconButton } from "../../../components/primitives";
import { useCrm } from "../../data/store";
import { LevelPicker, MemberChip, MemberPicker, useConfirm } from "../../kit";
import { Block, Note, describeAccess, useInPlace } from "./bits";

export function AccessEditor({ access: saved, onSave, what, canEdit: may = true, readOnly, plain, extra, tasks, records = true }: {
  access: Access; onSave(a: Access): Promise<boolean>; what: string; canEdit?: boolean; extra?: string;
  /** shown to look at, saying who can change it (a Share sheet; a settings page says so itself) */ readOnly?: boolean;
  /** no heading: the sheet it's in has one */ plain?: boolean;
  /** its records can have tasks, which stay Kanbo's own: says so once not everyone can see them */ tasks?: boolean;
  /** an object or a list, so each level is about its records; false for a workflow */ records?: boolean;
}) {
  const canEdit = may && !readOnly;
  const crm = useCrm();
  const confirm = useConfirm();
  // changes made quickly save one after the other, each on top of the last
  const [access, send] = useInPlace(saved, onSave);
  const [adding, setAdding] = useState(false), [already, setAlready] = useState<string | null>(null);
  const add = useRef<HTMLButtonElement>(null);
  const isBoss = (id: Id) => { const r = crm.member(id)?.role; return r === "owner" || r === "admin"; };
  const people = Object.entries(access.members).filter(([id, l]) => l > access.workspace && crm.member(id) && !isBoss(id) && crm.member(id)!.role !== "guest").map(([id, l]) => ({ id, level: l as Level }));

  const put = async (next: Access) => {
    const mine = crm.isAdmin ? 3 : Math.max(next.workspace, next.members[crm.me.id] ?? 0);
    if (mine < 3 && !(await confirm({ title: "Give up your own full access?", body: `You won't be able to change ${what}'s settings afterwards. An admin can give it back.`, action: "Give it up", danger: true }))) return;
    setAlready(null); send(next);
  };
  const pick = (id: Id | undefined) => {
    setAdding(false);
    if (!id) return;
    const has = access.members[id] ?? 0, name = crm.member(id)?.name ?? "They";
    if (isBoss(id)) setAlready(id === crm.me.id ? "You have full access already, as you look after the workspace." : `${name} has full access already, as they look after the workspace.`);
    else if (has > access.workspace) setAlready(`${name} is in the list already. Change what they can do beside their name.`);
    else setMember(id, Math.min(3, access.workspace + 1) as Level);
  };
  const setMember = (id: Id, level: Level | null) => { const members = { ...access.members }; if (level === null) delete members[id]; else members[id] = level; void put({ ...access, members }); };

  return (
    <Block title={plain ? undefined : "Access"} body={<><span className="kcx-access-say" role="status">{describeAccess(access, crm.members)}</span> Owners and admins always have full access, and guests never see the CRM.{extra ? ` ${extra}` : ""}</>}>
      {readOnly && <Note>Only people with full access can change this.</Note>}
      <ul className="kcx-plain kcx-table">
        <li className="kcx-person"><span className="kcx-person-name">Everyone in the workspace</span><LevelPicker records={records} value={access.workspace} label="Everyone in the workspace" disabled={!canEdit} onChange={(l) => { void put({ ...access, workspace: l }); }} /></li>
        {people.map((p) => (
          <li key={p.id} className="kcx-person"><span className="kcx-person-name"><MemberChip id={p.id} size={20} /></span>
            <LevelPicker records={records} value={p.level} label={crm.member(p.id)!.name} min={Math.min(3, access.workspace + 1) as Level} disabled={!canEdit} onChange={(l) => setMember(p.id, l)} />
            {canEdit && <IconButton size="sm" icon="x" label={`${crm.member(p.id)!.name}: same as everyone`} onClick={() => setMember(p.id, null)} />}
          </li>
        ))}
      </ul>
      {canEdit && access.workspace < 3 && (
        <>
          <Button ref={add} size="sm" variant="ghost" icon="plus" onClick={() => setAdding(true)}>{access.workspace ? "Give someone more" : "Give someone access"}</Button>
          <MemberPicker anchorRef={add} open={adding} onClose={() => setAdding(false)} value={[]} onChange={(ids) => pick(ids[0])} />
          {already && <p className="kcx-hint" role="status">{already}</p>}
        </>
      )}
      {tasks && access.workspace === 0 && <p className="kcx-hint">Tasks about these records can still be read by everyone on the team, like any Kanbo task.</p>}
      {access.workspace === 3 && <p className="kcx-hint">Everyone already has full access.</p>}
    </Block>
  );
}
