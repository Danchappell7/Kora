/* A design let go of on a campaign: anywhere under its top bar will do, and a frame round all of that says so. */
import "@testing-library/jest-dom/vitest";
import { cleanup, createEvent, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { installPointerEvent } from "../../../components/phone/testPointer";
import { loadAllChunks } from "../../../lib/lazyLoad";
import { servePictures } from "../../data/demoPictures.testkit";
import { file, png, WHOLE, zipped } from "./testCanva";
import { openPage, wait } from "./testPage";

// (this pretend browser has no pictures: they go up as they are)
vi.mock("./PictureField", async (real) => ({ ...(await real<typeof import("./PictureField")>()), preparePicture: async (f: File) => ({ blob: f, name: f.name, w: 600, h: 400 }), preparePieces: async (f: File) => [{ blob: f, name: f.name, w: 1200, h: 800 }] }));
const phoneScreen = (on: boolean) => { window.matchMedia = ((q: string) => ({ matches: on && /max-width/.test(q), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => true, onchange: null })) as never; };
beforeAll(loadAllChunks, 60_000); beforeAll(installPointerEvent);
beforeEach(async () => { await servePictures(); localStorage.clear(); sessionStorage.clear(); phoneScreen(false); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); window.history.replaceState({}, "", "/"); });

const dt = (files: File[]) => ({ dataTransfer: { types: ["Files"], files, dropEffect: "", items: files.map((f) => ({ kind: "file", type: f.type, webkitGetAsEntry: () => ({ fullPath: `/${f.name}`, isFile: true, isDirectory: false, file: (ok: (x: File) => void) => ok(f) }) })) } });
const here = (css: string) => document.querySelector<HTMLElement>(css)!, framed = () => here(".kcm-ed").hasAttribute("data-over");
/** The campaign's email as it's saved. */
const open = async (html: string | null, path = "/campaigns/8") => { const p = openPage(path, {}, (st) => { if (html !== null) Object.assign(st.campaigns.get(8)!.c, { design: null, html }); }); await waitFor(() => expect(here(".kcm-ed")).not.toBeNull()); return p; };
const arrives = (p: Awaited<ReturnType<typeof open>>) => waitFor(() => expect(p.one(8).c.html).toContain("Spring is here"), { timeout: 4_000 });

describe("Canva's ZIP, let go of", () => {
  it("on the checklist beside a whole email, or beside blocks, or on what's said over them, is the email", async () => {
    for (const [html, place] of [["<p>Come in</p>", ".kcm-ed-side"], [null, ".kcm-d-side"], [null, ".kcm-notes"], ["<p>Come in</p>", ".kcm-d-look"]] as const) {
      const p = await open(html); await waitFor(() => expect(here(place), place).not.toBeNull()); const d = dt([await zipped(WHOLE)]); expect(framed()).toBe(false); expect(fireEvent.dragOver(here(place), d), place).toBe(false); expect(framed(), place).toBe(true); expect(fireEvent.drop(here(place), d), place).toBe(false); expect(framed()).toBe(false); await arrives(p); cleanup();
    }
  }, 20_000);
  it("the frame is one round all of it, and goes when the file does", async () => {
    await open("<p>Come in</p>"); const d = dt([await zipped(WHOLE)]); fireEvent.dragOver(here(".kcm-d"), d); expect(document.querySelectorAll("[data-over]")).toHaveLength(1);
    const leave = (from: Element, to: Element | null) => { const e = createEvent.dragLeave(from, d); Object.defineProperty(e, "relatedTarget", { value: to }); fireEvent(from, e); };
    leave(here(".kcm-d"), here(".kcm-ed-side")); expect(framed()).toBe(true); leave(here(".kcm-ed-side"), document.body); expect(framed()).toBe(false);
  });
  it("on a picture's own place in the panel leaves no frame behind", async () => {
    await open(null); await waitFor(() => expect(here("[data-item] [data-id]")).not.toBeNull()); const picture = [...document.querySelectorAll<HTMLElement>("[data-type=image] [data-id]")][0]; fireEvent.pointerDown(picture, { button: 0, pointerId: 1, pointerType: "mouse", clientX: 5, clientY: 5 }); await waitFor(() => expect(here(".kcm-d-frame")).not.toBeNull());
    const d = dt([await zipped(WHOLE)]); fireEvent.dragOver(here(".kcm-d-side"), d); expect(framed()).toBe(true); fireEvent.drop(here(".kcm-d-frame"), d); expect(framed()).toBe(false); await wait(50);
  });
  it("on the list that's a page of its own in a narrow window, it opens the email and comes in there", async () => {
    phoneScreen(true); const p = await open(null), d = dt([await zipped(WHOLE)]); expect(here(".kcm-d")).toBeNull(); expect(fireEvent.dragOver(here(".kcm-ed-list"), d)).toBe(false); expect(framed()).toBe(true); expect(fireEvent.drop(here(".kcm-ed-list"), d)).toBe(false); await waitFor(() => expect(window.location.pathname).toBe("/crm/campaigns/8/design")); await arrives(p);
  });
});

it("a picture by itself has no place beside the email, and the browser doesn't open it over the page", async () => {
  const p = await open("<p>Come in</p>"), d = dt([file("a.png", png("a"), "image/png")]); expect(fireEvent.dragOver(here(".kcm-ed-side"), d)).toBe(false); expect(framed()).toBe(false); expect(fireEvent.drop(here(".kcm-ed-side"), d)).toBe(false);
  expect(await screen.findByText(/^A picture can’t go into this one by itself\./)).toBeInTheDocument(); expect(p.one(8).c.html).toBe("<p>Come in</p>");
});
