/* Everybody a campaign could go to: finding them, ticking them, unsubscribing them, taking them away as a file. */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ContactRow, ImportRow } from "../../../../supabase/functions/_shared/campaigns/types";
import { loadAllChunks } from "../../../lib/lazyLoad";
import { CrmError } from "../../data/backend";
import type { CampaignsState } from "../../data/demoCampaigns";
import { parseCsv } from "../../lib/csv";
import { user } from "../email/testUser";
import { contactsCsv } from "./Contacts";
import { clearImports, dialog, fromMenu, oneBrand, openPeople, press, screenIs, select } from "./Contacts.testkit";
import { clearDesks } from "./ImportContacts";

const { saved } = vi.hoisted(() => ({ saved: vi.fn() }));
vi.mock("../../lib/csv", async (real) => ({ ...(await real<object>()), download: saved }));
beforeAll(loadAllChunks, 60_000);
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); saved.mockClear(); clearDesks(); screenIs("wide"); });
afterEach(async () => { cleanup(); await clearImports(); vi.restoreAllMocks(); });

const table = () => screen.findByRole("table", { name: "Contacts" }), rows = () => [...document.querySelectorAll<HTMLElement>(".kcm-p-table tbody tr")], who = () => rows().map((r) => r.querySelector(".kcm-p-person button")!.textContent);
const settled = async () => { await table(); await waitFor(() => expect(screen.getByRole("table", { name: "Contacts" })).not.toHaveAttribute("aria-busy")); };
const said = () => document.querySelector(".kcm-p-total")!.textContent;
/** What they pressed has gone: the keyboard is on the first thing in the list, not at the top of the page. */
const onTheList = () => waitFor(() => expect(document.activeElement).toBe(screen.getByRole("checkbox", { name: "Tick everybody shown" })));
const find = (t: string) => fireEvent.change(screen.getByRole("searchbox", { name: "Find a name or an address" }), { target: { value: t } });
const all = (st: CampaignsState) => [...st.contacts.values()], nameOf = (c: { firstName: string; lastName: string; email: string }) => `${c.firstName} ${c.lastName}`.trim() || c.email;

