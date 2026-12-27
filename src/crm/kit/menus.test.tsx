import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useRef, useState } from "react";
import type { MenuItem } from "../contracts";
import { lookup, renderTokens } from "../../../supabase/functions/_shared/crm/tokens";
import { makeTestCrm } from "../data/testkit";
import { isIconName } from "./glyphs";
import { StageAge } from "./ValueView";
import { AnyIcon, ColumnPicker, CrmPage, IconPicker, LevelPicker, MemberPicker, Menu, OptionPill, RecordAvatar, StrengthMeter, TokenField, tokensFor, useConfirm } from "./index";

afterEach(cleanup);
const key = (el: Element, k: string, more: object = {}) => fireEvent.keyDown(el, { key: k, ...more });
const activeText = () => { const m = document.activeElement!; return document.getElementById(m.getAttribute("aria-activedescendant") ?? "")?.textContent ?? ""; };

function Opened({ items, search }: { items: MenuItem[]; search?: boolean }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return <><button ref={ref} onClick={() => setOpen(true)}>Actions</button><Menu open={open} anchorRef={ref} onClose={() => setOpen(false)} items={items} label="Actions" search={search} /></>;
}
const start = (items: MenuItem[], search?: boolean) => {
  const t = makeTestCrm();
  render(<Opened items={items} search={search} />, { wrapper: t.Wrapper });
  const b = screen.getByRole("button", { name: "Actions" });
  b.focus(); fireEvent.click(b);
  return b;
};

describe("Menu", () => {
  it("moves by key past what's disabled, picks with Enter and gives focus back", async () => {
    const pick = vi.fn();
    const b = start([{ id: "a", label: "Open", onSelect: pick }, { id: "b", label: "Move", disabled: true }, { id: "c", label: "Delete", danger: true, onSelect: pick }]);
    const menu = await screen.findByRole("menu");
    await waitFor(() => expect(document.activeElement).toBe(menu));
    expect(activeText()).toBe("Open");
    key(menu, "ArrowDown"); expect(activeText()).toBe("Delete");
    key(menu, "ArrowDown"); expect(activeText()).toBe("Open");
    key(menu, "End"); key(menu, "Enter");
    expect(pick).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(document.activeElement).toBe(b);
  });
  it("jumps to what's typed", async () => {
    start([{ id: "a", label: "Archive" }, { id: "d", label: "Duplicate" }, { id: "e", label: "Delete" }]);
    const menu = await screen.findByRole("menu");
    key(menu, "d"); expect(activeText()).toBe("Duplicate");
    key(menu, "e"); expect(activeText()).toBe("Delete");
  });
  it("opens a submenu with right, leaves it with left, and Escape closes only the inner one", async () => {
    const won = vi.fn();
    start([{ id: "a", label: "Open" }, { id: "s", label: "Move to", sub: [{ id: "l", label: "Lead" }, { id: "w", label: "Won", onSelect: won }] }]);
    const menu = await screen.findByRole("menu");
    key(menu, "ArrowDown"); key(menu, "ArrowRight");
    const sub = await screen.findByRole("menu", { name: "Move to" });
    await waitFor(() => expect(document.activeElement).toBe(sub));
    key(sub, "ArrowLeft");
    await waitFor(() => expect(screen.queryByRole("menu", { name: "Move to" })).toBeNull());
    expect(document.activeElement).toBe(menu);
    key(menu, "ArrowRight");
    const again = await screen.findByRole("menu", { name: "Move to" });
    key(again, "Escape");
    await waitFor(() => expect(screen.queryByRole("menu", { name: "Move to" })).toBeNull());
    expect(screen.getByRole("menu", { name: "Actions" })).toBeTruthy();
    key(menu, "ArrowRight");
    const last = await screen.findByRole("menu", { name: "Move to" });
    key(last, "ArrowDown"); key(last, "Enter");
    expect(won).toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });
  it("opens on what's ticked, in a menu and in a submenu", async () => {
    start([{ id: "a", label: "Table" }, { id: "b", label: "Board", checked: true }, { id: "s", label: "Move to", sub: [{ id: "l", label: "Lead" }, { id: "w", label: "Won", checked: true }] }]);
    const menu = await screen.findByRole("menu");
    expect(activeText()).toBe("Board");
    key(menu, "ArrowDown"); key(menu, "ArrowRight");
    const sub = await screen.findByRole("menu", { name: "Move to" });
    await waitFor(() => expect(document.activeElement).toBe(sub));
    expect(activeText()).toBe("Won");
  });
  it("searches into submenus, and draws a long list a window at a time", async () => {
    const pick = vi.fn();
    start([{ id: "s", label: "Move to", sub: [{ id: "w", label: "Won", onSelect: pick }] }, ...Array.from({ length: 400 }, (_, i) => ({ id: `i${i}`, label: `Item ${i}` }))]);
    const f = await screen.findByRole("combobox");
    expect(document.querySelectorAll('[role="menuitem"]').length).toBeLessThan(60);
    fireEvent.change(f, { target: { value: "won" } });
    expect(activeText()).toContain("Won");
    key(f, "Enter"); expect(pick).toHaveBeenCalled();
  });
});

