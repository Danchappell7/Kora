/* One person: what they've said and its proof, their details, and forgetting them. */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ContactConsent } from "../../../../supabase/functions/_shared/campaigns/types";
import { loadAllChunks } from "../../../lib/lazyLoad";
import { CrmError } from "../../data/backend";
import type { CampaignsState, DemoContact } from "../../data/demoCampaigns";
import { user } from "../email/testUser";
import { proofOf } from "./ContactPanel";
import { dialog, oneBrand, openPeople, press, screenIs } from "./Contacts.testkit";
import { TYPED } from "./importJob";

beforeAll(loadAllChunks, 60_000);
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); screenIs("wide"); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const nameOf = (c: DemoContact) => `${c.firstName} ${c.lastName}`.trim() || c.email;
const one = (st: CampaignsState, is: (c: DemoContact) => boolean) => [...st.contacts.values()].find((c) => c.state === "ok" && !!c.firstName && is(c))!;
/** Their panel, opened from an address of its own. */
const open = async (is: (c: DemoContact) => boolean, opts: Parameters<typeof openPeople>[1] = {}) => {
  let c!: DemoContact; const p = openPeople("contacts", opts, (st) => { c = one(st, is); window.history.replaceState({}, "", `/crm/campaigns/contacts/${c.id}`); });
  const d = await dialog(nameOf(c)); await d.findByRole("region", { name: "What they’ve agreed to" }); return { ...p, c, d, part: (n: string) => within(d.getByRole("region", { name: n })) };
};

describe("the proof of a yes and of a no", () => {
  const k = (x: Partial<ContactConsent>): ContactConsent => ({ brandId: 1, status: "subscribed", how: "import", agreedAt: null, at: "2026-12-01T09:00:00Z", source: null, ...x });
  const from = (name: string) => ({ id: 1, name, basis: "consent" as const, told: "" });
  it("says where it came from, as somebody would say it if they were asked", () => {
    expect([k({ source: from("Members.csv") }), k({ source: from(`${TYPED}29 Dec 2026`) }), k({ how: "page" }), k({ how: "door", source: from("Booking system") }), k({ status: "unsubscribed", source: from("Unsubscribed.csv") }), k({ status: "unsubscribed", source: from(`${TYPED}29 Dec 2026`) }), k({ status: "unsubscribed", how: "page" }), k({ status: "unsubscribed", how: "one_click" }), k({ status: "unsubscribed", how: "complaint" }), k({ status: "unsubscribed", how: "hand" })].map(proofOf)).toEqual([
      "In the file “Members.csv”.", "Typed in by somebody here.", "Agreed on their own preferences page.", "Came in from “Booking system”.", "Unsubscribed before: it was in the file “Unsubscribed.csv”.", "Unsubscribed before: somebody here typed it in.", "Unsubscribed on their preferences page.", "Pressed Unsubscribe in their email app.", "Reported an email as spam.", "Unsubscribed by somebody here."]);
  });
  it("is there for every brand, with what they were told; a brand they haven't agreed to says so", async () => {
    const { part, c, st, again } = await open((x) => x.consents.get(1)?.status === "subscribed" && x.sourceId === 1 && !x.consents.has(2)), s = part("What they’ve agreed to");
    expect(s.getByText(/In the file “Studio members\.csv”\./)).toBeInTheDocument(); expect(s.getByText(/They asked for it\. They were told: “Send me news about classes and offers\.”/)).toBeInTheDocument();
    const clay = s.getByText("Northwind Clay").closest("li")!; expect(clay).toHaveTextContent("Hasn’t agreed"); expect(clay).toHaveTextContent("They won’t get campaigns from it until they agree."); expect(st.contacts.get(c.id)!.consents.size).toBe(1);
    // (words that were typed with quotes round them don't get a second pair)
    st.sources.get(1)!.told = "“News and offers”, on our sign-up form"; again(); expect(await screen.findByText(/They were told: “News and offers”, on our sign-up form$/)).toBeInTheDocument();
  });
  it("a day nobody knows isn't passed off as the day they agreed", async () => {
    let id = 0; openPeople("contacts", {}, (st) => { const c = one(st, (x) => x.consents.get(1)?.status === "subscribed"); id = c.id; c.consents.get(1)!.agreedAt = null; window.history.replaceState({}, "", `/crm/campaigns/contacts/${id}`); });
    expect(await screen.findByText(/is when we heard: when they agreed isn’t known\./)).toBeInTheDocument();
  });
});

