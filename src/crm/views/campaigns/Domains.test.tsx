/* The domains email is sent from: what to copy, what's been found, and that it looks by itself while somebody waits. */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { DnsRecord, SendingDomain } from "../../../../supabase/functions/_shared/campaigns/types";
import { loadAllChunks } from "../../../lib/lazyLoad";
import { CrmError } from "../../data/backend";
import { user } from "../email/testUser";
import { domainLetter, readAddress } from "./Domains";
import { openPage, type TestPage } from "./testPage";

const copied = vi.fn(async (_text: string) => undefined), scrolled = vi.fn();
beforeAll(loadAllChunks, 60_000);
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); copied.mockReset().mockResolvedValue(undefined); scrolled.mockClear(); Element.prototype.scrollIntoView = scrolled; Object.defineProperty(navigator, "clipboard", { value: { writeText: copied }, configurable: true }); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); window.history.replaceState({}, "", "/"); });
/** 1 is ready and Northwind Studio's; 2 waits for three records and is Northwind Clay's */
const READY = "news.northwind-studio.example", WAITS = "hello.northwind-clay.example";
const open = (...a: Parameters<typeof openPage> extends [string, ...infer R] ? R : never): TestPage => openPage("/campaigns/settings", ...a);
const card = (name: string) => screen.findByRole("article", { name });
const rowOf = (el: HTMLElement, what: DnsRecord) => within(el).getByRole("button", { name: `Copy the value of ${what.type} ${what.name}` }).closest("tr")!;
const ask = () => screen.findByRole("dialog", { name: /\?$/ });
const add = async (address: string) => { fireEvent.change(await screen.findByLabelText("What address do your newsletters come from now?"), { target: { value: address } }); await user.click(screen.getByRole("button", { name: "Get its records" })); };

describe("an address somebody typed or pasted", () => {
  it("is read as people write them", () => {
    const want = { box: "news", domain: "northwind.example" };
    for (const t of ["news@northwind.example", " News@Northwind.example ", "Northwind News <news@northwind.example>", "mailto:news@northwind.example", "news@northwind.example."]) expect(readAddress(t)).toEqual(want);
    for (const t of ["northwind.example", "https://www.northwind.example/", "http://northwind.example/contact?a=1#b", "www.northwind.example"]) expect(readAddress(t)).toEqual({ box: "", domain: "northwind.example" });
    expect(readAddress("hello@bücher.example")).toEqual({ box: "hello", domain: "xn--bcher-kva.example" }); expect(readAddress("o'neil+news@mail.northwind.example")).toEqual({ box: "o'neil+news", domain: "mail.northwind.example" });
  });
  it("isn't guessed at when it can't be one", () => {
    for (const t of ["", "northwind", "news@northwind", "a b@northwind.example", "news@@northwind.example", "news@-northwind.example", "news@northwind..example", "@northwind.example", ".news@northwind.example", "news@127.0.0.1", "news@localhost"]) expect(readAddress(t)).toBeNull();
  });
});

describe("the records", () => {
  it("can be copied one by one, exactly as they are, and each says if it's there", async () => {
    const { st } = open(), d = st.domains.get(2)!, el = await card(WAITS);
    for (const r of d.records) {
      await user.click(within(el).getByRole("button", { name: `Copy the name of ${r.type} ${r.name}` })); expect(copied).toHaveBeenLastCalledWith(r.name);
      await user.click(within(el).getByRole("button", { name: `Copy the value of ${r.type} ${r.name}` })); expect(copied).toHaveBeenLastCalledWith(r.value);
      expect(rowOf(el, r)).toHaveTextContent(r.state === "found" ? "Found" : r.state === "wrong" ? "Something else is there" : "Not found yet");
    }
    // what's there instead is what somebody has to find and change
    const wrong = d.records.find((r) => r.state === "wrong")!; expect(rowOf(el, wrong)).toHaveTextContent(wrong.found!); expect(rowOf(el, d.records.find((r) => r.type === "MX")!)).toHaveTextContent("priority 10");
    expect(el).toHaveTextContent("Waiting for 3 records");
  });
  it("says so when the browser won't copy", async () => {
    open(); const el = await card(WAITS); copied.mockRejectedValue(new Error("no")); await user.click(within(el).getByRole("button", { name: "Copy it all for whoever looks after it" }));
    expect(await screen.findByText(/Your browser didn’t allow copying/)).toBeInTheDocument();
  });
  it("stay out of the way once it's ready", async () => {
    open(); const el = await card(READY); expect(within(el).queryByRole("table")).toBeNull();
    await user.click(within(el).getByRole("button", { name: "Show its records" })); expect(within(el).getByRole("table")).toBeInTheDocument(); await user.click(within(el).getByRole("button", { name: "Hide its records" })); expect(within(el).queryByRole("table")).toBeNull();
  });
});

