/* Importing contacts, as somebody does it: nothing is chosen for them, no no is ever lost, and it can be left and come back to. */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ContactSource } from "../../../../supabase/functions/_shared/campaigns/types";
import { loadAllChunks } from "../../../lib/lazyLoad";
import { CrmError } from "../../data/backend";
import { xlsx } from "../../lib/xlsx";
import { user } from "../email/testUser";
import { choose, clearImports, dialog, hiding, line, oneBrand, openPeople, pick, press, saidTo, screenIs, select, step, tick } from "./Contacts.testkit";
import { broughtIn, clearDesks } from "./ImportContacts";
import { imports } from "./importJob";

const { saved, slow } = vi.hoisted(() => ({ saved: vi.fn(), slow: { next: null as Promise<void> | null } }));
/** `slow.next`: the next look through a file waits for it. */
vi.mock("./ImportContacts.read", async (real) => { const r = await real<typeof import("./ImportContacts.read")>(); return { ...r, lookThrough: async (...a: Parameters<typeof r.lookThrough>) => { const wait = slow.next; slow.next = null; await wait; return r.lookThrough(...a); } }; });
vi.mock("../../lib/csv", async (real) => ({ ...(await real<object>()), download: saved }));
beforeAll(loadAllChunks, 60_000);
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); saved.mockClear(); clearDesks(); screenIs("wide"); });
afterEach(async () => { cleanup(); await clearImports(); vi.restoreAllMocks(); });

const IN = "contacts/import", go = () => press("Go on");
const say = async (words = "Ticked “Send me news” on the sign-up form") => user.type(screen.getByRole("textbox", { name: /What were they told|How was the address taken/ }), words);
/** Everything there is to say about how they agreed. */
const agreed = async (how = "They asked for it") => { await pick(how); await tick("I don’t know when"); await say(); await tick(/None of these addresses was bought/); await go(); };
const src = (id: number, name: string, at: string, x: Partial<ContactSource> = {}): ContactSource => ({ id, kind: "file", means: "people", brandId: 1, audienceId: null, name, basis: "consent", told: "", dated: null, rowsTotal: 10, rowsDone: 10, counts: { agreed: 10 }, offAt: null, lastAt: at, createdBy: "me", createdAt: at, ...x });
const EVERYONE = "Email,First name,Newsletter,City\nada@acme.example,Ada,subscribed,Leeds\nben@acme.example,Ben,unsubscribed,York\nkim@acme.example,Kim,,Leeds\nlee@acme.example,Lee,cleaned,\n";

describe("nothing is chosen for them", () => {
  it("not what's in it, not who for, not how they agreed; and each thing that's missing is said, one at a time, with the keyboard put there", async () => {
    openPeople(IN);
    await choose(["people.csv", "Email,First name\nada@acme.example,Ada\n"]);
    await step("What’s in it?");
    expect(screen.getAllByRole("radio").filter((x) => (x as HTMLInputElement).checked)).toEqual([]);
    await go();
    expect(await screen.findByRole("alert")).toHaveTextContent("Say what’s in it.");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("radio", { name: /People who’ve agreed/ })));
    await pick("People who’ve agreed to hear from you"); await go();
    expect(screen.getByRole("alert")).toHaveTextContent("Choose the brand.");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("radio", { name: "Northwind Studio" })));
    await pick("Northwind Studio"); await go();
    await step("Is this what its columns are?"); await go();
    await step("How did they agree to hear from Northwind Studio?");
    expect([...screen.getAllByRole("radio"), ...screen.queryAllByRole("checkbox")].filter((x) => (x as HTMLInputElement).checked)).toEqual([]);
    await go(); expect(screen.getByRole("alert")).toHaveTextContent("Say how they agreed. If you’re not sure, say that.");
    await pick("They asked for it"); await go(); expect(screen.getByRole("alert")).toHaveTextContent("Give a day, or say you don’t know it.");
    await tick("I don’t know when"); await go(); expect(screen.getByRole("alert")).toHaveTextContent("Say what you know, even if it’s only a few words.");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "What were they told?" })));
    await say(); await go(); expect(screen.getByRole("alert")).toHaveTextContent("Tick this, or leave the file out: people on a bought list haven’t agreed to hear from Northwind Studio.");
    await tick(/None of these addresses/); await go();
    await step("What will happen");
    expect(imports.all()).toEqual([]);                                             // and nothing has come in yet
  });
  it("what has the keyboard is brought clear of the bar at the bottom, and never while it's being pressed", async () => {
    const seen: string[] = [], had = Element.prototype.scrollIntoView; Element.prototype.scrollIntoView = function (this: Element) { seen.push(this.tagName); };
    try {
      openPeople(IN); await choose(["people.csv", "Email,First name\nada@acme.example,Ada\n"]); await step("What’s in it?"); await pick("People who’ve agreed to hear from you"); await pick("Northwind Studio"); await go(); await step("Is this what its columns are?"); await go(); await step(/^How did they agree/); await pick("They asked for it");
      const told = await screen.findByRole("textbox", { name: "What were they told?" }), on = screen.getByRole("button", { name: "Go on" }); seen.length = 0;
      told.focus(); expect(seen).toEqual(["TEXTAREA"]); on.focus(); expect(seen).toEqual(["TEXTAREA"]);
      fireEvent.pointerDown(told); told.focus(); await new Promise((r) => setTimeout(r, 150)); expect(seen).toEqual(["TEXTAREA"]); fireEvent.pointerUp(told); await waitFor(() => expect(seen).toEqual(["TEXTAREA", "TEXTAREA"]));
    } finally { Element.prototype.scrollIntoView = had; }
  });
  it("a day that hasn't come yet is asked for again", async () => {
    const { st } = openPeople(IN, { data: "empty" }, oneBrand);
    await choose(["people.csv", "Email\nada@acme.example\n"]); await step("What’s in it?");
    await pick("People who’ve agreed to hear from you"); await go(); await go(); await pick("They asked for it"); await say(); await tick(/None of these/);
    const day = async (words: string) => { await press(/^When they agreed: /); const box = await screen.findByRole("textbox", { name: "When they agreed, in words" }); await user.type(box, words); await user.type(box, "{Enter}"); };
    await day("in 3 days"); await go(); expect(screen.getByRole("alert")).toHaveTextContent("That day hasn’t come yet.");
    await day("3 Feb 2025"); await go(); await step("What will happen"); await press("Import 1 person");
    await screen.findByText("1 person can now get emails from Northwind Studio.");
    expect([...st.sources.values()].map((s) => [s.basis, s.told, s.dated])).toEqual([["consent", "Ticked “Send me news” on the sign-up form", "2025-02-03"]]);
  });
});