describe("unsubscribing somebody", () => {
  it("can be marked here and never lifted: there's no way back but their own page", async () => {
    const { d, part, c, st } = await open((x) => x.consents.get(1)?.status === "subscribed" && x.consents.get(2)?.status === "subscribed"), s = part("What they’ve agreed to");
    expect(s.queryByText(/Only they can subscribe again/)).toBeNull(); await user.click(s.getByRole("button", { name: "Unsubscribe them…" }));
    const q = await dialog(`Unsubscribe ${nameOf(c)}`); expect(q.getByText(/Only they can subscribe again/)).toBeInTheDocument(); expect(q.getByRole("radio", { name: /Campaigns, from all your brands/ })).toBeChecked(); await user.click(q.getByRole("button", { name: "Unsubscribe them" }));
    await waitFor(() => expect(s.getAllByText("Unsubscribed")).toHaveLength(2)); expect([st.contacts.get(c.id)!.consents.get(1)!.status, st.contacts.get(c.id)!.consents.get(2)!.status]).toEqual(["unsubscribed", "unsubscribed"]);
    expect(part("What happened").getAllByText(/^Unsubscribed, .+, by you$/)).toHaveLength(2);
    expect(d.queryByRole("button", { name: /^subscribe|again|agree/i })).toBeNull(); expect(s.getByRole("button", { name: "copy the link to their preferences page" })).toBeInTheDocument();
  });
  it("their own page's link is copied for them to be sent, and a browser that won't let it says so", async () => {
    const write = vi.fn().mockResolvedValue(undefined); Object.defineProperty(navigator, "clipboard", { value: { writeText: write }, configurable: true });
    const { d, c, t } = await open((x) => x.consents.get(1)?.status === "unsubscribed" && !x.movedTo), link = vi.spyOn(t.backend, "mktPreferencesLink");
    await user.click(d.getByRole("button", { name: "copy the link to their preferences page" })); await waitFor(() => expect(write).toHaveBeenCalledTimes(1)); expect(link).toHaveBeenCalledWith(c.id); expect(String(write.mock.calls[0]![0])).toMatch(/^https?:\/\//);
    write.mockRejectedValue(new Error("no")); await user.click(d.getByRole("button", { name: "copy the link to their preferences page" })); expect(await screen.findByText("Your browser didn’t let Kanbo copy it. Try again.")).toBeInTheDocument();
  });
  it("to everything is shown as one, here and in the list, and not as a yes to anybody", async () => {
    const { d, part, c } = await open((x) => x.consents.get(1)?.status === "subscribed" && x.consents.get(2)?.status === "subscribed"); await user.click(part("What they’ve agreed to").getByRole("button", { name: "Unsubscribe them…" }));
    const q = await dialog(`Unsubscribe ${nameOf(c)}`); await user.click(q.getByText("Everything")); await user.click(q.getByRole("button", { name: "Unsubscribe them" }));
    expect(await d.findByText(/They asked for everything to stop, so nothing here goes to them/)).toBeInTheDocument(); await user.click(d.getByRole("button", { name: "Close" }));
    fireEvent.change(await screen.findByRole("searchbox"), { target: { value: c.email } }); await waitFor(() => expect(document.querySelectorAll(".kcm-p-table tbody tr")).toHaveLength(1)); const line = document.querySelector(".kcm-p-table tbody tr")!; expect(line).toHaveTextContent("Stopped everything"); expect(line).not.toHaveTextContent("Can get emails");
  });
  it("somebody nothing reaches says why, whatever they agreed to", async () => {
    let id = 0; const { st } = openPeople("contacts", {}, (s) => { const c = one(s, (x) => x.consents.get(1)?.status === "subscribed"); c.state = "complained"; id = c.id; for (const what of ["complained", "said yes again"]) s.log.push({ at: new Date().toISOString(), what, by: null, contactId: id, brandId: null, campaignId: null }); window.history.replaceState({}, "", `/crm/campaigns/contacts/${id}`); });
    expect(await screen.findByText("They reported an email as spam, so nothing goes to them any more.")).toBeInTheDocument(); expect(st.contacts.get(id)!.state).toBe("complained");
    expect(["Reported an email as spam", "Subscribed again"].map((x) => screen.queryByText(x)?.textContent)).toEqual(["Reported an email as spam", "Subscribed again"]);
  });
  it("an address they've changed is their old one, here and in the list: nobody said never to email them", async () => {
    const p = openPeople("contacts", { data: "empty" }, oneBrand), b = p.t.backend; for (const row of [{ email: "old@acme.example" }, { email: "new@acme.example", was: "old@acme.example" }]) await b.mktImport(await b.mktNewSource({ kind: "file", means: "people", brandId: 1, name: "People.csv", basis: "consent", told: "", dated: null, rowsTotal: 1 }), 0, [row]);
    p.again(); await waitFor(() => expect([...document.querySelectorAll(".kcm-p-table tbody tr")].map((r) => [r.querySelector(".kcm-p-person button")!.textContent, r.children[2]!.textContent])).toEqual([["new@acme.example", "Can get emails"], ["old@acme.example", "Old address"]]));
    await press("old@acme.example"); const d = await dialog("old@acme.example"); expect(await d.findByText("They’ve changed their address, so nothing goes to this one. The new one is in Contacts too.")).toBeInTheDocument(); expect(d.queryByText(/never to be emailed/)).toBeNull();
  });
});

describe("their details", () => {
  it("only what's changed is saved, and what's being typed survives the page reading them again", async () => {
    const { d, c, t, part } = await open((x) => typeof x.attrs.city === "string" && typeof x.attrs.visits === "number"), save = vi.spyOn(t.backend, "mktSaveContact"), box = (n: string) => d.getByRole("textbox", { name: n });
    fireEvent.change(box("City"), { target: { value: "York" } });
    await user.click(part("Lists").getByRole("button", { name: "Add to a list…" })); await user.click(await screen.findByRole("menuitem", { name: /Open weekend guests/ })); await waitFor(() => expect(part("Lists").getByText("Open weekend guests")).toBeInTheDocument());
    await user.click(part("Lists").getByRole("button", { name: "Take them off Open weekend guests" })); await waitFor(() => expect(part("Lists").queryByText("Open weekend guests")).toBeNull()); await waitFor(() => expect(d.getByRole("region", { name: "Lists" }).contains(document.activeElement)).toBe(true));      // (its button went with it)
    expect(box("City")).toHaveValue("York"); await user.click(d.getByRole("button", { name: "Save" })); await waitFor(() => expect(save).toHaveBeenCalledTimes(1)); expect(save.mock.calls[0]).toEqual([c.id, { attrs: { city: "York" } }]);
    await waitFor(() => expect(d.queryByRole("button", { name: "Save" })).toBeNull());
  });
  it("a number that isn't one is said beside it and nothing is sent; Undo puts it back", async () => {
    const { d, c, t } = await open((x) => typeof x.attrs.visits === "number"), save = vi.spyOn(t.backend, "mktSaveContact"), box = d.getByRole("textbox", { name: "Visits" }); fireEvent.change(box, { target: { value: "lots" } }); await user.click(d.getByRole("button", { name: "Save" }));
    expect(d.getByRole("alert")).toHaveTextContent("That isn’t a number."); expect(save).not.toHaveBeenCalled(); await user.click(d.getByRole("button", { name: "Undo" })); expect(box).toHaveValue(String(c.attrs.visits)); expect(d.queryByRole("alert")).toBeNull();
  });
  it("leaving with something unsaved asks first", async () => {
    const { d, c, st } = await open(() => true); fireEvent.change(d.getByRole("textbox", { name: "First name" }), { target: { value: "Someone" } }); fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    const q = await dialog("Leave without saving?"); await user.click(q.getByRole("button", { name: "Stay" })); expect(d.getByRole("textbox", { name: "First name" })).toHaveValue("Someone");
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" }); await user.click((await dialog("Leave without saving?")).getByRole("button", { name: "Leave" })); await waitFor(() => expect(screen.queryByRole("dialog", { name: nameOf(c) })).toBeNull()); expect(st.contacts.get(c.id)!.firstName).toBe(c.firstName);
  });
  it("not counting their opens is kept at once", async () => { const { d, c, st } = await open((x) => !x.noTracking); await user.click(d.getByRole("switch", { name: /Don’t count their opens and clicks/ })); await waitFor(() => expect(st.contacts.get(c.id)!.noTracking).toBe(true)); });
});

describe("forgetting them", () => {
  it("is for good, so it's typed; then they're gone from the list, and nobody but an owner or an admin can", async () => {
    const { d, c, st } = await open((x) => x.consents.get(1)?.status === "subscribed"); await user.click(d.getByRole("button", { name: "Forget this person…" })); const q = await dialog(`Forget ${nameOf(c)}?`), go = q.getByRole("button", { name: "Forget them" });
    expect(go).toBeDisabled(); await user.type(q.getByRole("textbox"), "forget"); await user.click(go); await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull()); expect(st.contacts.has(c.id)).toBe(false); await waitFor(() => expect(screen.queryByRole("checkbox", { name: `Tick ${nameOf(c)}` })).toBeNull());
    cleanup(); const w = await open(() => true, { campaigns: "send" }); expect(w.d.queryByRole("button", { name: "Forget this person…" })).toBeNull();
  });
  it("one who's in the CRM too is forgotten there: it says so, and they're still here", async () => {
    const { d, c, t, st } = await open(() => true); t.backend.failNext("mktForget", new CrmError("CRM_RULE", "They’re in the CRM too. Forget them there, and they’re forgotten here as well.")); await user.click(d.getByRole("button", { name: "Forget this person…" })); const q = await dialog(`Forget ${nameOf(c)}?`); await user.type(q.getByRole("textbox"), "forget"); await user.click(q.getByRole("button", { name: "Forget them" }));
    expect(await screen.findByText("They’re in the CRM too. Forget them there, and they’re forgotten here as well.")).toBeInTheDocument(); expect(st.contacts.has(c.id)).toBe(true); expect(screen.getByRole("dialog", { name: nameOf(c) })).toBeInTheDocument();
  });
});

describe("an address of its own", () => {
  it("opens them, and closing goes back to everybody; one who isn't here any more says so", async () => {
    const { c } = await open(() => true); await act(async () => { fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" }); }); await waitFor(() => expect(window.location.pathname).toBe("/crm/campaigns/contacts")); expect(screen.queryByRole("dialog", { name: nameOf(c) })).toBeNull();
    cleanup(); openPeople("contacts/999999"); expect(await screen.findByRole("dialog", { name: "One person" })).toHaveTextContent(/isn’t here any more|aren’t here any more/); void press;
  });
});
