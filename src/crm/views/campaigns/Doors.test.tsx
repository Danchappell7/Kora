/* Where people came in: files that can be taken back, and other systems with a key that's shown once. */
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ContactSource } from "../../../../supabase/functions/_shared/campaigns/types";
import { loadAllChunks } from "../../../lib/lazyLoad";
import { CrmError } from "../../data/backend";
import type { CampaignsState } from "../../data/demoCampaigns";
import { user } from "../email/testUser";
import { doorAddress, doorLetter, exampleRequest } from "./Doors";
import { openPage } from "./testPage";

const copied = vi.fn(async (_text: string) => undefined);
beforeAll(loadAllChunks, 60_000);
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); copied.mockReset().mockResolvedValue(undefined); Object.defineProperty(navigator, "clipboard", { value: { writeText: copied }, configurable: true }); Element.prototype.scrollIntoView = vi.fn(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); window.history.replaceState({}, "", "/"); });
const NOW = new Date("2026-12-29T10:00:00.123Z"), KEY = "kmk_abcdefghijklmnopqrstuvwxyz";
const part = async (name: string) => within(await screen.findByRole("region", { name }));
const row = async (region: string, name: string) => (await part(region)).getByText(name, { selector: "strong" }).closest("li")!;
const ask = async (name: RegExp) => within(await screen.findByRole("dialog", { name }));
const press = (name: string | RegExp) => user.click(screen.getByRole("button", { name }));
const source = (st: CampaignsState, x: Partial<ContactSource> & { id: number }) => { const like = [...st.sources.values()].find((s) => s.kind === "file" && s.means === "people")!; st.sources.set(x.id, { ...like, offAt: null, ...x }); };

