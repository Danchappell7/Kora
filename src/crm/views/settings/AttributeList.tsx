/* The attributes of an object or a list, in order: add, change, move, archive, restore, delete. */
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type RefObject } from "react";
import type { Attribute, Id, ViewColumn } from "../../../../supabase/functions/_shared/crm/types";
import { Button, EmptyState, Icon, IconButton, Pill } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import type { MenuItem, Src } from "../../contracts";
import { aiShown } from "../../data/backend";
import { useCrm } from "../../data/store";
import { AttrIcon, Menu, useConfirm } from "../../kit";
import { slugify } from "../../../../supabase/functions/_shared/crm/values";
import { everyAttr } from "../record/pageConfig";
import { AttributeDialog, KindIcon, type AttributeDialogProps } from "./AttributeDialog";
import { KINDS, fillFirstView, guessKind, kindsFor, plainAttribute, readyAsNamed, usedIn, type Kind } from "./attributeModel";
import { Block, Grip, SortList, count, lower, moved, objectOfSrc, typeLabel, useSave, type SortHandle } from "./bits";

export function AttributeList({ src, canEdit }: { src: Src; canEdit: boolean }) {
  const crm = useCrm();
  const toast = useToast();
  const confirm = useConfirm();
  const [, save] = useSave();
  const [open, setOpen] = useState<Attribute | "new" | null>(null);
  const [start, setStart] = useState<AttributeDialogProps["start"]>();
  const adder = useRef<HTMLInputElement>(null), quick = useRef(false);
  const [q, setQ] = useState("");
  const [order, setOrder] = useState<Id[] | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const mine = crm.attributes.filter((a) => (src.listId ? a.listId === src.listId : a.objectId === src.objectId)).sort((a, b) => a.position - b.position);
  const live = mine.filter((a) => !a.archived), archived = mine.filter((a) => a.archived);
  const sorted = useMemo(() => (order ? [...live].sort((a, b) => (order.indexOf(a.id) + 1 || 1e9) - (order.indexOf(b.id) + 1 || 1e9)) : live), [order, live]);
  const f = q.trim().toLowerCase();
  const shown = f ? sorted.filter((a) => `${a.title} ${a.slug} ${typeLabel(a)}`.toLowerCase().includes(f)) : sorted;
  const object = objectOfSrc(crm, src);
  const on = src.listId ? crm.list(src.listId)?.name ?? "this list" : lower(object?.plural ?? "records");

  // a new object's one table gains each attribute as it's made, one at a time
  const latest = useRef(crm);
  latest.current = crm;
  const views = useRef<{ made: Attribute[]; columns: ViewColumn[] | null; last: Promise<unknown> }>({ made: [], columns: null, last: Promise.resolve() });
  const show = (a: Attribute) => {
    if (object?.kind !== "custom" || src.listId || a.objectId !== object.id) return;
    const v = views.current;
    v.last = v.last.then(async () => {
      const now = latest.current, shared = now.viewsOf(src).filter((x) => !x.personal);
      if (shared.length !== 1 || shared[0].kind !== "table") return;
      const before = [...now.attributes.filter((x) => x.objectId === a.objectId && x.position < a.position && !v.made.some((m) => m.id === x.id)).sort((x, y) => x.position - y.position), ...v.made].filter((x) => x.id !== a.id);
      const columns = fillFirstView(v.columns ?? shared[0].config.columns, before, a.id);
      if (!columns) return;
      const { config } = shared[0];
      // the attribute is what matters: a table that can't be changed is no reason to stop
      try { await now.backend.saveView({ id: shared[0].id, config: { ...config, columns } }); v.columns = columns; v.made.push(a); } catch { v.columns = null; }
    });
  };
  const create = () => { quick.current = false; setStart(undefined); setOpen("new"); };
  const shut = () => { setOpen(null); if (quick.current) window.setTimeout(() => adder.current?.focus(), 0); };
  const move = async (from: number, to: number) => {
    const next = moved(sorted, from, to).map((a) => a.id);
    setOrder(next);
    await save((b) => b.reorderAttributes([...next, ...archived.map((a) => a.id)]));
    setOrder(null);
  };
  const archive = async (a: Attribute) => {
    // records called by it go back to their usual name; undoing puts both back
    const called = !a.listId && object?.nameAttribute === a.id ? object : undefined;
    if (await save((b) => b.saveAttribute({ id: a.id, archived: true }))) toast.action(`${a.title} archived. ${called ? `${called.plural} go back to their usual name.` : "What it holds is kept."}`, "Undo", () => { void save(async (b) => { await b.saveAttribute({ id: a.id, archived: false }); if (called) await b.saveObject({ id: called.id, nameAttribute: a.id }); }); }, { key: "kcx-attr" });
  };
  const restore = async (a: Attribute) => { if (await save((b) => b.saveAttribute({ id: a.id, archived: false }))) toast.action(`${a.title} is back`, "Undo", () => { void save((b) => b.saveAttribute({ id: a.id, archived: true })); }, { key: "kcx-attr" }); };
  const remove = async (a: Attribute) => {
    const other = a.config.inverse ? crm.attr(a.config.inverse) : undefined;
    const reads = crm.attributes.filter((x) => x.id !== a.id && x.config.expr?.includes(`{${a.slug}}`) && (x.objectId === a.objectId || x.listId));
    const used = usedIn(a.id, crm);
    const yes = await confirm({
      title: `Delete ${a.title}?`, danger: true, action: "Delete for good", typed: a.title,
      body: <>Everything it holds on every one of the {on} goes with it, along with its history. This can't be undone.{other && <> {other.title} on {lower(crm.object(other.objectId ?? "")?.plural ?? "the other side")} is deleted too.</>}{reads.length > 0 && <> {reads.map((x) => x.title).join(", ")} {reads.length === 1 ? "uses it and will stop" : "use it and will stop"} working.</>}{object?.nameAttribute === a.id && !a.listId && <> {object.plural} are called by it, and will go back to their usual name.</>}{used && <> It's used in {used}, which will have to do without it.</>} Archive it instead to keep the data out of sight.</>,
    });
    if (yes && (await save((b) => b.deleteAttribute(a.id).then(() => true)))) toast.success(`${a.title} deleted`);
  };

  return (
    <Block title="Attributes" body={src.listId ? `The list's own details. They belong to a record's place in ${on}, not to the record itself.` : `What each ${lower(object?.singular ?? "record")} holds. The order here is the order in the side panel.`}
      action={canEdit && <Button variant="primary" size="sm" icon="plus" onClick={create}>New attribute</Button>}>
      {mine.length > 8 && <input className="kfield kcx-find" data-size="sm" data-variant="search" type="search" placeholder="Find an attribute" aria-label="Find an attribute" value={q} onChange={(e) => setQ(e.target.value)} />}
      {!live.length ? <EmptyState size="sm" title="No attributes yet" body={src.listId ? "Add a stage, an owner or a date to track each record through the list." : "Add the first thing you want to keep about each one."} />
        : !shown.length ? <p className="kcx-hint">No attribute matches “{q.trim()}”.</p>
        : <SortList className="kcx-table" items={shown} keyOf={(a) => a.id} nameOf={(a) => a.title} label="Attributes" disabled={!canEdit || !!f} onMove={(a, b) => { void move(a, b); }}>
            {(a, handle) => <AttrRow attr={a} handle={canEdit && !f ? handle : null} canEdit={canEdit} onOpen={() => setOpen(a)} onArchive={() => { void archive(a); }} onDelete={() => { void remove(a); }} />}
          </SortList>}
      {canEdit && !f && <QuickAdd src={src} onAdded={show} inputRef={adder} focusFirst={live.filter((a) => !a.system).length === (src.listId ? 1 : 0) && live.length < 4} onDialog={(s) => { quick.current = true; setStart(s); setOpen("new"); }} />}
      {archived.length > 0 && (
        <div className="kcx-archived">
          <button type="button" className="kcx-disclose" aria-expanded={showArchived} onClick={() => setShowArchived((v) => !v)}><Icon name={showArchived ? "chevronDown" : "chevronRight"} size={14} />{count(archived.length, "archived attribute")}</button>
          {showArchived && <ul className="kcx-plain kcx-table">{archived.map((a) => (
            <li key={a.id} className="kcx-attr" data-archived=""><AttrIcon type={a.type} size={16} /><span className="kcx-attr-title">{a.title}</span><span className="kcx-attr-type">{typeLabel(a)}</span>
              {canEdit && <span className="kcx-attr-acts"><Button size="sm" variant="ghost" onClick={() => { void restore(a); }}>Restore</Button>{!a.system && <IconButton size="sm" icon="trash" tone="danger" label={`Delete ${a.title}`} onClick={() => { void remove(a); }} />}</span>}
            </li>))}</ul>}
        </div>
      )}
      {open && <AttributeDialog src={src} attribute={open === "new" ? undefined : open} start={start} quiet onSaved={(a) => { if (open !== "new") return; show(a); adder.current?.dispatchEvent(new Event("kcx-added")); }} onClose={shut} />}
    </Block>
  );
}

