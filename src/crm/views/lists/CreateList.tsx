/* New list: start from a template or from nothing, on any object. */
import { useMemo, useRef, useState } from "react";
import type { Id, OptionColor } from "../../../../supabase/functions/_shared/crm/types";
import { LIST_TEMPLATES, type ListTemplate } from "../../../../supabase/functions/_shared/crm/listTemplates";
import { Button, Icon, Segmented, Sheet } from "../../../components/primitives";
import { useCrm } from "../../data/store";
import { AttrIcon, IconPicker, ObjectIcon, OptionPill } from "../../kit";
import { go, useCrmRoute } from "../../router";
import { Field, Note, escapeTo, lower, useSave } from "../settings/bits";
import { makeList } from "./makeList";
import "./lists.css";

export interface CreateListProps { objectId?: Id; onClose(): void }

export function CreateList({ objectId: given, onClose }: CreateListProps) {
  const crm = useCrm(), at = useCrmRoute();
  // opened from an object's own pages, or from another list, it starts with the same records
  const [objectId] = useState(() => given ?? (at.page === "object" || at.page === "record" ? crm.object(at.slug) : at.page === "list" ? crm.object(crm.list(at.id)?.objectId ?? "") : at.page === "settings" && at.section === "objects" && at.id ? crm.object(at.id) : undefined)?.id);
  const [picked, setPicked] = useState<ListTemplate | "blank" | null>(null);
  return picked ? <Setup key={picked === "blank" ? "blank" : picked.id} template={picked === "blank" ? null : picked} objectId={objectId} onBack={() => setPicked(null)} onClose={onClose} /> : <Gallery objectId={objectId} onPick={setPicked} onClose={onClose} />;
}

function Gallery({ objectId, onPick, onClose }: { objectId?: Id; onPick(t: ListTemplate | "blank"): void; onClose(): void }) {
  const crm = useCrm();
  const blank = useRef<HTMLButtonElement>(null);
  const start = objectId ? crm.object(objectId) : undefined;
  // templates for the object it was opened from come first
  const templates = useMemo(() => [...LIST_TEMPLATES].sort((a, b) => Number(b.object === start?.slug) - Number(a.object === start?.slug)), [start?.slug]);
  return (
    <Sheet open onClose={onClose} label="New list" title="New list" width={860} initialFocus={blank}>
      <p className="kcx-lede">A list follows records through something you're doing: a pipeline, a hire, an event. A record can be in many lists, with different details in each.</p>
      <div className="kcx-gallery">
        <button ref={blank} type="button" className="kcx-tpl kcx-tpl-blank" onClick={() => onPick("blank")}>
          <span className="kcx-tpl-plus"><Icon name="plus" size={18} /></span>
          <span className="kcx-tpl-name">Start from scratch</span>
          <span className="kcx-tpl-blurb">{start ? `An empty list of ${lower(start.plural)}, with three stages to change.` : "An empty list, with three stages to change."}</span>
        </button>
        {templates.map((t) => {
          const o = crm.object(t.object);
          const status = t.attributes.find((a) => a.type === "status");
          return (
            <button key={t.id} type="button" className="kcx-tpl" onClick={() => onPick(t)} aria-label={`${t.name}: ${t.blurb}`}>
              <span className="kcx-tpl-head"><ObjectIcon icon={t.icon} color={t.color} size={24} /><span className="kcx-tpl-of">{o?.plural ?? t.object}</span></span>
              <span className="kcx-tpl-name">{t.name}</span>
              <span className="kcx-tpl-blurb">{t.blurb}</span>
              <span className="kcx-tpl-stages" aria-hidden="true">{(status?.config?.options ?? []).map((s) => <i key={s.id} data-c={s.color} />)}</span>
            </button>
          );
        })}
      </div>
    </Sheet>
  );
}

function Setup({ template, objectId, onBack, onClose }: { template: ListTemplate | null; objectId?: Id; onBack(): void; onClose(): void }) {
  const crm = useCrm();
  const [busy, save] = useSave();
  const objects = crm.objects.filter((o) => o.enabled && crm.level({ objectId: o.id }) >= 2);
  const own = crm.object(objectId ?? "") ?? (template ? crm.object(template.object) : undefined) ?? objects[0];
  const [name, setName] = useState(template?.name ?? "");
  const [icon, setIcon] = useState(template?.icon ?? "list");
  const [color, setColor] = useState<OptionColor>(template?.color ?? "blue");
  const [object, setObject] = useState<Id>(own?.id ?? "");
  const [shared, setShared] = useState<"team" | "me">("team");
  const [tried, setTried] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const twin = crm.lists.find((l) => !l.archived && l.name.trim().toLowerCase() === name.trim().toLowerCase());
  const problem = !name.trim() ? "Give the list a name." : null;

  const create = async () => {
    setTried(true);
    if (problem || !object) { field.current?.focus(); return; }
    const list = await save((b) => makeList(b, crm, { name, icon, color, objectId: object, shared: shared === "team", template }));
    if (!list) return;
    onClose();
    go({ page: "list", id: list.id });
  };
  const preview = template?.attributes.filter((a) => a.type !== "record" || (a.config?.objects ?? []).some((s) => crm.object(s)?.enabled)) ?? [];
  return (
    <Sheet open onClose={onClose} label={template ? `New list from ${template.name}` : "New list"} title={template?.name ?? "New list"} width={600} initialFocus={field}
      footer={<><Button variant="ghost" icon="arrowLeft" className="kcx-foot-left" disabled={busy} onClick={onBack}>Templates</Button><Button onClick={onClose} disabled={busy}>Cancel</Button><Button variant="primary" loading={busy} onClick={() => { void create(); }}>Create list</Button></>}>
      <form className="kcx-form" onKeyDown={escapeTo(onClose, name.trim() === (template?.name ?? ""))} onSubmit={(e) => { e.preventDefault(); void create(); }}>
        {template && <p className="kcx-body">{template.about}</p>}
        <Field label="Name" error={tried ? problem : null} hint={twin ? `You already have a list called ${twin.name}. That's allowed, but easy to mix up.` : undefined}>
          {(p) => <span className="kcx-named"><IconPicker value={icon} color={color} onChange={setIcon} onColor={setColor} label="List icon" /><input {...p} ref={field} className="kfield" value={name} maxLength={80} placeholder="Autumn launch" onChange={(e) => setName(e.target.value)} /></span>}
        </Field>
        <Field label="A list of" hint="This can't change once the list is made.">
          {(p) => <select {...p} className="kfield" value={object} onChange={(e) => setObject(e.target.value)}>{objects.map((o) => <option key={o.id} value={o.id}>{o.plural}</option>)}</select>}
        </Field>
        <div className="kcx-field">
          <span className="kcx-label">Who can see it</span>
          <Segmented ariaLabel="Who can see it" value={shared} onChange={setShared} options={[{ value: "team", label: "Everyone on the team" }, { value: "me", label: "Only me, for now" }]} />
          {shared === "me" && <p className="kcx-hint">Workspace admins can always see it. Add people later in the list's settings.</p>}
        </div>
        {template && (
          <div className="kcx-field">
            <span className="kcx-label">Comes with</span>
            <ul className="kcx-comes">
              {preview.map((a) => (
                <li key={a.slug}><AttrIcon type={a.type} size={14} /><span>{a.title}</span>{a.type === "status" && <span className="kcx-comes-stages">{(a.config?.options ?? []).map((o) => <OptionPill key={o.id} option={o} />)}</span>}</li>
              ))}
            </ul>
            <Note>Everything here can be renamed, changed or removed later.</Note>
          </div>
        )}
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Sheet>
  );
}
