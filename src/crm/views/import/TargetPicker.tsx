/* Where a column goes: an attribute (or a part of one), a linked record by its name, website or email, a new attribute, or nowhere. */
import { useMemo, useRef, useState } from "react";
import type { Attribute } from "../../../../supabase/functions/_shared/crm/types";
import { Icon } from "../../../components/primitives";
import { AttrIcon } from "../../kit";
import { Pop } from "../../kit/base";
import { PickList, type PickItem } from "../../kit/PickList";
import { typeLabel } from "../settings/bits";
import { goesThrough, IMPORTABLE, nameAttr, PARTS, suggestNew, type FileTable, type ImportEnv, type Part, type Scope, type Target } from "./engine";

/** Emails, phones, websites: an attribute that holds several can take several columns. */
export const sharesTarget = (t: Target, env: ImportEnv): boolean => (t.kind === "attr" && [...env.attrs, ...env.listAttrs].some((a) => a.id === t.attr && a.multi)) || (t.kind === "through" && env.attrsOf(env.attrs.find((a) => a.id === t.via)?.config.objects?.[0] ?? "").some((a) => a.id === t.attr && a.multi));
export const targetKey = (t: Target): string => (t.kind === "skip" || t.kind === "id" ? t.kind : t.kind === "new" ? `new/${t.scope}` : t.kind === "link" ? `link/${t.attr}/${t.by}${t.part ? `/${t.part}` : ""}` : t.kind === "through" ? `through/${t.via}/${t.attr}/${t.part ?? ""}` : `attr/${t.attr}/${t.part ?? ""}`);

interface Choice { key: string; target: Target; label: string; group: string; type: Attribute["type"] | null; meta: string; words: string }
export function choicesFor(env: ImportEnv): Choice[] {
  const out: Choice[] = [];
  const add = (a: Attribute, scope: Scope, group: string) => {
    if (a.archived || !IMPORTABLE.has(a.type)) return;
    const base = { group, type: a.type, meta: typeLabel(a), words: `${a.slug} ${a.title}` };
    if (a.type === "record") {
      const target = env.objectOf(a.config.objects?.[0] ?? "");
      if (!target) return;
      const put = (by: "$name" | string, what: string) => out.push({ ...base, key: `link/${a.id}/${by}`, target: { kind: "link", scope, attr: a.id, by }, label: `${a.title}, by ${what}`, meta: target.singular });
      put("$name", "name");
      if (nameAttr(env.attrsOf(target.id))?.type === "name") for (const part of ["first", "last"] as const) out.push({ ...base, key: `link/${a.id}/$name/${part}`, target: { kind: "link", scope, attr: a.id, by: "$name", part }, label: `${a.title}, by ${part} name`, meta: target.singular });
      for (const x of env.attrsOf(target.id)) if (x.unique && !x.archived && x.type !== "record") put(x.id, x.type === "domain" ? "website" : x.type === "email" ? "email" : x.title.toLowerCase());
      put("$record_id", "record ID");
      return;
    }
    if (a.type === "status") out.push({ ...base, key: `attr/${a.id}/outcome`, target: { kind: "attr", scope, attr: a.id, part: "outcome" }, label: `${a.title}: won or lost`, meta: "Open, won or lost only" });
    const parts = PARTS[a.type];
    if (parts) for (const p of parts) out.push({ ...base, key: `attr/${a.id}/${p.part}`, target: { kind: "attr", scope, attr: a.id, part: p.part }, label: a.type === "name" ? p.label : p.part === "full" ? a.title : `${a.title}: ${p.label.toLowerCase()}` });
    else out.push({ ...base, key: `attr/${a.id}/`, target: { kind: "attr", scope, attr: a.id }, label: a.title });
  };
  if (env.listId) env.listAttrs.forEach((a) => add(a, "list", "In this list"));
  env.attrs.forEach((a) => add(a, "object", env.object.singular));
  // what the file says about the company goes on the company
  for (const via of env.attrs) {
    const target = via.type === "record" && !via.archived ? env.objectOf(via.config.objects?.[0] ?? "") : undefined;
    if (!target || (env.levelOf?.({ objectId: target.id }) ?? 3) < 2) continue;
    for (const a of env.attrsOf(target.id)) {
      if (!goesThrough(a)) continue;
      const put = (label: string, part?: Part) => out.push({ key: `through/${via.id}/${a.id}/${part ?? ""}`, target: { kind: "through", via: via.id, attr: a.id, ...(part ? { part } : {}) }, label: `${via.title} › ${label}`, group: `About the ${target.singular.toLowerCase()} it links to`, type: a.type, meta: typeLabel(a), words: `${via.title} ${target.singular} ${a.title} ${a.slug}` });
      const parts = PARTS[a.type];
      if (parts) for (const p of parts) put(p.part === "full" ? a.title : `${a.title}: ${p.label.toLowerCase()}`, p.part); else put(a.title);
    }
  }
  return out;
}

