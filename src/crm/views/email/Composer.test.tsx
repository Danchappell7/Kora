import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CrmRecord } from "../../../../supabase/functions/_shared/crm/types";
import { CrmError } from "../../data/backend";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { open as over } from "../../../lib/backCloses";
import { backCloses } from "../../../lib/backSteps";
import { OverlaysProvider, useOverlays } from "../../shell/overlays";
import { dock, type ComposeQuery } from "./drafts";
import { user, wordsIn } from "./testUser";

function Opener({ q }: { q: ComposeQuery }) { const o = useOverlays(); return <button type="button" onClick={() => o.compose(q)}>Write to them</button>; }
const show = (t: TestCrm, q: ComposeQuery) => render(<OverlaysProvider idle={false}><Opener q={q} /></OverlaysProvider>, { wrapper: t.Wrapper });
async function people(t: TestCrm, n: number, withEmail = true): Promise<CrmRecord[]> {
  const o = t.object("people"), a = t.attr("people", "email_addresses");
  const records = await t.backend.records(o.id);
  return records.filter((r) => !!(r.values[a.id] as string[] | undefined)?.length === withEmail).slice(0, n);
}
const mailOf = (t: TestCrm, r: CrmRecord) => (r.values[t.attr("people", "email_addresses").id] as string[])[0];
const open = async () => { await user.click(screen.getByText("Write to them")); return screen.findByRole("dialog", { name: /email|reply|hello/i }); };

beforeEach(() => { localStorage.clear(); dock.reset(); });
afterEach(() => { act(() => dock.reset()); });

