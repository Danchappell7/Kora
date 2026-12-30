import { vi } from "vitest";

/** A test has no site to fetch the demo's pictures from, so its pretend Canva has nothing to pack: here they're read from public/ instead. And its files can be read, as a real browser's can.
    (vi.unstubAllGlobals() puts the real fetch back.) */
export async function servePictures(): Promise<void> {
  const fs = "node:fs", { readFileSync } = (await import(/* @vite-ignore */ fs)) as { readFileSync: (path: string) => BodyInit };
  vi.stubGlobal("fetch", async (at: string) => new Response(readFileSync(`public${at}`)));
  Blob.prototype.arrayBuffer ??= function (this: Blob) { return new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result as ArrayBuffer); r.onerror = no; r.readAsArrayBuffer(this); }); };
}
export const bytesOf = async (f: Blob): Promise<Uint8Array> => new Uint8Array(await f.arrayBuffer());
/** Outside a browser: what a picture is made ready with. It knows how big a PNG is, everything on it is one colour, and what's drawn says which part of which picture it is.
    (vi.unstubAllGlobals() takes it away again.) */
export function drawPictures(): void {
  const files = new Map<string, Blob>(), sizes = (b: Uint8Array) => [new DataView(b.buffer, b.byteOffset).getUint32(16), new DataView(b.buffer, b.byteOffset).getUint32(20)];
  class Picture { naturalWidth = 0; naturalHeight = 0; data: Uint8Array = new Uint8Array(); onload?: () => void; set src(at: string) { void bytesOf(files.get(at)!).then((b) => { this.data = b; [this.naturalWidth, this.naturalHeight] = sizes(b); this.onload?.(); }); } }
  class Canvas {
    width = 0; height = 0; private of: Uint8Array = new Uint8Array(); private top = 0;
    getContext = () => ({ fillRect() {}, drawImage: (p: Picture, _x: number, y: number) => { this.of = p.data; this.top = 0 - y; }, getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4).fill(255) }) });
    toBlob(back: (b: Blob) => void, type: string) { const b = new Uint8Array(64); b.set(type === "image/png" ? this.of.subarray(0, 24) : [0xff, 0xd8, 0xff]); const v = new DataView(b.buffer); v.setUint32(16, this.width); v.setUint32(20, this.height); v.setUint32(24, this.top); b.set(this.of.subarray(-32), 28); back(new Blob([b], { type })); }
  }
  class Reader { result: unknown; onload?: () => void; readAsArrayBuffer(f: Blob) { void f.arrayBuffer().then((b) => { this.result = b; this.onload?.(); }); } }
  vi.stubGlobal("window", globalThis); vi.stubGlobal("FileReader", Reader); vi.stubGlobal("Image", Picture); vi.stubGlobal("document", { createElement: () => new Canvas() });
  vi.stubGlobal("URL", class extends URL { static createObjectURL(f: Blob) { const at = `blob:${files.size}`; files.set(at, f); return at; } static revokeObjectURL() {} });
}
