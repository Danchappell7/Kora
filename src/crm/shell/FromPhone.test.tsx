/* The CRM in somebody's hand: a business card scanned into it, a call asked about when they're back, a person put into the phone's contacts. */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { askToScan } from "../../lib/cards";
import { printed } from "../../lib/cardText.cards";
import { __resetNativeForTests } from "../../lib/native";
import { hearCalls, noteCall } from "../../lib/rang";
import { CrmError } from "../data/backend";
import { makeTestCrm, type TestCrm } from "../data/testkit";
import { RecordPeek } from "../views/record/RecordPeek";
import { FromPhone } from "./FromPhone";
import { OverlaysProvider } from "./overlays";
import { useCreateMenu } from "./Sidebar";

vi.mock("../../entryChunks", async (real) => ({ ...(await real<object>()), switchArea: vi.fn() }));

type Call = [plugin: string, method: string, options: Record<string, unknown>];
const g = globalThis as { Capacitor?: unknown };
let crm: TestCrm, calls: Call[], scans: (() => unknown)[], on: "ios" | "android";
const inApp = () => {
  g.Capacitor = { isNativePlatform: () => true, getPlatform: () => on, addListener: () => {},
    nativePromise: async (plugin: string, method: string, options: Record<string, unknown>) => { calls.push([plugin, method, options]); return method === "scan" ? scans.shift()!() : method === "getUri" ? { uri: "file:///x" } : {}; } };
};
const ofCards = () => calls.filter((c) => c[0] === "KanboCards").map((c) => c[1]);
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
  calls = []; scans = []; on = "ios"; state = "visible"; inApp(); vi.spyOn(document, "visibilityState", "get").mockImplementation(() => state);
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

describe("back from a call", () => {
  const ana = () => crm.record("Tom Okoro");
  const away = async (s: number) => { vi.useFakeTimers({ toFake: ["Date"] }); see("hidden"); vi.setSystemTime(Date.now() + s * 1000); await act(async () => see("visible")); };
  const logged = async () => (await crm.backend.calls({ recordId: ana().id })).filter((c) => c.title === "Spring prices" || c.title === "Call with Tom Okoro");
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
    const log = vi.spyOn(crm.backend, "logActivity"); fireEvent.click(asks.getByRole("button", { name: "Save" }));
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
