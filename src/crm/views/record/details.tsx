/* ============================================================
   KANBO CRM: the side panel. A record's details in the sections its
   object's page has, each edited in place, the empty ones tucked away,
   with every value's history a click off; then the lists it's in, with
   their own attributes. A long panel gets a search box, over names and
   what's in them.
   ============================================================ */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Attribute, Change, CrmEntry, CrmRecord, Id, PseudoAttr, RecordPageConfig, Row, Value } from "../../../../supabase/functions/_shared/crm/types";
import { columnInfo, resolve } from "../../../../supabase/functions/_shared/crm/filter";
import { fold, formatValue, isEmpty } from "../../../../supabase/functions/_shared/crm/values";
import { Button, Icon, IconButton } from "../../../components/primitives";
import { Popover } from "../../../components/primitives/Popover";
import type { Crm } from "../../contracts";
import { useCrm, useEntriesOf, useRecord, useWrong } from "../../data/store";
import { MemberChip, Menu, ObjectIcon, RelTime, Skeleton, ValueField } from "../../kit";
import { CrmLink } from "../../router";
import { useOverlays } from "../../shell/overlays";
import { useSetValue } from "../table/missing";
import { sayError, usePaged } from "./around";
import { ColumnValue, Fail, ShownValue } from "./bits";
import { plural } from "./dates";
import { SOURCE_WORDS } from "./timelineModel";

const isPseudo = (a: string): a is PseudoAttr => a.startsWith("$");
const READ_ONLY = new Set(["formula", "interaction", "strength"]);

/** Edits to one row, each with its own message if the database said no. */
export function useRowEdits(row: Row) {
  const setValue = useSetValue();
  const [errors, setErrors] = useWrong<Record<Id, string>>({});
  const latest = useRef(row); latest.current = row;
  const edit = useCallback((attrId: Id, v: Value | null) => {
    setErrors((e) => { if (!e[attrId]) return e; const n = { ...e }; delete n[attrId]; return n; });
    setValue(latest.current, attrId, v).catch((err) => setErrors((e) => ({ ...e, [attrId]: sayError(err) })));
  }, [setValue]);
  return { errors, edit };
}

/* ---------------- value history ---------------- */
export function ValueHistory({ attr, record, entryId, label }: { attr: Attribute; record: CrmRecord; entryId?: Id | null; label?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={ref} type="button" className="kcr-hist-btn" aria-label={label ?? `History of ${attr.title}`} title="History" aria-haspopup="dialog" aria-expanded={open} onClick={(e) => { e.stopPropagation(); setOpen(true); }}><Icon name="clock" size={12} sw={1.9} /></button>
      <Popover anchorRef={ref} open={open} onClose={() => setOpen(false)} role="dialog" label={`History of ${attr.title}`} minWidth={300} align="end">
        {open && <HistoryList recordId={record.id} attributeId={attr.id} entryId={entryId} />}
      </Popover>
    </>
  );
}
/** Everything one detail has been, newest first. For any popover: beside a detail here, a table's cell, a card's value. A list's own attribute takes the entry too. */
export function HistoryList({ recordId, attributeId, entryId }: { recordId: Id; attributeId: Id; entryId?: Id | null }): JSX.Element | null {
  const crm = useCrm();
  const attr = crm.attr(attributeId);
  const { record } = useRecord(recordId);
  const list = usePaged<Change>("changes", recordId, `a:${attributeId}`, 30, (b, last, limit) => b.changes({ recordId, attributeId, before: last?.id, limit }));
  const items = list.items.filter((c) => c.attributeId === attributeId && (!entryId || c.entryId === entryId));
  // a page that was all about its place in the list another time: keep looking
  const { done, busy, error, more } = list;
  const dry = !!list.items.length && !items.length && !done && !error;
  const { entries } = useEntriesOf(recordId);
  // the oldest change says what it was before: what it was added with, unless it was empty
  const first = done ? items[items.length - 1] : undefined;
  const from = first && !isEmpty(first.old) ? { value: first.old, at: entryId ? entries.find((e) => e.id === entryId)?.createdAt : record?.createdAt } : null;
  useEffect(() => { if (dry && !busy) more(); }, [dry, busy, more]);
  if (!attr) return <p className="kcr-poptext">This detail isn't here any more.</p>;
  return (
    <div className="kcr-hist">
      <h3 className="kcr-hist-h">{attr.title}</h3>
      {error && !items.length ? <Fail what="History" message={error} onRetry={list.retry} />
        : (list.state === "loading" || !record || dry) && !items.length ? <Skeleton rows={3} kind="text" label="Loading its history" />
          : !items.length || !record ? <p className="kcr-poptext">Nothing has changed since it was created.</p>
            : (
              <ol>
                {items.map((c) => (
                  <li key={c.id}>
                    <ShownValue attr={attr} value={c.new} record={record} />
                    <span className="kcr-meta">{c.actor ? <MemberChip id={c.actor} size={14} /> : <span>Kanbo</span>}{SOURCE_WORDS[c.source] && <span>{SOURCE_WORDS[c.source]}</span>}<RelTime iso={c.at} /></span>
                  </li>
                ))}
                {from && attr && (
                  <li>
                    <ShownValue attr={attr} value={from.value} record={record} />
                    <span className="kcr-meta"><span>To begin with</span>{from.at && <RelTime iso={from.at} />}</span>
                  </li>
                )}
              </ol>
            )}
      {!done && items.length > 0 && <Button size="sm" variant="ghost" loading={busy} onClick={more}>Show older</Button>}
    </div>
  );
}

