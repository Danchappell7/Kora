/* Settings › Objects: what the CRM keeps. The list, then one object's attributes, page, access and details. */
import { useRef, useState } from "react";
import type { CrmObject, OptionColor } from "../../../../supabase/functions/_shared/crm/types";
import { Button, Icon, IconButton, Pill, Segmented, Sheet, Tabs } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import type { MenuItem } from "../../contracts";
import { aiShown } from "../../data/backend";
import { useCrm, useRows } from "../../data/store";
import { AttrIcon, IconPicker, Menu, ObjectIcon, useConfirm } from "../../kit";
import { CrmLink, go } from "../../router";
import { PageLayoutEditor } from "../record/PageLayoutEditor";
import "../record/record.css";
import { useOverlays } from "../../shell/overlays";
import { ACTION_INFO, everyAttr, pageFor, visibleTabs } from "../record/pageConfig";
import { columnInfo, forView } from "../../../../supabase/functions/_shared/crm/filter";
import { AccessEditor } from "./AccessEditor";
import { ActivityKinds } from "./ActivityKinds";
import { AttributeList } from "./AttributeList";
import { FormEditor, newOf } from "./FormEditor";
import { usualPlan } from "./formModel";
import { AdminsOnly } from "./General";
import { Naming } from "./Naming";
import { Block, Field, Grip, Note, SortList, count, escapeTo, lower, moved, useSave, type SortHandle } from "./bits";
import { Gone } from "./SettingsPage";

/** A fair guess at the word for several of them. */
export function pluralOf(word: string): string {
  const w = word.trim();
  if (!w) return "";
  if (/person$/i.test(w)) return w.replace(/(p)erson$/i, "$1eople");
  if (/(child)$/i.test(w)) return `${w}ren`;
  if (/[^aeiou]y$/i.test(w)) return `${w.slice(0, -1)}ies`;
  if (/(s|x|z|ch|sh)$/i.test(w)) return `${w}es`;
  return `${w}s`;
}

export function ObjectsSection({ id, sub }: { id?: string; sub?: string }) {
  const crm = useCrm();
  // /settings/objects/new: the list, with the dialog open over it (the sidebar's + comes here)
  if (id === "new" && !crm.object(id)) return <ObjectList key="new" making />;
  if (id) { const o = crm.object(id); return o ? <ObjectDetail object={o} sub={sub} /> : <Gone what="object" section="objects" />; }
  return <ObjectList />;
}

function ObjectList({ making = false }: { making?: boolean }) {
  const crm = useCrm();
  const [, save] = useSave();
  const [creating, setCreating] = useState(making && crm.isAdmin);
  const shut = () => { setCreating(false); if (making) go({ page: "settings", section: "objects" }, { replace: true }); };
  const [order, setOrder] = useState<string[] | null>(null);
  const objects = [...crm.objects].sort((a, b) => (order ? order.indexOf(a.id) - order.indexOf(b.id) : a.position - b.position));
  const move = async (from: number, to: number) => {
    const next = moved(objects, from, to), before = next[to - 1], after = next[to + 1];
    setOrder(next.map((o) => o.id));
    const position = before && after ? (before.position + after.position) / 2 : after ? after.position - 1 : before.position + 1;
    // two objects can share a place in older workspaces: then everyone gets a fresh one
    if (before && after && position === before.position) await save(async (b) => { for (const [i, o] of next.entries()) await b.saveObject({ id: o.id, position: i }); });
    else await save((b) => b.saveObject({ id: next[to].id, position }));
    setOrder(null);
  };
  return (<>
    <Block title="Objects" body="The kinds of thing you keep. Companies, people and deals come ready; add your own for anything else, such as properties, projects or investors."
      action={crm.isAdmin && <Button variant="primary" size="sm" icon="plus" onClick={() => setCreating(true)}>New object</Button>}>
      <SortList className="kcx-table" items={objects} keyOf={(o) => o.id} nameOf={(o) => o.plural} label="Objects" disabled={!crm.isAdmin} onMove={(a, b) => { void move(a, b); }}>
        {(o, handle) => <ObjectRow object={o} handle={crm.isAdmin ? handle : null} />}
      </SortList>
      <AdminsOnly>Only workspace admins can add objects.</AdminsOnly>
      {creating && <NewObject onClose={shut} />}
    </Block>
    <ActivityKinds />
  </>);
}

