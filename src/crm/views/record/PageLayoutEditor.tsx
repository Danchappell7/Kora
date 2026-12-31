/* ============================================================
   KANBO CRM: "Customise page". What every record of an object shows,
   for the whole team: highlights, tabs, the side panel's sections and
   what's in them, the buttons, the summary. Drag anything by its
   handle, or focus the handle and use the arrow keys. Nothing changes
   for anyone until Save.
   ============================================================ */
import { useId, useRef, useState, type KeyboardEvent, type PointerEvent as RPointerEvent, type ReactNode } from "react";
import type { Attribute, ColumnRef, Id, PseudoAttr, RecordPageConfig } from "../../../../supabase/functions/_shared/crm/types";
import { columnInfo, forView } from "../../../../supabase/functions/_shared/crm/filter";
import { Button, Icon, IconButton, Sheet, Toggle } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import { useCrm } from "../../data/store";
import { aiShown } from "../../data/backend";
import { AttrIcon, ColumnPicker, Menu, useConfirm } from "../../kit";
import { ACTION_INFO, ALL_ACTIONS, defaultPage, dropSection, everyAttr, isRelationTab, MAX_HIGHLIGHTS, move, pageFor, placeAttr, TAB_INFO, type PageAction } from "./pageConfig";

const colId = (c: ColumnRef) => `${c.via?.join(">") ?? ""}>${c.attr}`;
let sectionSeed = 0;

/** Drag by the handle, or arrows on it. Works out where from the rows' own middles, so rows may differ in height. */
function useReorder(onMove: (from: number, to: number) => void) {
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null);
  const list = useRef<HTMLElement | null>(null);
  const live = useRef(drag); live.current = drag;
  const rows = () => Array.from(list.current?.children ?? []).filter((c) => (c as HTMLElement).dataset.drag !== undefined) as HTMLElement[];
  const handle = (i: number, label: string) => ({
    "aria-label": `Move ${label}`, "aria-roledescription": "Drag handle", title: "Drag, or use the up and down arrows",
    onPointerDown: (e: RPointerEvent<HTMLButtonElement>) => { if (e.button !== 0) return; e.preventDefault(); e.currentTarget.focus(); e.currentTarget.setPointerCapture?.(e.pointerId); setDrag({ from: i, to: i }); },
    onPointerMove: (e: RPointerEvent<HTMLButtonElement>) => {
      if (!live.current) return;
      const at = rows().findIndex((r) => { const b = r.getBoundingClientRect(); return e.clientY < b.top + b.height / 2; });
      const n = rows().length, to = at < 0 ? n - 1 : at > live.current.from ? at - 1 : at;
      if (to !== live.current.to) setDrag({ ...live.current, to });
    },
    onPointerUp: () => { const d = live.current; setDrag(null); if (d && d.from !== d.to) onMove(d.from, d.to); },
    onPointerCancel: () => setDrag(null),
    onKeyDown: (e: KeyboardEvent<HTMLButtonElement>) => {
      if (e.key === "Escape" && live.current) { e.stopPropagation(); setDrag(null); return; }
      const to = e.key === "ArrowUp" ? i - 1 : e.key === "ArrowDown" ? i + 1 : -1;
      if (to < 0 || to >= rows().length) return;
      e.preventDefault();
      onMove(i, to);
      requestAnimationFrame(() => (rows()[to]?.querySelector("[data-handle]") as HTMLElement | null)?.focus());
    },
  });
  const row = (i: number) => ({ "data-drag": "", "data-dragging": drag?.from === i || undefined, "data-drop": drag && drag.to === i && drag.from !== i ? (drag.to > drag.from ? "after" : "before") : undefined });
  return { list: (el: HTMLElement | null) => { list.current = el; }, handle, row };
}

function Handle(props: ReturnType<ReturnType<typeof useReorder>["handle"]>) {
  return <button type="button" className="kcr-handle" data-handle="" {...props}><span aria-hidden="true" /></button>;
}

