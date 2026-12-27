/* ============================================================
   KANBO CRM — favourites in order. A folder is a name favourites
   share (one with nothing in it is gone), so moving, renaming and
   reordering are all changes to `folder` and `position`, worked out
   here as the smallest set of favourites to save. Positions are whole
   numbers with gaps, so most moves change one row.
   ============================================================ */
import type { Favorite, Id } from "../../../supabase/functions/_shared/crm/types";

export interface FavFolder { name: string; items: Favorite[] }
export interface FavMove { id: Id; folder: string | null; position: number }
const GAP = 1024;

const byPosition = (a: Favorite, b: Favorite) => a.position - b.position || a.id.localeCompare(b.id);
const folderOf = (f: Pick<Favorite, "folder">): string | null => f.folder?.trim() || null;

/** Loose favourites first, then the folders, each in its own order (a folder sits where its first item does). */
export function groupFavorites(favs: Favorite[]): { loose: Favorite[]; folders: FavFolder[] } {
  const sorted = [...favs].sort(byPosition);
  const folders = new Map<string, FavFolder>();
  const loose: Favorite[] = [];
  for (const f of sorted) {
    const name = folderOf(f);
    if (!name) { loose.push(f); continue; }
    const had = folders.get(name);
    if (had) had.items.push(f); else folders.set(name, { name, items: [f] });
  }
  return { loose, folders: [...folders.values()] };
}

const flat = (g: ReturnType<typeof groupFavorites>): Favorite[] => [...g.loose, ...g.folders.flatMap((f) => f.items)];

/** Number everything again, in this order; only what changed is returned. */
function renumber(order: { fav: Favorite; folder: string | null }[]): FavMove[] {
  return order.map(({ fav, folder }, i) => ({ fav, folder, position: (i + 1) * GAP }))
    .filter((x) => x.position !== x.fav.position || x.folder !== folderOf(x.fav))
    .map((x) => ({ id: x.fav.id, folder: x.folder, position: x.position }));
}

/** Put one favourite in a folder (null: none), before another (null: at the end of it). */
export function moveFavorite(favs: Favorite[], id: Id, to: { folder: string | null; before: Id | null }): FavMove[] {
  const moving = favs.find((f) => f.id === id);
  if (!moving || to.before === id) return [];
  const g = groupFavorites(favs.filter((f) => f.id !== id));
  const siblings = to.folder ? g.folders.find((f) => f.name === to.folder)?.items ?? [] : g.loose;
  const at = to.before ? siblings.findIndex((f) => f.id === to.before) : -1;
  const i = at < 0 ? siblings.length : at;
  // unmoved
  const wasIn = groupFavorites(favs);
  const old = folderOf(moving) ? wasIn.folders.find((f) => f.name === folderOf(moving))?.items ?? [] : wasIn.loose;
  if (folderOf(moving) === to.folder && old.findIndex((f) => f.id === id) === i) return [];
  // the neighbours in the whole order, so folders keep their places too
  const all = flat(g);
  const prev = siblings[i - 1], next = siblings[i];
  const a = prev ?? (next ? all[all.indexOf(next) - 1] : all[all.length - 1]);
  const b = next ?? (prev ? all[all.indexOf(prev) + 1] : undefined);
  const lo = a?.position ?? (b ? b.position - 2 * GAP : 0);
  const hi = b?.position ?? lo + 2 * GAP;
  if (hi - lo >= 2) return [{ id, folder: to.folder, position: Math.floor((lo + hi) / 2) }];
  // no room between them: number the lot again
  const out = all.map((fav) => ({ fav, folder: folderOf(fav) }));
  const where = next ? all.indexOf(next) : prev ? all.indexOf(prev) + 1 : all.length;
  out.splice(where, 0, { fav: moving, folder: to.folder });
  return renumber(out);
}

/** Move a whole folder up or down one place among the folders. */
export function moveFolder(favs: Favorite[], name: string, by: -1 | 1): FavMove[] {
  const { loose, folders } = groupFavorites(favs);
  const i = folders.findIndex((f) => f.name === name), j = i + by;
  if (i < 0 || j < 0 || j >= folders.length) return [];
  [folders[i], folders[j]] = [folders[j], folders[i]];
  return renumber(flat({ loose, folders }).map((fav) => ({ fav, folder: folderOf(fav) })));
}

/** Rename a folder (to one that exists: they become one), or take its favourites out of it (null). */
export function renameFolder(favs: Favorite[], from: string, to: string | null): FavMove[] {
  const name = to?.trim() || null;
  if (name === from) return [];
  const { loose, folders } = groupFavorites(favs);
  const src = folders.find((f) => f.name === from);
  if (!src) return [];
  if (name && !folders.some((f) => f.name === name)) return src.items.map((f) => ({ id: f.id, folder: name, position: f.position }));
  const rest = folders.filter((f) => f !== src);
  const order = name
    ? [...loose.map((fav) => ({ fav, folder: null })), ...rest.flatMap((f) => [...f.items, ...(f.name === name ? src.items : [])].map((fav) => ({ fav, folder: f.name })))]
    : [...[...loose, ...src.items].map((fav) => ({ fav, folder: null })), ...rest.flatMap((f) => f.items.map((fav) => ({ fav, folder: f.name })))];
  return renumber(order);
}

export const applyMoves = (favs: Favorite[], moves: FavMove[]): Favorite[] => {
  const by = new Map(moves.map((m) => [m.id, m]));
  return favs.map((f) => { const m = by.get(f.id); return m ? { ...f, folder: m.folder, position: m.position } : f; });
};