describe("finding somebody", () => {
  it("by a name or an address, and only the answer to the last question counts", async () => {
    const { t, st } = openPeople("contacts"); await settled();
    expect(said()).toBe(`${st.contacts.size} people`); expect(rows()).toHaveLength(100);
    const [a, b] = [all(st)[4]!, all(st)[200]!], slow = t.backend.hold("mktContacts");
    find(a.email); await slow.reached; expect(await table()).toHaveAttribute("aria-busy", "true");             // the old ones stay, greyed
    find(b.email); await waitFor(() => expect(who()).toEqual([nameOf(b)]));
    slow.release(); await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(who()).toEqual([nameOf(b)]); expect(said()).toBe("1 person");
    find("nobody at all like this"); expect(await screen.findByText("Nobody matches that")).toBeInTheDocument();
    await press("Show everybody"); await waitFor(() => expect(rows()).toHaveLength(100)); expect(screen.getByRole("searchbox")).toHaveValue(""); await onTheList();
  });
  it("by what they've said, to one brand or any", async () => {
    const { t, st } = openPeople("contacts"); await settled();
    await select("Show: Everybody", "Unsubscribed"); await settled();
    const no = all(st).filter((c) => [...c.consents.values()].some((k) => k.status === "unsubscribed")); await waitFor(() => expect(said()).toBe(`${no.length} people`));
    await select("For which brand: Any brand", "Northwind Clay"); await waitFor(() => expect(said()).toBe(`${no.filter((c) => c.consents.get(2)?.status === "unsubscribed" || t.backend.space.unsubscribes.has(c.email)).length} people`));      // (stopping everything is a no to each)
    await select("Show: Unsubscribed", "Haven’t agreed"); await settled(); for (const r of rows()) expect(r).toHaveTextContent("Hasn’t agreed");
  });
  it("by rules, said as a sentence; taking them off brings everybody back", async () => {
    const { t, st } = openPeople("contacts"); await settled(); const ask = vi.spyOn(t.backend, "mktContacts");
    await press("Rules"); const d = await dialog("People who match"); await user.click(d.getByRole("button", { name: "Add a rule" })); await user.click(await screen.findByRole("option", { name: "Member" }));
    expect(await d.findByText(/people match/)).toBeInTheDocument(); await user.click(d.getByRole("button", { name: "Show them" }));
    await waitFor(() => expect(said()).toBe(`${all(st).filter((c) => c.attrs.member === true).length} people`)); expect(screen.getByText("Member is yes")).toBeInTheDocument();
    expect(ask.mock.calls[ask.mock.calls.length - 1]![0]).toMatchObject({ rules: { join: "and", items: [{ field: "member", op: "is", value: "true" }] } });
    await press("Take the rules off"); await waitFor(() => expect(said()).toBe(`${st.contacts.size} people`)); expect(document.activeElement).toBe(screen.getByRole("button", { name: "Rules" }));
  });
  it("rules about a field somebody has deleted since say so, and nobody's shown as if they matched", async () => {
    const p = openPeople("contacts"); await settled();
    await press("Rules"); const d = await dialog("People who match"); await user.click(d.getByRole("button", { name: "Add a rule" })); await user.click(await screen.findByRole("option", { name: "Member" })); await user.click(d.getByRole("button", { name: "Show them" }));
    await screen.findByText("Member is yes"); await settled(); const ask = vi.spyOn(p.t.backend, "mktContacts"); p.st.fields = p.st.fields.filter((f) => f.key !== "member");
    await fromMenu("More", "Fields…"); const f = await dialog("Fields"); await user.type(f.getByRole("textbox", { name: "New field" }), "Shoe size"); await user.click(f.getByRole("button", { name: "Done" }));
    const lost = await screen.findByText(/isn’t here any more/); expect(lost).toHaveClass("kcm-p-error"); expect(lost).toHaveAttribute("role", "alert"); expect(screen.queryByRole("table", { name: "Contacts" })).toBeNull(); find("a"); await act(async () => { await new Promise((r) => setTimeout(r, 350)); }); expect(ask).not.toHaveBeenCalled(); find("");
    await press("Take the rules off"); await settled(); expect(said()).toBe(`${p.st.contacts.size} people`);
  });
  it("more of what was asked before isn't put under what's asked now", async () => {
    const { t, st } = openPeople("contacts"); await settled(); const b = all(st)[200]!, slow = t.backend.hold("mktContacts");
    await press("Show more"); await slow.reached; find(b.email); await waitFor(() => expect(who()).toEqual([nameOf(b)]));
    slow.release(); await act(async () => { await new Promise((r) => setTimeout(r, 30)); }); expect(who()).toEqual([nameOf(b)]);
  });
  it("a hundred at a time, with nobody twice and nobody missed", async () => {
    const { st } = openPeople("contacts"); await settled();
    for (let n = 200; n <= 500; n += 100) { await press("Show more"); await waitFor(() => expect(rows()).toHaveLength(Math.min(n, st.contacts.size))); }
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull(); await waitFor(() => expect(document.activeElement).toBe(rows()[400]!.querySelector(".kcm-p-person button")));      // the button has gone: on to the first of those it brought
    expect(rows().map((r) => r.querySelector("input")!.getAttribute("aria-label"))).toHaveLength(new Set(all(st).map((c) => c.id)).size);
  }, 20_000);
  it("what went wrong is said, and can be tried again", async () => {
    openPeople("contacts", {}, (_, t) => t.backend.failNext("mktContacts", new CrmError("OFFLINE", "You’re offline.")));
    expect(await screen.findByText(/You’re offline\./)).toBeInTheDocument(); await press("Try again"); await settled(); expect(rows()).toHaveLength(100); await onTheList();
  });
  it("nobody at all: what to do first", async () => {
    openPeople("contacts", { data: "empty" }, oneBrand); expect(await screen.findByText("Nobody here yet")).toBeInTheDocument(); expect(screen.queryByRole("searchbox")).toBeNull();
    await press("Import contacts"); expect(await screen.findByRole("heading", { name: "Import contacts", level: 2 })).toBeInTheDocument();
  });
});

