/* "Choose from Canva": one sheet for their own Canva and for a file from it. It says what's going on, nothing half done gets into an email, what did arrive isn't asked for twice, and closing it stops it. */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CanvaDesign, CanvaState } from "../../../../supabase/functions/_shared/campaigns/types";
import { CrmError } from "../../data/backend";
import { servePictures } from "../../data/demoPictures.testkit";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { user } from "../email/testUser";
import { CanvaPicker, type Brought, type CanvaPickerProps } from "./CanvaPicker";
import { fromOf } from "./mailFile";
import { asked, but, choose, connected, file, PAGE, png, WHOLE, zipped } from "./testCanva";

// (this pretend browser has no pictures: they go up as they are)
vi.mock("./PictureField", async (real) => ({ ...(await real<typeof import("./PictureField")>()), preparePicture: async (f: File) => { if (f.name.endsWith(".svg")) throw new Error("Mail apps don’t show SVG pictures. Save it as a PNG and add that."); return { blob: f, name: f.name, w: 600, h: 400 }; }, preparePieces: async (f: File) => [{ blob: f, name: f.name, w: 1200, h: 800 }] }));
beforeEach(async () => { await servePictures(); localStorage.clear(); sessionStorage.clear(); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

interface Page { t: TestCrm; got: Brought[]; closed: ReturnType<typeof vi.fn> }
/** The sheet over a page that keeps what comes in. `before`: what's different about their Canva. */
function open(props: Partial<CanvaPickerProps> = {}, before?: (t: TestCrm) => void, strict = false): Page {
  const t = makeTestCrm(), got: Brought[] = [], closed = vi.fn();
  before?.(t);
  const All = () => { const [on, setOn] = useState(false); return <><button onClick={() => setOn(true)}>Open it</button>{on && <CanvaPicker onBrought={(b) => { got.push(b); }} onClose={() => { closed(); setOn(false); }} {...props} />}</>; };
  render(strict ? <StrictMode><All /></StrictMode> : <All />, { wrapper: t.Wrapper });
  act(() => screen.getByRole("button", { name: "Open it" }).focus()); fireEvent.click(screen.getByRole("button", { name: "Open it" }));
  return { t, got, closed };
}
/** Not the demo: there a tab opens, and somebody has to say yes in it. */
function live(t: TestCrm, state: CanvaState = { ready: true, connected: false, name: null }) {
  Object.defineProperty(t.backend, "kind", { value: "supabase" });
  const tab = { close: vi.fn(), closed: false, opener: {} as unknown, location: { href: "" } }, opened = vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
  const now = { state }, theirs = t.backend.mktCanvaStart.bind(t.backend); vi.spyOn(t.backend, "mktCanva").mockImplementation(async () => now.state);
  const start = vi.spyOn(t.backend, "mktCanvaStart").mockResolvedValue("https://www.canva.com/api/oauth/authorize?state=abc");
  return { tab, opened, start, /** yes, said there */ async yes() { await theirs(); now.state = { ready: true, connected: true, name: "Ada" }; }, /** ended there */ no() { now.state = { ready: true, connected: false, name: null }; } };
}
/** Back at this page, from another tab. */
const back = () => act(async () => { window.dispatchEvent(new Event("focus")); await new Promise((r) => { setTimeout(r, 0); }); });
const sheet = () => screen.findByRole("dialog", { name: "Choose from Canva" });
const press = async (name: string | RegExp) => user.click(await screen.findByRole("button", { name }));
/** What it says is going on. */
const status = async () => (await waitFor(async () => within(await sheet()).getByRole("status"))).textContent;
const list = async (name = "Your designs") => screen.findByRole("list", { name });
const rows = async (name?: string) => within(await list(name)).getAllByRole("button").map((b) => b.querySelector("b")!.textContent);
const came = (got: Brought[]) => waitFor(() => expect(got).toHaveLength(1));
const ups = (t: TestCrm) => vi.spyOn(t.backend, "mktUploadPicture");

describe("their designs", () => {
  it("newest first, each with its picture, its name, what it is and when it changed", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 5, 10, 15) });   // (days are counted by the calendar: just after midnight, 50 hours ago is three of them)
    open({}, connected);
    const all = within(await list()).getAllByRole("button");
    expect(all.slice(0, 5).map((b) => b.textContent)).toEqual([/^January newsEmail · 2 hours ago$/, /^New year offerPicture · yesterday$/, /^Bring a friendPicture · 2 days ago$/, /^Open weekend poster3 pages · 4 days ago$/, /^Welcome, in two emailsEmail, 2 pages · 6 days ago$/].map((x) => expect.stringMatching(x)));
    expect(all[0].querySelector("img")).toHaveAttribute("src", "/crm-demo/canva-news.png"); expect(all[0].querySelector("img")).toHaveAttribute("referrerpolicy", "no-referrer");
    // one without a picture is there by its name, and so is one whose picture has gone meanwhile
    expect(screen.getByRole("button", { name: /^Leaflet for the front desk/ }).querySelector("img")).toBeNull();
    fireEvent.error(all[1].querySelector("img")!); expect(all[1].querySelector("img")).toBeNull(); expect(all[1].querySelector("svg")).not.toBeNull();
    expect(screen.getByText(/^Connected as \w/)).toBeInTheDocument(); expect(screen.getByText("Powered by Canva")).toBeInTheDocument();
  });
  it("on a slow line it says what it's waiting for: whether there's a Canva at all, then what's in it", async () => {
    type Hold = ReturnType<TestCrm["backend"]["hold"]>; let is!: Hold, theirs!: Hold;
    open({}, (t) => { connected(t); is = t.backend.hold("mktCanva"); theirs = t.backend.hold("mktCanvaDesigns"); }); const box = within(await sheet());
    expect(box.getByRole("status", { name: "Looking for your Canva" })).toBeInTheDocument(); expect(box.queryByRole("button", { name: /^(?:Connect to Canva|Choose a file)$/ })).toBeNull(); is.release();
    expect(await box.findByRole("status", { name: "Loading your designs" })).toBeInTheDocument(); expect(box.getByRole("searchbox", { name: "Search your designs" })).toHaveFocus(); theirs.release(); await list(); expect(box.queryByRole("status", { name: /^Loading/ })).toBeNull();
  });
  it("one that Canva makes no file of is there and says so, and does nothing", async () => {
    const { t } = open({}, connected), no = await screen.findByRole("button", { name: /^What to say on the phone/ });
    expect(no).toHaveAttribute("aria-disabled", "true"); expect(no).toHaveTextContent("Can’t be brought in");
    await user.click(no); expect(asked(t)).toEqual([]); expect(await list()).toBeInTheDocument();
  });
  it("is found by a word from its name, asked once they've stopped typing. When nothing's called that, it says so", async () => {
    const { t } = open({}, connected), ask = vi.spyOn(t.backend, "mktCanvaDesigns"); await list();
    const box = screen.getByRole("searchbox", { name: "Search your designs" }); expect(box).toHaveFocus();
    for (const value of ["f", "fr", "friend"]) fireEvent.change(box, { target: { value } });
    await waitFor(async () => expect(await rows()).toEqual(["Bring a friend"])); expect(ask.mock.calls.map(([a]) => a.find).filter(Boolean)).toEqual(["friend"]);
    fireEvent.change(box, { target: { value: "zebra" } }); expect(await screen.findByText("Nothing by the name “zebra”")).toBeInTheDocument();
  });
  it("an answer that comes late, for words they've changed since, isn't shown", async () => {
    const { t } = open({}, connected); await list(); const ask = t.backend.mktCanvaDesigns.bind(t.backend); let late = () => {}; vi.spyOn(t.backend, "mktCanvaDesigns").mockImplementation(async (a) => { const got = await ask(a); if (a.find === "friend") await new Promise<void>((ok) => { late = ok; }); return got; });
    const box = screen.getByRole("searchbox", { name: "Search your designs" }), look = async (value: string) => { fireEvent.change(box, { target: { value } }); await waitFor(() => expect(vi.mocked(t.backend.mktCanvaDesigns).mock.lastCall![0].find).toBe(value)); };
    await look("friend"); await look("evening"); await waitFor(async () => expect((await rows())[0]).toBe("Members’ evening")); await act(async () => late()); expect((await rows())[0]).toBe("Members’ evening");
  });
  it("only the emails, or only the pictures, and how each comes in", async () => {
    open({}, connected); await list(); expect(screen.getByText(/^An email comes in as a real email: its words stay words/)).toBeInTheDocument();
    const only = async (what: string) => user.click(within(screen.getByRole("group", { name: "Which designs" })).getByRole("button", { name: what }));
    await only("Emails"); expect(await rows()).toEqual(["January news", "Welcome, in two emails", "Our prices from April"]); expect(screen.getByText("These come in as real emails: words stay words, and buttons work.")).toBeInTheDocument();
    await only("Pictures"); expect((await rows()).slice(0, 2)).toEqual(["New year offer", "Bring a friend"]); expect(screen.getByText("These come in as a picture. Links in them don’t work, so add a button of your own.")).toBeInTheDocument();
  });
  it("fifty at a time: more go on under them, with the keys on the first new one", async () => {
    open({}, connected); expect(await rows()).toHaveLength(50); await press("Show more");
    await waitFor(async () => expect(await rows()).toHaveLength(57)); expect(within(await list()).getAllByRole("button")[50]).toHaveFocus(); expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
  });
  it("none of a kind among the newest isn't none at all: it can look further back", async () => {
    const one: CanvaDesign = { id: "a", title: "Poster", kind: "picture", pages: 1, look: null, changedAt: "2026-12-01T10:00:00Z" };
    open({}, (t) => { connected(t); vi.spyOn(t.backend, "mktCanvaDesigns").mockImplementation(async ({ after }) => (after ? { rows: [{ ...one, id: "b", title: "News", kind: "email" }], next: null } : { rows: [one], next: "2" })); });
    await list(); await press("Emails"); expect(screen.getByText("There are no emails among the newest 1.")).toBeInTheDocument();
    await press("Look further back"); await waitFor(async () => expect(await rows()).toEqual(["News"]));
  });
  it("an empty Canva says what to do", async () => {
    open({}, (t) => { connected(t); vi.spyOn(t.backend, "mktCanvaDesigns").mockResolvedValue({ rows: [], next: null }); });
    expect(await screen.findByText("There are no designs in your Canva yet")).toBeInTheDocument(); expect(screen.getByText("Make one there, and it’s here when you come back.")).toBeInTheDocument();
  });
  it("one that's finished in Canva meanwhile is there when they come back", async () => {
    const made: CanvaDesign = { id: "n", title: "Made just now", kind: "picture", pages: 1, look: null, changedAt: "2026-12-30T10:00:00Z" }, there: CanvaDesign[] = [];
    open({}, (t) => { connected(t); vi.spyOn(t.backend, "mktCanvaDesigns").mockImplementation(async () => ({ rows: [...there], next: null })); });
    await screen.findByText("There are no designs in your Canva yet"); there.push(made); await back(); expect(await rows()).toEqual(["Made just now"]);
  });
  it("they didn't load: why, and again", async () => {
    open({}, (t) => { connected(t); t.backend.failNext("mktCanvaDesigns", new CrmError("OFFLINE", "You’re offline.")); });
    expect(await screen.findByText("You’re offline.")).toBeInTheDocument(); await press("Try again"); expect((await rows())[0]).toBe("January news"); expect(screen.queryByText("You’re offline.")).toBeNull();
  });
  it("Canva has ended it: why, and how to connect again", async () => {
    open({}, (t) => { const a = live(t, { ready: true, connected: true, name: "Ada" }); vi.spyOn(t.backend, "mktCanvaDesigns").mockImplementation(async () => { a.no(); throw new CrmError("CRM_INVALID", "Canva asks you to connect again."); }); });
    expect(await screen.findByRole("button", { name: "Connect to Canva" })).toBeInTheDocument(); expect(screen.getByText("Canva asks you to connect again.")).toBeInTheDocument();
  });
  it("Disconnect asks first, and then it's as if it had never been", async () => {
    const { t } = open({}, connected), leave = vi.spyOn(t.backend, "mktCanvaLeave"); await list(); await press("Disconnect");
    const ask = within(await screen.findByRole("dialog", { name: "Disconnect Canva?" })); expect(ask.getByText(/What you’ve brought in stays as it is/)).toBeInTheDocument();
    await user.click(ask.getByRole("button", { name: "Cancel" })); expect(leave).not.toHaveBeenCalled(); await press("Disconnect");
    await user.click(within(await screen.findByRole("dialog", { name: "Disconnect Canva?" })).getByRole("button", { name: "Disconnect" }));
    expect(await screen.findByRole("button", { name: "Connect to Canva" })).toBeInTheDocument(); expect(leave).toHaveBeenCalledTimes(1); expect(screen.queryByRole("list", { name: "Your designs" })).toBeNull();
  });
});

