import { describe, expect, it } from "vitest";
import { CrmFail, dbFail, nameOf, refused, wordChunks } from "./serverDb.ts";

/** how long a list is in a request's address, as supabase-js writes it */
const written = (xs: string[]) => new URLSearchParams({ external_id: `in.(${xs.map((x) => (/[,()]/.test(x) ? `"${x}"` : x)).join(",")})` }).toString().length;

describe("lists that go in a request's address", () => {
  it("keeps every piece short enough for its answer to arrive, and loses nothing", () => {
    for (const long of [3, 36, 112, 150, 499, 2_000]) {
      for (const make of [(n: number) => `${n}`.padStart(long, "a"), (n: number) => `${n}:"é", (${"@".repeat(long)})`]) {
        const all = Array.from({ length: 260 }, (_, n) => make(n)), parts = wordChunks(all);
        expect(parts.flat()).toEqual(all);
        for (const p of parts) { expect(p.length).toBeLessThanOrEqual(100); if (p.length > 1) expect(written(p)).toBeLessThan(6_100); }
      }
    }
  });
  it("short ones go a hundred at a time, one that's longer than all the room goes alone, and none is none", () => {
    expect(wordChunks(Array.from({ length: 250 }, (_, n) => `p${n}@acme.com`)).map((p) => p.length)).toEqual([100, 100, 50]);
    expect(wordChunks(["a", "b".repeat(9_000), "c"]).map((p) => p.length)).toEqual([1, 1, 1]);
    expect(wordChunks([])).toEqual([]);
  });
  it("half an emoji doesn't stop it", () => { expect(wordChunks(["a\ud83d", "b"])).toEqual([["a\ud83d", "b"]]); });
});

describe("what the log says went wrong", () => {
  const lost = { code: "", message: "TypeError: error sending request for url (https://x.test/rest/v1/t?email=in.(jane@acme.com))" };
  it("is the database's own code, or that it gave no answer: never anyone's words", () => {
    expect(nameOf(dbFail({ code: "23514", message: "new row for jane@acme.com violates check" }))).toBe("UNKNOWN, 23514");
    expect(nameOf(dbFail(lost))).toBe("UNKNOWN, no answer");
    expect(nameOf(dbFail({ message: "<html>520 jane@acme.com" }))).toBe("UNKNOWN, no answer");
    expect(nameOf(dbFail({ code: "jane@acme.com", message: "" }))).toBe("UNKNOWN, no answer");
    expect(nameOf(new CrmFail("CRM_LIMIT", "That's over the limit."))).toBe("CRM_LIMIT");
    expect(nameOf(new TypeError("jane@acme.com"))).toBe("TypeError");
    expect(nameOf("jane@acme.com")).toBeUndefined();
  });
  it("tells what the database won't take from what may work next time", () => {
    for (const code of ["22P05", "22001", "23502", "23514", "54000", "PGRST102"]) expect([code, refused(dbFail({ code, message: "" }))]).toEqual([code, true]);
    for (const code of ["", "23505", "23503", "57014", "40P01", "40001", "53300", "PGRST000", "PGRST301", "42501", "42P01"]) expect([code, refused(dbFail({ code, message: "" }))]).toEqual([code, false]);
    expect(refused(new CrmFail("CRM_INVALID", "No."))).toBe(false);
    expect(refused(new TypeError("x"))).toBe(false);
  });
});