/* ---------------- a section ---------------- */
const foldKey = (k: string) => `kanbo-crm-fold:${k}`;
function useFold(key: string, open = true): [boolean, () => void] {
  const [on, setOn] = useState(() => { try { const v = localStorage.getItem(foldKey(key)); return v ? v === "1" : open; } catch { return open; } });
  return [on, () => setOn((o) => { try { localStorage.setItem(foldKey(key), o ? "0" : "1"); } catch { /* blocked */ } return !o; })];
}
/** more details than this, and there's a search box */
const SEARCH_FROM = 12;
/** What a detail is called and what it says, for finding it. */
function wordsOf(crm: Crm, a: Attribute | PseudoAttr, row: Row): string {
  const ctx = crm.evalCtx();
  if (typeof a === "string") { const v = resolve(row, { attr: a }, ctx); return `${columnInfo({ attr: a }, ctx)?.title ?? ""} ${a === "$created_by" ? crm.member(v as Id | null)?.name ?? "" : typeof v === "string" ? v : ""}`; }
  const v = READ_ONLY.has(a.type) ? resolve(row, { attr: a.id }, ctx) : (a.listId ? row.entry?.values[a.id] : row.record.values[a.id]);
  return `${a.title} ${formatValue(a, v ?? null, ctx)}`;
}
const hasWords = (text: string, q: string) => { const t = fold(text); return fold(q).split(/\s+/).filter(Boolean).every((w) => t.includes(w)); };