describe("ticking them", () => {
  it("one, a run of them with Shift, and all; and only those are put on a list, taken off or marked", async () => {
    const { st } = openPeople("contacts"); await settled(); const box = (i: number) => rows()[i]!.querySelector("input")!, ids = [...st.contacts.keys()].sort((a, b) => b - a);
    await user.click(box(2)); fireEvent.click(box(5), { shiftKey: true }); expect(said()).toBe("4 ticked"); await user.click(box(3)); expect(said()).toBe("3 ticked");
    await fromMenu("Add to a list…", "New list…"); const d = await dialog("New list"); await user.type(d.getByRole("textbox", { name: "Name" }), "Friday class"); await user.click(d.getByRole("button", { name: "Make it with 3 people" }));
    await waitFor(() => expect(said()).toBe(`${st.contacts.size} people`)); const made = [...st.audiences.values()].find((a) => a.name === "Friday class")!; expect([...st.members.get(made.id)!].sort((a, b) => b - a)).toEqual([ids[2], ids[4], ids[5]]); await onTheList();      // (what they pressed has gone with the ticks)
    await user.click(screen.getByRole("checkbox", { name: "Tick everybody shown" })); expect(said()).toBe("100 ticked"); await press("Untick them"); expect(said()).toBe(`${st.contacts.size} people`); await onTheList();
  });
  it("somebody who isn't in the list any more isn't ticked either: nobody unseen is marked", async () => {
    const { t, st } = openPeople("contacts"); await settled(); const say = vi.spyOn(t.backend, "mktSayNo"), first = [...st.contacts.keys()].sort((a, b) => b - a).slice(0, 100), email = (id: number) => st.contacts.get(id)!.email;
    st.contacts.get(first[3]!)!.state = "complained"; st.contacts.get(first[60]!)!.state = "bounced"; const others = [...st.contacts.values()].filter((c) => c.state !== "ok" && !first.includes(c.id)); expect(others.length).toBeGreaterThan(0);
    await user.click(screen.getByRole("checkbox", { name: "Tick everybody shown" })); expect(said()).toBe("100 ticked"); const theirs = first.filter((id) => st.contacts.get(id)!.state !== "ok").map(email);
    await select("Show: Everybody", "Can’t be reached"); await waitFor(() => expect(said()).toBe(`${theirs.length} ticked`)); expect(rows().length).toBeGreaterThan(theirs.length);
    await fromMenu("Add to a list…", "New list…"); const l = await dialog("New list"); expect(l.getByRole("button", { name: `Make it with ${theirs.length} people` })).toBeInTheDocument(); await user.click(l.getByRole("button", { name: "Cancel" }));
    await user.click(within(document.querySelector<HTMLElement>(".kcm-p-bar")!).getByRole("button", { name: "Unsubscribe them…" })); const d = await dialog(`Unsubscribe ${theirs.length} people`); await user.click(d.getByText("Everything")); await user.click(d.getByRole("button", { name: `Unsubscribe ${theirs.length} people` }));
    await waitFor(() => expect(say).toHaveBeenCalled()); expect(say.mock.calls).toEqual([[theirs, null]]);
  });
  it("a list that was made but couldn't be filled isn't made twice when it's pressed again", async () => {
    const { t, st } = openPeople("contacts"); await settled(); const was = st.audiences.size; await user.click(rows()[0]!.querySelector("input")!);
    await fromMenu("Add to a list…", "New list…"); const d = await dialog("New list"); await user.type(d.getByRole("textbox", { name: "Name" }), "Friday class"); t.backend.failNext("mktChangeList", new CrmError("OFFLINE", "You’re offline."));
    await user.click(d.getByRole("button", { name: "Make it with 1 person" })); expect(await d.findByRole("alert")).toHaveTextContent("You’re offline."); await user.click(d.getByRole("button", { name: "Make it with 1 person" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull()); expect(st.audiences.size).toBe(was + 1); expect(st.members.get(Math.max(...st.audiences.keys()))!.size).toBe(1);
  });
  it("…and one that's given up on is left be: the next new list is another, not the same with a new name", async () => {
    const { t, st } = openPeople("contacts"); await settled(); await user.click(rows()[0]!.querySelector("input")!);
    const name = async (x: string) => { await fromMenu("Add to a list…", "New list…"); const d = await dialog("New list"); await user.type(d.getByRole("textbox", { name: "Name" }), x); await user.click(d.getByRole("button", { name: "Make it with 1 person" })); return d; };
    t.backend.failNext("mktChangeList", new CrmError("OFFLINE", "You’re offline.")); const d = await name("Friday class"); await d.findByRole("alert"); await user.click(d.getByRole("button", { name: "Cancel" }));
    await name("Saturday class"); await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull()); expect([...st.audiences.values()].map((a) => a.name)).toEqual(expect.arrayContaining(["Friday class", "Saturday class"]));
  });
});

describe("unsubscribing people", () => {
  it("many at once, pasted from anywhere; nothing is chosen for them, and it's kept for somebody who isn't here too", async () => {
    const { t, st } = openPeople("contacts", {}, (s) => { s.oneCompany = false; }); await settled(); const c = all(st).find((x) => x.consents.get(1)?.status === "subscribed" && x.consents.get(2)?.status === "subscribed")!, say = vi.spyOn(t.backend, "mktSayNo");
    await press("Unsubscribe people…"); const d = await dialog("Unsubscribe people"); expect(d.getAllByRole("radio").filter((x) => (x as HTMLInputElement).checked)).toEqual([]);
    await user.click(d.getByRole("button", { name: "Unsubscribe them" })); expect(d.getByRole("alert")).toHaveTextContent("Put at least one address in.");
    await user.type(d.getByRole("textbox", { name: "Their addresses" }), `Ada <${c.email}>; stranger@acme.example\nnot-one@`); await user.click(d.getByRole("button", { name: "Unsubscribe 2 people" })); expect(d.getByRole("alert")).toHaveTextContent("Choose what to unsubscribe them from."); expect(say).not.toHaveBeenCalled();
    await user.click(d.getByText("Campaigns from Northwind Clay")); await user.click(d.getByRole("button", { name: "Unsubscribe 2 people" })); expect(await d.findByRole("alert")).toHaveTextContent("The other 2 are unsubscribed. Nothing is written down for not-one@: email can’t be sent there. Put it right, or close this.");
    const box = d.getByRole("textbox", { name: "Their addresses" }); expect(box).toHaveValue("not-one@"); expect(document.activeElement).toBe(box); await user.click(d.getByRole("button", { name: "Unsubscribe them" })); expect(d.getByRole("alert")).toHaveTextContent("Email can’t be sent to not-one@. Put it right first."); await user.click(within(d.getByRole("button", { name: "Unsubscribe them" }).parentElement!).getByRole("button", { name: "Close" })); await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(say.mock.calls).toEqual([[[c.email, "stranger@acme.example"], 2]]); const x = st.contacts.get(c.id)!; expect([x.consents.get(1)!.status, x.consents.get(2)!.status, st.contacts.get(st.byEmail.get("stranger@acme.example")!)!.consents.get(2)!.status]).toEqual(["subscribed", "unsubscribed", "unsubscribed"]);
  });
  it("an address no campaign can go to isn't counted, unless it's everything that stops; and one that wasn't written down after all is named and kept, never said to be done", async () => {
    const { t, st } = openPeople("contacts"); await settled(); const real = t.backend.mktSayNo.bind(t.backend), odd = ["q3@acme.example", "q7@acme.example"], say = vi.spyOn(t.backend, "mktSayNo").mockImplementation((e, b) => real(e.filter((x) => !odd.includes(x)), b));
    await press("Unsubscribe people…"); const d = await dialog("Unsubscribe people"), box = d.getByRole("textbox", { name: "Their addresses" }); await user.type(box, `josé@acme.example ${Array.from({ length: 9 }, (_, i) => `Q${i}@acme.example`).join(" ")}`);
    expect(d.getByText("9 addresses. Email can’t be sent to josé@acme.example")).toBeInTheDocument(); await user.click(d.getByText("Everything")); expect(d.getByText("10 addresses")).toBeInTheDocument(); await user.click(d.getByRole("button", { name: "Unsubscribe 10 people" }));
    expect(await d.findByRole("alert")).toHaveTextContent("The other 8 are unsubscribed. Nothing is written down for q3@acme.example, q7@acme.example: email can’t be sent there. Put them right, or close this."); expect(box).toHaveValue(odd.join("\n")); expect(screen.queryByText(/won’t be emailed again/)).toBeNull();
    expect([0, 1, 2, 4, 5, 6, 8].every((i) => st.byEmail.has(`q${i}@acme.example`))).toBe(true); expect(t.backend.space.unsubscribes.has("josé@acme.example")).toBe(true); expect(say.mock.calls.length).toBeLessThan(12);
  });
  it("in thousands, and cut off half way: it says how many are done, and pressing again finishes", async () => {
    const { t } = openPeople("contacts"); await settled(); const got: string[] = [], real = t.backend.mktSayNo.bind(t.backend); let calls = 0;
    vi.spyOn(t.backend, "mktSayNo").mockImplementation(async (e, b) => { if (++calls === 2) throw new CrmError("OFFLINE", "You’re offline."); got.push(...e); return real(e, b); });
    await press("Unsubscribe people…"); const d = await dialog("Unsubscribe people"); await user.type(d.getByRole("textbox", { name: "Their addresses" }), Array.from({ length: 2300 }, (_, i) => `p${i}@acme.example`).join("\n")); await user.click(d.getByText("Everything"));
    await user.click(d.getByRole("button", { name: "Unsubscribe 2,300 people" })); expect(await d.findByRole("alert")).toHaveTextContent("1,000 of 2,300 are unsubscribed, the rest aren’t. You’re offline. Press the button again to go on.");
    await user.click(d.getByRole("button", { name: "Unsubscribe 2,300 people" })); await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull(), { timeout: 4000 }); expect(new Set(got).size).toBe(2300); expect(calls).toBe(5);
  });
  it("nothing can be sent for a brand until the people who've unsubscribed are in: that's said, with what to do; and that nobody ever has is an admin's to say", async () => {
    const { t, st } = openPeople("contacts"); await settled(); const save = vi.spyOn(t.backend, "mktSaveBrand");
    expect(screen.getByText(/Nothing can be sent for Northwind Clay until the people who’ve unsubscribed are in/)).toBeInTheDocument();
    await press("Nobody has ever unsubscribed…"); await user.click((await dialog("Has nobody ever unsubscribed from Northwind Clay?")).getByRole("button", { name: "Cancel" })); expect(save).not.toHaveBeenCalled();
    await press("Nobody has ever unsubscribed…"); await user.click((await dialog("Has nobody ever unsubscribed from Northwind Clay?")).getByRole("button", { name: "Nobody ever has" }));
    await waitFor(() => expect(screen.queryByText(/Nothing can be sent for/)).toBeNull()); expect([save.mock.calls, st.brands.get(2)!.noneSaidNoAt]).toEqual([[[2, { noneSaidNo: true }]], expect.any(String)]);
    cleanup(); openPeople("contacts", { campaigns: "send" }); await settled(); expect(screen.queryByRole("button", { name: "Nobody has ever unsubscribed…" })).toBeNull(); expect(screen.getByText(/an owner or an admin here can say so/)).toBeInTheDocument();
  });
});

