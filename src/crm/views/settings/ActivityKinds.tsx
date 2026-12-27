/* Settings › Objects › Kinds of activity: what people can log besides calls and meetings, and what each one asks for. */
import { useId, useRef, useState } from "react";
import type { ActivityKind, KindAttr, KindAttrType, OptionColor } from "../../../../supabase/functions/_shared/crm/types";
import { Button, EmptyState, Icon, IconButton, Pill, Sheet } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import type { MenuItem } from "../../contracts";
import { useCrm, useSide } from "../../data/store";
import { AttrIcon, IconPicker, Menu, ObjectIcon, Skeleton, useConfirm } from "../../kit";
import { slugify } from "../../../../supabase/functions/_shared/crm/values";
import { Block, Check, Field, Grip, Note, SortList, count, escapeTo, lower, moved, useInPlace, type SortHandle } from "./bits";

/** Every screen that shows kinds reads them under this key, so a change here is there straight away. */
export const KINDS_KEY = "activity-kinds";
const MOST = 30, FIELDS = 10;
const TYPES: { type: KindAttrType; title: string }[] = [{ type: "text", title: "Text" }, { type: "number", title: "Number" }, { type: "date", title: "Date" }, { type: "checkbox", title: "Checkbox" }, { type: "select", title: "Select" }, { type: "url", title: "Link" }];
const STARTERS: Pick<ActivityKind, "name" | "icon" | "color" | "attributes">[] = [
  { name: "Site visit", icon: "flag", color: "teal", attributes: [{ id: "who_came", title: "Who came", type: "text" }, { id: "verdict", title: "Verdict", type: "select", options: [{ id: "keen", title: "Keen" }, { id: "unsure", title: "Unsure" }, { id: "not-for-them", title: "Not for them" }] }] },
  { name: "Demo", icon: "eye", color: "violet", attributes: [{ id: "shown", title: "What was shown", type: "text" }, { id: "recording", title: "Recording", type: "url" }] },
  { name: "Letter sent", icon: "send", color: "orange", attributes: [{ id: "about", title: "What about", type: "text" }] },
];
const said = (e: unknown, or: string) => (e instanceof Error && e.message ? e.message : or);

