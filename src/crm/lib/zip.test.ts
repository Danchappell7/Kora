import { afterEach, describe, expect, it, vi } from "vitest";
import { type Entry, ZipError, entries, pieces } from "./zip";
import { crc32, zip } from "./xlsx";

afterEach(() => vi.unstubAllGlobals());

const text = (b: Uint8Array) => new TextDecoder().decode(b), bytes = (s: string) => new TextEncoder().encode(s);
async function read(b: Uint8Array, name: string): Promise<Uint8Array> {
  const out: number[] = [];
  for await (const p of pieces(b, entries(b).get(name)!)) out.push(...p);
  return new Uint8Array(out);
}
const why = async (go: () => unknown): Promise<string | undefined> => { try { await go(); } catch (e) { return e instanceof ZipError ? e.why : String(e); } };
/** Every place where these bytes stand, written over. */
const patch = (b: Uint8Array, was: number[], now: number[]): Uint8Array => { const out = b.slice(); for (let i = 0; i + was.length <= b.length; i++) if (was.every((x, k) => b[i + k] === x)) out.set(now, i); return out; };
/** The two headers every file has, one before it and one at the end: something at the place `at` says for each. */
const inHeaders = (b: Uint8Array, at: { front: number; end: number }, value: number): Uint8Array => { const out = b.slice(), v = new DataView(out.buffer); for (let i = 0; i + 4 <= out.length; i++) { const sign = v.getUint32(i, true); if (sign === 0x04034b50) v.setUint16(i + at.front, value, true); if (sign === 0x02014b50) v.setUint16(i + at.end, value, true); } return out; };
const FLAGS = { front: 6, end: 8 };

describe("what's in a zip", () => {
  it("gives each file as it was, packed or not", async () => {
    const long = "Morning flow, 7am. ".repeat(9000), b = await zip([{ name: "a/long.txt", data: long }, { name: "short.txt", data: "Hello" }]);
    expect([...entries(b).keys()]).toEqual(["a/long.txt", "short.txt"]);
    expect([entries(b).get("a/long.txt")!.method, entries(b).get("short.txt")!.method]).toEqual([8, 0]);
    expect(text(await read(b, "a/long.txt"))).toBe(long);
    expect(text(await read(b, "short.txt"))).toBe("Hello");
  });
  it("reads a name with accents, whether the zip says how it's written or not, and one from an old Windows", async () => {
    const b = await zip([{ name: "café.png", data: "x" }]);
    expect([...entries(b).keys()]).toEqual(["café.png"]);
    expect([...entries(inHeaders(b, FLAGS, 0)).keys()]).toEqual(["café.png"]);
    const dos = inHeaders(patch(await zip([{ name: "caf_ n_.png", data: "x" }]), [...bytes("caf_ n_")], [0x63, 0x61, 0x66, 0x82, 0x20, 0x6e, 0xa3]), FLAGS, 0);
    expect([...entries(dos).keys()]).toEqual(["café nú.png"]);
  });
  it("reads one that's written as if it were huge, as some do with every zip", async () => {
    const name = bytes("page.html"), body = bytes("<p>Hello</p>"), out: number[] = [], put = (n: number, of: number) => { for (let i = 0; i < of; i++) out.push(Number((BigInt(n) >> BigInt(8 * i)) & 255n)); }, NONE = 0xffffffff;
    put(0x04034b50, 4); put(45, 2); put(0, 6); put(0, 2); put(crc32(body), 4); put(NONE, 4); put(NONE, 4); put(name.length, 2); put(20, 2); out.push(...name); put(1, 2); put(16, 2); put(body.length, 8); put(body.length, 8); out.push(...body);
    const list = out.length;
    put(0x02014b50, 4); put(45, 2); put(45, 2); put(0, 6); put(0, 2); put(crc32(body), 4); put(NONE, 4); put(NONE, 4); put(name.length, 2); put(4 + 2 + 4 + 24, 2); put(0, 2); put(0, 2); put(0, 2); put(0, 4); put(NONE, 4); out.push(...name);
    put(0x5455, 2); put(2, 2); put(0, 2);                                                     // (something else that's said of it comes first)
    put(1, 2); put(24, 2); put(body.length, 8); put(body.length, 8); put(0, 8);
    const end = out.length;
    put(0x06064b50, 4); put(44, 8); put(45, 2); put(45, 2); put(0, 4); put(0, 4); put(1, 8); put(1, 8); put(end - list, 8); put(list, 8);
    put(0x07064b50, 4); put(0, 4); put(end, 8); put(1, 4);
    put(0x06054b50, 4); put(0, 2); put(0, 2); put(0xffff, 2); put(0xffff, 2); put(NONE, 4); put(NONE, 4); put(0, 2);
    const b = new Uint8Array(out);
    expect(entries(b).get("page.html")).toMatchObject({ size: body.length, packed: body.length, at: 0 });
    expect(text(await read(b, "page.html"))).toBe("<p>Hello</p>");
  });
});

describe("a zip with something wrong", () => {
  const good = () => zip([{ name: "a.txt", data: "Morning flow, 7am. ".repeat(500) }]);
  it("says it's broken: when it isn't one, when half of it is missing, when its pieces aren't where it says, when what's in it is spoilt", async () => {
    const b = await good(), e = entries(b).get("a.txt")!;
    for (const x of [new Uint8Array(0), bytes("<html>Not found</html>"), b.subarray(0, b.length - 30), b.subarray(0, 40)]) expect(await why(() => entries(x))).toBe("broken");
    for (const x of [{ at: b.length }, { packed: b.length }, { method: 12 }]) expect(await why(async () => { for await (const _ of pieces(b, { ...e, ...x } as Entry)); })).toBe("broken");
    const plain = await zip([{ name: "a", data: new Uint8Array(200) }]);
    expect(await why(async () => { for await (const _ of pieces(plain, { ...entries(plain).get("a")!, at: 40, packed: 10 })); })).toBe("broken");
    const spoilt = b.slice(); spoilt.fill(0xff, 60, 90);
    expect(await why(() => read(spoilt, "a.txt"))).toBe("broken");
  });
  it("says it has a password, or that this browser can't unpack one", async () => {
    const b = await good();
    expect(await why(() => read(inHeaders(b, FLAGS, 1), "a.txt"))).toBe("locked");
    vi.stubGlobal("DecompressionStream", undefined);
    expect(await why(() => read(b, "a.txt"))).toBe("old");
  });
  it("unpacks a swelling one no further than it's asked to", async () => {
    const b = await zip([{ name: "big", data: Array.from({ length: 40_000 }, (_, i) => `${i}${" ".repeat(500)}`).join("") }]), e = entries(b).get("big")!, Real = DecompressionStream;
    expect(e.packed).toBeGreaterThan(150_000);
    let given = 0;
    vi.stubGlobal("DecompressionStream", class { readable; writable; constructor(kind: CompressionFormat) { const real = new Real(kind), w = real.writable.getWriter(); this.readable = real.readable; this.writable = new WritableStream<Uint8Array>({ write: (x) => { given += x.length; return w.write(x as BufferSource); }, close: () => w.close(), abort: (r) => w.abort(r) }); } });
    let n = 0;
    for await (const p of pieces(b, e)) if ((n += p.length) > 1_000_000) break;
    await new Promise((ok) => setTimeout(ok, 50));
    expect(given).toBeLessThan(e.packed / 2);
  });
});
