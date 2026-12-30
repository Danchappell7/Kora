/* A picture on its way into an email: small enough, a kind every mail app shows, never lost on the way, and never without words for it. */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CrmError } from "../../data/backend";
import { makeTestCrm } from "../../data/testkit";
import { user } from "../email/testUser";
import { cutsOf, isPicture, PICTURE_MAX, PictureField, preparePicture, preparePieces, useUploads, type Picture } from "./PictureField";

/* jsdom has no pictures and nothing to draw on: this stands in for both, and remembers what was asked of it. */
interface Fake { w: number; h: number; /** some of it is see-through */ glass?: boolean; broken?: boolean; /** bytes for every pixel */ png: number; jpeg: number; /** how much each dot differs from the next in a row, once it's as big as it's sent */ busy?(y: number): number }
let pic: Fake, drew: { w: number; h: number; /** where it starts in the whole of it */ top: number; paper: string | null; type: string; quality?: number }[], given: string[], let_go: string[];
const file = (name: string, type: string, size = 1000) => { const f = new File([new Uint8Array(8)], name, { type }); Object.defineProperty(f, "size", { value: size }); return f; };
beforeEach(() => {
  pic = { w: 3000, h: 2000, png: 1.5, jpeg: 0.15 }; drew = []; given = []; let_go = [];
  let n = 0;
  vi.spyOn(URL, "createObjectURL").mockImplementation(() => { const u = `blob:${++n}`; given.push(u); return u; });
  vi.spyOn(URL, "revokeObjectURL").mockImplementation((u) => { let_go.push(u); });
  vi.stubGlobal("Image", class { onload?: () => void; onerror?: () => void; get naturalWidth() { return pic.w; } get naturalHeight() { return pic.h; } set src(_v: string) { queueMicrotask(() => (pic.broken ? this.onerror : this.onload)?.()); } });
  const paper = new WeakMap<HTMLCanvasElement, string>(), top = new WeakMap<HTMLCanvasElement, number>();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    const on = (v: string) => { paper.set(this, v); }, from = (y: number) => { top.set(this, 0 - y); }, at = () => top.get(this) ?? 0;
    return { set fillStyle(v: string) { on(v); }, fillRect() {}, drawImage: (_i: unknown, _x: number, y: number) => from(y), getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4).fill(pic.glass ? 0 : 255).map((v, i) => v - (i % 8 < 3 ? pic.busy?.(at() + Math.floor(i / 4 / w)) ?? 0 : 0)) }) } as never;
  } as never);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (this: HTMLCanvasElement, back, type = "image/png", quality) {
    drew.push({ w: this.width, h: this.height, top: top.get(this) ?? 0, paper: paper.get(this) ?? null, type, quality });
    const b = new Blob(["x"], { type }); Object.defineProperty(b, "size", { value: Math.round(this.width * this.height * (type === "image/png" ? pic.png : pic.jpeg * (quality ?? 1))) });
    back(b);
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("before it goes up", () => {
  it("is never wider than 1,200 px, and never made bigger than it was", async () => {
    expect(await preparePicture(file("Big studio.jpg", "image/jpeg", 9e6))).toMatchObject({ w: 1200, h: 800, name: "Big studio.jpg" });
    pic = { ...pic, w: 300, h: 200 };
    expect(await preparePicture(file("small.jpg", "image/jpeg"))).toMatchObject({ w: 300, h: 200 });
    pic = { ...pic, w: 1000, h: 9000 };
    expect(await preparePicture(file("tall.jpg", "image/jpeg"))).toMatchObject({ w: 1000, h: 9000 });
    expect(await preparePicture(file("logo.jpg", "image/jpeg"), 640)).toMatchObject({ w: 640, h: 5760 });
  });
  it("is always a PNG or a JPEG: some mail apps show nothing else", async () => {
    for (const [name, type] of [["a.webp", "image/webp"], ["b.avif", "image/avif"], ["c.heic", "image/heic"], ["d.bmp", "image/bmp"], ["e.png", "image/png"], ["f.jpg", "image/jpeg"]]) {
      const r = await preparePicture(file(name, type));
      expect(r.blob.type).toMatch(/^image\/(?:png|jpeg)$/);
      expect(r.name).toMatch(r.blob.type === "image/png" ? /^[a-f]\.png$/ : /^[a-f]\.jpg$/);
    }
  });
  it("keeps what's see-through (a logo), and puts anything else on white, not on black", async () => {
    pic = { ...pic, glass: true };
    expect((await preparePicture(file("logo.webp", "image/webp"))).blob.type).toBe("image/png");
    expect(drew.map((d) => d.type)).toEqual(["image/png"]);
    pic = { ...pic, glass: false }; drew = [];
    expect((await preparePicture(file("photo.webp", "image/webp"))).blob.type).toBe("image/jpeg");
    expect(new Set(drew.map((d) => d.paper))).toEqual(new Set(["#ffffff"]));
  });
  it("a drawing stays a PNG when that's as light: it's sharper", async () => {
    pic = { ...pic, png: 0.05 };
    expect((await preparePicture(file("chart.png", "image/png"))).blob.type).toBe("image/png");
  });
  it("never goes over 5 MB: it's made smaller until it fits, or refused in words", async () => {
    pic = { w: 1200, h: 4000, glass: true, png: 3, jpeg: 1 };
    const r = await preparePicture(file("huge.png", "image/png"));
    expect(r.blob.size).toBeLessThanOrEqual(PICTURE_MAX);
    expect(r.w).toBeLessThan(1200); expect(r.w / r.h).toBeCloseTo(0.3, 2);
    pic = { ...pic, png: 400 };
    await expect(preparePicture(file("never.png", "image/png"))).rejects.toThrow("stays over 5 MB");
  });
  it("a GIF goes as it is, or it would stop moving; one that's too heavy is refused", async () => {
    pic = { ...pic, w: 2000, h: 1000 };
    const gif = file("wave.gif", "image/gif", 4e6), r = await preparePicture(gif);
    expect(r).toMatchObject({ name: "wave.gif", w: 2000, h: 1000 }); expect(r.blob).toBe(gif); expect(drew).toEqual([]);
    await expect(preparePicture(file("film.gif", "image/gif", PICTURE_MAX + 1))).rejects.toThrow("That GIF is over 5 MB. Make it shorter or smaller, then add it again.");
  });
  it("says what's wrong with what can't be used", async () => {
    await expect(preparePicture(file("logo.svg", "image/svg+xml"))).rejects.toThrow("Mail apps don’t show SVG pictures. Save it as a PNG and add that.");
    await expect(preparePicture(file("notes.pdf", "application/pdf"))).rejects.toThrow("“notes.pdf” isn’t a picture.");
    await expect(preparePicture(file("none.png", "image/png", 0))).rejects.toThrow("That file is empty.");
    pic.broken = true;
    await expect(preparePicture(file("bad.png", "image/png"))).rejects.toThrow("Kanbo couldn’t open that picture.");
    await expect(preparePicture(file("photo.heic", "image/heic"))).rejects.toThrow("This browser can’t open HEIC photos. Save it as a JPG and add that.");
    expect(isPicture(file("photo.heic", ""))).toBe(true); expect(isPicture(file("a.pdf", "application/pdf"))).toBe(false);
  });
});

describe("one that's too tall for Outlook on Windows, which shows 1,728 px and no more", () => {
  /** lines of words 40 px high, 20 px apart */
  const lines = (y: number) => y % 60 >= 20, sizes = (h: number, cuts: number[]) => [...cuts, h].map((y, i) => y - (cuts[i - 1] ?? 0));
  it("is cut where a row is all one colour, looking up from 1,700, so no line of words is cut through", () => {
    // a line of words from 1,640 to 1,720: the cut is above it
    expect(cutsOf(3000, (y) => (y >= 1640 && y < 1720 ? 500 : 0))).toEqual([1632]);
    for (const h of [1701, 2500, 5000, 17_000]) for (const y of cutsOf(h, (y) => (lines(y) ? 900 : 0))) expect(lines(y), `${y} of ${h}`).toBe(false);
    // even where that's a single row, and an odd one
    expect(cutsOf(3000, (y) => (y === 1555 ? 0 : 500))).toEqual([1555]);
  });
  it("is cut where it's calmest when no row is one colour (a photo behind the words), and not far up for next to nothing", () => {
    expect(cutsOf(2800, (y) => (y > 1200 && y < 1216 ? 90 : 5000))).toEqual([1208]);
    expect(cutsOf(3000, (y) => 5000 + (y % 7) * 20)).toEqual([1696]);
  });
  it("isn't cut when it needn't be, and never leaves a sliver at the end", () => {
    const never = vi.fn(() => 0);
    expect(cutsOf(1700, never)).toEqual([]); expect(never).not.toHaveBeenCalled();
    for (let h = 1701; h < 9000; h += 13) for (const stir of [() => 0, () => 7, (y: number) => (lines(y) ? 900 : 0), (y: number) => (y * 7919) % 1013]) {
      const all = sizes(h, cutsOf(h, stir));
      expect(Math.max(...all), String(h)).toBeLessThanOrEqual(1700); expect(Math.min(...all), String(h)).toBeGreaterThanOrEqual(200); expect(all.reduce((a, b) => a + b)).toBe(h);
    }
  });
  it("goes up in pieces that follow each other, once it's as wide as it will be, and is the same width and all there", async () => {
    pic = { ...pic, w: 3000, h: 10_000, busy: (y) => (lines(y) ? 215 : 0) };
    const all = await preparePieces(file("Winter.jpg", "image/jpeg", 9e6));
    expect(all.map((p) => [p.name, p.w])).toEqual([["Winter-1.jpg", 1200], ["Winter-2.jpg", 1200], ["Winter-3.jpg", 1200]]); expect(all.reduce((n, p) => n + p.h, 0)).toBe(4000);
    let at = 0;
    for (const p of all) { expect(p.h).toBeLessThanOrEqual(1700); expect(lines(at), `cut at ${at}`).toBe(false); expect(drew.find((d) => d.top === at)).toMatchObject({ w: 1200, h: p.h, paper: "#ffffff" }); at += p.h; }
  });
  it("takes a soft blend for one colour, and what a JPEG leaves around things: it isn't cut higher up for that", async () => {
    pic = { ...pic, w: 1200, h: 3000, busy: (y) => (y > 1600 ? 6 : 1) };
    expect((await preparePieces(file("Sky.jpg", "image/jpeg"))).map((p) => p.h)).toEqual([1696, 1304]);
  });
  it("one that isn't tall is the same as ever, and a GIF is never cut: it would stop moving", async () => {
    const f = file("a.jpg", "image/jpeg"); pic = { ...pic, w: 1200, h: 1700 };
    const all = await preparePieces(f), { blob: _b, ...one } = await preparePicture(f); expect(all).toHaveLength(1); expect(all[0]).toMatchObject(one);
    pic = { ...pic, w: 600, h: 5000 }; const gif = file("wave.gif", "image/gif");
    expect((await preparePieces(gif)).map((p) => [p.blob === gif, p.name, p.h])).toEqual([[true, "wave.gif", 5000]]);
  });
  it("is made smaller as a whole when a piece is over 5 MB, so the pieces still belong together", async () => {
    pic = { w: 1200, h: 3000, glass: true, png: 3, jpeg: 1 };
    const all = await preparePieces(file("huge.png", "image/png"));
    expect(new Set(all.map((p) => p.w)).size).toBe(1); expect(all[0].w).toBeLessThan(1200); expect(all.reduce((n, p) => n + p.h, 0)).toBe(Math.round((3000 * all[0].w) / 1200));
    for (const p of all) expect(p.blob.size).toBeLessThanOrEqual(PICTURE_MAX);
  });
});

describe("a whole design, with words in it", () => {
  it("may weigh three times as much, and is never pressed so hard that its words go fuzzy", async () => {
    const f = file("Poster.jpg", "image/jpeg"), quality = async (jpeg: number, fine: boolean) => { pic = { w: 1200, h: 1000, png: 9, jpeg }; drew = []; await preparePicture(f, undefined, fine); return drew[drew.length - 1].quality; };
    expect(await quality(0.4, false)).toBe(0.62); expect(await quality(0.4, true)).toBe(0.86);
    expect(await quality(2, false)).toBe(0.62); expect(await quality(2, true)).toBe(0.78);
  });
  it("stays a PNG while that isn't too heavy: words are sharper in one", async () => {
    pic = { w: 1200, h: 1000, png: 0.4, jpeg: 0.1 }; const f = file("Poster.png", "image/png"), type = async (fine: boolean) => (await preparePicture(f, undefined, fine)).blob.type;
    expect([await type(false), await type(true)]).toEqual(["image/jpeg", "image/png"]);
    pic.png = 0.6; expect(await type(true)).toBe("image/jpeg");
  });
});

describe("the field", () => {
  const open = (url: string | null = null, alt = "") => {
    const t = makeTestCrm(), up = vi.spyOn(t.backend, "mktUploadPicture").mockResolvedValue("https://pictures.example/a.jpg"), onPicture = vi.fn<(p: Picture | null) => void>(), onAlt = vi.fn();
    const r = render(<PictureField label="The picture" url={url} alt={alt} onAlt={onAlt} onPicture={onPicture} />, { wrapper: t.Wrapper });
    return { ...r, up, onPicture, onAlt, choose: (f: File) => fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [f] } }) };
  };
  it("sends the small one, shows this computer's copy meanwhile, and hands back where it is and its size", async () => {
    const p = open(); let there: (u: string) => void = () => {};
    p.up.mockImplementation(() => new Promise((ok) => { there = ok; }));
    p.choose(file("Studio.jpg", "image/jpeg", 9e6));
    const says = () => document.querySelector(".kcm-d-up")!;
    expect(says()).toHaveTextContent("Getting it ready…"); expect(says()).toHaveAttribute("role", "status");
    await waitFor(() => expect(says()).toHaveTextContent("Uploading…"));
    expect(document.querySelector<HTMLImageElement>(".kcm-d-frame img")!.src).toMatch(/^blob:/);
    const [blob, name] = p.up.mock.calls[0];
    expect((blob as Blob).type).toBe("image/jpeg"); expect(name).toBe("Studio.jpg");
    await act(async () => there("https://pictures.example/a.jpg"));
    expect(p.onPicture.mock.calls).toEqual([[{ url: "https://pictures.example/a.jpg", w: 1200, h: 800 }]]);
    // nothing kept in memory after it
    expect([...given].sort()).toEqual([...let_go].sort());
  });
  it("one that doesn't arrive can be tried again, and is the same picture", async () => {
    const p = open();
    p.up.mockRejectedValueOnce(new TypeError("Failed to fetch")).mockRejectedValueOnce(new CrmError("NOT_READY", "Pictures can’t be added just now. Try again in a minute."));
    p.choose(file("a.jpg", "image/jpeg"));
    expect(await screen.findByRole("alert")).toHaveTextContent("It didn’t arrive. Check you’re online and try again.");
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Pictures can’t be added just now."));
    expect(p.onPicture).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(p.onPicture).toHaveBeenCalledTimes(1));
    expect(p.up.mock.calls.map((c) => c[1])).toEqual(["a.jpg", "a.jpg", "a.jpg"]);
    expect(screen.queryByRole("alert")).toBeNull();
  });
  it("one that can't be used goes nowhere, and another can be chosen (trying again wouldn't help)", async () => {
    const p = open("https://pictures.example/old.jpg", "The studio");
    p.choose(file("logo.svg", "image/svg+xml"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Mail apps don’t show SVG pictures.");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull(); expect(p.up).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Choose another" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Leave it" }));
    // the old one is still there
    expect(document.querySelector<HTMLImageElement>(".kcm-d-frame img")!.src).toBe("https://pictures.example/old.jpg"); expect(p.onPicture).not.toHaveBeenCalled();
  });
  it("the last one chosen wins, however slowly the first arrives", async () => {
    const p = open(), on: ((u: string) => void)[] = [];
    p.up.mockImplementation(() => new Promise((ok) => { on.push(ok); }));
    p.choose(file("one.jpg", "image/jpeg")); await waitFor(() => expect(on).toHaveLength(1));
    fireEvent.drop(screen.getByRole("group", { name: "The picture" }), { dataTransfer: { types: ["Files"], files: [file("two.jpg", "image/jpeg")] } }); await waitFor(() => expect(on).toHaveLength(2));
    await act(async () => on[1]("https://pictures.example/two.jpg")); await act(async () => on[0]("https://pictures.example/one.jpg"));
    expect(p.onPicture.mock.calls.map(([x]) => x!.url)).toEqual(["https://pictures.example/two.jpg"]);
  });
  it("gone before it arrives: nothing lands, and nothing's kept", async () => {
    const p = open(); let there: (u: string) => void = () => {};
    p.up.mockImplementation(() => new Promise((ok) => { there = ok; }));
    p.choose(file("a.jpg", "image/jpeg")); await waitFor(() => expect(p.up).toHaveBeenCalled());
    p.unmount(); await act(async () => there("https://pictures.example/a.jpg"));
    expect(p.onPicture).not.toHaveBeenCalled(); expect([...given].sort()).toEqual([...let_go].sort());
  });
  /** the designer's way: it looks after the uploads itself, and has room for all the pieces */
  const roomy = (fine?: boolean) => {
    const t = makeTestCrm(), up = vi.spyOn(t.backend, "mktUploadPicture").mockImplementation(async (_b, name) => `https://pictures.example/${name}`), done = vi.fn<(key: string, p: Picture) => void>();
    const Designer = () => { const u = useUploads(done); return <PictureField label="The picture" url={null} onPicture={() => {}} uploads={{ up: u.all.a, start: (f) => u.start("a", f, undefined, fine), again: () => void u.again("a"), drop: () => u.drop("a") }} />; };
    render(<Designer />, { wrapper: t.Wrapper });
    return { up, done, names: () => up.mock.calls.map((c) => c[1]), choose: (f: File) => fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [f] } }) };
  };
  it("a tall one arrives as one picture, with the rest of it in order", async () => {
    pic = { ...pic, w: 1200, h: 4000 }; const p = roomy();
    p.choose(file("Tall.jpg", "image/jpeg")); await waitFor(() => expect(p.done).toHaveBeenCalled());
    expect(p.done.mock.calls).toEqual([["a", { url: "https://pictures.example/Tall-1.jpg", w: 1200, h: 1696, more: [{ url: "https://pictures.example/Tall-2.jpg", w: 1200, h: 1696 }, { url: "https://pictures.example/Tall-3.jpg", w: 1200, h: 608 }] }]]);
  });
  it("never half of it: while a piece is missing there's no picture, and trying again sends only what's missing", async () => {
    pic = { ...pic, w: 1200, h: 4000 }; const p = roomy(); let down = true;
    p.up.mockImplementation(async (_b, name) => { if (down && name === "Tall-2.jpg") throw new TypeError("Failed to fetch"); return `https://pictures.example/${name}`; });
    p.choose(file("Tall.jpg", "image/jpeg"));
    expect(await screen.findByRole("alert")).toHaveTextContent("It didn’t arrive. Check you’re online and try again.");
    expect(p.done).not.toHaveBeenCalled(); expect(p.names()).toEqual(["Tall-1.jpg", "Tall-2.jpg", "Tall-3.jpg"]); drew = [];
    down = false; await user.click(screen.getByRole("button", { name: "Try again" })); await waitFor(() => expect(p.done).toHaveBeenCalledTimes(1));
    expect(p.names().slice(3)).toEqual(["Tall-2.jpg"]); expect(drew).toEqual([]); expect(p.done.mock.calls[0][1].more!.map((m) => m.url)).toEqual(["https://pictures.example/Tall-2.jpg", "https://pictures.example/Tall-3.jpg"]);
  });
  it("a whole design is kept as sharp as was asked for", async () => {
    pic = { w: 1200, h: 1000, png: 9, jpeg: 0.4 }; const p = roomy(true);
    p.choose(file("Poster.jpg", "image/jpeg")); await waitFor(() => expect(p.done).toHaveBeenCalled()); expect(drew.map((d) => d.quality)).toEqual([0.86]);
  });
  it("a very tall one doesn't go up all at once, and stops when the line's gone", async () => {
    pic = { ...pic, w: 1200, h: 16_000 }; const p = roomy();
    p.up.mockRejectedValue(new TypeError("Failed to fetch")); p.choose(file("Tall.jpg", "image/jpeg"));
    await screen.findByRole("alert"); expect(p.names()).toHaveLength(4);
  });
  it("where there's room for one address, as for a logo, it stays in one piece", async () => {
    pic = { ...pic, w: 600, h: 3000 }; const p = open();
    p.choose(file("logo.jpg", "image/jpeg")); await waitFor(() => expect(p.onPicture).toHaveBeenCalled());
    expect(p.onPicture.mock.calls).toEqual([[{ url: "https://pictures.example/a.jpg", w: 600, h: 3000 }]]);
  });
  it("has room for another place to choose from, right after its own button", () => {
    const t = makeTestCrm(), Field = ({ url }: { url: string | null }) => <PictureField label="The picture" url={url} onPicture={() => {}} beside={<button type="button">Choose from elsewhere</button>} />;
    const { rerender } = render(<Field url={null} />, { wrapper: t.Wrapper }), says = () => screen.getAllByRole("button").map((b) => b.textContent);
    expect(says()).toEqual(["Choose a picture", "Choose from elsewhere"]);
    rerender(<Field url="https://pictures.example/a.jpg" />); expect(says()).toEqual(["Change", "Choose from elsewhere", "Take off"]);
  });
  it("asks what it shows in the same place, and says why until somebody has", async () => {
    const { rerender, onAlt } = open("https://pictures.example/a.jpg");
    const words = screen.getByRole("textbox", { name: "What it shows" });
    expect(words).toHaveAccessibleDescription("Say what it shows. Some people never see the picture.");
    fireEvent.change(words, { target: { value: "The big studio" } });
    expect(onAlt).toHaveBeenCalledWith("The big studio");
    rerender(<PictureField label="The picture" url="https://pictures.example/a.jpg" alt="The big studio" onAlt={onAlt} onPicture={() => {}} />);
    expect(words).toHaveAccessibleDescription("Read out to people who can’t see it, and shown until it loads.");
  });
});
