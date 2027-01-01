/* The CRM in somebody's hand: a business card scanned into it, a call asked about when they're back, a person put into the phone's contacts. */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __freshPageForTests, askToScan } from "../../lib/cards";
import { printed } from "../../lib/cardText.cards";
import { __resetNativeForTests } from "../../lib/native";
import { callToAsk, hearCalls, noteCall } from "../../lib/rang";
import { CrmError } from "../data/backend";
import { makeTestCrm, type TestCrm } from "../data/testkit";
import { RecordPeek } from "../views/record/RecordPeek";
import { FromPhone } from "./FromPhone";
import { OverlaysProvider } from "./overlays";
import { useCreateMenu } from "./Sidebar";

vi.mock("../../entryChunks", async (real) => ({ ...(await real<object>()), switchArea: vi.fn() }));

type Call = [plugin: string, method: string, options: Record<string, unknown>];
const g = globalThis as { Capacitor?: unknown };
let crm: TestCrm, calls: Call[], scans: (() => unknown)[], left: (() => unknown) | null, on: "ios" | "android", tell: (() => void) | undefined;
const inApp = () => {
  g.Capacitor = { isNativePlatform: () => true, getPlatform: () => on, addListener: (_: string, event: string, heard: () => void) => { if (event === "reading") tell = heard; },
    nativePromise: async (plugin: string, method: string, options: Record<string, unknown>) => { calls.push([plugin, method, options]); return method === "scan" ? scans.shift()!() : method === "left" ? (!left ? {} : options.take ? left() : { there: true }) : method === "getUri" ? { uri: "file:///x" } : {}; } };
};
const ofCards = () => calls.filter((c) => c[0] === "KanboCards" && (c[1] !== "left" || left)).map((c) => c[1]);
const reads = (print: string) => () => ({ lines: printed(print), width: 1000, height: 600 });
const no = (why: string) => () => { throw new Error(why); };
const CARD = `
40 Ivy Chen
22 Head of Buying
28 Brightwell Ltd
18 M 07700 900 123
18 Fax 020 7946 0299
18 ivy.chen@brightwell.example
18 12 Mill Lane, Falmouth TR11 3XA
14 Printed on waste paper`;

function Plus() { const items = useCreateMenu(); return <ul aria-label="Create">{items.map((i) => <li key={i.id}>{i.label}</li>)}</ul>; }
const show = (opts?: Parameters<typeof makeTestCrm>[0], more?: JSX.Element) => { crm = makeTestCrm(opts); const W = crm.Wrapper; return render(<W><OverlaysProvider idle={false}><FromPhone /><Plus />{more}</OverlaysProvider></W>); };
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const dialog = (name: string | RegExp) => screen.findByRole("dialog", { name }, { timeout: 4000 });
const person = async (name: string) => (await crm.backend.search(name, { objectIds: [crm.object("people").id], limit: 20 })).filter((r) => r.name === name);