function Block({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  const id = useId();
  return <section className="kcr-cust" aria-labelledby={id}><h3 id={id} className="kcr-h">{title}</h3>{hint && <p className="kcr-quiet">{hint}</p>}{children}</section>;
}

export interface PageLayoutEditorProps { objectId: Id; onClose(): void }
export function PageLayoutEditor({ objectId, onClose }: PageLayoutEditorProps) {
  const crm = useCrm();
  const toast = useToast();
  const confirm = useConfirm();
  const object = crm.object(objectId)!;
  const attrs = everyAttr(crm.attributes, { objectId });
  /** on nobody's page while what it links to is switched off, or not on yours: it's here to keep its place */
  const away = (id: string): string | null => {
    const a = crm.attr(id);
    if (!a || a.type !== "record" || crm.attrsOf({ objectId }).includes(a)) return null;
    return a.config.objects!.every((o) => crm.object(o)?.enabled === false) ? "Switched off" : "Not shown to you";
  };
  const [start] = useState(() => pageFor(object, attrs));
  const [page, setPage] = useState<RecordPageConfig>(start);
  const [toDefault, setToDefault] = useState(false);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const addRef = useRef<HTMLButtonElement>(null);
  const change = (p: RecordPageConfig) => { setPage(p); setToDefault(false); };
  const dirty = JSON.stringify(page) !== JSON.stringify(start) || toDefault;
  // one on an archived attribute isn't on the page: it's kept (last), and back when that's restored
  const ctx = forView(crm.evalCtx()), lit = page.highlights.filter((c) => columnInfo(c, ctx));
  const light = (next: ColumnRef[]) => change({ ...page, highlights: [...next, ...page.highlights.filter((c) => !columnInfo(c, ctx))].slice(0, MAX_HIGHLIGHTS) });
  const highlights = useReorder((a, b) => light(move(lit, a, b)));
  const tabs = useReorder((a, b) => change({ ...page, tabs: move(page.tabs, a, b) }));
  const sections = useReorder((a, b) => change({ ...page, sections: move(page.sections, a, b) }));
  const actions = useReorder((a, b) => change({ ...page, actions: move(page.actions, a, b) }));
  const titleOf = (id: string) => crm.attr(id)?.title ?? columnInfo({ attr: id as PseudoAttr }, crm.evalCtx())?.title ?? "Detail";

  /** blank: it goes by the attribute's own name */
  const rename = (at: number, title: string) => change({ ...page, tabs: page.tabs.map((x, y) => { if (y !== at || !isRelationTab(x.tab)) return x; const { title: _, ...rest } = x.tab; return { ...x, tab: title ? { ...rest, title } : rest }; }) });
  const close = async () => {
    if (dirty && !(await confirm({ title: "Leave without saving?", body: "Your changes to this page will be lost.", action: "Leave", danger: true, cancel: "Keep editing" }))) return;
    onClose();
  };
  const save = async () => {
    setBusy(true);
    try {
      await crm.act.model((b) => b.saveObject({ id: objectId, page: toDefault ? null : { ...page, tabs: page.tabs.map((x) => (isRelationTab(x.tab) && x.tab.title !== undefined ? { ...x, tab: { ...x.tab, title: x.tab.title.trim() || undefined } } : x)), sections: page.sections.map((x) => ({ ...x, title: x.title.trim() || "Details" })) } }));
      toast.success(`${object.singular} pages updated for everyone`);
      onClose();
    } catch { setBusy(false); /* the store has said why; everything's still here to try again */ }
  };
  const addSection = () => change({ ...page, sections: [...page.sections, { id: `s${Date.now().toString(36)}${sectionSeed++}`, title: "New section", attrs: [] }] });
  const offActions = ALL_ACTIONS.filter((a) => !page.actions.includes(a));

  return (
    <Sheet open onClose={() => void close()} side="right" width={480} label={`Customise ${object.singular.toLowerCase()} pages`} title={`Customise ${object.singular.toLowerCase()} pages`} footer={
      <>
        <Button variant="ghost" onClick={() => { setPage(defaultPage(object, attrs)); setToDefault(true); }}>Use the default</Button><span className="kcr-grow" />
        <Button variant="ghost" onClick={() => void close()}>Cancel</Button><Button variant="primary" loading={busy} disabled={!dirty} onClick={() => void save()}>Save for everyone</Button>
      </>}>
      <div className="kcr-customise">
        <p className="kcr-quiet">This changes the page for every {object.singular.toLowerCase()}, for your whole team.</p>

        <Block title="Highlights" hint={`The first things on Overview, up to ${MAX_HIGHLIGHTS}.`}>
          <ul ref={highlights.list} className="kcr-dnd">
            {lit.map((c, i) => {
              const info = columnInfo(c, ctx);
              return <li key={colId(c)} {...highlights.row(i)}><Handle {...highlights.handle(i, info?.title ?? "highlight")} />{info && <AttrIcon type={info.type} size={14} />}<span className="kcr-dnd-t">{info?.title ?? "Detail"}</span><IconButton icon="x" size="sm" label={`Remove ${info?.title ?? "highlight"}`} onClick={() => light(lit.filter((_, x) => x !== i))} /></li>;
            })}
          </ul>
          <Button ref={addRef} size="sm" icon="plus" disabled={lit.length >= MAX_HIGHLIGHTS} onClick={() => setAdding(true)}>{lit.length >= MAX_HIGHLIGHTS ? "Six is the most" : "Add a highlight"}</Button>
          <ColumnPicker src={{ objectId }} anchorRef={addRef} open={adding} onClose={() => setAdding(false)} onPick={(c) => { setAdding(false); if (!lit.some((x) => colId(x) === colId(c))) light([...lit, c]); }} />
          {aiShown(crm) && <Toggle checked={page.showSummary} onChange={(showSummary) => change({ ...page, showSummary })} label="AI summary" description="A few lines on where things stand, on Overview" />}
        </Block>

        <Block title="Tabs" hint="Type over a relationship's name to call its tab something else.">
          <ul ref={tabs.list} className="kcr-dnd">
            {page.tabs.map((t, i) => {
              const key = isRelationTab(t.tab) ? t.tab.relation : t.tab, label = isRelationTab(t.tab) ? t.tab.title || titleOf(t.tab.relation) : TAB_INFO[t.tab].label;
              const last = !t.hidden && page.tabs.filter((x) => !x.hidden).length === 1;
              const own = isRelationTab(t.tab) ? titleOf(t.tab.relation) : "";
              return (
                <li key={key} {...tabs.row(i)} data-off={t.hidden || undefined}><Handle {...tabs.handle(i, label)} /><Icon name={isRelationTab(t.tab) ? "link" : TAB_INFO[t.tab].icon} size={14} sw={1.75} />
                  {isRelationTab(t.tab)
                    ? <input className="kcr-dnd-in" aria-label={`Name of the ${own} tab`} title="Rename this tab" placeholder={own} value={t.tab.title ?? ""} maxLength={60} onChange={(e) => rename(i, e.target.value)}
                      onBlur={(e) => { if (e.target.value !== e.target.value.trim() || e.target.value.trim() === own) rename(i, e.target.value.trim() === own ? "" : e.target.value.trim()); }}
                      onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } }} />
                    : <span className="kcr-dnd-t">{label}</span>}
                  {isRelationTab(t.tab) && away(key) && <span className="kcr-dnd-why">{away(key)}</span>}
                  <Check on={!t.hidden} disabled={last} label={`Show ${label}`} onChange={(on) => change({ ...page, tabs: page.tabs.map((x, y) => (y === i ? { tab: x.tab, ...(on ? {} : { hidden: true }) } : x)) })} /></li>
              );
            })}
          </ul>
        </Block>

        <Block title="Side panel" hint="Drag to reorder. A detail's menu moves it to another section or hides it.">
          <div ref={sections.list} className="kcr-dndsecs">
            {page.sections.map((s, i) => (
              <div key={s.id} className="kcr-dndsec" {...sections.row(i)}>
                <div className="kcr-dndsec-h"><Handle {...sections.handle(i, s.title)} /><input className="kfield" data-size="sm" aria-label="Section name" value={s.title} maxLength={40} onChange={(e) => change({ ...page, sections: page.sections.map((x) => (x.id === s.id ? { ...x, title: e.target.value } : x)) })} />
                  {page.sections.length > 1 && <IconButton icon="trash" size="sm" label={`Remove the section ${s.title}`} onClick={() => change(dropSection(page, s.id))} />}</div>
                <SectionAttrs page={page} sectionId={s.id} titleOf={titleOf} attr={(id) => crm.attr(id)} away={away} onChange={change} />
              </div>
            ))}
          </div>
          <Button size="sm" icon="plus" onClick={addSection}>Add a section</Button>
          {page.hiddenAttrs.length > 0 && (
            <div className="kcr-hiddenset"><h4>Hidden</h4><ul className="kcr-dnd">{page.hiddenAttrs.map((id) => <li key={id}><span className="kcr-dnd-t">{titleOf(id)}</span><Button size="sm" variant="ghost" onClick={() => change(placeAttr(page, id, { section: page.sections[0].id }))}>Show</Button></li>)}</ul></div>
          )}
        </Block>

        <Block title="Buttons" hint="The first three show; the rest are under More.">
          <ul ref={actions.list} className="kcr-dnd">
            {page.actions.map((a, i) => <li key={a} {...actions.row(i)}><Handle {...actions.handle(i, ACTION_INFO[a].label)} /><Icon name={ACTION_INFO[a].icon} size={14} sw={1.75} /><span className="kcr-dnd-t">{ACTION_INFO[a].label}</span><Check on label={`Show ${ACTION_INFO[a].label}`} onChange={() => change({ ...page, actions: page.actions.filter((x) => x !== a) })} /></li>)}
          </ul>
          {offActions.length > 0 && <ul className="kcr-dnd">{offActions.map((a: PageAction) => <li key={a} data-off=""><span className="kcr-handle" data-idle="" /><Icon name={ACTION_INFO[a].icon} size={14} sw={1.75} /><span className="kcr-dnd-t">{ACTION_INFO[a].label}</span><Check on={false} label={`Show ${ACTION_INFO[a].label}`} onChange={() => change({ ...page, actions: [...page.actions, a] })} /></li>)}</ul>}
        </Block>
      </div>
    </Sheet>
  );
}

