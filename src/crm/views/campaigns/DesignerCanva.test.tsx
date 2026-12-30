/* A design made somewhere else, in the designer: chosen, let go on it, or its latest version. It goes where it belongs, what it takes the place of can be had back, and nothing of the sheet's gets into the email. */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_THEME, type Block, type Brand, type CampaignSetup, type Content, type Design, type ImageBlock } from "../../../../supabase/functions/_shared/campaigns/types";
import { installPointerEvent } from "../../../components/phone/testPointer";
import { loadAllChunks } from "../../../lib/lazyLoad";
import { servePictures } from "../../data/demoPictures.testkit";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { user } from "../email/testUser";
import { Designer, type DesignerProps } from "./Designer";
import { HTML_MOST } from "./DesignerHtml";
import { fromOf, withFrom } from "./mailFile";
import { asked, choose, connected, file, PAGE, png, WHOLE, zipped } from "./testCanva";
import { wait } from "./testPage";

// (this pretend browser has no pictures: they go up as they are)
vi.mock("./PictureField", async (real) => ({ ...(await real<typeof import("./PictureField")>()), preparePicture: async (f: File) => ({ blob: f, name: f.name, w: 600, h: 400 }), preparePieces: async (f: File) => [{ blob: f, name: f.name, w: 1200, h: 800 }] }));
const phoneScreen = (on: boolean) => { window.matchMedia = ((q: string) => ({ matches: on && /max-width/.test(q), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => true, onchange: null })) as never; };
beforeAll(loadAllChunks, 60_000); beforeAll(installPointerEvent);
beforeEach(async () => { await servePictures(); localStorage.clear(); phoneScreen(false); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const brand = { id: 1, name: "Northwind Studio", fromName: "Ada", logoUrl: null, theme: DEFAULT_THEME, company: "Northwind Studio Ltd", companyNo: "", registeredOffice: "", postalAddress: "1 Example Street", privacyUrl: null } as unknown as Brand, setup = { fields: [] } as unknown as CampaignSetup;
const ours = (): Design => ({ v: 1, blocks: [{ id: "h", type: "heading", text: "Autumn timetable", size: "l" }, { id: "i", type: "image", url: "https://pictures.example/a.jpg", alt: "The studio", link: "https://acme.example/", width: 60, w: 1200, h: 800 }, { id: "b", type: "button", label: "Book now", url: "https://acme.example/book" }] });
const holding = (design: Design | null, html: string | null = null): Content => ({ subject: "S", preview: "P", design, html });

/** The designer over a page that keeps the email and its steps, as the editor does. */
function open(first: Content, o: Partial<DesignerProps> = {}, before: (t: TestCrm) => void = connected) {
  const steps: string[] = [], past: Content[] = [], held = { now: first }, t = makeTestCrm(); before(t);
  const All = () => {
    const [content, set] = useState(first); held.now = content;
    return <Designer content={content} brand={brand} setup={setup} {...o} onChange={(to, what) => { past.push(held.now); steps.push(what); held.now = to; set(to); }} undo={() => { steps.push("undo"); const p = past.pop(); if (p) set(p); }} redo={() => { steps.push("redo"); }} />;
  };
  render(<All />, { wrapper: t.Wrapper });
  return { t, steps, now: () => held.now, blocks: () => held.now.design!.blocks };
}
const at = (id: string) => document.querySelector<HTMLElement>(`[data-id="${id}"]`)!;
const pick = (id: string) => { fireEvent.pointerDown(at(id), { button: 0, pointerId: 1, pointerType: "mouse", clientX: 5, clientY: 5 }); fireEvent.pointerUp(at(id), { pointerId: 1 }); fireEvent.click(at(id)); };
const press = async (name: string | RegExp) => user.click(await screen.findByRole("button", { name }));
const within_ = async (name: string) => within(await screen.findByRole("dialog", { name }));
const sheet = () => within_("Choose from Canva");
const gone = () => waitFor(() => expect(screen.queryByRole("dialog", { name: "Choose from Canva" })).toBeNull());
const side = () => within(document.querySelector<HTMLElement>(".kcm-d-side")!);
const pictures = (all: Block[]) => all.map((b) => (b.type === "image" ? `${b.canva?.title ?? "a file"} ${b.canva?.page ?? ""}`.trim() : b.type));
const theirs = (html = '<a href="#">Book a place</a>', title = "January news") => withFrom(html, { by: "canva", id: "DAFexample01", page: 1, at: "2026-12-20T09:00:00.000Z", title });
/** Let go of over it, as a browser says it: what's a folder is only known from what it's in. */
const letGo = (el: Element, files: File[], folder?: Record<string, File>) => {
  const entry = (path: string, f?: File) => ({ fullPath: path, isFile: !!f, isDirectory: !f, file: (ok: (x: File) => void) => ok(f!), createReader: () => { const all = Object.entries(folder!).map(([p, x]) => entry(`${path}/${p}`, x)); return { readEntries: (ok: (e: unknown[]) => void) => ok(all.splice(0)) }; } });
  const dataTransfer = { types: ["Files"], files, dropEffect: "", items: folder ? [{ kind: "file", type: "", webkitGetAsEntry: () => entry("/News") }] : files.map((f) => ({ kind: "file", type: f.type, webkitGetAsEntry: () => entry(`/${f.name}`, f) })) };
  return [fireEvent.dragOver(el, { dataTransfer }), fireEvent.drop(el, { dataTransfer })];
};

describe("chosen from Canva", () => {
  it("pages go in as pictures exactly where they were added, as one step, with the keys on the first", async () => {
    const p = open(holding(ours())); await user.click(screen.getAllByRole("button", { name: "Add a block here" })[1]); await user.click((await within_("Add a block")).getByRole("button", { name: "Choose from Canva" }));
    await press(/^Open weekend poster/); await press("Page 2"); await press("Page 3"); await press("Bring in 2 pages"); await gone();
    expect(pictures(p.blocks())).toEqual(["heading", "Open weekend poster 2", "Open weekend poster 3", "a file", "button"]); expect(p.steps).toEqual(["bringing in a design"]); await waitFor(() => expect(at(p.blocks()[1].id)).toHaveFocus());
    // whoever asks "which one is this?" is told, beside it
    expect(side().getByText("“Open weekend poster”, page 2, in Canva")).toBeInTheDocument();
  });
  it("an email takes the place of the blocks: said first, and they can be had back", async () => {
    const p = open(holding(ours())), was = p.now(); await user.click(side().getByRole("button", { name: "Choose from Canva" })); await press(/^January news/);
    expect((await sheet()).getByText("It takes the place of everything in this email. Your blocks are kept, and you can undo it.")).toBeInTheDocument(); expect(asked(p.t)).toEqual([]); expect(p.now()).toBe(was); await press("Bring it in"); await gone();
    expect(p.now()).toMatchObject({ design: null, subject: "S", preview: "P" }); expect(fromOf(p.now().html!)).toMatchObject({ id: "DAFexample01", title: "January news" }); expect(p.steps).toEqual(["bringing in a design"]); expect(await screen.findByText("“January news” is the email now. Your blocks are kept.")).toBeInTheDocument();
    // they see the email, with what's left to do beside it, and the keys are there
    await waitFor(() => expect(screen.getByRole("heading", { name: "January news" })).toHaveFocus()); expect(screen.queryByRole("textbox", { name: "The email’s HTML" })).toBeNull(); await press("Undo"); expect(p.now()).toEqual(was); expect(p.steps[1]).toBe("going back to what it was");
  });
  it("“Use blocks instead” has the blocks again, and the design isn't lost by it either", async () => {
    const p = open(holding(ours())), was = p.now(); await user.click(side().getByRole("button", { name: "Choose from Canva" })); await press(/^January news/); await press("Bring it in"); await gone(); const html = p.now().html;
    await press("Use blocks instead"); expect(p.now()).toEqual(was); await user.click(screen.getAllByRole("button", { name: "Undo" }).pop()!); expect(p.now().html).toBe(html);
  });
  it("nothing's asked where nothing's lost: an empty email just becomes it", async () => {
    const p = open(holding({ v: 1, blocks: [] })); await user.click(within(document.querySelector<HTMLElement>(".kcm-d-start")!).getByRole("button", { name: "Choose from Canva" })); await press(/^January news/); await gone(); expect(p.now().design).toBeNull(); expect(screen.queryByText(/is the email now/)).toBeNull();
  });
  it("over an email that's code, a picture makes it an email of blocks: that's said too", async () => {
    const p = open(holding(null, "<p>Ours</p>")); await press("Choose from Canva"); await press(/^New year offer/); expect((await sheet()).getByText("It comes in as pictures, in an email made of blocks, and takes the place of the email that’s here now. You can undo it.")).toBeInTheDocument(); await press("Bring it in"); await gone();
    expect(p.now().html).toBeNull(); expect(pictures(p.blocks())).toEqual(["New year offer 1"]); expect(await screen.findByText("“New year offer” is the email now, as a picture.")).toBeInTheDocument(); await press("Undo"); expect(p.now()).toMatchObject({ design: null, html: "<p>Ours</p>" });
  });
  it("in an empty place for code it's the blocks from before that it takes the place of: that's said, and Undo has them", async () => {
    for (const [design, words] of [[/^January news/, "“January news” is the email now. Your blocks are kept."], [/^New year offer/, "“New year offer” is the email now, as a picture."]] as const) {
      const p = open(holding(ours())), was = p.now(); await press("Paste HTML instead"); expect(await screen.findByText("Paste your HTML. Your blocks are kept.")).toBeInTheDocument(); await press("Choose from Canva"); await press(design); await gone();
      expect(await screen.findByText(words)).toBeInTheDocument(); expect(screen.queryByText(/^Paste your HTML/)).toBeNull(); await press("Undo"); expect(p.now()).toEqual(was); cleanup();
    }
  });
  it("into a picture that's there: it keeps its place, its width and where it leads, and only pictures can go in", async () => {
    const p = open(holding(ours())); pick("i"); await user.click(side().getByRole("button", { name: "Choose from Canva" })); expect(await screen.findByRole("button", { name: /^January news/ })).toHaveAttribute("aria-disabled", "true"); await press(/^New year offer/); await gone();
    expect(p.blocks().map((b) => b.id)).toEqual(["h", "i", "b"]); expect(p.blocks()[1]).toMatchObject({ link: "https://acme.example/", width: 60, w: 1200, h: 800, canva: { id: "DAFexample02", page: 1, title: "New year offer" } }); expect((p.blocks()[1] as ImageBlock).url).not.toBe("https://pictures.example/a.jpg");
    // taken off, it isn't that design any more
    expect(await side().findByRole("link", { name: /^Edit in Canva/ })).toBeInTheDocument(); await user.click(side().getByRole("button", { name: /^Take off/ })); expect(p.blocks()[1]).toMatchObject({ id: "i", url: "", canva: undefined }); expect(side().queryByRole("link", { name: /^Edit in Canva/ })).toBeNull();
  });
  it("an empty picture offers it too", async () => {
    const p = open(holding({ v: 1, blocks: [{ id: "e", type: "image", url: "", alt: "" }] })); await user.click(within(at("e")).getByRole("button", { name: "Choose from Canva" })); await press(/^New year offer/); await gone(); expect(p.blocks()).toMatchObject([{ id: "e", canva: { title: "New year offer" } }]);
  });
  it("what's typed, undone and let go of in the sheet is the sheet's: the email behind hears nothing", async () => {
    const p = open(holding(ours())), was = p.now(); await user.click(side().getByRole("button", { name: "Choose from Canva" })); const box = await screen.findByRole("searchbox", { name: "Search your designs" });
    for (const o of [{ key: "z", metaKey: true }, { key: "Backspace" }, { key: "Delete" }, { key: "d", metaKey: true }]) fireEvent.keyDown(box, o); fireEvent.paste(box, { clipboardData: { getData: () => "<!doctype html><p>Hi</p>", files: [], types: ["text/plain"] } });
    expect(p.steps).toEqual([]); expect(p.now()).toBe(was); letGo(box, [file("a.png")]); await gone(); expect(p.steps).toEqual(["bringing in a design"]);
  });
});

describe("the latest of it", () => {
  it("has what was filled in here, says what it did, and the one before can be had back", async () => {
    const p = open(holding(null, theirs('<a href="https://acme.example/free">Book your free week</a>'))), was = p.now(); await press("Bring in the latest"); await gone();
    expect(p.steps).toEqual(["bringing in the latest"]); expect(p.now().html).toMatch(/<a href="https:\/\/acme\.example\/free"[^>]*>(?:<[^>]*>)*Book your free week/); expect(Date.parse((fromOf(p.now().html!) as { at: string }).at)).toBeGreaterThan(Date.parse("2026-12-20T09:00:00.000Z"));
    expect(await screen.findByText("The latest “January news” is the email now.")).toBeInTheDocument(); await press("Undo"); expect(p.now()).toEqual(was);
  });
  it("its file let go of on it is the latest too: what was filled in comes along, for the same design only", async () => {
    const page = (id: string) => PAGE.replace("<title>x</title>", `<title>x</title>${id && `<meta name="keywords" content="${id}, BAFexample01">`}`), drop = async (id: string) => letGo(document.querySelector(".kcm-d")!, [await zipped({ ...WHOLE, "email.html": page(id) })]);
    for (const was of [theirs('<a href="https://acme.example/book">Book a place</a>'), withFrom('<a href="https://acme.example/book">Book a place</a>', { by: "file", id: "DAFexample01", title: "Spring news" })]) {
      const p = open(holding(null, was)); await drop("DAFexample01"); expect(await screen.findByText("The latest “Spring news” is the email now.")).toBeInTheDocument(); expect(p.now().html).toContain('<a href="https://acme.example/book">Book a place</a>'); expect(p.now().html).toContain("Spring is here"); expect(p.steps).toEqual(["bringing in the latest"]); await press("Undo"); expect(p.now().html).toBe(was); cleanup();
    }
    for (const id of ["DAFexample02", ""]) { const p = open(holding(null, theirs('<a href="https://acme.example/book">Book a place</a>'))); await drop(id); expect(await screen.findByText("“Spring news” is the email now.")).toBeInTheDocument(); expect(p.now().html).toContain('<a href="#">Book a place</a>'); cleanup(); }
    // (neither says which it is: that's no reason to take them for the same)
    const p = open(holding(null, withFrom('<a href="https://acme.example/book">Book a place</a>', { by: "file", title: "Spring news" }))); await drop(""); expect(await screen.findByText("“Spring news” is the email now.")).toBeInTheDocument(); expect(p.now().html).toContain('<a href="#">Book a place</a>');
  });
  it("a newer file does the same for one that came as a file", async () => {
    const p = open(holding(null, withFrom('<a href="https://acme.example/book">Book a place</a>', { by: "file", title: "Spring news" }))); await press("Bring in a new file"); await screen.findByRole("button", { name: "Choose a file" }); choose(await zipped(WHOLE)); await gone();
    expect(p.steps).toEqual(["putting in a file"]); expect(p.now().html).toContain('<a href="https://acme.example/book">Book a place</a>'); expect(p.now().html).toContain("Spring is here");
  });
  it("when it's the same as what's here it says so, and there's nothing to undo", async () => {
    const words = (name: string) => screen.findByText(`Nothing has changed: “${name}” is the same as what’s here.`);
    const p = open(holding({ v: 1, blocks: [] })); await user.click(within(document.querySelector<HTMLElement>(".kcm-d-start")!).getByRole("button", { name: "Choose from Canva" })); await press(/^Welcome, in two emails/); await press("Page 2"); await gone();
    await press("Bring in the latest"); await gone(); expect(await words("Welcome, in two emails")).toBeInTheDocument(); expect(p.steps).toEqual(["bringing in a design"]); expect(screen.queryByText(/is the email now/)).toBeNull(); cleanup();
    open(holding({ v: 1, blocks: [{ id: "i", type: "image", url: "", alt: "" }] })); await user.click(within(at("i")).getByRole("button", { name: "Choose from Canva" })); await press(/^New year offer/); await gone(); expect(screen.queryByText(/^Nothing has changed/)).toBeNull(); await user.click(await side().findByRole("button", { name: "Bring in the latest" })); await gone(); expect(await words("New year offer")).toBeInTheDocument();
  });
  it("more than an email can hold changes nothing, and says so in the sheet", async () => {
    const p = open(holding(null, withFrom("<p>Hi</p>", { by: "file", title: "News" }))), was = p.now(); await press("Bring in a new file"); await screen.findByRole("button", { name: "Choose a file" }); choose(file("news.html", `<p>${"a".repeat(HTML_MOST - 20)}</p>${" ".repeat(10)}`));
    expect(await (await sheet()).findByRole("alert")).toHaveTextContent(/1,000,000 is the most/); expect(p.now()).toBe(was); expect(p.steps).toEqual([]);
  });
  it("of one picture: the same block, with the words, the link and the width it had", async () => {
    const d = ours(); Object.assign(d.blocks[1], { alt: "Mugs, half price", canva: { id: "DAFexample02", page: 1, at: "2026-12-20T09:00:00.000Z", title: "New year offer" } });
    const p = open(holding(d)); pick("i"); expect(side().getByText(/New year offer/)).toBeInTheDocument(); await user.click(await side().findByRole("button", { name: "Bring in the latest" })); await gone();
    expect(p.blocks()[1]).toMatchObject({ id: "i", alt: "Mugs, half price", link: "https://acme.example/", width: 60, canva: { id: "DAFexample02", title: "New year offer" } }); expect((p.blocks()[1] as ImageBlock).url).toMatch(/^data:image\/png/); expect(p.steps).toEqual(["bringing in the latest"]); expect(screen.queryByText(/^Nothing has changed/)).toBeNull();
    // a new price in it isn't in those words
    expect(await screen.findByText("The latest “New year offer” is in. Check that “What it shows” still fits it.")).toBeInTheDocument();
  });
  it("another design, or another page of it, isn't what the words were about: they go in the same step, it asks for new ones, and Undo has the old ones back", async () => {
    for (const canva of [{ id: "DAFexample09", page: 1, at: "2026-12-20T09:00:00.000Z", title: "Bring a friend" }, { id: "DAFexample02", page: 2, at: "2026-12-20T09:00:00.000Z", title: "New year offer" }, undefined]) {
      const d = ours(); Object.assign(d.blocks[1], { alt: "Ten classes for the price of eight", canva }); const p = open(holding(d)), was = p.now(); pick("i"); await user.click(side().getByRole("button", { name: "Choose from Canva" })); await press(/^New year offer/); await gone();
      expect(p.blocks()[1]).toMatchObject({ id: "i", alt: "", width: 60, canva: { id: "DAFexample02", page: 1 } }); expect(p.steps).toEqual(["bringing in a design"]); expect(side().getByText("Say what it shows. Some people never see the picture.")).toBeInTheDocument(); fireEvent.keyDown(at("i"), { key: "z", metaKey: true }); expect(p.now()).toEqual(was); cleanup();
    }
  });
  it("words written for a picture that isn't there yet are for the one that comes", async () => {
    const p = open(holding({ v: 1, blocks: [{ id: "e", type: "image", url: "", alt: "Ten classes" }] })); await user.click(within(at("e")).getByRole("button", { name: "Choose from Canva" })); await press(/^New year offer/); await gone(); expect(p.blocks()).toMatchObject([{ id: "e", alt: "Ten classes", canva: { title: "New year offer" } }]);  });
});

describe("let go on it", () => {
  const anywhere = [".kcm-d-stage", ".kcm-d-top", ".kcm-d-side"];
  it("Canva's ZIP, anywhere at all, is the email, and the browser never opens it", async () => {
    for (const place of anywhere) {
      const p = open(holding(ours())), was = p.now(); expect(letGo(document.querySelector(place)!, [await zipped(WHOLE)]), place).toEqual([false, false]); await waitFor(() => expect(p.now().html, place).not.toBeNull());
      expect(fromOf(p.now().html!)).toMatchObject({ by: "file", title: "Spring news" }); expect(p.now().html).not.toContain('src="images/'); expect(await screen.findByText("“Spring news” is the email now. Your blocks are kept.")).toBeInTheDocument(); await press("Undo"); expect(p.now()).toEqual(was); cleanup();
    }
  });
  it("the folder it was unpacked to, and the page together with its pictures, are the same email", async () => {
    const loose = [file("email.html", PAGE.replace(/images\//g, ""), "text/html"), file("a.png", png("a"), "image/png"), file("b.png", png("b"), "image/png")], a = open(holding(null, "")); letGo(document.querySelector(".kcm-d")!, loose); await waitFor(() => expect(a.now().html).toContain("Spring is here")); expect(a.now().html!.match(/src="https:\/\/pictures\.kanbo\.example\//g)).toHaveLength(2); cleanup();
    const b = open(holding(ours())); letGo(document.querySelector(".kcm-d-stage")!, [new File([], "News")], { "email.html": file("email.html", PAGE, "text/html"), "images/a.png": file("a.png"), "images/b.png": file("b.png") }); await waitFor(() => expect(b.now().html).toContain("Spring is here")); expect(fromOf(b.now().html!)).toMatchObject({ title: "News" });
  });
  it("one with something wrong says so in the sheet, and the email stays as it was", async () => {
    const p = open(holding(ours())), was = p.now(); letGo(document.querySelector(".kcm-d-stage")!, [await zipped({ "notes.txt": "x" }, "notes.zip")]); expect(await (await sheet()).findByRole("alert")).not.toBeEmptyDOMElement(); await press("Close"); expect(p.now()).toBe(was); expect(p.steps).toEqual([]);
  });
  it("a ZIP of pictures fills an empty picture it's let go on, and the rest go after it", async () => {
    const p = open(holding({ v: 1, blocks: [{ id: "e", type: "image", url: "", alt: "" }, ...ours().blocks.slice(0, 1)] })); letGo(at("e"), [await zipped({ "1.png": png("1"), "2.png": png("2") }, "Poster.zip")]); await waitFor(() => expect(p.blocks()).toHaveLength(3)); expect(p.blocks().map((b) => b.type)).toEqual(["image", "image", "heading"]); expect(p.blocks()[0]).toMatchObject({ id: "e", w: 1200 });
  });
  it("an email that's code takes a whole one. A picture by itself, or anything else, is refused in words", async () => {
    const p = open(holding(null, theirs())), on = document.querySelector(".kcm-d")!; expect(letGo(on, [file("a.png", png("a"), "image/png")])).toEqual([false, false]); expect(await screen.findByText("A picture can’t go into this one by itself. Drop Canva’s ZIP or an HTML file, or use blocks instead.")).toBeInTheDocument();
    letGo(on, [file("prices.pdf", "x", "application/pdf")]); expect(await screen.findByText("That can’t go in an email. Drop Canva’s ZIP, or an HTML file with its pictures.")).toBeInTheDocument(); expect(p.steps).toEqual([]);
    letGo(on, [file("news.html", "<p>From a file</p>", "text/html")]); await waitFor(() => expect(p.now().html).toContain("From a file")); expect(await screen.findByText("“news” is the email now.")).toBeInTheDocument();
  });
  it("only to look at, nothing can be let go on it, and the browser doesn't open it either", async () => {
    for (const c of [holding(ours()), holding(null, theirs())]) { const p = open(c, { readOnly: true }); expect(letGo(document.querySelector(".kcm-d")!, [await zipped(WHOLE)])[1]).toBe(false); await wait(100); expect(p.steps).toEqual([]); expect(screen.queryByRole("dialog")).toBeNull(); expect(screen.queryByRole("button", { name: /Canva/ })).toBeNull(); cleanup(); }
  });
});

describe("the keys", () => {
  const name = () => screen.getByRole("heading", { name: "January news" }), html = () => screen.getByRole("textbox", { name: "The email’s HTML" });
  it("are on the design once it has come in from an empty place for code, which goes with the button that was pressed", async () => {
    open(holding(null, "")); await press("Choose from Canva"); await press(/^January news/); await gone(); await waitFor(() => expect(name()).toHaveFocus());
  });
  it("keep a place when Undo or Redo turns the page from one into the other, and stay where they are when that's still there", async () => {
    function Page() { const [c, set] = useState<Content>(holding(null, theirs())); return <><Designer content={c} brand={brand} setup={setup} onChange={set} /><button onClick={() => set(holding(ours()))}>To blocks</button><button onClick={() => set(holding(null, theirs()))}>To the design</button><button onClick={() => set(holding(null, "<p>Ours</p>"))}>To code</button></>; }
    const t = makeTestCrm(); connected(t); render(<Page />, { wrapper: t.Wrapper }); const go = (to: string) => fireEvent.click(screen.getByRole("button", { name: to }));
    act(() => name().focus()); go("To blocks"); await waitFor(() => expect(document.querySelector(".kcm-d-stage")).toHaveFocus()); go("To the design"); await waitFor(() => expect(name()).toHaveFocus()); go("To code"); await waitFor(() => expect(html()).toHaveFocus()); go("To the design"); await waitFor(() => expect(name()).toHaveFocus());
    const to = screen.getByRole("button", { name: "To blocks" }); act(() => to.focus()); go("To blocks"); await act(async () => {}); expect(to).toHaveFocus();
  });
  it("go on from the Undo of a message, which is gone once it's pressed", async () => {
    open(holding(ours())); letGo(document.querySelector(".kcm-d")!, [await zipped(WHOLE)]); await screen.findByText("“Spring news” is the email now. Your blocks are kept."); await press("Undo"); await waitFor(() => expect(document.querySelector(".kcm-d-stage")).toHaveFocus());
  });
});

describe("one that came in whole", () => {
  it("“Show the code” takes the keys to it, and “Hide the code” back. Another one that's brought in isn't shown as code", async () => {
    const p = open(holding(null, theirs())); await press("Show the code"); expect(screen.getByRole("textbox", { name: "The email’s HTML" })).toHaveFocus(); await press("Hide the code"); await waitFor(() => expect(screen.getByRole("heading", { name: "January news" })).toHaveFocus());
    await press("Show the code"); letGo(document.querySelector(".kcm-d")!, [await zipped(WHOLE)]); await waitFor(() => expect(p.now().html).toContain("Spring is here")); expect(screen.queryByRole("textbox", { name: "The email’s HTML" })).toBeNull(); expect(screen.getByRole("heading", { name: "Spring news" })).toBeInTheDocument();
  });
  it("what's filled in beside it is a step that can be taken back, by the keys as well", async () => {
    const p = open(holding(null, theirs())), box = screen.getByRole("textbox", { name: "Where “Book a place” goes" }); act(() => box.focus()); fireEvent.change(box, { target: { value: "acme.example/book" } }); fireEvent.keyDown(box, { key: "Enter" }); expect(p.steps).toEqual(["filling in a link"]); expect(p.now().html).toContain('href="https://acme.example/book"');
    fireEvent.keyDown(document.activeElement!, { key: "z", metaKey: true }); expect(p.now().html).toContain('href="#"'); await waitFor(() => expect(screen.getByRole("textbox", { name: "Where “Book a place” goes" })).toHaveValue(""));
  });
  it("on a phone the way to Canva is there too, and so is what's to finish", async () => {
    phoneScreen(true); const a = open(holding({ v: 1, blocks: [] })); await press("Choose from Canva"); await press(/^January news/); await gone(); expect(a.now().html).not.toBeNull(); expect(await screen.findByRole("button", { name: /^To finish \(\d+\)$/ })).toBeInTheDocument();
  });
});