describe("the message for whoever looks after the website", () => {
  const record = (r: Partial<DnsRecord>): DnsRecord => ({ type: "CNAME", name: "k._domainkey.a.example", value: "k.dkim.example", what: "signature", state: "missing", ...r });
  const dom = (records: DnsRecord[], state: SendingDomain["state"] = "waiting"): SendingDomain => ({ id: 1, domain: "a.example", state, records, checkedAt: null, createdAt: "2026-12-01T00:00:00Z" });
  it("has what's still to do in it, whole, and nothing that's done", () => {
    const t = domainLetter(dom([record({ name: "one", state: "found" }), record({ name: "two" }), record({ type: "MX", name: "three", value: "mx.example", priority: 10, what: "bounces", state: "wrong", found: "other.example" })]));
    expect(t).not.toContain("Name: one"); expect(t).toContain("1. CNAME\n   Name: two\n   Value: k.dkim.example"); expect(t).toContain("2. MX\n   Name: three\n   Value: mx.example\n   Priority: 10"); expect(t).toContain("add these records");
  });
  it("never asks for a second policy beside one of their own", () => {
    const policy = (state: DnsRecord["state"]) => record({ type: "TXT", name: "_dmarc.a.example", value: "v=DMARC1; p=none;", what: "policy", optional: true, state });
    expect(domainLetter(dom([record({}), policy("wrong")]))).not.toContain("_dmarc"); const t = domainLetter(dom([record({}), policy("missing")])); expect(t).toContain("_dmarc.a.example"); expect(t).toContain("There must never be two");
  });
  it("says what's in there instead, and when only a name has to change", () => {
    const t = domainLetter(dom([record({ name: "one", state: "wrong", found: "old.dkim.example" }), record({ name: "k._domainkey.news.a.example", state: "wrong", found: "k._domainkey.news.a.example.a.example" }), record({ name: "three" })]));
    expect(t).toContain("1. CNAME\n   Name: one\n   Value: k.dkim.example\n   (There now: old.dkim.example. This goes in its place.)");
    expect(t).toContain("(It’s in there now as k._domainkey.news.a.example.a.example. Only its name has to change: take .a.example off the end.)"); expect(t).toMatch(/3\. CNAME\n   Name: three\n   Value: k\.dkim\.example\n\n/);
  });
  it("asks for one of two policies to go, and never for a third", () => {
    const two = record({ type: "TXT", name: "_dmarc.a.example", value: "v=DMARC1; p=none;", what: "policy", optional: true, state: "wrong", found: "v=DMARC1; p=none, v=DMARC1; p=reject" }), t = domainLetter(dom([record({ state: "found" }), two], "ready"));
    expect(t).toContain("Could you put this right in its DNS?"); expect(t).toContain("There are two of these now, and mail services go by neither. Take one of them out."); expect(t).not.toContain("Value:");
  });
  it("asks for one that went to be put back, and doesn't call a domain that works new", () => {
    expect(domainLetter(dom([record({})], "broken"))).toMatch(/can’t be sent from a\.example any more.*put this record back/); const t = domainLetter(dom([record({})], "ready")); expect(t).toContain("We send our newsletters from a.example."); expect(t).not.toContain("setting up");
  });
});