describe("connecting it", () => {
  let a!: ReturnType<typeof live>;
  const apart = (state?: CanvaState) => open({}, (t) => { a = live(t, state); });
  it("opens Canva in a tab of its own on the press itself, and carries on by itself when they come back", async () => {
    apart(); const go = await screen.findByRole("button", { name: "Connect to Canva" }); expect(go).toHaveFocus();
    expect(screen.getByText("Connect your own Canva to choose from your designs here. Kanbo can look at them, and can’t change anything there.")).toBeInTheDocument(); expect(screen.getByText("Powered by Canva")).toBeInTheDocument();
    let say!: (to: string) => void; a.start.mockImplementationOnce(() => new Promise((ok) => { say = ok; }));
    // (a browser blocks one that opens once an answer has come)
    fireEvent.click(go); expect(a.opened).toHaveBeenCalledTimes(1); expect(a.tab.location.href).toBe("");
    await act(async () => say("https://www.canva.com/api/oauth/authorize?state=abc"));
    expect(a.tab.location.href).toBe("https://www.canva.com/api/oauth/authorize?state=abc"); expect(a.tab.opener).toBeNull();
    expect(await status()).toBe("Canva is open in another tab. Connect it there and this page carries on by itself."); expect(screen.getByRole("button", { name: "Open Canva again" })).toBeInTheDocument();
    await a.yes(); await back(); expect((await rows())[0]).toBe("January news"); expect(screen.getByText("Connected as Ada")).toBeInTheDocument();
  });
  it("nobody is sent anywhere but to Canva", async () => {
    for (const to of ["https://www.canva.com.evil.example/authorize", "http://www.canva.com/authorize", "https://ada@www.canva.com/x", "https://canva.example/", "javascript:alert(1)", "not an address"]) {
      apart(); a.start.mockResolvedValue(to); await press("Connect to Canva");
      expect(await screen.findByText("That address isn’t Canva’s, so nothing was opened. Try again."), to).toBeInTheDocument(); expect(a.tab.location.href).toBe(""); expect(a.tab.close).toHaveBeenCalled(); cleanup();
    }
  });
  it("where the browser opens no tab it's this one, and it's kept where they set off", async () => {
    window.history.replaceState({}, "", "/crm/campaigns/8"); apart(); a.opened.mockReturnValue(null); const go = await screen.findByRole("button", { name: "Connect to Canva" }), went = vi.fn(), real = window.location;
    vi.stubGlobal("location", new Proxy({} as Location, { get: (_, k) => (k === "assign" ? went : Reflect.get(real, k)) })); await user.click(go);
    await waitFor(() => expect(went).toHaveBeenCalledWith("https://www.canva.com/api/oauth/authorize?state=abc")); expect(sessionStorage.getItem("kanbo-canva-from")).toBe("/crm/campaigns/8");
    vi.unstubAllGlobals(); window.history.replaceState({}, "", "/");
  });
  it("the tab was shut before its address came: nothing opens behind their back", async () => {
    apart(); a.start.mockImplementation(async () => { a.tab.closed = true; return "https://www.canva.com/x"; }); await press("Connect to Canva");
    expect(a.tab.location.href).toBe(""); expect(await screen.findByRole("button", { name: "Connect to Canva" })).toBeInTheDocument();
  });
  it("it didn't go well there: that's said here, with the same button to press again", async () => {
    const { t } = apart(); await press("Connect to Canva"); await screen.findByRole("button", { name: "Open Canva again" });
    // (what the tab that came back leaves for this one)
    const note = (ws: string, at: number, words: string) => localStorage.setItem("kanbo-canva", JSON.stringify([ws, at, words]));
    note("another", Date.now() + 5, "Somebody else’s trouble"); await back(); note(t.workspaceId, Date.now() - 60_000, "Yesterday’s trouble"); await back();
    expect(screen.queryByText(/trouble$/)).toBeNull(); expect(screen.getByRole("button", { name: "Open Canva again" })).toBeInTheDocument();
    note(t.workspaceId, Date.now() + 5, "It was cancelled at Canva, or it took too long. Nothing was connected."); await back();
    expect(await screen.findByText(/^It was cancelled at Canva/)).toBeInTheDocument(); expect(screen.getByRole("button", { name: "Connect to Canva" })).toBeInTheDocument(); expect(screen.queryByText(/open in another tab/)).toBeNull();
  });
  it("it didn't open: why, and a file is still a way", async () => {
    apart(); a.start.mockRejectedValue(new CrmError("OFFLINE", "You’re offline.")); await press("Connect to Canva");
    expect(await screen.findByText("You’re offline.")).toBeInTheDocument(); expect(a.tab.close).toHaveBeenCalled(); expect(screen.getByRole("heading", { name: "Or bring in a file" })).toBeInTheDocument(); expect(screen.getByRole("button", { name: "Choose a file" })).toBeInTheDocument();
  });
  it("in the demo no tab opens, and nothing leads to the real Canva", async () => {
    const opened = vi.spyOn(window, "open"); open(); await press("Connect to Canva"); expect((await rows())[0]).toBe("January news");
    await press("Bring in a file instead"); expect(screen.getByRole("button", { name: "Choose a file" })).toBeInTheDocument(); expect(document.querySelector("a[href*=canva]")).toBeNull(); expect(opened).not.toHaveBeenCalled();
    await press("Back to your designs"); expect(await list()).toBeInTheDocument();
  });
  it("where it can't be connected there's only the file, and not a word about connecting", async () => {
    apart({ ready: false, connected: false, name: null }); const box = await sheet(); expect(await within(box).findByRole("button", { name: "Choose a file" })).toHaveFocus(); expect(box.textContent).not.toMatch(/connect|powered/i);
    expect(within(box).getAllByRole("listitem").map((x) => x.textContent)).toEqual(["In Canva, open the design and choose Share, then Download.", "For an email, choose HTML and images. For anything else, choose PNG.", expect.stringContaining("Drop the file here.")]);
    const out = within(box).getByRole("link", { name: "Open Canva" }); expect(out).toHaveAttribute("href", "https://www.canva.com/"); expect(out).toHaveAttribute("target", "_blank"); expect(out).toHaveAttribute("rel", "noopener noreferrer");
  });
  it("it isn't known whether it can be: a file comes in all the same, and it can look again", async () => {
    open({}, (t) => t.backend.failNext("mktCanva", new CrmError("OFFLINE", "You’re offline.")));
    expect(await screen.findByText(/^Kanbo couldn’t look for your Canva\. You’re offline\./)).toBeInTheDocument(); expect(screen.getByRole("button", { name: "Choose a file" })).toBeInTheDocument(); await press("Try again"); expect(await screen.findByRole("button", { name: "Connect to Canva" })).toBeInTheDocument();
  });
});