export function ActivityKinds() {
  const crm = useCrm();
  const toast = useToast();
  const confirm = useConfirm();
  const side = useSide<ActivityKind[]>(KINDS_KEY, (b) => b.activityKinds());
  const [open, setOpen] = useState<Partial<ActivityKind> | null>(null), [old, setOld] = useState(false);
  const all = [...(side.data ?? [])].sort((a, b) => a.position - b.position);
  const live = all.filter((k) => !k.archived), archived = all.filter((k) => k.archived);
  const [ids, reorder] = useInPlace(live.map((k) => k.id), async (next) => {
    // only the ones whose place changed; what's saved comes back on its own if one can't be
    try { for (const [position, id] of next.entries()) { const k = all.find((x) => x.id === id); if (k && k.position !== position) { const saved = await crm.backend.saveActivityKind({ id, position }); side.set((d) => d?.map((x) => (x.id === id ? saved : x))); } } }
    catch (e) { toast.error(said(e, "The order didn't save. Try again.")); side.reload(); }
  });
  const shown = ids.map((id) => live.find((k) => k.id === id)).filter((k): k is ActivityKind => !!k);
  const put = async (k: ActivityKind, archivedNow: boolean): Promise<void> => {
    side.set((d) => d?.map((x) => (x.id === k.id ? { ...x, archived: archivedNow } : x)));
    try { const s = await crm.backend.saveActivityKind({ id: k.id, archived: archivedNow }); side.set((d) => d?.map((x) => (x.id === k.id ? s : x))); toast.action(archivedNow ? `${k.name} archived. What's logged stays.` : `${k.name} is back`, "Undo", () => { void put(k, !archivedNow); }, { key: "kcx-kind" }); }
    catch (e) { side.reload(); toast.error(said(e, "That didn't save. Try again.")); }
  };
  const remove = async (k: ActivityKind) => {
    if (!(await confirm({ title: `Delete ${k.name}?`, body: "If anything has been logged with it, it's archived instead, so nothing already on a record changes.", action: "Delete", danger: true }))) return;
    try { await crm.backend.deleteActivityKind(k.id); const now = await crm.backend.activityKinds(); side.set(() => now); toast.success(now.some((x) => x.id === k.id) ? `${k.name} has been used, so it's archived` : `${k.name} deleted`); }
    catch (e) { side.reload(); toast.error(said(e, "That wasn't deleted. Try again.")); }
  };
  const starters = STARTERS.filter((s) => !all.some((k) => k.name.toLowerCase() === s.name.toLowerCase()));
  const full = all.length >= MOST;
  return (
    <Block id="kinds" title="Kinds of activity" body="Calls and meetings are ready to log on any record. Add your own for anything else worth keeping: a site visit, a demo, a letter."
      action={crm.isAdmin && shown.length > 0 && <Button size="sm" icon="plus" disabled={full} title={full ? `You can have up to ${MOST}` : undefined} onClick={() => setOpen({})}>New kind</Button>}>
      {side.state === "loading" && !side.data ? <Skeleton rows={2} /> : side.state === "error" && !side.data ? <Note tone="error">{side.error} <button type="button" className="kcx-link" onClick={side.reload}>Try again</button></Note>
        : shown.length ? (
          <SortList className="kcx-table" items={shown} keyOf={(k) => k.id} nameOf={(k) => k.name} label="Kinds of activity" disabled={!crm.isAdmin} onMove={(a, b) => reorder(moved(ids, a, b))}>
            {(k, handle) => <KindRow kind={k} handle={crm.isAdmin && shown.length > 1 ? handle : null} onOpen={() => setOpen(k)} onArchive={() => { void put(k, true); }} onDelete={() => { void remove(k); }} />}
          </SortList>
        ) : <EmptyState size="sm" title="None of your own yet" body={crm.isAdmin ? "Start with a blank one, or one of these." : "An admin can add them here."} action={crm.isAdmin && <><Button variant="primary" icon="plus" onClick={() => setOpen({})}>New kind</Button>{starters.map((s) => <Button key={s.name} onClick={() => setOpen(structuredClone(s))}>{s.name}</Button>)}</>} />}
      {crm.isAdmin && side.data && !full && starters.length > 0 && shown.length > 0 && shown.length < 4 && <div className="kcx-starters"><span className="kcx-hint">Start from</span>{starters.map((s) => <button key={s.name} type="button" className="kcx-chip" onClick={() => setOpen(structuredClone(s))}>{s.name}</button>)}</div>}
      {archived.length > 0 && (
        <div className="kcx-archived">
          <button type="button" className="kcx-disclose" aria-expanded={old} onClick={() => setOld((v) => !v)}><Icon name={old ? "chevronDown" : "chevronRight"} size={14} />{count(archived.length, "archived kind")}</button>
          {old && <ul className="kcx-plain kcx-table">{archived.map((k) => <li key={k.id} className="kcx-thing" data-off=""><ObjectIcon icon={k.icon} color={k.color} size={20} /><span className="kcx-open kcx-thing-name">{k.name}</span>{crm.isAdmin && <span className="kcx-thing-meta"><Button size="sm" variant="ghost" onClick={() => { void put(k, false); }}>Restore</Button></span>}</li>)}</ul>}
        </div>
      )}
      {open && <EditKind kind={open} taken={all} onClose={() => setOpen(null)} onSaved={(k) => side.set((d) => (d?.some((x) => x.id === k.id) ? d.map((x) => (x.id === k.id ? k : x)) : [...(d ?? []), k]))} />}
    </Block>
  );
}

function KindRow({ kind: k, handle, onOpen, onArchive, onDelete }: { kind: ActivityKind; handle: SortHandle | null; onOpen(): void; onArchive(): void; onDelete(): void }) {
  const crm = useCrm();
  const [menu, setMenu] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const items: MenuItem[] = [
    { id: "edit", label: "Edit", icon: "pen", onSelect: onOpen }, { id: "archive", label: "Archive", icon: "archive", divider: true, onSelect: onArchive }, { id: "delete", label: "Delete", icon: "trash", danger: true, onSelect: onDelete },
  ];
  return (
    <div className="kcx-thing">
      {handle && <Grip {...handle} />}<ObjectIcon icon={k.icon} color={k.color} size={20} />
      <button type="button" className="kcx-open kcx-thing-name" disabled={!crm.isAdmin} onClick={onOpen}>{k.name}</button>
      <span className="kcx-thing-meta">{k.attributes.length ? `Asks: ${k.attributes.map((a) => lower(a.title)).slice(0, 3).join(", ")}${k.attributes.length > 3 ? ` and ${k.attributes.length - 3} more` : ""}` : "A title and notes"}</span>
      {crm.isAdmin && <><IconButton ref={btn} size="sm" icon="more" label={`More for ${k.name}`} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(true)} /><Menu anchorRef={btn} open={menu} onClose={() => setMenu(false)} align="end" items={items} label={`More for ${k.name}`} /></>}
    </div>
  );
}