function Check({ on, onChange, label, disabled }: { on: boolean; onChange(on: boolean): void; label: string; disabled?: boolean }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} className="kcr-eye" title={disabled ? "One tab has to stay" : on ? "Shown. Press to hide" : "Hidden. Press to show"} onClick={() => onChange(!on)}><Icon name="eye" size={16} sw={1.75} /></button>;
}

function SectionAttrs({ page, sectionId, titleOf, attr, away, onChange }: { page: RecordPageConfig; sectionId: string; titleOf(id: string): string; attr(id: Id): Attribute | undefined; away(id: string): string | null; onChange(p: RecordPageConfig): void }) {
  const s = page.sections.find((x) => x.id === sectionId)!;
  const order = useReorder((a, b) => onChange({ ...page, sections: page.sections.map((x) => (x.id === sectionId ? { ...x, attrs: move(x.attrs, a, b) } : x)) }));
  const [menu, setMenu] = useState<string | null>(null);
  const at = useRef<HTMLButtonElement | null>(null);
  return (
    <>
      <ul ref={order.list} className="kcr-dnd">
        {s.attrs.map((id, i) => {
          const a = attr(id);
          return (
            <li key={id} {...order.row(i)}><Handle {...order.handle(i, titleOf(id))} />{a && <AttrIcon type={a.type} size={14} />}<span className="kcr-dnd-t">{titleOf(id)}</span>{away(id) && <span className="kcr-dnd-why">{away(id)}</span>}
              <IconButton icon="more" size="sm" label={`Move or hide ${titleOf(id)}`} aria-haspopup="menu" aria-expanded={menu === id} onClick={(e) => { at.current = e.currentTarget; setMenu(id); }} /></li>
          );
        })}
      </ul>
      {!s.attrs.length && <p className="kcr-quiet">Empty. Move details here from another section's menu.</p>}
      <Menu anchorRef={at} open={!!menu} onClose={() => setMenu(null)} align="end" label="Move" items={[
        ...page.sections.filter((x) => x.id !== sectionId).map((x) => ({ id: x.id, label: `Move to ${x.title || "the untitled section"}`, icon: "arrowRight", onSelect: () => { if (menu) onChange(placeAttr(page, menu, { section: x.id })); } })),
        { id: "hide", label: "Hide from the page", icon: "x", divider: page.sections.length > 1, onSelect: () => { if (menu) onChange(placeAttr(page, menu, "hidden")); } },
      ]} />
    </>
  );
}
export default PageLayoutEditor;