describe("bringing one in", () => {
  it("an email comes in whole: its pictures are ours, it knows which design it is, and the sheet has gone", async () => {
    const { t, got, closed } = open({}, connected), up = ups(t); await press(/^January news/); await came(got);
    const [b] = got; if (b.kind !== "email") throw new Error(b.kind); expect(b.name).toBe("January news"); expect(b.html).toContain('src="https://pictures.kanbo.example/'); expect(b.html).not.toMatch(/(?:src="|url\(')images/); expect(up).toHaveBeenCalledTimes(4); expect(up.mock.calls.every(([, , forCode]) => forCode)).toBe(true);
    // (how old it is there, so it can be told later whether it has changed)
    expect(fromOf(b.html)).toEqual({ by: "canva", id: "DAFexample01", page: 1, title: "January news", at: (await t.backend.mktCanvaDesigns({})).rows[0].changedAt });
    // the keys are back where they were
    expect(closed).toHaveBeenCalledTimes(1); await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull()); expect(screen.getByRole("button", { name: "Open it" })).toHaveFocus();
  });
  it("comes in once, also while Kanbo is being worked on (React shows everything twice then)", async () => {
    const { t, got } = open({}, connected, true); await press(/^New year offer/); await came(got); expect(asked(t)).toHaveLength(1); cleanup();
    const b = open({ files: [{ file: file("poster.png"), path: "poster.png" }] }, connected, true); await came(b.got); await back(); expect(b.got).toHaveLength(1);
  });
  it("of an email with several pages, one: each is an email of its own", async () => {
    const { t, got } = open({}, connected); await press(/^Welcome/); expect(await screen.findByRole("heading", { name: "Which page of “Welcome, in two emails”?" })).toHaveFocus(); expect(screen.getByText("Each page is an email of its own.")).toBeInTheDocument(); expect(screen.queryByRole("button", { name: "Choose all" })).toBeNull();
    await press("Page 2"); await came(got); expect(asked(t)).toEqual([{ design: "DAFexample05", pages: [2] }]); expect(fromOf((got[0] as { html: string }).html)).toMatchObject({ page: 2 });
  });
  it("of anything else, as many as they like, in the design's own order, each knowing its page", async () => {
    const { t, got } = open({}, connected); await press(/^Open weekend poster/); const pages = await list("Its pages"); expect(screen.getByRole("button", { name: "Bring in" })).toBeDisabled();
    await waitFor(() => expect([...pages.querySelectorAll("img")].map((i) => i.getAttribute("src"))).toEqual([1, 2, 3].map((n) => `/crm-demo/canva-open-${n}.png`)));
    await press("Page 3"); expect(screen.getByRole("button", { name: "Page 3" })).toHaveAttribute("aria-pressed", "true"); expect(screen.getByRole("button", { name: "Bring in page 3" })).toBeEnabled();
    await press("Page 1"); await press("Bring in 2 pages"); await came(got); expect(asked(t)).toEqual([{ design: "DAFexample04", pages: [1, 3] }]);
    const [b] = got; if (b.kind !== "pictures") throw new Error(b.kind); expect(b.pictures.map((p) => [p.canva!.page, p.canva!.id, p.canva!.title, p.w, p.h])).toEqual([[1, "DAFexample04", "Open weekend poster", 1200, 800], [3, "DAFexample04", "Open weekend poster", 1200, 800]]); expect(b.pictures[0].url).not.toBe(b.pictures[1].url);
  });
  it("the pages can be chosen by their numbers when their small pictures don't come", async () => {
    const { got } = open({}, (t) => { connected(t); but(t, (a) => { if ("small" in a) throw new CrmError("UNKNOWN", "Not now."); }); });
    await press(/^Open weekend poster/); await press("Page 2"); await press("Bring in page 2"); await came(got); expect(screen.queryByText("Not now.")).toBeNull();
  });
  it("all of them, or none again, and no more than twenty at once", async () => {
    open({}, connected); await press(/^Members’ evening/); await press("Choose all"); expect(screen.getByRole("button", { name: "Bring in 4 pages" })).toBeEnabled(); await press("Choose none"); expect(screen.getByRole("button", { name: "Bring in" })).toBeDisabled(); cleanup();
    open({}, (t) => { connected(t); vi.spyOn(t.backend, "mktCanvaDesigns").mockResolvedValue({ rows: [{ id: "DAFlong", title: "Handbook", kind: "picture", pages: 25, look: null, changedAt: "2026-12-01T10:00:00Z" }], next: null }); });
    await press(/^Handbook/); expect(screen.getByText("Each page comes in as a picture. Choose up to 20.")).toBeInTheDocument(); expect(screen.queryByRole("button", { name: "Choose all" })).toBeNull();
    for (const b of within(await list("Its pages")).getAllByRole("button")) fireEvent.click(b);
    expect(screen.getByRole("button", { name: "Bring in 20 pages" })).toBeEnabled(); expect(screen.getByRole("button", { name: "Page 21" })).toHaveAttribute("aria-disabled", "true");
  });
  it("for a picture, a whole email is greyed and says where it does go", async () => {
    const { t } = open({ only: "pictures" }, connected), mail = await screen.findByRole("button", { name: /^January news/ });
    expect(mail).toHaveAttribute("aria-disabled", "true"); expect(mail).toHaveTextContent("A whole email"); expect(mail).toHaveAccessibleDescription(/bring it in from Add, or start a new campaign with it/); expect(screen.queryByRole("button", { name: "Emails" })).toBeNull();
    await user.click(mail); expect(asked(t)).toEqual([]);
  });
  it("says first what it takes the place of. Back is back at the design, with nothing asked of Canva", async () => {
    const { t, got } = open({ instead: (kind) => (kind === "email" ? "It takes the place of everything in this email." : null) }, connected); await press(/^January news/);
    expect(await screen.findByRole("heading", { name: "Bring in “January news”?" })).toHaveFocus(); expect(screen.getByText("It takes the place of everything in this email.")).toBeInTheDocument();
    await press("Back"); expect(asked(t)).toEqual([]); expect(await screen.findByRole("button", { name: /^January news/ })).toHaveFocus(); await press(/^January news/); await press("Bring it in"); await came(got);
  });
  it("says what's going on, and how far it's got", async () => {
    const { t, got } = open({}, connected); await list(); const making = t.backend.hold("mktCanvaExport"), sending = t.backend.hold("mktUploadPicture");
    await press(/^January news/); expect(await status()).toBe("Canva is making the file…"); expect(screen.getByRole("heading", { name: "January news" })).toHaveFocus();
    making.release(); await waitFor(async () => expect(await status()).toMatch(/^Bringing in the pictures, \d of 4$/)); expect(within(await sheet()).getByRole("progressbar")).toHaveAttribute("aria-valuemax", "4"); expect(got).toEqual([]); sending.release(); await came(got);
  });
  it("Stop, or closing the sheet, stops it: nothing comes in, and nothing more is sent", async () => {
    const { t, got, closed } = open({}, connected), up = ups(t), arrive: (() => void)[] = []; up.mockImplementation(() => new Promise((ok) => { arrive.push(() => ok("https://pictures.kanbo.example/x.png")); }));
    await press(/^January news/); await waitFor(() => expect(up).toHaveBeenCalledTimes(4)); await press("Stop"); expect(await list()).toBeInTheDocument(); expect(screen.getByRole("button", { name: /^January news/ })).toHaveFocus();
    arrive.splice(0).forEach((f) => f()); await back(); expect(got).toEqual([]); expect(closed).not.toHaveBeenCalled();
    await press(/^New year offer/); await waitFor(() => expect(up).toHaveBeenCalledTimes(5)); await press("Close"); arrive.splice(0).forEach((f) => f()); await back(); expect(got).toEqual([]); expect(closed).toHaveBeenCalledTimes(1);
  });
  it("the line goes halfway: it says so, and what did arrive isn't sent or asked for again", async () => {
    const { t, got } = open({}, connected), fetched = vi.spyOn(t.backend, "mktCanvaFile"), up = ups(t); let n = 0;
    up.mockImplementation(async () => { if (++n === 2) throw new CrmError("OFFLINE", "You’re offline."); return `https://pictures.kanbo.example/00000000-0000-0000-0000-${String(n).padStart(12, "0")}.png`; });
    await press(/^January news/); expect(await screen.findByRole("heading", { name: "“January news” didn’t come in" })).toHaveFocus(); expect(within(await sheet()).getByRole("alert")).toHaveTextContent(/didn’t come in\. You’re offline\.$/); expect(screen.getByText("What did arrive isn’t sent again.")).toBeInTheDocument(); expect(got).toEqual([]);
    const sent = n; await press("Try again"); await came(got); expect(asked(t)).toHaveLength(1); expect(fetched).toHaveBeenCalledTimes(1); expect(n).toBe(5); expect(sent).toBe(4); got.length = 0; cleanup();
    // the same for pages that come in as pictures
    n = 0; const b = open({}, connected); ups(b.t).mockImplementation(up.getMockImplementation()!); await press(/^Open weekend poster/); await press("Choose all"); await press("Bring in 3 pages"); await press("Try again"); await came(b.got); expect(n).toBe(4);
  });
  it("Canva takes a while, and the line drops for a moment meanwhile: it asks on by itself", async () => {
    let asks = 0; const { got } = open({}, (t) => { connected(t, false); but(t, (a) => { if ("job" in a && ++asks === 1) throw new CrmError("OFFLINE", "You’re offline."); }); });
    await press(/^New year offer/); await waitFor(() => expect(got).toHaveLength(1), { timeout: 6_000 }); expect(asks).toBe(3);
  }, 10_000);
  it("what Canva couldn't make one way is made another, under a new name: it goes on by the newest", async () => {
    const { t, got } = open({}, connected), ask = t.backend.mktCanvaExport.bind(t.backend), file = t.backend.mktCanvaFile.bind(t.backend); let own = "";
    const asked = vi.spyOn(t.backend, "mktCanvaExport").mockImplementation(async (q) => {
      if (!("job" in q)) { own = (await ask(q)).job; return { job: "large", ready: false, kind: "picture", files: 0 }; }
      return q.job === "large" ? { job: "as it is", ready: false, kind: "picture", files: 0 } : { ...(await ask({ job: own })), job: "as it is" };
    }), fetched = vi.spyOn(t.backend, "mktCanvaFile").mockImplementation(async (_job, n) => file(own, n));
    await press(/^New year offer/); await waitFor(() => expect(got).toHaveLength(1), { timeout: 8_000 }); expect(fetched.mock.calls).toEqual([["as it is", 0]]); expect(asked.mock.calls.filter(([q]) => "job" in q && q.job === "large")).toHaveLength(1);
  }, 12_000);
  it("Canva won't make it: why, and another can be chosen", async () => {
    const { got } = open({}, connected); await press(/^Our prices from April/); expect(await within(await sheet()).findByRole("alert")).toHaveTextContent("Your Canva team has to approve this design first. Ask for that in Canva, then try again."); expect(screen.queryByText(/isn’t sent again/)).toBeNull();
    await press("Choose another"); expect(await screen.findByRole("button", { name: /^Our prices from April/ })).toHaveFocus(); await press(/^New year offer/); await came(got);
  });
  it("it doesn't fit where it goes: that's said, and trying again doesn't fetch it again", async () => {
    let first = true; const put: Brought[] = [], { t } = open({ onBrought: async (b) => { if (first) { first = false; throw new CrmError("CRM_INVALID", "That’s too much for one email."); } put.push(b); } }, connected);
    await press(/^New year offer/); expect(await within(await sheet()).findByRole("alert")).toHaveTextContent("That’s too much for one email."); await press("Try again"); await came(put); expect(asked(t)).toHaveLength(1);
  });
  it("Canva ends it in the middle: connecting is the way on, and then this one comes in by itself", async () => {
    let a!: ReturnType<typeof live>, ended = true; const { got } = open({}, (t) => { connected(t); a = live(t, { ready: true, connected: true, name: "Ada" }); but(t, () => { if (ended) { a.no(); throw new CrmError("CRM_INVALID", "Canva asks you to connect again."); } }); });
    await press(/^New year offer/); expect(await within(await sheet()).findByRole("alert")).toHaveTextContent("Canva asks you to connect again."); await press("Connect to Canva"); expect(a.tab.location.href).toMatch(/^https:\/\/www\.canva\.com\//); ended = false; await a.yes(); await back(); await came(got);
  });
});

describe("a file from it", () => {
  const here = () => screen.findByRole("button", { name: "Choose a file" });
  it("chosen from the computer: the email, called after its file", async () => {
    const { t, got } = open(), up = ups(t); await here(); choose(await zipped(WHOLE)); await came(got);
    const [b] = got; if (b.kind !== "email") throw new Error(b.kind); expect(b.name).toBe("Spring news"); expect(fromOf(b.html)).toEqual({ by: "file", title: "Spring news" }); expect(up).toHaveBeenCalledTimes(2);
  });
  it("one that says which design it is keeps that, so it can be opened there", async () => {
    const { got } = open(); await here(); choose(file("email.html", '<meta name="keywords" content="DAFexample77,BAFexample01"><p>Hello</p>')); await came(got); expect(fromOf((got[0] as { html: string }).html)).toMatchObject({ by: "file", id: "DAFexample77" });
  });
  it("let go of anywhere on the sheet, and the page behind doesn't hear of it", async () => {
    const behind = vi.fn(), { got } = open(), box = await sheet(), dataTransfer = { types: ["Files"], files: [file("poster.png")], items: [] }; window.addEventListener("drop", behind);
    expect(fireEvent.dragOver(box, { dataTransfer })).toBe(false); fireEvent.drop(box, { dataTransfer }); await came(got); expect(behind).not.toHaveBeenCalled(); window.removeEventListener("drop", behind);
    const [b] = got; if (b.kind !== "pictures") throw new Error(b.kind); expect([b.name, b.pictures.length, b.pictures[0].canva]).toEqual(["poster", 1, undefined]);
  });
  it("one that can't be opened: why, with the place for another still there", async () => {
    const { got } = open({}, connected); await list(); await press("Bring in a file instead"); choose(file("leaflet.pdf", "x", "application/pdf")); expect(await within(await sheet()).findByRole("alert")).not.toBeEmptyDOMElement(); expect(got).toEqual([]); choose(file("poster.png")); await came(got);
  });
  it("some of its pictures aren't there: which, and it comes in without them only when they say so", async () => {
    const { got } = open(); await here(); choose(await zipped({ "email.html": PAGE, "images/a.png": png("a") })); expect(await screen.findByRole("heading", { name: "One of its pictures isn’t there" })).toHaveFocus(); expect(screen.getByText("images/b.png")).toBeInTheDocument(); expect(screen.getByText("Drop the whole ZIP here, or the folder they’re in together.")).toBeInTheDocument(); expect(got).toEqual([]);
    await press("Bring it in without it"); await came(got); expect((got[0] as { html: string }).html).not.toContain("images/b.png");
  });
  it("one of its pictures can't be used, however often it's tried: why, and the rest comes in without it. What's up already isn't sent again", async () => {
    const { t, got } = open(), up = ups(t); await here(); choose(await zipped({ "email.html": PAGE.replace("images/b.png", "images/b.svg"), "images/a.png": png("a"), "images/b.svg": "<svg/>" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("“images/b.svg” didn’t come in. Mail apps don’t show SVG pictures. Save it as a PNG and add that."); expect(screen.queryByRole("button", { name: "Try again" })).toBeNull(); expect(got).toEqual([]);
    await press("Bring it in without it"); await came(got); const { html } = got[0] as { html: string }; expect(html).not.toContain("b.svg"); expect(html.match(/<img/g)).toHaveLength(1); expect(up).toHaveBeenCalledTimes(1);
  });
  it("a whole email doesn't go into a picture", async () => {
    const { got } = open({ only: "pictures" }); await here(); expect(screen.getByText("Choose PNG.")).toBeInTheDocument(); choose(file("news.html", "<p>Hi</p>"));
    expect(await within(await sheet()).findByRole("alert")).toHaveTextContent("This one is a whole email. Bring it in from Add, or start a new campaign with it."); expect(got).toEqual([]);
  });
  it("a newer one: it's said what stays, only a file is asked for, and a picture of the email isn't one", async () => {
    const { got } = open({ byFile: true }, connected), box = within(await sheet()); expect(box.getByRole("heading", { name: "Bring in a new file" })).toBeInTheDocument(); expect(await here()).toHaveFocus();
    expect(box.getByText("It takes the place of the version that’s here now, and you can undo it. If anything in it has changed, Kanbo asks again where its buttons go, with the old addresses one press away.")).toBeInTheDocument(); expect(box.getByText("Choose HTML and images.")).toBeInTheDocument(); expect(box.queryByRole("list", { name: "Your designs" })).toBeNull(); expect(box.queryByRole("button", { name: /onnect/ })).toBeNull();
    choose(file("news.png")); expect(await box.findByRole("alert")).toHaveTextContent("That’s only a picture of it. Choose HTML and images in Canva, so its words stay words and its buttons work."); expect(got).toEqual([]); choose(await zipped(WHOLE)); await came(got);
  });
  it("dropped on the page: a small one is in before a sheet would be worth showing, one with something wrong shows it", async () => {
    const a = open({ files: [{ file: file("poster.png"), path: "poster.png" }] }); expect(screen.queryByRole("dialog")).toBeNull(); await came(a.got); expect(a.closed).toHaveBeenCalledTimes(1); cleanup();
    open({ files: Promise.resolve([{ file: file("film.mp4", "x", "video/mp4"), path: "film.mp4" }]) }); expect(await within(await sheet()).findByRole("alert")).not.toBeEmptyDOMElement(); expect(await here()).toHaveFocus(); expect(screen.queryByText(/^Connect your own Canva/)).toBeNull();
  });
});

describe("the latest of one that's here", () => {
  const latest = { id: "DAFexample01", page: 1, title: "January news" };
  it("comes by itself, and says what it takes the place of", async () => {
    let making!: ReturnType<TestCrm["backend"]["hold"]>; const { t, got } = open({ latest }, (t) => { connected(t); making = t.backend.hold("mktCanvaExport"); }); await waitFor(async () => expect(await status()).toBe("Canva is making the file…"));
    expect(screen.getByRole("heading", { name: "Bring in the latest" })).toBeInTheDocument(); expect(screen.getByText(/^It takes the place of the version that’s here now, and you can undo it\./)).toBeInTheDocument(); making.release(); await came(got); expect(got[0]).toMatchObject({ kind: "email", name: "January news" }); expect(asked(t)).toEqual([{ design: "DAFexample01", pages: [1] }]);
    expect(fromOf((got[0] as { html: string }).html)).toMatchObject({ at: (await t.backend.mktCanvaDesign("DAFexample01")).changedAt });
  });
  it("a file doesn't say which page it was: of a design with several it asks, as each is an email of its own", async () => {
    const { t, got } = open({ latest: { id: "DAFexample05", page: null, title: "Welcome" } }, connected); expect(await screen.findByRole("heading", { name: "Which page of “Welcome, in two emails”?" })).toHaveFocus(); expect(asked(t)).toEqual([]); expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
    await press("Page 2"); await came(got); expect(asked(t)).toEqual([{ design: "DAFexample05", pages: [2] }]); expect(fromOf((got[0] as { html: string }).html)).toMatchObject({ by: "canva", page: 2 }); cleanup();
    const one = open({ latest: { ...latest, page: null } }, connected); await came(one.got); expect(asked(one.t)).toEqual([{ design: "DAFexample01", pages: [1] }]);
  });
  it("it isn't in their Canva: a file is the way on, and the only one", async () => {
    const { t, got } = open({ latest: { ...latest, id: "DAFsomebody" } }, connected); expect(await within(await sheet()).findByRole("alert")).toHaveTextContent("It isn’t in the Canva you’re connected to: it may be somebody else’s, or gone. Download it where it is, and bring in the new file."); expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    await press("Bring in a new file"); choose(await zipped(WHOLE)); await came(got); expect(fromOf((got[0] as { html: string }).html)).toMatchObject({ by: "file" }); expect(asked(t)).toHaveLength(1);
  });
  it("Canva won't give it to them, as with a colleague's: that's said, and a file is the only way on there too", async () => {
    const words = "Canva doesn’t let you have this design. Ask whoever made it to download it, then bring in the file."; open({ latest }, (t) => { connected(t); vi.spyOn(t.backend, "mktCanvaExport").mockRejectedValue(new CrmError("CRM_FORBIDDEN", words)); });
    expect(await within(await sheet()).findByRole("alert")).toHaveTextContent(words); expect(screen.queryByRole("button", { name: "Try again" })).toBeNull(); expect(screen.getAllByRole("button", { name: "Bring in a new file" })).toHaveLength(1);
  });
  it("Canva isn't connected any more: once it is, it comes by itself", async () => {
    let a!: ReturnType<typeof live>; const { got } = open({ latest }, (t) => { connected(t); a = live(t); }); await press("Connect to Canva"); expect(got).toEqual([]); await a.yes(); await back(); await came(got);
  });
});