describe("looking for them", () => {
  it("says what it found, until everything's there", async () => {
    const { st } = open(), el = await card(WAITS); st.domains.get(2)!.checkedAt = null;
    await user.click(within(el).getByRole("button", { name: "Check again" })); expect(await within(el).findByText(/^Checked\. \d still to come\.$/)).toBeInTheDocument();
    await user.click(within(el).getByRole("button", { name: "Check again" })); expect(await screen.findByText(`${WAITS} is ready to send from.`)).toBeInTheDocument(); expect(within(el).getByText("Ready")).toBeInTheDocument();
  });
  it("doesn't call it ready when everything's found: it still has to be confirmed", async () => {
    const { t } = open(), el = await card(WAITS), d = (await t.backend.mktSetup()).domains.find((x) => x.domain === WAITS)!;
    vi.spyOn(t.backend, "mktCheckDomain").mockResolvedValue({ ...d, records: d.records.map((r) => ({ ...r, state: "found" as const, found: undefined })), checkedAt: new Date().toISOString() });
    await user.click(within(el).getByRole("button", { name: "Check again" })); expect(await within(el).findByText("Checked. They’re all there, and it’s being confirmed. That takes a few minutes.")).toBeInTheDocument();
    expect(el).toHaveTextContent("Being confirmed"); expect(screen.queryByText(`${WAITS} is ready to send from.`)).toBeNull(); expect(within(el).queryByRole("button", { name: /Copy it all/ })).toBeNull();
  });
  it("says why when it couldn't look", async () => {
    const { t } = open(), el = await card(WAITS); t.backend.failNext("mktCheckDomain", new CrmError("NOT_READY", "Sending isn’t switched on yet.")); await user.click(within(el).getByRole("button", { name: "Check again" }));
    expect(await screen.findByText("Sending isn’t switched on yet.")).toBeInTheDocument(); expect(within(el).getByRole("button", { name: "Check again" })).toBeEnabled();
  });
  it("looks by itself at one that stopped working too, until it works again", async () => {
    vi.useFakeTimers(); const { st } = open({}, (s) => { const d = s.domains.get(1)!; d.state = "broken"; d.records[0]!.state = "missing"; }); await act(async () => { await vi.advanceTimersByTimeAsync(500); }); vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    await act(async () => { await vi.advanceTimersByTimeAsync(61_000); }); expect(st.domains.get(1)!.state).toBe("ready"); expect(screen.getByText(`${READY} is ready to send from.`)).toBeInTheDocument();
  });
  it("looks by itself every half minute while somebody watches, for ten minutes, and only at what's waiting", async () => {
    vi.useFakeTimers(); const { t } = open(), look = vi.spyOn(t.backend, "mktCheckDomain").mockImplementation(async (id) => t.backend.mktSetup().then((s) => s.domains.find((d) => d.id === id)!)), beat = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    await beat(500); expect(screen.getByRole("article", { name: WAITS })).toBeInTheDocument(); expect(look).not.toHaveBeenCalled(); await beat(30_000); expect(look).toHaveBeenCalledTimes(1);
    const eye = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden"); await beat(120_000); expect(look).toHaveBeenCalledTimes(1); eye.mockReturnValue("visible"); await beat(30_000); expect(look).toHaveBeenCalledTimes(2);
    await beat(20 * 60_000); const n = look.mock.calls.length; expect(n).toBeLessThanOrEqual(20); await beat(20 * 60_000); expect(look).toHaveBeenCalledTimes(n); expect(new Set(look.mock.calls.map(([id]) => id))).toEqual(new Set([2]));
  });
  it("tells the page as soon as it's ready by itself", async () => {
    vi.useFakeTimers(); const { t, st } = open(); await act(async () => { await vi.advanceTimersByTimeAsync(500); }); vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible"); expect(st.domains.get(2)!.state).toBe("waiting");
    await act(async () => { await vi.advanceTimersByTimeAsync(61_000); }); expect(st.domains.get(2)!.state).toBe("ready"); expect(screen.getByText(`${WAITS} is ready to send from.`)).toBeInTheDocument(); expect(screen.getByRole("button", { name: /^Northwind Clay/ })).not.toHaveTextContent("records"); void t;
  });
});