function ObjectRow({ object: o, handle }: { object: CrmObject; handle: SortHandle | null }) {
  const crm = useCrm();
  const toast = useToast();
  const [, save] = useSave();
  const remove = useDeleteObject(o);
  const [menu, setMenu] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const can = crm.level({ objectId: o.id }) === 3;
  const attrs = everyAttr(crm.attributes, { objectId: o.id }).length, lists = crm.lists.filter((l) => l.objectId === o.id && !l.archived).length;
  const flip = async () => {
    if (!(await save((b) => b.saveObject({ id: o.id, enabled: !o.enabled })))) return;
    if (o.enabled) toast.action(`${o.plural} switched off. Nothing was deleted.`, "Undo", () => { void save((b) => b.saveObject({ id: o.id, enabled: true })); }, { key: "kcx-obj" });
    else toast.success(`${o.plural} switched on`);
  };
  const items: MenuItem[] = [
    ...(o.enabled ? [{ id: "open", label: `Open ${lower(o.plural)}`, icon: "arrowUpRight", onSelect: () => go({ page: "object", slug: o.slug }) }] : []),
    { id: "page", label: "Record page", icon: "layers", onSelect: () => go({ page: "settings", section: "objects", id: o.slug, sub: "page" }) },
    { id: "access", label: "Access", icon: "lock", onSelect: () => go({ page: "settings", section: "objects", id: o.slug, sub: "access" }) },
    ...(can ? [{ id: "flip", label: o.enabled ? "Switch off" : "Switch on", icon: "archive", divider: true, onSelect: () => { void flip(); } }] : []),
    ...(crm.isAdmin && o.kind === "custom" ? [{ id: "delete", label: "Delete", icon: "trash", danger: true, onSelect: () => { void remove(); } }] : []),
  ];
  return (
    <div className="kcx-thing" data-off={o.enabled ? undefined : ""}>
      {handle && <Grip {...handle} />}
      <ObjectIcon icon={o.icon} color={o.color} size={20} />
      <CrmLink className="kcx-open kcx-thing-name" to={{ page: "settings", section: "objects", id: o.slug }}>{o.plural}</CrmLink>
      {!o.enabled && <Pill tone="neutral">Off</Pill>}{o.kind === "custom" && <Pill tone="neutral">Yours</Pill>}
      <span className="kcx-thing-meta">{count(attrs, "attribute")}{lists ? `, ${count(lists, "list")}` : ""}</span>
      <IconButton ref={btn} size="sm" icon="more" label={`More for ${o.plural}`} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(true)} />
      <Menu anchorRef={btn} open={menu} onClose={() => setMenu(false)} align="end" items={items} label={`More for ${o.plural}`} />
    </div>
  );
}

function useDeleteObject(o: CrmObject) {
  const crm = useCrm();
  const confirm = useConfirm();
  const toast = useToast();
  const [, save] = useSave();
  return async () => {
    const lists = crm.lists.filter((l) => l.objectId === o.id);
    const yes = await confirm({ title: `Delete ${o.plural}?`, danger: true, typed: o.plural, action: "Delete for good", body: `Every one of the ${lower(o.plural)}, with their notes, history and files${lists.length ? `, and ${count(lists.length, "list")} of them,` : ""} will be gone. This can't be undone. Switch it off instead to hide it and keep everything.` });
    if (!yes) return;
    if (await save((b) => b.deleteObject(o.id).then(() => true))) { toast.success(`${o.plural} deleted`); go({ page: "settings", section: "objects" }, { replace: true }); }
  };
}

