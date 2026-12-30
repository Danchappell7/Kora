/* Audiences: making them, who's in one, who of them can get anything, and taking people off. */
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { loadAllChunks } from "../../../lib/lazyLoad";
import { CrmError } from "../../data/backend";
import { user } from "../email/testUser";
import { dialog, fromMenu, openPeople, press, screenIs } from "./Contacts.testkit";

beforeAll(loadAllChunks, 60_000);
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); screenIs("wide"); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const line = async (name: string) => (await screen.findByRole("link", { name })).closest("tr")!, said = () => document.querySelector(".kcm-p-total")!.textContent;
const GUESTS = 3, MEMBERS = 1;      // (the sample's own: a list, and rules)

describe("all of them", () => {
  it("say what fills each and how many it is; rules are counted one at a time", async () => {
    let on = 0, most = 0; const { st } = openPeople("audiences", {}, (_, t) => { const real = t.backend.mktContacts.bind(t.backend); vi.spyOn(t.backend, "mktContacts").mockImplementation(async (a) => { most = Math.max(most, ++on); await new Promise((r) => setTimeout(r, 15)); on--; return real(a); }); });
    const members = await line("Members"); expect(members).toHaveTextContent("Member is yes"); await waitFor(() => expect(members).toHaveTextContent(`${[...st.contacts.values()].filter((c) => c.attrs.member === true).length} people`)); await waitFor(async () => expect(await line("Regulars in Leeds")).toHaveTextContent(/\d+ (people|person)/));
    expect(await line("Open weekend guests")).toHaveTextContent(`A list${st.members.get(GUESTS)!.size} people`); expect(most).toBe(1);
  });
  it("one about a field that's gone is said, and not counted", async () => {
    let asked!: { mock: { calls: unknown[][] } }; openPeople("audiences", {}, (st, t) => { st.fields = st.fields.filter((f) => f.key !== "member"); asked = vi.spyOn(t.backend, "mktContacts"); });
    const members = await line("Members"); expect(members).toHaveTextContent(/isn’t here any more.*–/); await waitFor(async () => expect(await line("Regulars in Leeds")).toHaveTextContent(/\d+ (people|person)/)); expect(asked.mock.calls.map(([a]) => (a as { audience: number }).audience)).toEqual([2]);
  });
  it("one that's just been made isn't said to be gone while the page reads them again", async () => {
    const { t } = openPeople("audiences"); await line("Members"); await press("New list"); const d = await dialog("New list"); await user.type(d.getByRole("textbox", { name: "Name" }), "Friday class"); const slow = t.backend.hold("mktSetup");
    await user.click(d.getByRole("button", { name: "Make the list" })); await slow.reached; expect(await screen.findByText("Making it…")).toBeInTheDocument(); expect(screen.queryByText("That audience isn’t here any more")).toBeNull();
    slow.release(); expect(await screen.findByRole("heading", { name: "Friday class", level: 2 })).toBeInTheDocument();
  });
  it("none yet: says what one is; a list needs a name, and is opened once it's made", async () => {
    const { st } = openPeople("audiences", { data: "empty" }); expect(await screen.findByText("No audiences yet")).toBeInTheDocument(); await press("New list"); const d = await dialog("New list"); await user.click(d.getByRole("button", { name: "Make the list" })); expect(d.getByRole("alert")).toHaveTextContent("Give it a name."); expect(st.audiences.size).toBe(0);
    await user.type(d.getByRole("textbox", { name: "Name" }), "Friday class"); await user.click(d.getByRole("button", { name: "Make the list" })); expect(await screen.findByRole("heading", { name: "Friday class", level: 2 })).toBeInTheDocument(); expect(await screen.findByText("Nobody on it yet")).toBeInTheDocument(); expect(window.location.pathname).toBe("/crm/campaigns/audiences/1");
  });
  it("from rules, with how many match before it's made", async () => {
    const { st } = openPeople("audiences"); await line("Members"); await press("New from rules"); const d = await dialog("New audience from rules"); await user.type(d.getByRole("textbox", { name: "Name" }), "Not members"); await user.click(d.getByRole("button", { name: "Add a rule" })); await user.click(await screen.findByRole("option", { name: "Member" })); await user.click(d.getByRole("button", { name: "Member is: yes" })); await user.click(await screen.findByRole("option", { name: "no" })); const n = [...st.contacts.values()].filter((c) => c.attrs.member !== true).length; expect(await d.findByText(`${n} people match`)).toBeInTheDocument();
    await user.click(d.getByRole("button", { name: "Make the audience" })); expect(await screen.findByRole("heading", { name: "Not members", level: 2 })).toBeInTheDocument(); await waitFor(() => expect(said()).toBe(`${n} people`));
  });
});