describe("the noes", () => {
  it("come in as noes and first, whatever the rest of the file is; and it says what will happen, and what did", async () => {
    const { t, st } = openPeople(IN, { data: "empty" }, oneBrand), made = vi.spyOn(t.backend, "mktNewSource");
    await choose(["everyone.csv", EVERYONE]);
    await step("What’s in it?"); await pick("People who’ve agreed to hear from you"); await go();
    await step("Is this what its columns are?"); await go(); await agreed();
    await step("What will happen");
    const will = [...document.querySelectorAll(".kcm-p-parts > div")].map((x) => [x.querySelector("dd")!.textContent, x.querySelector("dt")!.textContent]);
    expect(will).toEqual([["1", "can get emails"], ["1", "haven’t agreed"], ["1", "kept as unsubscribed"], ["1", "never to be emailed"]]);
    await press("Import 4 people");
    await screen.findByText("1 person kept as unsubscribed from Northwind Studio."); expect(screen.getByText("1 person never to be emailed.")).toBeInTheDocument(); expect(screen.getByText("1 person can now get emails from Northwind Studio.")).toBeInTheDocument();
    expect(made.mock.calls.map(([s]) => s.means)).toEqual(["never", "said_no", "people", "people"]);
    expect(saidTo(st, 1, ["ada@acme.example", "ben@acme.example", "kim@acme.example", "lee@acme.example"])).toEqual(["yes", "no", null, "blocked"]);
  });
  it("one that wasn't kept after all is said, and not counted as if it were", async () => {
    const { t } = openPeople(IN, { data: "empty" }, oneBrand), real = t.backend.mktImport.bind(t.backend); vi.spyOn(t.backend, "mktImport").mockImplementation((id, from, rows) => real(id, from, rows.map((r) => (r.email === "odd@acme.example" ? { ...r, email: "odd" } : r))));
    await choose(["Unsubscribed.csv", "Email\nada@acme.example\nodd@acme.example\n"]); await step("What’s in it?"); await go(); await go(); await press("Keep 2 as unsubscribed");
    expect(await screen.findByText("1 person kept as unsubscribed from Northwind Studio.")).toBeInTheDocument(); expect(screen.getByText("1 address wasn’t kept: email can’t be sent there.")).toBeInTheDocument();
  });
  it("a file that says itself that they said no isn't brought in as people who agreed without being asked about", async () => {
    openPeople(IN);
    await choose(["Unsubscribed.csv", "Email\nada@acme.example\nben@acme.example\n"]); await step("What’s in it?");
    expect(screen.getByRole("radio", { name: /People who’ve unsubscribed/ })).toBeChecked();
    await pick("People who’ve agreed to hear from you"); await pick("Northwind Studio");
    expect(screen.getByText(/they’ll get email they’ve asked not to have/)).toBeInTheDocument();
    await go(); const q = await dialog("Did these people really agree?"); await user.click(q.getByRole("button", { name: "Go back" }));
    expect(await step("What’s in it?")).toBeInTheDocument();
    await go(); await user.click((await dialog("Did these people really agree?")).getByRole("button", { name: "They agreed" }));
    await step("Is this what its columns are?");
  });
  it("one brand's no is every brand's when they're one company, and nobody can take it back here", async () => {
    const { st } = openPeople(IN); const email = [...st.contacts.values()].find((c) => c.state === "ok" && c.consents.get(1)?.status === "subscribed" && c.consents.get(2)?.status === "subscribed")!.email;
    await choose(["Left.csv", `Email\n${email}\nnew@acme.example\n`]); await step("What’s in it?");
    await pick("People who’ve unsubscribed"); await pick("Northwind Studio");
    expect(screen.getByText("Your brands are one company here, so whoever unsubscribes from one unsubscribes from them all.")).toBeInTheDocument();
    await go(); await go(); await step("What will happen");
    expect(screen.getByText("From every brand here. Only they can change that, so it can’t be undone.")).toBeInTheDocument();
    await press("Keep 2 as unsubscribed"); await screen.findByText("2 people kept as unsubscribed from every brand here.");
    expect([saidTo(st, 1, [email, "new@acme.example"]), saidTo(st, 2, [email, "new@acme.example"])]).toEqual([["no", "no"], ["no", "no"]]);
    await user.click(within(screen.getByText("2 people kept as unsubscribed from every brand here.").closest(".kcm-p-job") as HTMLElement).getByRole("button", { name: "Take it back…" })); await user.click((await dialog("Take Left.csv back?")).getByRole("button", { name: "Take it back" }));
    await screen.findByRole("heading", { name: /Left\.csv was taken back/ });
    expect(saidTo(st, 1, [email, "new@acme.example"])).toEqual(["no", "no"]);
  });
  it("an answer nobody can explain has to be explained before anything goes on", async () => {
    const { st } = openPeople(IN, { data: "empty" }, oneBrand);
    await choose(["people.csv", "Email,Newsletter\nada@acme.example,subscribed\nben@acme.example,Zebra\n"]); await step("What’s in it?");
    await pick("People who’ve agreed to hear from you"); await go(); await step("Is this what its columns are?"); await go();
    expect(screen.getByRole("alert")).toHaveTextContent("There’s one thing to say first.");
    expect(await step("Is this what its columns are?")).toBeInTheDocument();
    await select("What “Zebra” means: Choose", "They’ve unsubscribed"); expect(screen.queryByRole("alert")).toBeNull();
    await go(); await agreed(); await press("Import 2 people"); await screen.findByText(/kept as unsubscribed/);
    expect(saidTo(st, 1, ["ada@acme.example", "ben@acme.example"])).toEqual(["yes", "no"]);
  });
  it("nor is anything asked that changes nobody: in the old place's list of who unsubscribed, the day each of them did says it all", async () => {
    openPeople(IN); await choose(["unsubscribed_members.csv", "Email,Marketing preference,Unsub time\nada@acme.example,Weekly,2026-01-11 08:00:00\nben@acme.example,Monthly,2026-02-11 08:00:00\n"]);
    await step("What’s in it?"); await pick("Northwind Studio"); await go(); await step("Is this what its columns are?");
    expect(screen.getByText(/It changes nothing here: everybody in this file has unsubscribed/)).toBeInTheDocument(); expect(screen.queryByRole("button", { name: /^What “Weekly” means/ })).toBeNull();
    await go(); await step("What will happen"); expect(await screen.findByRole("button", { name: "Keep 2 as unsubscribed" })).toBeInTheDocument(); expect(screen.queryByText(/can’t be read/)).toBeNull();
  });
  it("two lists side by side: the people under “Unsubscribed” become a file of their own, and every one of them is a no", async () => {
    const { st } = openPeople(IN, { data: "empty" }, oneBrand);
    await choose(["studio.csv", "Subscribed,Unsubscribed\nada@acme.example,ben@acme.example\nkim@acme.example,ada@acme.example\n,lee@acme.example\n"]); await step("What’s in it?");
    await pick("People who’ve agreed to hear from you"); await go(); await step("Is this what its columns are?"); await go();
    expect(screen.getByRole("alert")).toHaveTextContent("There’s one thing to say first."); expect(screen.getByText("Say what “Unsubscribed” is.")).toBeInTheDocument();
    expect(screen.getByText(/There are 3 people under it who aren’t the ones on the same lines/)).toBeInTheDocument();
    await press("Make it a file of its own"); expect(screen.queryByRole("alert")).toBeNull(); expect(screen.getByText("It comes next, as a file of its own.")).toBeInTheDocument();
    await go(); await agreed(); await press("Import 2 people");
    await screen.findByText("studio, Unsubscribed"); await step("What’s in it?"); expect(screen.getByRole("radio", { name: /People who’ve unsubscribed/ })).toBeChecked();
    await go(); await go(); await press("Keep 3 as unsubscribed"); await waitFor(() => expect(imports.all().map((j) => j.state)).toEqual(["done", "done"]));
    expect(saidTo(st, 1, ["ada@acme.example", "ben@acme.example", "kim@acme.example", "lee@acme.example"])).toEqual(["no", "no", "yes", "no"]);
  });
  it("a heading half way down is pointed out before the people under it come in as people who agreed", async () => {
    openPeople(IN, { data: "empty" }, oneBrand);
    await choose(["studio.csv", "Email,Name\nada@acme.example,Ada\nUNSUBSCRIBED,\nben@acme.example,Ben\n"]); await step("What’s in it?");
    await pick("People who’ve agreed to hear from you"); await go(); await go(); await agreed(); await step("What will happen");
    const alert = screen.getByText(/A line in it says that somebody has unsubscribed, or can’t be emailed, and Kanbo can’t tell who/); expect(alert).toHaveTextContent("line 3, “UNSUBSCRIBED”.");
    expect(screen.getByText(/If it’s a heading for the people below it, they’d be imported as people who agreed/)).toBeInTheDocument();
  });
  it("what Excel hides is said before anything's decided", async () => {
    openPeople(IN, { data: "empty" }, oneBrand);
    await choose(["studio.xlsx", await hiding(line(1, "Email") + line(2, "ada@acme.example") + line(3, "ben@acme.example", ' hidden="1"'))]); await step("What’s in it?");
    expect(screen.getByText(/^Excel hides a sheet in this workbook, “Old & gone”, so Kanbo hasn’t read it\. If there’s anybody on it, unhide it/)).toBeInTheDocument();
    expect(screen.getByText(/^Excel hides 1 of its lines, because of a filter perhaps\. They’re in the file all the same/)).toBeInTheDocument();
    await pick("People who’ve agreed to hear from you"); await go(); await go(); await agreed(); await step("What will happen");
    expect(screen.getByText(/Kanbo reads words, not colours, crossed-out names or comments/)).toBeInTheDocument();
  });
  it("our own download, for one of two brands: a yes to the other isn't one to this, and what they've said about its columns is still said after going back", async () => {
    const { st } = openPeople(IN, {}, (s) => { s.oneCompany = false; });
    await choose(["Contacts.csv", "Email,First name,Agreed to emails from Northwind Studio,Agreed to emails from Northwind Clay,Stopped everything,Can’t be emailed because,Added,Front desk\nada@acme.example,Ada,yes,no,,,2026-01-01,\nben@acme.example,Ben,no,yes,,,2026-01-01,\nkim@acme.example,Kim,yes,yes,,,2026-01-01,left\nlee@acme.example,Lee,yes,,,,2026-01-01,\n"]);
    await step("What’s in it?"); expect(screen.getByText(/, from Kanbo/)).toBeInTheDocument(); await pick("People who’ve agreed to hear from you"); await pick("Northwind Studio"); await go(); await step("Is this what its columns are?");
    await select("What “Front desk” is: Leave it out", "Who’s unsubscribed"); await press(/What it is/); await step("What’s in it?"); await go(); await step("Is this what its columns are?");
    expect(screen.getByRole("button", { name: "What “Front desk” is: Who’s unsubscribed" })).toBeInTheDocument();
    await press(/What it is/); await pick("Northwind Clay"); await go(); expect(await screen.findByRole("button", { name: "What “Front desk” is: Who’s unsubscribed" })).toBeInTheDocument();     // another brand: only the brands' own columns are read again
    await go(); await agreed(); await press("Import 4 people"); await waitFor(() => expect(imports.all().map((j) => j.state)).toEqual(["done"]));
    expect([1, 2].map((b) => saidTo(st, b, ["ada@acme.example", "ben@acme.example", "kim@acme.example", "lee@acme.example"]))).toEqual([[null, null, null, null], ["no", "yes", "no", null]]);
  });
  it("a column for each brand: a yes in one isn't a yes to the other, and it's asked again for another brand", async () => {
    const { st } = openPeople(IN), text = "Email,Studio newsletter,Clay newsletter\nada@acme.example,Yes,\nben@acme.example,,Yes\nkim@acme.example,Yes,Yes\n";
    const col = (at: number) => within(document.querySelector<HTMLElement>(`#kcm-p-col-${at}`)!), what = (at: number) => col(at).getByRole("button", { name: /^What “(Studio|Clay) newsletter” is/ });
    const asked = (brand: string) => screen.queryAllByText(`More than one column here says who agreed. Is a yes in this one a yes to emails from ${brand}?`).map((x) => x.closest("li")!.id.slice(-1));
    const say = async (at: number, name: string) => { const b = col(at).getByRole("button", { name }); b.focus(); await user.click(b); await waitFor(() => expect(document.activeElement).toBe(what(at))); };       // the keyboard stays on the column
    const columns = async () => { await go(); await step("Is this what its columns are?"); await waitFor(() => expect(document.activeElement).toBe(document.querySelector("#kcm-p-step"))); };
    await choose(["both.csv", text], ["both again.csv", text]); await step("What’s in it?"); await pick("People who’ve agreed to hear from you"); await pick("Northwind Clay"); await columns();
    expect(asked("Northwind Clay")).toEqual(["1", "2"]);
    await go(); expect(screen.getByRole("alert")).toHaveTextContent("There are 2 things to say first."); expect(screen.getByText("Say whether “Studio newsletter” is about emails from Northwind Clay.")).toBeInTheDocument(); await waitFor(() => expect(document.activeElement).toBe(what(1)));
    await say(2, "Yes, it counts"); expect(asked("Northwind Clay")).toEqual(["1"]);
    await press(/What it is/); await columns(); expect(asked("Northwind Clay")).toEqual(["1"]);                      // (what's been said is still said)
    await say(1, "No, leave it out"); expect(asked("Northwind Clay")).toEqual([]); await go(); await agreed(); await press("Import 3 people");
    await waitFor(() => expect(saidTo(st, 2, ["ada@acme.example", "ben@acme.example", "kim@acme.example"])).toEqual([null, "yes", "yes"]));
    // the next file of the same: known for this brand, asked for the other
    await screen.findByText("both again.csv"); await pick("People who’ve agreed to hear from you"); await pick("Northwind Clay"); await columns(); await select("What “Studio newsletter” is: Leave it out", "Whether they agreed"); expect(asked("Northwind Clay")).toEqual(["1"]);
    await press(/What it is/); await pick("Northwind Studio"); await columns(); expect(asked("Northwind Studio")).toEqual(["1", "2"]);
    await say(1, "Yes, it counts"); await say(2, "No, leave it out"); await go(); await step("How did they agree to hear from Northwind Studio?");
  });
  it("a file with nobody's no in it says so before it comes in, while the brand's are still missing", async () => {
    openPeople(IN, { data: "empty" }, oneBrand); const note = () => screen.queryByText(/^Import the people who’ve unsubscribed next\. Nothing can be sent for Northwind Studio until they’re in\.$/), all = () => screen.queryByText(/^Is that everybody who’s unsubscribed\? /);
    const through = async (text: string) => { await choose(["people.csv", text]); await step("What’s in it?"); await pick("People who’ve agreed to hear from you"); await go(); await step(/columns/); await go(); await agreed(); await step("What will happen"); await screen.findByRole("button", { name: /^Import \d/ }); };
    await through("Email\nada@acme.example\n"); expect([note(), all()]).toEqual([expect.anything(), null]);
    await press("Leave it out"); await user.click((await dialog("Leave people.csv out?")).getByRole("button", { name: "Leave it out" }));
    // one or two in the same file open the door for the brand, so it asks whether that's all of them
    await through("Email,Notes\nada@acme.example,\nben@acme.example,please don’t email\n"); expect([note(), all()]).toEqual([null, expect.anything()]);
  });
  it("says which columns it went by and which didn't count, with what's in them, and takes them back there, before anything comes in", async () => {
    const { st } = openPeople(IN, { data: "empty" }, oneBrand), read = async () => { await step("What will happen"); return [...(await screen.findByRole("heading", { name: "How Kanbo read it" })).parentElement!.querySelectorAll("li")].map((x) => x.textContent); };
    await choose(["people.csv", `Email,Email opt out,Town,SMS consent,${["A", "B", "C", "D", "E", "F"].map((x) => `Class ${x}`).join(",")},Band\nada@acme.example,,Leeds,no,1,2,3,4,5,6,Current\nben@acme.example,yes,Leeds,yes,2,3,4,5,6,7,Current\nkim@acme.example,,Leeds,no,3,4,5,6,7,8,Moved on\n`]); await step("What’s in it?");
    await pick("People who’ve agreed to hear from you"); await go(); await go(); await agreed();
    expect(await read()).toEqual(["Who’s unsubscribed, going by “Email opt out” (yes).", "The other columns don’t count: “Band” (Current, Moved on), “Class A” (1, 2, 3), “Class B” (2, 3, 4), “Class C” (3, 4, 5), “Class D” (4, 5, 6), “Class E” (5, 6, 7), “Class F” (6, 7, 8), “Town” (Leeds) and 1 more. If one of them says who’s unsubscribed, go back and say so."]);
    await press("go back and say so"); await step("Is this what its columns are?");
    await select("What “Band” is: Leave it out", "Whether they agreed"); await select("What “Moved on” means: Choose", "They’ve unsubscribed"); await select("What “Current” means: Choose", "They agreed"); await go(); await go();
    expect((await read()).slice(0, 2)).toEqual(["Who’s unsubscribed, going by “Email opt out” (yes) and “Band” (Moved on).", "Who’s agreed, going by “Band” (Current). Anybody without a yes there hasn’t."]); expect(st.sources.size).toBe(0);
    await press("Import 3 people"); await screen.findByText("2 people kept as unsubscribed from Northwind Studio."); expect(saidTo(st, 1, ["ada@acme.example", "ben@acme.example", "kim@acme.example"])).toEqual(["yes", "no", "no"]);
  });
  it("columns are left out till somebody says so, and once all of them are kept it doesn't say that they aren't", async () => {
    openPeople(IN, { data: "empty" }, oneBrand); await choose(["people.csv", "Email,Town,Band\nada@acme.example,Leeds,Gold\n"]); await step("What’s in it?"); await pick("People who’ve agreed to hear from you"); await go(); await step("Is this what its columns are?");
    const said = () => [document.querySelector(".kcm-p-left > summary")!.textContent, !!screen.queryByText(/^Kanbo doesn’t keep these unless you say so/)];
    expect(said()).toEqual(["2 columns are left out", true]); await press("Keep 2 of them"); expect(said()).toEqual(["Nothing else is left out", false]);
  });
  it("quotes the answers it goes by, so a no that was made a yes by a slip is seen", async () => {
    openPeople(IN, { data: "empty" }, oneBrand);
    await choose(["people.csv", "Email,Subscribed,Notes\nada@acme.example,yes,\nben@acme.example,no,\nkim@acme.example,yes,please don’t email her any more: she asked us at the desk on Tuesday\n"]); await step("What’s in it?"); await pick("People who’ve agreed to hear from you"); await go();
    await select("What “no” means: Choose", "They agreed"); await go(); await agreed(); await step("What will happen");
    expect(await screen.findByText(/^Who’s agreed/)).toHaveTextContent("Who’s agreed, going by “Subscribed” (yes, no). Anybody without a yes there hasn’t."); expect(screen.getByText(/^Who’s unsubscribed/)).toHaveTextContent("Who’s unsubscribed, going by “Subscribed” and “Notes” (please don’t email her any more: she asked us at the desk…).");
  });
  it("a file in which nothing says who's unsubscribed says that, and one where nobody has says what it went by", async () => {
    openPeople(IN, { data: "empty" }, oneBrand);
    for (const [text, says] of [["Email,Town\nada@acme.example,Leeds\n", ["Nothing in it says who’s unsubscribed.", "Its columns don’t count: “Town” (Leeds). If one of them says who’s unsubscribed, go back and say so."]], ["Email,Unsubscribed\nada@acme.example,no\n", ["Nobody in it has unsubscribed, going by “Unsubscribed”."]]] as const) {
      await choose(["people.csv", text]); await step("What’s in it?"); await pick("People who’ve agreed to hear from you"); await go(); await go(); await agreed(); await step("What will happen");
      expect([...(await screen.findByRole("heading", { name: "How Kanbo read it" })).parentElement!.querySelectorAll("li")].map((x) => x.textContent)).toEqual(says);
      await press("Leave it out"); await user.click((await dialog("Leave people.csv out?")).getByRole("button", { name: "Leave it out" })); await step("Import contacts");
    }
  });
  it("says that nothing can be sent until they're in, brand by brand, and stops saying it once they are", async () => {
    const { st } = openPeople(IN, {}, (s) => { s.oneCompany = false; for (const [id, x] of s.sources) if (x.means === "said_no") s.sources.delete(id); });
    const line = (brand: string) => within(screen.getByRole("heading", { name: brand, level: 4 }).parentElement!).getByText("Everybody who’s unsubscribed").closest("li")!;
    await step("Import contacts");
    expect(line("Northwind Clay")).toHaveTextContent("not in yet. Not yet. Nothing can be sent for Northwind Clay until they’re in.");
    await choose(["Unsubscribed.csv", "Email\nada@acme.example\n"]); await step("What’s in it?"); await pick("Northwind Clay"); await go(); await go(); await press("Keep 1 as unsubscribed");
    await waitFor(() => expect(line("Northwind Clay")).toHaveTextContent(": in. 1 person so far. While"));
    expect(line("Northwind Studio")).toHaveTextContent("not in yet"); expect(line("Northwind Studio")).not.toHaveTextContent("shared one list");
    expect([...st.sources.values()].filter((s) => s.means === "said_no").map((s) => s.brandId)).toEqual([2]);
    // nor do the addresses that bounced, on top of another brand's list, make up this one's
    await choose(["Bounced.csv", "Email\nlee@acme.example\n"]); await step("What’s in it?"); await pick("Addresses never to write to"); await go(); await go(); await press("Keep 1 as never to be emailed"); await screen.findByText("1 person never to be emailed.");
    await waitFor(() => expect(screen.getByText("Addresses that bounced, and people who reported spam").closest("li")).toHaveTextContent(": in.")); expect(line("Northwind Studio")).toHaveTextContent("not in yet");
  });
  it("brands of one company that shared a list: each has to be told so, and it says how", async () => {
    openPeople(IN, {}, (s) => { s.oneCompany = true; for (const [id, x] of s.sources) if (x.means === "said_no") s.sources.delete(id); s.sources.set(80, src(80, "Left.csv", "2026-12-01T10:00:00Z", { means: "said_no", basis: null, counts: { saidNo: 10 } })); });
    const line = async (brand: string) => within((await screen.findByRole("heading", { name: brand, level: 4 })).parentElement!).getByText("Everybody who’s unsubscribed").closest("li")!;
    expect(await line("Northwind Studio")).toHaveTextContent(": in. 10 people so far."); expect(await line("Northwind Clay")).toHaveTextContent("Not yet. Nothing can be sent for Northwind Clay until they’re in. If your brands shared one list, import the same file for this one too.");
  });
  it("a file whose only noes are addresses that bounced hasn't got the people who unsubscribed in it: it asks for those next", async () => {
    openPeople(IN, { data: "empty" }, oneBrand);
    await choose(["people.csv", "Email,Newsletter\nada@acme.example,subscribed\nlee@acme.example,cleaned\n"]); await step("What’s in it?"); await pick("People who’ve agreed to hear from you"); await go(); await go(); await agreed(); await step("What will happen");
    expect(await screen.findByText("Import the people who’ve unsubscribed next. Nothing can be sent for Northwind Studio until they’re in.")).toBeInTheDocument(); expect(screen.queryByText(/^Is that everybody who’s unsubscribed\?/)).toBeNull();
    await press("Import 2 people"); await screen.findByText("1 person never to be emailed."); expect(within(screen.getByText("Everybody who’s unsubscribed").closest("li")!).getByText(/Nothing can be sent for Northwind Studio until they’re in\./)).toBeInTheDocument();
  });
});