/** more links than this fold to the first few: a company with forty people still shows its other details */
const MOST_LINKS = 8;
function Long({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return <div className="kcr-long" data-open={open || undefined}>{children}<button type="button" className="kcr-textbtn" aria-expanded={open} aria-label={open ? `Show fewer: ${title}` : `Show all ${n}: ${title}`} onClick={() => setOpen((o) => !o)}>{open ? "Show fewer" : `Show all ${n.toLocaleString("en-GB")}`}</button></div>;
}
/** a section never looks bare: this many rows show even when they're empty */
const FLOOR = 5;

function Fields({ attrs, row, canWrite, onOpenRecord, entryId, every }: { attrs: (Attribute | PseudoAttr)[]; row: Row; canWrite: boolean; onOpenRecord(id: Id): void; entryId?: Id; /** the empty ones too (what a search found) */ every?: boolean }) {
  const crm = useCrm();
  const { errors, edit } = useRowEdits(row);
  const [showEmpty, setShowEmpty] = useState(false);
  // a value just cleared keeps its place, so it can be put back
  const touched = useRef(new Set<string>());
  const ctx = crm.evalCtx();
  const has = (a: Attribute | PseudoAttr) => (typeof a === "string" ? true : READ_ONLY.has(a.type) ? !isEmpty(resolve(row, { attr: a.id }, ctx)) : !isEmpty(a.listId ? row.entry?.values[a.id] : row.record.values[a.id]));
  const filled = attrs.filter((a) => has(a) || (typeof a !== "string" && touched.current.has(a.id)));
  const spare = attrs.filter((a) => !filled.includes(a) && typeof a !== "string" && !READ_ONLY.has(a.type)).slice(0, Math.max(0, FLOOR - filled.length));
  const shown = showEmpty || every ? attrs : attrs.filter((a) => filled.includes(a) || spare.includes(a) || (typeof a !== "string" && (a.required || !!errors[a.id])));
  const tucked = attrs.length - shown.length;
  return (
    <>
      <div className="kcr-fields">
        {shown.map((a) => {
          if (typeof a === "string") {
            const info = columnInfo({ attr: a }, ctx);
            return <div key={a} className="kcr-prop"><span className="kcr-prop-l">{info?.title ?? a}</span><span className="kcr-prop-v"><ColumnValue col={{ attr: a }} row={row} onOpenRecord={onOpenRecord} /></span></div>;
          }
          const v = (a.listId ? row.entry?.values[a.id] : row.record.values[a.id]) ?? null;
          const field = (
            <ValueField key={a.id} attr={a} value={v} row={row} recordId={row.record.id} readOnly={!canWrite || READ_ONLY.has(a.type)} error={errors[a.id]} layout="side" onOpenRecord={onOpenRecord}
              onChange={(x) => { touched.current.add(a.id); edit(a.id, x); }}
              extra={READ_ONLY.has(a.type) ? undefined : <ValueHistory attr={a} record={row.record} entryId={entryId} />} />
          );
          return a.type === "record" && Array.isArray(v) && v.length > MOST_LINKS ? <Long key={a.id} n={v.length} title={a.title}>{field}</Long> : field;
        })}
      </div>
      {!every && (tucked > 0 || showEmpty) && <button type="button" className="kcr-textbtn kcr-showempty" aria-expanded={showEmpty} onClick={() => setShowEmpty((s) => !s)}>{showEmpty ? "Hide empty" : `Show ${tucked} empty`}</button>}
    </>
  );
}

function Section({ id, title, count, children, action, open = true }: { id: string; title: string; count?: number; children: React.ReactNode; action?: React.ReactNode; open?: boolean }) {
  const [on, flip] = useFold(id, open);
  return (
    <section className="kcr-sec" aria-label={title}>
      <div className="kcr-sec-h">
        <h3><button type="button" aria-expanded={on} onClick={flip}><Icon name={on ? "chevronDown" : "chevronRight"} size={14} sw={2} />{title}{count ? <span className="kcr-num kcr-count">{count}</span> : null}</button></h3>
        {action}
      </div>
      {on && children}
    </section>
  );
}

/* ---------------- lists it's in ---------------- */
function Entry({ record, entry, q, onOpenRecord }: { record: CrmRecord; entry: CrmEntry; q: string; onOpenRecord(id: Id): void }) {
  const crm = useCrm();
  const list = crm.list(entry.listId);
  const [menu, setMenu] = useState(false);
  const more = useRef<HTMLButtonElement>(null);
  const row = useMemo<Row>(() => ({ record, entry }), [record, entry]);
  if (!list) return null;
  const write = crm.level({ listId: list.id }) >= 2;
  const all = crm.attrsOf({ listId: list.id });
  const attrs = q && !hasWords(list.name, q) ? all.filter((a) => hasWords(wordsOf(crm, a, row), q)) : all;
  return (
    <div className="kcr-entry">
      <div className="kcr-entry-h">
        <ObjectIcon icon={list.icon} color={list.color} size={18} />
        <CrmLink to={{ page: "list", id: list.id }}>{list.name}</CrmLink>
        <span className="kcr-grow" />
        <RelTime iso={entry.createdAt} className="kcr-when" />
        {write && <IconButton ref={more} icon="more" size="sm" label={`More for ${list.name}`} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(true)} />}
      </div>
      {attrs.length > 0 && <Fields attrs={attrs} row={row} canWrite={write} onOpenRecord={onOpenRecord} entryId={entry.id} every={!!q} />}
      <Menu anchorRef={more} open={menu} onClose={() => setMenu(false)} align="end" label={list.name} items={[{ id: "remove", label: `Remove from ${list.name}`, icon: "x", danger: true, onSelect: () => void crm.act.deleteEntries(list.id, [entry.id]) }]} />
    </div>
  );
}

function Lists({ record, q, onOpenRecord }: { record: CrmRecord; q: string; onOpenRecord(id: Id): void }) {
  const crm = useCrm();
  const overlays = useOverlays();
  const { entries, state } = useEntriesOf(record.id);
  const mine = entries.filter((e) => { const l = crm.list(e.listId); return l && !l.archived && crm.level({ listId: l.id }) > 0; });
  if (q) {
    const hits = mine.filter((e) => { const l = crm.list(e.listId)!; return hasWords(l.name, q) || crm.attrsOf({ listId: l.id }).some((a) => hasWords(wordsOf(crm, a, { record, entry: e }), q)); });
    return hits.length ? <section className="kcr-sec" aria-label="Lists"><div className="kcr-sec-h"><h3 className="kcr-h">Lists</h3></div>{hits.map((e) => <Entry key={e.id} record={record} entry={e} q={q} onOpenRecord={onOpenRecord} />)}</section> : null;
  }
  const could = crm.lists.some((l) => l.objectId === record.objectId && !l.archived && crm.level({ listId: l.id }) >= 2);
  if (!mine.length && !could) return null;
  return (
    <Section id="lists" title="Lists" count={mine.length} action={could ? <IconButton icon="plus" size="sm" label="Add to a list" onClick={() => overlays.addToList([record.id], record.objectId)} /> : undefined}>
      {state === "loading" && !mine.length ? <Skeleton rows={2} kind="text" /> : state === "error" && !mine.length ? <p className="kcr-quiet">Its lists didn't load. They'll show when you're back online.</p>
        : !mine.length ? <p className="kcr-quiet">Not in any list yet.</p>
          : mine.map((e) => <Entry key={e.id} record={record} entry={e} q="" onOpenRecord={onOpenRecord} />)}
    </Section>
  );
}