describe("the files", () => {
  it("say what came in and how those people agreed", async () => {
    openPage("/campaigns/settings"); expect(await row("Imported files", "Unsubscribed.csv")).toHaveTextContent(/People who unsubscribed · Northwind Studio.*19 unsubscribed.*2 weren’t an address, or were in it twice/); expect(await row("Imported files", "Clay evenings.xlsx")).toHaveTextContent(/Customers · Northwind Clay.*1 wasn’t an address, or was in it twice/);
    // the noes aren't something to take back
    expect(within(await row("Imported files", "Unsubscribed.csv")).queryByRole("button")).toBeNull();
  });
  it("one is taken back only after saying what that does, and then says what it did", async () => {
    const { st } = openPage("/campaigns/settings"), li = await row("Imported files", "Clay evenings.xlsx"), id = [...st.sources.values()].find((s) => s.name === "Clay evenings.xlsx")!.id;
    const yes = () => [...st.contacts.values()].filter((c) => c.consents.get(2)?.status === "subscribed" && c.consents.get(2)?.sourceId === id).length; expect(yes()).toBeGreaterThan(0);
    await user.click(within(li).getByRole("button", { name: "Take it back" })); const q = await ask(/^Take back “Clay evenings\.xlsx”/); expect(q.getByText(/^It subscribed 79 people to Northwind Clay\. Once it’s taken back they get nothing from Northwind Clay, unless they’ve agreed on their own preferences page since\. They stay in Contacts\. Whoever has unsubscribed stays unsubscribed\.$/)).toBeInTheDocument(); await user.click(q.getByRole("button", { name: "Cancel" })); expect(yes()).toBeGreaterThan(0);
    const people = st.contacts.size; await user.click(within(li).getByRole("button", { name: "Take it back" })); await user.click((await ask(/^Take back/)).getByRole("button", { name: "Take it back" }));
    expect(await screen.findByText(/^Taken back\. \d+ people can’t get emails from Northwind Clay any more\.$/)).toBeInTheDocument(); expect(yes()).toBe(0); expect(st.contacts.size).toBe(people); await waitFor(async () => expect(await row("Imported files", "Clay evenings.xlsx")).toHaveTextContent("Taken back"));
  });
  it("one that's only partly in shows whatever its place in the list, because nothing goes out until it's dealt with", async () => {
    openPage("/campaigns/settings", {}, (st) => { for (let i = 0; i < 7; i++) source(st, { id: 900 + i, name: `Later ${i}.csv` }); source(st, { id: 1, name: "Half.csv", brandId: 1, rowsTotal: 50_000, rowsDone: 18_000, createdAt: "2026-01-01T00:00:00Z" }); });
    const li = await row("Imported files", "Half.csv"); expect(li).toHaveTextContent("Only 18,000 of its 50,000 rows are in, so nothing goes out for Northwind Studio until it’s finished or taken back."); expect(within(li).getByRole("button", { name: "Take it back" })).toBeInTheDocument();
    expect((await part("This month")).getByText(/“Half\.csv” is only partly in/)).toBeInTheDocument(); expect((await part("Imported files")).queryByText("Unsubscribed.csv")).toBeNull(); await press(/^Show \d+ more$/); expect((await part("Imported files")).getByText("Unsubscribed.csv")).toBeInTheDocument();
  });
  it("a list of people who've unsubscribed that's half in holds up every brand, and says so; whoever began it can take it back, and nobody else but an admin", async () => {
    const half = (st: CampaignsState, me: string) => { source(st, { id: 960, name: "Left.csv", means: "said_no", basis: null, brandId: 2, rowsTotal: 900, rowsDone: 400, createdBy: me }); source(st, { id: 961, name: "Theirs.csv", brandId: 1, rowsTotal: 900, rowsDone: 400, createdBy: "somebody" }); };
    const { st } = openPage("/campaigns/settings", { campaigns: "write", role: "member" }, (s, t) => half(s, t.backend.space.me.id)), li = await row("Imported files", "Left.csv");
    expect(li).toHaveTextContent("Only 400 of its 900 rows are in, so nothing goes out until it’s finished or taken back."); expect(within(await row("Imported files", "Theirs.csv")).queryByRole("button")).toBeNull();
    await user.click(within(li).getByRole("button", { name: "Take it back" })); await user.click((await ask(/^Take back “Left\.csv”/)).getByRole("button", { name: "Take it back" })); await waitFor(() => expect(st.sources.get(960)!.offAt).toBeTruthy());
  });
  it("one that was given up half way holds nothing up once it's taken back", async () => {
    openPage("/campaigns/settings", {}, (st) => { source(st, { id: 950, name: "Half.csv", brandId: 1, rowsTotal: 50_000, rowsDone: 18_000, offAt: "2026-12-02T00:00:00Z" }); });
    const li = await row("Imported files", "Half.csv"); expect(li).toHaveTextContent("Taken back"); expect(li).not.toHaveTextContent("rows are in"); expect(within(li).queryByRole("button")).toBeNull(); expect((await part("This month")).queryByText(/partly in/)).toBeNull();
  });
  it("says why when it isn't taken back", async () => {
    const { t } = openPage("/campaigns/settings"), li = await row("Imported files", "Clay evenings.xlsx"); t.backend.failNext("mktUndoSource", new CrmError("OFFLINE", "You’re offline.")); await user.click(within(li).getByRole("button", { name: "Take it back" })); await user.click((await ask(/^Take back/)).getByRole("button", { name: "Take it back" })); expect(await screen.findByText("You’re offline.")).toBeInTheDocument(); expect(li).not.toHaveTextContent("Taken back");
  });
});

