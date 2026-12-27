/* Settings › Lists: every list, then one list's attributes, access and details. */
import { useRef, useState } from "react";
import type { CrmList } from "../../../../supabase/functions/_shared/crm/types";
import { Button, EmptyState, Icon, IconButton, Pill, Sheet, Tabs } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import type { MenuItem } from "../../contracts";
import { useCrm, useRows } from "../../data/store";
import { IconPicker, Menu, ObjectIcon, useConfirm } from "../../kit";
import { CrmLink, go } from "../../router";
import { AccessEditor } from "../settings/AccessEditor";
import { AttributeList } from "../settings/AttributeList";
import { FormEditor } from "../settings/FormEditor";
import { usualPlan } from "../settings/formModel";
import { Block, Check, Field, Grip, Note, SortList, count, escapeTo, lower, moved, useSave, type SortHandle } from "../settings/bits";
import { Gone } from "../settings/SettingsPage";
import { copyForm, copyEntries } from "./makeList";
import { CreateList } from "./CreateList";

export function ListsSection({ id, sub }: { id?: string; sub?: string }) {
  const crm = useCrm();
  if (id) { const l = crm.list(id); return l ? <ListDetail list={l} sub={sub} /> : <Gone what="list" section="lists" />; }
  return <Lists />;
}

/** The things you can do to a whole list, shared by its row and its page. */
function useListActions(l: CrmList) {
  const crm = useCrm();
  const toast = useToast();
  const confirm = useConfirm();
  const [busy, save] = useSave();
  const put = (archived: boolean) => save((b) => b.saveList({ id: l.id, archived }));
  return {
    busy, save,
    archive: async () => { if (await put(true)) toast.action(`${l.name} archived`, "Undo", () => { void put(false); }, { key: "kcx-list" }); },
    restore: async () => { if (await put(false)) toast.action(`${l.name} is back`, "Undo", () => { void put(true); }, { key: "kcx-list" }); },
    remove: async () => {
      const object = crm.object(l.objectId);
      const yes = await confirm({ title: `Delete ${l.name}?`, danger: true, typed: l.name, action: "Delete for good", body: `The list goes, with its own attributes, its views and what it knows about each entry. The ${lower(object?.plural ?? "records")} in it stay where they are. This can't be undone.` });
      if (yes && (await save((b) => b.deleteList(l.id).then(() => true)))) { toast.success(`${l.name} deleted`); go({ page: "settings", section: "lists" }, { replace: true }); }
    },
  };
}

function Lists() {
  const crm = useCrm();
  const [creating, setCreating] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [, save] = useSave();
  const [order, setOrder] = useState<string[] | null>(null);
  const all = [...crm.lists].sort((a, b) => (order ? order.indexOf(a.id) - order.indexOf(b.id) : a.position - b.position));
  const live = all.filter((l) => !l.archived), archived = all.filter((l) => l.archived);
  const move = async (from: number, to: number) => {
    const next = moved(live, from, to), before = next[to - 1], after = next[to + 1];
    setOrder([...next, ...archived].map((l) => l.id));
    const position = before && after ? (before.position + after.position) / 2 : after ? after.position - 1 : before.position + 1;
    if (before && after && !(position > before.position && position < after.position)) await save(async (b) => { for (const [i, l] of next.entries()) await b.saveList({ id: l.id, position: i }); });
    else await save((b) => b.saveList({ id: next[to].id, position }));
    setOrder(null);
  };
  return (
    <Block title="Lists" body="Records, followed through something you're doing. Each list has its own details, views and access." action={live.length > 0 && <Button variant="primary" size="sm" icon="plus" onClick={() => setCreating(true)}>New list</Button>}>
      {live.length ? (
          <SortList className="kcx-table" items={live} keyOf={(l) => l.id} nameOf={(l) => l.name} label="Lists" disabled={!crm.isAdmin} onMove={(a, b) => { void move(a, b); }}>
            {(l, handle) => <ListRow list={l} handle={crm.isAdmin && live.length > 1 ? handle : null} />}
          </SortList>)
        : <EmptyState size="sm" title="No lists yet" body="Start from a template: a sales pipeline, hiring, an event, a raise." action={<Button variant="primary" icon="plus" onClick={() => setCreating(true)}>New list</Button>} />}
      {archived.length > 0 && (
        <div className="kcx-archived">
          <button type="button" className="kcx-disclose" aria-expanded={showArchived} onClick={() => setShowArchived((v) => !v)}><Icon name={showArchived ? "chevronDown" : "chevronRight"} size={14} />{count(archived.length, "archived list")}</button>
          {showArchived && <ul className="kcx-plain kcx-table">{archived.map((l) => <li key={l.id}><ListRow list={l} /></li>)}</ul>}
        </div>
      )}
      {creating && <CreateList onClose={() => setCreating(false)} />}
    </Block>
  );
}