let state: DocumentVisibilityState = "visible";
const see = (s: DocumentVisibilityState) => { state = s; document.dispatchEvent(new Event("visibilitychange", { bubbles: true })); };
let listening = false;
beforeEach(() => {
  localStorage.clear(); sessionStorage.clear(); window.HTMLElement.prototype.scrollIntoView = vi.fn();
  calls = []; scans = []; left = null; tell = undefined; __freshPageForTests(); on = "ios"; state = "visible"; inApp(); vi.spyOn(document, "visibilityState", "get").mockImplementation(() => state);
  if (!listening) { hearCalls(); listening = true; }
});
afterEach(() => { vi.useRealTimers(); delete g.Capacitor; __resetNativeForTests(); window.history.replaceState({}, "", "/"); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("scanning a card", () => {
  it("fills in the form, says where it's from, and saves only when they do", async () => {
    scans = [reads(CARD)]; show(); act(askToScan);
    const form = within(await dialog("Check the details"));
    expect(ofCards()).toEqual(["scan"]);
    expect(form.getByText("Read from the card. Nothing is saved until you tap Save.")).toBeInTheDocument();
    expect(form.getByDisplayValue("Head of Buying")).toBeInTheDocument(); expect(form.getByText("ivy.chen@brightwell.example")).toBeInTheDocument(); expect(form.getByText("+44 7700 900123")).toBeInTheDocument();
    // what there's no place for, or no certainty about
    const left = within(form.getByRole("region", { name: "Also on the card" })).getAllByRole("listitem").map((l) => l.textContent);
    expect(left).toEqual(["Brightwell Ltd", "Fax 020 7946 0299", "Printed on waste paper"]);
    expect(await person("Ivy Chen")).toEqual([]);
    fireEvent.click(form.getByRole("button", { name: "Save" }));
    await waitFor(async () => expect(await person("Ivy Chen")).toHaveLength(1), { timeout: 4000 });
    const [made] = await person("Ivy Chen"), of = (slug: string) => made!.values[crm.attr("people", slug).id];
    expect([of("email_addresses"), of("phone_numbers"), of("job_title")]).toEqual([["ivy.chen@brightwell.example"], ["+447700900123"], "Head of Buying"]);
    expect(of("primary_location")).toEqual({ line1: "12 Mill Lane", city: "Falmouth", postcode: "TR11 3XA", country: "GB" });
  });
  it("goes with a company that's here already, by its website or its name", async () => {
    show(); const firm = crm.record("Harbour & Vale"), site = (firm.values[crm.attr("companies", "domains").id] as string[])[0]!;
    for (const print of [`30 Ivy Chen\n18 Buyer\n18 ivy@${site}`, `30 Ivy Chen\n18 Buyer\n18 www.${site}\n18 ivychen@gmail.com`, "30 Ivy Chen\n18 Buyer\n24 Harbour & Vale Ltd\n18 ivychen@gmail.com"]) {
      scans = [reads(print)]; act(askToScan);
      const form = within(await dialog("Check the details"));
      expect(await form.findByText("Harbour & Vale")).toBeInTheDocument(); expect(form.queryByRole("region", { name: "Also on the card" })).toBeNull();
      fireEvent.click(form.getByRole("button", { name: "Cancel" })); fireEvent.click(await screen.findByRole("button", { name: "Discard" }));   // (it was theirs to check: closing asks)
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    }
  });
  it("somebody with that email is here already: to them, or on with the form", async () => {
    show(); const [tom] = await crm.backend.search("Tom Okoro", { limit: 1 }), mail = (tom!.values[crm.attr("people", "email_addresses").id] as string[])[0]!;
    scans = [reads(`30 Tom Okoro\n18 Director\n18 ${mail}`), reads(`30 Tom Okoro\n18 Director\n18 ${mail}`)];
    act(askToScan); let asks = await dialog("Already in your CRM");
    expect(asks).toHaveTextContent("Someone with this email is already in your CRM."); expect(asks).toHaveTextContent("Tom Okoro");
    fireEvent.click(button("Carry on")); fireEvent.click(within(await dialog("Check the details")).getByRole("button", { name: "Cancel" })); fireEvent.click(await screen.findByRole("button", { name: "Discard" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    act(askToScan); asks = await dialog("Already in your CRM"); fireEvent.click(within(asks).getByRole("button", { name: "Open them" }));
    await waitFor(() => expect(window.location.pathname).toBe(`/crm/o/people/${tom!.id}`)); expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("closing the scanner is the end of it", async () => {
    scans = [() => ({})]; show(); act(askToScan);
    await waitFor(() => expect(ofCards()).toEqual(["scan"])); await waitFor(() => expect(screen.queryByText("Reading the card…")).toBeNull());
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("without the camera it says where to allow it", async () => {
    scans = [no("no_camera")]; show(); act(askToScan);
    expect(await dialog("Kanbo can't use the camera")).toHaveTextContent("Allow it in your phone's settings.");
    fireEvent.click(button("Open settings")); await waitFor(() => expect(ofCards()).toEqual(["scan", "settings"])); expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("what can't be read: once more, or by hand", async () => {
    scans = [no("not_readable"), reads("20 TOTAL 14.50\n20 THANK YOU"), () => ({ lines: [] })]; show(); act(askToScan);
    for (let i = 1; i <= 3; i++) { expect(await dialog("Kanbo couldn't read that card")).toHaveTextContent("Try again in better light, or type the details."); expect(ofCards()).toHaveLength(i); if (i < 3) { fireEvent.click(button("Try again")); await waitFor(() => expect(ofCards()).toHaveLength(i + 1)); } }
    fireEvent.click(button("Type them")); expect(await dialog("New person")).not.toHaveTextContent("Read from the card");
  });
  it("a phone that hasn't been given its reader yet: that, and not the light; once more, or by hand", async () => {
    scans = [no("not_ready"), no("not_ready")]; show(); act(askToScan);
    for (let i = 1; i <= 2; i++) { const asks = await dialog("Your phone can't read cards yet"); expect(asks).toHaveTextContent("Check your connection and try again in a few minutes, or type the details."); expect(asks).not.toHaveTextContent("light"); expect(ofCards()).toHaveLength(i); if (i < 2) { fireEvent.click(button("Try again")); await waitFor(() => expect(ofCards()).toHaveLength(2)); } }
    fireEvent.click(button("Type them")); expect(await dialog("New person")).not.toHaveTextContent("Read from the card");
  });
  it("while the phone reads it, it says so, and they can go back; what comes of it then opens nothing", async () => {
    let read!: (v: unknown) => void; scans = [() => new Promise((done) => { read = done; })]; show(); act(askToScan);
    await waitFor(() => expect(ofCards()).toEqual(["scan"])); await new Promise((r) => setTimeout(r, 500)); expect(screen.queryByRole("dialog")).toBeNull();   // (the scanner is open)
    act(() => tell!()); const asks = await dialog("Reading the card…"); expect(asks).toHaveTextContent("This takes a few seconds, and longer the first time.");
    fireEvent.click(within(asks).getByRole("button", { name: "Cancel" })); await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await act(async () => { read(reads(CARD)()); await new Promise((r) => setTimeout(r, 50)); }); expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("a signal that hangs holds the form up for three seconds, with a way back; then it opens with what the card says", async () => {
    show(); vi.spyOn(crm.backend, "search").mockImplementation(() => new Promise(() => {})); scans = [reads(CARD)];
    const at = Date.now(); act(askToScan);
    expect(within(await dialog("Reading the card…")).getByRole("button", { name: "Cancel" })).toBeInTheDocument();
    const form = within(await dialog("Check the details")); expect(Date.now() - at).toBeLessThan(4000);
    expect(form.getByText("ivy.chen@brightwell.example")).toBeInTheDocument(); expect(form.getByRole("region", { name: "Also on the card" })).toHaveTextContent("Brightwell Ltd");
  });
  it("one that was scanned while the phone had shut Kanbo opens with Kanbo, once", async () => {
    left = reads(CARD); const { unmount } = show(); const form = within(await dialog("Check the details")); expect(form.getByText("ivy.chen@brightwell.example")).toBeInTheDocument();
    expect(calls.filter((c) => c[0] === "KanboCards").map((c) => [c[1], c[2].take])).toEqual([["left", undefined], ["left", true]]);
    unmount(); show(); await new Promise((r) => setTimeout(r, 50)); expect(screen.queryByRole("dialog")).toBeNull(); expect(ofCards()).toHaveLength(2);
  });
  it("…and waits while it's still being read; they're after another one: that one it is", async () => {
    let read!: (v: unknown) => void; left = () => new Promise((done) => { read = done; }); const { unmount } = show();
    await dialog("Reading the card…"); act(() => read(reads(CARD)())); await dialog("Check the details"); unmount();
    __freshPageForTests(); calls = []; scans = [() => ({})]; askToScan(); show(); await waitFor(() => expect(ofCards()).toEqual(["scan"])); await new Promise((r) => setTimeout(r, 50)); expect(ofCards()).toEqual(["scan"]);
  });
  it("is first in the + menu, for those who may add people; the icon says so to the others", async () => {
    const first = () => within(screen.getByRole("list", { name: "Create" })).getAllByRole("listitem")[0]!.textContent;
    const { unmount } = show(); expect(first()).toBe("Scan a card"); unmount();
    const only = show({ role: "member" }); crm.backend.space.objects.get(crm.object("people").id)!.access = { workspace: 1, members: {} }; await act(async () => { await crm.engine().reloadModel(); });
    expect(first()).not.toBe("Scan a card");
    act(askToScan); expect(await dialog("You can't add people to this CRM")).toHaveTextContent("To scan cards into it, ask a workspace admin to let you add people."); expect(ofCards()).toEqual([]); only.unmount();
    delete g.Capacitor; show(); expect(first()).not.toBe("Scan a card");
  });
  it("asked for before the CRM was there: it waits, but not for an hour", async () => {
    scans = [() => ({})]; askToScan(); const { unmount } = show(); await waitFor(() => expect(ofCards()).toEqual(["scan"])); unmount();
    vi.useFakeTimers({ toFake: ["Date"] }); askToScan(); vi.setSystemTime(Date.now() + 3_600_000); show(); await new Promise((r) => setTimeout(r, 50)); expect(ofCards()).toEqual(["scan"]);
  });
});

describe("what was left on the card", () => {
  const open = async (print: string, before?: () => void) => { scans = [reads(print)]; show(); before?.(); act(askToScan); return within(await dialog("Check the details")); };
  const lines = (form: ReturnType<typeof within>) => within(form.getByRole("region", { name: "Also on the card" })).getAllByRole("listitem").map((l) => l.querySelector("span")!.textContent);
  const save = async (form: ReturnType<typeof within>, name: string) => { fireEvent.click(form.getByRole("button", { name: "Save" })); await waitFor(async () => expect(await person(name)).toHaveLength(1), { timeout: 4000 }); const [made] = await person(name); return (slug: string) => made!.values[crm.attr("people", slug).id]; };
  const pick = async (form: ReturnType<typeof within>, country: string) => { fireEvent.click(form.getByRole("button", { name: "Country of the number: not set" })); fireEvent.change(await screen.findByRole("combobox"), { target: { value: country } }); fireEvent.click(await screen.findByRole("option", { name: new RegExp(country) })); };
  it("one press puts a number where it belongs, with the country they say it's in", async () => {
    const form = await open("24 Byrne Legal Ltd\n30 Aoife Byrne\n16 Solicitor\n14 087 123 4567\n14 Fax 01 555 0199\n14 aoife@byrnelegal.example");
    expect(lines(form)).toEqual(["Byrne Legal Ltd", "Fax 01 555 0199", "087 123 4567"]); expect(form.queryByRole("button", { name: /^Add .*0199/ })).toBeNull();
    fireEvent.click(form.getByRole("button", { name: "Add 087 123 4567 to Phone numbers" })); expect(form.getByText("Which country is this number in?")).toBeInTheDocument(); expect(form.queryByText(/^\+44/)).toBeNull();
    await pick(form, "Kingdom"); expect(form.getByText("That isn't a number there. Which country is it in?")).toBeInTheDocument(); expect(form.queryByText(/^\+44/)).toBeNull();
    await pick(form, "Ireland"); expect(await form.findByText("+353 87 123 4567")).toBeInTheDocument(); expect(form.queryByText("Which country is this number in?")).toBeNull(); expect(form.queryByRole("button", { name: /^Add 087/ })).toBeNull();
    expect((await save(form, "Aoife Byrne"))("phone_numbers")).toEqual(["+353871234567"]);
  });
  it("one that's written as ours are is asked about too, and what they say is offered for the next", async () => {
    const form = await open("30 Ada Park\n16 Partner\n14 ada@gantryworks.example\n14 ben@gantryworks.example\n14 07700 900111\n14 07700 900222");
    fireEvent.click(form.getByRole("button", { name: "Add 07700 900222 to Phone numbers" })); expect(form.queryByText(/^\+44/)).toBeNull(); expect(form.queryByRole("button", { name: "United Kingdom" })).toBeNull(); await pick(form, "Kingdom"); expect(await form.findByText("+44 7700 900222")).toBeInTheDocument();
    fireEvent.click(form.getByRole("button", { name: "Add 07700 900111 to Phone numbers" })); expect(form.queryByText("+44 7700 900111")).toBeNull(); fireEvent.click(form.getByRole("button", { name: "United Kingdom" })); fireEvent.click(form.getByRole("button", { name: "Add ben@gantryworks.example to Email addresses" }));
    const of = await save(form, "Ada Park"); expect(of("phone_numbers")).toEqual(["+447700900222", "+447700900111"]); expect(of("email_addresses")).toEqual(["ada@gantryworks.example", "ben@gantryworks.example"]);
  });
  it("where it may be is at the top of the list", async () => {
    const form = await open("30 Marco Conti\n16 Titolare\n24 Conti Ceramiche srl\n14 Cell. 347 555 0123\n14 marco@conticeramiche.example"); expect(form.queryByText(/^\+1/)).toBeNull();
    fireEvent.click(form.getByRole("button", { name: "Add 347 555 0123 to Phone numbers" })); fireEvent.click(form.getByRole("button", { name: "Country of the number: not set" })); const [first] = await screen.findAllByRole("option"); expect(first).toHaveTextContent("Italy"); fireEvent.click(first!);
    expect((await save(form, "Marco Conti"))("phone_numbers")).toEqual(["+393475550123"]);
  });
  it("a number with its country's code is asked nothing", async () => {
    const form = await open("30 Ada Park\n16 Partner\n14 ada@gantryworks.example\n14 Ben Ross +39 051 000 0012"); expect(form.queryByText("+39 051 000 0012")).toBeNull();
    fireEvent.click(form.getByRole("button", { name: "Add +39 051 000 0012 to Phone numbers" })); expect(form.queryByText("Which country is this number in?")).toBeNull(); expect(await form.findByText("+39 051 000 0012")).toBeInTheDocument();
  });
  it("an address that may be in more than one country stays one line, as printed", async () => {
    const form = await open("30 Luca Moser\n16 Falegname\n14 luca@people.example\n14 12 Mill Road, Rovereto, TN 38068"), of = await save(form, "Luca Moser");
    expect(of("primary_location")).toEqual({ line1: "12 Mill Road, Rovereto, TN 38068" });
  });
  it("a company found by its address, and called something else on the card: both are there to see", async () => {
    show(); const firm = crm.record("Harbour & Vale"), site = (firm.values[crm.attr("companies", "domains").id] as string[])[0]!;
    scans = [reads(`30 Ivy Chen\n18 Buyer\n24 Northwind Studio Ltd\n18 ivy@${site}`)]; act(askToScan);
    const form = within(await dialog("Check the details")); expect(await form.findByText("Harbour & Vale")).toBeInTheDocument(); expect(lines(form)).toEqual(["Northwind Studio Ltd"]);
  });
  it("many firms have a page under one address: the whole of it has to be the same", async () => {
    const sites = (c: TestCrm) => c.attr("companies", "domains").id, of = (host: string) => `30 Ivy Chen\n18 Florist\n18 www.${host}`;
    show(); const firm = crm.record("Harbour & Vale"); firm.values[sites(crm)] = ["bloomflorist.wixsite.com"]; await crm.backend.saveRecords(firm.objectId, [{ id: firm.id, values: { [sites(crm)]: ["bloomflorist.wixsite.com"] } }]);
    scans = [reads(of("foxglovestudio.wixsite.com")), reads(of("bloomflorist.wixsite.com"))]; act(askToScan);
    let form = within(await dialog("Check the details")); expect(lines(form)).toEqual(["foxglovestudio.wixsite.com"]); expect(form.queryByText("Harbour & Vale")).toBeNull();
    fireEvent.click(form.getByRole("button", { name: "Cancel" })); fireEvent.click(await screen.findByRole("button", { name: "Discard" })); await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    act(askToScan); form = within(await dialog("Check the details")); expect(await form.findByText("Harbour & Vale")).toBeInTheDocument(); expect(form.queryByRole("region", { name: "Also on the card" })).toBeNull();
  });
});

describe("back from a call", () => {
  const ana = () => crm.record("Tom Okoro");
  const away = async (s: number) => { vi.useFakeTimers({ toFake: ["Date"] }); see("hidden"); vi.setSystemTime(Date.now() + s * 1000); await act(async () => see("visible")); };
  const logged = async () => (await crm.backend.calls({ recordId: ana().id })).filter((c) => c.title === "Spring prices" || c.title === "Call with Tom Okoro");
  const connected = (asks: ReturnType<typeof within>) => fireEvent.click(asks.getByRole("button", { name: "Connected" }));
  const rang = async () => (await crm.backend.interactions({ recordIds: [ana().id], kinds: ["call"], limit: 500 })).filter((i) => i.title === "Spring prices" || i.title === "Call with Tom Okoro");
  /** the server does it, and the answer never comes */
  const lose = (method: "logActivity" | "saveCall") => { const real = (crm.backend[method] as (a: unknown) => Promise<unknown>).bind(crm.backend); vi.spyOn(crm.backend, method).mockImplementationOnce((async (a: unknown) => { await real(a); throw new CrmError("OFFLINE", "Kanbo couldn't be reached."); }) as never); };
  it("nothing is chosen beforehand, and Save waits until something is", async () => {
    show(); noteCall(crm.workspaceId, ana().id, "Tom"); await away(60); const asks = within(await dialog(/^How did the call/));
    expect(within(asks.getByRole("group", { name: "How it went" })).queryAllByRole("button", { pressed: true })).toEqual([]); expect(asks.getByRole("button", { name: "Save" })).toBeDisabled();
    fireEvent.submit(asks.getByLabelText("What was it about?").closest("form")!); expect(asks.getByRole("alert")).toHaveTextContent("Choose how it went."); expect(await logged()).toEqual([]);
    connected(asks); expect(asks.queryByRole("alert")).toBeNull(); expect(asks.getByRole("button", { name: "Save" })).toBeEnabled();
  });
  it("the answer to saving got lost: the next press goes on with the call that's in, as it's told now", async () => {
    for (const method of ["logActivity", "saveCall"] as const) {
      const { unmount } = show(); noteCall(crm.workspaceId, ana().id, "Tom"); await away(5 * 60); const asks = within(await dialog(/^How did the call/)); connected(asks);
      lose(method); fireEvent.click(asks.getByRole("button", { name: "Save" })); expect(await asks.findByRole("alert")).toHaveTextContent("Kanbo couldn't be reached.");
      fireEvent.change(asks.getByLabelText("What was it about?"), { target: { value: "Spring prices" } }); fireEvent.click(asks.getByRole("button", { name: "Left a voicemail" })); fireEvent.change(asks.getByLabelText("Length in minutes"), { target: { value: "7" } });
      fireEvent.click(asks.getByRole("button", { name: "Save" })); await screen.findByText("Call logged");
      const [one, ...more] = await rang(), pages = await logged(); expect([method, more, pages.length]).toEqual([method, [], 1]);
      expect(one).toMatchObject({ title: "Spring prices", outcome: "Left a voicemail" }); expect(Date.parse(one!.endsAt!) - Date.parse(one!.at)).toBe(7 * 60_000); expect(pages[0]).toMatchObject({ title: "Spring prices", durationMin: 7, interactionId: one!.id });
      unmount(); vi.useRealTimers(); sessionStorage.clear(); localStorage.clear();
    }
  });
  it("…also when the phone has shut Kanbo since, and it asks again", async () => {
    show(); noteCall(crm.workspaceId, ana().id, "Tom"); const at = JSON.parse(sessionStorage.getItem("kanbo-crm-rang")!).at as number; await away(5 * 60);
    await crm.backend.logActivity({ kind: "call", at: new Date(at).toISOString(), title: "Call with Tom Okoro", body: "", outcome: "Connected", recordIds: [ana().id] });
    const asks = within(await dialog(/^How did the call/)); connected(asks); fireEvent.click(asks.getByRole("button", { name: "Save" })); await screen.findByText("Call logged");
    expect(await rang()).toHaveLength(1); expect(await logged()).toHaveLength(1);
  });
  it("when nobody can say whether it's in, nothing is logged", async () => {
    show(); noteCall(crm.workspaceId, ana().id, "Tom"); await away(60); const asks = within(await dialog(/^How did the call/)); connected(asks);
    const log = vi.spyOn(crm.backend, "logActivity"); crm.backend.failNext("interactions", new CrmError("OFFLINE", "You're offline.")); fireEvent.click(asks.getByRole("button", { name: "Save" }));
    expect(await asks.findByRole("alert")).toHaveTextContent("You're offline."); expect(log).not.toHaveBeenCalled();
  });
  it("they looked at Kanbo as it rang: the length goes along", async () => {
    show(); noteCall(crm.workspaceId, ana().id, "Tom"); await away(20); const asks = within(await dialog(/^How did the call/)), length = () => asks.getByLabelText("Length in minutes");
    expect(length()).toHaveValue("1"); await away(25 * 60); expect(length()).toHaveValue("25"); expect(screen.getAllByRole("dialog")).toHaveLength(1);
    await away(10 * 60); expect(length()).toHaveValue("25"); expect(callToAsk(crm.workspaceId)?.minutes).toBe(25);
  });
  it("…and stays once they've touched anything", async () => {
    for (const touch of [(a: ReturnType<typeof within>) => connected(a), (a: ReturnType<typeof within>) => fireEvent.change(a.getByLabelText("What was it about?"), { target: { value: "Terms" } }), (a: ReturnType<typeof within>) => fireEvent.change(a.getByLabelText("Length in minutes"), { target: { value: "2" } })]) {
      const { unmount } = show(); noteCall(crm.workspaceId, ana().id, "Tom"); await away(20); const asks = within(await dialog(/^How did the call/)); touch(asks); const is = (asks.getByLabelText("Length in minutes") as HTMLInputElement).value;
      await away(25 * 60); expect(asks.getByLabelText("Length in minutes")).toHaveValue(is); expect(callToAsk(crm.workspaceId)?.minutes).toBe(1); unmount(); vi.useRealTimers(); sessionStorage.clear(); localStorage.clear();
    }
  });
  it("more than an hour away: it says so, and the length is theirs to say", async () => {
    const { unmount } = show(); noteCall(crm.workspaceId, ana().id, "Tom"); await away(60 * 60); let asks = within(await dialog(/^How did the call/)); expect(asks.getByLabelText("Length in minutes")).toHaveValue("60"); expect(asks.queryByText(/^You were away/)).toBeNull(); unmount(); vi.useRealTimers(); sessionStorage.clear();
    show(); noteCall(crm.workspaceId, ana().id, "Tom"); await away(75 * 60); asks = within(await dialog(/^How did the call/));
    expect(asks.getByLabelText("Length in minutes")).toHaveValue(""); expect(asks.getByText("You were away for 1 hour 15 minutes.")).toBeInTheDocument();
    connected(asks); fireEvent.click(asks.getByRole("button", { name: "Save" })); await screen.findByText("Call logged"); const [call] = await logged(); expect(call!.durationMin ?? null).toBeNull();
  });
  it("one small question, and the call is in the CRM", async () => {
    show(); noteCall(crm.workspaceId, ana().id, "Tom"); const at = JSON.parse(sessionStorage.getItem("kanbo-crm-rang")!).at as number; await away(6 * 60);
    const asks = within(await dialog("How did the call with Tom go?"));
    expect(asks.getByRole("group", { name: "How it went" })).toHaveTextContent("ConnectedLeft a voicemailNo answerBusyWrong number"); expect(asks.getByLabelText("Length in minutes")).toHaveValue("6");
    fireEvent.change(asks.getByLabelText("Length in minutes"), { target: { value: "4" } }); fireEvent.click(asks.getByRole("button", { name: "Left a voicemail" })); fireEvent.change(asks.getByLabelText("What was it about?"), { target: { value: "Spring prices" } });
    fireEvent.click(asks.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Call logged")).toBeInTheDocument(); expect(screen.queryByRole("dialog")).toBeNull();
    const [call] = await logged(); expect(call).toMatchObject({ title: "Spring prices", durationMin: 4, recordIds: [ana().id], at: new Date(at).toISOString() });
    const [i] = (await crm.backend.interactions({ recordIds: [ana().id], kinds: ["call"] })).filter((x) => x.id === call!.interactionId); expect(i).toMatchObject({ outcome: "Left a voicemail" });
    await away(60); await new Promise((r) => setTimeout(r, 50)); expect(screen.queryByRole("dialog")).toBeNull();   // (once)
  });
  it("“Don't log it” is the end of it too", async () => {
    show(); noteCall(crm.workspaceId, ana().id, "Tom"); await away(60);
    fireEvent.click(within(await dialog(/^How did the call/)).getByRole("button", { name: "Don't log it" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull()); expect(await logged()).toEqual([]); expect(sessionStorage.getItem("kanbo-crm-rang")).toBeNull();
  });
  it("without a connection it says so and stays, and the next press doesn't log it twice", async () => {
    show(); noteCall(crm.workspaceId, ana().id, "Tom"); await away(60); const asks = within(await dialog(/^How did the call/));
    crm.backend.failNext("saveCall", new CrmError("OFFLINE", "You're offline."));
    const log = vi.spyOn(crm.backend, "logActivity"); connected(asks); fireEvent.click(asks.getByRole("button", { name: "Save" }));
    expect(await asks.findByRole("alert")).toHaveTextContent("You're offline."); expect(sessionStorage.getItem("kanbo-crm-rang")).not.toBeNull();
    fireEvent.click(asks.getByRole("button", { name: "Save" })); await screen.findByText("Call logged"); expect(log).toHaveBeenCalledTimes(1);
  });
  it("nothing is asked about somebody who's gone, another workspace, or what they may only look at", async () => {
    show(); noteCall(crm.workspaceId, crypto.randomUUID(), "Tom"); await away(60); await new Promise((r) => setTimeout(r, 50)); expect(screen.queryByRole("dialog")).toBeNull(); expect(sessionStorage.getItem("kanbo-crm-rang")).toBeNull();
    noteCall("ws-2", ana().id, "Tom"); await away(60); await new Promise((r) => setTimeout(r, 50)); expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("on a person's page", () => {
  const open = async () => {
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: /pointer: coarse/.test(q), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false, onchange: null }));
    const t = makeTestCrm(), id = t.record("Tom Okoro").id; show(undefined, <RecordPeek id={id} siblings={[]} onClose={vi.fn()} onNavigate={vi.fn()} />);
    await screen.findByRole("tab", { name: "Details" }); return id;
  };
  it("Call is noted, and no message offers to log it", async () => {
    const stop = (e: Event) => e.preventDefault(); window.addEventListener("click", stop);
    const id = await open(); fireEvent.click(await screen.findByRole("link", { name: /^Call \+44/ })); window.removeEventListener("click", stop);
    expect(JSON.parse(sessionStorage.getItem("kanbo-crm-rang")!)).toMatchObject({ ws: crm.workspaceId, id, name: "Tom" }); expect(screen.queryByText(/^Called /)).toBeNull();
  });
  const add = async () => { fireEvent.click(button("More")); fireEvent.click(within(await screen.findByRole("menu", { name: /: more$/ })).getByRole("menuitem", { name: "Add to phone contacts" })); };
  it("Android's own form for a contact is filled in", async () => {
    on = "android"; await open(); await add();
    await waitFor(() => expect(calls.find((c) => c[1] === "contact")?.[2]).toMatchObject({ name: "Tom Okoro", first: "Tom", last: "Okoro", company: "Harbour & Vale", emails: [expect.stringContaining("@")], phones: [expect.stringMatching(/^\+44/)] }));
    expect(calls.some((c) => c[0] === "Share")).toBe(false);
  });
  it("an iPhone's sheet gets a contact card, without asking to see any contacts", async () => {
    await open(); await add(); await waitFor(() => expect(calls.some((c) => c[0] === "Share")).toBe(true));
    const file = calls.find((c) => c[1] === "writeFile")![2]; expect(file.path).toBe("out/Tom Okoro.vcf");
    expect(new TextDecoder().decode(Uint8Array.from(atob(String(file.data)), (c) => c.charCodeAt(0)))).toMatch(/^BEGIN:VCARD\r\nVERSION:3\.0\r\nN:Okoro;Tom;;;\r\nFN:Tom Okoro\r\nORG:Harbour & Vale\r\nTITLE:[^\r]+\r\nTEL;TYPE=VOICE:\+44\d+\r\nEMAIL;TYPE=INTERNET:[^\r]+\r\nEND:VCARD\r\n$/); expect(ofCards()).toEqual([]);
  });
});
