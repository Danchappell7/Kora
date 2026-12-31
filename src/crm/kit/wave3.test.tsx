import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useRef, useState } from "react";
import { sinceAttr, type Attribute, type ColumnRef, type CrmRecord, type FilterGroup, type Value } from "../../../supabase/functions/_shared/crm/types";
import { normalizeValue } from "../../../supabase/functions/_shared/crm/values";
import { makeTestCrm, type TestCrm } from "../data/testkit";

const shell = vi.hoisted(() => ({ now: null as null | { compose: ReturnType<typeof vi.fn>; createRecord: ReturnType<typeof vi.fn> } }));
vi.mock("./overlay", () => ({ useOverlaysMaybe: () => shell.now }));
import { ColumnPicker, FilterEditor, MemberPicker, RecordAvatar, RecordPicker, RelTime, TokenField, ValueEditor, ValueField, ValueView, nameAttrOf, selectWords } from "./index";

import { valuesFromText } from "./RecordPicker";

beforeEach(() => { shell.now = { compose: vi.fn(), createRecord: vi.fn() }; });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
const key = (el: Element, k: string, more: object = {}) => fireEvent.keyDown(el, { key: k, ...more });
const type = (el: Element, value: string) => fireEvent.change(el, { target: { value } });
const lonely = async (t: TestCrm) => {
  const email = t.attr("people", "email_addresses"), record = (await t.backend.records(t.object("people").id)).find((r) => (r.values[email.id] as string[] | undefined)?.length === 1)!;
  return { email, record, to: (record.values[email.id] as string[])[0] };
};

describe("how long ago", () => {
  it("goes by the time it is now, not the last minute's tick: an email that has just gone isn't “in 1 minute”", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const t = makeTestCrm(), at = Date.now(), { rerender } = render(<RelTime iso={new Date(at - 7_200_000).toISOString()} />, { wrapper: t.Wrapper });
      expect(screen.getByText("2 hours ago")).toBeInTheDocument();
      vi.setSystemTime(at + 90_000); rerender(<RelTime iso={new Date(at + 88_000).toISOString()} />);
      expect(screen.getByText("just now")).toBeInTheDocument();
    } finally { vi.useRealTimers(); }
  });
});

describe("a place", () => {
  const show = (value: object, compact?: boolean) => {
    const t = makeTestCrm(), at = t.attr("companies", "primary_location");
    const record = { id: "r1", objectId: t.object("companies").id, name: "Acme", values: { [at.id]: value } } as unknown as CrmRecord;
    render(<ValueView col={{ attr: at.id }} row={{ record, entry: null }} compact={compact} />, { wrapper: t.Wrapper });
    return screen.queryByRole("link", { name: "Open in Maps" })?.getAttribute("href") ?? null;
  };
  const acme = { line1: "1 High Street", city: "York", postcode: "YO1 1AA", country: "GB" };
  it("opens in Maps: Apple's on an iPhone, Google's elsewhere", () => {
    expect(show(acme)).toBe("https://www.google.com/maps/search/?api=1&query=1%20High%20Street%2C%20York%2C%20YO1%201AA%2C%20United%20Kingdom");
    expect(screen.getByText(/1 High Street, York/)).toBeInTheDocument();
    cleanup();
    const phone = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)");
    expect(show(acme)).toBe("https://maps.apple.com/?q=1%20High%20Street%2C%20York%2C%20YO1%201AA%2C%20United%20Kingdom");
    phone.mockRestore();
  });
  it("has no way there in a table's cell, or when it's only a country", () => {
    expect(show(acme, true)).toBeNull();
    cleanup();
    expect(show({ country: "GB" })).toBeNull();
    expect(screen.getByText("United Kingdom")).toBeInTheDocument();
  });
});

describe("an email address", () => {
  const show = async (t: TestCrm, cell?: "resting" | "chosen") => {
    const { email, record, to } = await lonely(t);
    const v = <ValueView col={{ attr: email.id }} row={{ record, entry: null }} />;
    render(cell ? <div data-r="0" data-c="1" {...(cell === "chosen" ? { "data-active": "" } : {})}>{v}</div> : v, { wrapper: t.Wrapper });
    return { a: screen.getByRole("link", { name: to }), to, record };
  };
  it("opens the composer to them, filed on their record", async () => {
    const { a, to, record } = await show(makeTestCrm());
    expect(fireEvent.click(a)).toBe(false);
    expect(shell.now!.compose).toHaveBeenCalledWith({ to: [to], recordIds: [record.id] });
  });
  it("leaves ⌘-click, and anyone with no mailbox here, to the computer's own mail app", async () => {
    const t = makeTestCrm(), { a, to } = await show(t);
    expect(a.getAttribute("href")).toBe(`mailto:${to}`);
    fireEvent.click(a, { metaKey: true });
    expect(shell.now!.compose).not.toHaveBeenCalled();
    cleanup();
    const u = makeTestCrm({ data: "empty" }), email = u.attr("people", "email_addresses");
    const record = { id: "r1", objectId: u.object("people").id, name: "Ana", values: { [email.id]: ["ana@a.co"] } } as unknown as CrmRecord;
    render(<ValueView col={{ attr: email.id }} row={{ record, entry: null }} />, { wrapper: u.Wrapper });
    expect(u.engine().crm().mailboxes).toEqual([]);
    fireEvent.click(screen.getByRole("link", { name: "ana@a.co" }));
    expect(shell.now!.compose).not.toHaveBeenCalled();
  });
  it("only chooses the cell on the first press in a table", async () => {
    const { a } = await show(makeTestCrm(), "resting");
    fireEvent.pointerDown(a); fireEvent.click(a);
    expect(shell.now!.compose).not.toHaveBeenCalled();
    cleanup();
    const b = await show(makeTestCrm(), "chosen");
    fireEvent.pointerDown(b.a); fireEvent.click(b.a);
    expect(shell.now!.compose).toHaveBeenCalledTimes(1);
  });
});

