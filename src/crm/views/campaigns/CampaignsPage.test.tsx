/* The page of Campaigns: its parts, the list, starting a new one, and what it says where it isn't there. */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { loadAllChunks } from "../../../lib/lazyLoad";
import { CrmError } from "../../data/backend";
import { servePictures } from "../../data/demoPictures.testkit";
import { user } from "../email/testUser";
import { imports } from "./importJob";
import { openPage, wait } from "./testPage";

const { admin, left } = vi.hoisted(() => ({ admin: { is: false }, left: vi.fn() }));
vi.mock("../../access", async (real) => ({ ...(await real<object>()), isKanboAdmin: () => admin.is }));
vi.mock("../../shell/leave", async (real) => ({ ...(await real<object>()), leaveForKanbo: left }));
// what others make: only that it's asked for, and with what, matters here
vi.mock("./Contacts", () => ({ Contacts: ({ openId }: { openId?: number }) => <p>Contacts part {openId ?? ""}</p> }));
vi.mock("./Audiences", () => ({ Audiences: ({ openId }: { openId?: number }) => { if (openId === 666) throw new Error("broken"); return <p>Audiences part {openId ?? ""}</p>; } }));
vi.mock("./Settings", () => ({ CampaignSettings: ({ openId }: { openId?: number }) => <p>Settings part {openId ?? ""}</p> }));
vi.mock("./Preview", async (real) => ({ ...(await real<object>()), EmailThumb: () => <i data-testid="thumb" />, EmailPreview: () => <i data-testid="preview" />, PreviewSheet: () => null }));
// (this pretend browser has no pictures: they go up as they are)
vi.mock("./PictureField", async (real) => ({ ...(await real<typeof import("./PictureField")>()), preparePicture: async (f: File) => ({ blob: f, name: f.name, w: 600, h: 400 }), preparePieces: async (f: File) => [{ blob: f, name: f.name, w: 1200, h: 800 }] }));
vi.mock("./Designer", () => ({ Designer: ({ aside }: { aside?: React.ReactNode }) => <div data-testid="designer">{aside}</div> }));

beforeAll(loadAllChunks, 60_000);
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); admin.is = false; left.mockClear(); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); window.history.replaceState({}, "", "/"); });
const at = () => window.location.pathname;
const rowOf = async (name: string) => (await screen.findByRole("link", { name })).closest("tr")!;
const cells = (tr: HTMLElement) => [...tr.querySelectorAll("td")].map((x) => x.textContent!.trim());

describe("the parts of the page", () => {
  it("each has an address of its own, and opens what the address names", async () => {
    openPage("/campaigns");
    await screen.findByRole("table");
    const nav = within(screen.getByRole("navigation", { name: "Campaigns" }));
    expect(nav.getAllByRole("link").map((x) => [x.textContent, x.getAttribute("href")])).toEqual([["Campaigns", "/crm/campaigns"], ["Contacts", "/crm/campaigns/contacts"], ["Audiences", "/crm/campaigns/audiences"], ["Settings", "/crm/campaigns/settings"]]);
    await user.click(nav.getByRole("link", { name: "Contacts" }));
    expect(await screen.findByText("Contacts part")).toBeInTheDocument();
    expect(at()).toBe("/crm/campaigns/contacts");
    expect(screen.queryByRole("button", { name: "New campaign" })).toBeNull();
    cleanup(); openPage("/campaigns/settings/2"); expect(await screen.findByText("Settings part 2")).toBeInTheDocument();
    cleanup(); openPage("/campaigns/contacts/17"); expect(await screen.findByText("Contacts part 17")).toBeInTheDocument();
  });
  it("one that falls over leaves the others standing", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    openPage("/campaigns/audiences/666");
    expect(await screen.findByText("Something went wrong on this page")).toBeInTheDocument();
    await user.click(within(screen.getByRole("navigation", { name: "Campaigns" })).getByRole("link", { name: "Settings" }));
    expect(await screen.findByText("Settings part")).toBeInTheDocument();
    quiet.mockRestore();
  });
  it("an id nobody could have made says so, and asks the server nothing", async () => {
    const { t } = openPage("/campaigns/7x"), read = vi.spyOn(t.backend, "mktCampaign");
    expect(await screen.findByText("That campaign isn’t here")).toBeInTheDocument();
    expect(read).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "See all campaigns" }));
    expect(at()).toBe("/crm/campaigns");
  });
  it("what everything needs didn't load: it says why, and tries again", async () => {
    openPage("/campaigns", {}, (_, t) => t.backend.failNext("mktSetup", new CrmError("OFFLINE", "You’re offline.")));
    expect(await screen.findByText(/Campaigns didn’t load\. You’re offline\./)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("table")).toBeInTheDocument();
  });
});

