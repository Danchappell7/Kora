/* Which attribute an object's records are called by, and which holds their picture. Says what a change renames before it's made. */
import { useMemo, useState } from "react";
import type { Attribute, CrmObject, Id, Row, Value } from "../../../../supabase/functions/_shared/crm/types";
import { formatValue, isEmpty } from "../../../../supabase/functions/_shared/crm/values";
import { Button } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import type { EvalCtx } from "../../contracts";
import { useCrm } from "../../data/store";
import { RecordAvatar } from "../../kit";
import { isNameAttr } from "../record/pageConfig";
import { Block, Field, Note, count, lower, typeLabel, useSave } from "./bits";

/** The most the database renames in one go. */
export const RENAME_MOST = 20_000;
/** What a record can be called by: one value each, in words. */
export const canName = (a: Attribute): boolean => !a.archived && !a.multi && !a.config.ai && ["text", "email", "domain", "select"].includes(a.type);

/** What each record would be called, for the ones whose name would change. An empty one falls back to what it's called without it. */
export function renames(rows: readonly Row[], by: Attribute | undefined, attrs: readonly Attribute[], ctx: EvalCtx): { row: Row; to: string }[] {
  const plain = attrs.find((a) => isNameAttr(a)), spare = attrs.filter((a) => a.type === "email" || a.type === "domain");
  const say = (a: Attribute | undefined, r: Row) => { const v = a ? r.record.values[a.id] ?? null : null; return isEmpty(v) ? "" : formatValue(a!, (Array.isArray(v) ? v.slice(0, 1) : v) as Value, ctx).trim(); };
  return rows.flatMap((row) => { const to = say(by, row) || say(plain, row) || spare.map((a) => say(a, row)).find(Boolean) || ""; return to !== row.record.name ? [{ row, to }] : []; });
}

export function Naming({ object: o, rows, ready, canEdit }: { object: CrmObject; rows: Row[]; ready: boolean; canEdit: boolean }) {
  const crm = useCrm();
  const toast = useToast();
  const [busy, save] = useSave();
  const attrs = crm.attrsOf({ objectId: o.id });
  const usual = attrs.find(isNameAttr);
  const namers = attrs.filter((a) => canName(a) && a.id !== usual?.id), pictures = attrs.filter((a) => a.type === "url" && !a.multi && (!a.system || a.id === o.pictureAttribute));   // not LinkedIn and the like: those are pages
  const saved = { by: o.nameAttribute && crm.attr(o.nameAttribute) && !crm.attr(o.nameAttribute)!.archived ? o.nameAttribute : "", picture: o.pictureAttribute && crm.attr(o.pictureAttribute) ? o.pictureAttribute : "" };
  const [by, setBy] = useState<Id | null>(null), [picture, setPicture] = useState<Id | null>(null);
  const nowBy = by ?? saved.by, nowPicture = picture ?? saved.picture;
  const custom = o.kind === "custom", renaming = custom && nowBy !== saved.by;
  const changed = useMemo(() => (renaming && ready ? renames(rows, attrs.find((a) => a.id === nowBy), attrs, crm.evalCtx()) : []), [renaming, ready, rows, nowBy]);   // eslint-disable-line react-hooks/exhaustive-deps
  const many = rows.length > RENAME_MOST;
  const pictured = nowPicture ? rows.filter((r) => /^https:\/\//i.test(String(r.record.values[nowPicture] ?? ""))) : [];
  const other = nowPicture ? rows.filter((r) => !isEmpty(r.record.values[nowPicture] ?? null)).length - pictured.length : 0;
  const put = async () => {
    const ok = await save((b) => b.saveObject({ id: o.id, ...(renaming ? { nameAttribute: nowBy || null } : {}), ...(nowPicture !== saved.picture ? { pictureAttribute: nowPicture || null } : {}) }));
    if (!ok) return;
    toast.success(renaming && changed.length ? `${count(changed.length, "record")} renamed` : "Saved");
    setBy(null); setPicture(null);
  };
  return (
    <Block title="What stands for each one" body={`How ${lower(o.plural)} show up everywhere: in tables, links, search and messages.`}>
      <form className="kcx-form kcx-narrow" onSubmit={(e) => { e.preventDefault(); if (!busy) void put(); }}>
        {custom && (
          <Field label="Called by" hint={namers.length ? "Where it's empty, the usual name is used." : "To choose something else, add a text, email address, domain or select attribute that holds one value."}>
            {(p) => <select {...p} className="kfield" disabled={!canEdit || busy || !namers.length} value={nowBy} onChange={(e) => setBy(e.target.value)}><option value="">{usual?.title ?? "Name"}</option>{namers.map((a) => <option key={a.id} value={a.id}>{a.title} ({typeLabel(a).toLowerCase()})</option>)}</select>}
          </Field>
        )}
        {renaming && !ready && <p className="kcx-hint" role="status">Working out what this renames…</p>}
        {renaming && ready && (many ? <Note tone="warn">There are more than {RENAME_MOST.toLocaleString("en-GB")} {lower(o.plural)}, too many to rename at once.</Note>
          : <Note><p role="status">{changed.length ? `This renames ${count(changed.length, "record")}.` : "Every record keeps the name it has."}</p>
              {changed.length > 0 && <ul className="kcx-renames">{changed.slice(0, 3).map(({ row, to }) => <li key={row.record.id}><s>{row.record.name || "No name"}</s> <span>{to || "No name"}</span></li>)}</ul>}</Note>)}
        <Field label="Picture" optional hint={pictures.length ? "The address of a picture, starting with https://. Kanbo shows it wherever the initials would be." : "Add a Link attribute that holds the address of a picture, and choose it here."}>
          {(p) => <select {...p} className="kfield" disabled={!canEdit || busy || !pictures.length} value={nowPicture} onChange={(e) => setPicture(e.target.value)}><option value="">{o.slug === "companies" ? "Their logo, when Kanbo finds it" : "Initials"}</option>{pictures.map((a) => <option key={a.id} value={a.id}>{a.title}</option>)}</select>}
        </Field>
        {nowPicture && ready && (
          <div className="kcx-face">{pictured.slice(0, 5).map((r) => <RecordAvatar key={r.record.id} record={{ ...r.record, logoUrl: String(r.record.values[nowPicture]) }} size={24} />)}
            <span className="kcx-hint">{pictured.length ? `${count(pictured.length, "record has one", "records have one")}` : "None has one yet"}{other > 0 ? `. ${count(other, "address", "addresses")} can't be used, as ${other === 1 ? "it doesn't" : "they don't"} start with https://` : ""}.</span></div>
        )}
        {canEdit && (renaming || nowPicture !== saved.picture) && <div className="kcx-acts"><Button type="submit" size="sm" variant="primary" loading={busy} disabled={renaming && (!ready || many)}>{renaming && changed.length ? "Rename them" : "Save"}</Button><Button size="sm" variant="ghost" disabled={busy} onClick={() => { setBy(null); setPicture(null); }}>Undo</Button></div>}
      </form>
    </Block>
  );
}