function Edit({ attr, value, onCommit }: { attr: Attribute; value: Value | null; onCommit(v: Value | null, m?: string): void }) {
  const ref = useRef<HTMLDivElement>(null);
  return <div ref={ref}><ValueEditor attr={attr} value={value} autoFocus anchorRef={ref} onCommit={onCommit} onCancel={() => {}} /></div>;
}
describe("several addresses", () => {
  const start = (value: string[] | null) => { const t = makeTestCrm(), onCommit = vi.fn(); render(<Edit attr={t.attr("people", "email_addresses")} value={value} onCommit={onCommit} />, { wrapper: t.Wrapper }); return { onCommit, f: screen.getByRole("textbox", { name: "Add an email address" }) }; };
  it("⌘↑ makes one the main one, says so and keeps hold of it", async () => {
    const { onCommit, f } = start(["a@x.co", "b@x.co", "c@x.co"]);
    const third = screen.getByRole("button", { name: "Edit c@x.co" });
    third.focus(); key(third, "ArrowUp", { metaKey: true });
    expect(screen.getAllByRole("button", { name: /^Edit / }).map((b) => b.textContent)).toEqual(["c@x.co", "a@x.co", "b@x.co"]);
    expect(screen.getByText("c@x.co is now the main one")).toBeTruthy();
    await waitFor(() => expect(document.activeElement?.textContent).toBe("c@x.co"));
    // the first is there already
    key(document.activeElement!, "ArrowUp", { metaKey: true });
    key(f, "Enter");
    expect(onCommit).toHaveBeenCalledWith(["c@x.co", "a@x.co", "b@x.co"], "down");
  });
  it("does the same from its button", () => {
    const { onCommit, f } = start(["a@x.co", "b@x.co"]);
    fireEvent.click(screen.getByRole("button", { name: "Make b@x.co the main one" }));
    key(f, "Enter");
    expect(onCommit).toHaveBeenCalledWith(["b@x.co", "a@x.co"], "down");
  });
  it("takes one Enter for the first address, and two once there are some", () => {
    const a = start(null);
    type(a.f, "new@x.co"); key(a.f, "Enter");
    expect(a.onCommit).toHaveBeenCalledWith(["new@x.co"], "down");
    cleanup();
    const b = start(["a@x.co"]);
    type(b.f, "new@x.co"); key(b.f, "Enter");
    expect(b.onCommit).not.toHaveBeenCalled();
    key(b.f, "Enter");
    expect(b.onCommit).toHaveBeenCalledWith(["a@x.co", "new@x.co"], "down");
  });
  it("leaves words it can't read as they were typed", () => {
    const { f, onCommit } = start(["a@x.co"]);
    type(f, "not an address"); key(f, "Enter");
    expect((f as HTMLInputElement).value).toBe("not an address");
    expect(screen.getByRole("alert").textContent).toContain("“not an address”");
    type(f, "b@x.co and nope"); key(f, "Enter");
    expect(screen.getByRole("button", { name: "Edit b@x.co" })).toBeTruthy();
    expect((f as HTMLInputElement).value).toContain("nope");
    expect(onCommit).not.toHaveBeenCalled();
  });
});

describe("a view's own style", () => {
  it("shows an amount in short and a day in numbers, only where the view asks", async () => {
    const t = makeTestCrm(), value = t.attr("deals", "value"), deals = await t.backend.records(t.object("deals").id), record = deals.find((d) => typeof d.values[value.id] === "number" && (d.values[value.id] as number) >= 10_000)!;
    const made: CrmRecord = { ...record, values: { ...record.values, [value.id]: 12_500 }, createdAt: "2026-04-03T09:00:00.000Z" };
    const { rerender, container } = render(<ValueView col={{ attr: value.id }} row={{ record: made, entry: null }} />, { wrapper: t.Wrapper });
    expect(container.textContent).toBe("£12,500");
    rerender(<ValueView col={{ attr: value.id }} row={{ record: made, entry: null }} format={{ compact: true }} />);
    expect(container.textContent).toBe("£12.5K");
    rerender(<ValueView col={{ attr: "$created_at" }} row={{ record: made, entry: null }} format={{ date: "iso" }} />);
    expect(container.textContent).toMatch(/^2026-04-03/);
  });
});

