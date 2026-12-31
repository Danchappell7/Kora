/* Settings, the last wave: forms, opt-outs, your own keep-out list, signatures, what the AI knows, look-ups, naming, call templates, kinds of activity, handing over. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { CrmRoute } from "../../contracts";
import type { Attribute, OptOut } from "../../../../supabase/functions/_shared/crm/types";
import { CrmError } from "../../data/backend";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { crmPath, useCrmRoute } from "../../router";
import { OverlaysProvider } from "../../shell/overlays";
import { AccessEditor } from "./AccessEditor";
import { choicesFrom } from "./ActivityKinds";
import { FORM_MOST, formOf, planOf } from "./formModel";
import { namings, traces } from "./HandOver";
import { yearsBack } from "./Mailbox";
import { toEditor, toStored } from "../record/noteBody";
import { SettingsPage } from "./SettingsPage";
import { signaturesOf, wordsOf } from "./signatures";

type At = Extract<CrmRoute, { page: "settings" }>;
let crm: TestCrm;
function Here() { const r = useCrmRoute(); return r.page === "settings" ? <SettingsPage route={r} /> : <h1>Elsewhere: {r.page}</h1>; }
async function open(route: Omit<At, "page">, heading: string | RegExp) {
  window.history.replaceState({}, "", crmPath({ page: "settings", ...route }));
  render(<crm.Wrapper><OverlaysProvider idle={false}><Here /></OverlaysProvider></crm.Wrapper>);
  await screen.findByRole("heading", { level: 1, name: heading });
}
const boot = () => crm.backend.boot(crm.workspaceId);
const press = (name: string | RegExp, box: Pick<typeof screen, "getByRole"> = screen) => fireEvent.click(box.getByRole("button", { name }));
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const settle = () => act(async () => { await crm.flush(); });
const myBox = async () => { const b = await boot(); return b.mailboxes.find((m) => m.address === "daniel@foundrise.example")!; };
beforeEach(() => { crm = makeTestCrm(); });
afterEach(() => { vi.restoreAllMocks(); window.history.replaceState({}, "", "/"); });

describe("a form's plan", () => {
  const a = (id: string, more: Partial<Attribute> = {}) => ({ id, title: id, slug: id, type: "text", objectId: "o", listId: null, archived: false, required: false, system: false, config: {}, ...more }) as unknown as Attribute;
  const list = [a("one"), a("two"), a("three", { required: true }), a("sum", { type: "formula" })];
  it("keeps the order, puts what it doesn't name under more details, and leaves hidden ones out", () => {
    const p = planOf({ attrs: [{ id: "two" }, { id: "one", hidden: true }, { id: "three" }] }, [...list, a("four")]);
    expect([p.ask, p.rest, p.out].map((xs) => xs.map((x) => x.id))).toEqual([["two", "three"], ["four"], ["one"]]);
  });
  it("never drops a required one, or one that starts filled in", () => {
    expect(planOf({ attrs: [{ id: "three", hidden: true }] }, list).ask.map((x) => x.id)).toEqual(["three"]);
    expect(planOf({ attrs: [{ id: "two" }] }, list).ask.map((x) => x.id)).toEqual(["two", "three"]);
    expect(planOf({ attrs: [{ id: "two", hidden: true }] }, list, { two: "x" }).ask.map((x) => x.id)).toContain("two");
  });
  it("saves no more than the database keeps", () => { expect(formOf(Array.from({ length: 250 }, (_, i) => ({ id: String(i) })), []).attrs).toHaveLength(FORM_MOST); });
});

describe("the new record form", () => {
  const form = async () => (await boot()).objects.find((o) => o.slug === "companies")!.form;
  it("asks for one more, leaves the rest out, and goes back to the usual", async () => {
    await open({ section: "objects", id: "companies", sub: "form" }, "Companies");
    const off = within(screen.getByRole("list", { name: "Not asked at first" })).getAllByRole("switch");
    const name = off[0]!.getAttribute("aria-label")!.replace("Ask for ", "");
    fireEvent.click(off[0]!);
    const id = (await boot()).attributes.find((a) => a.title === name && a.objectId === crm.object("companies").id)!.id;
    await waitFor(async () => expect((await form())?.attrs.slice(-1)[0]).toEqual({ id }));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Leave them out" }));
    await waitFor(async () => expect((await form())?.attrs.some((x) => x.hidden)).toBe(true));
    await settle();
    press("Go back to the usual form");
    await waitFor(async () => expect(await form()).toBeNull());
  });
  it("won't let go of the name", async () => {
    await open({ section: "objects", id: "companies", sub: "form" }, "Companies");
    expect((screen.getByRole("switch", { name: "Ask for Name" }) as HTMLButtonElement).disabled).toBe(true);
  });
  it("puts it back when it couldn't be saved", async () => {
    await open({ section: "objects", id: "companies", sub: "form" }, "Companies");
    vi.spyOn(crm.backend, "saveObject").mockRejectedValue(new CrmError("CRM_FORBIDDEN", "Only people with full access can do that."));
    const before = screen.getAllByRole("switch", { checked: true }).length;
    fireEvent.click(within(screen.getByRole("list", { name: "Not asked at first" })).getAllByRole("switch")[0]!);
    expect(screen.getAllByRole("switch", { checked: true })).toHaveLength(before + 1);
    expect(await screen.findByText("Only people with full access can do that.")).toBeTruthy();
    await waitFor(() => expect(screen.getAllByRole("switch", { checked: true })).toHaveLength(before));
  });
});

describe("people who opted out", () => {
  it("opts out the person whose address was pasted, never somebody else, and shows the pieces it can't use", async () => {
    await open({ section: "email", id: "opt-outs" }, "People who opted out");
    fireEvent.click((await screen.findAllByRole("button", { name: "Add people" }))[0]!);
    type("Email addresses", "Aoife O'Brien <Aoife.O'Brien@acme.example>, o'neill@acme.example\nnot-one@\nnot@one");
    expect(screen.getByText("2 addresses found. Left out: not-one@, not@one.")).toBeTruthy();
    press("Add 2");
    expect(await screen.findByText("o'neill@acme.example")).toBeTruthy();
    const out = (await crm.backend.optOuts()).map((o) => o.email);
    expect(out).toEqual(expect.arrayContaining(["aoife.o'brien@acme.example", "o'neill@acme.example"])); expect(out).not.toContain("neill@acme.example"); expect(out).not.toContain("brien@acme.example");
  });
  it("adds many, finds one and takes it off again after asking", async () => {
    await open({ section: "email", id: "opt-outs" }, "People who opted out");
    fireEvent.click((await screen.findAllByRole("button", { name: "Add people" }))[0]!);
    type("Email addresses", "one@old.example\ntwo@old.example two@old.example");
    press("Add 2");
    expect(await screen.findByText("one@old.example")).toBeTruthy();
    type("Find an address", "two@");
    await waitFor(() => expect(screen.queryByText("one@old.example")).toBeNull());
    press("Let two@old.example be emailed again");
    fireEvent.click(await screen.findByRole("button", { name: "Let them be emailed" }));
    await waitFor(async () => expect((await crm.backend.optOuts()).map((o) => o.email)).not.toContain("two@old.example"));
  });
  it("never offers to undo what somebody chose themselves", async () => {
    vi.spyOn(crm.backend, "optOuts").mockResolvedValue([{ email: "gone@x.example", at: "2026-12-01T10:00:00Z", reason: "link", by: null }]);
    await open({ section: "email", id: "opt-outs" }, "People who opted out");
    expect(await screen.findByText("gone@x.example")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Let gone@/ })).toBeNull();
    expect(screen.getByTitle("They asked not to be emailed, so only they can change that.")).toBeTruthy();
  });
  it("goes on to older ones until there are no more, past a page where many share a moment", async () => {
    const at = (i: number) => (i < 150 ? "2026-12-02T10:00:00Z" : new Date(Date.UTC(2026, 11, 1) - i * 1000).toISOString());
    const all: OptOut[] = Array.from({ length: 800 }, (_, i) => ({ email: `p${i}@x.example`, at: at(i), reason: "hand", by: null }));
    // as the database answers: 500 at most, and never half of the ones that share a moment
    vi.spyOn(crm.backend, "optOuts").mockImplementation(async (q) => { const rows = all.filter((x) => !q?.before || x.at < q.before), end = Math.min(q?.limit ?? 100, 500), last = rows[end - 1]?.at; return rows.filter((x, i) => i < end || x.at === last); });
    await open({ section: "email", id: "opt-outs" }, "People who opted out");
    fireEvent.click(await screen.findByRole("button", { name: "Show more" }));
    await screen.findByText("p649@x.example");
    await waitFor(() => expect(screen.getByRole("button", { name: "Show more" })).toHaveProperty("disabled", false));
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    await screen.findByText("p799@x.example");
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
    expect(screen.getAllByText(/@x\.example$/)).toHaveLength(800);
  });
  it("sends a long list in thousands and says how far it got", async () => {
    vi.spyOn(crm.backend, "optOuts").mockResolvedValue([]);
    const add = vi.spyOn(crm.backend, "addOptOuts").mockResolvedValueOnce({ added: 1000 }).mockRejectedValueOnce(new Error("Kanbo can't be reached."));
    await open({ section: "email", id: "opt-outs" }, "People who opted out");
    expect(await screen.findByText("Nobody has opted out")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Add people" })[0]!);
    type("Email addresses", Array.from({ length: 1200 }, (_, i) => `p${i}@x.example`).join("\n"));
    press("Add 1,200");
    expect(await screen.findByText(/1,000 people went in, then it stopped. Kanbo can't be reached./)).toBeTruthy();
    expect(add.mock.calls.map(([e]) => e.length)).toEqual([1000, 200]);
  });
  it("says when the list won't load", async () => {
    vi.spyOn(crm.backend, "optOuts").mockRejectedValue(new Error("Kanbo can't be reached."));
    await open({ section: "email", id: "opt-outs" }, "People who opted out");
    expect(await screen.findByText(/Kanbo can't be reached./)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });
});

describe("your mailbox", () => {
  const show = async () => { await open({ section: "email" }, "Email and calendar"); await settle(); fireEvent.click(await screen.findByRole("button", { name: "daniel@foundrise.example" })); return myBox(); };
  it("keeps its own list, and takes out what's here once asked", async () => {
    const box = await show();
    const save = vi.spyOn(crm.backend, "saveMailbox");
    const field = await screen.findByLabelText("Keep out of this mailbox: an address or website");
    expect(screen.queryByRole("button", { name: "Remove what's already here" })).toBeNull();
    fireEvent.change(field, { target: { value: "mum@home.example" } });
    fireEvent.keyDown(field, { key: "Enter" });
    fireEvent.click(await screen.findByRole("button", { name: "Remove what's already here" }));
    fireEvent.click(await screen.findByRole("button", { name: "Take it out" }));
    await waitFor(() => expect(save).toHaveBeenLastCalledWith({ id: box.id, mailAccountId: box.mailAccountId, blockList: ["mum@home.example"], removeFiled: true }));
  });
  it("never says somebody is kept out when the list didn't take", async () => {
    await show();
    const real = crm.backend.saveMailbox.bind(crm.backend);
    vi.spyOn(crm.backend, "saveMailbox").mockImplementation(async (m) => ({ ...(await real({ id: m.id, mailAccountId: m.mailAccountId })), blockList: [] }));
    const field = await screen.findByLabelText("Keep out of this mailbox: an address or website") as HTMLInputElement;
    fireEvent.change(field, { target: { value: "mum@home.example" } }); fireEvent.keyDown(field, { key: "Enter" });
    expect(await screen.findByText("The list didn't save. Try again.")).toBeTruthy();
    expect(field.value).toBe("mum@home.example");
    expect(screen.queryByText("mum@home.example")).toBeNull();
  });
  it("checking for new email says how that went: done, still on its first read, or Google wasn't there to ask", async () => {
    const box = await show(), check = vi.spyOn(crm.backend, "syncMailbox"), ask = async () => { press("Check for new email now"); await settle(); };
    check.mockResolvedValueOnce({ ...box, progress: 35, olderTo: null, lastSyncAt: null }); await ask();
    expect(await screen.findByText(`Kanbo is still reading ${box.address} for the first time: 35% so far. Emails show as they're found.`)).toBeInTheDocument();
    // Google wasn't there: when it was last checked hasn't moved. This page was opened a check ago, and the server writes the same moment its own way
    const checked = "2026-12-28T09:30:00.250000Z", real = crm.backend.boot.bind(crm.backend);
    vi.spyOn(crm.backend, "boot").mockImplementation(async (w) => { const b = await real(w); return { ...b, mailboxes: b.mailboxes.map((m) => (m.id === box.id ? { ...m, lastSyncAt: checked } : m)) }; });
    check.mockResolvedValueOnce({ ...box, lastSyncAt: "2026-12-28T09:30:00.25+00:00" }); await ask();
    expect(await screen.findByText(`Kanbo couldn't finish checking ${box.address} just now. It looks again every few minutes.`)).toBeInTheDocument();
    expect(screen.queryByText(/is up to date/)).toBeNull();
    // while older email comes in, new email does too
    check.mockResolvedValueOnce({ ...box, progress: 60, olderTo: "2020-01-01", lastSyncAt: new Date().toISOString() }); await ask();
    expect(await screen.findByText(`${box.address} is up to date`)).toBeInTheDocument(); expect(check).toHaveBeenCalledTimes(3);
  });
  it("and when it turns out that its sign-in has run out, the row says so, with the way to connect it again", async () => {
    const box = await show(), LOST = "Kanbo lost its connection to this mailbox. Connect it again in Mail, then carry on.", real = crm.backend.boot.bind(crm.backend), it = { lost: false };
    vi.spyOn(crm.backend, "boot").mockImplementation(async (w) => { const b = await real(w); return { ...b, mailboxes: b.mailboxes.map((m) => (m.id === box.id && it.lost ? { ...m, error: LOST } : m)) }; });
    vi.spyOn(crm.backend, "syncMailbox").mockImplementation(async () => { it.lost = true; throw new CrmError("UNKNOWN", LOST); });
    await act(async () => { await new Promise((r) => setTimeout(r, 600)); }); // (the page reads it all once more just after it opens)
    expect(screen.queryByRole("button", { name: "Connect again" })).toBeNull(); press("Check for new email now"); await settle();
    expect(await screen.findByRole("button", { name: "Connect again" })).toBeInTheDocument(); expect(screen.getByText(/so no new email is coming in/)).toBeInTheDocument();
  });
  it("has several signatures, one of them the usual", async () => {
    const box = await show();
    fireEvent.click(await screen.findByRole("button", { name: /^(Add another|Write a signature)$/ }));
    const sheet = within(await screen.findByRole("dialog"));
    fireEvent.change(sheet.getByLabelText("Name"), { target: { value: "From my phone" } });
    const words = sheet.getByRole("textbox", { name: "Signature" });
    words.innerHTML = "<p>Dan &lt;x&gt;<br><b>Founder</b></p>"; fireEvent.input(words);
    if (!(sheet.getByLabelText("Start new emails with it") as HTMLInputElement).checked) fireEvent.click(sheet.getByLabelText("Start new emails with it"));
    press("Save", sheet);
    await waitFor(async () => {
      const m = (await boot()).mailboxes.find((x) => x.id === box.id)!, mine = m.signatures!.find((x) => x.name === "From my phone")!;
      expect(mine.html).toMatch(/^<p>Dan &lt;x&gt;<br><(b|strong)>Founder<\/\1><\/p>$/);
      expect(m.defaultSignature).toBe(mine.id);
      expect(m.signature).toBe("Dan <x>\nFounder");
    });
  });
  it("lets a teammate send sequences from it, and stops them", async () => {
    const box = await show(), group = within(await screen.findByRole("group", { name: "People who can send sequences from it" })), senders = async () => (await boot()).mailboxes.find((x) => x.id === box.id)!.senders;
    press("Add someone", group);
    fireEvent.click(await screen.findByRole("option", { name: /Maya Lin/ }));
    await waitFor(async () => expect(await senders()).toHaveLength(1));
    fireEvent.click(await screen.findByRole("button", { name: "Stop sending by Maya Lin" }));
    await waitFor(async () => expect(await senders()).toEqual([]));
  });
  it("asks for older email, and only as far as isn't here", async () => {
    await show();
    const older = vi.spyOn(crm.backend, "olderEmail");
    fireEvent.change(await screen.findByLabelText("How far back"), { target: { value: "5" } });
    press("Bring it in");
    await waitFor(() => expect(older).toHaveBeenCalledWith(expect.any(String), yearsBack(5)));
  });
  it("counts years back from a leap day", () => { expect(yearsBack(1, new Date(2028, 1, 29))).toBe("2027-02-28"); });
  it("a signature from before they had names is the first of them", () => {
    expect(wordsOf(signaturesOf({ signature: "Dan\nFounder" }).list[0])).toBe("Dan\nFounder");
    expect(signaturesOf({ signature: "Old one" }).list[0]).toMatchObject({ name: "My signature", html: "<p>Old one</p>" });
    expect(signaturesOf({ signature: "" })).toEqual({ list: [], usual: null });
  });
});

describe("what the AI knows", () => {
  it("keeps the business for everyone and you for yourself", async () => {
    await open({ section: "general" }, "General");
    type("About your business", "We run studios.");
    press("Save");
    await waitFor(async () => expect((await boot()).settings.aiBackground).toBe("We run studios."));
    await settle();
    fireEvent.change(await screen.findByLabelText("About you"), { target: { value: "Keep it short." } });
    press("Save");
    await waitFor(async () => expect(await crm.backend.aiProfile()).toBe("Keep it short."));
  });
  it("a member can read about the business but not change it", async () => {
    crm = makeTestCrm({ role: "member" });
    await open({ section: "general" }, "General");
    expect(((await screen.findByLabelText("About your business")) as HTMLTextAreaElement).disabled).toBe(true);
  });
});

describe("look-ups", () => {
  it("turns research on, and keeps the daily number within reason", async () => {
    await open({ section: "data" }, "Data");
    expect(screen.queryByLabelText("Most in a day")).toBeNull();
    fireEvent.click(screen.getByRole("switch", { name: /Research on the web/ }));
    const n = await screen.findByLabelText("Most in a day");
    fireEvent.change(n, { target: { value: "900" } }); fireEvent.blur(n);
    expect(await screen.findByText("Choose a whole number from 1 to 500.")).toBeTruthy();
    fireEvent.change(n, { target: { value: "20" } }); fireEvent.blur(n);
    await waitFor(async () => expect((await boot()).settings).toMatchObject({ aiWeb: true, aiWebDaily: 20 }));
  });
  it("an AI research attribute says what it can't search yet, and where to turn it on", async () => {
    await open({ section: "objects", id: "companies" }, "Companies");
    press("New attribute");
    fireEvent.click(await screen.findByRole("button", { name: /AI research/ }));
    expect((await screen.findByRole("link", { name: "Settings, under Data" })).getAttribute("href")).toBe("/crm/settings/data");
  });
  it("switches company look-ups off", async () => {
    await open({ section: "data" }, "Data");
    fireEvent.click(screen.getByRole("switch", { name: /Look up companies/ }));
    await waitFor(async () => expect((await boot()).settings.lookUps).toBe(false));
  });
});

describe("call templates", () => {
  it("starts from one, changes it and deletes it", async () => {
    await open({ section: "templates", id: "calls" }, "Templates");
    fireEvent.click(await screen.findByRole("button", { name: "First call" }));
    type("Name", "Discovery"); press("Save");
    fireEvent.click(await screen.findByRole("button", { name: "Discovery" }));
    type("What the summary should cover", ""); press("Save");
    expect(await screen.findByText("Say what the summary should cover.")).toBeTruthy();
    press("Cancel");
    press("Delete Discovery");
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    await waitFor(async () => expect((await crm.backend.callTemplates()).some((t) => t.name === "Discovery")).toBe(false));
  });
});

describe("kinds of activity", () => {
  it("makes one with a choice, and keeps the choice's id when it's renamed", async () => {
    await open({ section: "objects" }, "Objects");
    fireEvent.click((await screen.findAllByRole("button", { name: "New kind" }))[0]!);
    type("Name", "Tour"); press("Add a field");
    fireEvent.change(screen.getByLabelText("Name of field 1"), { target: { value: "Verdict" } });
    fireEvent.change(screen.getByLabelText("What Verdict holds"), { target: { value: "select" } });
    press("Add it");
    expect(await screen.findByText("Say what the choices are.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Choices for Verdict"), { target: { value: "Keen, Unsure" } });
    press("Add it");
    await waitFor(async () => expect((await crm.backend.activityKinds()).find((k) => k.name === "Tour")?.attributes).toEqual([{ id: "verdict", title: "Verdict", type: "select", options: [{ id: "keen", title: "Keen" }, { id: "unsure", title: "Unsure" }] }]));
    expect(choicesFrom("Very keen, Unsure", [{ id: "keen", title: "Keen" }, { id: "unsure", title: "Unsure" }])).toEqual([{ id: "keen", title: "Very keen" }, { id: "unsure", title: "Unsure" }]);
    expect(choicesFrom("Unsure, Keen", [{ id: "keen", title: "Keen" }, { id: "unsure", title: "Unsure" }]).map((x) => x.id)).toEqual(["unsure", "keen"]);
  });
  it("archives and brings back", async () => {
    await crm.backend.saveActivityKind({ name: "Letter" });
    await open({ section: "objects" }, "Objects");
    fireEvent.click(await screen.findByRole("button", { name: "More for Letter" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Archive" }));
    fireEvent.click(await screen.findByRole("button", { name: "1 archived kind" }));
    press("Restore");
    await waitFor(async () => expect((await crm.backend.activityKinds()).find((k) => k.name === "Letter")?.archived).toBe(false));
  });
});

describe("what an object is called by", () => {
  it("says how many it renames, then does it", async () => {
    const o = await crm.backend.saveObject({ singular: "Venue", plural: "Venues" });
    const [city] = await crm.backend.saveAttribute({ objectId: o.id, title: "City", type: "text", config: {} });
    const name = (await boot()).attributes.find((a) => a.objectId === o.id && a.slug === "name")!.id;
    await crm.backend.saveRecords(o.id, ["Leeds", "York", ""].map((c, i) => ({ values: { [name]: `Venue ${i}`, ...(c ? { [city!.id]: c } : {}) } })));
    await open({ section: "objects", id: "venues" }, "Objects").catch(() => undefined);
    await act(() => crm.engine().reloadModel());
    await screen.findByRole("heading", { level: 1, name: "Venues" });
    fireEvent.click(screen.getByRole("tab", { name: "Name and icon" }));
    fireEvent.change(await screen.findByLabelText("Called by"), { target: { value: city!.id } });
    expect(await screen.findByText("This renames 2 records.")).toBeTruthy();
    press("Rename them");
    await waitFor(async () => expect((await boot()).objects.find((x) => x.id === o.id)?.nameAttribute).toBe(city!.id));
  });
  it("standard objects keep their own name", async () => {
    await open({ section: "objects", id: "companies", sub: "details" }, "Companies");
    expect(screen.queryByLabelText("Called by")).toBeNull();
    expect(screen.getByLabelText(/^Picture/)).toBeTruthy();
  });
});

describe("handing over", () => {
  it("counts, moves in rounds and says when it's finished", async () => {
    const m = (await boot()).members.find((x) => x.role === "member")!;
    const other = (await boot()).members.filter((x) => x.role !== "guest" && x.id !== m.id)[0]!;
    vi.spyOn(crm.backend, "ownedBy").mockResolvedValue([{ what: "records", count: 5000 }, { what: "tasks", count: 0 }, { what: "workflows", count: 1 }] as never);
    const go = vi.spyOn(crm.backend, "handOver").mockResolvedValueOnce({ moved: 2000, left: 3000 }).mockResolvedValueOnce({ moved: 3000, left: 0 });
    await open({ section: "members", id: m.id }, m.name);
    press("Hand over");
    const sheet = within(await screen.findByRole("dialog"));
    await sheet.findByText("5,000 records");
    expect(sheet.queryByText(/open task/)).toBeNull();
    press("Hand over", sheet);
    expect(sheet.getByText("Choose who takes it on.")).toBeTruthy();
    fireEvent.click(sheet.getByRole("checkbox", { name: /1 workflow/ }));
    fireEvent.change(sheet.getByLabelText("To"), { target: { value: other.id } });
    press("Hand over", sheet);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(go.mock.calls).toEqual([[m.id, other.id, ["records"]], [m.id, other.id, ["records"]]]);
  });
  it("doesn't go round for ever when something won't move, and keeps what did", async () => {
    const [m, other] = (await boot()).members.filter((x) => x.role !== "guest");
    vi.spyOn(crm.backend, "ownedBy").mockResolvedValue([{ what: "records", count: 10 }] as never);
    const go = vi.spyOn(crm.backend, "handOver").mockResolvedValueOnce({ moved: 7, left: 3 }).mockResolvedValue({ moved: 0, left: 3 });
    await open({ section: "members", id: m!.id }, m!.name);
    press("Hand over");
    const sheet = within(await screen.findByRole("dialog"));
    await sheet.findByText("10 records");
    fireEvent.change(sheet.getByLabelText("To"), { target: { value: other!.id } });
    press("Hand over", sheet);
    expect(await sheet.findByText(/7 moved to .* 3 couldn't be moved/)).toBeTruthy();
    expect(go).toHaveBeenCalledTimes(2);
    expect(await sheet.findByRole("button", { name: "Carry on" })).toBeTruthy();
  });
  it("finds what's still in the name of someone who's gone", () => {
    const out = traces({ members: [{ id: "a" }], lists: [{ createdBy: "gone", name: "Pipeline" }, { createdBy: "a", name: "Mine" }], workflows: [], sequences: [], dashboards: [] } as never);
    expect([...out]).toEqual([["gone", ["Pipeline"]]]);
  });
  it("lists each place that only names them, with a link to it, and puts the new name in when asked", async () => {
    const b = await boot(), [m, other] = b.members.filter((x) => x.role !== "guest" && x.id !== b.me.id), deals = crm.object("deals"), owner = crm.attr("deals", "owner").id;
    const w = await crm.backend.saveWorkflow({ name: "Big deal alert", draft: { trigger: { type: "manual", config: {} }, first: "a", blocks: { a: { id: "a", type: "notify", config: { to: [m!.id], title: "Big deal" }, next: {} } } } } as never);
    await crm.backend.publishWorkflow(w.id);
    const v = await crm.backend.saveView({ objectId: deals.id, name: "Their deals", kind: "table", config: { columns: [], sorts: [], groupBy: null, filter: { join: "and", items: [{ col: { attr: owner }, op: "any_of", value: [m!.id] }] } } } as never);
    const [lead] = await crm.backend.saveAttribute({ objectId: crm.object("companies").id, title: "Account lead", type: "user", defaultValue: m!.id } as never);
    await open({ section: "members", id: m!.id }, m!.name);
    press("Hand over");
    const sheet = within(await screen.findByRole("dialog")), list = within(await sheet.findByRole("list", { name: "Places that name them" }));
    const at = (name: string) => list.getByRole("link", { name });
    expect([at("Big deal alert").getAttribute("href"), at("Their deals").getAttribute("href"), at("Account lead").getAttribute("href")]).toEqual([`/crm/workflows/${w.id}`, `/crm/o/deals?view=${v.id}`, "/crm/settings/objects/companies"]);
    expect([at("Big deal alert"), at("Their deals"), at("Account lead")].map((a) => a.parentElement!.textContent)).toEqual(["Big deal alertWorkflow", "Their dealsView of Deals", "Account leadStarting value in Companies"]);
    // only that: everything else unticked
    for (const box of sheet.getAllByRole("checkbox")) if ((box as HTMLInputElement).checked && !/name them|names them/.test(box.closest("label")!.textContent!)) fireEvent.click(box);
    fireEvent.change(sheet.getByLabelText("To"), { target: { value: other!.id } });
    press("Hand over", sheet);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const now = await boot(), flow = now.workflows.find((x) => x.id === w.id)!;
    expect([flow.draft.blocks.a!.config.to, flow.published!.blocks.a!.config.to, flow.enabled]).toEqual([[other!.id], [other!.id], true]);
    expect(now.views.find((x) => x.id === v.id)!.config.filter!.items).toEqual([{ col: { attr: owner }, op: "any_of", value: [other!.id] }]);
    expect(now.attributes.find((a) => a.id === lead!.id)!.defaultValue).toBe(other!.id);
  });
  it("shows the first few of many, and all of them when asked", async () => {
    const m = (await boot()).members.find((x) => x.role === "member")!;
    vi.spyOn(crm.backend, "ownedBy").mockResolvedValue([{ what: "names", count: 30, places: Array.from({ length: 30 }, (_, i) => ({ kind: "workflow", id: `w${i}`, name: `Flow ${i}`, of: null })) }, { what: "satellites", count: 3 }] as never);
    await open({ section: "members", id: m.id }, m.name);
    press("Hand over");
    const sheet = within(await screen.findByRole("dialog"));
    expect(await sheet.findByRole("checkbox", { name: /30 places that name them/ })).toBeTruthy();
    expect(sheet.getAllByRole("checkbox")).toHaveLength(1);   // (a kind this page doesn't know isn't offered)
    expect(sheet.getAllByRole("link")).toHaveLength(6);
    press("Show all 30", sheet);
    expect(sheet.getAllByRole("link")).toHaveLength(30);
  });
  it("finds who's named in a workflow, a starting value, a rule or a view without being here any more", () => {
    const say = (to: unknown[]) => ({ trigger: { type: "manual", config: {} }, first: "a", blocks: { a: { id: "a", type: "notify", config: { to } }, b: { id: "b", type: "create_record", config: { objectId: "o", values: { who: "left", note: "left" } } }, c: { id: "c", type: "update_record", config: { mode: "remove", values: { who: ["cut"] } } } } });
    const only = (op: string, value: unknown) => ({ join: "and", items: [{ join: "or", items: [{ col: { attr: "who" }, op, value }] }] });
    const out = namings({
      members: [{ id: "a" }], attributes: [{ id: "who", type: "user", title: "Lead", defaultValue: ["a", "gone", "$me"] }, { id: "note", type: "text", title: "Note", defaultValue: "gone" }],
      workflows: [{ name: "Alert", draft: say(["a", "{{trigger.actor}}"]), published: say(["gone"]) }], rules: [{ name: "", attributeId: "who", when: null, values: ["gone"] }],
      views: [{ name: "Theirs", config: { filter: only("any_of", ["gone", "a"]) } }, { name: "Not theirs", config: { filter: only("none_of", ["gone"]) } }],
    } as never);
    expect(Object.fromEntries(out)).toEqual({ left: ["Alert"], gone: ["Alert", "Lead", "a rule", "Theirs"] });
  });
});

describe("who can see it", () => {
  it("shows access to people who can't change it, and says so", async () => {
    const o = crm.object("deals");
    render(<crm.Wrapper><AccessEditor access={o.access} onSave={async () => true} what={o.plural} plain readOnly /></crm.Wrapper>);
    expect(await screen.findByText("Only people with full access can change this.")).toBeTruthy();
    for (const b of screen.queryAllByRole("combobox")) expect((b as HTMLSelectElement).disabled).toBe(true);
  });
});

describe("giving someone more", () => {
  const show = async (workspace: 0 | 1 | 2, members: Record<string, 1 | 2 | 3>, tasks = true) => {
    const onSave = vi.fn(async () => true);
    render(<crm.Wrapper><AccessEditor access={{ workspace, members }} onSave={onSave} what="Deals" tasks={tasks} /></crm.Wrapper>);
    await screen.findByText("Everyone in the workspace");
    return onSave;
  };
  const line = "Tasks about these records can still be read by everyone on the team, like any Kanbo task.";
  const choose = async (name: string) => { press("Give someone more"); fireEvent.click(await screen.findByRole("option", { name: new RegExp(name) })); };
  const someone = async (role: string, not = "") => (await boot()).members.find((m) => m.role === role && m.id !== not)!;
  it("says tasks stay readable once not everyone can see the records, and only then", async () => { await show(0, {}); expect(screen.getByText(line)).toBeTruthy(); });
  it("says nothing about tasks while everyone can see them", async () => { await show(1, {}); expect(screen.queryByText(line)).toBeNull(); });
  it("never lowers someone who's in the list already", async () => {
    const m = await someone("member"), onSave = await show(1, { [m.id]: 3 });
    await choose(m.name);
    expect(await screen.findByText(new RegExp(`${m.name} is in the list already`))).toBeTruthy();
    expect(onSave).not.toHaveBeenCalled();
  });
  it("offers more where everyone has some, and access where nobody has any", async () => {
    await show(1, {});
    expect(screen.getByRole("button", { name: "Give someone more" })).toBeTruthy();
    cleanup();
    await show(0, {});
    expect(screen.getByRole("button", { name: "Give someone access" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Give someone more" })).toBeNull();
  });
  it("says so when someone has full access anyway", async () => {
    const b = await boot(), boss = b.members.find((m) => (m.role === "admin" || m.role === "owner"))!, onSave = await show(1, {});
    await choose(boss.name);
    expect(await screen.findByText(/full access already/)).toBeTruthy();
    expect(onSave).not.toHaveBeenCalled();
  });
});

describe("a clean slate", () => {
  it("has one place to start a kind of activity", async () => {
    for (const k of await crm.backend.activityKinds()) await crm.backend.deleteActivityKind(k.id);
    await open({ section: "objects" }, "Objects");
    const box = (await screen.findByText("None of your own yet")).closest<HTMLElement>(".kempty")!;
    expect(within(box).getAllByRole("button").map((b) => b.textContent)).toEqual(["New kind", "Site visit", "Demo", "Letter sent"]);
    expect(screen.queryByText("Start from")).toBeNull();
  });
});

describe("a new note template", () => {
  const names = async () => (await crm.backend.noteTemplates()).map((x) => x.name).sort();
  const start = async () => { press("New template"); return screen.findByRole("dialog"); };
  it("opened and closed again leaves nothing behind", async () => {
    const before = await names();
    await open({ section: "templates", id: "notes" }, "Templates");
    await screen.findByRole("button", { name: before[0] });
    press("Done", within(await start()));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const sheet = await start();
    fireEvent.change(within(sheet).getByLabelText("Template name"), { target: { value: "" } }); // (its name cleared, and nothing else)
    fireEvent.keyDown(sheet, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await names()).toEqual(before);
  });
  it("keeps its name when it's closed with Escape", async () => {
    const before = await names();
    await open({ section: "templates", id: "notes" }, "Templates");
    await screen.findByRole("button", { name: before[0] });
    const sheet = await start(), field = within(sheet).getByLabelText<HTMLInputElement>("Template name");
    fireEvent.change(field, { target: { value: "Site visit" } });
    field.focus(); fireEvent.keyDown(field, { key: "Escape" }); fireEvent.keyDown(sheet, { key: "Escape" }); // (out of the field, then out of the dialog)
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await names()).toEqual([...before, "Site visit"].sort());
  });
  it("is made once, with what's typed first, and is one more in the list", async () => {
    const before = await names(), save = vi.spyOn(crm.backend, "saveNoteTemplate");
    await open({ section: "templates", id: "notes" }, "Templates");
    await screen.findByRole("button", { name: before[0] });
    const sheet = await start();
    fireEvent.change(within(sheet).getByLabelText("Template name"), { target: { value: "Site visit" } });
    fireEvent.change(within(sheet).getByPlaceholderText("Untitled note"), { target: { value: "Visit" } });
    press("Done", within(sheet)); press("Done", within(sheet));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await names()).toEqual([...before, "Site visit"].sort());
    expect((await crm.backend.noteTemplates()).find((x) => x.name === "Site visit")!.title).toBe("Visit");
    expect(save).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Site visit" })).toBeTruthy();
  });
});

describe("a note template that mentions a record", () => {
  it("made from a note that names a person and a company, both are still links after its words are changed", async () => {
    const mate = (await boot()).members.find((m) => m.role === "member")!, href = `/crm/o/companies/${crm.record("Castleford Homes").id}`;
    // (as "Save as a template" keeps what's in the note's editor)
    const body = toStored(toEditor([{ id: "b1", type: "p", spans: [{ text: "Ask " }, { text: mate.name, mention: mate.id }, { text: " about " }, { text: "a record", href }] }, { id: "b2", type: "p", spans: [{ text: "Next step" }] }]));
    const made = await crm.backend.saveNoteTemplate({ name: "Handover", title: "Handover", body });
    await open({ section: "templates", id: "notes" }, "Templates");
    fireEvent.click(await screen.findByRole("button", { name: "Handover" }));
    const sheet = await screen.findByRole("dialog"), line = await within(sheet).findByText("Next step");
    await within(sheet).findByText("Castleford Homes");                                   // called by its name while it's open
    const box = line.closest<HTMLElement>("[contenteditable]")!;
    box.textContent = "Next step: ring them"; fireEvent.input(box);
    press("Done", within(sheet));
    await waitFor(async () => {
      const now = (await crm.backend.noteTemplates()).find((x) => x.id === made.id)!.body as { spans: { text: string; mention?: string; href?: string }[] }[];
      expect(now.map((b) => b.spans)).toEqual([[{ text: "Ask " }, { text: mate.name, mention: mate.id }, { text: " about " }, { text: "a record", href }], [{ text: "Next step: ring them" }]]);
    });
  });
  it("still has the link after it's edited", async () => {
    const href = "/crm/o/companies/11111111-1111-4111-8111-111111111111";
    const made = await crm.backend.saveNoteTemplate({ name: "Visit", title: "", body: [{ id: "b1", type: "p", spans: [{ text: "See " }, { text: "Acme", href }] }] });
    await open({ section: "templates" }, "Templates");
    fireEvent.click(await screen.findByRole("tab", { name: "Notes" }));
    fireEvent.click(await screen.findByRole("button", { name: "Visit" }));
    const sheet = await screen.findByRole("dialog");
    fireEvent.change(within(sheet).getByPlaceholderText("Untitled note"), { target: { value: "Site visit" } });
    press("Done", within(sheet));
    await waitFor(async () => { const now = (await crm.backend.noteTemplates()).find((x) => x.id === made.id)!; expect(now.title).toBe("Site visit"); expect(JSON.stringify(now.body)).toContain(href); });
  });
});

describe("every page, for somebody else", () => {
  const PAGES: [Omit<At, "page">, string][] = [[{ section: "general" }, "General"], [{ section: "objects" }, "Objects"], [{ section: "objects", id: "companies", sub: "form" }, "Companies"], [{ section: "objects", id: "companies", sub: "details" }, "Companies"],
    [{ section: "email" }, "Email and calendar"], [{ section: "email", id: "opt-outs" }, "People who opted out"], [{ section: "members" }, "People and access"], [{ section: "templates", id: "calls" }, "Templates"], [{ section: "data" }, "Data"]];
  it.each(PAGES)("%j opens for a member before setup is finished, offering nothing only an admin can do", async (route, heading) => {
    crm = makeTestCrm({ role: "member", functions: false, data: "empty" });
    await open(route, heading);
    await settle();
    expect(document.body.textContent).not.toMatch(/\u2014|undefined|\bNaN\b|\[object/);
    for (const b of screen.queryAllByRole("button")) expect(b.getAttribute("aria-label") || b.textContent).toBeTruthy();
    for (const name of [/^New kind$/, /^Hand over$/, /^Look through records$/, /be emailed again$/]) expect(screen.queryByRole("button", { name })).toBeNull();
    if (route.section === "data") for (const s of screen.getAllByRole("switch")) expect((s as HTMLButtonElement).disabled).toBe(true);
  });
  it("a teammate without full access can look at the form but not change it", async () => {
    crm = makeTestCrm({ role: "member" });
    await open({ section: "objects", id: "companies", sub: "form" }, "Companies");
    for (const s of screen.getAllByRole("switch")) expect((s as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole("button", { name: /^Move / })).toBeNull();
  });
});
