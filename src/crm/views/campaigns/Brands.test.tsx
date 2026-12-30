/* The brands: what each still needs, and changing one without losing anything of it or of anybody else's. */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Brand, SendingDomain } from "../../../../supabase/functions/_shared/campaigns/types";
import { loadAllChunks } from "../../../lib/lazyLoad";
import { CrmError } from "../../data/backend";
import { user } from "../email/testUser";
import { webAddress } from "./Brands";
import { brandNeeds, needWords } from "./Settings.bits";
import { openPage, type TestPage } from "./testPage";

beforeAll(loadAllChunks, 60_000);
const wide = (q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList;      // (Contacts asks how wide the screen is, and restoring the mocks takes the kit's answer away)
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); Element.prototype.scrollIntoView = vi.fn(); window.matchMedia = wide; });
afterEach(() => { cleanup(); vi.restoreAllMocks(); window.history.replaceState({}, "", "/"); });
const at = () => window.location.pathname;
/** 1 is Northwind Studio, ready; 2 is Northwind Clay, whose domain and noes aren't in */
const brandOf = (p: TestPage, id: number) => p.st.brands.get(id)!;
const list = () => screen.findByRole("region", { name: "Brands" });
const sheet = async (name: string) => within(await screen.findByRole("dialog", { name }));
const field = (name: string) => screen.getByRole("textbox", { name: new RegExp(`^${name}`) });
const put = (name: string, value: string) => { fireEvent.change(field(name), { target: { value } }); };
const press = (name: string | RegExp) => user.click(screen.getByRole("button", { name }));
const preview = () => new DOMParser().parseFromString((screen.getByTitle(/how it looks/) as HTMLIFrameElement).getAttribute("srcdoc") ?? "", "text/html").body.textContent!;
const openBrand = async (path = "/campaigns/settings/1", ...more: [Parameters<typeof openPage>[1]?, Parameters<typeof openPage>[2]?]) => { const p = openPage(path, ...more), save = vi.spyOn(p.t.backend, "mktSaveBrand"); await screen.findByRole("dialog"); return { p, save }; };

describe("what a brand still needs", () => {
  const b = (x: Partial<Brand> = {}) => ({ domainId: 1, fromEmail: "news@a.example", company: "A Ltd", postalAddress: "1 Example Street", noesIn: true, ...x }) as Brand, d = (state: SendingDomain["state"]) => [{ id: 1, state } as SendingDomain];
  it("is nothing when everything's there, and otherwise all of it at once", () => {
    expect(brandNeeds(b(), d("ready"))).toEqual([]);
    expect(needWords(brandNeeds(b({ domainId: null, company: " ", noesIn: false }), []))).toBe("Still needs an address it’s sent from, your company’s name and postal address and the people who’ve unsubscribed");
    expect(needWords(brandNeeds(b({ postalAddress: "" }), d("waiting")))).toBe("Still needs its domain’s records and your company’s name and postal address");
    expect(needWords(brandNeeds(b({ fromEmail: null }), d("ready")))).toBe("Still needs an address it’s sent from");
    // one that worked isn't "still" missing its domain
    expect(needWords(brandNeeds(b(), d("broken")))).toBe("Its domain has stopped working"); expect(needWords(brandNeeds(b({ noesIn: false }), d("broken")))).toBe("Its domain has stopped working, and it still needs the people who’ve unsubscribed");
  });
  it("shows in the list, with one press to what's wrong", async () => {
    openPage("/campaigns/settings"); const l = within(await list());
    expect(l.getByRole("button", { name: /^Northwind Studio/ })).toHaveTextContent("Ready"); expect(l.getByRole("button", { name: /Northwind Clay/ })).toHaveTextContent("Still needs its domain’s records and the people who’ve unsubscribedNot ready");
    await user.click(l.getByRole("button", { name: /Northwind Clay/ })); expect(await screen.findByRole("dialog", { name: "Northwind Clay" })).toBeInTheDocument();
  });
  it("one that's put on ice is out of the way, not gone", async () => {
    openPage("/campaigns/settings", {}, (st) => { st.brands.get(2)!.archivedAt = "2026-12-01T00:00:00Z"; }); const l = within(await list()); expect(l.queryByRole("button", { name: /Northwind Clay/ })).toBeNull();
    await user.click(l.getByRole("button", { name: "Show one that’s archived" })); expect(l.getByRole("button", { name: /Northwind Clay/ })).toHaveTextContent("Archived");
  });
});