describe("time in a stage", () => {
  const stage = (t: TestCrm) => t.attr("deals", "stage");
  function Picker({ src, since, shown, onPick, onCreate }: { src: string; since?: boolean; shown?: ColumnRef[]; onPick?(c: ColumnRef): void; onCreate?(t?: string): void }) {
    const ref = useRef<HTMLButtonElement>(null);
    return <><button ref={ref}>x</button><ColumnPicker open anchorRef={ref} onClose={() => {}} src={{ objectId: src }} since={since} shown={shown} onPick={onPick ?? (() => {})} onCreate={onCreate} /></>;
  }
  it("is offered as a column after its stage, and reads in days", async () => {
    const t = makeTestCrm(), pick = vi.fn();
    render(<Picker src={t.object("deals").id} onPick={pick} />, { wrapper: t.Wrapper });
    fireEvent.click(await screen.findByRole("option", { name: "Time in stage" }));
    expect(pick).toHaveBeenCalledWith({ attr: sinceAttr(stage(t).id) });
    cleanup();
    const record = (await t.backend.records(t.object("deals").id)).find((d) => d.values[stage(t).id])!;
    const { container } = render(<ValueView col={{ attr: sinceAttr(stage(t).id) }} row={{ record, entry: null }} />, { wrapper: t.Wrapper });
    await waitFor(() => expect(container.textContent).toMatch(/^[\d,.]+ days?$/));
    cleanup();
    render(<Picker src={t.object("deals").id} since={false} />, { wrapper: t.Wrapper });
    expect(await screen.findByRole("option", { name: "Stage" })).toBeTruthy();
    expect(screen.queryByRole("option", { name: "Time in stage" })).toBeNull();
  });
  it("is left out of a filter unless the place can work it out", async () => {
    const t = makeTestCrm(), src = { objectId: t.object("deals").id }, change = vi.fn();
    for (const since of [undefined, true]) {
      render(<FilterEditor src={src} value={null} onChange={change} since={since} />, { wrapper: t.Wrapper });
      fireEvent.click(screen.getByRole("button", { name: "Add condition" }));
      await screen.findByRole("option", { name: "Stage" });
      expect(screen.queryAllByRole("option", { name: "Time in stage" })).toHaveLength(since ? 1 : 0);
      if (since) { fireEvent.click(screen.getByRole("option", { name: "Time in stage" })); expect(change).toHaveBeenLastCalledWith({ join: "and", items: [{ col: { attr: sinceAttr(stage(t).id) }, op: "gte" }] }); }
      cleanup();
    }
  });
  it("ticks what's on screen already, and makes a new attribute from what was typed", async () => {
    const t = makeTestCrm(), make = vi.fn();
    render(<Picker src={t.object("deals").id} shown={[{ attr: stage(t).id }]} onCreate={make} />, { wrapper: t.Wrapper });
    expect((await screen.findByRole("option", { name: /^Stage/ })).textContent).toContain("showing");
    type(screen.getByRole("combobox"), "Budget holder");
    fireEvent.click(screen.getByRole("option", { name: "New attribute “Budget holder”" }));
    expect(make).toHaveBeenCalledWith("Budget holder");
  });
});

describe("who's asking", () => {
  it("a filter says who “Current user” will be where it isn't whoever is looking", async () => {
    const t = makeTestCrm(), owner = t.attr("deals", "owner");
    const start: FilterGroup = { join: "and", items: [{ col: { attr: owner.id }, op: "any_of", value: [] }] };
    render(<FilterEditor src={{ objectId: t.object("deals").id }} value={start} onChange={() => {}} me="whoever publishes this workflow" />, { wrapper: t.Wrapper });
    const row = document.querySelector(".kck-cond") as HTMLElement;
    fireEvent.click(within(row).getAllByRole("button").find((b) => /choose/i.test(b.textContent ?? ""))!);
    expect((await screen.findByRole("option", { name: /Current user/ })).textContent).toContain("whoever publishes this workflow");
  });
});

describe("making a record from a picker", () => {
  /** the shell's form: a dialog that hands back what it made, or nothing */
  function World({ t, multi }: { t: TestCrm; multi?: boolean }) {
    const [ids, set] = useState<string[]>([]), [open, setOpen] = useState(true), [form, setForm] = useState<null | { values: Record<string, unknown>; onCreated?(r: unknown): void }>(null);
    const ref = useRef<HTMLButtonElement>(null);
    shell.now!.createRecord.mockImplementation((q) => setForm(q));
    return (
      <>
        <button ref={ref}>anchor</button><output>{ids.join()}</output>
        <RecordPicker open={open} anchorRef={ref} onClose={() => setOpen(false)} objectIds={[t.object("deals").id]} multi={multi} value={ids} onChange={set} allowCreate />
        {form && <div role="dialog" aria-modal="true" aria-label="New deal"><i>{Object.values(form.values).join()}</i><button onClick={() => { form.onCreated?.({ id: "made-1" }); setForm(null); }}>Save</button><button onClick={() => setForm(null)}>Cancel</button></div>}
      </>
    );
  }
  /** a deal with something else that has to be filled in */
  const strict = () => { const t = makeTestCrm(), a = t.attr("deals", "value"); a.required = true; a.defaultValue = null; return t; };
  const begin = async (t: TestCrm, multi?: boolean) => {
    render(<World t={t} multi={multi} />, { wrapper: t.Wrapper });
    type(await screen.findByRole("combobox"), "Zebra refit");
    const make = await screen.findByRole("option", { name: /Create deal “Zebra refit”/ });
    expect(make.textContent).toContain("asks for Value");
    await waitFor(() => expect(make.getAttribute("aria-disabled")).not.toBe("true"));
    fireEvent.click(make);
    const form = await screen.findByRole("dialog", { name: "New deal" });
    expect(form.textContent).toContain("Zebra refit");
    expect(screen.queryByRole("combobox")).toBeNull();
    await new Promise((r) => setTimeout(r, 450));
  };
  const out = () => document.querySelector("output")!.textContent;
  it("opens the whole form over it when more is needed, and picks what was made there", async () => {
    await begin(strict());
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(out()).toBe("made-1"));
  });
  it("opens the form when the words can't be what the record is named by", () => {
    const t = makeTestCrm();
    render(<i />, { wrapper: t.Wrapper });
    const people = t.object("people"), crm = t.engine().crm(), was = people.nameAttribute;
    people.nameAttribute = t.attr("people", "email_addresses").id;
    try {
      expect(valuesFromText(crm, people.id, "Jane Doe").missing).toContain(t.attr("people", "email_addresses").title);
      expect(valuesFromText(crm, people.id, "jane@acme.example").missing).not.toContain(t.attr("people", "email_addresses").title);
    } finally { people.nameAttribute = was; }
  });
  it("comes back as it was when the form is put away", async () => {
    await begin(strict(), true);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    const again = await screen.findByRole("combobox");
    expect((again as HTMLInputElement).value).toBe("Zebra refit");
    expect(out()).toBe("");
  });
});

