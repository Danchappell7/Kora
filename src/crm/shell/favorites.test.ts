import { describe, expect, it } from "vitest";
import type { Favorite } from "../../../supabase/functions/_shared/crm/types";
import { applyMoves, groupFavorites, moveFavorite, moveFolder, renameFolder } from "./favorites";

const f = (id: string, position: number, folder: string | null = null): Favorite => ({ id, workspaceId: "w", userId: "u", kind: "record", refId: `r-${id}`, folder, position });
const favs = [f("a", 1024), f("b", 2048), f("c", 3072), f("x", 4096, "Hot"), f("y", 5120, "Hot"), f("z", 6144, "Cold")];
const shape = (list: Favorite[]) => { const g = groupFavorites(list); return [g.loose.map((x) => x.id).join(""), ...g.folders.map((d) => `${d.name}:${d.items.map((x) => x.id).join("")}`)].join(" "); };
const after = (list: Favorite[], moves: ReturnType<typeof moveFavorite>) => shape(applyMoves(list, moves));

describe("favourites", () => {
  it("are loose ones first, then folders in order", () => expect(shape(favs)).toBe("abc Hot:xy Cold:z"));

  it("move with as little saved as possible", () => {
    const up = moveFavorite(favs, "c", { folder: null, before: "a" });
    expect(up).toHaveLength(1);
    expect(after(favs, up)).toBe("cab Hot:xy Cold:z");
    expect(after(favs, moveFavorite(favs, "a", { folder: null, before: null }))).toBe("bca Hot:xy Cold:z");
    expect(after(favs, moveFavorite(favs, "a", { folder: "Hot", before: "y" }))).toBe("bc Hot:xay Cold:z");
    expect(after(favs, moveFavorite(favs, "z", { folder: null, before: "b" }))).toBe("azbc Hot:xy");
    expect(after(favs, moveFavorite(favs, "b", { folder: "New", before: null }))).toBe("ac Hot:xy Cold:z New:b");
  });

  it("save nothing when dropped where they were", () => {
    expect(moveFavorite(favs, "b", { folder: null, before: "c" })).toEqual([]);
    expect(moveFavorite(favs, "b", { folder: null, before: "b" })).toEqual([]);
    expect(moveFavorite(favs, "c", { folder: null, before: null })).toEqual([]);
  });

  it("number everything again when there's no room between two", () => {
    const tight = [f("a", 1), f("b", 2), f("c", 3)];
    const moves = moveFavorite(tight, "c", { folder: null, before: "b" });
    expect(after(tight, moves)).toBe("acb");
    expect(new Set(applyMoves(tight, moves).map((x) => x.position)).size).toBe(3);
  });

  it("folders move, take a new name, join another, or go and leave what was in them", () => {
    expect(after(favs, moveFolder(favs, "Cold", -1))).toBe("abc Cold:z Hot:xy");
    expect(moveFolder(favs, "Hot", -1)).toEqual([]);
    expect(after(favs, renameFolder(favs, "Hot", "Warm"))).toBe("abc Warm:xy Cold:z");
    expect(after(favs, renameFolder(favs, "Hot", "Cold"))).toBe("abc Cold:zxy");
    expect(after(favs, renameFolder(favs, "Hot", null))).toBe("abcxy Cold:z");
  });
});