/** Makes an object and opens its attributes. Any screen can show it: the sidebar's + does. */
export function NewObject({ onClose }: { onClose(): void }) {
  const crm = useCrm();
  const [busy, save] = useSave();
  const [one, setOne] = useState(""), [many, setMany] = useState<string | null>(null);
  const [icon, setIcon] = useState("layers"), [color, setColor] = useState<OptionColor>("teal");
  const [shared, setShared] = useState<"team" | "admins">("team");
  const [tried, setTried] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const plural = many ?? pluralOf(one);
  const twin = crm.objects.find((o) => [o.singular, o.plural].some((n) => n.toLowerCase() === plural.trim().toLowerCase() || n.toLowerCase() === one.trim().toLowerCase()));
  const problem = !one.trim() ? "Say what one of them is called." : twin ? `You already have ${twin.plural}.` : null;
  const create = async () => {
    setTried(true);
    if (problem) { field.current?.focus(); return; }
    const o = await save((b) => b.saveObject({ singular: one.trim(), plural: plural.trim(), icon, color, access: { workspace: shared === "team" ? 2 : 0, members: {} } }));
    if (!o) return;
    onClose();
    go({ page: "settings", section: "objects", id: o.slug });
  };
  return (
    <Sheet open onClose={onClose} label="New object" title="New object" width={480} initialFocus={field}
      footer={<><Button onClick={onClose} disabled={busy}>Cancel</Button><Button variant="primary" loading={busy} onClick={() => { void create(); }}>Create object</Button></>}>
      <form className="kcx-form" onKeyDown={escapeTo(onClose, !one.trim())} onSubmit={(e) => { e.preventDefault(); void create(); }}>
        <Field label="One of them is called" error={tried || twin ? problem : null}>{(p) => <span className="kcx-named"><IconPicker value={icon} color={color} onChange={setIcon} onColor={setColor} label="Object icon" /><input {...p} ref={field} className="kfield" value={one} maxLength={60} placeholder="Property" onChange={(e) => setOne(e.target.value)} /></span>}</Field>
        <Field label="Several of them are called">{(p) => <input {...p} className="kfield" value={plural} maxLength={60} placeholder="Properties" onChange={(e) => setMany(e.target.value)} />}</Field>
        <div className="kcx-field"><span className="kcx-label">Who can use it</span><Segmented ariaLabel="Who can use it" value={shared} onChange={setShared} options={[{ value: "team", label: "Everyone on the team" }, { value: "admins", label: "Only admins, for now" }]} /></div>
        <Note>If it's a step or a process rather than a thing, such as a pipeline, make a list instead. Lists sit on top of objects you already have.</Note>
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Sheet>
  );
}

const SUBS = [{ id: "attributes", label: "Attributes" }, { id: "page", label: "Record page" }, { id: "form", label: "New record form" }, { id: "access", label: "Access" }, { id: "details", label: "Name and icon" }] as const;
type Sub = typeof SUBS[number]["id"];

