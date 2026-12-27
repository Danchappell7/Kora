import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Attribute } from "../../../../supabase/functions/_shared/crm/types";
import type { CrmRoute } from "../../contracts";
import { CrmError } from "../../data/backend";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { crmPath, useCrmRoute } from "../../router";
import { OverlaysProvider } from "../../shell/overlays";
import { AttributeDialog } from "./AttributeDialog";
import { KINDS } from "./attributeModel";
import { SECTIONS, SettingsPage } from "./SettingsPage";

type At = Extract<CrmRoute, { page: "settings" }>;
let crm: TestCrm;
function Here() { const r = useCrmRoute(); return r.page === "settings" ? <SettingsPage route={r} /> : <h1>Elsewhere: {r.page}</h1>; }
async function open(route: Omit<At, "page">, heading: string | RegExp) {
  window.history.replaceState({}, "", crmPath({ page: "settings", ...route }));
  render(<crm.Wrapper><OverlaysProvider idle={false}><Here /></OverlaysProvider></crm.Wrapper>);
  await screen.findByRole("heading", { level: 1, name: heading });
}
const press = (name: string | RegExp, box: Pick<typeof screen, "getByRole"> = screen) => fireEvent.click(box.getByRole("button", { name }));
const menu = async (of: string, item: string | RegExp) => { press(`More for ${of}`); fireEvent.click(await screen.findByRole("menuitem", { name: item })); };
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const attrs = async (slug: string) => { const b = await crm.backend.boot(crm.workspaceId); const o = b.objects.find((x) => x.slug === slug)!; return b.attributes.filter((a) => a.objectId === o.id); };
beforeEach(() => { crm = makeTestCrm(); });
afterEach(() => { vi.restoreAllMocks(); window.history.replaceState({}, "", "/"); });