describe("what's odd in it is said, and decided by them", () => {
  it("a day for some, a job's address, and lines that can't be read", async () => {
    const { st } = openPeople(IN, { data: "empty" }, oneBrand);
    await choose(["signed up.csv", "Email,Opt-in date\nada@acme.example,2025-03-04\nben@acme.example,\npostmaster@acme.example,2025-03-04\nnot an address,2025-03-04\n"]); await step("What’s in it?");
    await pick("People who’ve agreed to hear from you"); await go(); await go();
    await pick("They asked for it"); await tick("I don’t know when"); await say(); await tick(/None of these/); await go(); await step("What will happen");
    expect(screen.getByText(/1 line is left out: nobody’s address is on it, or it can’t be read\. It’s line 5, “not an address”: it isn’t an address\./)).toBeInTheDocument();
    await press(/^Import \d/);
    expect(screen.getByRole("alert")).toHaveTextContent("There’s something to answer first."); expect(st.sources.size).toBe(0);
    await user.click(within(screen.getByText(/The file says when the others agreed, and not for 1 person/).closest("fieldset")!).getByText("They haven’t agreed"));
    await user.click(within(screen.getByText(/1 address reaches a job rather than a person/).closest("fieldset")!).getByText("Leave them out"));
    await press("Download it");
    expect([saved.mock.calls[0]![0], String(saved.mock.calls[0]![1]).replace("\ufeff", "")]).toEqual([expect.stringMatching(/^signed up, lines left out .*\.csv$/), "Line,Why,Email,Opt-in date\r\n5,It isn’t an address.,not an address,2025-03-04\r\n"]);
    await press("Import 2 people"); await screen.findByText(/^1 person hasn’t agreed\. They’re in your contacts, and get nothing until they do\.$/);
    // and who didn't come in is still said once it's done
    expect([...document.querySelectorAll(".kcm-p-did li")].slice(-2).map((x) => x.textContent)).toEqual(["1 line was left out: nobody’s address is on it, or it can’t be read (line 5).", "1 address was left out: it reaches a job rather than a person."]);
    expect(saidTo(st, 1, ["ada@acme.example", "ben@acme.example", "postmaster@acme.example"])).toEqual(["yes", null, undefined]);
  });
  it("not sure how they agreed: everybody comes in, and nobody gets anything", async () => {
    const { st } = openPeople(IN, { data: "empty" }, oneBrand);
    await choose(["people.csv", "Email\nada@acme.example\npostmaster@acme.example\n"]); await step("What’s in it?");
    await pick("People who’ve agreed to hear from you"); await go(); await go(); await pick("I’m not sure"); await go(); await step("What will happen");
    expect(screen.getByText("You weren’t sure how they agreed, so none of them gets an email.")).toBeInTheDocument();
    await press("Import 2 people"); await screen.findByText("2 people haven’t agreed. They’re in your contacts, and get nothing until they do.");
    expect(saidTo(st, 1, ["ada@acme.example", "postmaster@acme.example"])).toEqual([null, null]);
  });
  it("the wrong line taken for the names: they say which it is, and every column is read again", async () => {
    openPeople(IN, { data: "empty" }, oneBrand);
    await choose(["odd.csv", "Email,Status,Notes\nMail,Newsletter,Notes\nada@acme.example,yes,\nben@acme.example,no,\n"]); await step("What’s in it?");
    await pick("People who’ve agreed to hear from you"); await go(); await step("Is this what its columns are?");
    expect(screen.getByText("Line 1 names its columns.", { exact: false })).toBeInTheDocument();
    await press("That’s wrong");
    const lines = screen.getByRole("combobox", { name: "The line that names the columns" }); expect(within(lines).getAllByRole("option").map((o) => o.textContent)).toEqual(["None: the people start straight away", "1: Email, Status, Notes", "2: Mail, Newsletter, Notes", "3: ada@acme.example, yes", "4: ben@acme.example, no"]);
    // two of them, quickly: the last one counts, whichever is read first
    let first!: () => void; slow.next = new Promise<void>((r) => { first = r; }); fireEvent.change(lines, { target: { value: "-1" } }); fireEvent.change(lines, { target: { value: "1" } });
    await screen.findByRole("button", { name: "What “Newsletter” is: Whether they agreed" }); first(); await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(lines).toHaveValue("1"); expect(screen.getByRole("button", { name: "What “Newsletter” is: Whether they agreed" })).toBeInTheDocument(); expect(screen.queryByRole("button", { name: /What “Status” is/ })).toBeNull();
  });
});