/** Is anything here called that, or does anything say it? (its own details and the lists it's in) */
function useAnyHit(record: CrmRecord, sections: { attrs: (Attribute | PseudoAttr)[] }[], row: Row, q: string): boolean {
  const crm = useCrm();
  const { entries } = useEntriesOf(record.id);
  if (!q) return true;
  return sections.some((s) => s.attrs.length > 0) || entries.some((e) => { const l = crm.list(e.listId); return !!l && !l.archived && (hasWords(l.name, q) || crm.attrsOf({ listId: l.id }).some((a) => hasWords(wordsOf(crm, a, { ...row, entry: e }), q))); });
}

export function Details({ record, page, canWrite, onOpenRecord }: { record: CrmRecord; page: RecordPageConfig; canWrite: boolean; onOpenRecord(id: Id): void }) {
  const crm = useCrm();
  const row = useMemo<Row>(() => ({ record, entry: null }), [record]);
  const [text, setText] = useState("");
  const box = useRef<HTMLInputElement>(null);
  const all = page.sections.map((s) => ({ ...s, attrs: s.attrs.map((a) => (isPseudo(a) ? a : crm.attr(a))).filter((a): a is Attribute | PseudoAttr => !!a) }));
  const many = all.reduce((n, s) => n + s.attrs.length, 0) > SEARCH_FROM;
  const q = many ? text.trim() : "";
  // what a search found keeps its place while it's being changed, even once it no longer says that
  const kept = useRef<{ q: string; ids: Set<string> }>({ q: "", ids: new Set() });
  if (kept.current.q !== q) kept.current = { q, ids: new Set() };
  const idOf = (a: Attribute | PseudoAttr) => (typeof a === "string" ? a : a.id);
  const sections = !q ? all : all.map((s) => ({ ...s, attrs: s.attrs.filter((a) => { const hit = kept.current.ids.has(idOf(a)) || hasWords(wordsOf(crm, a, row), q); if (hit) kept.current.ids.add(idOf(a)); return hit; }) }));
  const any = useAnyHit(record, sections, row, q);
  const found = sections.reduce((n, s) => n + s.attrs.length, 0);
  return (
    <div className="kcr-details">
      {many && (
        <div className="kcr-find">
          <input ref={box} type="search" className="kfield" data-variant="search" data-size="sm" placeholder="Find a detail" aria-label="Find a detail" value={text} onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" && text) { e.preventDefault(); e.stopPropagation(); setText(""); }
              else if ((e.key === "Enter" || e.key === "ArrowDown") && q) { const first = box.current?.closest(".kcr-details")?.querySelector<HTMLElement>(".kcr-fields :is(.kck-field-hit, .kck-check-edit, [role='slider'])"); if (first) { e.preventDefault(); if (e.key === "Enter") first.click(); else first.focus(); } }
            }} />
          <span className="sr-only" role="status">{q ? `${plural(found, "detail")} found` : ""}</span>
        </div>
      )}
      {sections.map((s) => {
        if (!s.attrs.length) return null;
        if (q) return <section key={s.id} className="kcr-sec" aria-label={s.title}><div className="kcr-sec-h"><h3 className="kcr-h">{s.title}</h3></div><Fields attrs={s.attrs} row={row} canWrite={canWrite} onOpenRecord={onOpenRecord} every /></section>;
        const quiet = s.id === "record";
        return <Section key={s.id} id={`${record.objectId}:${s.id}`} title={s.title} open={!quiet}><Fields attrs={s.attrs} row={row} canWrite={canWrite} onOpenRecord={onOpenRecord} /></Section>;
      })}
      <Lists record={record} q={q} onOpenRecord={onOpenRecord} />
      {!any && <p className="kcr-quiet kcr-find-none">Nothing here is called “{q}”, or says it. <button type="button" className="kcr-textbtn" onClick={() => { setText(""); box.current?.focus(); }}>Clear</button></p>}
      {!q && page.hiddenAttrs.length > 0 && crm.isAdmin && <p className="kcr-quiet">{plural(page.hiddenAttrs.length, "detail")} hidden by this page's layout.</p>}
    </div>
  );
}