function ListRow({ list: l, handle = null }: { list: CrmList; handle?: SortHandle | null }) {
  const crm = useCrm();
  const { archive, restore, remove } = useListActions(l);
  const [menu, setMenu] = useState(false), [copying, setCopying] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const can = crm.level({ listId: l.id }) === 3;
  const items: MenuItem[] = [
    ...(l.archived ? [] : [{ id: "open", label: "Open the list", icon: "arrowUpRight", onSelect: () => go({ page: "list", id: l.id }) }, { id: "copy", label: "Duplicate", icon: "copy", onSelect: () => setCopying(true) }]),
    ...(can ? [
      l.archived ? { id: "restore", label: "Restore", icon: "refresh", onSelect: () => { void restore(); } } : { id: "archive", label: "Archive", icon: "archive", divider: true, onSelect: () => { void archive(); } },
      { id: "delete", label: "Delete", icon: "trash", danger: true, onSelect: () => { void remove(); } },
    ] : []),
  ];
  return (
    <div className="kcx-thing" data-off={l.archived ? "" : undefined}>
      {handle && <Grip {...handle} />}
      <ObjectIcon icon={l.icon} color={l.color} size={20} />
      <CrmLink className="kcx-open kcx-thing-name" to={{ page: "settings", section: "lists", id: l.id }}>{l.name}</CrmLink>
      {l.access.workspace === 0 && <Pill tone="neutral" icon="lock">Private</Pill>}
      <span className="kcx-thing-meta">{crm.object(l.objectId)?.plural}, {count(crm.attrsOf({ listId: l.id }).length, "attribute")}</span>
      {items.length > 0 && <IconButton ref={btn} size="sm" icon="more" label={`More for ${l.name}`} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(true)} />}
      <Menu anchorRef={btn} open={menu} onClose={() => setMenu(false)} align="end" items={items} label={`More for ${l.name}`} />
      {copying && <DuplicateList list={l} onClose={() => setCopying(false)} />}
    </div>
  );
}