describe("one file after another", () => {
  it("each in its turn; the same columns are the same again, and how they agreed is offered, not assumed", async () => {
    openPeople(IN, { data: "empty" }, oneBrand);
    await choose(["part 1.csv", "Email,Subscription status\nada@acme.example,Zebra\n"], ["part 2.csv", "Email,Subscription status\nben@acme.example,Zebra\n"]);
    await step("What’s in it?"); expect(screen.getByText(/File 1 of 2/)).toBeInTheDocument();
    await pick("People who’ve agreed to hear from you"); await go(); await select("What “Zebra” means: Choose", "They agreed"); await go(); await agreed(); await press("Import 1 person");
    await waitFor(() => expect(screen.getByText("part 2.csv")).toBeInTheDocument()); expect(screen.getByText(/File 2 of 2/)).toBeInTheDocument();
    expect(screen.getAllByRole("radio").filter((x) => (x as HTMLInputElement).checked)).toEqual([]);
    await pick("People who’ve agreed to hear from you"); await go(); await step("Is this what its columns are?"); await go(); await step(/How did they agree/);
    expect(screen.getAllByRole("radio").filter((x) => (x as HTMLInputElement).checked)).toEqual([]);
    await press("The same as part 1.csv"); await go(); await step("What will happen"); await press("Import 1 person");
    await waitFor(() => expect(imports.all().map((j) => j.state)).toEqual(["done", "done"]));
  });
  it("a workbook's sheets are files of their own, and its empty ones nobody's business", async () => {
    const col = (title: string) => ({ title, kind: "text" as const });
    const bytes = await xlsx([{ name: "Members", columns: [col("Email")], rows: [["ada@acme.example"]] }, { name: "Empty", columns: [], rows: [] }, { name: "Unsubscribed", columns: [col("Email")], rows: [["ben@acme.example"]] }]);
    const { st } = openPeople(IN, { data: "empty" }, oneBrand);
    await choose(["studio.xlsx", bytes]); await step("What’s in it?"); expect(screen.getByText("studio.xlsx, Members")).toBeInTheDocument();
    await pick("People who’ve agreed to hear from you"); await go(); await go(); await agreed(); await press("Import 1 person");
    await screen.findByText("studio.xlsx, Unsubscribed"); expect(screen.getByRole("radio", { name: /People who’ve unsubscribed/ })).toBeChecked();
    await go(); await go(); await press("Keep 1 as unsubscribed");
    await waitFor(() => expect(saidTo(st, 1, ["ada@acme.example", "ben@acme.example"])).toEqual(["yes", "no"]));
    expect(await step("Import contacts")).toBeInTheDocument(); expect(screen.queryByText(/Empty/)).toBeNull();
  });
  it("one that can't be read says why, and the next still gets its turn", async () => {
    openPeople(IN, { data: "empty" }, oneBrand);
    await choose(["old.xls", "x"], ["people.csv", "Email\nada@acme.example\n"]);
    expect(await screen.findByText(/can’t be imported\. Kanbo can’t open that kind of spreadsheet/)).toBeInTheDocument();
    await press("Go on to people.csv"); await step("What’s in it?");
  });
});

