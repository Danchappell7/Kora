import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useRef, useState } from "react";
import type { Attribute, Value } from "../../../supabase/functions/_shared/crm/types";
import { makeTestCrm, type TestCrm } from "../data/testkit";
import { DatePicker, ValueEditor, ValueField, ValueView } from "./index";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });
const key = (el: Element, k: string, more: object = {}) => fireEvent.keyDown(el, { key: k, ...more });
const type = (el: Element, value: string) => fireEvent.change(el, { target: { value } });
const flatAttr = (a: Attribute, over: Partial<Attribute>): Attribute => ({ ...a, id: `${a.id}-x`, ...over });

function Edit({ attr, value, onCommit, onCancel, initialText }: { attr: Attribute; value: Value | null; onCommit: (v: Value | null, m?: string) => void; onCancel?: () => void; initialText?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  return <div ref={ref}><ValueEditor attr={attr} value={value} autoFocus initialText={initialText} anchorRef={ref} onCommit={onCommit} onCancel={onCancel ?? (() => {})} /></div>;
}
const edit = (t: TestCrm, attr: Attribute, value: Value | null, initialText?: string) => {
  const onCommit = vi.fn(), onCancel = vi.fn();
  render(<Edit attr={attr} value={value} onCommit={onCommit} onCancel={onCancel} initialText={initialText} />, { wrapper: t.Wrapper });
  return { onCommit, onCancel };
};

describe("the page is left with something in the cell that can't be read", () => {
  it("says what wasn't saved, as the words under the field went with it; Escape says nothing", async () => {
    const t = await makeTestCrm(), value = t.attr("deals", "value");
    const onCommit = vi.fn(), said = /wasn't saved\./;
    const cell = <Edit attr={value} value={100} onCommit={onCommit} />;
    const { rerender } = render(cell, { wrapper: t.Wrapper });
    type(screen.getByRole("textbox"), "abc"); act(() => screen.getByRole("textbox").blur());
    const why = screen.getByRole("alert").textContent!;
    rerender(<p>Elsewhere</p>);
    expect(screen.getByText(said).textContent).toBe(`${value.title} wasn't saved. ${why}`);
    rerender(cell);
    type(screen.getByRole("textbox"), "abc"); act(() => screen.getByRole("textbox").blur());
    act(() => screen.getByRole("textbox").focus()); key(screen.getByRole("textbox"), "Escape");
    rerender(<p>Elsewhere</p>);
    expect(screen.getAllByText(said)).toHaveLength(1);
    expect(onCommit).not.toHaveBeenCalled();
  });
});

describe("a teammate changes the cell while it's open", () => {
  /** the same editor, with what's in the cell changed under it */
  const shared = (t: TestCrm, attr: Attribute, value: Value | null) => {
    const onCommit = vi.fn(), onCancel = vi.fn();
    const { rerender } = render(<Edit attr={attr} value={value} onCommit={onCommit} onCancel={onCancel} />, { wrapper: t.Wrapper });
    return { onCommit, onCancel, now: (v: Value | null) => rerender(<Edit attr={attr} value={v} onCommit={onCommit} onCancel={onCancel} />) };
  };
  it("of several, what was ticked and unticked goes on top of theirs", async () => {
    const t = makeTestCrm(), a = t.attr("companies", "categories"), o = a.config.options!, { onCommit, now } = shared(t, a, [o[0].id, o[1].id]);
    fireEvent.click(await screen.findByRole("option", { name: o[2].title }));
    fireEvent.click(screen.getByRole("option", { name: o[0].title }));
    now([o[0].id, o[1].id, o[3].id]);
    key(screen.getByRole("combobox"), "Tab");
    expect(onCommit).toHaveBeenCalledWith([o[1].id, o[3].id, o[2].id], "right");
  });
  it("looked at and left alone, theirs stands: several, one of them, words and stars", async () => {
    const t = makeTestCrm(), cat = t.attr("companies", "categories"), o = cat.config.options!, stage = t.attr("deals", "stage"), s = stage.config.options!;
    const one = shared(t, cat, [o[0].id]);
    one.now([o[0].id, o[1].id]);
    fireEvent.click(document.querySelector("[data-kpop]")!);
    await waitFor(() => expect(one.onCancel).toHaveBeenCalledTimes(1));
    expect(one.onCommit).not.toHaveBeenCalled();
    cleanup();
    const two = shared(t, stage, s[0].id);
    two.now(s[1].id);
    fireEvent.click(document.querySelector("[data-kpop]")!);
    await waitFor(() => expect(two.onCancel).toHaveBeenCalledTimes(1));
    expect(two.onCommit).not.toHaveBeenCalled();
    cleanup();
    const words = shared(t, t.attr("people", "job_title"), "Founder");
    words.now("Chair");
    act(() => screen.getByRole("textbox").blur());
    expect(words.onCommit).not.toHaveBeenCalled(); expect(words.onCancel).toHaveBeenCalledTimes(1);
    cleanup();
    const stars = shared(t, flatAttr(t.attr("people", "job_title"), { type: "rating" }), 2);
    stars.now(4);
    key(screen.getByRole("slider"), "Tab");
    expect(stars.onCommit).toHaveBeenCalledWith(4, "right");
  });
});

describe("typed values", () => {
  it("reads money the way people write it, saves with Enter and says to move down", () => {
    const t = makeTestCrm(), { onCommit } = edit(t, t.attr("deals", "value"), 1200);
    const f = screen.getByRole("textbox", { name: "Value" });
    type(f, "£12.5k"); key(f, "Enter");
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith(12500, "down");
  });
  it("moves right on Tab and left on Shift Tab", () => {
    const t = makeTestCrm(), { onCommit } = edit(t, t.attr("people", "job_title"), "");
    const f = screen.getByRole("textbox");
    type(f, "Founder"); key(f, "Tab");
    expect(onCommit).toHaveBeenLastCalledWith("Founder", "right");
    cleanup();
    const b = edit(t, t.attr("people", "job_title"), "");
    const g = screen.getByRole("textbox");
    type(g, "Founder"); key(g, "Tab", { shiftKey: true });
    expect(b.onCommit).toHaveBeenLastCalledWith("Founder", "left");
  });
  it("Escape puts it back as it was, and the blur after it saves nothing", () => {
    const t = makeTestCrm(), { onCommit, onCancel } = edit(t, t.attr("people", "job_title"), "Partner");
    const f = screen.getByRole("textbox");
    type(f, "Nope"); f.focus(); key(f, "Escape"); fireEvent.blur(f);
    expect(onCancel).toHaveBeenCalled(); expect(onCommit).not.toHaveBeenCalled();
  });
  it("says in place what it can't read, and keeps the text", () => {
    const t = makeTestCrm(), { onCommit } = edit(t, t.attr("deals", "value"), null);
    const f = screen.getByRole("textbox");
    type(f, "loads"); key(f, "Enter");
    expect(onCommit).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toMatch(/\w/);
    expect((f as HTMLInputElement).value).toBe("loads");
    expect(f.getAttribute("aria-invalid")).toBe("true");
    type(f, "300"); expect(screen.queryByRole("alert")).toBeNull();
  });
  it("starts with the letter that was typed on the cell", () => {
    const t = makeTestCrm(); edit(t, t.attr("people", "job_title"), "Partner", "F");
    expect((screen.getByRole("textbox") as HTMLInputElement).value).toBe("F");
  });
  it("a name becomes its parts", () => {
    const t = makeTestCrm(), { onCommit } = edit(t, t.attr("people", "name"), null);
    const f = screen.getByRole("textbox");
    type(f, "Ana Ruiz"); key(f, "Enter");
    expect(onCommit.mock.calls[0][0]).toMatchObject({ first: "Ana", last: "Ruiz" });
  });
});

describe("several emails", () => {
  it("adds, refuses a wrong one in place, removes, and saves once on the way out", async () => {
    const t = makeTestCrm(), { onCommit } = edit(t, t.attr("people", "email_addresses"), ["a@acme.com"]);
    const f = await screen.findByPlaceholderText("Add an email address");
    type(f, "not an email"); key(f, "Enter");
    expect(screen.getByRole("alert").textContent).toMatch(/\w/);
    type(f, "B@Acme.com"); key(f, "Enter");
    expect(await screen.findByLabelText("Edit b@acme.com")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Remove a@acme.com"));
    expect(onCommit).not.toHaveBeenCalled();
    key(f, "Enter");
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit.mock.calls[0][0]).toEqual(["b@acme.com"]);
  });
});

describe("phones, places and times", () => {
  const pickCountry = async (name: RegExp) => { fireEvent.click(screen.getByRole("button", { name: /^Country code/ })); const all = await screen.findAllByRole("combobox"); type(all[all.length - 1], name.source.replace(/\W/g, " ").trim()); fireEvent.click(await screen.findByRole("option", { name })); };
  it("reads a number as its country's, whichever way it's written", async () => {
    const t = makeTestCrm(), one = flatAttr(t.attr("people", "phone_numbers"), { multi: false }), { onCommit } = edit(t, one, null);
    const f = screen.getByRole("textbox") as HTMLInputElement;
    expect(screen.getByRole("button", { name: "Country code: United Kingdom" })).toBeTruthy();
    type(f, "+1 415 555 0132");
    expect(screen.getByRole("button", { name: "Country code: United States" })).toBeTruthy();
    // another country chosen: the code in front changes with the flag, spaces or not
    type(f, "+447700900123"); await pickCountry(/France/);
    expect(f.value).toBe("+33 7700900123");
    type(f, "07700 900123"); await pickCountry(/United Kingdom/);
    expect(f.value).toBe("07700 900123");
    key(f, "Enter");
    expect(onCommit).toHaveBeenCalledWith("+447700900123", "down");
  });
  it("several numbers: each can come from its own country", async () => {
    const t = makeTestCrm(), { onCommit } = edit(t, t.attr("people", "phone_numbers"), ["+447700900123"]);
    const f = await screen.findByLabelText("Add a phone number");
    await pickCountry(/United States/);
    type(f, "(415) 555-0132"); key(f, "Enter"); key(f, "Enter");
    expect(onCommit).toHaveBeenCalledWith(["+447700900123", "+14155550132"], "down");
  });
  it("a pasted address fills its parts, and a part can be put right", async () => {
    const t = makeTestCrm(), { onCommit } = edit(t, t.attr("people", "primary_location"), null);
    type(await screen.findByLabelText(/typed or pasted/), "12 Rivington St, London, EC2A 3DU, UK");
    expect((screen.getByLabelText("City") as HTMLInputElement).value).toBe("London");
    expect((screen.getByLabelText("Postcode") as HTMLInputElement).value).toBe("EC2A 3DU");
    type(screen.getByLabelText("City"), "Shoreditch"); key(screen.getByLabelText("City"), "Enter");
    expect(onCommit).toHaveBeenCalledWith({ line1: "12 Rivington St", city: "Shoreditch", postcode: "EC2A 3DU", country: "GB" }, "down");
  });
  it("a date and time in words", async () => {
    const t = makeTestCrm(), { onCommit } = edit(t, flatAttr(t.attr("deals", "close_date"), { type: "timestamp" }), null);
    const f = await screen.findByLabelText(/in words/i);
    type(f, "tomorrow 3pm"); key(f, "Enter");
    const at = new Date(onCommit.mock.calls[0][0] as string);
    expect(at.getTime()).toBeGreaterThan(Date.now());
    const { tz } = t.engine().crm().evalCtx();
    expect(new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit" }).format(at)).toBe("15:00");
  });
});

describe("one of several", () => {
  it("says so when a change can't be read, and leaves it as it was", async () => {
    const t = makeTestCrm(), { onCommit } = edit(t, t.attr("people", "email_addresses"), ["tom@harbour.example"]);
    fireEvent.click(await screen.findByRole("button", { name: "Edit tom@harbour.example" }));
    const f = screen.getByRole("textbox", { name: "Email addresses" });
    type(f, "tom at harbour"); f.focus(); act(() => f.blur());
    fireEvent.click(document.querySelector("[data-kpop]")!);
    expect(await screen.findByText(/couldn't read that as an email address, so tom@harbour.example stays/)).toBeTruthy();
    expect(onCommit).not.toHaveBeenCalled();
  });
});

describe("options", () => {
  it("picks a stage by typing", async () => {
    const t = makeTestCrm(), { onCommit } = edit(t, t.attr("deals", "stage"), "lead");
    const f = await screen.findByRole("combobox");
    type(f, "won"); key(f, "Enter");
    expect(onCommit.mock.calls[0][0]).toBe("won");
  });
  it("several: ticks stay in the picker until it closes; Escape keeps none of them", async () => {
    const t = makeTestCrm(), attr = t.attr("companies", "categories"), [a, b] = attr.config.options!;
    const one = edit(t, attr, [a.id]);
    fireEvent.click(await screen.findByRole("option", { name: new RegExp(b.title) }));
    expect(one.onCommit).not.toHaveBeenCalled();
    fireEvent.click(document.querySelector("[data-kpop]")!);
    expect(one.onCommit).toHaveBeenCalledWith([a.id, b.id], undefined);
    cleanup();
    const two = edit(t, attr, [a.id]);
    const f = await screen.findByRole("combobox");
    fireEvent.click(screen.getByRole("option", { name: new RegExp(b.title) }));
    f.focus(); key(f, "Escape");
    expect(two.onCancel).toHaveBeenCalled(); expect(two.onCommit).not.toHaveBeenCalled();
  });
  it("creates an option that isn't there yet and chooses it", async () => {
    const t = makeTestCrm(), attr = t.attr("companies", "categories"), { onCommit } = edit(t, attr, []);
    const f = await screen.findByRole("combobox");
    type(f, "Hospitality test"); key(f, "Enter");
    await waitFor(() => expect(t.engine().crm().attr(attr.id)!.config.options!.some((o) => o.title === "Hospitality test")).toBe(true));
    fireEvent.click(document.querySelector("[data-kpop]")!);
    await waitFor(() => expect(onCommit).toHaveBeenCalled());
    const made = t.engine().crm().attr(attr.id)!.config.options!.find((o) => o.title === "Hospitality test")!;
    expect(onCommit.mock.calls[0][0]).toEqual([made.id]);
  });
  it("renames and recolours an option in place", async () => {
    const t = makeTestCrm(), attr = t.attr("deals", "stage");
    edit(t, attr, "lead");
    fireEvent.click(await screen.findByLabelText("Edit Lead"));
    type(screen.getByLabelText("Option name"), "New lead");
    fireEvent.click(screen.getByRole("radio", { name: "Teal" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(t.engine().crm().attr(attr.id)!.config.options!.find((o) => o.id === "lead")).toMatchObject({ title: "New lead", color: "teal" }));
  });
});

describe("options, on the way out", () => {
  const stage = (t: TestCrm, id: string) => t.engine().crm().attr(t.attr("deals", "stage").id)!.config.options!.find((o) => o.id === id)!;
  const open = async (t: TestCrm) => { edit(t, t.attr("deals", "stage"), "lead"); fireEvent.click(await screen.findByLabelText("Edit Lead")); };
  it("a new name or colour is kept when you go back or click away, once", async () => {
    const t = makeTestCrm(), save = vi.spyOn(t.backend, "saveAttribute");
    await open(t);
    fireEvent.click(screen.getByRole("radio", { name: "Teal" }));
    fireEvent.click(screen.getByRole("button", { name: "Edit option" }));
    await waitFor(() => expect(stage(t, "lead").color).toBe("teal"));
    fireEvent.click(await screen.findByLabelText("Edit Lead"));
    type(screen.getByLabelText("Option name"), "New lead");
    fireEvent.click(document.querySelector("[data-kpop]")!);
    cleanup();
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(save.mock.calls[1][0].config!.options![0]).toMatchObject({ title: "New lead", color: "teal" });
  });
  it("Escape drops the change, and looking without changing saves nothing", async () => {
    const t = makeTestCrm(), save = vi.spyOn(t.backend, "saveAttribute");
    await open(t);
    const f = screen.getByLabelText("Option name");
    type(f, "New lead"); f.focus(); key(f, "Escape");
    fireEvent.click(await screen.findByLabelText("Edit Lead"));
    fireEvent.click(screen.getByRole("button", { name: "Edit option" }));
    expect(await screen.findByLabelText("Edit Lead")).toBeTruthy();
    expect(save).not.toHaveBeenCalled();
  });
});

describe("options by hand", () => {
  const pointer = (el: Element | Window, kind: string, clientY: number) => fireEvent(el, new MouseEvent(kind, { bubbles: true, cancelable: true, clientY }));
  const order = (t: TestCrm) => t.engine().crm().attr(t.attr("deals", "stage").id)!.config.options!.map((o) => o.id);
  it("drags an option down two places, saves once, and leaves the search field in charge", async () => {
    const t = makeTestCrm(), save = vi.spyOn(t.backend, "saveAttribute");
    edit(t, t.attr("deals", "stage"), "lead");
    const f = await screen.findByRole("combobox");
    await waitFor(() => expect(document.activeElement).toBe(f));
    expect(order(t)).toEqual(["lead", "in-progress", "won", "lost"]);
    pointer(document.querySelector(".kck-grip")!, "pointerdown", 100);
    for (const y of [110, 130, 150, 165]) pointer(window, "pointermove", y);
    pointer(window, "pointerup", 165);
    await waitFor(() => expect(order(t)).toEqual(["in-progress", "won", "lead", "lost"]));
    expect(save).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(f);
  });
  it("puts the order back when the browser takes the drag away", async () => {
    const t = makeTestCrm(), save = vi.spyOn(t.backend, "saveAttribute");
    edit(t, t.attr("deals", "stage"), "lead");
    await screen.findByRole("combobox");
    const shown = () => screen.getAllByRole("option").map((o) => o.textContent);
    const before = shown();
    pointer(document.querySelector(".kck-grip")!, "pointerdown", 100);
    pointer(window, "pointermove", 140);
    expect(shown()).not.toEqual(before);
    pointer(window, "pointercancel", 140);
    expect(shown()).toEqual(before); expect(save).not.toHaveBeenCalled();
  });
  it("⌥ and an arrow move the highlighted option", async () => {
    const t = makeTestCrm();
    edit(t, t.attr("deals", "stage"), "lead");
    key(await screen.findByRole("combobox"), "ArrowDown", { altKey: true });
    await waitFor(() => expect(order(t)).toEqual(["in-progress", "lead", "won", "lost"]));
  });
});

describe("records", () => {
  it("starts with records to hand, before anything is typed", async () => {
    const t = makeTestCrm();
    edit(t, t.attr("deals", "associated_company"), null);
    expect((await screen.findAllByRole("option")).length).toBeGreaterThan(3);
  });
  it("searches as you type and links what's picked", async () => {
    const t = makeTestCrm(), { onCommit } = edit(t, t.attr("deals", "associated_company"), null);
    const target = t.record("Northgate Legal");
    const f = await screen.findByRole("combobox");
    type(f, "northgate");
    fireEvent.click(await screen.findByRole("option", { name: /Northgate Legal/ }));
    expect(onCommit.mock.calls[0][0]).toEqual([target.id]);
  });
  it("makes a record that doesn't exist and links it", async () => {
    const t = makeTestCrm(), { onCommit } = edit(t, t.attr("deals", "associated_company"), null);
    const f = await screen.findByRole("combobox");
    type(f, "Zebra Tiles");
    const make = await screen.findByRole("option", { name: /Create company/ });
    // a quick Enter can't make a second copy: Create waits for the search to answer
    key(f, "Enter"); expect(onCommit).not.toHaveBeenCalled(); expect(make.getAttribute("aria-disabled")).toBe("true");
    await waitFor(() => expect(screen.getByRole("option", { name: /Create company/ }).getAttribute("aria-disabled")).toBeNull());
    fireEvent.click(screen.getByRole("option", { name: /Create company/ }));
    await waitFor(() => expect(onCommit).toHaveBeenCalled());
    await t.flush();
    expect(t.record("Zebra Tiles").id).toBe((onCommit.mock.calls[0][0] as string[])[0]);
  });
  it("says so when the search fails, and tries again", async () => {
    const t = makeTestCrm();
    const search = vi.spyOn(t.backend, "search").mockRejectedValue(new Error("offline"));
    edit(t, t.attr("deals", "associated_company"), null);
    type(await screen.findByRole("combobox"), "qqqzz");
    const again = await screen.findByRole("button", { name: "Try again" });
    search.mockResolvedValue([]);
    fireEvent.click(again);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Try again" })).toBeNull());
  });
});

describe("a date is never lost on the way out", () => {
  const away = () => fireEvent.click(document.querySelector("[data-kpop]")!);
  const stamp = (t: TestCrm) => flatAttr(t.attr("deals", "close_date"), { type: "timestamp" });
  const clock = (t: TestCrm, iso: unknown) => new Intl.DateTimeFormat("en-GB", { timeZone: t.engine().crm().evalCtx().tz, dateStyle: "short", timeStyle: "short" }).format(new Date(iso as string));
  it("typed words count on a click away; ones Kanbo can't read change nothing and are named", async () => {
    const t = makeTestCrm(), one = edit(t, t.attr("deals", "close_date"), "2026-03-02");
    type(await screen.findByLabelText(/in words/), "3 April 2027"); away();
    expect(one.onCommit).toHaveBeenCalledWith("2027-04-03", undefined);
    cleanup();
    const t2 = makeTestCrm(), two = edit(t2, t2.attr("deals", "close_date"), "2026-03-02");
    type(await screen.findByLabelText(/in words/), "whenever"); away();
    expect(two.onCommit).not.toHaveBeenCalled(); expect(two.onCancel).toHaveBeenCalled();
    expect(await screen.findByText(/can't read “whenever” as a date/)).toBeTruthy();
  });
  it("with a time: the time box follows the words, and Done saves what they said", async () => {
    const t = makeTestCrm(), { onCommit } = edit(t, stamp(t), null);
    type(await screen.findByLabelText(/in words/), "3 April 2027 3pm");
    expect((screen.getByLabelText("Time") as HTMLInputElement).value).toBe("15:00");
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(clock(t, onCommit.mock.calls[0][0])).toBe("03/04/2027, 15:00");
  });
  it("with a time: a clicked day waits for the time, and a changed time doesn't close it", async () => {
    const t = makeTestCrm(), { onCommit } = edit(t, stamp(t), "2027-04-03T09:00:00.000Z");
    const box = await screen.findByLabelText("Time");
    box.focus(); type(box, "16:30"); fireEvent.blur(box);
    expect(onCommit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("gridcell", { name: /Thursday,? 8 April 2027/ }), { detail: 1 });
    expect(onCommit).not.toHaveBeenCalled();
    expect(screen.getByRole("gridcell", { name: /Thursday,? 8 April 2027/ }).getAttribute("aria-selected")).toBe("true");
    away();
    expect(clock(t, onCommit.mock.calls[0][0])).toBe("08/04/2027, 16:30");
  });
  it("with a time: words give the day, and the box can still change the time", async () => {
    const t = makeTestCrm(), { onCommit } = edit(t, stamp(t), null);
    type(await screen.findByLabelText(/in words/), "3 April 2027 3pm");
    const box = screen.getByLabelText("Time");
    fireEvent.focus(box); type(box, "5.15pm"); key(box, "Enter");
    expect(clock(t, onCommit.mock.calls[0][0])).toBe("03/04/2027, 17:15");
  });
  it("the picker on its own: a click away keeps the words, Escape doesn't, and too early says so", async () => {
    const t = makeTestCrm(), pick = vi.fn();
    function P() { const ref = useRef<HTMLButtonElement>(null); const [open, set] = useState(true); return <><button ref={ref} onClick={() => set(true)}>When</button><DatePicker value={null} min="2027-01-10" open={open} anchorRef={ref} onChange={pick} onClose={() => set(false)} /></>; }
    render(<P />, { wrapper: t.Wrapper });
    const f = await screen.findByLabelText(/in words/);
    type(f, "2 January 2027"); expect(screen.getByText(/^Choose .*10 January 2027 or later/)).toBeTruthy();
    type(f, "3 April 2027"); f.focus(); key(f, "Escape");
    await waitFor(() => expect(screen.queryByLabelText(/in words/)).toBeNull()); expect(pick).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("When"));
    type(await screen.findByLabelText(/in words/), "3 April 2027"); away();
    expect(pick).toHaveBeenCalledWith("2027-04-03");
  });
});

describe("dates, ticks and stars", () => {
  it("takes a date in words", async () => {
    const t = makeTestCrm(), { onCommit } = edit(t, t.attr("deals", "close_date"), null);
    const f = await screen.findByLabelText("Expected close, in words");
    type(f, "3 Jan 2027"); key(f, "Enter");
    expect(onCommit).toHaveBeenCalledWith("2027-01-03", "down");
  });
  it("walks the calendar by key", async () => {
    const t = makeTestCrm(), { onCommit } = edit(t, t.attr("deals", "close_date"), "2026-12-26");
    key(await screen.findByLabelText("Expected close, in words"), "ArrowDown");
    key(document.activeElement!, "ArrowRight");
    expect(document.activeElement!.getAttribute("aria-label")).toMatch(/27 December 2026/);
    fireEvent.click(document.activeElement!);
    expect(onCommit.mock.calls[0][0]).toBe("2026-12-27");
  });
  it("rates by keys 1 to 5", () => {
    const t = makeTestCrm(), attr = flatAttr(t.attr("people", "job_title"), { type: "rating", title: "Fit" });
    const { onCommit } = edit(t, attr, null);
    const s = screen.getByRole("slider", { name: "Fit" });
    key(s, "4"); key(s, "Enter");
    expect(onCommit.mock.calls[onCommit.mock.calls.length - 1][0]).toBe(4);
  });
});

describe("ValueField", () => {
  function Side({ attr, start, say }: { attr: Attribute; start: Value | null; say: (v: Value | null) => void }) {
    const [v, set] = useState<Value | null>(start);
    return <ValueField attr={attr} value={v} onChange={(x) => { set(x); say(x); }} />;
  }
  it("reads as text and edits in place", async () => {
    const t = makeTestCrm(), say = vi.fn();
    render(<Side attr={t.attr("people", "job_title")} start="Partner" say={say} />, { wrapper: t.Wrapper });
    expect(screen.queryByRole("textbox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Edit Job title: Partner" }));
    const f = screen.getByRole("textbox");
    type(f, "Chair"); key(f, "Enter");
    expect(say).toHaveBeenCalledWith("Chair");
    expect(await screen.findByText("Chair")).toBeTruthy();
    // it says what it is now, not only which one it is
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Edit Job title: Chair" })));
  });
  it("a control says its value as well as its name, on a record and in a form, and what it's changed to", async () => {
    const t = makeTestCrm(), owner = t.attr("companies", "owner"), cats = t.attr("companies", "categories"), team = t.attr("companies", "team"), me = t.backend.bootSync(t.workspaceId).members.find((m) => m.name === "Maya Lin")!, tom = t.record("Tom Okoro");
    const said = () => screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"));
    const all = (layout: "side" | "stack", v: (Value | null)[]) => [owner, cats, team].map((a, i) => <ValueField key={a.id} layout={layout} attr={a} value={v[i]} onChange={() => {}} />);
    const two = cats.config.options!.slice(0, 2);
    for (const [layout, verb] of [["side", "Edit "], ["stack", ""]] as const) {
      const { rerender } = render(<>{all(layout, [null, null, null])}</>, { wrapper: t.Wrapper });
      expect(said()).toEqual([`${verb}${owner.title}: not set`, `${verb}${cats.title}: not set`, `${verb}${team.title}: not set`]);
      rerender(<>{all(layout, [me.id, two.map((o) => o.id), [tom.id]])}</>);
      await waitFor(() => expect(screen.getByRole("button", { name: `${verb}${team.title}: Tom Okoro` })).toBeTruthy());
      expect(said()).toEqual(expect.arrayContaining([`${verb}${owner.title}: ${me.name}`, `${verb}${cats.title}: ${two[0].title}, ${two[1].title}`]));
      cleanup();
    }
    // chosen in a form, the box the cursor comes back to says so
    function Form() { const [v, set] = useState<Value | null>(null); return <ValueField layout="stack" attr={owner} value={v} onChange={set} />; }
    render(<Form />, { wrapper: t.Wrapper });
    fireEvent.click(screen.getByRole("button", { name: `${owner.title}: not set` }));
    fireEvent.click(await screen.findByRole("option", { name: new RegExp(me.name) }));
    await waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toBe(`${owner.title}: ${me.name}`));
  });
  it("an empty amount shows what goes in it, never a nought that looks like one", () => {
    const t = makeTestCrm();
    for (const [attr, words] of [[t.attr("deals", "value"), "Amount"], [flatAttr(t.attr("deals", "value"), { type: "number", config: {} }), "Number"]] as const) {
      render(<ValueField layout="stack" attr={attr} value={null} onChange={() => {}} />, { wrapper: t.Wrapper });
      expect((screen.getByRole("textbox") as HTMLInputElement).placeholder).toBe(words);
      cleanup();
    }
  });
  it("by keyboard, editing comes before the links inside the value", async () => {
    const t = makeTestCrm();
    render(<ValueField attr={t.attr("people", "email_addresses")} value={["tom@harbour.example"]} onChange={() => {}} />, { wrapper: t.Wrapper });
    const button = screen.getByRole("button", { name: "Edit Email addresses: tom@harbour.example" }), link = await screen.findByRole("link", { name: "tom@harbour.example" });
    expect(button.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
  it("can't be edited when it's read only", () => {
    const t = makeTestCrm();
    render(<ValueField attr={t.attr("people", "job_title")} value="Partner" onChange={() => {}} readOnly />, { wrapper: t.Wrapper });
    expect(screen.queryByRole("button")).toBeNull();
  });
  it("as a form control: tells the form while you type, and names what's wrong", () => {
    const t = makeTestCrm(), say = vi.fn(), bad = vi.fn();
    render(<ValueField layout="stack" attr={t.attr("deals", "value")} value={null} onChange={say} onInvalid={bad} />, { wrapper: t.Wrapper });
    const f = screen.getByRole("textbox");
    type(f, "2,500"); expect(say).toHaveBeenLastCalledWith(2500);
    type(f, "abc"); fireEvent.blur(f);
    expect(bad.mock.calls[bad.mock.calls.length - 1][0]).toMatch(/\w/);
  });
  it("Enter in a short text submits the form; in a description it's a new line", () => {
    const t = makeTestCrm(), submit = vi.fn((e: React.FormEvent) => e.preventDefault()), up = vi.fn();
    render(<form onSubmit={submit} onKeyDown={up}><ValueField layout="stack" attr={t.attr("people", "job_title")} value={null} onChange={() => {}} /><ValueField layout="stack" attr={t.attr("people", "description")} value={null} onChange={() => {}} /></form>, { wrapper: t.Wrapper });
    const [job, about] = screen.getAllByRole("textbox");
    key(about, "Enter"); expect(submit).not.toHaveBeenCalled();
    key(job, "Enter"); expect(submit).toHaveBeenCalledTimes(1);
    // a dialog's own ⌘Enter still hears the key
    key(about, "Enter", { metaKey: true }); expect(up).toHaveBeenCalledTimes(3);
  });
  it("puts a pasted name in both boxes", () => {
    const t = makeTestCrm(), say = vi.fn();
    render(<ValueField layout="stack" attr={t.attr("people", "name")} value={null} onChange={say} />, { wrapper: t.Wrapper });
    fireEvent.paste(screen.getByLabelText("First name"), { clipboardData: { getData: () => "Maya van Lin" } });
    expect(say).toHaveBeenLastCalledWith({ first: "Maya", last: "van Lin", full: "Maya van Lin" });
    expect((screen.getByLabelText("Last name") as HTMLInputElement).value).toBe("van Lin");
  });
  it("shows the message it's given", () => {
    const t = makeTestCrm();
    render(<ValueField layout="stack" attr={t.attr("deals", "name")} value={null} onChange={() => {}} error="Give the deal a name" />, { wrapper: t.Wrapper });
    const f = screen.getByRole("textbox");
    expect(f.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(f.getAttribute("aria-describedby")!)?.textContent).toBe("Give the deal a name");
  });
});

describe("what's wrong is read out with its box", () => {
  const about = (el: Element) => (el.getAttribute("aria-describedby") ?? "").split(" ").map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
  it("an amount, a date, one of several and an option's name", async () => {
    const t = makeTestCrm();
    edit(t, t.attr("deals", "value"), 10);
    const f = screen.getByRole("textbox");
    expect(f.getAttribute("aria-describedby")).toBeNull();
    type(f, "ten"); key(f, "Enter");
    expect(f.getAttribute("aria-invalid")).toBe("true"); expect(about(f)).toMatch(/ten/);
    cleanup();
    edit(t, t.attr("deals", "close_date"), null);
    const d = await screen.findByLabelText("Expected close, in words");
    type(d, "whenever"); key(d, "Enter");
    expect(d.getAttribute("aria-invalid")).toBe("true"); expect(about(d)).toMatch(/can't read that as a date/);
    cleanup();
    edit(t, t.attr("people", "email_addresses"), []);
    const e = await screen.findByLabelText(/^Add an? email/i);
    type(e, "not one"); key(e, "Enter");
    expect(e.getAttribute("aria-invalid")).toBe("true"); expect(about(e)).toMatch(/\w/);
    cleanup();
    edit(t, t.attr("deals", "stage"), "lead");
    fireEvent.click(await screen.findByLabelText("Edit Lead"));
    const n = screen.getByLabelText("Option name");
    type(n, "Won");
    expect(n.getAttribute("aria-invalid")).toBe("true"); expect(about(n)).toMatch(/already an option/);
  });
});

describe("ValueView", () => {
  it("a meeting that has begun isn't shown as the next one any more", async () => {
    const t = makeTestCrm(), attr = t.attr("people", "next_interaction"), person = (await t.backend.records(t.object("people").id))[0], HOUR = 3_600_000;
    const on = (from: number) => ({ record: { ...person, comms: { next: { at: new Date(Date.now() + from).toISOString(), userId: null, kind: "meeting" as const } } }, entry: null });
    const { container, rerender } = render(<p><ValueView col={{ attr: attr.id }} row={on(-HOUR)} /></p>, { wrapper: t.Wrapper }); await waitFor(() => expect(container.querySelector("p")).toBeTruthy());
    rerender(<p><ValueView col={{ attr: attr.id }} row={on(26 * HOUR)} /></p>); await waitFor(() => expect(container.querySelector("p")!.textContent).toMatch(/tomorrow|in \d/i));
    rerender(<p><ValueView col={{ attr: attr.id }} row={on(-HOUR)} /></p>); await waitFor(() => expect(container.querySelector("p")!.textContent).toBe(""));
  });
  it("copies an email, and links it", async () => {
    const t = makeTestCrm();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    const people = await t.backend.records(t.object("people").id);
    const attr = t.attr("people", "email_addresses"), r = people.find((p) => Array.isArray(p.values[attr.id]) && (p.values[attr.id] as string[]).length)!;
    render(<ValueView col={{ attr: attr.id }} row={{ record: r, entry: null }} />, { wrapper: t.Wrapper });
    const email = (r.values[attr.id] as string[])[0];
    const link = await screen.findByRole("link", { name: email });
    expect(link.getAttribute("href")).toContain("mailto:");
    fireEvent.click(within(link.parentElement!).getByRole("button", { name: /Copy/ }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(email));
  });
  it("never makes a link of a script address", async () => {
    const t = makeTestCrm(), attr = t.attr("people", "linkedin"), base = t.record("Tom Okoro");
    render(<ValueView col={{ attr: attr.id }} row={{ record: { ...base, values: { ...base.values, [attr.id]: "javascript:alert(1)" } }, entry: null }} />, { wrapper: t.Wrapper });
    for (const a of Array.from(document.querySelectorAll("a"))) expect(a.getAttribute("href") ?? "").not.toMatch(/^\s*javascript:/i);
  });
});

describe("places and lists by keyboard", () => {
  it("offers towns while you type; Enter takes one, and what was typed can be kept", async () => {
    const t = makeTestCrm(), a = t.attr("companies", "primary_location");
    const one = edit(t, a, null), f = await screen.findByRole("combobox");
    type(f, "lon"); key(f, "Enter");
    expect(one.onCommit).toHaveBeenCalledWith({ city: "London", country: "GB" }, "down");
    cleanup();
    const two = edit(t, a, null), g = await screen.findByRole("combobox");
    type(g, "ash"); key(g, "ArrowUp"); key(g, "Enter");
    expect(two.onCommit).toHaveBeenCalledWith({ city: "Ash" }, "down");
  });
  it("up from the empty box reaches the list, and Backspace takes one away", async () => {
    const t = makeTestCrm(), { onCommit } = edit(t, t.attr("companies", "domains"), ["one.example", "two.example"]);
    const f = await screen.findByRole("textbox");
    key(f, "ArrowUp");
    expect(document.activeElement?.textContent).toBe("two.example");
    key(document.activeElement!, "Backspace");
    expect(document.activeElement).toBe(f);
    key(f, "Enter");
    expect(onCommit).toHaveBeenCalledWith(["one.example"], "down");
  });
});

describe("what arrives after the row", () => {
  it("next task: shows once tasks have loaded, in words, though the row itself hasn't changed", async () => {
    const t = makeTestCrm(), all = await t.backend.tasks({}), task = all.find((x) => !x.done && x.dueDate && x.recordIds.length)!;
    const record = (await Promise.all(["deals", "companies", "people"].map((o) => t.backend.records(t.object(o).id)))).flat().find((r) => task.recordIds.includes(r.id))!;
    const row = { record, entry: null }, col = { attr: "$next_task" as const };
    function Host() { const [, again] = useState(0); return <><button onClick={() => again((n) => n + 1)}>look again</button><ValueView col={col} row={row} /></>; }
    const { container } = render(<Host />, { wrapper: t.Wrapper });
    await t.flush();
    await waitFor(() => { fireEvent.click(screen.getByText("look again")); expect(container.querySelector("time")).toBeTruthy(); });
    expect(container.textContent).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  });
  it("next task: says what it is and when, and only when it's somebody else's record", async () => {
    const t = makeTestCrm(), all = await t.backend.tasks({}), people = await t.backend.records(t.object("people").id), team = t.attr("companies", "team");
    const company = (await t.backend.records(t.object("companies").id)).find((r) => ((r.values[team.id] ?? []) as string[]).length)!, person = people.find((r) => (company.values[team.id] as string[]).includes(r.id))!;
    const task = { ...all.find((x) => !x.done && x.dueDate)!, id: "next", title: "Send the final numbers", dueDate: "2099-01-05", recordIds: [person.id] };
    const y = new Date().getFullYear(), month = new Date().getMonth() === 5 ? 2 : 6, soon = { ...task, id: "soon", title: "Book the room", dueDate: `${y}-0${month}-15`, recordIds: [people.find((r) => r.id !== person.id && !(company.values[team.id] as string[]).includes(r.id))!.id] };
    vi.spyOn(t.backend, "tasks").mockResolvedValue([task, soon]);
    function Host() { const [, again] = useState(0); return <><button onClick={() => again((n) => n + 1)}>look again</button><p><ValueView col={{ attr: "$next_task" }} row={{ record: person, entry: null }} /></p><p><ValueView col={{ attr: "$next_task", via: [team.id] }} row={{ record: company, entry: null }} /></p></>; }
    const { container } = render(<Host />, { wrapper: t.Wrapper });
    await waitFor(() => { fireEvent.click(screen.getByText("look again")); expect(container.querySelectorAll("time")).toHaveLength(2); });
    const [own, linked] = [...container.querySelectorAll("p")].map((p) => p.textContent);
    expect(own).toMatch(/^Send the final numbers5 Jan 2099$/); expect(linked).toMatch(/^5 Jan 2099$/);
    expect(container.querySelector(".kck-next-what")!.getAttribute("title")).toBe("Send the final numbers");
    cleanup();
    // a day in this year leaves its year out beside a title: the cell is narrow
    const other = render(<ValueView col={{ attr: "$next_task" }} row={{ record: people.find((r) => r.id === soon.recordIds[0])!, entry: null }} />, { wrapper: t.Wrapper });
    await waitFor(() => expect(other.container.textContent).toBe(`Book the room15 ${month === 2 ? "Feb" : "Jun"}`));
  });
  it("a long text opens right on its cell, which was taller while the text was still in it", () => {
    const t = makeTestCrm(), a = t.attr("companies", "description"), words = "Independent hotels on the Cornish coast, with a spa and a small restaurant group.";
    const tall = (el: HTMLElement) => el.dataset.cell === undefined ? 30 : el.dataset.cell ? 32 : 88;
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) { return tall(this); });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) { return new DOMRect(100, 200, 160, tall(this)); });
    function Cell() {
      const ref = useRef<HTMLDivElement>(null), [on, open] = useState(false);
      return <div ref={ref} data-cell={on ? "open" : ""} data-testid="cell" onClick={() => open(true)}>{on ? <ValueEditor attr={a} value={words} autoFocus anchorRef={ref} onCommit={() => {}} onCancel={() => {}} /> : words}</div>;
    }
    render(<Cell />, { wrapper: t.Wrapper });
    fireEvent.click(screen.getByTestId("cell"));
    const panel = screen.getByRole("textbox").closest<HTMLElement>("[data-kpop]")!, placed = panel.style.top ? panel : panel.querySelector<HTMLElement>('[style*="top"]')!;
    expect(placed.style.top).toBe("200px");
  });
  it("Enter before the search has answered takes the match, and never makes anything", async () => {
    const t = makeTestCrm(), { onCommit } = edit(t, t.attr("deals", "associated_company"), null);
    const f = await screen.findByRole("combobox"), one = (await t.backend.records(t.object("companies").id))[0];
    type(f, one.name); key(f, "Enter");
    await waitFor(() => expect(onCommit).toHaveBeenCalled());
    expect(onCommit.mock.calls[0][0]).toEqual([one.id]);
  });
});