describe("a name a slip away, in a picker", () => {
  const begin = async (allowCreate: boolean) => {
    const t = makeTestCrm(), name = t.attr("companies", "name").id, [a] = await t.backend.records(t.object("companies").id);
    t.backend.space.records.set(a.id, { ...a, name: "Castleford Foods", values: { ...a.values, [name]: "Castleford Foods" } });
    function World() {
      const [ids, set] = useState<string[]>([]), [open, setOpen] = useState(true), ref = useRef<HTMLButtonElement>(null);
      return <><button ref={ref}>anchor</button><output>{ids.join()}</output><RecordPicker open={open} anchorRef={ref} onClose={() => setOpen(false)} objectIds={[t.object("companies").id]} value={ids} onChange={set} allowCreate={allowCreate} /></>;
    }
    render(<World />, { wrapper: t.Wrapper });
    return { id: a.id, box: await screen.findByRole("combobox"), out: () => document.querySelector("output")!.textContent };
  };
  const lines = () => [...document.querySelectorAll(".kck-group, [role=option]")].map((x) => x.textContent ?? "");
  it("comes last, under its own heading: what's there and Create stay where they were", async () => {
    const { id, box, out } = await begin(true);
    type(box, "castelford");
    await screen.findByText("Similar names");
    const seen = lines();
    expect(seen[0]).toContain("Create company “castelford”");
    expect(seen[1]).toBe("Similar names");
    expect(seen[2]).toContain("Castleford Foods");
    expect(document.getElementById(box.getAttribute("aria-activedescendant")!)!.textContent).toContain("Create company");
    fireEvent.click(screen.getByRole("option", { name: /Castleford Foods/ }));
    await waitFor(() => expect(out()).toBe(id));
  });
  it("is never what an Enter pressed before the answer takes, nor Tab on the way past", async () => {
    const { id, box, out } = await begin(false);
    type(box, "castelford"); key(box, "Enter");
    await screen.findByText("Similar names");
    expect(screen.queryByText(/^No companies match/)).toBeNull();
    expect(out()).toBe("");
    key(box, "Enter");                                   // seen now, and it's the first line
    await waitFor(() => expect(out()).toBe(id));
    cleanup();
    const again = await begin(false);
    type(again.box, "castelford");
    await screen.findByText("Similar names");
    key(again.box, "Tab");
    await waitFor(() => expect(screen.queryByRole("combobox")).toBeNull());
    expect(again.out()).toBe("");
  });
  it("tells deals of one name apart by their stage and what they're worth", async () => {
    const t = makeTestCrm(), ref = { current: document.body.appendChild(document.createElement("button")) }, stage = t.attr("deals", "stage"), [a] = await t.backend.records(t.object("deals").id);
    t.backend.space.records.set(a.id, { ...a, name: "Zebra refit", values: { ...a.values, [t.attr("deals", "name").id]: "Zebra refit", [stage.id]: stage.config.options![0].id, [t.attr("deals", "value").id]: 12000 } });
    render(<RecordPicker open anchorRef={ref} onClose={() => {}} objectIds={[t.object("deals").id]} value={[]} onChange={() => {}} />, { wrapper: t.Wrapper });
    type(await screen.findByRole("combobox"), "zebra refit");
    expect((await screen.findByRole("option", { name: /Zebra refit/ })).textContent).toContain(`${stage.config.options![0].title} · £12,000`);
    ref.current.remove();
  });
});