describe("leaving, and pressing twice", () => {
  it("the file and what's been said about it are still there after looking at something else", async () => {
    const p = openPeople(IN);
    await choose(["people.csv", "Email,First name\nada@acme.example,Ada\n"]); await step("What’s in it?"); await pick("People who’ve agreed to hear from you"); await pick("Northwind Clay"); await go(); await go();
    await step("How did they agree to hear from Northwind Clay?"); await pick("They’re customers"); await say("At the till, for the receipt");
    p.again("contacts"); await screen.findByRole("table", { name: "Contacts" }); p.again(IN);
    await step("How did they agree to hear from Northwind Clay?");
    expect([(screen.getByRole("radio", { name: /They’re customers/ }) as HTMLInputElement).checked, (screen.getByRole("textbox", { name: /How was the address taken/ }) as HTMLTextAreaElement).value]).toEqual([true, "At the till, for the receipt"]);
  });
  it("it goes on while they look at something else, and is there when they're back", async () => {
    const p = openPeople(IN, { data: "empty" }, oneBrand), hold = p.t.backend.hold("mktImport");
    await choose(["Unsubscribed.csv", "Email\nada@acme.example\n"]); await step("What’s in it?"); await go(); await go(); await press("Keep 1 as unsubscribed");
    await hold.reached; await screen.findByText("Importing Unsubscribed.csv"); p.again("contacts");
    expect(await screen.findByText("Importing Unsubscribed.csv: 0 of 1.")).toBeInTheDocument();
    hold.release(); expect(await screen.findByText("Unsubscribed.csv is in.", { selector: "p" })).toBeInTheDocument();
    await user.click(screen.getByRole("link", { name: "See what happened" })); expect(await screen.findByText("1 person kept as unsubscribed from Northwind Studio.")).toBeInTheDocument();
  });
  it("stopped, carried on and taken back with the keyboard, which stays on that file; and all of it is in once", async () => {
    const { t, st } = openPeople(IN, { data: "empty" }, oneBrand), hold = t.backend.hold("mktImport"), job = () => screen.getByText(/Unsubscribed\.csv/, { selector: "h3" }).closest("li")!, stays = (name: string) => waitFor(() => expect(document.activeElement).toBe(within(job()).getByRole("button", { name }))), atTop = () => waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Import contacts" })));
    await choose(["Unsubscribed.csv", "Email\nada@acme.example\nben@acme.example\n"]); await step("What’s in it?"); await go(); await go(); await press("Keep 2 as unsubscribed"); await hold.reached; await atTop();
    await press("Stop"); await stays("Carry on"); expect(job()).toHaveTextContent("Unsubscribed.csv is stopped, with 0 of 2 in."); hold.release();
    await press("Carry on"); await screen.findByText("2 people kept as unsubscribed from Northwind Studio."); expect([st.sources.get(1)!.rowsDone, saidTo(st, 1, ["ada@acme.example", "ben@acme.example"])]).toEqual([2, ["no", "no"]]);
    await user.click(within(job()).getByRole("button", { name: "Take it back…" })); await user.click((await dialog("Take Unsubscribed.csv back?")).getByRole("button", { name: "Take it back" })); await waitFor(() => expect(job()).toHaveTextContent("Unsubscribed.csv was taken back.")); await stays("Close");
    expect(saidTo(st, 1, ["ada@acme.example", "ben@acme.example"])).toEqual(["no", "no"]);
    await user.click(within(job()).getByRole("button", { name: "Close" })); await waitFor(() => expect(screen.queryByText(/Unsubscribed\.csv/, { selector: "h3" })).toBeNull()); await atTop();
  });
  it("pressed twice, it's one import", async () => {
    const { t, st } = openPeople(IN, { data: "empty" }, oneBrand), hold = t.backend.hold("mktNewSource");
    await choose(["Unsubscribed.csv", "Email\nada@acme.example\n"]); await step("What’s in it?"); await go(); await go();
    const button = await screen.findByRole("button", { name: "Keep 1 as unsubscribed" }); button.click(); button.click(); await hold.reached; hold.release();
    await screen.findByText("1 person kept as unsubscribed from Northwind Studio."); expect([imports.all().length, st.sources.size]).toEqual([1, 1]);
  });
  it("a new column or list is made once, even when what comes after it fails", async () => {
    const { t, st } = openPeople(IN, { data: "empty" }, oneBrand);
    await choose(["people.csv", "Email,Favourite class\nada@acme.example,Rowing\nben@acme.example,Yoga\n"]); await step("What’s in it?"); await pick("People who’ve agreed to hear from you"); await go();
    await select(/What “Favourite class” is: /, "Something new about them"); await go();
    await pick("They asked for it"); await tick("I don’t know when"); await say(); await tick(/None of these/);
    const { fireEvent } = await import("@testing-library/react"); fireEvent.change(screen.getByRole("combobox", { name: /Put them on a list/ }), { target: { value: "new" } });
    expect(screen.getByRole("textbox", { name: "Name of the new list" })).toHaveValue("people"); await go();
    t.backend.failNext("mktSaveAudience", new CrmError("OFFLINE", "You’re offline.")); await press("Import 2 people");
    expect(await screen.findByText("You’re offline.")).toBeInTheDocument();
    vi.spyOn(imports, "start").mockRejectedValueOnce(new CrmError("UNKNOWN", "This browser won’t.")); await press("Import 2 people");
    expect(await screen.findByText("This browser won’t.")).toBeInTheDocument(); await press("Import 2 people");
    await screen.findByText("2 people can now get emails from Northwind Studio.");
    expect([st.fields.map((f) => f.label), [...st.audiences.values()].map((a) => [a.name, st.members.get(a.id)!.size]), st.contacts.get(st.byEmail.get("ben@acme.example")!)!.attrs]).toEqual([["Favourite class"], [["people", 2]], { [st.fields[0]!.key]: "Yoga" }]);
  });
  it("the same file again: nobody new can get emails, and it says why", async () => {
    const { st } = openPeople(IN, { data: "empty" }, oneBrand);
    for (const said of ["2 people can now get emails from Northwind Studio.", "Nobody new can get emails from Northwind Studio."]) {
      await choose(["people.csv", "Email\nada@acme.example\nben@acme.example\n"]); await step("What’s in it?"); await pick("People who’ve agreed to hear from you"); await go(); await step(/columns/); await go(); await agreed(); await press("Import 2 people"); await screen.findByText(said);
    }
    expect(screen.getByText("2 people had agreed or unsubscribed here already, and that stays.")).toBeInTheDocument(); expect(saidTo(st, 1, ["ada@acme.example", "ben@acme.example"])).toEqual(["yes", "yes"]);
  });
  it("closing the tab asks first while there are files that haven't been gone through, wherever in Kanbo they've gone meanwhile", async () => {
    const on = new Set<unknown>(), add = window.addEventListener.bind(window), take = window.removeEventListener.bind(window), asks = () => { const e = { isTrusted: true, preventDefault: vi.fn() }; for (const f of on) (f as (e: unknown) => void)(e); return e.preventDefault.mock.calls.length > 0; };
    vi.spyOn(window, "addEventListener").mockImplementation((k: string, f: unknown) => { if (k === "beforeunload") on.add(f); add(k, f as EventListener); }); vi.spyOn(window, "removeEventListener").mockImplementation((k: string, f: unknown) => { if (k === "beforeunload") on.delete(f); take(k, f as EventListener); });
    const { again } = openPeople(IN); await step("Import contacts"); expect(asks()).toBe(false);
    await choose(["people.csv", "Email\nada@acme.example\n"], ["unsubscribed.csv", "Email\nben@acme.example\n"]); await step("What’s in it?"); expect(asks()).toBe(true);
    // over to Kanbo in the same page: nothing is lost by it, so it isn't asked
    const e = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(e); expect(e.defaultPrevented).toBe(false);
    again("settings"); expect(await screen.findByText("Tab: settings")).toBeInTheDocument(); expect(asks()).toBe(true); again(IN); await step("What’s in it?");
    await press("Leave it out"); await step("What’s in it?"); expect(asks()).toBe(true); await press("Leave it out"); await step("Import contacts"); expect(asks()).toBe(false);
  });
  it("leaving a file out asks first once there's something to lose", async () => {
    openPeople(IN);
    await choose(["people.csv", "Email\nada@acme.example\n"]); await step("What’s in it?"); await press("Leave it out"); await step("Import contacts");
    await choose(["people.csv", "Email\nada@acme.example\n"]); await step("What’s in it?"); await pick("People who’ve agreed to hear from you"); await pick("Northwind Studio"); await go(); await step(/columns/);
    await press("Leave it out"); await user.click((await dialog("Leave people.csv out?")).getByRole("button", { name: "Keep going" })); await step(/columns/);
    await press("Leave it out"); await user.click((await dialog("Leave people.csv out?")).getByRole("button", { name: "Leave it out" })); await step("Import contacts");
  });
});

