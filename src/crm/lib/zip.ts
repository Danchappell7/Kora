/* ============================================================
   KANBO CRM — reading a .zip (no dependency): what's in it, and one of its
   files at a time. An Excel file is a zip, and so is what Canva hands over.
   What it says of its sizes isn't believed: whoever reads a file counts what
   comes out. Its troubles have no words here: a caller knows what was opened.
   ============================================================ */

/** `broken`: it isn't one, or not all of it's there. `locked`: it has a password. `old`: this browser can't unpack one. */
export class ZipError extends Error { constructor(readonly why: "broken" | "locked" | "old") { super(why); } }

export const isZip = (b: Uint8Array): boolean => b[0] === 0x50 && b[1] === 0x4b && b[2] === 3 && b[3] === 4;

export interface Entry { method: number; size: number; packed: number; at: number; locked: boolean }
const MORE = 0xffffffff;
/** Windows may write "café" in the letters of old DOS (these are 128 and on), and doesn't say so. Everybody else writes UTF-8. */
const DOS = "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜø£Ø×ƒáíóúñÑªº";
const nameOf = (b: Uint8Array): string => { try { return new TextDecoder("utf-8", { fatal: true }).decode(b); } catch { return Array.from(b, (c) => (c < 128 ? String.fromCharCode(c) : DOS[c - 128] ?? "_")).join(""); } };

/** Everything that's in it, by name. A folder's ends in "/". */
export function entries(b: Uint8Array): Map<string, Entry> {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength), out = new Map<string, Entry>(), long = (at: number) => Number(v.getBigUint64(at, true));
  try {
    let end = b.length - 22;
    while (v.getUint32(end, true) !== 0x06054b50) if (--end < b.length - 22 - 65535) throw new ZipError("broken");
    let at = v.getUint32(end + 16, true), left = v.getUint16(end + 10, true);
    // (some write every zip as if it were a huge one: what doesn't fit stands elsewhere, in 8 bytes)
    if ((at === MORE || left === 0xffff) && end >= 20 && v.getUint32(end - 20, true) === 0x07064b50) { const far = long(end - 12); left = long(far + 32); at = long(far + 48); }
    for (; left > 0; left--) {
      if (v.getUint32(at, true) !== 0x02014b50) throw new ZipError("broken");
      const name = at + 46, extra = name + v.getUint16(at + 28, true), note = extra + v.getUint16(at + 30, true);
      const e: Entry = { method: v.getUint16(at + 10, true), size: v.getUint32(at + 24, true), packed: v.getUint32(at + 20, true), at: v.getUint32(at + 42, true), locked: (v.getUint16(at + 8, true) & 1) === 1 };
      for (let x = extra; x + 4 <= note; x += 4 + v.getUint16(x + 2, true)) if (v.getUint16(x, true) === 1) { let far = x + 4; for (const k of ["size", "packed", "at"] as const) if (e[k] === MORE) { e[k] = long(far); far += 8; } }
      out.set(nameOf(b.subarray(name, extra)), e);
      at = note + v.getUint16(at + 32, true);
    }
  } catch { throw new ZipError("broken"); }                     // (or it points past its own end)
  return out;
}

/** How much goes in at a time. A browser unpacks all it's handed before anybody can count, and a swelling file comes out a thousand times as big. */
const BITE = 32 * 1024;
/** One of its files, piece by piece as it's unpacked. Stop asking, and it stops. */
export async function* pieces(b: Uint8Array, e: Entry): AsyncGenerator<Uint8Array, void, void> {
  if (e.locked) throw new ZipError("locked");
  if (e.at + 30 > b.length) throw new ZipError("broken");
  const v = new DataView(b.buffer, b.byteOffset + e.at, 30), from = e.at + 30 + v.getUint16(26, true) + v.getUint16(28, true), body = b.subarray(from, from + e.packed);
  if (v.getUint32(0, true) !== 0x04034b50 || body.length < e.packed || (e.method !== 0 && e.method !== 8)) throw new ZipError("broken");
  if (e.method === 0) { yield body; return; }
  let ds: DecompressionStream;
  try { ds = new DecompressionStream("deflate-raw" as CompressionFormat); } catch { throw new ZipError("old"); }
  const w = ds.writable.getWriter(), r = (ds.readable as ReadableStream<Uint8Array>).getReader();
  void (async () => { for (let i = 0; i < body.length; i += BITE) await w.write(body.subarray(i, i + BITE) as BufferSource); await w.close(); })().catch(() => {});
  try {
    for (;;) {
      const { done, value } = await r.read().catch(() => { throw new ZipError("broken"); });
      if (done) return;
      yield value;
    }
  } finally { void r.cancel().catch(() => {}); }
}