describe("one that isn't right", () => {
  it("that has stopped working says so in red words, on its brand too", async () => {
    open({}, (st) => { const d = st.domains.get(1)!; d.state = "broken"; d.records[0]!.state = "missing"; });
    const el = await card(READY); expect(el).toHaveTextContent("Stopped working"); expect(el).toHaveTextContent("Nothing is sent from it until that’s back."); expect(el).toHaveTextContent("Not there any more"); expect(within(el).getByRole("table")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Northwind Studio/ })).toHaveTextContent("Its domain has stopped workingCan’t send");
  });
  it("that has everything back, and isn't confirmed yet, says so", async () => {
    open({}, (st) => { st.domains.get(1)!.state = "broken"; }); const el = await card(READY);
    expect(el).toHaveTextContent("It’s all there again, and being confirmed"); expect(el).not.toHaveTextContent("It worked, and then"); expect(within(el).queryByRole("button", { name: /Copy it all/ })).toBeNull();
  });
  it("whose records never came says how to get them, and isn't called confirmed", async () => {
    open({}, (st) => { const d = st.domains.get(2)!; d.records = []; d.checkedAt = null; d.createdAt = new Date(Date.now() - 80 * 3_600_000).toISOString(); }); const el = await card(WAITS);
    expect(el).toHaveTextContent("Not finished"); expect(el).toHaveTextContent("Press “Check again” to get them."); expect(el).not.toHaveTextContent(/confirmed|three days/); expect(within(el).queryByRole("table")).toBeNull(); expect(within(el).queryByRole("button", { name: /Copy it all/ })).toBeNull();
  });
  it("with the domain in a name twice says what to take off", async () => {
    open({}, (st) => { const r = st.domains.get(2)!.records[0]!; r.state = "wrong"; r.found = `${r.name}.northwind-clay.example`; }); const el = await card(WAITS);
    expect(el).toHaveTextContent("Its name isn’t right"); expect(el).toHaveTextContent("take .northwind-clay.example off the end");
  });
  it("with two policies has neither", async () => {
    open({}, (st) => { const r = st.domains.get(1)!.records.find((x) => x.what === "policy")!; r.state = "wrong"; r.found = "v=DMARC1; p=none, v=DMARC1; p=reject"; }); const el = await card(READY);
    expect(el).toHaveTextContent("There are two TXT records"); expect(el).toHaveTextContent("Until one of them is taken out, nothing can go to 5,000 people or more at once"); await user.click(within(el).getByRole("button", { name: "Show its records" }));
    expect(el).toHaveTextContent("Take one of them out."); expect(el).not.toHaveTextContent("You have your own");
  });
  it("without its policy can't write to thousands, and says so before anybody tries", async () => {
    open({}, (st) => { st.domains.get(1)!.records.find((r) => r.what === "policy")!.state = "missing"; }); const el = await card(READY);
    expect(el).toHaveTextContent(`the TXT at _dmarc.${READY}. Without it, nothing can go to 5,000 people or more at once`); await user.click(within(el).getByRole("button", { name: "Copy it all for whoever looks after it" }));
    const said = copied.mock.calls[0]![0]; expect(said).toContain("_dmarc."); expect(said).not.toContain("_domainkey");
  });
  it("whose policy is their own is right as it is", async () => {
    open({}, (st) => { const r = st.domains.get(2)!.records.find((x) => x.what === "policy")!; r.state = "wrong"; r.found = "v=DMARC1; p=reject;"; });
    const el = await card(WAITS); expect(el).toHaveTextContent("You have your own"); expect(el).toHaveTextContent("don’t add this one");
  });
  it("that takes days says where to look", async () => {
    open({}, (st) => { st.domains.get(2)!.createdAt = new Date(Date.now() - 80 * 3_600_000).toISOString(); }); expect(await card(WAITS)).toHaveTextContent("most often the domain is in the name twice");
  });
});