function ObjectDetail({ object: o, sub }: { object: CrmObject; sub?: string }) {
  const crm = useCrm();
  const [, save] = useSave();
  const at: Sub = SUBS.find((s) => s.id === sub)?.id ?? "attributes";
  const src = { objectId: o.id };
  const can = crm.level(src) === 3;
  return (
    <>
      <div className="kcx-detail-head">
        <Tabs label={`${o.plural} settings`} mode="tabs" value={at} items={[...SUBS]} onChange={(v) => go({ page: "settings", section: "objects", id: o.slug, sub: v === "attributes" ? undefined : v }, { replace: true })} />
        {o.enabled && <CrmLink className="kcx-link" to={{ page: "object", slug: o.slug }}>Open {lower(o.plural)}</CrmLink>}
      </div>
      {!o.enabled && <Note>{o.plural} is switched off, so nobody sees it in the CRM. {can && <button type="button" className="kcx-link" onClick={() => { void save((b) => b.saveObject({ id: o.id, enabled: true })); }}>Switch it on</button>}</Note>}
      {!can && <Note>You can look, but only people with full access to {lower(o.plural)} can change this.</Note>}
      {at === "attributes" && <AttributeList src={src} canEdit={can} />}
      {at === "page" && <PageSummary object={o} canEdit={can} />}
      {at === "form" && <ObjectForm object={o} canEdit={can} />}
      {at === "access" && <AccessEditor tasks access={o.access} what={o.plural} canEdit={can} onSave={async (access) => !!(await save((b) => b.saveObject({ id: o.id, access })))} extra="Lists have their own access." />}
      {at === "details" && <ObjectNames object={o} canEdit={can} />}
    </>
  );
}

function ObjectForm({ object: o, canEdit }: { object: CrmObject; canEdit: boolean }) {
  const crm = useCrm();
  const over = useOverlays();
  const [, save] = useSave();
  const attrs = crm.attrsOf({ objectId: o.id });
  return <FormEditor title="New record form" body={`What people are asked for when they add ${/^[aeiou]/i.test(o.singular) ? "an" : "a"} ${lower(o.singular)}, and in what order.`} attrs={attrs} form={o.form} usual={usualPlan(attrs, o)} canEdit={canEdit}
    heading={newOf(o.singular)} button={`Add ${lower(o.singular)}`} onSave={(form) => save((b) => b.saveObject({ id: o.id, form }))}
    action={o.enabled && crm.level({ objectId: o.id }) >= 2 && <Button size="sm" onClick={() => over.createRecord({ objectId: o.id })}>Open the form</Button>} />;
}

/** What a record's page shows now, in miniature, and the way to change it. */
function PageSummary({ object: o, canEdit }: { object: CrmObject; canEdit: boolean }) {
  const crm = useCrm();
  const [editing, setEditing] = useState(false);
  const attrs = crm.attrsOf({ objectId: o.id });
  const page = pageFor(o, attrs), ctx = forView(crm.evalCtx());
  const title = (id: string) => crm.attr(id)?.title ?? columnInfo({ attr: id } as never, ctx)?.title ?? "";
  const hidden = page.hiddenAttrs.map(title).filter(Boolean);
  return (
    <Block title="Record page" body={`What everyone sees when they open one of the ${lower(o.plural)}.`} action={canEdit && <Button variant="primary" size="sm" onClick={() => setEditing(true)}>Change the layout</Button>}>
      <div className="kcx-mock" role="img" aria-label={`Highlights: ${page.highlights.map((h) => columnInfo(h, ctx)?.title).filter(Boolean).join(", ") || "none"}. Tabs: ${visibleTabs(page, attrs).map((t) => t.label).join(", ")}. Side panel: ${page.sections.map((s) => s.title).join(", ")}.`}>
        <div className="kcx-mock-head"><ObjectIcon icon={o.icon} color={o.color} size={24} /><b>{an1(o.singular)}</b><span className="kcx-mock-acts">{page.actions.slice(0, 4).map((a) => <Icon key={a} name={ACTION_INFO[a].icon} size={14} sw={1.75} />)}</span></div>
        <div className="kcx-mock-cols">
          <div className="kcx-mock-main">
            <div className="kcx-mock-tabs">{visibleTabs(page, attrs).map((t, i) => <span key={t.id} data-on={i === 0 || undefined}>{t.label}</span>)}</div>
            {page.showSummary && crm.functions && aiShown(crm) && <div className="kcx-mock-sum">Summary, written by AI</div>}
            <div className="kcx-mock-hl">{page.highlights.map((h, i) => { const c = columnInfo(h, ctx); return c ? <span key={i}><AttrIcon type={c.attr?.type ?? "text"} size={12} />{c.title}</span> : null; })}</div>
          </div>
          <div className="kcx-mock-side">{page.sections.filter((s) => s.attrs.length).map((s) => <div key={s.id}><b>{s.title}</b>{s.attrs.slice(0, 7).map((a) => <span key={a}>{title(a)}</span>)}{s.attrs.length > 7 && <i>{count(s.attrs.length - 7, "more", "more")}</i>}</div>)}</div>
        </div>
      </div>
      {hidden.length > 0 && <p className="kcx-hint">Hidden from the page: {hidden.slice(0, 8).join(", ")}{hidden.length > 8 ? ` and ${hidden.length - 8} more` : ""}.</p>}
      {editing && <PageLayoutEditor objectId={o.id} onClose={() => setEditing(false)} />}
    </Block>
  );
}
const an1 = (singular: string) => `${/^[aeiou]/i.test(singular) ? "An" : "A"} ${lower(singular)}`;