describe("as a file", () => {
  const row = (x: Partial<ContactRow>): ContactRow => ({ id: 1, email: "ada@acme.example", firstName: "Ada", lastName: "Lovelace", attrs: {}, state: "ok", brands: {}, stopped: false, noTracking: false, lastSentAt: null, lastOpenAt: null, lastClickAt: null, createdAt: "2026-12-01T09:00:00Z", ...x });
  it("has everything in it, and a name that would be a sum in a spreadsheet isn't one", () => {
    const csv = parseCsv(contactsCsv([row({ firstName: "=1+1", attrs: { city: "Leeds, West", member: false, visits: 4 }, brands: { 1: "subscribed", 2: "unsubscribed" }, state: "complained", stopped: true })], { brands: [{ id: 1, name: "Studio", archivedAt: null }, { id: 2, name: "Clay", archivedAt: null }], fields: [{ key: "city", label: "City", type: "text" }, { key: "visits", label: "Visits", type: "number" }, { key: "member", label: "Member", type: "checkbox" }] } as unknown as Parameters<typeof contactsCsv>[1]));
    expect(csv[0]).toEqual(["Email", "First name", "Last name", "City", "Visits", "Member", "Agreed to emails from Studio", "Agreed to emails from Clay", "Stopped everything", "Can’t be emailed because", "Last emailed", "Last opened", "Last clicked", "Added"]);
    expect(csv[1]!.slice(3)).toEqual(["Leeds, West", "4", "no", "yes", "no", "yes", "Reported spam", "", "", "", "2026-12-01"]); expect(csv[1]![1]!.startsWith("=")).toBe(false);
  });
  it("has what they said to a brand that's been put away, when they said anything to it", () => {
    const brands = [{ id: 1, name: "Studio", archivedAt: null }, { id: 2, name: "Old", archivedAt: "2026-01-01" }, { id: 3, name: "Never used", archivedAt: "2026-01-01" }], csv = parseCsv(contactsCsv([row({ brands: { 2: "unsubscribed" } })], { brands, fields: [] } as unknown as Parameters<typeof contactsCsv>[1]));
    expect([csv[0]!.filter((h) => h.startsWith("Agreed")), csv[1]!.slice(3, 5)]).toEqual([["Agreed to emails from Studio", "Agreed to emails from Old"], ["", "no"]]);
  });
  it("is the whole of it or nothing: half a list of people who unsubscribed is worse than none", async () => {
    const { t } = openPeople("contacts"); await settled(); const page = (from: number, n: number) => Array.from({ length: n }, (_, i) => row({ id: from - i, email: `p${from - i}@acme.example` })); let calls: (number | null)[] = [];
    const take = vi.spyOn(t.backend, "mktExportContacts").mockImplementation(async (_, after) => { calls.push(after); if (after === 7001) throw new CrmError("OFFLINE", "You’re offline."); return after === null ? page(12_000, 5000) : page(after - 1, 3); });
    await fromMenu("Download", "Everybody who’s unsubscribed"); await waitFor(() => expect(screen.getByText("Nothing was downloaded. You’re offline.")).toBeInTheDocument()); expect(saved).not.toHaveBeenCalled(); expect(calls).toEqual([null, 7001]);
    calls = []; take.mockImplementation(async (_, after) => { calls.push(after); return after === null ? page(12_000, 5000) : page(after - 1, 3); });
    await fromMenu("Download", "Everybody who’s unsubscribed"); await waitFor(() => expect(saved).toHaveBeenCalledTimes(1)); expect([calls, saved.mock.calls[0]![0], parseCsv(saved.mock.calls[0]![1]).length]).toEqual([[null, 7001], expect.stringMatching(/^People who unsubscribed .*\.csv$/), 5004]); expect(await screen.findByText("5,003 people downloaded")).toBeInTheDocument();
  });
  it("can be stopped, and stopping one and asking for another gives one file", async () => {
    const { t, st } = openPeople("contacts"); await settled(); const slow = t.backend.hold("mktExportContacts");
    await fromMenu("Download", "Everybody"); await slow.reached; await user.click(await screen.findByRole("button", { name: "Stop" })); await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Download" })));
    await fromMenu("Download", "Everybody who’s unsubscribed"); await waitFor(() => expect(saved).toHaveBeenCalledTimes(1)); slow.release(); await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(saved).toHaveBeenCalledTimes(1); expect(saved.mock.calls[0]![0]).toMatch(/^People who unsubscribed/); expect(parseCsv(saved.mock.calls[0]![1]).length - 1).toBe(all(st).filter((c) => [...c.consents.values()].some((k) => k.status === "unsubscribed")).length);
  });
  it("isn't for somebody who may only write", async () => { openPeople("contacts", { campaigns: "write" }); await settled(); expect(screen.queryByRole("button", { name: "Download" })).toBeNull(); });
  it("comes back in with every no: what goes out is known again", async () => {
    const p = openPeople("contacts"); await settled(); await fromMenu("Download", "Everybody"); await waitFor(() => expect(saved).toHaveBeenCalled()); const csv = String(saved.mock.calls[0]![1]), file = String(saved.mock.calls[0]![0]);
    const noes = all(p.st).filter((c) => c.consents.get(1)?.status === "unsubscribed").length; cleanup();
    openPeople("contacts/import", { data: "empty" }, (s) => { oneBrand(s); s.brands.get(1)!.name = "Northwind Studio"; }); const { choose, pick, step, tick } = await import("./Contacts.testkit");
    await choose([file, csv]); await step("What’s in it?"); expect(screen.getByText(/, from Kanbo/)).toBeInTheDocument(); await pick("People who’ve agreed to hear from you"); await press("Go on"); await step("Is this what its columns are?"); await press("Go on"); await step(/How did they agree/); await pick("They asked for it"); await tick("I don’t know when"); await user.type(screen.getByRole("textbox", { name: "What were they told?" }), "As before"); await tick(/None of these/); await press("Go on"); await step("What will happen");
    expect([...document.querySelectorAll(".kcm-p-parts > [data-is=no] dd")].map((x) => x.textContent)).toEqual([String(noes)]);
  });
  it("comes back in and changes nobody: somebody whose address has changed isn't taken for one who's never to be emailed", async () => {
    const p = openPeople("contacts", { data: "empty" }, oneBrand), b = p.t.backend, { choose, pick, saidTo, step, tick } = await import("./Contacts.testkit"), EMAILS = ["new@acme.example", "ben@acme.example", "cat@acme.example", "dee@acme.example"], file = (n: number) => String(saved.mock.calls[n]![1]);
    const bring = async (means: "people" | "said_no" | "never", rows: ImportRow[]) => b.mktImport(await b.mktNewSource({ kind: "file", means, brandId: means === "never" ? null : 1, name: "Before.csv", basis: means === "people" ? "consent" : null, told: "", dated: null, rowsTotal: rows.length }), 0, rows);
    await bring("people", ["old", "ben", "cat", "dee"].map((x) => ({ email: `${x}@acme.example` }))); await bring("people", [{ email: "new@acme.example", was: "old@acme.example" }]); await bring("said_no", [{ email: "cat@acme.example" }]); await bring("never", [{ email: "dee@acme.example" }]);
    const now = () => saidTo(p.st, 1, EMAILS); expect(now()).toEqual(["yes", "yes", "no", "blocked"]);
    p.again(); await settled(); await fromMenu("Download", "Everybody"); await waitFor(() => expect(saved).toHaveBeenCalled()); p.again("contacts/import"); await choose(["Contacts.csv", file(0)]); expect(parseCsv(file(0)).slice(1).map((r) => r[0]).sort()).toEqual([...EMAILS].sort());      // (each of them once)
    await step("What’s in it?"); await pick("People who’ve agreed to hear from you"); await press("Go on"); await step("Is this what its columns are?"); await press("Go on"); await step(/How did they agree/); await pick("They asked for it"); await tick("I don’t know when"); await user.type(screen.getByRole("textbox", { name: "What were they told?" }), "As before"); await tick(/None of these/); await press("Go on"); await step("What will happen");
    await press(/^Import \d/); await screen.findByText(/ is in\.$/, { selector: "h3" }); expect(now()).toEqual(["yes", "yes", "no", "blocked"]);
    // the list of who has unsubscribed has the old address of one of them too
    await bring("people", [{ email: "cat.new@acme.example", was: "cat@acme.example" }]); p.again("contacts"); await settled(); await fromMenu("Download", "Everybody who’s unsubscribed"); await waitFor(() => expect(saved).toHaveBeenCalledTimes(2)); p.again("contacts/import"); await choose(["Unsubscribed.csv", file(1)]); expect(parseCsv(file(1)).slice(1).map((r) => r[0]).sort()).toEqual(["cat.new@acme.example", "cat@acme.example"]);
    await step("What’s in it?"); await pick("People who’ve unsubscribed"); await press("Go on"); await step("Is this what its columns are?"); await press("Go on"); await step("What will happen"); await press("Keep 2 as unsubscribed"); await screen.findByText(/^Unsubscribed\.csv is in\.$/, { selector: "h3" }); expect(saidTo(p.st, 1, [...EMAILS, "cat.new@acme.example"])).toEqual(["yes", "yes", "no", "blocked", "no"]);
  });
});