describe("adding one", () => {
  const start = async (o?: Parameters<typeof open>[0]) => { const p = open(o); await user.click(await screen.findByRole("button", { name: "Add a domain" })); return p; };
  it("asks for an address, and goes to its records", async () => {
    const { st } = await start(); await add("Northwind Rowing <news@rowing.example>");
    const el = await card("rowing.example"); expect(el).toHaveTextContent("Waiting for 5 records"); expect(screen.queryByRole("dialog")).toBeNull(); await waitFor(() => expect(scrolled.mock.contexts).toContain(el)); expect([...st.domains.values()].map((d) => d.domain)).toContain("rowing.example");
    // what stood before the @ isn't lost: the next brand starts with it
    await user.click(screen.getByRole("button", { name: "Add a brand" })); expect(await screen.findByRole("textbox", { name: "The address" })).toHaveValue("news");
  });
  it("won't have an address nobody can send from, or one that isn't one", async () => {
    const { t } = await start(), call = vi.spyOn(t.backend, "mktAddDomain");
    await add("northwind@gmail.com"); expect(await screen.findByText(/Nobody can send newsletters from gmail\.com/)).toBeInTheDocument(); await add("me@northwind.onmicrosoft.com"); expect(await screen.findByText(/Nobody can send newsletters from northwind\.onmicrosoft\.com/)).toBeInTheDocument(); await add("northwind"); expect(await screen.findByText(/That isn’t an address/)).toBeInTheDocument(); await add(""); expect(await screen.findByText("Type the address first.")).toBeInTheDocument();
    expect(call).not.toHaveBeenCalled(); expect(document.activeElement).toBe(screen.getByLabelText("What address do your newsletters come from now?"));
  });
  it("is on the list when only its records are still to come", async () => {
    const { t, st } = await start(), real = t.backend.mktAddDomain.bind(t.backend);
    vi.spyOn(t.backend, "mktAddDomain").mockImplementation(async (d) => { await real(d); [...st.domains.values()].find((x) => x.domain === d)!.records = []; throw new CrmError("UNKNOWN", "It’s in your list, but the sending service didn’t answer. Press “Check again” there in a minute."); });
    await add("news@rowing.example"); expect(await screen.findByText(/It’s in your list, but/)).toBeInTheDocument(); await user.click(screen.getByRole("button", { name: "Cancel" })); expect(await card("rowing.example")).toHaveTextContent("Not finished");
  });
  it("stays open, with why, when it's refused", async () => {
    await start(); await add(`x@${READY}`); expect(await screen.findByText(`${READY} is here already.`)).toBeInTheDocument(); expect(screen.getByRole("dialog", { name: "Add a domain" })).toBeInTheDocument(); expect(screen.getByRole("button", { name: "Get its records" })).toBeEnabled();
  });
});

describe("taking one away", () => {
  it("isn't possible while a brand is sent from it: it says which, without asking", async () => {
    const { t } = open(), call = vi.spyOn(t.backend, "mktRemoveDomain"), el = await card(READY); await user.click(within(el).getByRole("button", { name: `Remove ${READY}` }));
    expect(await screen.findByText("Northwind Studio is sent from it. Give it another domain first.")).toBeInTheDocument(); expect(screen.queryByRole("dialog")).toBeNull(); expect(call).not.toHaveBeenCalled();
  });
  it("asks first otherwise", async () => {
    const { st } = open({}, (s) => { s.brands.get(2)!.domainId = null; s.brands.get(2)!.fromEmail = null; }), el = await card(WAITS);
    await user.click(within(el).getByRole("button", { name: `Remove ${WAITS}` })); await user.click(within(await ask()).getByRole("button", { name: "Cancel" })); expect(st.domains.has(2)).toBe(true);
    await user.click(within(el).getByRole("button", { name: `Remove ${WAITS}` })); await user.click(within(await ask()).getByRole("button", { name: "Remove it" })); await waitFor(() => expect(st.domains.has(2)).toBe(false)); await waitFor(() => expect(screen.queryByRole("article", { name: WAITS })).toBeNull());
  });
  it("isn't somebody's who may only look: they can still copy", async () => {
    open({ campaigns: "write", role: "member" }); const el = await card(WAITS); expect(within(el).queryByRole("button", { name: /Remove|Check again/ })).toBeNull(); expect(within(el).getByRole("button", { name: "Copy it all for whoever looks after it" })).toBeInTheDocument(); expect(screen.queryByRole("button", { name: "Add a domain" })).toBeNull();
  });
});