function ObjectNames({ object: o, canEdit }: { object: CrmObject; canEdit: boolean }) {
  const crm = useCrm();
  const toast = useToast();
  const [busy, save] = useSave();
  const remove = useDeleteObject(o);
  const { rows, state } = useRows({ objectId: o.id });
  const [one, setOne] = useState(o.singular), [many, setMany] = useState(o.plural);
  const [icon, setIcon] = useState(o.icon), [color, setColor] = useState(o.color);
  const dirty = one.trim() !== o.singular || many.trim() !== o.plural || icon !== o.icon || color !== o.color;
  const put = async () => { if (one.trim() && many.trim() && (await save((b) => b.saveObject({ id: o.id, singular: one.trim(), plural: many.trim(), icon, color })))) toast.success("Saved"); };
  return (
    <>
      <Block title="Name and icon">
        <form className="kcx-form kcx-narrow" onSubmit={(e) => { e.preventDefault(); void put(); }}>
          <Field label="One of them is called" error={one.trim() ? null : "Say what one of them is called."}>{(p) => <span className="kcx-named"><IconPicker value={icon} color={color} onChange={setIcon} onColor={setColor} label="Object icon" disabled={!canEdit} /><input {...p} className="kfield" disabled={!canEdit} value={one} maxLength={60} onChange={(e) => setOne(e.target.value)} /></span>}</Field>
          <Field label="Several of them are called" error={many.trim() ? null : "Say what several of them are called."}>{(p) => <input {...p} className="kfield" disabled={!canEdit} value={many} maxLength={60} onChange={(e) => setMany(e.target.value)} />}</Field>
          {canEdit && <div className="kcx-acts"><Button type="submit" variant="primary" loading={busy} disabled={!dirty || !one.trim() || !many.trim()}>Save</Button></div>}
        </form>
        <p className="kcx-hint">{state === "ready" ? `${count(rows.length, "record")} of the 50,000 an object can hold.` : "Counting records…"} In formulas and the API it's called <code className="mono">{o.slug}</code>, which doesn't change.</p>
      </Block>
      <Naming object={o} rows={rows} ready={state === "ready"} canEdit={canEdit} />
      {canEdit && (
        <Block title={o.enabled ? "Switch it off" : "Switch it on"} body={o.enabled ? `Hides ${lower(o.plural)} everywhere. Everything is kept, and you can switch it back on.` : `Brings ${lower(o.plural)} back as they were.`}
          action={<Button size="sm" onClick={() => { void save((b) => b.saveObject({ id: o.id, enabled: !o.enabled })); }}>{o.enabled ? "Switch off" : "Switch on"}</Button>} />
      )}
      {crm.isAdmin && o.kind === "custom" && <Block title={`Delete ${lower(o.plural)}`} body="Deletes every record, their notes and their history, for good." action={<Button size="sm" variant="danger" onClick={() => { void remove(); }}>Delete</Button>} />}
    </>
  );
}