describe("a few people, typed in", () => {
  it("go the same way as a file, and their proof says that somebody typed them", async () => {
    const { st } = openPeople(IN, { data: "empty" }, oneBrand);
    await press("Only a few? Type or paste them"); await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Names and addresses" })));
    await go(); expect(screen.getByRole("alert")).toHaveTextContent("Put at least one address in.");
    await user.type(screen.getByRole("textbox", { name: "Names and addresses" }), "Ada Lovelace, ada@acme.example\nsomebody without one"); await go(); await step("What’s in it?");
    expect(screen.getAllByRole("radio").filter((x) => (x as HTMLInputElement).checked)).toEqual([]);
    await pick("People who’ve agreed to hear from you"); await go(); await go(); await agreed();
    expect(await screen.findByText(/1 line is left out: nobody’s address is on it, or it can’t be read\. It’s “somebody without one”/)).toBeInTheDocument();
    await press("Import 1 person"); await screen.findByText("1 person can now get emails from Northwind Studio.");
    const c = st.contacts.get(st.byEmail.get("ada@acme.example")!)!; expect([c.firstName, c.lastName, [...st.sources.values()][0]!.name]).toEqual(["Ada", "Lovelace", expect.stringMatching(/^Typed list of \d+ \w{3} \d{4}$/)]);
  });
});