describe("what's kept about people", () => {
  const open = async () => { await fromMenu("More", "Fields…"); return dialog("Fields"); };
  it("a field can be made, renamed and deleted; one that's in use says by what, beside it", async () => {
    const { st } = openPeople("contacts"); await settled(); const d = await open();
    await user.click(d.getByRole("button", { name: "Add it" })); expect(d.getByRole("alert")).toHaveTextContent("Give it a name."); await user.type(d.getByRole("textbox", { name: "New field" }), "Favourite class"); await user.click(d.getByRole("button", { name: "Add it" })); await waitFor(() => expect(st.fields.map((f) => f.label)).toContain("Favourite class"));
    const city = d.getByRole("textbox", { name: "Name of City" }); fireEvent.change(city, { target: { value: "Town" } }); fireEvent.blur(city); await waitFor(() => expect(st.fields.find((f) => f.key === "city")!.label).toBe("Town"));
    await user.click(d.getByRole("button", { name: "Delete Member" })); await user.click((await dialog("Delete “Member”?")).getByRole("button", { name: "Delete it" })); const why = await d.findByRole("alert"); expect(why).toHaveTextContent(/“Member” is used by/); expect(within(why.closest("li")!).getByRole("textbox")).toHaveValue("Member"); expect(st.fields.some((f) => f.key === "member")).toBe(true);
    await user.click(d.getByRole("button", { name: "Delete Joined" })); await user.click((await dialog("Delete “Joined”?")).getByRole("button", { name: "Cancel" })); expect(st.fields.some((f) => f.key === "joined")).toBe(true);
  });
  it("a name that's typed and not added yet isn't lost by pressing Done", async () => {
    const { st } = openPeople("contacts"); await settled(); const d = await open(); await user.type(d.getByRole("textbox", { name: "New field" }), "Shoe size"); await user.click(d.getByRole("button", { name: "Add it" })); await user.click(await d.findByRole("button", { name: "Delete Shoe size" })); await user.click((await dialog("Delete “Shoe size”?")).getByRole("button", { name: "Delete it" }));
    await waitFor(() => expect(d.queryByRole("button", { name: "Delete Shoe size" })).toBeNull()); await waitFor(() => expect((d.getByRole("textbox", { name: "New field" }).closest("[role=dialog]") as HTMLElement).contains(document.activeElement)).toBe(true));      // (the keyboard's still in here)
    await user.type(d.getByRole("textbox", { name: "New field" }), "Favourite class"); await user.click(d.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull()); expect(st.fields.map((f) => f.label)).toContain("Favourite class");
  });
});

describe("on a phone", () => {
  it("downloads and Fields are under More, and everybody shown can still be ticked", async () => {
    screenIs("phone"); const { st } = openPeople("contacts"); await settled(); expect(screen.queryByRole("button", { name: "Download" })).toBeNull();
    await fromMenu("More", "Download everybody who’s unsubscribed"); await waitFor(() => expect(saved).toHaveBeenCalled());
    await user.click(rows()[0]!.querySelector("input")!); await press("Tick all 100"); expect(said()).toBe("100 ticked"); expect(st.contacts.size).toBeGreaterThan(100);
  });
});
