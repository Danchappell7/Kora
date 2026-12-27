/* Making a list, with its attributes and views, in one go. */
import type { Attribute, CrmList, CrmView, Id, OptionColor, Row, Values } from "../../../../supabase/functions/_shared/crm/types";
import { templateAttributes, templateViews, type ListTemplate } from "../../../../supabase/functions/_shared/crm/listTemplates";
import { slugify } from "../../../../supabase/functions/_shared/crm/values";
import type { Crm } from "../../contracts";
import type { CrmBackend } from "../../data/backend";

export interface NewList { name: string; icon: string; color: OptionColor; objectId: Id; shared: boolean; template: ListTemplate | null }

/** The first stage a blank list starts with, so its board works straight away. */
const BLANK_STATUS: Partial<Attribute> = {
  slug: "stage", title: "Stage", type: "status", description: "", multi: false, required: false, unique: false, archived: false, defaultValue: null, position: 0,
  config: { options: [{ id: "to-do", title: "To do", color: "grey", outcome: "open" }, { id: "in-progress", title: "In progress", color: "blue", outcome: "open" }, { id: "done", title: "Done", color: "green", outcome: "won", celebrate: true }] },
};

export async function makeList(b: CrmBackend, crm: Pick<Crm, "object" | "lists" | "workspaceId" | "settings" | "me">, q: NewList): Promise<CrmList> {
  const attributes = q.template ? templateAttributes(q.template, (slug) => { const o = crm.object(slug); return o?.enabled ? o.id : undefined; }, crm.settings.currency) : [BLANK_STATUS];
  const list = await b.saveList({
    objectId: q.objectId, name: q.name.trim(), slug: slugify(q.name, crm.lists.map((l) => l.slug)), icon: q.icon, color: q.color, archived: false,
    position: Math.max(0, ...crm.lists.map((l) => l.position)) + 1, access: q.shared ? { workspace: 2, members: {} } : { workspace: 0, members: { [crm.me.id]: 3 } },
  }, attributes);
  // the attributes have ids now; the list may have come with a plain view, which becomes the first of ours
  const boot = await b.boot(crm.workspaceId);
  const own = boot.attributes.filter((a) => a.listId === list.id);
  const idOf = (slug: string) => own.find((a) => a.slug === slug)?.id;
  const status = own.find((a) => a.type === "status");
  const views = q.template ? templateViews(q.template, idOf) : [
    { name: "All", kind: "table" as const, config: { columns: [{ col: { attr: "$name" as const } }, ...own.map((a) => ({ col: { attr: a.id } })), { col: { attr: "$entry_created_at" as const } }], filter: null, sorts: [], groupBy: null } },
    ...(status ? [{ name: "Board", kind: "board" as const, config: { columns: [{ col: { attr: "$name" as const } }], filter: null, sorts: [], groupBy: { attr: status.id }, timeInStage: true } }] : []),
  ];
  const had = boot.views.filter((v) => v.listId === list.id).sort((x, y) => x.position - y.position);
  const free: CrmView[] = [...had];
  for (const [i, v] of views.entries()) {
    const at = free.findIndex((x) => x.kind === v.kind);
    const reuse = at >= 0 ? free.splice(at, 1)[0] : undefined;
    await b.saveView({ ...(reuse ? { id: reuse.id } : {}), listId: list.id, objectId: null, name: v.name, kind: v.kind, config: v.config, position: i, personal: false });
  }
  return list;
}

/** What adding asks for, in a copied list: the same choices, about its own attributes. */
export async function copyForm(b: CrmBackend, from: Pick<CrmList, "id" | "form">, to: CrmList): Promise<void> {
  if (!from.form?.attrs.length) return;
  const { attributes } = await b.boot(to.workspaceId), slugOf = new Map(attributes.filter((a) => a.listId === from.id).map((a) => [a.id, a.slug])), there = new Map(attributes.filter((a) => a.listId === to.id).map((a) => [a.slug, a.id]));
  const attrs = from.form.attrs.flatMap((x) => { const id = there.get(slugOf.get(x.id) ?? ""); return id ? [{ ...x, id }] : []; });
  if (attrs.length) await b.saveList({ id: to.id, form: { attrs } });
}

/** The same records in a copied list, with the values each had. Attributes are matched by slug; the ones Kanbo works out follow by themselves. */
export async function copyEntries(b: CrmBackend, from: Id, to: CrmList, rows: readonly Row[]): Promise<void> {
  const boot = await b.boot(to.workspaceId);
  const there = new Map(boot.attributes.filter((a) => a.listId === to.id).map((a) => [a.slug, a]));
  const map = new Map(boot.attributes.filter((a) => a.listId === from && !["formula", "interaction", "strength"].includes(a.type)).flatMap((a) => { const x = there.get(a.slug); return x ? [[a.id, x.id] as const] : []; }));
  const patches = rows.map((r) => ({
    recordId: r.record.id, ...(r.entry ? { position: r.entry.position } : {}),
    values: Object.fromEntries(Object.entries(r.entry?.values ?? {}).flatMap(([id, v]) => { const n = map.get(id); return n && v !== null ? [[n, v]] : []; })) as Values,
  }));
  for (let i = 0; i < patches.length; i += 500) await b.saveEntries(to.id, patches.slice(i, i + 500));
}
