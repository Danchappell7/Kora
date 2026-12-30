/* A picture on its way into an email: small enough, a kind every mail app shows, never lost on the way, and never without words for it. */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CrmError } from "../../data/backend";
import { makeTestCrm } from "../../data/testkit";
import { user } from "../email/testUser";
import { isPicture, PICTURE_MAX, PictureField, preparePicture, type Picture } from "./PictureField";

/* jsdom has no pictures and nothing to draw on: this stands in for both, and remembers what was asked of it. */
interface Fake { w: number; h: number; /** some of it is see-through */ glass?: boolean; broken?: boolean; /** bytes for every pixel */ png: number; jpeg: number }
let pic: Fake, drew: { w: number; h: number; paper: string | null; type: string; quality?: number }[], given: string[], let_go: string[];
const file = (name: string, type: string, size = 1000) => { const f = new File([new Uint8Array(8)], name, { type }); Object.defineProperty(f, "size", { value: size }); return f; };
beforeEach(() => {
  pic = { w: 3000, h: 2000, png: 1.5, jpeg: 0.15 }; drew = []; given = []; let_go = [];
  let n = 0;
  vi.spyOn(URL, "createObjectURL").mockImplementation(() => { const u = `blob:${++n}`; given.push(u); return u; });
  vi.spyOn(URL, "revokeObjectURL").mockImplementation((u) => { let_go.push(u); });
  vi.stubGlobal("Image", class { onload?: () => void; onerror?: () => void; get naturalWidth() { return pic.w; } get naturalHeight() { return pic.h; } set src(_v: string) { queueMicrotask(() => (pic.broken ? this.onerror : this.onload)?.()); } });
  const paper = new WeakMap<HTMLCanvasElement, string>();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    const on = (v: string) => { paper.set(this, v); };
    return { set fillStyle(v: string) { on(v); }, fillRect() {}, drawImage() {}, getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4).fill(pic.glass ? 0 : 255) }) } as never;
  } as never);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (this: HTMLCanvasElement, back, type = "image/png", quality) {
    drew.push({ w: this.width, h: this.height, paper: paper.get(this) ?? null, type, quality });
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
    await expect(preparePicture(file("film.gif", "image/gif", PICTURE_MAX + 1))).rejects.toThrow(/^That GIF is 5(?:\.0)? MB, and 5 MB is the most\./);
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