/* ------------------------------------------------------------ one kind */

interface Draft { name: string; icon: string; color: OptionColor; attributes: (KindAttr & { text?: string })[] }
/** "Keen, Unsure" and one a line both work; ids already given to a choice stay with it, by its words, then by its place. */
export function choicesFrom(text: string, before: readonly { id: string; title: string }[] = []): { id: string; title: string }[] {
  const words = [...new Map(text.split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean).map((x) => [x.toLowerCase(), x])).values()].slice(0, 50);
  const same = words.map((w) => before.find((b) => b.title.trim().toLowerCase() === w.toLowerCase()));
  const used = new Set(same.filter(Boolean).map((b) => b!.id));
  return words.map((title, i) => {
    const spare = !same[i] && words.length === before.length && before[i] && !used.has(before[i].id) ? before[i] : undefined;
    const id = same[i]?.id ?? spare?.id ?? slugify(title, [...used]);
    used.add(id);
    return { id, title };
  });
}

function EditKind({ kind: k, taken, onClose, onSaved }: { kind: Partial<ActivityKind>; taken: ActivityKind[]; onClose(): void; onSaved(k: ActivityKind): void }) {
  const crm = useCrm();
  const toast = useToast();
  const confirm = useConfirm();
  const [first] = useState<Draft>(() => ({ name: k.name ?? "", icon: k.icon ?? "check", color: k.color ?? "blue", attributes: (k.attributes ?? []).map((a) => ({ ...a, ...(a.options ? { text: a.options.map((o) => o.title).join(", ") } : {}) })) }));
  const [d, setD] = useState(first);
  const [tried, setTried] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null), form = useRef<HTMLFormElement>(null), uid = useId();
  const isNew = !k.id, dirty = JSON.stringify(d) !== JSON.stringify(first);
  const had = new Set((k.id ? k.attributes ?? [] : []).map((a) => a.id));
  const twin = taken.find((x) => x.id !== k.id && x.name.trim().toLowerCase() === d.name.trim().toLowerCase());
  const nameProblem = !d.name.trim() ? "Give it a name." : twin ? `There's already a kind called ${twin.name}${twin.archived ? ", in the archive" : ""}.` : /^(call|meeting|other)$/i.test(d.name.trim()) ? "That one is there already." : null;
  const badField = (a: Draft["attributes"][number], i: number) => (!a.title.trim() ? "Give it a name." : d.attributes.some((x, n) => n < i && x.title.trim().toLowerCase() === a.title.trim().toLowerCase()) ? "Another field has this name." : a.type === "select" && !choicesFrom(a.text ?? "").length ? "Say what the choices are." : null);
  const set = (i: number, p: Partial<Draft["attributes"][number]>) => setD((x) => ({ ...x, attributes: x.attributes.map((a, n) => (n === i ? { ...a, ...p } : a)) }));
  const add = () => { setD((x) => ({ ...x, attributes: [...x.attributes, { id: `new-${x.attributes.length}-${Math.random().toString(36).slice(2, 7)}`, title: "", type: "text" }] })); window.setTimeout(() => { const all = form.current?.querySelectorAll<HTMLInputElement>(".kcx-kf-name"); all?.[all.length - 1]?.focus(); }, 0); };
  const close = async () => {
    if (busy) return;
    if (dirty) { await new Promise((r) => window.setTimeout(r, 0)); if (!(await confirm({ title: isNew ? "Leave without making it?" : "Leave without saving?", body: "What you've changed here will be lost.", action: "Leave", danger: true }))) return; }
    onClose();
  };
  const save = async () => {
    setTried(true); setError(null);
    if (nameProblem) { field.current?.focus(); return; }
    if (d.attributes.some((a, i) => badField(a, i))) { window.setTimeout(() => form.current?.querySelector<HTMLElement>(".kcx-kf [aria-invalid]")?.focus(), 0); return; }
    const ids = [...had];
    const attributes = d.attributes.map(({ text, ...a }): KindAttr => {
      const id = a.id.startsWith("new-") ? slugify(a.title, ids) : a.id;
      ids.push(id);
      return { id, title: a.title.trim(), type: a.type, ...(a.type === "select" ? { options: choicesFrom(text ?? "", a.options) } : {}), ...(a.required ? { required: true } : {}) };
    });
    setBusy(true);
    try {
      const out = await crm.backend.saveActivityKind({ ...(k.id ? { id: k.id } : { position: Math.max(-1, ...taken.map((x) => x.position)) + 1 }), name: d.name.trim(), icon: d.icon, color: d.color, attributes });
      onSaved(out); toast.success(isNew ? `${out.name} can be logged on any record` : `${out.name} saved`); onClose();
    } catch (e) { setError(said(e, "That didn't save. Try again.")); setBusy(false); }
  };
  return (
    <Sheet open onClose={() => { void close(); }} label={isNew ? "New kind of activity" : `Edit ${k.name}`} title={isNew ? "New kind of activity" : k.name} width={600} initialFocus={field}
      footer={<><Button disabled={busy} onClick={() => { void close(); }}>Cancel</Button><Button variant="primary" loading={busy} onClick={() => { void save(); }}>{isNew ? "Add it" : "Save"}</Button></>}>
      <form ref={form} className="kcx-form" onSubmit={(e) => { e.preventDefault(); void save(); }} onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void save(); } else escapeTo(() => { void close(); })(e); }}>
        {error && <Note tone="error">{error}</Note>}
        <Field label="Name" error={tried || twin ? nameProblem : null}>{(p) => <span className="kcx-named"><IconPicker value={d.icon} color={d.color} onChange={(icon) => setD((x) => ({ ...x, icon }))} onColor={(color) => setD((x) => ({ ...x, color }))} label="Icon" /><input {...p} ref={field} className="kfield" value={d.name} maxLength={60} placeholder="Site visit" onChange={(e) => setD((x) => ({ ...x, name: e.target.value }))} /></span>}</Field>
        <div className="kcx-field">
          <span className="kcx-label">What it asks for</span>
          <p className="kcx-hint">Every activity has a title, a time and notes. Add up to {FIELDS} fields of your own.</p>
          {d.attributes.length > 0 && (
            <SortList className="kcx-table" items={d.attributes} keyOf={(a) => a.id} nameOf={(a) => a.title || "New field"} label="Fields" onMove={(a, b) => setD((x) => ({ ...x, attributes: moved(x.attributes, a, b) }))}>
              {(a, handle, i) => {
                const wrong = tried ? badField(a, i) : null;
                return (
                  <div className="kcx-kf">
                    <div className="kcx-kf-line">
                      {d.attributes.length > 1 && <Grip {...handle} />}<AttrIcon type={a.type} size={16} />
                      <input className="kfield kcx-kf-name" aria-label={`Name of field ${i + 1}`} aria-invalid={(!!wrong && !(a.type === "select" && !!a.title.trim() && wrong.startsWith("Say"))) || undefined} aria-describedby={wrong ? `${uid}${i}` : undefined} value={a.title} maxLength={60} placeholder="What to ask" onChange={(e) => set(i, { title: e.target.value })} />
                      {had.has(a.id) ? <Pill tone="neutral">{TYPES.find((t) => t.type === a.type)?.title}</Pill>
                        : <select className="kfield kcx-kf-type" aria-label={`What ${a.title || `field ${i + 1}`} holds`} value={a.type} onChange={(e) => set(i, { type: e.target.value as KindAttrType })}>{TYPES.map((t) => <option key={t.type} value={t.type}>{t.title}</option>)}</select>}
                      <IconButton size="sm" icon="x" label={`Take out ${a.title || `field ${i + 1}`}`} onClick={() => setD((x) => ({ ...x, attributes: x.attributes.filter((_, n) => n !== i) }))} />
                    </div>
                    {a.type === "select" && <input className="kfield kcx-kf-more" aria-label={`Choices for ${a.title || `field ${i + 1}`}`} aria-invalid={wrong?.startsWith("Say") || undefined} aria-describedby={wrong?.startsWith("Say") ? `${uid}${i}` : undefined} placeholder="Keen, Unsure, Not for them" value={a.text ?? ""} onChange={(e) => set(i, { text: e.target.value })} />}
                    {a.type !== "checkbox" && <span className="kcx-kf-more"><Check checked={!!a.required} onChange={(required) => set(i, { required })}>Must be filled in</Check></span>}
                    {wrong && <p id={`${uid}${i}`} className="kcx-error kcx-kf-more" role="alert">{wrong}</p>}
                  </div>
                );
              }}
            </SortList>
          )}
          {d.attributes.length < FIELDS && <Button size="sm" variant="ghost" icon="plus" onClick={add}>Add a field</Button>}
        </div>
        {had.size > 0 && [...had].some((id) => !d.attributes.some((a) => a.id === id)) && <Note tone="warn">What's already logged keeps its answers to a field you take out, but they won't show any more.</Note>}
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Sheet>
  );
}