export function DuplicateList({ list, onClose }: { list: CrmList; onClose(): void }) {
  const toast = useToast();
  const [busy, save] = useSave();
  const { rows, state } = useRows({ listId: list.id });
  const [name, setName] = useState(`${list.name} copy`), [entries, setEntries] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const run = async () => {
    if (!name.trim()) { field.current?.focus(); return; }
    // the copy is there whatever happens to its entries: say so rather than make a second one
    let short = "";
    const made = await save(async (b) => {
      const copy = await b.duplicateList(list.id, name.trim());
      try { await copyForm(b, list, copy); } catch { /* the usual form does until somebody sets it again */ }
      if (entries && rows.length) try { await copyEntries(b, list.id, copy, rows); } catch (e) { short = e instanceof Error && e.message ? e.message : "Something stopped it."; }
      return copy;
    });
    if (made) { if (short) toast.error(`${made.name} is ready, but not every entry went in. ${short}`); else toast.success(`${made.name} is ready`); onClose(); go({ page: "list", id: made.id }); }
  };
  return (
    <Sheet open onClose={onClose} label={`Duplicate ${list.name}`} title={`Duplicate ${list.name}`} width={420} initialFocus={field}
      footer={<><Button onClick={onClose} disabled={busy}>Cancel</Button><Button variant="primary" loading={busy} disabled={!name.trim()} onClick={() => { void run(); }}>Duplicate</Button></>}>
      <form className="kcx-form" onKeyDown={escapeTo(onClose, name === `${list.name} copy`)} onSubmit={(e) => { e.preventDefault(); void run(); }}>
        <Field label="Name" error={name.trim() ? null : "Give the copy a name."}>{(p) => <input {...p} ref={field} className="kfield" value={name} maxLength={100} onFocus={(e) => e.target.select()} onChange={(e) => setName(e.target.value)} />}</Field>
        <p className="kcx-hint">Copies its attributes, what adding asks, shared views and access. The two are separate from then on.</p>
        {rows.length > 0 && <Check checked={entries} disabled={busy || state !== "ready"} onChange={setEntries}>Put the same {count(rows.length, "entry", "entries")} in it, with what's filled in on each</Check>}
      </form>
    </Sheet>
  );
}

const SUBS = [{ id: "attributes", label: "Attributes" }, { id: "form", label: "What adding asks" }, { id: "access", label: "Access" }, { id: "details", label: "Name and icon" }] as const;
type Sub = typeof SUBS[number]["id"];

function ListDetail({ list: l, sub }: { list: CrmList; sub?: string }) {
  const crm = useCrm();
  const toast = useToast();
  const acts = useListActions(l);
  const [copying, setCopying] = useState(false);
  const { rows, state } = useRows({ listId: l.id });
  const [name, setName] = useState(l.name), [icon, setIcon] = useState(l.icon), [color, setColor] = useState(l.color);
  const at: Sub = SUBS.find((s) => s.id === sub)?.id ?? "attributes";
  const can = crm.level({ listId: l.id }) === 3;
  const object = crm.object(l.objectId);
  const dirty = name.trim() !== l.name || icon !== l.icon || color !== l.color;
  const put = async () => { if (name.trim() && (await acts.save((b) => b.saveList({ id: l.id, name: name.trim(), icon, color })))) toast.success("Saved"); };
  return (
    <>
      <div className="kcx-detail-head">
        <Tabs label={`${l.name} settings`} mode="tabs" value={at} items={[...SUBS]} onChange={(v) => go({ page: "settings", section: "lists", id: l.id, sub: v === "attributes" ? undefined : v }, { replace: true })} />
        {!l.archived && <CrmLink className="kcx-link" to={{ page: "list", id: l.id }}>Open the list</CrmLink>}
      </div>
      {l.archived && <Note>This list is archived. {can && <button type="button" className="kcx-link" onClick={() => { void acts.restore(); }}>Restore it</button>}</Note>}
      {!can && <Note>You can look, but only people with full access to {l.name} can change this.</Note>}
      {at === "attributes" && <AttributeList src={{ listId: l.id }} canEdit={can} />}
      {at === "form" && <FormEditor title="What adding asks" body={`What people are asked for when they put ${lower(object?.plural ?? "records")} in this list. Only the list's own details: the record keeps its own.`} attrs={crm.attrsOf({ listId: l.id })} form={l.form} usual={usualPlan(crm.attrsOf({ listId: l.id }), "list")} canEdit={can}
        heading={`Add to ${l.name}`} button="Add" onSave={(form) => acts.save((b) => b.saveList({ id: l.id, form }))} />}
      {at === "access" && <AccessEditor access={l.access} what={l.name} canEdit={can} onSave={async (access) => !!(await acts.save((b) => b.saveList({ id: l.id, access })))} extra={`To see ${lower(object?.plural ?? "the records")} in it, they need access to those too.`} />}
      {at === "details" && (
        <>
          <Block title="Name and icon">
            <form className="kcx-form kcx-narrow" onSubmit={(e) => { e.preventDefault(); void put(); }}>
              <Field label="Name" error={name.trim() ? null : "Give the list a name."}>{(p) => <span className="kcx-named"><IconPicker value={icon} color={color} onChange={setIcon} onColor={setColor} label="List icon" disabled={!can} /><input {...p} className="kfield" disabled={!can} value={name} maxLength={100} onChange={(e) => setName(e.target.value)} /></span>}</Field>
              {can && <div className="kcx-acts"><Button type="submit" variant="primary" loading={acts.busy} disabled={!dirty || !name.trim()}>Save</Button></div>}
            </form>
            <p className="kcx-hint">A list of {lower(object?.plural ?? "records")}{state === "ready" ? `, with ${count(rows.length, "entry", "entries")}` : ""}.</p>
          </Block>
          {!l.archived && <Block title="Duplicate" body="A copy with the same attributes, shared views and access. Start it empty, or with the same entries." action={<Button size="sm" icon="copy" onClick={() => setCopying(true)}>Duplicate</Button>} />}
          {can && !l.archived && <Block title="Archive" body="Takes it out of everyone's way. Nothing is lost, and you can restore it here." action={<Button size="sm" icon="archive" onClick={() => { void acts.archive(); }}>Archive</Button>} />}
          {can && <Block title="Delete" body={`Deletes the list and its own details, for good. The ${lower(object?.plural ?? "records")} themselves stay.`} action={<Button size="sm" variant="danger" onClick={() => { void acts.remove(); }}>Delete</Button>} />}
        </>
      )}
      {copying && <DuplicateList list={l} onClose={() => setCopying(false)} />}
    </>
  );
}