describe("Confirm", () => {
  function Ask({ say, typed }: { say: (b: boolean) => void; typed?: string }) {
    const confirm = useConfirm();
    return <button onClick={() => { void confirm({ title: "Delete 3 records?", body: "You can undo this for 30 days.", action: "Delete", danger: true, typed }).then(say); }}>Go</button>;
  }
  it("answers yes to the action and no to Escape", async () => {
    const t = makeTestCrm(), say = vi.fn();
    render(<Ask say={say} />, { wrapper: t.Wrapper });
    fireEvent.click(screen.getByText("Go"));
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    await waitFor(() => expect(say).toHaveBeenLastCalledWith(true));
    await waitFor(() => expect(screen.queryByText("Delete 3 records?")).toBeNull());
    fireEvent.click(screen.getByText("Go"));
    await screen.findByText("Delete 3 records?");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(say).toHaveBeenLastCalledWith(false));
  });
  it("waits for the word when one is asked for", async () => {
    const t = makeTestCrm(), say = vi.fn();
    render(<Ask say={say} typed="Deals" />, { wrapper: t.Wrapper });
    fireEvent.click(screen.getByText("Go"));
    const go = await screen.findByRole("button", { name: "Delete" });
    expect((go as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Deals" } });
    expect((go as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(go);
    await waitFor(() => expect(say).toHaveBeenCalledWith(true));
  });
});

describe("pickers", () => {
  it("ColumnPicker drills into a relationship", async () => {
    const t = makeTestCrm(), pick = vi.fn();
    function P() { const ref = useRef<HTMLButtonElement>(null); return <><button ref={ref}>x</button><ColumnPicker src={{ objectId: t.object("deals").id }} open anchorRef={ref} onPick={pick} onClose={() => {}} /></>; }
    render(<P />, { wrapper: t.Wrapper });
    fireEvent.click(await screen.findByLabelText("See what's inside Associated company"));
    fireEvent.click(await screen.findByRole("option", { name: /Categories/ }));
    expect(pick).toHaveBeenCalledWith({ attr: t.attr("companies", "categories").id, via: [t.attr("deals", "associated_company").id] });
  });
  it("right steps into a relationship from the end of what's typed, and left on an empty search comes back", async () => {
    const t = makeTestCrm();
    function P() { const ref = useRef<HTMLButtonElement>(null); return <><button ref={ref}>x</button><ColumnPicker src={{ objectId: t.object("deals").id }} open anchorRef={ref} onPick={() => {}} onClose={() => {}} /></>; }
    render(<P />, { wrapper: t.Wrapper });
    const f = await screen.findByRole("combobox") as HTMLInputElement;
    fireEvent.change(f, { target: { value: "associated comp" } });
    f.setSelectionRange(4, 4); key(f, "ArrowRight");
    expect(screen.queryByLabelText(/^Back from/)).toBeNull();          // in the middle of the words it only moves the cursor
    f.setSelectionRange(15, 15); key(f, "ArrowRight");
    expect(await screen.findByLabelText("Back from Associated company")).toBeTruthy();
    expect(screen.getByRole("option", { name: "Name" })).toBeTruthy();
    key(screen.getByRole("combobox"), "ArrowLeft");
    expect(await screen.findByRole("option", { name: /^Stage/ })).toBeTruthy();
  });
  it("IconPicker finds an icon by what it's for", async () => {
    const t = makeTestCrm(), pick = vi.fn();
    render(<IconPicker value="target" onChange={pick} />, { wrapper: t.Wrapper });
    fireEvent.click(screen.getByRole("button", { name: /Icon: target/ }));
    const f = await screen.findByLabelText("Search icons");
    fireEvent.change(f, { target: { value: "property" } }); key(f, "Enter");
    expect(pick).toHaveBeenCalledWith("home");
  });
  it("MemberPicker finds a teammate and LevelPicker changes access", async () => {
    const t = makeTestCrm(), pick = vi.fn(), level = vi.fn();
    function P() { const ref = useRef<HTMLButtonElement>(null); return <><button ref={ref}>x</button><MemberPicker open anchorRef={ref} value={[]} onChange={pick} onClose={() => {}} /></>; }
    const { unmount } = render(<P />, { wrapper: t.Wrapper });
    fireEvent.change(await screen.findByRole("combobox"), { target: { value: "maya" } });
    fireEvent.click(await screen.findByRole("option", { name: /Maya Lin/ }));
    expect(pick.mock.calls[0][0]).toEqual([t.backend.bootSync(t.workspaceId).members.find((m) => m.name === "Maya Lin")!.id]);
    unmount();
    render(<LevelPicker label="Maya's access" value={1} onChange={level} />, { wrapper: t.Wrapper });
    fireEvent.click(screen.getByRole("button", { name: "Maya's access: Can view" }));
    fireEvent.click(await screen.findByRole("option", { name: /Can edit/ }));
    expect(level).toHaveBeenCalledWith(2);
  });
  it("LevelPicker talks about records only where it's records that are shared", async () => {
    const t = makeTestCrm(), said = async (records?: boolean) => {
      render(<LevelPicker label="Everyone else" value={1} onChange={() => {}} records={records} />, { wrapper: t.Wrapper });
      fireEvent.click(screen.getByRole("button", { name: /^Everyone else/ }));
      const words = (await screen.findAllByRole("option")).map((o) => o.textContent).join(" | "); cleanup(); return words;
    };
    // an object or a list, and then a workflow, a sequence, a dashboard or a view
    expect(await said(true)).toMatch(/Add, change and delete records.*Edit, plus settings, attributes and access/);
    const other = await said();
    expect(other).not.toMatch(/record|attribute/); expect(other).toMatch(/See it and change it.*choose who has access/);
  });
});

describe("TokenField", () => {
  function Field({ start = "", multiline }: { start?: string; multiline?: boolean }) {
    const [v, set] = useState(start);
    return <><TokenField label="Subject" value={v} onChange={set} multiline={multiline} tokens={[{ token: "first_name", label: "First name" }, { token: "company.name", label: "Company › Name" }]} /><output>{v}</output></>;
  }
  const out = () => document.querySelector("output")!.textContent;
  it("opens the list on {, puts the token where the cursor was, and removes it whole", async () => {
    const t = makeTestCrm();
    render(<Field start="Hi , hello" />, { wrapper: t.Wrapper });
    const f = screen.getByLabelText("Subject") as HTMLInputElement;
    f.focus(); f.setSelectionRange(3, 3);
    key(f, "{");
    const s = await screen.findByRole("combobox");
    fireEvent.change(s, { target: { value: "first" } }); key(s, "Enter");
    expect(out()).toBe("Hi {{first_name}}, hello");
    await waitFor(() => expect(document.activeElement).toBe(f));
    expect(f.selectionStart).toBe(17);
    key(f, "Backspace");
    expect(out()).toBe("Hi , hello");
  });
  it("names a token it doesn't know", () => {
    const t = makeTestCrm();
    render(<Field multiline start="Hi {{nickname|there}}" />, { wrapper: t.Wrapper });
    expect(screen.getByLabelText("Subject").tagName).toBe("TEXTAREA");
    expect(screen.getByText(/doesn't know \{\{nickname\}\}, so it will always say “there”/)).toBeTruthy();
    cleanup();
    render(<Field start="{{nickname}} at {{company.nmae}}, {{email}} and {{company.domain}}" />, { wrapper: t.Wrapper });
    // the short names the engine answers to aren't called strange
    expect(document.querySelector(".kck-tok-note")!.textContent).toBe("Kanbo doesn't know {{nickname}} or {{company.nmae}}, so they will come out blank.");
  });
  it("every value it offers for a person is one the emails can fill in", async () => {
    const t = makeTestCrm();
    render(<i />, { wrapper: t.Wrapper });
    const crm = t.engine().crm(), all = (await Promise.all(crm.objects.map((o) => t.backend.records(o.id)))).flat(), byId = new Map(all.map((r) => [r.id, r]));
    const ctx = { ...crm.evalCtx(), record: (id: string) => byId.get(id), members: crm.members };
    const people = all.filter((r) => r.objectId === t.object("people").id);
    const never = tokensFor(crm, t.object("people").id).map((x) => x.token).filter((k) => !people.some((r) => lookup(k, { ctx, row: { record: r, entry: null } })?.text));
    // what nobody in the demo has filled in can't be told from a wrong name, so each is given a value and tried again
    const stillNot = never.filter((k) => {
      const path = k.split("."), a = t.attr(path.length > 1 ? "companies" : "people", path[path.length - 1]);
      if (!a) return true;
      const v = a.type === "url" ? "https://a.example" : a.type === "text" ? "x" : a.type === "date" ? "2026-01-02" : a.type === "checkbox" ? true : a.type === "record" ? [people[0].id] : ["number", "currency", "rating"].includes(a.type) ? 3 : a.config.options ? (a.multi ? [a.config.options[0].id] : a.config.options[0].id) : null;
      const company = all.find((r) => r.objectId === t.object("companies").id)!;
      const person = { ...people[0], values: { ...people[0].values, ...(path.length > 1 ? { [t.attr("people", path[0]).id]: [company.id] } : { [a.id]: v }) } };
      const at = { ...ctx, record: (id: string) => id === company.id ? { ...company, values: { ...company.values, [a.id]: v } } : byId.get(id) };
      return !lookup(k, { ctx: at, row: { record: person, entry: null } })?.text;
    });
    expect(stillNot).toEqual([]);
    const tom = t.record("Tom Okoro");
    expect(renderTokens("Hi {{first_name}} at {{company.name}}", { ctx, row: { record: tom, entry: null } })).toEqual({ text: "Hi Tom at Harbour & Vale", missing: [] });
  });
  it("offers a record's own attributes and those one step away", () => {
    const t = makeTestCrm();
    render(<i />, { wrapper: t.Wrapper });
    const got = tokensFor(t.engine().crm(), t.object("people").id).map((x) => x.token);
    expect(got).toEqual(expect.arrayContaining(["first_name", "email_addresses", "job_title", "company.name", "owner.email"]));
    expect(new Set(got).size).toBe(got.length);
  });
});

describe("CrmPage", () => {
  it("says where you are, links the way back and keeps the actions together", () => {
    const t = makeTestCrm();
    render(<CrmPage title="Deals" crumbs={[{ label: "Sales", to: { page: "home" } }, { label: "Pipeline" }]} actions={<button>New deal</button>} toolbar={<i>tools</i>}>rows</CrmPage>, { wrapper: t.Wrapper });
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Deals");
    const nav = screen.getByRole("navigation", { name: "Breadcrumb" });
    expect(nav.querySelectorAll("a")).toHaveLength(1);
    expect(nav.querySelector("a")!.getAttribute("href")).toMatch(/^\/crm/);
    expect(screen.getByRole("button", { name: "New deal" })).toBeTruthy();
  });
  it("on a phone the way back is an arrow that still says where it goes", () => {
    const t = makeTestCrm();
    render(<CrmPage title="Client renewals" crumbs={[{ label: "Lists", to: { page: "home" } }]}>rows</CrmPage>, { wrapper: t.Wrapper });
    const back = screen.getByRole("link", { name: "Lists" });                  // the arrow is only drawn (kit.css); its name is there either way
    expect(back.querySelector("svg")!.getAttribute("aria-hidden")).toBe("true"); expect(back.querySelector("span")!.textContent).toBe("Lists");
  });
});

describe("time in a stage", () => {
  const at = (days: number) => new Date(Date.now() - days * 86_400_000 - 1000).toISOString();
  const said = (el: JSX.Element) => { const t = makeTestCrm(), { container } = render(el, { wrapper: t.Wrapper }), s = container.querySelector(".kck-stage"); const out = [s?.textContent ?? null, s?.hasAttribute("data-late") ?? null]; cleanup(); return out; };
  it("day 30 of 30 isn't late, day 31 is: the same as the board, Home and the filter", () => {
    expect(said(<StageAge since={at(30)} target={30} />)).toEqual(["30 days of 30", false]);
    expect(said(<StageAge since={at(30.9)} target={30} />)).toEqual(["30 days of 30", false]);
    expect(said(<StageAge since={at(31)} target={30} />)).toEqual(["31 days, target 30", true]);
    // in a table it's only shown once it's late
    expect([said(<StageAge since={at(30)} target={30} compact />), said(<StageAge since={at(31)} target={30} compact />)]).toEqual([[null, null], ["31d", true]]);
  });
  it("reads as words from the first minute", () => {
    expect(said(<StageAge since={at(0)} target={14} />)).toEqual(["under a minute, target 14 days", false]);
    expect(said(<StageAge since={at(3 / 24)} target={1} />)).toEqual(["3 hours, target 1 day", false]);
    expect(said(<StageAge since={at(1)} target={14} />)).toEqual(["1 day of 14", false]);
    expect([said(<StageAge since={at(0)} />)[0], said(<StageAge since={at(5)} />)[0]]).toEqual(["under a minute in this stage", "5 days in this stage"]);
  });
});

describe("marks", () => {
  it("every icon Kanbo has can be asked for by its name (a call has its phone)", async () => {
    const fs = "node:fs", { readFileSync } = (await import(/* @vite-ignore */ fs)) as { readFileSync: (p: string, enc: string) => string };
    const { cwd } = (globalThis as unknown as { process: { cwd(): string } }).process;
    const names = [...readFileSync(`${cwd()}/src/components/primitives/Icon.tsx`, "utf8").split("};")[0].matchAll(/^ {2}"?([\w-]+)"?: "/gm)].map((m) => m[1]);
    expect(names).toContain("phone"); expect(names.length).toBeGreaterThan(60);
    expect(names.filter((n) => !isIconName(n))).toEqual([]);
  });
  it("an icon this version doesn't have is a quiet mark, never its name; an emoji is itself", () => {
    const { container, rerender } = render(<AnyIcon name="rocketship" />);
    expect(container.textContent).toBe(""); expect(container.querySelector("svg")).toBeTruthy();
    rerender(<AnyIcon name="🚀" />);
    expect(container.textContent).toBe("🚀");
  });
  it("a picture that doesn't load falls back to the letter, quietly", () => {
    const t = makeTestCrm();
    const { container } = render(<RecordAvatar record={{ name: "Acme", objectId: t.object("companies").id, logoUrl: "https://logo.example/a.png" }} />, { wrapper: t.Wrapper });
    act(() => { fireEvent.error(container.querySelector("img")!); });
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain("A");
  });
  it("pills carry their colour and the meter says its strength", () => {
    const t = makeTestCrm();
    render(<><OptionPill option={{ title: "Won", color: "green" }} dot /><StrengthMeter value={4} /></>, { wrapper: t.Wrapper });
    expect(screen.getByText("Won").parentElement!.dataset.c).toBe("green");
    expect(screen.getByRole("img", { name: /Connection:/ })).toBeTruthy();
  });
});