describe("one of them", () => {
  it("says who's in it, and how many of those can get anything, by brand", async () => {
    const { t, st } = openPeople(`audiences/${GUESTS}`); await waitFor(() => expect(said()).toBe(`${st.members.get(GUESTS)!.size} people`)); const get = async (b: number) => (await t.backend.mktCount(b, { include: [{ audience: GUESTS }], exclude: [] })).get;
    const [a, b] = [await get(1), await get(2)]; expect(await screen.findByText(new RegExp(`^${a} people can get emails from Northwind Studio · ${b} (people|person) can get emails from Northwind Clay$`))).toBeInTheDocument();
    cleanup(); openPeople(`audiences/${GUESTS}`, {}, (s) => { for (const c of s.contacts.values()) c.consents.delete(2); }); expect(await screen.findByText(new RegExp(` · Nobody can get emails from Northwind Clay$`))).toBeInTheDocument();
  });
  it("people come off a list once, however often it's pressed, and Undo puts back the same ones", async () => {
    const { t, st } = openPeople(`audiences/${GUESTS}`); await screen.findByRole("table", { name: "Open weekend guests" }); const was = new Set(st.members.get(GUESTS)!), change = vi.spyOn(t.backend, "mktChangeList"), hold = t.backend.hold("mktChangeList"), boxes = document.querySelectorAll<HTMLElement>(".kcm-p-table tbody input");
    await user.click(boxes[0]!); await user.click(boxes[1]!); const off = screen.getByRole("button", { name: "Take off this list" }); fireEvent.click(off); fireEvent.click(off); await hold.reached; hold.release(); expect(await screen.findByText("2 people taken off Open weekend guests")).toBeInTheDocument(); expect(change).toHaveBeenCalledTimes(1); await waitFor(() => expect(said()).toBe(`${was.size - 2} people`));
    await press("Undo"); await waitFor(() => expect(said()).toBe(`${was.size} people`)); expect(new Set(st.members.get(GUESTS)!)).toEqual(was); expect(st.contacts.size).toBeGreaterThan(400);
  });
  it("addresses that aren't in Contacts don't go on it, and are named: somebody has to say how they agreed first", async () => {
    const { st } = openPeople(`audiences/${GUESTS}`); await screen.findByRole("table", { name: "Open weekend guests" }); const c = [...st.contacts.values()].find((x) => !st.members.get(GUESTS)!.has(x.id))!, was = st.contacts.size; await press("Add people"); const d = await dialog("Add people to Open weekend guests"); await user.type(d.getByRole("textbox", { name: "Their addresses" }), `${c.email}, stranger@acme.example`); await user.click(d.getByRole("button", { name: "Add 2 people" }));
    expect(await d.findByText(/1 person added\. 1 address isn’t in Contacts, so it’s not on the list\./)).toBeInTheDocument(); expect(d.getByRole("list", { name: "Not in Contacts" })).toHaveTextContent("stranger@acme.example"); expect([st.members.get(GUESTS)!.has(c.id), st.contacts.size]).toEqual([true, was]);
  });
  it("more than a thousand addresses go on it, whichever thousand they're in", async () => {
    const { st } = openPeople(`audiences/${GUESTS}`); await screen.findByRole("table", { name: "Open weekend guests" }); const [a, b] = [...st.contacts.values()].filter((x) => !st.members.get(GUESTS)!.has(x.id)), text = Array.from({ length: 1100 }, (_, i) => (i === 5 ? a!.email : i === 1050 ? b!.email : `stranger${i}@acme.example`)).join("\n");
    await press("Add people"); const d = await dialog("Add people to Open weekend guests"); await user.type(d.getByRole("textbox", { name: "Their addresses" }), text); await user.click(d.getByRole("button", { name: "Add 1,100 people" }));
    expect(await d.findByText(/2 people added\. 1,098 addresses aren’t in Contacts/)).toBeInTheDocument(); expect([a!, b!].map((c) => st.members.get(GUESTS)!.has(c.id))).toEqual([true, true]);
  });
  it("is only deleted once somebody has said so, and the people stay", async () => {
    const { st } = openPeople("audiences/50", {}, (x) => { x.audiences.set(50, { ...x.audiences.get(GUESTS)!, id: 50, name: "Friday class" }); x.members.set(50, new Set(x.members.get(GUESTS)!)); }), was = st.contacts.size, drop = async (say: string) => { await fromMenu("More", "Delete…"); await user.click((await dialog("Delete “Friday class”?")).getByRole("button", { name: say })); };
    await screen.findByRole("heading", { name: "Friday class", level: 2 }); await drop("Cancel"); expect(st.audiences.has(50)).toBe(true);
    await drop("Delete it"); await line("Members"); await waitFor(() => expect(screen.queryByRole("link", { name: "Friday class" })).toBeNull()); expect([st.audiences.has(50), st.contacts.size, window.location.pathname]).toEqual([false, was, "/crm/campaigns/audiences"]);
  });
  it("can be renamed and deleted, and one a campaign is using can't: it says which", async () => {
    const { st } = openPeople(`audiences/${GUESTS}`); await screen.findByRole("table", { name: "Open weekend guests" }); await fromMenu("More", "Rename…"); const d = await dialog("Rename it"); fireEvent.change(d.getByRole("textbox", { name: "Name" }), { target: { value: "Weekend" } }); await user.click(d.getByRole("button", { name: "Save the name" })); expect(await screen.findByRole("heading", { name: "Weekend", level: 2 })).toBeInTheDocument(); expect(st.audiences.get(GUESTS)!.name).toBe("Weekend");
    cleanup(); const p = openPeople(`audiences/${MEMBERS}`); await screen.findByRole("heading", { name: "Members", level: 2 }); await fromMenu("More", "Delete…"); await user.click((await dialog("Delete “Members”?")).getByRole("button", { name: "Delete it" })); expect(await screen.findByText(/“Members” is used by the campaign/)).toBeInTheDocument(); expect(p.st.audiences.has(MEMBERS)).toBe(true);
    p.t.backend.failNext("mktDeleteAudience", new CrmError("OFFLINE", "You’re offline.")); await fromMenu("More", "Delete…"); await user.click((await dialog("Delete “Members”?")).getByRole("button", { name: "Cancel" })); expect(p.st.audiences.has(MEMBERS)).toBe(true);
  });
  it("its rules can be changed, and it's read again", async () => {
    const { st } = openPeople(`audiences/${MEMBERS}`); await waitFor(() => expect(said()).toBe(`${[...st.contacts.values()].filter((c) => c.attrs.member === true).length} people`)); await press("Change the rules"); const d = await dialog("Change the rules"); expect(d.getByRole("textbox", { name: "Name" })).toHaveValue("Members"); await user.click(d.getByRole("button", { name: "Member is: yes" })); await user.click(await screen.findByRole("option", { name: "no" })); await user.click(d.getByRole("button", { name: "Save the rules" }));
    await waitFor(() => expect(said()).toBe(`${[...st.contacts.values()].filter((c) => c.attrs.member !== true).length} people`)); expect(screen.getByText(/^Member is(n’t yes| no)$/)).toBeInTheDocument();
  });
  it("about a field that's gone says so instead of showing nobody", async () => { openPeople(`audiences/${MEMBERS}`, {}, (st) => { st.fields = st.fields.filter((f) => f.key !== "member"); }); expect(await screen.findByText(/isn’t here any more/)).toBeInTheDocument(); expect(screen.queryByText("Nobody matches at the moment")).toBeNull(); expect(screen.queryByText(/can get emails/)).toBeNull(); });
  it("that somebody deleted has a way back", async () => { openPeople("audiences/99"); expect(await screen.findByText("That audience isn’t here any more")).toBeInTheDocument(); await press("See the others"); await line("Members"); });
});