describe("changing one", () => {
  it("saves only what was changed: somebody else may be changing the rest", async () => {
    const { p, save } = await openBrand(), was = brandOf(p, 1).postalAddress; expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    brandOf(p, 1).replyTo = "desk@northwind-studio.example";          // a colleague, a minute ago
    put("Postal address", "2 New Street, Leeds, LS1 1AA"); put("The name people see", "Northwind"); await press("Save");
    expect(await screen.findByText("Brand saved.")).toBeInTheDocument(); expect(save).toHaveBeenCalledWith(1, { fromName: "Northwind", postalAddress: "2 New Street, Leeds, LS1 1AA" });
    expect(brandOf(p, 1)).toMatchObject({ replyTo: "desk@northwind-studio.example", postalAddress: "2 New Street, Leeds, LS1 1AA" }); expect(was).not.toBe(brandOf(p, 1).postalAddress); await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull()); expect(at()).toBe("/crm/campaigns/settings");
  });
  it("shows how it looks as it's typed, foot and all", async () => {
    await openBrand(); put("Name", "Northwind Rowing"); put("Your company’s name", "Rowing Ltd"); await waitFor(() => expect(preview()).toContain("Rowing Ltd")); expect(preview()).toMatch(/agreed to hear from\s+Northwind Rowing/); expect(preview()).toContain("Unsubscribe");
  });
  it("shows its logo on what it stands on in the email, whatever this page's own colours are", async () => {
    await openBrand("/campaigns/settings/1", {}, (st) => { Object.assign(st.brands.get(1)!, { logoUrl: "https://cdn.acme.example/logo.png", theme: { ...st.brands.get(1)!.theme, paper: "#101820" } }); });
    expect(screen.getByRole("dialog").querySelector<HTMLImageElement>('img[src="https://cdn.acme.example/logo.png"]')!.style.background).toMatch(/^(?:#101820|rgb\(16, 24, 32\))$/);
  });
  it("doesn't close on somebody's work without asking", async () => {
    await openBrand(); await press("Cancel"); await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull()); cleanup();
    const { save } = await openBrand(); put("Name", "Northwind Rowing"); await press("Cancel"); await user.click((await sheet("Close without saving?")).getByRole("button", { name: "Go on" }));
    expect(field("Name")).toHaveValue("Northwind Rowing"); await press("Cancel"); await user.click((await sheet("Close without saving?")).getByRole("button", { name: "Close without saving" })); await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull()); expect(save).not.toHaveBeenCalled();
  });
  it("says what's wrong where it's wrong, and saves nothing", async () => {
    const { save } = await openBrand();
    const wrong = async (name: string, value: string, says: RegExp) => { const was = (field(name) as HTMLInputElement).value; put(name, value); await press("Save"); await waitFor(() => expect(document.activeElement).toBe(field(name))); expect(field(name)).toHaveAccessibleDescription(says); put(name, was); expect(field(name)).not.toHaveAccessibleDescription(says); };
    await wrong("Name", "  ", /Give the brand a name/); await wrong("The name people see", "N".repeat(46), /That’s too long/); await wrong("The name people see", "é".repeat(23), /That’s too long/); await wrong("The name people see", "{{first_name}}", /Nothing fills in a field here/);
    await wrong("The address", "hello there", /Letters, numbers, dots and dashes only/); await wrong("The address", "a@b", /Only the part before the @/); await wrong("Replies go to", "nobody", /isn’t an email address/); await wrong("Privacy page", "our privacy page", /isn’t a web address/);
    expect(save).not.toHaveBeenCalled();
  });
  it("takes a whole address where only the part before the @ goes, when it's on a domain of theirs", async () => {
    const { p } = await openBrand(); put("The address", "Offers@hello.northwind-clay.example"); expect(field("The address")).toHaveValue("Offers"); expect(screen.getByRole("combobox", { name: "Its domain" })).toHaveValue("2");
    put("The address", "Offers@news.northwind-studio.example"); await press("Save"); await waitFor(() => expect(brandOf(p, 1).fromEmail).toBe("offers@news.northwind-studio.example"));
  });
  it("doesn't put back what somebody else has changed while it was open, though the page behind it knows by then", async () => {
    const { p, save } = await openBrand(); put("Name", "Northwind Rowing"); Object.assign(brandOf(p, 1), { company: "Northwind Rowing Ltd", addUtm: false }); act(() => { p.t.engine().reloadSide("mkt-setup"); }); await act(async () => { await new Promise((r) => { setTimeout(r, 30); }); });
    await press("Save"); await waitFor(() => expect(save).toHaveBeenCalledWith(1, { name: "Northwind Rowing" })); expect(brandOf(p, 1)).toMatchObject({ name: "Northwind Rowing", company: "Northwind Rowing Ltd", addUtm: false });
  });
  it("stays open with why, and with everything in it, when it isn't saved", async () => {
    const { p } = await openBrand(); p.t.backend.failNext("mktSaveBrand", new CrmError("OFFLINE", "You’re offline.")); put("Name", "Northwind Rowing"); await press("Save");
    const said = await screen.findByText("You’re offline."); expect(field("Name")).toHaveValue("Northwind Rowing");
    // whoever pressed Save may be at the foot of it, and that's at the top
    const seen = vi.mocked(Element.prototype.scrollIntoView).mock.contexts as Element[]; expect(seen.some((x) => x.contains(said) && x.textContent === "You’re offline.")).toBe(true); await press("Save"); await waitFor(() => expect(brandOf(p, 1).name).toBe("Northwind Rowing"));
  });
  it("warns about an address nobody reads, and doesn't forbid it", async () => {
    const { p } = await openBrand(); put("The address", "no-reply"); expect(field("The address")).toHaveAccessibleDescription(/they report you as spam instead/); await press("Save"); await waitFor(() => expect(brandOf(p, 1).fromEmail).toBe("no-reply@news.northwind-studio.example"));
  });
  it("names where replies go while that's empty: an address made up for sending has no mailbox behind it, and a reply is often somebody asking to stop", async () => {
    await openBrand(); put("Replies go to", ""); put("The address", "Offers"); expect(field("Replies go to")).toHaveAccessibleDescription("Empty, they go to offers@news.northwind-studio.example, so there has to be a mailbox there that somebody reads.");
    put("The address", ""); expect(field("Replies go to")).toHaveAccessibleDescription("Empty, they go to the address above.");
  });
  it("makes a colour that can't be read readable, in one press", async () => {
    const { save } = await openBrand("/campaigns/settings/1", {}, (st) => { st.brands.get(1)!.theme = { ...st.brands.get(1)!.theme, ink: "#dddddd", paper: "#ffffff" }; });
    expect(screen.getByText(/^Too faint to read there, so it’s sent in black\./)).toBeInTheDocument(); await press("Make it readable"); expect(screen.queryByText(/Too faint/)).toBeNull(); await press("Save"); const ink = (save.mock.calls[0]![1].theme!).ink; expect(ink).not.toBe("#dddddd"); expect(save.mock.calls[0]![1]).toEqual({ theme: expect.objectContaining({ ink }) });
  });
  it("says what a colour nobody could read becomes, exactly as the email does it", async () => {
    // (the preview is made by the code that makes the real ones, so the two can be held against each other)
    const inks = async (theme: Partial<Brand["theme"]>) => { cleanup(); await openBrand("/campaigns/settings/1", {}, (st) => { st.brands.get(1)!.theme = { ...st.brands.get(1)!.theme, ...theme }; }); return (screen.getByTitle(/how it looks/) as HTMLIFrameElement).getAttribute("srcdoc")!; };
    expect(await inks({ ink: "#eeeeee", paper: "#ffffff" })).not.toMatch(/color:\s?#eeeeee/i); expect(screen.getByText(/sent in black\./)).toBeInTheDocument(); expect(await inks({ ink: "#111111", paper: "#101010" })).toMatch(/color:\s?#ffffff/i); expect(screen.getByText(/sent in white\./)).toBeInTheDocument();
    // pale yellow on white: a button can be, a link can't
    const pale = await inks({ accent: "#ffd54a", ink: "#222222", paper: "#ffffff" }); expect(screen.getByText(/Too faint for links, so they’re in the colour of the words\. Buttons keep it\./)).toBeInTheDocument(); expect(pale).toMatch(/#ffd54a/i); expect(/<a [^>]*>a link<\/a>/.exec(pale)![0]).toContain("#222222");
    const none = await inks({ accent: "#fefefe", ink: "#222222", paper: "#ffffff" }); expect(screen.getByText(/Nobody would see that there, so it’s sent in the colour of the words\./)).toBeInTheDocument(); expect(none).not.toMatch(/#fefefe/i);
    await inks({ accent: "#1f5f54", ink: "#222222", paper: "#ffffff" }); expect(screen.queryByRole("button", { name: "Make it readable" })).toBeNull();
  });
  it("is only for looking at, for somebody who isn't an owner or admin", async () => {
    await openBrand("/campaigns/settings/1", { campaigns: "send", role: "member" }); expect(field("Name")).toBeDisabled(); expect(screen.queryByRole("button", { name: /Save|Archive/ })).toBeNull(); await user.click(within(screen.getByRole("dialog")).getAllByRole("button", { name: "Close" }).slice(-1)[0]!); await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});

describe("the people who've unsubscribed from it", () => {
  it("that there never were any is somebody's word, and it's kept as that", async () => {
    const { p, save } = await openBrand("/campaigns/settings/2"); const say = screen.getByRole("checkbox", { name: /Nobody has ever unsubscribed from it/ }); expect(say).not.toBeChecked(); await user.click(say); await press("Save");
    await waitFor(() => expect(brandOf(p, 2).noneSaidNoAt).toBeTruthy()); expect(save).toHaveBeenCalledWith(2, { noneSaidNo: true }); expect(within(await list()).getByRole("button", { name: /Northwind Clay/ })).toHaveTextContent("Still needs its domain’s records");
  });
  it("can't be waved away once they're in", async () => { await openBrand(); expect(screen.queryByRole("checkbox", { name: /Nobody has ever/ })).toBeNull(); expect(screen.getByText(/They’re in, so none of them is ever sent anything for Northwind Studio/)).toBeInTheDocument(); });
  it("leads to where their file is brought in, asking first when something would be lost", async () => {
    await openBrand("/campaigns/settings/2"); put("Name", "Clay"); await press("Import them"); await user.click((await sheet("Leave without saving?")).getByRole("button", { name: "Go on" })); expect(at()).toBe("/crm/campaigns/settings/2");
    await press("Import them"); await user.click((await sheet("Leave without saving?")).getByRole("button", { name: "Leave without saving" })); await waitFor(() => expect(at()).toBe("/crm/campaigns/contacts/import"));
  });
});

describe("a new one", () => {
  const start = async (before?: Parameters<typeof openPage>[2]) => { const p = openPage("/campaigns/settings", {}, before); await list(); await press("Add a brand"); await screen.findByRole("dialog", { name: "New brand" }); return p; };
  it("of one company has its details already, and is ready to finish", async () => {
    const p = await start(), old = brandOf(p, 1); expect(field("Your company’s name")).toHaveValue(old.company); expect(field("Postal address")).toHaveValue(old.postalAddress);
    put("Name", "Northwind Rowing"); await press("Add it"); expect(await screen.findByText("Northwind Rowing added.")).toBeInTheDocument(); const made = [...p.st.brands.values()].slice(-1)[0]!; expect(made).toMatchObject({ name: "Northwind Rowing", company: old.company, noneSaidNoAt: null }); expect(within(await list()).getByRole("button", { name: /Northwind Rowing/ })).toHaveTextContent("Not ready");
  });
  it("says that nobody has ever unsubscribed only when that's ticked: it's kept as somebody's word", async () => {
    let p = await start(), save = vi.spyOn(p.t.backend, "mktSaveBrand"); put("Name", "Northwind Rowing"); await press("Add it"); await screen.findByText("Northwind Rowing added."); expect(save.mock.calls[0]![0]).toBeNull(); expect(save.mock.calls[0]![1]).not.toHaveProperty("noneSaidNo"); expect(save.mock.calls[0]![1]).toMatchObject({ name: "Northwind Rowing", addUtm: true, openTracking: true });
    cleanup(); p = await start(); save = vi.spyOn(p.t.backend, "mktSaveBrand"); put("Name", "Northwind Rowing"); await user.click(screen.getByRole("checkbox", { name: /Nobody has ever unsubscribed from it/ })); await press("Add it"); await screen.findByText("Northwind Rowing added."); expect(save.mock.calls[0]![1]).toMatchObject({ noneSaidNo: true });
  });
  it("of a company of its own starts empty", async () => { await start((st) => { st.oneCompany = false; }); expect(field("Your company’s name")).toHaveValue(""); });
  it("without a domain is saved first, and then the domain is added", async () => {
    const p = await start((st) => { st.domains.clear(); for (const b of st.brands.values()) { b.domainId = null; b.fromEmail = null; } }); put("Name", "Northwind Rowing"); await press("Save this and add a domain");
    expect(await screen.findByRole("dialog", { name: "Add a domain" })).toBeInTheDocument(); expect([...p.st.brands.values()].map((b) => b.name)).toContain("Northwind Rowing");
  });
});

describe("archiving one", () => {
  it("asks, says what stays, and can be undone", async () => {
    const { p } = await openBrand("/campaigns/settings/2"); await press("Archive"); const q = await sheet("Archive Northwind Clay?"); expect(q.getByText(/so do the people who’ve agreed to it and unsubscribed from it/)).toBeInTheDocument(); await user.click(q.getByRole("button", { name: "Archive it" })); await waitFor(() => expect(brandOf(p, 2).archivedAt).toBeTruthy());
    p.again("/campaigns/settings/2"); await screen.findByRole("dialog"); await press("Bring it back"); await waitFor(() => expect(brandOf(p, 2).archivedAt).toBeNull());
  });
  it("isn't done while something is still to go out from it, and says what", async () => {
    const { p } = await openBrand(); await press("Archive"); await user.click((await sheet("Archive Northwind Studio?")).getByRole("button", { name: "Archive it" })); expect(await screen.findByText(/is still to go out from it/)).toBeInTheDocument(); expect(brandOf(p, 1).archivedAt).toBeNull();
  });
});

describe("a web address somebody types", () => {
  it("is made whole, or refused", () => {
    expect(webAddress("northwind.example/privacy")).toBe("https://northwind.example/privacy"); expect(webAddress(" https://northwind.example ")).toBe("https://northwind.example/");
    for (const t of ["", "privacy", "javascript:alert(1)", "mailto:a@b.example", "https://user:pw@northwind.example", "http://localhost/x"]) expect(webAddress(t)).toBeNull();
  });
});