describe("what stands for a record", () => {
  it("uses the picture its kind chose, over https only", () => {
    const t = makeTestCrm(), deals = t.object("deals"), link = { ...t.attr("people", "linkedin") };
    deals.pictureAttribute = link.id;
    const of = (url: string) => ({ id: "d", objectId: deals.id, name: "Refit", logoUrl: null, values: { [link.id]: url } });
    const { container, rerender } = render(<RecordAvatar record={of("https://img.example/a.png")} />, { wrapper: t.Wrapper });
    expect(container.querySelector("img")?.getAttribute("src")).toBe("https://img.example/a.png");
    rerender(<RecordAvatar record={of("http://img.example/a.png")} />);
    expect(container.querySelector("img")).toBeNull();
    rerender(<RecordAvatar record={of("javascript:alert(1)")} />);
    expect(container.querySelector("img")).toBeNull();
  });
  it("shows a company the logo of its website, asked for through Kanbo, once it's here", () => {
    const t = makeTestCrm(), companies = t.object("companies"), domains = t.attr("companies", "domains");
    const of = (name: string, sites: string[], logoUrl: string | null = null) => ({ id: name, objectId: companies.id, name, logoUrl, values: { [domains.id]: sites } });
    const { container, rerender } = render(<RecordAvatar record={of("Acme", ["acme.com"])} />, { wrapper: t.Wrapper });
    const mark = () => container.querySelector<HTMLElement>(".kck-av")!, img = () => container.querySelector("img");
    expect(img()?.getAttribute("src")).toBe("/api/logo?domain=acme.com");
    expect([mark().dataset.here, mark().textContent]).toEqual([undefined, "A"]);
    fireEvent.load(img()!);
    expect([mark().dataset.here, mark().style.color]).toEqual(["true", "transparent"]);
    // seen once, it's there from the start the next time
    rerender(<RecordAvatar record={of("Other", ["other.com"])} />);
    expect(mark().dataset.here).toBeUndefined();
    rerender(<RecordAvatar record={of("Acme", ["acme.com"])} />);
    expect(mark().dataset.here).toBe("true");
    // its first two websites' first, then the one a look-up found, then the letter
    rerender(<RecordAvatar record={of("Bolt", ["bolt.com", "bolt.co.uk", "bolt.fr"], "https://bolt.com/touch.png")} />);
    const tried = [];
    while (img()) { tried.push(img()!.getAttribute("src")); fireEvent.error(img()!); }
    expect(tried).toEqual(["/api/logo?domain=bolt.com", "/api/logo?domain=bolt.co.uk", "https://bolt.com/touch.png"]);
    expect(mark().textContent).toBe("B");
  });
  it("gives a logo drawn in white a dark tile, and takes a blank one for none", () => {
    const t = makeTestCrm(), companies = t.object("companies"), domains = t.attr("companies", "domains");
    /** 24 by 24: so many dots of one colour, then of another, and nothing in the rest */
    let dots: [number, [number, number, number]][] = [];
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() => ({
      drawImage() {}, getImageData: () => { const data = new Uint8ClampedArray(24 * 24 * 4); let i = 0; for (const [n, rgb] of dots) for (let k = 0; k < n; k++, i += 4) data.set([...rgb, 255], i); return { data }; },
    })) as never);
    const white: [number, number, number] = [255, 255, 255], ink: [number, number, number] = [20, 20, 30];
    const { container, rerender } = render(<i />, { wrapper: t.Wrapper });
    const seenOn = (site: string, ...given: typeof dots) => {
      dots = given;
      rerender(<RecordAvatar record={{ objectId: companies.id, name: "Acme", logoUrl: null, values: { [domains.id]: [site] } }} />);
      fireEvent.load(container.querySelector("img")!);
      const mark = container.querySelector<HTMLElement>(".kck-av")!;
      return mark.dataset.here ? mark.style.background : mark.textContent;
    };
    expect(seenOn("ink.com", [200, ink])).toBe("rgb(255, 255, 255)");
    expect(seenOn("white-with-ink.com", [300, white], [60, ink])).toBe("rgb(255, 255, 255)");
    expect(seenOn("white.com", [200, white])).toBe("rgb(28, 28, 40)");
    expect(seenOn("white-with-a-dot.com", [200, white], [5, ink])).toBe("rgb(28, 28, 40)");
    expect(seenOn("small-ink-on-its-own-white.com", [556, white], [20, ink])).toBe("rgb(255, 255, 255)");
    expect(seenOn("nothing.com")).toBe("A");
    expect(seenOn("all-white.com", [576, white])).toBe("A");
  });
  it("asks for no logo for a person, a company with no website, or a name no public website has", () => {
    const t = makeTestCrm(), companies = t.object("companies"), domains = t.attr("companies", "domains"), people = t.object("people");
    const { container, rerender } = render(<RecordAvatar record={{ objectId: companies.id, name: "Acme", logoUrl: null, values: {} }} />, { wrapper: t.Wrapper });
    expect(container.querySelector("img")).toBeNull();
    for (const site of ["acme.example", "intranet.local", "server.internal"]) {
      rerender(<RecordAvatar record={{ objectId: companies.id, name: "Acme", logoUrl: null, values: { [domains.id]: [site] } }} />);
      expect(container.querySelector("img")).toBeNull();
    }
    rerender(<RecordAvatar record={{ objectId: people.id, name: "Ann Lee", logoUrl: null, values: { [domains.id]: ["acme.com"] } }} />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toBe("AL");
  });
  it("names new ones by the attribute its kind is named by", () => {
    const t = makeTestCrm(), title = t.attr("people", "job_title");
    render(<i />, { wrapper: t.Wrapper });
    const crm = t.engine().crm(), people = t.object("people").id;
    expect(nameAttrOf(crm, people)?.type).toBe("name");
    t.object("people").nameAttribute = title.id;
    expect(nameAttrOf(crm, people)?.id).toBe(title.id);
    t.object("people").nameAttribute = "gone";
    expect(nameAttrOf(crm, people)?.type).toBe("name");
  });
});