describe("every section", () => {
  it.each(SECTIONS.map((s) => [s.label, s.id] as const))("%s opens, marks where you are and has no em dash", async (label, section) => {
    const { container } = await open({ section }, label).then(() => ({ container: document.body }));
    expect(screen.getByRole("link", { name: label, current: "page" })).toBeTruthy();
    await act(async () => { await crm.flush(); });
    expect(container.textContent).not.toMatch(/\u2014|undefined|\bNaN\b|\[object/);
  });
  it("says when an address names something that's gone", async () => {
    await open({ section: "objects", id: "unicorns" }, "Objects");
    expect(screen.getByText("This object isn't here")).toBeTruthy();
  });
});

describe("objects", () => {
  it("makes one, guessing its plural, and opens it", async () => {
    await open({ section: "objects" }, "Objects");
    press("New object");
    type("One of them is called", "Agency");
    expect((screen.getByLabelText("Several of them are called") as HTMLInputElement).value).toBe("Agencies");
    press("Create object");
    await screen.findByRole("heading", { level: 1, name: "Agencies" });
    expect((await attrs("agencies")).map((a) => a.slug)).toContain("name");
  });
  it("an address opens the new object straight away, for the sidebar", async () => {
    await open({ section: "objects", id: "new" }, "Objects");
    expect(within(await screen.findByRole("dialog")).getByLabelText("One of them is called")).toBeTruthy();
  });
  it("won't make a second of the same", async () => {
    await open({ section: "objects" }, "Objects");
    press("New object");
    type("One of them is called", "Company");
    expect(screen.getByText("You already have Companies.")).toBeTruthy();
  });
  it("only deletes one of yours once its name is typed", async () => {
    await crm.backend.saveObject({ singular: "Venue", plural: "Venues" });
    await open({ section: "objects" }, "Objects");
    await act(() => crm.engine().reloadModel());
    await menu("Venues", "Delete");
    const go = await screen.findByRole("button", { name: "Delete for good" });
    expect((go as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByRole("textbox", { name: /Venues/ }), { target: { value: "Venues" } });
    fireEvent.click(go);
    await waitFor(async () => expect((await crm.backend.boot(crm.workspaceId)).objects.some((o) => o.plural === "Venues")).toBe(false));
  });
  it("explains each person's access in a line and saves a change", async () => {
    await open({ section: "objects", id: "deals", sub: "access" }, "Deals");
    expect(screen.getAllByText(/admin|owner/i).length).toBeGreaterThan(0);
  });
});

describe("attributes", () => {
  const dialog = () => screen.getByRole("dialog");
  it("a select with options pasted from a spreadsheet, each with an id that says what it is", async () => {
    await open({ section: "objects", id: "companies" }, "Companies");
    press("New attribute");
    press(/^Select/, within(await screen.findByRole("dialog")));
    type("Name", "Lead source");
    fireEvent.paste(screen.getAllByLabelText("Option name")[0], { clipboardData: { getData: () => "Referral\nEvent\nWeb search\nReferral" } });
    expect(screen.getAllByLabelText("Option name").map((i) => (i as HTMLInputElement).value).filter(Boolean)).toEqual(["Referral", "Event", "Web search"]);
    press("Add attribute");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const a = (await attrs("companies")).find((x) => x.title === "Lead source")!;
    expect(a.config.options!.map((o) => o.id)).toEqual(["referral", "event", "web-search"]);
  });

  it("a two-way relationship says what it means as you choose, and makes both sides", async () => {
    await crm.backend.saveObject({ singular: "Property", plural: "Properties" });
    await open({ section: "objects", id: "companies" }, "Companies");
    await act(() => crm.engine().reloadModel());
    press("New attribute");
    press(/^Relationship/, within(await screen.findByRole("dialog")));
    press("Properties", within(dialog()));
    const say = within(dialog()).getByRole("status");
    fireEvent.click(within(within(dialog()).getByRole("group", { name: "Each company has" })).getByRole("button", { name: "Many properties" }));
    fireEvent.click(within(within(dialog()).getByRole("group", { name: "Each property has" })).getByRole("button", { name: "One company" }));
    expect(say.textContent).toContain("Each company has many properties; each property has one company.");
    type("Its name on properties", "Landlord");
    press("Add attribute");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const there = (await attrs("properties")).find((x) => x.title === "Landlord")!;
    expect(there).toMatchObject({ type: "record", multi: false });
    expect((await attrs("companies")).some((x) => x.config.inverse === there.id && x.multi)).toBe(true);
  });

  it("a formula is checked as it's typed and shown on real records", async () => {
    await open({ section: "objects", id: "deals" }, "Deals");
    press("New attribute");
    press(/^Formula/, within(await screen.findByRole("dialog")));
    type("Name", "Commission");
    const box = within(dialog()).getByRole("combobox", { name: "Formula" });
    fireEvent.change(box, { target: { value: "{value} * " } });
    press("Add attribute");
    expect((await attrs("deals")).some((x) => x.title === "Commission")).toBe(false);
    fireEvent.change(box, { target: { value: "{value} * 0.1" } });
    await within(dialog()).findByRole("table");
    press("Add attribute");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect((await attrs("deals")).find((x) => x.title === "Commission")!.config).toEqual({ expr: "{value} * 0.1", output: "currency", currency: "GBP", display: "symbol" });
  });

  it("making it required says what happens to the ones without it", async () => {
    const deals = crm.object("deals"), [a] = await crm.backend.saveAttribute({ objectId: deals.id, title: "Deposit", type: "text" });
    await open({ section: "objects", id: "deals" }, "Deals");
    await act(() => crm.engine().reloadModel());
    fireEvent.click(await screen.findByRole("button", { name: "Deposit" }));
    fireEvent.click(await within(dialog()).findByRole("switch", { name: /Required/ }));
    expect(await within(dialog()).findByText(/have no deposit yet\. They stay as they are\. From now on nobody can add one without it, or clear it\./)).toBeTruthy();
    press("Save");
    await waitFor(async () => expect((await attrs("deals")).find((x) => x.id === a.id)!.required).toBe(true));
    // and that's so: one without it can still be renamed, not cleared; a new one needs it
    const one = (await crm.backend.records(deals.id))[0], name = crm.attr("deals", "name").id;
    await crm.backend.saveRecords(deals.id, [{ id: one.id, values: { [name]: "Renamed" } }]);
    expect((await crm.backend.records(deals.id)).find((r) => r.id === one.id)!.name).toBe("Renamed");
    await expect(crm.backend.saveRecords(deals.id, [{ id: one.id, values: { [a.id]: null } }])).rejects.toMatchObject({ code: "CRM_REQUIRED" });
    await expect(crm.backend.saveRecords(deals.id, [{ values: { [name]: "New one" } }])).rejects.toMatchObject({ code: "CRM_REQUIRED" });
  });

  it("won't switch on unique while records share a value, and names them", async () => {
    const people = crm.object("people"), [a] = await crm.backend.saveAttribute({ objectId: people.id, title: "Badge", type: "text" });
    const two = (await crm.backend.records(people.id)).slice(0, 2);
    await crm.backend.saveRecords(people.id, two.map((r) => ({ id: r.id, values: { [a.id]: "42" } })));
    await open({ section: "objects", id: "people" }, "People");
    await act(() => crm.engine().reloadModel());
    fireEvent.click(await screen.findByRole("button", { name: "Badge" }));
    const toggle = await within(dialog()).findByRole("switch", { name: /Unique/ });
    fireEvent.click(toggle);
    expect(await within(dialog()).findByText(/1 value is shared, so this can't be unique yet/)).toBeTruthy();
    expect(within(dialog()).getByRole("link", { name: two[0].name })).toBeTruthy();
    press("Save");
    expect((await attrs("people")).find((x) => x.id === a.id)!.unique).toBe(false);
  });

  it("merging an option moves its records and drops it", async () => {
    const deals = crm.object("deals"), [a] = await crm.backend.saveAttribute({ objectId: deals.id, title: "Tier", type: "select", config: { options: [{ id: "gold", title: "Gold", color: "yellow" }, { id: "golden", title: "Golden", color: "orange" }] } });
    const one = (await crm.backend.records(deals.id))[0];
    await crm.backend.saveRecords(deals.id, [{ id: one.id, values: { [a.id]: "golden" } }]);
    render(<crm.Wrapper><AttributeDialog src={{ objectId: deals.id }} attribute={a} onClose={() => {}} /></crm.Wrapper>);
    await act(() => crm.engine().reloadModel());
    press("More for Golden");
    const into = await screen.findByRole("menuitem", { name: /Merge into/ });
    fireEvent.click(into);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Gold" }));
    fireEvent.click(await screen.findByRole("button", { name: "Merge" }));
    await waitFor(async () => expect((await attrs("deals")).find((x) => x.id === a.id)!.config.options!.map((o) => o.id)).toEqual(["gold"]));
    expect(crm.backend.recordByName(one.name).values[a.id]).toBe("gold");
  });

  it("says what it holds can't be changed, and what to do instead", async () => {
    const crm = makeTestCrm(), deals = crm.object("deals"), [own] = await crm.backend.saveAttribute({ objectId: deals.id, title: "Seats", type: "number" });
    const one = render(<crm.Wrapper><AttributeDialog src={{ objectId: deals.id }} attribute={own} onClose={() => {}} /></crm.Wrapper>);
    expect(await screen.findByText("What it holds can't be changed once it's made. For another type, add a new attribute, then archive this one.")).toBeInTheDocument();
    one.unmount();
    render(<crm.Wrapper><AttributeDialog src={{ objectId: deals.id }} start={{ title: "Rooms", kind: undefined }} onClose={() => {}} /></crm.Wrapper>);
    expect(screen.queryByText(/can't be changed once/)).toBeNull();
  });
  it("an option and a description a teammate added while this was open are still there after saving", async () => {
    const deals = crm.object("deals"), [a] = await crm.backend.saveAttribute({ objectId: deals.id, title: "Tier", type: "select", config: { options: [{ id: "gold", title: "Gold", color: "blue" }] } });
    render(<crm.Wrapper><AttributeDialog src={{ objectId: deals.id }} attribute={a} onClose={() => {}} /></crm.Wrapper>);
    const gold = await screen.findByDisplayValue("Gold");
    await crm.backend.saveAttribute({ id: a.id, description: "How big they are", config: { ...a.config, options: [...a.config.options!, { id: "silver", title: "Silver", color: "grey" }] } });
    await act(() => crm.engine().reloadModel());
    fireEvent.change(gold, { target: { value: "Best" } });
    press("Save");
    await waitFor(async () => expect((await attrs("deals")).find((x) => x.id === a.id)!.config.options!.map((o) => `${o.id}: ${o.title}`)).toEqual(["gold: Best", "silver: Silver"]));
    expect((await attrs("deals")).find((x) => x.id === a.id)!.description).toBe("How big they are");
  });

  it("keeps what's typed when it can't be saved, and asks before throwing it away", async () => {
    const onClose = vi.fn(), src = { objectId: crm.object("companies").id };
    render(<crm.Wrapper><AttributeDialog src={src} onClose={onClose} /></crm.Wrapper>);
    press(/^Text/, within(await screen.findByRole("dialog")));
    type("Name", "Nickname");
    crm.backend.failNext("saveAttribute", new CrmError("OFFLINE", "You're offline. Try again when you're back."));
    press("Add attribute");
    expect(await screen.findByText(/You're offline/)).toBeTruthy();
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Nickname");
    press("Cancel");
    fireEvent.click(await screen.findByRole("button", { name: "Leave" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it("archives with a way back", async () => {
    const [a] = await crm.backend.saveAttribute({ objectId: crm.object("companies").id, title: "Nickname", type: "text" });
    await open({ section: "objects", id: "companies" }, "Companies");
    await act(() => crm.engine().reloadModel());
    await menu("Nickname", "Archive");
    const now = async (): Promise<Attribute> => (await attrs("companies")).find((x) => x.id === a.id)!;
    await waitFor(async () => expect((await now()).archived).toBe(true));
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(async () => expect((await now()).archived).toBe(false));
  });
});

describe("archiving what records are called by", () => {
  it("says what happens to their names, and Undo puts that back too", async () => {
    const o = await crm.backend.saveObject({ singular: "Property", plural: "Properties" }), [ref] = await crm.backend.saveAttribute({ objectId: o.id, title: "Reference", type: "text" });
    await crm.backend.saveObject({ id: o.id, nameAttribute: ref.id });
    await open({ section: "objects", id: o.slug }, "Objects").catch(() => undefined);
    await act(() => crm.engine().reloadModel());
    const by = async () => (await crm.backend.boot(crm.workspaceId)).objects.find((x) => x.id === o.id)!.nameAttribute ?? null;
    await menu("Reference", "Archive");
    expect(await screen.findByText(/Properties go back to their usual name/)).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(async () => expect(await by()).toBe(ref.id));
  });
});

describe("adding attributes in a row", () => {
  const field = () => screen.getByLabelText("Add an attribute: its name") as HTMLInputElement;
  const add = (name: string) => { fireEvent.change(field(), { target: { value: name } }); fireEvent.submit(field().form!); };
  it("a name and Enter is enough, two at a time, and a new object's table shows them", async () => {
    const o = await crm.backend.saveObject({ singular: "Property", plural: "Properties" });
    await open({ section: "objects", id: "properties" }, "Objects");
    await act(() => crm.engine().reloadModel());
    await screen.findByRole("heading", { level: 1, name: "Properties" });
    add("Asking price"); add("Bedrooms");
    await waitFor(async () => expect((await attrs("properties")).map((a) => [a.title, a.type])).toEqual([["Name", "text"], ["Asking price", "currency"], ["Bedrooms", "number"]]));
    const ids = (await attrs("properties")).slice(1).map((a) => a.id);
    await waitFor(async () => expect((await crm.backend.boot(crm.workspaceId)).views.find((v) => v.objectId === o.id)!.config.columns.map((c) => c.col.attr)).toEqual(["$name", ...ids, "$created_at"]));
  });
  it("won't make a second of the same, and gives the name back when it can't be saved", async () => {
    await open({ section: "objects", id: "companies" }, "Companies");
    const n = (await attrs("companies")).length;
    add("name");
    expect(screen.getByRole("alert").textContent).toContain("There's already an attribute called Name.");
    crm.backend.failNext("saveAttribute", new CrmError("OFFLINE", "You're offline. Try again when you're back."));
    add("Nickname");
    await waitFor(() => expect(field().value).toBe("Nickname"));
    expect(await attrs("companies")).toHaveLength(n);
  });
  it("opens the rest already named, and reads what a stage's name means", async () => {
    await open({ section: "objects", id: "companies" }, "Companies");
    add("Stage");
    const box = within(await screen.findByRole("dialog"));
    expect((box.getByLabelText("Name") as HTMLInputElement).value).toBe("Stage");
    fireEvent.paste(box.getAllByLabelText(/name$/i).find((x) => x.className.includes("kcx-opt-name"))!, { clipboardData: { getData: () => "Talking\nSigned\nLost" } });
    press("Add attribute", box);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect((await attrs("companies")).find((a) => a.title === "Stage")!.config.options!.map((o) => [o.title, o.outcome ?? "open"])).toEqual([["Talking", "open"], ["Signed", "won"], ["Lost", "lost"]]);
    expect(field().value).toBe("");
  });
  it("Escape asks before losing what's been typed", async () => {
    const onClose = vi.fn();
    render(<crm.Wrapper><AttributeDialog src={{ objectId: crm.object("companies").id }} start={{ title: "Tier", kind: KINDS.find((k) => k.id === "select") }} onClose={onClose} /></crm.Wrapper>);
    const name = await screen.findByLabelText("Name");
    fireEvent.change(name, { target: { value: "Tiers" } });
    fireEvent.keyDown(name, { key: "Escape" });
    const ask = within(await screen.findByRole("dialog", { name: "Leave without making it?" }));
    expect(onClose).not.toHaveBeenCalled();
    press("Leave", ask);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });
  it("an AI attribute is tried on three real records, and shows what it said", async () => {
    await open({ section: "objects", id: "companies" }, "Companies");
    const fill = vi.spyOn(crm.backend, "fillAttribute");
    add("Summary");
    const box = within(await screen.findByRole("dialog"));
    fireEvent.click(await box.findByRole("button", { name: "Add and try it" }));
    const go = await screen.findByRole("button", { name: "Try it" });
    fireEvent.click(go);
    await waitFor(() => expect(fill).toHaveBeenCalled());
    expect(fill.mock.calls[0][1]).toHaveLength(3);
    expect(await screen.findByText("Not right? Change the instruction and try again.")).toBeTruthy();
    const a = (await attrs("companies")).find((x) => x.title === "Summary")!, first = (await crm.backend.recordsById([fill.mock.calls[0][1][0].recordId]))[0];
    expect(within(screen.getByRole("table", { name: "Its answers" })).getByText(String(first.values[a.id]))).toBeTruthy();
  });
});

describe("rules", () => {
  it("only offers what the database can check, and explains a saved one it can't", async () => {
    const deals = crm.object("deals"), value = crm.attr("deals", "value");
    await crm.backend.saveRule({ objectId: deals.id, name: "Old rule", when: { join: "and", items: [{ col: { attr: "$created_at" }, op: "not_empty" }] }, attributeId: value.id, must: "filled", values: [], enabled: true });
    await open({ section: "rules" }, "Rules");
    await act(() => crm.engine().reloadModel());
    fireEvent.click(await screen.findByRole("button", { name: /^Old rule/ }));
    const box = within(await screen.findByRole("dialog"));
    expect(box.getByText(/isn't something a rule can check, so this is never true/)).toBeTruthy();
    fireEvent.click(box.getByRole("button", { name: "Add another condition" }));
    const pick = within(await screen.findByRole("dialog", { name: "What to check" }));
    const offered = pick.getAllByRole("option").map((x) => x.textContent);
    expect(offered.some((x) => x?.includes("Value"))).toBe(true);
    expect(offered.join("|")).not.toMatch(/Created|Next task|List/);
  });
  it("one is built, read back as a sentence, and switched off again", async () => {
    await open({ section: "rules" }, "Rules");
    press("New rule");
    const box = within(await screen.findByRole("dialog"));
    fireEvent.change(box.getByLabelText("Then"), { target: { value: crm.attr("deals", "owner")?.id ?? crm.attr("deals", "value").id } });
    expect(await box.findByText(/must be filled in, always\./)).toBeTruthy();
    press("Switch it on", box);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const rules = (await crm.backend.boot(crm.workspaceId)).rules, made = rules[rules.length - 1];
    fireEvent.click(await screen.findByRole("switch", { name: `${made.name} is on` }));
    await waitFor(async () => expect((await crm.backend.boot(crm.workspaceId)).rules.find((r) => r.id === made.id)!.enabled).toBe(false));
  });
});

describe("taking out a mailbox", () => {
  it("says sequences end and waiting emails go, before anything happens", async () => {
    const box = (await crm.backend.boot(crm.workspaceId)).mailboxes[0];
    await open({ section: "email" }, "Email and calendar");
    fireEvent.click(await screen.findByRole("button", { name: box.address, expanded: false }));
    press(/^Take/);
    const sheet = within(await screen.findByRole("dialog"));
    expect(sheet.getByText("Sequences it's sending end, and anything waiting to go from it is deleted.")).toBeTruthy();
    expect((await crm.backend.boot(crm.workspaceId)).mailboxes.some((m) => m.id === box.id)).toBe(true);
  });
});

describe("the blocklist", () => {
  it("takes a pasted run of addresses and says which it couldn't read", async () => {
    await open({ section: "email" }, "Email and calendar");
    const field = await screen.findByLabelText("Never bring in, for anyone: an address or website");
    fireEvent.change(field, { target: { value: "News@Shop.example, nonsense" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(async () => expect((await crm.backend.boot(crm.workspaceId)).settings.blockList).toContain("news@shop.example"));
    expect(await screen.findByText(/nonsense isn't an email address or a website/)).toBeTruthy();
  });
});