describe("the example for another system", () => {
  const fields = [{ key: "home_studio", label: "Home studio", type: "text" as const }];
  const body = (t: string) => JSON.parse(/-d '([\s\S]*)'$/.exec(t)![1]!) as { contacts: Record<string, unknown>[] };
  it("is a request that works as it is: one yes and one no, to an address nobody has", () => {
    const t = exampleRequest(KEY, fields, NOW); expect(t).toContain(`curl -X POST '${doorAddress()}'`); expect(t).toContain(`'Authorization: Bearer ${KEY}'`); expect(doorAddress()).toMatch(/^https:\/\/[^/]+\/functions\/v1\/campaigns\?action=in$/);
    const { contacts } = body(t); expect(contacts).toEqual([{ email: "ada@acme.example", first: "Ada", last: "Lovelace", at: "2026-12-29T10:00:00Z", attrs: { home_studio: "Leeds" } }, { email: "grace@acme.example", no: true }]); expect(contacts.every((c) => /\.example$/.test(String(c.email)))).toBe(true);
    expect(body(exampleRequest(KEY, [], NOW)).contacts[0]).not.toHaveProperty("attrs"); for (const [type, want] of [["number", 12], ["date", "2026-04-03"], ["checkbox", true]] as const) expect(body(exampleRequest(KEY, [{ key: "x", label: "X", type }], NOW)).contacts[0]!.attrs).toEqual({ x: want });
  });
  it("comes with everything somebody needs to know", () => {
    const t = doorLetter(KEY, fields, NOW); for (const x of [`Address: ${doorAddress()}\n`, `Key: ${KEY}\n`, "The key is a password", "- no:", "- was:", "home_studio (Home studio)", "1,000 people at a time", "2,000 new people a day", "If it’s 429 or 503, some of them aren’t.", "send the same again", "If it’s anything else, its message says what’s wrong."]) expect(t).toContain(x); expect(doorLetter(KEY, [], NOW)).not.toContain("your own columns");
  });
});