describe("Composer", () => {
  it("fills the person in, sends with their details, and takes it back on Undo", async () => {
    const t = makeTestCrm(), [ann] = await people(t, 1), send = vi.spyOn(t.backend, "sendEmail"), cancel = vi.spyOn(t.backend, "cancelEmail");
    show(t, { recordIds: [ann.id], subject: "Hello", body: "Hi {{first_name}}" });
    const win = await open();
    await within(win).findByText(ann.name);
    await user.click(within(win).getByRole("button", { name: "Send" }));
    await waitFor(() => expect(send).toHaveBeenCalled());
    const m = send.mock.calls[0][0];
    expect(m).toMatchObject({ to: [mailOf(t, ann)], subject: "Hello", recordId: ann.id });
    expect(m.body).toBe(`Hi ${ann.name.split(" ")[0]}`);
    expect(m.holdMs).toBeGreaterThan(9_000); // counted on the server's clock, not this one
    expect(m.sendAt).toBeUndefined();
    await user.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(cancel).toHaveBeenCalled());
    const back = await screen.findByRole("dialog", { name: "Hello" });
    expect(wordsIn(within(back).getByLabelText("Message"))).toBe("Hi {{first_name}}");
  });

  it("asks before sending a blank where a value is missing", async () => {
    const t = makeTestCrm(), [ann] = await people(t, 1), send = vi.spyOn(t.backend, "sendEmail");
    show(t, { recordIds: [ann.id], subject: "Hello", body: "Hi {{no_such_thing}}" });
    const win = await open();
    await within(win).findByText(ann.name);
    await user.click(within(win).getByRole("button", { name: "Send" }));
    await within(win).findByRole("alertdialog");
    expect(send).not.toHaveBeenCalled();
    await user.click(within(win).getByRole("button", { name: "Send anyway" }));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  });

  it("opens again with the reason when it can't be sent", async () => {
    const t = makeTestCrm(), [ann] = await people(t, 1);
    show(t, { recordIds: [ann.id], subject: "Hello", body: "Hi there" });
    const win = await open();
    await within(win).findByText(ann.name);
    t.backend.failNext("sendEmail", new CrmError("CRM_LIMIT", "That mailbox has reached its limit for today."));
    await user.click(within(win).getByRole("button", { name: "Send" }));
    const back = await screen.findByRole("dialog", { name: "Hello" });
    await within(back).findByText(/reached its limit for today/);
    expect(wordsIn(within(back).getByLabelText("Message"))).toBe("Hi there");
  });

  it("sends one each to several people only after the review, with tokens left for each", async () => {
    const t = makeTestCrm(), who = await people(t, 3), mass = vi.spyOn(t.backend, "sendMass");
    show(t, { recordIds: who.map((r) => r.id), subject: "Hello", body: "Hi {{first_name}}" });
    const win = await open();
    await within(win).findByText("3 people");
    await user.click(within(win).getByRole("button", { name: "Review" }));
    await within(win).findByText("3 people get their own email");
    expect(mass).not.toHaveBeenCalled();
    await user.click(within(win).getByRole("button", { name: `Leave out ${who[1].name}` }));
    await user.click(within(win).getByRole("button", { name: "Send 2 emails" }));
    await waitFor(() => expect(mass).toHaveBeenCalledWith(expect.objectContaining({ body: "Hi {{first_name}}" }), [who[0].id, who[2].id]));
  });

  it("Escape tucks the window away without losing it; closing keeps the draft", async () => {
    const t = makeTestCrm(), [ann] = await people(t, 1);
    show(t, { recordIds: [ann.id] });
    const win = await open();
    user.write(await within(win).findByLabelText("Message"), "Half a thought");
    await user.type(within(win).getByLabelText("Message"), "{Escape}");
    expect(within(win).queryByLabelText("Message")).toBeNull();
    await user.click(within(win).getByTitle("Open"));
    expect(wordsIn(within(win).getByLabelText("Message"))).toBe("Half a thought");
    await user.click(within(win).getByRole("button", { name: "Close and keep the draft" }));
    await waitFor(() => expect(screen.queryByLabelText("Message")).toBeNull());
    await user.click(screen.getByText("Write to them"));
    await waitFor(() => expect(wordsIn(screen.getByLabelText("Message"))).toBe("Half a thought"));
    expect(screen.getByText(/Your draft from/)).toBeInTheDocument();
  });

  it("a tucked email leaves the keyboard to the page: ⌘↵ sends nothing, and letters are the page's again", async () => {
    const t = makeTestCrm(), [ann] = await people(t, 1), send = vi.spyOn(t.backend, "sendEmail"), pressed = vi.fn();
    show(t, { recordIds: [ann.id] });
    const from = screen.getByText("Write to them"), win = await open(), text = await within(win).findByLabelText("Message");
    user.write(text, "Dear Tom, the pri");
    window.addEventListener("keydown", pressed);
    fireEvent.keyDown(text, { key: "t" }); expect(pressed).not.toHaveBeenCalled(); // typing is typing
    await user.type(text, "{Escape}"); pressed.mockClear();
    expect(from).toHaveFocus();
    expect(screen.queryByRole("dialog")).toBeNull(); // a bar with its name on, not a window you're in
    const bar = screen.getByTitle("Open");
    for (const el of [from, bar]) {
      act(() => el.focus());
      fireEvent.keyDown(el, { key: "t" }); fireEvent.keyDown(el, { key: "Enter", metaKey: true }); fireEvent.keyDown(el, { key: "Enter", ctrlKey: true });
    }
    expect(pressed).toHaveBeenCalledTimes(6);
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(send).not.toHaveBeenCalled(); expect(screen.queryByRole("alert")).toBeNull();
    await user.click(bar); // and on from where it was
    expect(within(screen.getByRole("dialog")).getByLabelText("Message")).toHaveFocus();
    window.removeEventListener("keydown", pressed);
  });

  it("gives the keyboard back when it closes, and to the page itself when what they came from has gone", async () => {
    const t = makeTestCrm(), [ann] = await people(t, 1);
    show(t, { recordIds: [ann.id] });
    const from = screen.getByText("Write to them"), main = document.body.appendChild(Object.assign(document.createElement("main"), { id: "main", tabIndex: -1 }));
    let win = await open(); await within(win).findByLabelText("Message");
    await user.click(within(win).getByRole("button", { name: "Close and keep the draft" }));
    expect(from).toHaveFocus();
    // Back on a phone: the browser has let go of the keyboard by the time it closes
    win = await open(); await within(win).findByLabelText("Message");
    act(() => { (document.activeElement as HTMLElement).blur(); over[over.length - 1].close(); });
    expect(screen.queryByRole("dialog")).toBeNull(); expect(from).toHaveFocus();
    win = await open(); await within(win).findByLabelText("Message"); from.style.display = "none"; vi.spyOn(from, "focus").mockImplementation(() => { /* a browser won't, once it's hidden */ });
    await user.type(within(win).getByLabelText("Message"), "{Escape}");
    expect(main).toHaveFocus(); main.remove();
  });

  it("starts with what it's about when it's clear who it's to, and in the text once that's there or it's an answer", async () => {
    const t = makeTestCrm(), [ann] = await people(t, 1);
    const at = async (q: ComposeQuery) => { const { unmount } = show(t, q), win = await open(); await within(win).findByLabelText("Message"); const name = document.activeElement?.getAttribute("aria-label"); unmount(); act(() => dock.reset()); localStorage.clear(); return name; };
    expect(await at({ recordIds: [ann.id] })).toBe("Subject");
    expect(await at({ recordIds: [ann.id], subject: "Hello" })).toBe("Message");
    expect(await at({ recordIds: [ann.id], body: "Hi there" })).toBe("Message");
    expect(await at({ to: [mailOf(t, ann)], threadId: "thread-1" })).toBe("Message");
  });

  it("goes from the subject to the message with one Tab", async () => {
    const t = makeTestCrm(), [ann] = await people(t, 1); show(t, { recordIds: [ann.id] });
    const win = await open(); await within(win).findByLabelText("Message");
    const stops = [...win.querySelectorAll<HTMLElement>("input,textarea,button,[contenteditable=true]")].filter((e) => e.getAttribute("tabindex") !== "-1");
    expect(stops[stops.indexOf(within(win).getByLabelText("Subject")) + 1]).toBe(within(win).getByLabelText("Message"));
    expect(within(win).getByRole("button", { name: "Insert a value into subject" })).toBeInTheDocument(); // there for the mouse, and { opens it
  });

  it("on a phone Back is from the check to the writing, then closes it and keeps the draft, on the page they were on", async () => {
    window.history.pushState({}, "", "/crm/before");
    window.history.pushState({}, "", "/crm/o/people");
    const beat = () => act(async () => { await new Promise((r) => setTimeout(r, 60)); });
    const back = async () => { window.history.back(); await beat(); };
    const t = makeTestCrm(), who = await people(t, 2);
    act(() => backCloses(true));
    try {
      show(t, { recordIds: who.map((r) => r.id), subject: "Hello", body: "Hi {{first_name}}" });
      const win = await open();
      await within(win).findByText("2 people");
      await user.click(within(win).getByRole("button", { name: "Review" }));
      await within(win).findByText("2 people get their own email");
      await beat();
      await back();
      expect(wordsIn(within(win).getByLabelText("Message"))).toBe("Hi {{first_name}}");
      await back();
      expect(screen.queryByLabelText("Message")).toBeNull();
      expect(screen.getByText(/Draft kept/)).toBeInTheDocument();
      expect(window.location.pathname).toBe("/crm/o/people");
      await back();
      expect(window.location.pathname).toBe("/crm/before");
    } finally { act(() => backCloses(false)); window.history.replaceState({}, "", "/"); }
  });

  it("without the setup says what's missing and keeps the text", async () => {
    const t = makeTestCrm({ functions: false }), [ann] = await people(t, 1);
    show(t, { recordIds: [ann.id], subject: "Hello", body: "Hi" });
    const win = await open();
    expect(await within(win).findByText(/switch on once setup is finished/)).toBeInTheDocument();
    await user.click(within(win).getByRole("button", { name: "Send" }));
    expect(within(win).getByText(/Your draft is kept until then/)).toBeInTheDocument();
    expect(wordsIn(within(win).getByLabelText("Message"))).toBe("Hi");
  });

  it("starts at To when there's nobody yet, and keeps who was typed when it's closed", async () => {
    const t = makeTestCrm();
    show(t, {});
    const win = await open();
    const to = within(win).getByRole("combobox", { name: "To" });
    await waitFor(() => expect(to).toHaveFocus());
    fireEvent.change(to, { target: { value: "new.person@acme.test" } });
    fireEvent.keyDown(to, { key: "," });
    await within(win).findByText("new.person@acme.test");
    await user.click(within(win).getByRole("button", { name: "Close and keep the draft" }));
    expect(JSON.parse(localStorage.getItem("kanbo-crm-drafts")!)).toEqual([expect.objectContaining({ to: [expect.objectContaining({ email: "new.person@acme.test" })] })]);
  });

  it("puts a name to a bare address when the CRM knows it", async () => {
    const t = makeTestCrm(), [ann] = await people(t, 1);
    show(t, { to: [mailOf(t, ann)], subject: "Hello", body: "Hi {{first_name}}" });
    const win = await open();
    expect(await within(win).findByRole("button", { name: `Remove ${ann.name}` })).toBeInTheDocument();
  });

  it("an empty detail can be given words to use instead, without typing any braces", async () => {
    const t = makeTestCrm(), [ann] = await people(t, 1), send = vi.spyOn(t.backend, "sendEmail");
    show(t, { recordIds: [ann.id], subject: "Hello", body: "Hi {{no_such_thing}}!" });
    const win = await open();
    await within(win).findByText(ann.name);
    await user.click(within(win).getByRole("button", { name: "Send" }));
    await user.type(await within(win).findByLabelText(/Say this when No such thing is empty/), "you all");
    await user.click(within(win).getByRole("button", { name: "Use this" }));
    expect(wordsIn(within(win).getByLabelText("Message"))).toBe("Hi {{no_such_thing|you all}}!");
    await user.click(within(win).getByRole("button", { name: "Send" }));
    await waitFor(() => expect(send).toHaveBeenCalledWith(expect.objectContaining({ body: "Hi you all!" })));
  });

  it("Start again on a found draft can be taken back", async () => {
    const t = makeTestCrm(), [ann] = await people(t, 1);
    show(t, { recordIds: [ann.id] });
    let win = await open();
    user.write(await within(win).findByLabelText("Message"), "Half a thought");
    await user.click(within(win).getByRole("button", { name: "Close and keep the draft" }));
    win = await open();
    await user.click(within(win).getByRole("button", { name: "Start again" }));
    expect(wordsIn(within(win).getByLabelText("Message"))).toBe("");
    await user.click(await screen.findByRole("button", { name: "Undo" }));
    expect(wordsIn(within(win).getByLabelText("Message"))).toBe("Half a thought");
  });
});