describe("a form's field", () => {
  function Form({ t }: { t: TestCrm }) {
    const [v, set] = useState<Record<string, Value | null>>({}), owner = t.attr("deals", "owner"), title = t.attr("people", "job_title");
    return <form><ValueField layout="stack" attr={owner} value={v.o ?? null} onChange={(x) => set((c) => ({ ...c, o: x }))} /><ValueField layout="stack" attr={title} value={v.t ?? null} onChange={(x) => set((c) => ({ ...c, t: x }))} /></form>;
  }
  it("opens on the first letter typed, and Tab goes on to the next field", async () => {
    const t = makeTestCrm();
    render(<Form t={t} />, { wrapper: t.Wrapper });
    const closed = screen.getByRole("button", { name: /Owner/ }), me = t.engine().crm().me.name;
    closed.focus(); key(closed, me[0]);
    const s = await screen.findByRole("combobox") as HTMLInputElement;
    expect(s.value).toBe(me[0]);
    type(s, me); key(s, "Tab");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Job title" })));
    expect(closed.textContent).toContain(me);
    expect(screen.queryByRole("combobox")).toBeNull();
  });
  it("leaves shortcuts and the space bar alone", () => {
    const t = makeTestCrm();
    render(<Form t={t} />, { wrapper: t.Wrapper });
    const closed = screen.getByRole("button", { name: /Owner/ });
    key(closed, "k", { metaKey: true }); key(closed, " ");
    expect(screen.queryByRole("combobox")).toBeNull();
  });
  it("shows what's ticked behind the open picker before it's saved, and puts it back on Escape", async () => {
    const t = makeTestCrm(), attr = t.attr("companies", "categories"), save = vi.fn(), first = attr.config.options!.find((o) => !o.archived)!.title;
    render(<ValueField layout="side" attr={attr} value={null} onChange={save} />, { wrapper: t.Wrapper });
    fireEvent.click(screen.getByRole("button", { name: `Edit ${attr.title}: not set` }));
    fireEvent.click((await screen.findAllByRole("option")).find((o) => o.textContent!.startsWith(first))!);
    const cell = document.querySelector(".kck-field-value")!;
    expect(cell.textContent).toBe(first);
    expect(save).not.toHaveBeenCalled();
    key(screen.getByRole("combobox"), "Escape");
    await waitFor(() => expect(document.querySelector(".kck-field-value")!.textContent).toBe("Choose options"));
    expect(save).not.toHaveBeenCalled();
  });
});

/* ---------------- text with values in it ---------------- */
const TOKENS = [{ token: "first_name", label: "First name" }, { token: "company.name", label: "Company › Name" }];
describe("a value in a text", () => {
  function Field({ start }: { start: string }) { const [v, set] = useState(start); return <><TokenField label="Subject" value={v} onChange={set} tokens={TOKENS} /><output>{v}</output></>; }
  const out = () => document.querySelector("output")!.textContent;
  const at = (f: HTMLInputElement, a: number, b = a) => { f.focus(); f.setSelectionRange(a, b); fireEvent.select(f); };
  it("reads as its name, with the words used when it's empty", () => {
    render(<Field start="Hi {{first_name|there}} at {{company.name}}" />, { wrapper: makeTestCrm().Wrapper });
    expect([...document.querySelectorAll("mark b")].map((b) => b.textContent)).toEqual(["First name or there", "Company › Name"]);
  });
  it("asks what to say when it's empty on a press, and takes braces and bars out of it", async () => {
    render(<Field start="Hi {{first_name}}, hello" />, { wrapper: makeTestCrm().Wrapper });
    const f = screen.getByLabelText("Subject") as HTMLInputElement;
    fireEvent.mouseDown(f); at(f, 9); fireEvent.mouseUp(f); fireEvent.click(f);
    const words = await screen.findByLabelText("If there isn't one, say");
    type(words, "you | {there}"); key(words, "Enter");
    expect(out()).toBe("Hi {{first_name|you there}}, hello");
    await waitFor(() => expect(document.activeElement).toBe(f));
    expect(f.selectionStart).toBe("Hi {{first_name|you there}}".length);
    // from the keyboard, and back to nothing
    key(f, "ArrowDown", { altKey: true });
    const again = await screen.findByLabelText("If there isn't one, say");
    expect((again as HTMLInputElement).value).toBe("you there");
    type(again, ""); fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(out()).toBe("Hi {{first_name}}, hello");
  });
  it("is passed and removed as one letter", async () => {
    render(<Field start="Hi {{first_name}}!" />, { wrapper: makeTestCrm().Wrapper });
    const f = screen.getByLabelText("Subject") as HTMLInputElement;
    at(f, 3); key(f, "ArrowRight"); expect(f.selectionStart).toBe(17);
    key(f, "ArrowLeft"); expect(f.selectionStart).toBe(3);
    key(f, "ArrowRight", { shiftKey: true }); expect([f.selectionStart, f.selectionEnd]).toEqual([3, 17]);
    at(f, 17); key(f, "ArrowDown", { altKey: true });
    fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
    expect(out()).toBe("Hi !");
  });
});