describe("connecting one", () => {
  const start = async (...more: [Parameters<typeof openPage>[1]?, Parameters<typeof openPage>[2]?]) => { const p = openPage("/campaigns/settings", ...more); await part("Other systems"); await press("Connect one"); await screen.findByRole("dialog", { name: "Connect another system" }); return p; };
  const fill = async (basis = /^They asked for it/) => { fireEvent.change(screen.getByRole("textbox", { name: "What is it?" }), { target: { value: "The website" } }); fireEvent.change(screen.getByRole("combobox", { name: "Which brand are they for?" }), { target: { value: "1" } }); await user.click(screen.getByRole("radio", { name: basis })); fireEvent.change(screen.getAllByRole("textbox").slice(-1)[0]!, { target: { value: "Yes, email me the news." } }); };
  it("wants to know what it is, for whom, why they may be written to, and the proof", async () => {
    const { t } = await start(), make = vi.spyOn(t.backend, "mktNewDoor"); await press("Make its key");
    for (const x of ["Give it a name, so you know it later.", "Choose the brand they’re for.", "Choose one. If none of them is true, you may not write to these people.", "Write down what they read when they agree. It’s your proof."]) expect(screen.getByText(x)).toBeInTheDocument(); await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "What is it?" }))); expect(make).not.toHaveBeenCalled();
    // what each of them means names the brand that's been chosen: a sister company's customers aren't its own
    const customers = () => screen.getByRole("radio", { name: /^They’re customers/ }).closest("label")!; expect(customers()).toHaveTextContent(/The brand took their address itself.*even a sister company’s\./); fireEvent.change(screen.getByRole("combobox", { name: "Which brand are they for?" }), { target: { value: "2" } }); expect(customers()).toHaveTextContent("Northwind Clay took their address itself");
    // nothing is chosen for them: that would be a claim nobody made
    expect(within(screen.getByRole("dialog")).getAllByRole("radio").every((r) => !(r as HTMLInputElement).checked)).toBe(true);
    await user.click(screen.getByRole("radio", { name: /^They’re companies/ })); expect(screen.getByRole("textbox", { name: "Where do the addresses come from?" })).toBeInTheDocument();
  });
  it("shows its key once, with an example that has it in, and asks before it's gone for good", async () => {
    const { st } = await start(); await fill(); await press("Make its key"); const box = await screen.findByRole("textbox", { name: "The key" }), key = (box as HTMLInputElement).value; expect(key).toMatch(/^kmk_/);
    const made = [...st.sources.values()].find((s) => s.name === "The website")!; expect(made).toMatchObject({ kind: "door", brandId: 1, basis: "consent", told: "Yes, email me the news." }); expect(screen.getByLabelText("An example request")).toHaveTextContent(`Bearer ${key}`);
    await press("Done"); await user.click((await ask(/^Close without copying the key/)).getByRole("button", { name: "Go back" })); expect(screen.getByRole("textbox", { name: "The key" })).toHaveValue(key);
    await press("Copy the key"); expect(copied).toHaveBeenLastCalledWith(key); await press("Done"); await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // it's on the page, without its key
    expect(await row("Other systems", "The website")).toHaveTextContent("Not used yet"); expect(document.body.textContent).not.toContain(key);
  });
  it("isn't taken for copied when the browser refused", async () => {
    await start(); await fill(); await press("Make its key"); await screen.findByRole("textbox", { name: "The key" }); copied.mockRejectedValue(new Error("no")); await press("Copy the key"); expect(await screen.findByText(/Your browser didn’t allow copying/)).toBeInTheDocument(); await press("Done"); expect(await ask(/^Close without copying the key/)).toBeTruthy();
  });
  it("stays open with why when it isn't made, and makes only one however often it's pressed", async () => {
    const { t, st } = await start(), n = st.sources.size; await fill(/^They’re customers/); t.backend.failNext("mktNewDoor", new CrmError("OFFLINE", "You’re offline.")); await press("Make its key"); const said = await screen.findByText("You’re offline."); expect((vi.mocked(Element.prototype.scrollIntoView).mock.contexts as Element[]).some((x) => x.contains(said) && x.textContent === "You’re offline.")).toBe(true); expect(st.sources.size).toBe(n);
    const hold = t.backend.hold("mktNewDoor"), button = screen.getByRole("button", { name: "Make its key" }); fireEvent.click(button); fireEvent.click(button); fireEvent.submit(document.querySelector("form.kcx-form")!); hold.release(); await screen.findByRole("textbox", { name: "The key" }); expect(st.sources.size).toBe(n + 1);
  });
  it("needs a brand first", async () => {
    const { t } = await start({}, (st) => { st.brands.clear(); }), make = vi.spyOn(t.backend, "mktNewDoor"); expect(screen.getByText("Add a brand first: people always agree to hear from somebody.")).toBeInTheDocument(); expect(screen.getByRole("button", { name: "Make its key" })).toBeDisabled(); fireEvent.submit(document.querySelector("form.kcx-form")!); expect(make).not.toHaveBeenCalled();
  });
});

describe("turning one off", () => {
  it("asks, because it can't be turned on again, and what came in stays", async () => {
    const { st } = openPage("/campaigns/settings"), li = await row("Other systems", "Booking system"), n = st.contacts.size; await user.click(within(li).getByRole("button", { name: "Turn it off" })); const q = await ask(/^Turn off “Booking system”/); expect(q.getByText(/nobody who unsubscribes there is unsubscribed here/)).toBeInTheDocument();
    await user.click(q.getByRole("button", { name: "Turn it off" })); expect(await screen.findByText("“Booking system” is turned off.")).toBeInTheDocument(); expect([...st.sources.values()].find((s) => s.name === "Booking system")!.offAt).toBeTruthy(); expect(st.contacts.size).toBe(n);
    await waitFor(async () => expect((await part("Other systems")).queryByText("Booking system")).toBeNull()); await press("Show one that’s turned off"); expect(await row("Other systems", "Booking system")).toHaveTextContent("Turned off");
  });
  it("isn't for somebody who may only write", async () => { openPage("/campaigns/settings", { campaigns: "write", role: "member" }); expect(within(await row("Other systems", "Booking system")).queryByRole("button")).toBeNull(); expect(screen.queryByRole("button", { name: "Connect one" })).toBeNull(); expect(screen.queryByRole("button", { name: "Take it back" })).toBeNull(); });
});
