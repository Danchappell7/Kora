/* ============================================================
   KANBO CRM — a file that came out of a list somewhere else: a list
   here for its rows to go in, made on the way when there isn't one.
   ============================================================ */
import type { CrmList, CrmObject, Id } from "../../../../supabase/functions/_shared/crm/types";
import { slugify } from "../../../../supabase/functions/_shared/crm/values";
import type { CrmBackend } from "../../data/backend";

/** "Investor outreach - All.csv" → "Investor outreach": what a list from this file would be called. */
export function listNameOf(file: string): string {
  const t = file.replace(/\.(?:csv|tsv|txt|xlsx|xlsm)$/i, "").replace(/\s*\(\d+\)$/, "").replace(/[_]+/g, " ").replace(/\b\d{4}-\d{2}-\d{2}(?:[T ][\d.:-]+Z?)?\b/g, " ").replace(/\s+-\s+(?:all|all [\p{L} ]+|table|board|export)$/iu, "").replace(/\bexport(?:ed)?\b/gi, " ").replace(/^[\s\-–]+|[\s\-–]+$/g, "").replace(/\s+/g, " ").trim();
  return (t ? t.charAt(0).toUpperCase() + t.slice(1) : "Imported list").slice(0, 80);
}
/** An empty list for the rows of a file. What the file says about each place is made with the import. */
export const listFor = (b: CrmBackend, lists: readonly CrmList[], object: Pick<CrmObject, "id">, name: string): Promise<CrmList> =>
  b.saveList({ objectId: object.id, name: name.trim(), slug: slugify(name, lists.map((l) => l.slug)), icon: "list", color: "blue", archived: false, position: Math.max(0, ...lists.map((l) => l.position)) + 1, access: { workspace: 2, members: {} } }, []);

/** A list whose table shows nothing but names gets the columns the import has just made. One somebody has set up is left as it is. */
export async function showFirst(b: CrmBackend, workspaceId: Id, listId: Id, made: readonly Id[]): Promise<void> {
  const shared = (await b.boot(workspaceId)).views.filter((v) => v.listId === listId && !v.personal);
  if (!made.length || shared.length !== 1 || shared[0].kind !== "table") return;
  const { id, config } = shared[0], columns = config.columns ?? [];
  if (columns.some((c) => !c.col.attr.startsWith("$"))) return;
  await b.saveView({ id, config: { ...config, columns: [...columns, ...made.map((attr) => ({ col: { attr } }))] } });
}