describe("a formatted email", () => {
  const said = vi.fn();
  function Field({ text = "", html }: { text?: string; html?: string }) {
    const [w, set] = useState<{ text: string; html?: string }>({ text, html });
    return <><TokenField rich label="Message" placeholder="Write your message" value={w.text} html={w.html} onChange={(t, h) => { said(t, h); set({ text: t, html: h }); }} tokens={TOKENS} /><button onClick={() => set({ text: "Another\n\none", html: undefined })}>Swap</button></>;
  }
  beforeEach(() => said.mockClear());
  const box = () => screen.getByRole("textbox", { name: "Message" });
  const put = (n: Node, i: number, m = n, j = i) => { const r = document.createRange(); r.setStart(n, i); r.setEnd(m, j); const s = getSelection()!; s.removeAllRanges(); s.addRange(r); };
  const paste = (d: Record<string, string>) => fireEvent.paste(box(), { clipboardData: { getData: (k: string) => d[k] ?? "" } });
  it("opens plain words as paragraphs with their values as chips, and says nothing until they change", () => {
    render(<Field text={"Hi {{first_name|there}},\n\nLine one\nline two"} />, { wrapper: makeTestCrm().Wrapper });
    expect([...box().querySelectorAll("p")].map((p) => p.innerHTML.replace(/<span[^>]*>/g, "<span>"))).toEqual(["Hi <span>First name, or “there”</span>,", "Line one<br>line two"]);
    expect(said).not.toHaveBeenCalled();
    expect(box().getAttribute("aria-multiline")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Swap" }));
    expect(box().textContent).toBe("Anotherone");
  });
  it("cleans what's pasted, keeps its values, and sends the plain words beside it", () => {
    render(<Field text="Start" />, { wrapper: makeTestCrm().Wrapper });
    put(box().querySelector("p")!.firstChild!, 5);
    paste({ "text/html": `<p onclick="x()" style="color:red">Hello <b>{{first_name}}</b> <a href="javascript:x()">bad</a> <a href="https://a.co/p">good</a></p><script>x()</script><img src=x>`, "text/plain": "Hello" });
    const [text, html] = said.mock.lastCall as [string, string];
    expect(html).toContain(`<b>{{first_name}}</b>`); expect(html).toContain(`<a href="https://a.co/p">good</a>`);
    expect(html).not.toMatch(/script|onclick|style|img|javascript/);
    expect(text).toContain("Hello {{first_name}} bad good (https://a.co/p)");
    expect(box().querySelector("[data-token]")!.textContent).toBe("First name");
  });
  it("puts a value in from {, and a press on it sets the words for when it's empty", async () => {
    render(<Field text="Hi !" />, { wrapper: makeTestCrm().Wrapper });
    box().focus(); put(box().querySelector("p")!.firstChild!, 3); key(box(), "{");
    const s = await screen.findByRole("combobox");
    type(s, "first"); key(s, "Enter");
    await waitFor(() => expect(said).toHaveBeenLastCalledWith("Hi {{first_name}}!", "<p>Hi {{first_name}}!</p>"));
    fireEvent.click(box().querySelector("[data-token]")!);
    const words = await screen.findByLabelText("If there isn't one, say");
    type(words, "there"); key(words, "Enter");
    expect(said).toHaveBeenLastCalledWith("Hi {{first_name|there}}!", "<p>Hi {{first_name|there}}!</p>");
    await waitFor(() => expect(document.activeElement).toBe(box()));
    // Backspace right after it takes the whole of it
    const chip = box().querySelector("[data-token]")!, r = document.createRange(); r.setStartAfter(chip); r.collapse(true); getSelection()!.removeAllRanges(); getSelection()!.addRange(r);
    key(box(), "Backspace");
    expect(said).toHaveBeenLastCalledWith("Hi !", "<p>Hi !</p>");
  });
  it("puts a value where the cursor was, though the browser left its own marks in the words", async () => {
    render(<Field text="See us" />, { wrapper: makeTestCrm().Wrapper });
    const p = box().querySelector("p")!;
    // what Chrome leaves after a link is put in
    p.innerHTML = `See <a href="https://acme.com" style="background-color: transparent;">us</a><span style="background-color: transparent;"> thanks </span>`;
    fireEvent.input(box());
    const n = p.querySelector("span")!.firstChild!;
    box().focus(); put(n, 8); key(box(), "{");
    const s = await screen.findByRole("combobox");
    fireEvent.blur(box());
    expect(box().querySelector("[style]")).toBeNull();
    type(s, "first"); key(s, "Enter");
    await waitFor(() => expect(said).toHaveBeenLastCalledWith("See us (https://acme.com) thanks {{first_name}}", `<p>See <a href="https://acme.com">us</a> thanks {{first_name}}</p>`));
  });
  it("a line begun with Shift+Enter is a line in the email, plain or formatted (the box keeps it as a bare character, which an email shows as a space)", () => {
    render(<Field text="x" />, { wrapper: makeTestCrm().Wrapper });
    const write = (html: string) => { box().innerHTML = html; fireEvent.input(box()); return said.mock.lastCall as [string, string]; };
    expect(write("<p>Three things\nMonday at 9\n<b>Tuesday\nat 10</b></p>")).toEqual(["Three things\nMonday at 9\nTuesday\nat 10", "<p>Three things<br>Monday at 9<br><b>Tuesday<br>at 10</b></p>"]);
    expect(write("one\n<b>two</b>\nthree")[1]).toBe("one<br><b>two</b><br>three");
    // between two paragraphs it's only how the code is laid out
    expect(write("<p>a</p>\n<ul>\n<li>b</li>\n</ul>\n<p>c</p>")).toEqual(["a\n\n- b\n\nc", "<p>a</p><ul><li>b</li></ul><p>c</p>"]);
  });
  it("a line that Word broke in its own code isn't one, and one that a chat shows is", () => {
    const given = (html: string) => { const r = render(<Field />, { wrapper: makeTestCrm().Wrapper }); put(box().querySelector("p")!, 0); paste({ "text/html": html, "text/plain": "x" }); const out = said.mock.lastCall as [string, string]; r.unmount(); return out[0]; };
    expect(given("<body>\r\n\r\n<p class=MsoNormal>Dear Ada,</p>\r\n\r\n<p class=MsoNormal>A long sentence that Word breaks,\r\nand <b>nobody\r\nsees</b> it.</p>\r\n\r\n</body>")).toBe("Dear Ada,\n\nA long sentence that Word breaks, and nobody sees it.");
    expect(given(`<span style="white-space: pre-wrap;">Monday at 9\nTuesday at 10</span>`)).toBe("Monday at 9\nTuesday at 10");
  });
  it("starts on a paragraph, so the first line is one like the rest", () => {
    render(<Field />, { wrapper: makeTestCrm().Wrapper });
    expect(box().innerHTML).toBe("<p><br></p>");
    expect(box().className).toContain("kck-rich-empty");
    expect(said).not.toHaveBeenCalled();
  });
  it("⌘K links the chosen words, and won't take what isn't an address", async () => {
    render(<Field text="See our prices" />, { wrapper: makeTestCrm().Wrapper });
    const n = box().querySelector("p")!.firstChild!;
    box().focus(); put(n, 8, n, 14); key(box(), "k", { metaKey: true });
    const to = await screen.findByLabelText("Link to");
    type(to, "javascript:alert(1)"); key(to, "Enter");
    expect(screen.getByRole("alert").textContent).toBe("Type a web or email address, like acme.com.");
    type(to, "acme.com/prices"); key(to, "Enter");
    await waitFor(() => expect(said).toHaveBeenLastCalledWith("See our prices (https://acme.com/prices)", `<p>See our <a href="https://acme.com/prices">prices</a></p>`));
  });
  it("names its tools, moves between them with the arrows, and finds a gap to type over", () => {
    render(<Field text="Free on [a day]?" />, { wrapper: makeTestCrm().Wrapper });
    const bar = screen.getByRole("toolbar", { name: "Formatting" }), all = within(bar).getAllByRole("button");
    expect(all.map((b) => b.getAttribute("aria-label"))).toEqual(["Bold", "Italic", "Link", "Bulleted list", "Numbered list", "Insert a value into message"]);
    expect(all.filter((b) => b.tabIndex === 0)).toHaveLength(1);
    all[0].focus(); key(all[0], "ArrowRight"); expect(document.activeElement).toBe(all[1]);
    expect(selectWords(document, "[a day]")).toBe(true);
    expect(getSelection()!.toString()).toBe("[a day]");
  });
});

describe("a value put in a list line", () => {
  it("doesn't go in first, or Chrome leaves its name as plain words", async () => {
    const put: string[] = [], was = document.execCommand;
    document.execCommand = ((c: string, _ui: boolean, v?: string) => { if (c === "insertHTML") put.push(v!); return c === "insertHTML"; }) as typeof document.execCommand;
    try {
      for (const html of ["<ul><li>point</li></ul>", "<p>point</p>"]) {
        const t = makeTestCrm();
        render(<TokenField rich html={html} value="point" onChange={() => {}} tokens={[{ token: "first_name", label: "First name" }]} label="Message" />, { wrapper: t.Wrapper });
        const el = screen.getByRole("textbox", { name: "Message" }), r = document.createRange(), s = window.getSelection()!;
        r.selectNodeContents(el.querySelector("li,p")!.firstChild!); r.collapse(false); el.focus(); s.removeAllRanges(); s.addRange(r);
        fireEvent.keyDown(el, { key: "{" });
        fireEvent.click(await screen.findByRole("option", { name: /First name/ }));
        await waitFor(() => expect(put.length).toBe(1));
        expect(put.pop()!.startsWith("<span")).toBe(html.startsWith("<p>"));
        cleanup();
      }
    } finally { document.execCommand = was; }
  });
});
describe("choosing who else", () => {
  it("leaves out the person using it", () => {
    function Who() { const at = useRef<HTMLDivElement>(null); return <div ref={at}><MemberPicker others multi open anchorRef={at} onClose={() => {}} value={[]} onChange={() => {}} /></div>; }
    render(<Who />, { wrapper: makeTestCrm().Wrapper });
    const said = screen.getAllByRole("option").map((o) => o.textContent ?? "");
    expect(said.length).toBeGreaterThan(0);
    expect(said.some((x) => x.includes("(you)"))).toBe(false);
  });
});

describe("a date on a touch screen", () => {
  it("puts the focus on the day, not in a field, and still takes a typed date without the page's shortcuts hearing it", async () => {
    vi.spyOn(window, "matchMedia").mockImplementation((q) => ({ matches: q.includes("coarse"), media: q, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList);
    const t = makeTestCrm(), onCommit = vi.fn(), heard = vi.fn();
    window.addEventListener("keydown", heard);
    render(<Edit attr={t.attr("deals", "close_date") ?? t.attr("companies", "foundation_date")} value="2027-02-24" onCommit={onCommit} />, { wrapper: t.Wrapper });
    await waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toBe("Wednesday 24 February 2027"));
    key(document.activeElement!, "g");
    expect(document.activeElement?.getAttribute("type")).toBe("text");
    expect(heard).not.toHaveBeenCalled();
    window.removeEventListener("keydown", heard);
  });
});

describe("days that move with Easter", () => {
  it("are read as the next one to come, or the year asked for", () => {
    const a = { type: "date", config: {}, title: "Close" } as unknown as Attribute, ctx = { now: new Date("2026-12-26T12:00:00Z"), tz: "UTC" } as never;
    const read = (s: string) => { const r = normalizeValue(a, s, ctx); return r.ok ? r.value : null; };
    expect(["easter", "good friday", "Easter Monday", "easter 2026", "pancake day", "good friday 2030"].map(read)).toEqual(["2027-03-28", "2027-03-26", "2027-03-29", "2026-04-05", "2027-02-09", "2030-04-19"]);
  });
});