describe("what was imported before", () => {
  it("is one line a file, however many parts it went in as, and two a day apart are two", () => {
    const all = [src(6, "b.csv", "2026-12-29T10:05:00Z"), src(5, "a.csv: people who agreed", "2026-12-29T10:00:20Z"), src(4, "a.csv: people who unsubscribed", "2026-12-29T10:00:10Z", { means: "said_no" }), src(3, "a.csv: never to be emailed", "2026-12-29T10:00:00Z", { means: "never" }), src(2, "a.csv: people who agreed", "2026-12-28T10:00:20Z"), src(1, "a.csv: people who unsubscribed", "2026-12-28T10:00:10Z", { means: "said_no" })];
    expect(broughtIn(all).map((b) => [b.file, b.sources.map((s) => s.id)])).toEqual([["b.csv", [6]], ["a.csv", [3, 4, 5]], ["a.csv", [1, 2]]]);
    // the same file again straight away is another
    const twice = [src(4, "a.csv: people who agreed", "2026-12-29T10:00:30Z"), src(3, "a.csv: people who unsubscribed", "2026-12-29T10:00:20Z", { means: "said_no" }), src(2, "a.csv: people who agreed", "2026-12-29T10:00:10Z"), src(1, "a.csv: people who unsubscribed", "2026-12-29T10:00:00Z", { means: "said_no" })];
    expect(broughtIn(twice).map((b) => b.sources.map((s) => s.id))).toEqual([[3, 4], [1, 2]]);
  });
  const half = (lastAt: string) => (st: Parameters<NonNullable<Parameters<typeof openPeople>[2]>>[0]) => { const id = 90; st.sources.set(id, src(id, "Big.csv", lastAt, { rowsTotal: 75_000, rowsDone: 31_000 })); };
  it("somebody else's that's still on its way isn't called stopped; one that did stop is, with what to do", async () => {
    openPeople(IN, {}, half(new Date(Date.now() - 20_000).toISOString()));
    expect(await screen.findByText("It’s still being imported: 31,000 of 75,000 lines so far.")).toBeInTheDocument(); expect(screen.queryByText(/It stopped with/)).toBeNull();
    // taking it back would stop somebody at it, so it's said first
    const take = async (first: string) => { await user.click(within((await screen.findByText("Big.csv")).closest("li")!).getByRole("button", { name: "Take it back…" })); expect((await dialog("Take Big.csv back?")).getByText(/Whoever it says agreed stops getting emails from Northwind Studio, unless they’ve agreed on their own preferences page since\./).textContent).toMatch(new RegExp(`^${first}`)); };
    await take("It’s still being imported, and that stops. Whoever");
    cleanup(); openPeople(IN, {}, half(new Date(Date.now() - 3_600_000).toISOString()));
    expect(await screen.findByText("It stopped with 31,000 lines in, so nothing can be sent for Northwind Studio. Take it back, then import the file again.")).toBeInTheDocument(); await take("Whoever");
  });
  it("whoever began it takes back what got stuck, admin or not: only what isn't all in, however old it is, and never somebody else's", async () => {
    const at = "2026-01-05T10:00:00Z", put = (st: { sources: Map<number, ContactSource> }, id: number, name: string, more: Partial<ContactSource>) => { st.sources.set(id, src(id, name, at, more)); };
    const { st } = openPeople(IN, { campaigns: "write" }, (s, t) => {
      for (const id of [...s.sources.keys()]) s.sources.delete(id);
      const me = t.backend.space.me.id; put(s, 1, "Mine.csv: never to be emailed", { means: "never", brandId: null, basis: null, createdBy: me }); put(s, 2, "Mine.csv: people who unsubscribed", { means: "said_no", basis: null, createdBy: me, rowsTotal: 900, rowsDone: 400 });
      put(s, 3, "Theirs.csv", { createdBy: "somebody", rowsTotal: 90, rowsDone: 40 }); for (let i = 0; i < 9; i++) put(s, 10 + i, `Later ${i}.csv`, { createdBy: me });
    }), row = async (name: string) => (await screen.findByText(name)).closest("li")!;
    expect(await row("Theirs.csv")).toHaveTextContent("It stopped with 40 lines in, so nothing can be sent for Northwind Studio. Ask an owner or an admin to take it back, then import the file again."); expect(within(await row("Theirs.csv")).queryByRole("button")).toBeNull(); expect(within(await row("Later 8.csv")).queryByRole("button")).toBeNull();
    // a list of people who mustn't be written to holds up every brand
    expect(await row("Mine.csv")).toHaveTextContent("It stopped with 410 lines in, so nothing can be sent. Take it back, then import the file again."); expect(screen.queryByText("Later 0.csv")).toBeNull();
    await user.click(within(await row("Mine.csv")).getByRole("button", { name: "Take it back…" })); await user.click((await dialog("Take Mine.csv back?")).getByRole("button", { name: "Take it back" }));
    await waitFor(() => expect(st.sources.get(2)!.offAt).not.toBeNull()); expect(st.sources.get(1)!.offAt).toBeNull(); await waitFor(async () => expect((await row("Mine.csv")).textContent).not.toMatch(/It stopped/)); expect(screen.queryByText(/Only an owner or admin/)).toBeNull();
  });
  it("can be taken back by an owner or an admin: the yeses go, the people stay; and by nobody else", async () => {
    const { st } = openPeople(IN), line = async () => (await screen.findByText("Clay evenings.xlsx")).closest("li")!, gave = [...st.contacts.values()].filter((c) => [...c.consents.values()].some((k) => k.sourceId === 5)).length;
    expect(gave).toBeGreaterThan(20);
    await user.click(within(await line()).getByRole("button", { name: "Take it back…" })); await user.click((await dialog("Take Clay evenings.xlsx back?")).getByRole("button", { name: "Cancel" })); expect(st.sources.get(5)!.offAt).toBeNull();
    await user.click(within(await line()).getByRole("button", { name: "Take it back…" })); const people = st.contacts.size; await user.click((await dialog("Take Clay evenings.xlsx back?")).getByRole("button", { name: "Take it back" }));
    await waitFor(async () => expect(await line()).toHaveTextContent("Taken back.")); await waitFor(async () => expect(document.activeElement).toBe(await line()));      // its button has gone: the keyboard stays on the line
    expect([st.contacts.size, [...st.contacts.values()].some((c) => [...c.consents.values()].some((k) => k.sourceId === 5 && k.status === "subscribed"))]).toEqual([people, false]);
    cleanup(); openPeople(IN, { campaigns: "write" }); await screen.findByText("Clay evenings.xlsx"); expect(screen.queryByRole("button", { name: "Take it back…" })).toBeNull();
  });
  it("eight are shown, and the rest when they're asked for", async () => {
    openPeople(IN, {}, (st) => { for (let i = 0; i < 6; i++) st.sources.set(90 + i, src(90 + i, `Old ${i}.csv`, `2026-1${i % 3}-0${i + 1}T10:00:00Z`)); }); const lines = async () => (await screen.findByRole("heading", { name: "Imported before" })).parentElement!.querySelectorAll("li").length, all = await screen.findByRole("button", { name: /^Show all \d+$/ }), n = Number(/\d+/.exec(all.textContent!)![0]);
    expect([await lines(), n > 8]).toEqual([8, true]); await user.click(all); expect([await lines(), all.textContent, document.activeElement]).toEqual([n, "Show fewer", all]); await user.click(all); expect(await lines()).toBe(8);
  });
  it("without a brand there's nobody they could have agreed to hear from: that comes first", async () => {
    openPeople(IN, { data: "empty" }); expect(await screen.findByText("Say who they’d hear from first")).toBeInTheDocument(); expect(screen.queryByLabelText("Files")).toBeNull();
  });
});