/** The next attribute, straight into the list: its name, what it seems to hold, Enter. Only ones that need more first open the dialog. */
function QuickAdd({ src, onAdded, inputRef, focusFirst, onDialog }: { src: Src; onAdded(a: Attribute): void; inputRef: RefObject<HTMLInputElement>; /** nothing here yet: this is what people came to do */ focusFirst: boolean; onDialog(start: NonNullable<AttributeDialogProps["start"]>): void }) {
  const crm = useCrm();
  const [, save] = useSave();
  const [title, setTitle] = useState("");
  const [picked, setPicked] = useState<Kind | null>(null);
  const [said, setSaid] = useState(""), twinId = useId();
  const siblings = everyAttr(crm.attributes, src);
  const guess = useMemo(() => guessKind(title, crm.objects.filter((o) => o.enabled)), [title, crm.objects]);
  const kind = picked ?? guess?.kind ?? KINDS[0], kinds = kindsFor(aiShown(crm));
  const t = title.trim();
  const twin = t ? siblings.find((a) => a.title.trim().toLowerCase() === t.toLowerCase()) : undefined;
  const clear = () => { setTitle(""); setPicked(null); };
  useEffect(() => {
    // not on a phone, where the keyboard would cover what they came to see
    if (focusFirst && window.matchMedia?.("(pointer: fine)")?.matches) window.setTimeout(() => { if (!document.querySelector("[role=dialog]")) inputRef.current?.focus({ preventScroll: true }); }, 0);
  }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  // the dialog it opened made the attribute: start afresh. Cancelled, the name stays to be tried another way.
  useEffect(() => { const el = inputRef.current; el?.addEventListener("kcx-added", clear); return () => el?.removeEventListener("kcx-added", clear); }, [inputRef]);
  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (!t) { inputRef.current?.focus(); return; }
    if (twin) return;
    if (!readyAsNamed(kind)) { onDialog({ title: t, kind, ...(kind.type === "record" && guess?.target ? { target: guess.target } : {}) }); return; }
    // clear straight away, so the next one can be typed while this one saves
    clear(); setSaid(""); inputRef.current?.focus();
    const slugs = crm.attributes.filter((a) => (src.listId ? a.listId === src.listId : a.objectId === src.objectId)).map((a) => a.slug);
    const made = await save((b) => b.saveAttribute({ ...plainAttribute(kind, t, crm.settings.currency), objectId: src.objectId ?? null, listId: src.listId ?? null, slug: slugify(t, slugs) }));
    if (made) { if (made[0]) onAdded(made[0]); setSaid(`${t} added, as ${lower(kind.title)}`); inputRef.current?.scrollIntoView?.({ block: "nearest" }); }
    else if (!inputRef.current?.value) { setTitle(t); setPicked(kind); }
  };
  return (
    <form className="kcx-quick" onSubmit={(e) => { void add(e); }}>
      <KindIcon kind={t ? kind : KINDS[0]} />
      <input ref={inputRef} className="kcx-quick-name" data-focus-ring="none" aria-label="Add an attribute: its name" aria-invalid={!!twin || undefined} aria-describedby={twin ? twinId : undefined} placeholder="Add another: type its name, then Enter" value={title} maxLength={80} autoComplete="off" enterKeyHint="done"
        onChange={(e) => { setTitle(e.target.value); if (!e.target.value) setPicked(null); }} onKeyDown={(e) => { if (e.key === "Escape" && title) { e.stopPropagation(); clear(); } }} />
      {t && (
        <>
          <select className="kfield kcx-quick-kind" data-size="sm" aria-label={`What ${t} holds`} value={kind.id} onChange={(e) => setPicked(KINDS.find((k) => k.id === e.target.value) ?? null)}>
            {[...new Set(kinds.map((k) => k.group))].map((g) => <optgroup key={g} label={g}>{kinds.filter((k) => k.group === g).map((k) => <option key={k.id} value={k.id}>{k.title}</option>)}</optgroup>)}
          </select>
          <Button type="submit" size="sm" disabled={!!twin}>{readyAsNamed(kind) ? "Add" : "Next"}</Button>
        </>
      )}
      {twin && <p id={twinId} className="kcx-error kcx-quick-twin" role="alert">There's already an attribute called {twin.title}.</p>}
      <span className="sr-only" role="status">{said}</span>
    </form>
  );
}

function AttrRow({ attr: a, handle, canEdit, onOpen, onArchive, onDelete }: { attr: Attribute; handle: SortHandle | null; canEdit: boolean; onOpen(): void; onArchive(): void; onDelete(): void }) {
  const crm = useCrm();
  const toast = useToast();
  const [menu, setMenu] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const isName = !a.listId && (a.slug === "name" || a.type === "name");
  const inverse = a.config.inverse ? crm.attr(a.config.inverse) : undefined;
  const items: MenuItem[] = [
    { id: "edit", label: "Edit", icon: "pen", onSelect: onOpen },
    { id: "slug", label: "Copy its name for formulas", icon: "copy", onSelect: () => { void navigator.clipboard?.writeText(`{${a.slug}}`).then(() => toast.success(`Copied {${a.slug}}`), () => toast.error("Your browser didn't allow copying.")); } },
    ...(isName ? [] : [{ id: "archive", label: "Archive", icon: "archive", divider: true, onSelect: onArchive }]),
    ...(a.system || isName ? [] : [{ id: "delete", label: "Delete", icon: "trash", danger: true, onSelect: onDelete }]),
  ];
  return (
    <div className="kcx-attr">
      {handle ? <Grip {...handle} /> : null}
      <AttrIcon type={a.type} size={16} />
      <button type="button" className="kcx-attr-title kcx-open" disabled={!canEdit} onClick={onOpen} title={a.description || (a.title.length > 40 ? a.title : undefined)}>{a.title}</button>
      <span className="kcx-attr-flags">
        {!a.listId && a.objectId && crm.object(a.objectId)?.nameAttribute === a.id && <Pill tone="neutral">Called by this</Pill>}{a.required && <Pill tone="neutral">Required</Pill>}{a.unique && <Pill tone="neutral">Unique</Pill>}{a.config.ai && <Pill tone="accent" icon="sparkles">AI</Pill>}
      </span>
      <span className="kcx-attr-type">{typeLabel(a)}{a.type === "record" && a.config.objects?.length ? `: ${a.config.objects.map((id) => crm.object(id)?.plural).filter(Boolean).join(", ")}${inverse ? ", two-way" : ""}` : ""}</span>
      {canEdit && <span className="kcx-attr-acts"><IconButton ref={btn} size="sm" icon="more" label={`More for ${a.title}`} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(true)} /><Menu anchorRef={btn} open={menu} onClose={() => setMenu(false)} align="end" items={items} label={`More for ${a.title}`} /></span>}
    </div>
  );
}
