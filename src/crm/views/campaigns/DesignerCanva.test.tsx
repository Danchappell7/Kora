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
import { fromOf, sameCode, withFrom } from "./mailFile";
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
  const steps: string[] = [], past: Content[] = [], held = { now: first, off: (_: boolean) => {} }, t = makeTestCrm(); before(t);
  const All = () => {
    const [content, set] = useState(first), [off, setOff] = useState(false); held.now = content; held.off = setOff;
    return off ? null : <Designer content={content} brand={brand} setup={setup} {...o} onChange={(to, what) => { past.push(held.now); steps.push(what); held.now = to; set(to); }} undo={() => { steps.push("undo"); const p = past.pop(); if (p) set(p); }} redo={() => { steps.push("redo"); }} />;
  };
  render(<All />, { wrapper: t.Wrapper });
  return { t, steps, now: () => held.now, blocks: () => held.now.design!.blocks, /** out of the campaign, or back */ leave: (off = true) => act(() => held.off(off)) };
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
  const LONGER = `${PAGE}<p>In the shop</p><p>Four mugs</p><a href="https://acme.example/shop">Shop</a>`;
  const page = (words = "Spring is here", id = "DAFexample01") => zipped({ ...WHOLE, "email.html": LONGER.replace("<title>x</title>", `<title>x</title>${id && `<meta name="keywords" content="${id}, BAFexample01">`}`).replace("Spring is here", words) }), on = async (f: File) => letGo(document.querySelector(".kcm-d")!, [f]), use = () => screen.queryByRole("button", { name: "Use acme.example/book again" }), box = () => screen.findByRole("textbox", { name: "Where “Book a place” goes" });
  /** The page as it came in, with the first button's address filled in. */
  const filled = async () => { const p = open(holding({ v: 1, blocks: [] })); await on(await page()); await waitFor(() => expect(p.now().html).toContain("Spring is here")); const html = p.now().html!.replace('<a href="#">', '<a href="https://acme.example/book">'); cleanup(); return html; };
  it("has what was said of its pictures, asks again where its buttons go, says what it did, and the one before can be had back", async () => {
    const first = open(holding({ v: 1, blocks: [] })); await user.click(within(document.querySelector<HTMLElement>(".kcm-d-start")!).getByRole("button", { name: "Choose from Canva" })); await press(/^January news/); await gone();
    const older = first.now().html!.replace(/^<!--.*?-->\s*/, "").replace("A gentler January", "A quiet January").replace(/href="#"/g, 'href="https://acme.example/free"').replace(/<img (?=[^>]*width="176")/, '<img alt="Northwind Studio" '); expect(older).toContain("A quiet January"); expect(older).toContain('alt="Northwind Studio"'); cleanup();
    const p = open(holding(null, theirs(older))), was = p.now(); await press("Bring in the latest"); await gone(); expect(p.now().html).toContain("A gentler January");
    expect(p.steps).toEqual(["bringing in the latest"]); expect(p.now().html).toMatch(/<a href="#"[^>]*>(?:<[^>]*>)*Book your free week/); expect(p.now().html).toContain('alt="Northwind Studio"'); expect(await screen.findByRole("button", { name: "Use acme.example/free again" })).toBeInTheDocument(); expect(Date.parse((fromOf(p.now().html!) as { at: string }).at)).toBeGreaterThan(Date.parse("2026-12-20T09:00:00.000Z"));
    expect(await screen.findByText("The latest “January news” is the email now.")).toBeInTheDocument(); await press("Undo"); expect(p.now()).toEqual(was);
  });
  it("its file let go of on it is the latest too, for the same design only. When it's the same file nothing at all changes, else the old address is ready", async () => {
    const mine = await filled();
    for (const was of [theirs(mine), withFrom(mine, { by: "file", id: "DAFexample01", title: "Spring news" })]) {
      const q = open(holding(null, was)); await on(await page()); expect(await screen.findByText("Nothing has changed: “Spring news” is the same as what’s here.")).toBeInTheDocument(); expect(q.now().html).toBe(was); expect(q.steps).toEqual([]); cleanup();
      const p = open(holding(null, was)); await on(await page("Summer is here")); expect(await screen.findByText("The latest “Spring news” is the email now.")).toBeInTheDocument(); expect(p.now().html).toContain('<a href="#">Book a place</a>'); expect(await box()).toHaveValue(""); expect(use()).toBeInTheDocument(); expect(p.steps).toEqual(["bringing in the latest"]); await press("Undo"); expect(p.now().html).toBe(was); cleanup();
    }
    for (const id of ["DAFexample02", ""]) { const p = open(holding(null, theirs(mine))); await on(await page("Summer is here", id)); expect(await screen.findByText("“Spring news” is the email now.")).toBeInTheDocument(); expect(p.now().html).toContain('<a href="#">Book a place</a>'); expect(await box()).toHaveValue(""); expect(use()).toBeNull(); cleanup(); }
    // (neither says which it is: that's no reason to take them for the same)
    const p = open(holding(null, withFrom(mine, { by: "file", title: "Spring news" }))); await on(await page("Summer is here", "")); expect(await screen.findByText("“Spring news” is the email now.")).toBeInTheDocument(); expect(p.now().html).toContain('<a href="#">Book a place</a>'); expect(use()).toBeNull();
  });
  it("a newer file does the same for one that came as a file", async () => {
    const was = withFrom(await filled(), { by: "file", title: "Spring news" }), p = open(holding(null, was)), bringIn = async (f: File) => { await press("Bring in a new file"); await screen.findByRole("button", { name: "Choose a file" }); choose(f); await gone(); };
    await bringIn(await page()); expect(await screen.findByText(/^Nothing has changed/)).toBeInTheDocument(); expect(p.now().html).toBe(was); await bringIn(await page("Summer is here")); expect(p.steps).toEqual(["putting in a file"]); expect(p.now().html).toContain('<a href="#">Book a place</a>'); expect(await screen.findByRole("button", { name: "Use acme.example/book again" })).toBeInTheDocument();
  });
  it("the same design with another date in Canva: that's all that's new, and it isn't said to have changed again", async () => {
    const p = open(holding({ v: 1, blocks: [] })); await user.click(within(document.querySelector<HTMLElement>(".kcm-d-start")!).getByRole("button", { name: "Choose from Canva" })); await press(/^Welcome, in two emails/); await press("Page 2"); await gone(); const there = p.now().html!, older = there.replace(/ 20\d\d-/, " 2019-"); expect(older).not.toBe(there); cleanup();
    const q = open(holding(null, older)); await press("Bring in the latest"); await gone(); expect(await screen.findByText(/^Nothing has changed/)).toBeInTheDocument(); expect(sameCode(q.now().html!, there)).toBe(true); expect((fromOf(q.now().html!) as { at: string }).at).not.toMatch(/^2019/); expect(q.steps).toEqual(["bringing in the latest"]);
  });
  it("asks again where a button goes when anything in it has changed, and has the old address ready, after several rounds too. Not once it's undone, nor for another design", async () => {
    const p = open(holding(null, theirs(await filled()))); expect(use()).toBeNull(); await on(await page("Summer is here")); expect(await box()).toHaveValue(""); expect(use()).toBeInTheDocument(); expect(p.now().html).toContain('<a href="#">Book a place</a>');
    await on(await page("Autumn is here")); await waitFor(() => expect(p.now().html).toContain("Autumn")); expect(use()).toBeInTheDocument();
    await user.click(use()!); expect(p.now().html).toContain('<a href="https://acme.example/book">Book a place</a>'); expect(await box()).toHaveValue("https://acme.example/book"); expect(use()).toBeNull();
    fireEvent.keyDown(document.activeElement!, { key: "z", metaKey: true }); expect(p.now().html).toContain('<a href="#">Book a place</a>'); expect(await screen.findByRole("button", { name: "Use acme.example/book again" })).toBeInTheDocument();
    await on(await page("Another one", "DAFexample02")); await waitFor(() => expect(p.now().html).toContain("Another one")); expect(await box()).toHaveValue(""); expect(use()).toBeNull(); cleanup();
    const first = theirs(`${await filled()}<a href="#">Book a place</a>`), q = open(holding(null, first)); await on(await page("Summer is here")); await press("Undo"); expect(q.now().html).toBe(first); expect(await box()).toHaveValue(""); expect(use()).toBeNull();
  });
  it("the old addresses are still there when they come back to it, and when another design came in by mistake. That one's are never mixed with these", async () => {
    const p = open(holding(null, theirs(await filled()))); await on(await page("Summer is here")); expect(await box()).toHaveValue(""); expect(use()).toBeInTheDocument(); const held = p.now(); cleanup();
    const q = open(held), offers = () => screen.queryAllByRole("button", { name: /again$/ }).map((x) => x.textContent), goBack = () => fireEvent.keyDown(document.querySelector(".kcm-d")!, { key: "z", metaKey: true }); expect(await box()).toHaveValue(""); expect(use()).toBeInTheDocument();
    await on(await page("Another one", "DAFexample02")); await waitFor(() => expect(q.now().html).toContain("Another one")); expect(offers()).toEqual([]); const at = await box(); act(() => at.focus()); fireEvent.change(at, { target: { value: "acme.example/other" } }); act(() => at.blur());
    await on(await page("Another one, changed", "DAFexample02")); await waitFor(() => expect(q.now().html).toContain("Another one, changed")); expect(offers()).toEqual(["Use acme.example/other again"]);
    for (let i = 0; i < 3; i++) act(goBack); expect(q.now()).toEqual(held); await waitFor(() => expect(offers()).toEqual(["Use acme.example/book again"]));
  });
  it("the message about it goes once anything else has changed: its Undo would take that back as well. The keys do it step by step", async () => {
    const said = () => screen.queryByText("The latest “Spring news” is the email now."), undo = () => fireEvent.keyDown(document.querySelector(".kcm-d")!, { key: "z", metaKey: true });
    const p = open(holding(null, theirs(await filled()))), was = p.now(); await on(await page("Summer is here")); expect(await box()).toHaveValue(""); expect(said()).toBeInTheDocument();
    await user.click(use()!); expect(p.now().html).toContain("https://acme.example/book"); expect(said()).toBeNull(); act(undo); expect(p.now().html).toContain("Summer"); expect(p.now().html).toContain('<a href="#">Book a place</a>'); act(undo); expect(p.now()).toEqual(was); cleanup();
    // taken back by the keys, there's nothing left of it to take back
    const q = open(holding(null, theirs(await filled()))); await on(await page("Summer is here")); expect(await box()).toHaveValue(""); expect(said()).toBeInTheDocument(); act(undo); expect(q.now().html).toContain("Spring"); expect(said()).toBeNull(); cleanup();
    // and with the email itself: once that's closed there's nothing here to undo
    const r = open(holding(null, theirs(await filled()))); await on(await page("Summer is here")); expect(await box()).toHaveValue(""); expect(said()).toBeInTheDocument(); r.leave(); expect(said()).toBeNull(); r.leave(false); expect(said()).toBeNull(); expect(r.now().html).toContain("Summer");
  });
  it("its Undo is heard when it's pressed straight from a box, and a press never takes the message with it that it has just brought", async () => {
    const wake = () => act(async () => { await new Promise((ok) => { setTimeout(ok, 0); }); }), press = async (el: HTMLElement) => { fireEvent.mouseDown(el); act(() => el.focus()); expect(el).toBeInTheDocument(); fireEvent.mouseUp(el); fireEvent.click(el); await wake(); }, type = async () => { const at = await box(); act(() => at.focus()); fireEvent.change(at, { target: { value: "acme.example/new" } }); };
    const p = open(holding(null, theirs(await filled()))), was = p.now(); await on(await page("Summer is here")); await type(); await press(await screen.findByRole("button", { name: "Undo" })); expect(p.now()).toEqual(was); expect(screen.queryByText(/is the email now/)).toBeNull(); cleanup();
    const q = open(holding(null, theirs(await filled()))); await on(await page("Summer is here")); await type(); await press(screen.getByRole("button", { name: "Use blocks instead" })); expect(q.steps.slice(-2)).toEqual(["filling in a link", "switching to blocks"]); expect(screen.getByText("The email is made of blocks again.")).toBeInTheDocument(); expect(screen.queryByText(/is the email now/)).toBeNull();
  });
  it("pressed with the keys, that Undo leaves them at the design's name, and by hand they're left alone", async () => {
    for (const keys of [true, false]) {
      const p = open(holding(null, theirs(await filled()))), was = p.now(); await on(await page("Summer is here")); const undo = await screen.findByRole("button", { name: "Undo" }), real = Element.prototype.matches; vi.spyOn(Element.prototype, "matches").mockImplementation(function (this: Element, what: string) { return what === ":focus-visible" ? keys : real.call(this, what); });
      act(() => undo.focus()); fireEvent.click(undo, { detail: 0 }); await act(async () => { await new Promise((ok) => { setTimeout(ok, 0); }); }); expect(p.now()).toEqual(was); if (keys) expect(screen.getByRole("heading", { name: "January news" })).toHaveFocus(); else expect(document.body).toHaveFocus(); vi.restoreAllMocks(); cleanup();
    }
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
