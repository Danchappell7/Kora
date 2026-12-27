/* Who can see and change a dashboard. */
import { useRef, useState } from "react";
import type { Access, Dashboard, Level } from "../../../../supabase/functions/_shared/crm/types";
import { Button, IconButton, Sheet } from "../../../components/primitives";
import { useCrm } from "../../data/store";
import { LevelPicker, MemberChip, MemberPicker } from "../../kit";
import { useDashboards } from "./useDashboards";

export function AccessSheet({ dashboard, onClose }: { dashboard: Dashboard; onClose(): void }) {
  const crm = useCrm();
  const { setAccess } = useDashboards();
  const [access, set] = useState<Access>(() => ({ workspace: dashboard.access?.workspace ?? 0, members: { ...(dashboard.access?.members ?? {}) } }));
  const [adding, setAdding] = useState(false), [saving, setSaving] = useState(false);
  const add = useRef<HTMLButtonElement>(null);
  const owner = dashboard.createdBy;
  const people = Object.entries(access.members).filter(([id, l]) => l > 0 && id !== owner && crm.member(id));
  const member = (id: string, l: Level | null) => set((a) => { const members = { ...a.members }; if (l == null) delete members[id]; else members[id] = l; return { ...a, members }; });
  const save = async () => { setSaving(true); try { await setAccess(dashboard, access); onClose(); } catch { setSaving(false); } };
  return (
    <Sheet open onClose={onClose} label={`Who can see ${dashboard.name}`} title="Who can see this" width={460}
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={saving} onClick={() => void save()}>Save</Button></>}>
      <ul className="kcg-access">
        <li><span>Everyone in the workspace</span><LevelPicker value={access.workspace} onChange={(l) => set((a) => ({ ...a, workspace: l }))} label="Everyone in the workspace" /></li>
        {owner && crm.member(owner) && <li><MemberChip id={owner} /><span className="kcg-access-own">Made it, full access</span></li>}
        {people.map(([id, l]) => (
          <li key={id}><MemberChip id={id} />
            <span><LevelPicker value={l} onChange={(x) => member(id, x)} label={crm.member(id)?.name ?? "Teammate"} min={1} /><IconButton icon="x" size="sm" label={`Remove ${crm.member(id)?.name ?? "teammate"}`} onClick={() => member(id, null)} /></span>
          </li>
        ))}
      </ul>
      <Button ref={add} size="sm" icon="plus" onClick={() => setAdding(true)}>Add a teammate</Button>
      <MemberPicker anchorRef={add} open={adding} onClose={() => setAdding(false)} multi value={people.map(([id]) => id)}
        onChange={(ids) => set((a) => { const members = { ...a.members }; for (const [id] of people) if (!ids.includes(id)) delete members[id]; for (const id of ids) if (!members[id]) members[id] = 1; return { ...a, members }; })} />
      <p className="kcg-hint">People see the numbers only for objects and lists they have access to. Owners and admins always have full access.</p>
    </Sheet>
  );
}