export function TargetPicker({ table, col, target, env, choices, taken, canMake, onChange }: {
  table: FileTable; col: number; target: Target; env: ImportEnv; choices: Choice[]; /** targets other columns have */ taken: ReadonlyMap<string, string>;
  canMake: { object: boolean; list: boolean }; onChange(t: Target): void;
}) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const at = targetKey(target), now = choices.find((c) => c.key === at);
  const items = useMemo((): PickItem[] => {
    if (!open) return [];
    const tick = (key: string) => key === at;
    return [
      { id: "skip", label: "Leave this column out", lead: <Icon name="x" size={14} />, on: tick("skip") },
      ...(canMake.object ? [{ id: "new/object", label: `New attribute “${suggestNew(table, col, "object").title}”`, lead: <Icon name="plus" size={14} />, on: tick("new/object"), meta: env.listId ? `On the ${env.object.singular.toLowerCase()}` : undefined, always: true }] : []),
      ...(canMake.list && env.listId ? [{ id: "new/list", label: `New attribute “${suggestNew(table, col, "list").title}”`, lead: <Icon name="plus" size={14} />, on: tick("new/list"), meta: "On the list", always: true }] : []),
      ...choices.map((c) => ({ id: c.key, label: c.label, group: c.group, keywords: c.words, lead: <AttrIcon type={c.type!} size={14} />, on: tick(c.key), meta: taken.has(c.key) && c.key !== at && !sharesTarget(c.target, env) ? `Used by ${taken.get(c.key)}` : c.meta })),
      { id: "id", label: "Record ID", group: "From a Kanbo export", lead: <Icon name="link" size={14} />, on: tick("id"), meta: taken.has("id") && at !== "id" ? `Used by ${taken.get("id")}` : undefined },
    ];
  }, [open, at, choices, taken, table, col, env, canMake.object, canMake.list]);
  const pick = (id: string) => {
    setOpen(false);
    btn.current?.focus();
    if (id === "skip" || id === "id") onChange({ kind: id });
    else if (id === "new/object" || id === "new/list") onChange(suggestNew(table, col, id === "new/list" ? "list" : "object"));
    else { const c = choices.find((x) => x.key === id); if (c) onChange(c.target); }
  };
  const label = target.kind === "skip" ? "Left out" : target.kind === "id" ? "Record ID" : target.kind === "new" ? "New attribute" : now?.label ?? "Choose";
  return (
    <>
      <button ref={btn} type="button" className="kcx-target-btn" data-off={target.kind === "skip" || undefined} aria-haspopup="listbox" aria-expanded={open} aria-label={`${table.headers[col]} goes to: ${label}`} onClick={() => setOpen(true)}>
        {target.kind === "new" ? <Icon name="plus" size={14} /> : now?.type ? <AttrIcon type={now.type} size={14} /> : target.kind === "id" ? <Icon name="link" size={14} /> : null}
        <span>{label}</span><Icon name="chevronDown" size={14} sw={1.75} />
      </button>
      <Pop open={open} anchorRef={btn} onClose={() => setOpen(false)} label={`Where ${table.headers[col]} goes`} align="start" minWidth={300}>
        <PickList label={`Where ${table.headers[col]} goes`} placeholder="Find an attribute" items={items} startAt={at} onPick={(i) => pick(i.id)} onTab={() => setOpen(false)} />
      </Pop>
    </>
  );
}
