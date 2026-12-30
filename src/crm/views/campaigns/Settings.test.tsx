/* The page of settings as a whole: what's still to do before the first campaign, who may do what, what unsubscribing stops, and this month. */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { loadAllChunks } from "../../../lib/lazyLoad";
import { CrmError } from "../../data/backend";
import type { CampaignsState } from "../../data/demoCampaigns";
import { user } from "../email/testUser";
import { openPage } from "./testPage";

beforeAll(loadAllChunks, 60_000);
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); Element.prototype.scrollIntoView = vi.fn(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); window.history.replaceState({}, "", "/"); });
const at = () => window.location.pathname, part = async (name: string) => within(await screen.findByRole("region", { name }));
const press = (name: string | RegExp) => user.click(screen.getByRole("button", { name }));
const may = (name: string) => screen.findByRole("combobox", { name: `What ${name} may do` });
const month = (st: CampaignsState, sent: number) => { const d = new Date(); st.sent.clear(); st.sent.set(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`, sent); };

describe("before the first campaign", () => {
  const steps = async () => (await part("Before the first campaign")).getAllByRole("listitem").map((x) => `${x.dataset.done === undefined ? "" : "done: "}${x.querySelector("strong")!.firstChild!.textContent}`);
  const primary = () => [...document.querySelectorAll('.kbtn[data-variant="primary"]')].map((b) => b.textContent);
  it("says what to do in order, with one thing to press, and nothing twice", async () => {
    openPage("/campaigns/settings", { data: "empty" }); expect(await steps()).toEqual(["Set up the domain it’s sent from", "Add your brand", "Import everybody who’s unsubscribed"]);
    expect(screen.getAllByRole("button", { name: "Add a domain" })).toHaveLength(1); expect(screen.getAllByRole("button", { name: "Add a brand" })).toHaveLength(1); expect(screen.queryByRole("region", { name: "Brands" })).toBeNull(); expect(screen.queryByRole("region", { name: "When somebody unsubscribes" })).toBeNull();
    // one primary button: what's next
    expect(primary()).toEqual(["Add a domain"]);
    await press("Import contacts"); expect(at()).toBe("/crm/campaigns/contacts/import");
  });
  it("goes from nothing to a brand that's ready", async () => {
    const { st } = openPage("/campaigns/settings", { data: "empty" }); await steps(); await press("Add a domain"); fireEvent.change(await screen.findByLabelText("What address do your newsletters come from now?"), { target: { value: "news@acme.example" } }); await press("Get its records");
    const el = await screen.findByRole("article", { name: "acme.example" }); expect((await part("Before the first campaign")).getByText(/You can go on with the rest meanwhile/)).toBeInTheDocument(); expect(primary()).toEqual(["Add a brand"]);
    await press("Add a brand"); await screen.findByRole("dialog", { name: "New brand" }); const put = (name: string, value: string) => { fireEvent.change(screen.getByRole("textbox", { name }), { target: { value } }); }; put("Name", "Acme"); put("Your company’s name", "Acme Ltd"); put("Postal address", "1 Example Street, Leeds"); expect(screen.getByRole("textbox", { name: "The address" })).toHaveValue("news"); await press("Add it");
    await waitFor(async () => expect(await steps()).toEqual(["Set up the domain it’s sent from", "done: Finish Acme", "Import everybody who’s unsubscribed"])); await user.click((await part("Brands")).getByRole("button", { name: /^Acme/ })); await user.click(await screen.findByRole("checkbox", { name: /Nobody has ever unsubscribed/ })); await press("Save"); await waitFor(async () => expect(await steps()).toContain("done: Import everybody who’s unsubscribed"));
    const again = within(el).getByRole("button", { name: "Check again" }); await user.click(again); await user.click(again);
    await waitFor(() => expect(screen.queryByRole("region", { name: "Before the first campaign" })).toBeNull()); expect((await part("Brands")).getByRole("button", { name: /^Acme/ })).toHaveTextContent("Ready"); expect([...st.brands.values()][0]).toMatchObject({ fromEmail: "news@acme.example", name: "Acme" });
  });
  it("is gone once one brand can send, and doesn't come back when something breaks", async () => {
    openPage("/campaigns/settings"); await part("Brands"); expect(screen.queryByRole("region", { name: "Before the first campaign" })).toBeNull(); cleanup();
    openPage("/campaigns/settings", {}, (st) => { st.domains.get(1)!.state = "broken"; st.sent.clear(); }); await part("Brands"); expect(screen.queryByRole("region", { name: "Before the first campaign" })).toBeNull();
  });
  it("isn't for somebody who can't do any of it", async () => {
    openPage("/campaigns/settings", { data: "empty", campaigns: "write", role: "member" }); expect(await screen.findByText("Only an owner or admin can change these.")).toBeInTheDocument(); expect(screen.queryByRole("region", { name: "Before the first campaign" })).toBeNull(); expect((await part("Brands")).getByText(/There’s none yet/)).toBeInTheDocument(); expect(screen.queryByRole("button", { name: /^Add/ })).toBeNull();
  });
});

describe("who may write and send", () => {
  const named = (p: ReturnType<typeof openPage>, id: string) => p.t.backend.space.members.find((m) => m.id === id)!.name;
  it("two quick changes don't undo each other", async () => {
    const p = openPage("/campaigns/settings"), [writer] = p.st.writers, name = named(p, writer!), save = vi.spyOn(p.t.backend, "mktSavePeople"), hold = p.t.backend.hold("mktSavePeople");
    fireEvent.change(await may(name), { target: { value: "send" } }); await user.click(screen.getByRole("radio", { name: /^Only that brand/ })); expect(await may(name)).toHaveValue("send"); expect(screen.getByRole("radio", { name: /^Only that brand/ })).toBeChecked();
    hold.release(); await waitFor(() => expect(p.st.oneCompany).toBe(false)); expect(p.st.senders).toContain(writer); expect(p.st.writers).not.toContain(writer); expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ oneCompany: false, senders: expect.arrayContaining([writer]) }));
    await act(async () => { await new Promise((r) => { setTimeout(r, 20); }); }); expect(await may(name)).toHaveValue("send"); expect(screen.getByRole("radio", { name: /^Only that brand/ })).toBeChecked();
  });
  it("keeps every one of several quick changes, those made while one is being saved too", async () => {
    const p = openPage("/campaigns/settings"), [writer] = p.st.writers, sender = p.st.senders[0]!, hold = p.t.backend.hold("mktSavePeople"); fireEvent.change(await may(named(p, writer!)), { target: { value: "send" } }); await hold.reached;
    fireEvent.click(screen.getByRole("radio", { name: /^Only that brand/ })); fireEvent.change(await may(named(p, sender)), { target: { value: "none" } }); hold.release();
    await waitFor(() => expect(p.st.senders).toEqual([writer])); expect(p.st.oneCompany).toBe(false); expect(p.st.writers).not.toContain(writer);
  });
  it("ends where it was put last, there and back again too", async () => {
    const p = openPage("/campaigns/settings"), [writer] = p.st.writers, name = named(p, writer!), select = await may(name), save = vi.spyOn(p.t.backend, "mktSavePeople"), hold = p.t.backend.hold("mktSavePeople");
    fireEvent.change(select, { target: { value: "send" } }); await hold.reached; fireEvent.change(select, { target: { value: "write" } }); expect(select).toHaveValue("write"); hold.release();
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2)); await waitFor(() => expect(p.st.writers).toContain(writer)); expect(p.st.senders).not.toContain(writer); await act(async () => { await new Promise((r) => { setTimeout(r, 20); }); }); expect(await may(name)).toHaveValue("write");
  });
  it("from a page that's been open for a while never gives back what somebody else has taken away since, nor takes away what they gave", async () => {
    const p = openPage("/campaigns/settings"), id = p.st.senders[0]!, name = named(p, id), free = p.t.backend.space.members.find((m) => m.role === "member" && ![...p.st.senders, ...p.st.writers].includes(m.id))!; await may(name);
    p.st.senders = p.st.senders.filter((x) => x !== id); p.st.writers = [...p.st.writers, free.id]; expect(await may(name)).toHaveValue("send");
    await user.click(screen.getByRole("radio", { name: /^Only that brand/ })); await waitFor(() => expect(p.st.oneCompany).toBe(false)); expect(p.st.senders).not.toContain(id); expect(p.st.writers).toContain(free.id);
    // and then it shows that too
    await waitFor(() => expect(screen.queryByRole("combobox", { name: `What ${name} may do` })).toBeNull()); expect(await may(free.name)).toHaveValue("write");
    p.st.oneCompany = true; fireEvent.change(await may(free.name), { target: { value: "send" } }); await waitFor(() => expect(p.st.senders).toContain(free.id)); expect(p.st.oneCompany).toBe(true); await waitFor(() => expect(screen.getByRole("radio", { name: /^Every brand/ })).toBeChecked());
  });
  it("doesn't jump back between being saved and being read again", async () => {
    const p = openPage("/campaigns/settings"), [writer] = p.st.writers, name = named(p, writer!), select = await may(name); p.t.backend.hold("mktSetup").release(); /* (what's there now is read before it's saved) */ const hold = p.t.backend.hold("mktSetup"); fireEvent.change(select, { target: { value: "send" } });
    await waitFor(() => expect(p.st.senders).toContain(writer)); await act(async () => { await new Promise((r) => { setTimeout(r, 20); }); }); expect(select).toHaveValue("send"); hold.release(); await act(async () => { await new Promise((r) => { setTimeout(r, 20); }); }); expect(await may(name)).toHaveValue("send");
  });
  it("goes back to what's saved when it can't be, and says so", async () => {
    const p = openPage("/campaigns/settings"), [writer] = p.st.writers, name = named(p, writer!); p.t.backend.failNext("mktSavePeople", new CrmError("OFFLINE", "You’re offline.")); fireEvent.change(await may(name), { target: { value: "send" } });
    expect(await screen.findByText("You’re offline.")).toBeInTheDocument(); expect(await may(name)).toHaveValue("write"); expect(p.st.writers).toContain(writer);
    // and it isn't slipped in with the next one: nobody would know
    await user.click(screen.getByRole("radio", { name: /^Only that brand/ })); await waitFor(() => expect(p.st.oneCompany).toBe(false)); expect(p.st.writers).toContain(writer); expect(p.st.senders).not.toContain(writer);
  });
  it("offers only who can be added: choosing somebody who may send already would take that away", async () => {
    const p = openPage("/campaigns/settings"), all = p.t.backend.space.members, chosen = new Set([...p.st.writers, ...p.st.senders]), free = all.filter((m) => m.role === "member" && !chosen.has(m.id)); expect(free.length).toBeGreaterThan(0); expect(all.length).toBeGreaterThan(free.length);
    await part("Who may write and send"); await press("Add somebody"); const pop = within(await screen.findByRole("dialog", { name: "Add somebody" })); expect(pop.getAllByRole("option").map((o) => o.textContent)).toEqual(free.map((m) => expect.stringContaining(m.name)));
    await user.click(pop.getAllByRole("option")[0]!); const select = await may(free[0]!.name); expect(select).toHaveValue("write"); await waitFor(() => expect(p.st.writers).toContain(free[0]!.id)); expect(p.st.senders.length).toBeGreaterThan(0); await waitFor(() => expect(document.activeElement).toBe(select));
  });
  it("takes somebody off", async () => {
    const p = openPage("/campaigns/settings"), id = p.st.senders[0]!, name = named(p, id); fireEvent.change(await may(name), { target: { value: "none" } }); await waitFor(() => expect(p.st.senders).not.toContain(id)); await waitFor(() => expect(screen.queryByRole("combobox", { name: `What ${name} may do` })).toBeNull());
  });
  it("shows it to somebody who can't change it, as words", async () => {
    openPage("/campaigns/settings", { campaigns: "write", role: "member" }); const p = await part("Who may write and send"); expect(p.getAllByText(/^May write/).length).toBeGreaterThan(0); expect(p.queryByRole("combobox")).toBeNull(); expect(screen.getByRole("radio", { name: /^Every brand/ })).toBeDisabled();
  });
});

describe("what unsubscribing stops", () => {
  it("changes from then on, and says so: what was said before stays as it was", async () => {
    const p = openPage("/campaigns/settings", {}, (st) => { st.oneCompany = false; }), them = [...p.st.contacts.values()].find((c) => c.state === "ok" && [1, 2].every((b) => c.consents.get(b)?.status === "subscribed"))!, said = (b: number) => p.st.contacts.get(them.id)!.consents.get(b)!.status;
    expect(await screen.findByText("A change counts from now on. Whoever has unsubscribed already stays as they are.")).toBeInTheDocument(); await p.t.backend.mktSayNo([them.email], 1); expect([said(1), said(2)]).toEqual(["unsubscribed", "subscribed"]);
    await user.click(screen.getByRole("radio", { name: /^Every brand/ })); await waitFor(() => expect(p.st.oneCompany).toBe(true)); expect([said(1), said(2)]).toEqual(["unsubscribed", "subscribed"]);
  });
  it("isn't a question while there's one brand", async () => {
    openPage("/campaigns/settings", {}, (st) => { st.brands.get(2)!.archivedAt = "2026-12-01T00:00:00Z"; }); expect((await screen.findByRole("region", { name: "When somebody unsubscribes" }))).toHaveTextContent("It makes no difference while there’s one brand."); expect(screen.queryByText(/A change counts from now on/)).toBeNull();
  });
});

describe("this month", () => {
  const says = async () => (await screen.findByRole("region", { name: "This month" })).textContent!;
  const page = (sent: number, allowance = 50_000, stopsAt = 60_000) => openPage("/campaigns/settings", {}, (st) => { month(st, sent); st.allowance = allowance; st.stopsAt = stopsAt; });
  it("is out of what the price includes, and says where it stops", async () => {
    page(13_606); const t = await says(); expect(t).toContain("13,606 emails sent, of the 50,000 your price includes."); expect(t).toMatch(/Sending stops at 60,000.*starts again on 1 \w+\./); expect(t).not.toContain("over what’s included"); expect(screen.getByRole("progressbar", { name: /13,606 of the 60,000 it stops at/ })).toBeInTheDocument();
  });
  it("says what's over, and when what's waiting won't all fit", async () => {
    page(58_200); const t = await says(); expect(t).toContain("That’s 8,200 over what’s included."); expect(t).toMatch(/Only 1,800 can still go this month, and [\d,]+ people are waiting\./); cleanup(); page(60_000); expect(await says()).toContain("Nothing more can go this month."); cleanup(); page(10); expect(await says()).not.toMatch(/Only|Nothing more/);
  });
  it("reads right at one, and when it stops at exactly what's included", async () => { page(1, 50_000, 50_000); const t = await says(); expect(t).toContain("1 email sent"); expect(t).toContain("Sending stops there."); });
});

describe("their own Canva", () => {
  const block = () => part("Canva");
  it("is everybody's own: connected and disconnected here, also by somebody who can't change anything else", async () => {
    for (const as of [{}, { campaigns: "write", role: "member" } as const]) {
      const { t } = openPage("/campaigns/settings", as), leave = vi.spyOn(t.backend, "mktCanvaLeave"); expect((await block()).getByText(/Kanbo can look at them, and can’t change anything there\.$/)).toBeInTheDocument(); expect((await block()).getByText("Only you can see your designs here: everybody connects their own. Powered by Canva.")).toBeInTheDocument();
      await user.click((await block()).getByRole("button", { name: "Connect to Canva" })); expect(await (await block()).findByText(`Connected as ${t.backend.space.me.name}. Your designs are under “Choose from Canva”, in a new campaign and in the designer.`)).toBeInTheDocument();
      await user.click((await block()).getByRole("button", { name: "Disconnect" })); const ask = within(await screen.findByRole("dialog", { name: "Disconnect Canva?" })); expect(leave).not.toHaveBeenCalled(); await user.click(ask.getByRole("button", { name: "Disconnect" }));
      expect(await (await block()).findByRole("button", { name: "Connect to Canva" })).toBeInTheDocument(); expect(leave).toHaveBeenCalledTimes(1); cleanup();
    }
  });
  it("says that Canva is open in the other tab, and why when it didn't open", async () => {
    const tab = { close: vi.fn(), closed: false, opener: {}, location: { href: "" } }; vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
    const { t } = openPage("/campaigns/settings", {}, (_, t) => { Object.defineProperty(t.backend, "kind", { value: "supabase" }); }), start = vi.spyOn(t.backend, "mktCanvaStart").mockRejectedValueOnce(new CrmError("OFFLINE", "You’re offline.")).mockResolvedValue("https://www.canva.com/api/oauth/authorize?state=a");
    await user.click((await block()).getByRole("button", { name: "Connect to Canva" })); expect(await (await block()).findByText("You’re offline.")).toBeInTheDocument(); expect(start).toHaveBeenCalledTimes(1);
    await user.click((await block()).getByRole("button", { name: "Connect to Canva" })); expect(await (await block()).findByRole("button", { name: "Open Canva again" })).toBeInTheDocument(); expect((await block()).getByRole("status")).toHaveTextContent("Canva is open in another tab. Connect it there and this page carries on by itself."); expect(tab.location.href).toContain("https://www.canva.com/");
  });
  it("isn't there, and isn't mentioned, where it can't be connected", async () => {
    openPage("/campaigns/settings", {}, (_, t) => { vi.spyOn(t.backend, "mktCanva").mockResolvedValue({ ready: false, connected: false, name: null }); }); await part("This month"); await act(async () => {}); expect(screen.queryByText(/canva/i)).toBeNull();
  });
});

describe("the page", () => {
  it("opens the brand its address names, and goes back to the page when that's closed", async () => {
    openPage("/campaigns/settings/2"); expect(await screen.findByRole("dialog", { name: "Northwind Clay" })).toBeInTheDocument(); await press("Cancel"); await waitFor(() => expect(at()).toBe("/crm/campaigns/settings")); expect(screen.queryByRole("dialog")).toBeNull(); cleanup();
    openPage("/campaigns/settings/99"); await part("Brands"); expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("keeps a half filled form while the page behind it is read again", async () => {
    const { t } = openPage("/campaigns/settings/1"); fireEvent.change(await screen.findByRole("textbox", { name: "Name" }), { target: { value: "Northwind Rowing" } }); act(() => { t.engine().reloadSide("mkt-setup"); }); await act(async () => { await new Promise((r) => { setTimeout(r, 30); }); }); expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("Northwind Rowing");
  });
});