describe("where it isn't there", () => {
  it("switched off: what it is, and who switches it on", async () => {
    openPage("/campaigns/8", { campaigns: false });
    expect(await screen.findByText("Campaigns isn’t switched on here")).toBeInTheDocument();
    expect(screen.getByText(/Kanbo switches it on for a workspace\. Ask them/)).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Campaigns" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Back to Home" }));
    expect(at()).toBe("/crm");
  });
  it("Kanbo's own admin is told what to do, with the way there", async () => {
    admin.is = true;
    openPage("/campaigns", { campaigns: false });
    expect(await screen.findByText(/Switch it on for this workspace in Kanbo’s admin/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Open Kanbo’s admin" }));
    expect(left).toHaveBeenCalledWith("/admin#campaigns");
  });
  it("the database isn't ready: being set up, not broken", async () => {
    openPage("/campaigns", {}, (_, t) => t.backend.failNext("mktSetup", new CrmError("NOT_READY", "Campaigns isn’t in the database yet.")));
    expect(await screen.findByText("Campaigns is being set up")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Look again" }));
    expect(await screen.findByRole("table")).toBeInTheDocument();
  });
  it("somebody nobody has let in: who can, and not a word about whether it's on", async () => {
    openPage("/campaigns", { role: "member" });
    expect(await screen.findByText("Campaigns isn’t open to you yet")).toBeInTheDocument();
    expect(screen.getByText(/ An owner or admin can add you, under Campaigns, Settings\.$/)).toBeInTheDocument();
    expect(screen.queryByText(/switched on/)).toBeNull(); expect(screen.queryByRole("button", { name: "New campaign" })).toBeNull();
  });
});

describe("a file that's being imported", () => {
  it("says how far it's got on the list, over a campaign and in Settings, once, with the way to it", async () => {
    const p = openPage("/campaigns"), { backend } = p.t, held = backend.hold("mktImport"), crm = { backend, workspaceId: backend.space.ws, me: backend.space.me } as unknown as Parameters<typeof imports.start>[0];
    await screen.findByRole("table"); expect(document.querySelector(".kcm-p-strip")).toBeNull();
    const source = { kind: "file" as const, means: "people" as const, brandId: 1, name: "people.csv", basis: null, told: "", dated: null, rowsTotal: 1 };
    await act(async () => { await imports.start(crm, "people.csv", [{ source, rows: [{ email: "ada@acme.example" }] }]); await held.reached; });
    const strip = async () => { const all = await screen.findAllByText(/^Importing people\.csv: 0 of 1\.$/); expect(all).toHaveLength(1); return within(all[0]!.closest<HTMLElement>(".kcm-p-strip")!); };
    await strip(); p.again("/campaigns/8"); await screen.findByTestId("designer"); await strip(); p.again("/campaigns/2"); await screen.findByRole("button", { name: "See the email" }); await strip();
    p.again("/campaigns/settings"); await screen.findByText("Settings part"); await user.click((await strip()).getByRole("link", { name: "See it" })); expect(at()).toBe("/crm/campaigns/contacts/import");
    p.again("/campaigns"); await screen.findByRole("table"); await act(async () => { held.release(); }); expect(await screen.findByText("people.csv is in.", { selector: "p" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Close" })); expect(document.querySelector(".kcm-p-strip")).toBeNull();
  });
});

describe("nothing can go out just now", () => {
  const minutes = (n: number) => new Date(Date.now() - n * 60_000).toISOString();
  it("says since when, on every page of it, and what to do", async () => {
    openPage("/campaigns/contacts", {}, (st) => { st.tickedAt = minutes(12); });
    expect(await screen.findByText(/Sending stopped at \d\d:\d\d.*Tell Kanbo\..*nobody gets it twice/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Open Kanbo’s admin" })).toBeNull();
    cleanup(); admin.is = true;
    openPage("/campaigns/8", {}, (st) => { st.tickedAt = minutes(12); });
    await screen.findByTestId("designer");
    expect(screen.getByText(/The job that runs every minute isn’t running\./)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open Kanbo’s admin" })).toBeInTheDocument();
  });
  it("never switched on is a different thing, and a job that's just late isn't one", async () => {
    openPage("/campaigns", {}, (st) => { st.tickedAt = null; });
    expect(await screen.findByText(/Sending isn’t switched on yet, so nothing goes out/)).toBeInTheDocument();
    cleanup();
    openPage("/campaigns", {}, (st) => { st.tickedAt = minutes(3); });
    await screen.findByRole("table");
    expect(screen.queryByText(/Nothing has gone out|Sending isn’t/)).toBeNull();
  });
  it("this computer's clock an hour ahead isn't a job that has stopped: a minute later that's plain", async () => {
    const timers = vi.spyOn(window, "setTimeout"), again = () => timers.mock.calls.filter(([, ms]) => ms === 60_000).slice(-1)[0]![0] as () => void; let ticked = Date.now() - 3_600_000;
    openPage("/campaigns", {}, (_, t) => { const real = t.backend.mktSetup.bind(t.backend); vi.spyOn(t.backend, "mktSetup").mockImplementation(async () => ({ ...(await real()), tickedAt: new Date(ticked).toISOString() })); });
    expect(await screen.findByText(/Sending stopped at/)).toBeInTheDocument();
    // it stands still: it has stopped, whatever the clock says
    await act(async () => { again()(); }); expect(screen.getByText(/Sending stopped at/)).toBeInTheDocument();
    ticked += 60_000; await act(async () => { again()(); }); await waitFor(() => expect(screen.queryByText(/Sending stopped at/)).toBeNull());
  });
  it("asked to wait: until when and why, without a word of code; Kanbo's own admin hears what to do", async () => {
    const say = (waitWhy: string, more: { until: number } = { until: 20 * 60_000 }) => openPage("/campaigns", {}, (_, t) => { const real = t.backend.mktSetup.bind(t.backend); vi.spyOn(t.backend, "mktSetup").mockImplementation(async () => { const ms = more.until; return { ...(await real()), waitUntil: ms ? new Date(Date.now() + ms).toISOString() : null, waitWhy: ms ? waitWhy : null }; }); });
    for (const [why, words] of [["ACCOUNT_THROTTLED", /asked us to wait\. It carries on by itself after that\.$/], ["NO_ANSWER 3", /isn’t answering\. It carries on by itself after that\.$/], ["ACCOUNT_DAILY_QUOTA_EXCEEDED", /the most it may in one day\. The rest go by themselves after that\.$/], ["ACCOUNT_SUSPENDED", /Kanbo has been told why, and is putting it right\..*nobody gets it twice\.$/]] as const) {
      say(why); const p = await screen.findByText(/^Nothing goes out before \d\d:\d\d/); expect(p.textContent).toMatch(words); expect(p.textContent).not.toMatch(/Amazon|[A-Z]{3}/); cleanup();
    }
    admin.is = true; say("ACCOUNT_SUSPENDED"); expect(await screen.findByText(/^Nothing goes out before \d\d:\d\d.*Open the Amazon SES console/)).toBeInTheDocument(); cleanup(); admin.is = false;
    // once that time has come it's looked at again: over, or longer
    const timers = vi.spyOn(window, "setTimeout"), more = { until: 20 * 60_000 }; say("NO_ANSWER 1", more); await screen.findByText(/^Nothing goes out before/);
    const again = timers.mock.calls.filter(([, ms]) => ms! > 19 * 60_000 && ms! < 21 * 60_000).slice(-1)[0]![0] as () => void;
    more.until = 0; await act(async () => { again(); }); await waitFor(() => expect(screen.queryByText(/^Nothing goes out before/)).toBeNull());
  });
});

describe("the list", () => {
  it("what's going out first, then drafts, then what was sent, newest first, each with what came of it", async () => {
    const { st } = openPage("/campaigns");
    const table = await screen.findByRole("table");
    expect(within(table).getAllByRole("rowheader").map((x) => x.textContent)).toEqual(["Going out", "Drafts", "Sent"]);
    expect(within(table).getAllByRole("link").map((x) => x.textContent)).toEqual(["We’ve missed you", "Open weekend", "New timetable", "First letter from the clay studio", "Members’ evening", "Bring a friend, on us", "What’s on: last month’s letter"]);
    const paused = await rowOf("We’ve missed you"), said = cells(paused);
    expect(said[0]).toContain("Too many addresses don’t work");
    expect(said[1]).toBe("Paused");
    expect(said[4]).toMatch(/^\d,\d{3} of \d,\d{3}$/);
    expect(within(paused).getByRole("progressbar")).toHaveAccessibleName(/^\d,\d{3} of \d,\d{3} people$/);
    // a draft has no numbers: nobody has pressed anything
    expect(cells(await rowOf("New timetable")).slice(4, 7)).toEqual(["–", "–", "–"]);
    // so many, and none of it sent yet
    const soon = cells(await rowOf("Open weekend")); expect(soon[2]).toContain(`${st.campaigns.get(6)!.c.expected} people`); expect(soon.slice(4, 7)).toEqual(["–", "–", "–"]);
    expect(cells(await rowOf("Bring a friend, on us"))[5]).toMatch(/^\d+(\.\d)?%$/);
    expect(screen.queryByText("Monthly letter")).toBeNull();      // a template isn't a campaign
  });
  it("who each is for, in words, with how many once it's known", async () => {
    openPage("/campaigns", {}, (st, t) => { const real = t.backend.mktCampaigns.bind(t.backend); vi.spyOn(t.backend, "mktCampaigns").mockImplementation(async (a) => (await real(a)).map((r) => ({ ...r, audience: st.campaigns.get(r.id)!.c.audience }))); });
    expect(cells(await rowOf("New timetable"))[2]).toBe("Everyone"); expect(cells(await rowOf("We’ve missed you"))[2]).toMatch(/^Clicked nothing in the last 180 days, but not Members[\d,]+ people$/);
    expect(cells(await rowOf("First letter from the clay studio"))[2]).toBe("–");      // nobody chosen yet
  });
  it("its subject reads as it will for somebody, not as the code for a name", async () => {
    openPage("/campaigns", {}, (st) => { st.campaigns.get(8)!.c.subject = "{{first_name|Friend}}, it starts on Monday"; });
    expect(cells(await rowOf("New timetable"))[0]).toContain("Friend, it starts on Monday");
  });
  it("finds one by any of its words, in one brand or all, and says when there's none", async () => {
    openPage("/campaigns");
    await screen.findByRole("table");
    const find = screen.getByRole("searchbox", { name: "Find a campaign" });
    fireEvent.change(find, { target: { value: "friend us" } });
    await waitFor(() => expect(screen.getAllByRole("link", { name: /friend|weekend/i }).map((x) => x.textContent)).toEqual(["Bring a friend, on us"]));
    fireEvent.change(find, { target: { value: "zzz" } });
    expect(await screen.findByText(/Nothing called “zzz”/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show them all" }));
    expect(screen.getByRole("link", { name: "Open weekend" })).toBeInTheDocument();
  });
  it("looks through all of them to find one, not only the page that's here", async () => {
    const { t } = openPage("/campaigns", {}, (st) => { for (let i = 100; i < 170; i++) { const k = structuredClone(st.campaigns.get(8)!); Object.assign(k.c, { id: i, name: `Letter ${i}` }); st.campaigns.set(i, k); } });
    await screen.findByRole("table");
    expect(screen.getAllByRole("link", { name: /^Letter / })).toHaveLength(50);
    expect(screen.queryByRole("link", { name: "Bring a friend, on us" })).toBeNull();
    const asked = vi.spyOn(t.backend, "mktCampaigns");
    fireEvent.change(screen.getByRole("searchbox", { name: "Find a campaign" }), { target: { value: "friend" } });
    expect(await screen.findByRole("link", { name: "Bring a friend, on us" })).toBeInTheDocument();
    expect(asked.mock.calls.length).toBeGreaterThan(1);
  });
  it("shows older ones a page at a time, each once", async () => {
    openPage("/campaigns", {}, (st) => { for (let i = 100; i < 170; i++) { const k = structuredClone(st.campaigns.get(8)!); Object.assign(k.c, { id: i, name: `Letter ${i}` }); st.campaigns.set(i, k); } });
    await user.click(await screen.findByRole("button", { name: "Show older ones" }));
    await waitFor(() => expect(screen.getAllByRole("link", { name: /^Letter / })).toHaveLength(70));
    expect(screen.queryByRole("button", { name: "Show older ones" })).toBeNull();
  });
  it("a copy opens as a draft of its own; a deleted draft is asked about, then gone; what's been sent can't be deleted", async () => {
    const { st } = openPage("/campaigns");
    const menu = async (name: string) => { await user.click(within(await rowOf(name)).getByRole("button", { name: `More for ${name}` })); return within(await screen.findByRole("menu")); };
    expect((await menu("Bring a friend, on us")).queryByRole("menuitem", { name: "Delete" })).toBeNull();
    await user.click(screen.getByRole("menuitem", { name: "Duplicate" }));
    await waitFor(() => expect(at()).toBe("/crm/campaigns/9"));
    expect(st.campaigns.get(9)!.c).toMatchObject({ status: "draft", subject: st.campaigns.get(2)!.c.subject });
    expect(await screen.findByText("This is a copy of “Bring a friend, on us”. Nothing has been sent.")).toBeInTheDocument();
    act(() => window.history.back());
    await waitFor(() => expect(at()).toBe("/crm/campaigns"));
    await user.click((await menu("New timetable")).getByRole("menuitem", { name: "Delete" }));
    const ask = await screen.findByRole("dialog", { name: "Delete “New timetable”?" }); expect(st.campaigns.has(8)).toBe(true);
    // a no leaves it
    await user.click(within(ask).getByRole("button", { name: "Cancel" })); await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull()); await wait(50); expect(st.campaigns.has(8)).toBe(true);
    await user.click((await menu("New timetable")).getByRole("menuitem", { name: "Delete" })); await user.click(within(await screen.findByRole("dialog", { name: "Delete “New timetable”?" })).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(screen.queryByRole("link", { name: "New timetable" })).toBeNull());
    expect(st.campaigns.has(8)).toBe(false);
  });
  it("a list that doesn't load says so, and one that was here stays", async () => {
    openPage("/campaigns", {}, (_, t) => t.backend.failNext("mktCampaigns", new CrmError("OFFLINE", "You’re offline.")));
    expect(await screen.findByText(/Your campaigns didn’t load\. You’re offline\./)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("link", { name: "Open weekend" })).toBeInTheDocument();
  });
});

describe("the first time", () => {
  const nothing = { data: "empty" as const };
  it("says what it's for and the three things to do, the first of them the brand", async () => {
    openPage("/campaigns", nothing);
    expect(await screen.findByRole("heading", { name: "One email, to everybody who’d like it" })).toBeInTheDocument();
    expect(screen.getAllByRole("listitem").map((x) => within(x).getByRole("button").textContent)).toEqual(["Set it up", "Import contacts", "Make the first one"]);
    // one button stands out: the next thing to do
    await waitFor(() => expect(screen.getAllByRole("button").filter((b) => b.dataset.variant === "primary").map((b) => b.textContent)).toEqual(["Set it up"]));
    await user.click(screen.getByRole("button", { name: "Set it up" }));
    expect(at()).toBe("/crm/campaigns/settings");
  });
  it("somebody who only writes isn't sent to settings they can't change", async () => {
    openPage("/campaigns", { ...nothing, campaigns: "write" });
    await screen.findByRole("heading", { name: "One email, to everybody who’d like it" });
    expect(screen.queryByRole("button", { name: "Set it up" })).toBeNull();
    expect(screen.getByText(/ An owner or admin does this\.$/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getAllByRole("button").filter((b) => b.dataset.variant === "primary").map((b) => b.textContent)).toEqual(["Import contacts"]));
    await user.click(screen.getByRole("button", { name: "Import contacts" })); expect(at()).toBe("/crm/campaigns/contacts/import");
  });
  it("with a brand and people there, it's the email that's next", async () => {
    openPage("/campaigns", {}, (st) => st.campaigns.clear());
    expect(await screen.findByRole("button", { name: "Make the first one" })).toHaveAttribute("data-variant", "primary");
    expect(screen.getByText(/^Northwind Studio, from hello@news\.northwind-studio\.example\.$/)).toBeInTheDocument(); expect(screen.queryByRole("button", { name: "Import contacts" })).toBeNull();
  });
});

describe("New campaign", () => {
  it("is a sheet over the list with an address of its own, and closing it goes back to the list", async () => {
    openPage("/campaigns");
    await user.click(await screen.findByRole("button", { name: "New campaign" }));
    expect(at()).toBe("/crm/campaigns/new");
    const sheet = await screen.findByRole("dialog", { name: "New campaign" });
    expect(within(sheet).getByRole("button", { name: /^Monthly letter/ })).toBeInTheDocument();      // a template of their own
    await user.click(within(sheet).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(at()).toBe("/crm/campaigns"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("from scratch: one draft, opened, from the first brand that can send, for nobody yet", async () => {
    const { t, st } = openPage("/campaigns/new"), save = vi.spyOn(t.backend, "mktSaveCampaign");
    const go = await screen.findByRole("button", { name: "Start from scratch" });
    fireEvent.click(go); fireEvent.click(go);
    await waitFor(() => expect(at()).toBe("/crm/campaigns/9"));
    expect(save).toHaveBeenCalledTimes(1);
    expect(st.campaigns.get(9)!.c).toMatchObject({ status: "draft", kind: "once", brandId: 1, design: null, html: null, audience: { include: [], exclude: [] } });
    expect(st.campaigns.get(9)!.c.name).toMatch(/^Campaign, \d+ \w+$/);
  });
  it("HTML from elsewhere starts as an empty paste, not as blocks", async () => {
    const { st } = openPage("/campaigns/new");
    await user.click(await screen.findByRole("button", { name: "Paste HTML" }));
    await waitFor(() => expect(st.campaigns.get(9)?.c.html).toBe(""));
    const line = await screen.findByRole("button", { name: /^Design/ }); expect(line).toHaveTextContent(/no code here yet/); expect(line).not.toHaveTextContent(/was pasted in/);
  });
  it("from Canva: an email comes in whole, called what it's called there, and anything else as a picture for each page", async () => {
    await servePictures(); const { t, st } = openPage("/campaigns/new"), choose = async (name: RegExp) => { await user.click(await screen.findByRole("button", { name: "Choose from Canva" })); await user.click(await screen.findByRole("button", { name })); };
    void t.backend.mktCanvaStart(); await choose(/^January news/); await waitFor(() => expect(at()).toBe("/crm/campaigns/9"), { timeout: 4_000 });
    const { c } = st.campaigns.get(9)!; expect(c).toMatchObject({ status: "draft", name: expect.stringMatching(/^January news, \d+ \w+$/), design: null }); expect(c.html).toMatch(/^<!-- kanbo-from canva DAFexample01 1 /); expect(await screen.findByRole("button", { name: /^Design/ })).toHaveTextContent("“January news”, made in Canva");
    cleanup(); openPage("/campaigns/new", {}, (_, t) => { void t.backend.mktCanvaStart(); }); await choose(/^Open weekend poster/); await user.click(await screen.findByRole("button", { name: "Page 1" })); await user.click(screen.getByRole("button", { name: "Page 3" })); await user.click(screen.getByRole("button", { name: "Bring in 2 pages" })); await waitFor(() => expect(at()).toBe("/crm/campaigns/9"), { timeout: 4_000 });
  }, 12_000);
  it("one with a very long name there is a draft here all the same", async () => {
    await servePictures(); const { t, st } = openPage("/campaigns/new"); void t.backend.mktCanvaStart(); vi.spyOn(t.backend, "mktCanvaDesigns").mockResolvedValue({ rows: [{ id: "DAFexample02", title: `A${"🍵".repeat(100)}`, kind: "picture", pages: 1, look: null, changedAt: "2026-12-01T10:00:00Z" }], next: null }); vi.spyOn(t.backend, "mktCanvaDesign").mockRejectedValue(new Error("not now"));
    await user.click(await screen.findByRole("button", { name: "Choose from Canva" })); await user.click(await screen.findByRole("button", { name: /^A🍵/ })); await waitFor(() => expect(at()).toBe("/crm/campaigns/9"), { timeout: 4_000 }); expect(st.campaigns.get(9)!.c.name).toMatch(/^A🍵{89}, \d+ \w+$/u);
  }, 8_000);
  it("stopped, or closed, while the draft is being saved: there's no campaign afterwards, and nobody is taken to one", async () => {
    for (const how of ["Stop", "Close"]) {
      await servePictures(); const { t, st } = openPage("/campaigns/new"); void t.backend.mktCanvaStart(); await user.click(await screen.findByRole("button", { name: "Choose from Canva" })); const held = t.backend.hold("mktSaveCampaign"); await user.click(await screen.findByRole("button", { name: /^New year offer/ })); await act(async () => { await held.reached; });
      await user.click(within(screen.getByRole("dialog", { name: "Choose from Canva" })).getByRole("button", { name: how })); await act(async () => { held.release(); }); await wait(60); expect(at(), how).toBe("/crm/campaigns/new"); expect(st.campaigns.has(9), how).toBe(false); cleanup();
    }
  }, 12_000);
  it("a design that came in but couldn't be saved is still there: Try again doesn't ask Canva once more", async () => {
    await servePictures(); const { t, st } = openPage("/campaigns/new"); void t.backend.mktCanvaStart(); await user.click(await screen.findByRole("button", { name: "Choose from Canva" })); t.backend.failNext("mktSaveCampaign", new CrmError("OFFLINE", "You’re offline.")); const file = vi.spyOn(t.backend, "mktCanvaFile");
    await user.click(await screen.findByRole("button", { name: /^New year offer/ })); expect(await screen.findByRole("heading", { name: "“New year offer” didn’t come in" }, { timeout: 4_000 })).toBeInTheDocument(); expect(st.campaigns.has(9)).toBe(false); await user.click(screen.getByRole("button", { name: "Try again" })); await waitFor(() => expect(at()).toBe("/crm/campaigns/9")); expect(file).toHaveBeenCalledTimes(1); expect(st.campaigns.get(9)!.c.design!.blocks).toMatchObject([{ type: "image", canva: { id: "DAFexample02", page: 1, title: "New year offer" } }]);
  }, 12_000);
  it("from a template: a draft with a name of its own; the template stays as it was", async () => {
    const { st } = openPage("/campaigns/new"), was = structuredClone(st.campaigns.get(3)!.c);
    await user.click(await screen.findByRole("button", { name: /^Monthly letter/ }));
    await waitFor(() => expect(at()).toBe("/crm/campaigns/9"));
    expect(st.campaigns.get(9)!.c).toMatchObject({ kind: "once", status: "draft", subject: was.subject, design: was.design });
    expect(st.campaigns.get(9)!.c.name).toMatch(/^Monthly letter, \d+ \w+$/);
    expect(st.campaigns.get(3)!.c).toEqual(was);
  });
  it("your own templates are in their place when it opens, and one kept a moment ago is among them", async () => {
    const { t } = openPage("/campaigns"), real = t.backend.mktCampaigns.bind(t.backend); await rowOf("New timetable"); await wait(20);
    const ask = vi.spyOn(t.backend, "mktCampaigns").mockImplementation(() => new Promise(() => { /* never */ })), open = async () => { await user.click(screen.getByRole("button", { name: "New campaign" })); return within(await screen.findByRole("dialog", { name: "New campaign" })); };
    const first = await open(); expect(first.getByRole("button", { name: /^Monthly letter/ })).toBeInTheDocument(); await user.click(first.getByRole("button", { name: "Close" })); ask.mockImplementation(real);
    await user.click(screen.getByRole("button", { name: "More for Bring a friend, on us" })); await user.click(await screen.findByRole("menuitem", { name: "Keep as a template" })); await screen.findByText(/Kept as a template/);
    expect(await (await open()).findByRole("button", { name: /^Bring a friend, on us/ })).toBeInTheDocument();
  });
  it("from an earlier one", async () => {
    const { st } = openPage("/campaigns/new");
    await user.click(await screen.findByRole("button", { name: "Copy an earlier one" }));
    await user.click(await screen.findByRole("option", { name: /Bring a friend, on us/ }));
    await waitFor(() => expect(at()).toBe("/crm/campaigns/9"));
    expect(st.campaigns.get(9)!.c).toMatchObject({ status: "draft", subject: st.campaigns.get(2)!.c.subject, audience: st.campaigns.get(2)!.c.audience });
  });
  it("however many there have been since, the first one is there to copy", async () => {
    openPage("/campaigns/new", {}, (st) => { for (let i = 100; i < 210; i++) { const k = structuredClone(st.campaigns.get(8)!); Object.assign(k.c, { id: i, name: `Letter ${i}` }); st.campaigns.set(i, k); } });
    await user.click(await screen.findByRole("button", { name: "Copy an earlier one" })); const pop = within(await screen.findByRole("dialog", { name: "Copy an earlier one" }));
    fireEvent.change(pop.getByPlaceholderText("Find a campaign"), { target: { value: "friend" } });
    expect(await pop.findByRole("option", { name: /Bring a friend, on us/ })).toBeInTheDocument();
  });
  it("one that wasn't made says so and leaves everything there to press again", async () => {
    const { t, st } = openPage("/campaigns/new");
    await screen.findByRole("button", { name: "Start from scratch" });
    t.backend.failNext("mktSaveCampaign", new CrmError("OFFLINE", "You’re offline."));
    await user.click(screen.getByRole("button", { name: "Start from scratch" }));
    expect(await screen.findByText(/You’re offline\./)).toBeInTheDocument();
    expect(at()).toBe("/crm/campaigns/new");
    await user.click(screen.getByRole("button", { name: "Start from scratch" }));
    await waitFor(() => expect(at()).toBe("/crm/campaigns/9"));
    expect([...st.campaigns.keys()].filter((n) => n > 8)).toEqual([9]);
  });
  it("starts from ours too, in the brand that's chosen", async () => {
    const { st } = openPage("/campaigns/new");
    const sheet = await screen.findByRole("dialog", { name: "New campaign" }), ours = within(sheet).getByRole("heading", { name: "Or start from one of these" }).parentElement!;
    await user.click(within(sheet).getByRole("button", { name: "Brand: Northwind Studio" }));
    await user.click(await screen.findByRole("option", { name: "Northwind Clay" }));
    await user.click(within(ours).getAllByRole("button")[0]!);
    await waitFor(() => expect(at()).toBe("/crm/campaigns/9"));
    expect(st.campaigns.get(9)!.c.brandId).toBe(2);
    expect(st.campaigns.get(9)!.c.design!.blocks.length).toBeGreaterThan(2);
  });
});
