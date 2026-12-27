import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CrmRecord, Sequence } from "../../../../supabase/functions/_shared/crm/types";
import { DEFAULT_SEQUENCE_SETTINGS } from "../../../../supabase/functions/_shared/crm/sequence";
import { CrmError } from "../../data/backend";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { OverlaysProvider } from "../../shell/overlays";
import { EnrollDialog } from "./EnrollDialog";
import { SequencesPage } from "./SequencesPage";
import { user, wordsIn } from "../email/testUser";

const STEPS = [{ id: "a", delayDays: 0, subject: "Hello", body: "Hi {{first_name|there}}", reply: false }, { id: "b", delayDays: 3, subject: "", body: "Any thoughts?", reply: true }];
/** a sequence saved before the page opens */
async function given(publish: boolean): Promise<{ t: TestCrm; s: Sequence }> {
  const t = makeTestCrm();
  let s = await t.backend.saveSequence({ name: "Test run", steps: STEPS, settings: DEFAULT_SEQUENCE_SETTINGS, access: { workspace: 2, members: {} }, enabled: false });
  if (publish) s = await t.backend.publishSequence(s.id);
  return { t, s };
}
const page = (t: TestCrm, id?: string, tab?: "people" | "settings") => render(<OverlaysProvider idle={false}><SequencesPage route={{ page: "sequences", ...(id ? { id } : {}), ...(tab ? { tab } : {}) }} /></OverlaysProvider>, { wrapper: t.Wrapper });
const ready = async (t: TestCrm, s: Sequence) => { await act(async () => { await t.engine().reloadModel(); }); await screen.findByDisplayValue(s.name); };
const people = async (t: TestCrm) => t.backend.records(t.object("people").id);
const mail = (t: TestCrm, r: CrmRecord) => (r.values[t.attr("people", "email_addresses").id] as string[] | undefined)?.[0];
beforeEach(() => localStorage.clear());

describe("two people in one sequence", () => {
  const now = (t: TestCrm, s: Sequence) => t.backend.bootSync(t.workspaceId).sequences.find((x) => x.id === s.id)!;
  /** a teammate saves straight to the database: nothing tells this page */
  const teammate = async (t: TestCrm, s: Sequence, p: Partial<Sequence>) => {
    const read = vi.spyOn(t.engine(), "reloadModel").mockResolvedValue(undefined);
    await t.backend.saveSequence({ id: s.id, ...p });
    await act(async () => { await new Promise((r) => { setTimeout(r, 300); }); });
    read.mockRestore();
  };
  const step = (i: number, p: Partial<Sequence["steps"][number]>) => STEPS.map((x, n) => (n === i ? { ...x, ...p } : x));

  it("saves one's words without putting back what the other has changed, and shows both", async () => {
    const { t, s } = await given(false);
    page(t, s.id); await ready(t, s);
    await teammate(t, s, { name: "Win back", steps: step(0, { subject: "Dana's subject" }) });
    user.write(screen.getByLabelText("Text of email 2"), "Sam's words");
    await waitFor(() => expect(now(t, s).steps[1].body).toBe("Sam's words"), { timeout: 3000 });
    expect(now(t, s)).toMatchObject({ name: "Win back", steps: [{ subject: "Dana's subject", body: STEPS[0].body }, { delayDays: 3 }] });
    await waitFor(() => expect(screen.getByLabelText("Subject of email 1")).toHaveValue("Dana's subject"));
    expect(screen.getByLabelText("Sequence name")).toHaveValue("Win back");
    expect(wordsIn(screen.getByLabelText("Text of email 2"))).toBe("Sam's words");
    expect(screen.getByText("Someone else changed “Win back”. You're seeing the latest.")).toBeInTheDocument();
    await screen.findByText("Saved");
  });
  it("asks when both changed the same thing, saves nothing over it until then, and either choice can be had", async () => {
    const { t, s } = await given(false);
    page(t, s.id); await ready(t, s);
    await teammate(t, s, { steps: step(1, { body: "Dana's words", delayDays: 5 }) });
    user.write(screen.getByLabelText("Text of email 2"), "Sam's words");
    expect(await screen.findByText(/^Someone else changed email 2 at the same time\. What's here isn't saved until you choose\.$/, {}, { timeout: 3000 })).toBeInTheDocument();
    expect(now(t, s).steps[1].body).toBe("Dana's words");
    await user.click(screen.getByRole("button", { name: "Choose" }));
    expect(screen.getByRole("button", { name: "Keep mine" })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Use theirs" }));
    expect(wordsIn(screen.getByLabelText("Text of email 2"))).toBe("Dana's words");
    expect(screen.queryByRole("button", { name: "Keep mine" })).toBeNull();
    await screen.findByText("Saved");
    // second thoughts: only what was mine comes back
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(now(t, s).steps[1]).toMatchObject({ body: "Sam's words", delayDays: 5 }), { timeout: 3000 });
  });
  it("shows a teammate's change as soon as the setup is read again, even with something of mine waiting", async () => {
    const { t, s } = await given(false);
    page(t, s.id); await ready(t, s);
    t.backend.failNext("saveSequence", new CrmError("OFFLINE", "You're offline."));
    user.write(screen.getByLabelText("Text of email 2"), "Sam's words");
    await screen.findByText(/You're offline/, {}, { timeout: 3000 });
    await act(async () => { await t.backend.saveSequence({ id: s.id, steps: step(0, { subject: "Dana's subject" }) }); });
    await waitFor(() => expect(screen.getByLabelText("Subject of email 1")).toHaveValue("Dana's subject"), { timeout: 3000 });
    await waitFor(() => expect(now(t, s).steps.map((x) => x.subject + x.body)).toEqual([`Dana's subject${STEPS[0].body}`, "Sam's words"]));
  });
  it("never publishes a change nobody here has seen", async () => {
    const { t, s } = await given(true), publish = vi.spyOn(t.backend, "publishSequence");
    page(t, s.id); await ready(t, s);
    user.write(screen.getByLabelText("Text of email 2"), "Sam's words");
    await waitFor(() => expect(now(t, s).steps[1].body).toBe("Sam's words"), { timeout: 3000 });
    await teammate(t, s, { steps: [{ ...STEPS[0], subject: "Dana's subject" }, { ...STEPS[1], body: "Sam's words" }] });
    await user.click(await screen.findByRole("button", { name: "Publish changes" }));
    const dialog = await screen.findByRole("dialog"), go = within(dialog).getByRole("button", { name: "Publish" });
    await user.click(go);
    expect(await within(dialog).findByText("Someone else changed this a moment ago, so nothing was published. Look it over, then publish.")).toBeInTheDocument();
    expect(within(dialog).getByText("Email 1: new subject")).toBeInTheDocument();
    expect(publish).not.toHaveBeenCalled();
    await user.click(go);
    await waitFor(() => expect(now(t, s).published!.steps.map((x) => x.subject + x.body)).toEqual([`Dana's subject${STEPS[0].body}`, "Sam's words"]));
  });
  it("leaving with a choice still to make loses nothing without saying so", async () => {
    const { t, s } = await given(false), { Wrapper } = t;
    const both = (there: boolean) => <Wrapper><OverlaysProvider idle={false}>{there && <SequencesPage route={{ page: "sequences", id: s.id }} />}</OverlaysProvider></Wrapper>;
    const { rerender } = render(both(true)); await ready(t, s);
    await teammate(t, s, { steps: step(1, { body: "Dana's words" }) });
    user.write(screen.getByLabelText("Text of email 2"), "Sam's words");
    rerender(both(false));
    expect(await screen.findByText("Someone else changed email 2 of “Test run” at the same time, so what you wrote isn't saved.", {}, { timeout: 3000 })).toBeInTheDocument();
    expect(now(t, s).steps[1].body).toBe("Dana's words");
    await user.click(screen.getByRole("button", { name: "Save mine" }));
    await waitFor(() => expect(now(t, s).steps[1].body).toBe("Sam's words"));
  });
  it("looking at what's saved is only that: the whole setup isn't read again for it", async () => {
    const { t, s } = await given(false);
    page(t, s.id); await ready(t, s);
    const again = vi.spyOn(t.engine() as unknown as { scheduleModel(ms: number): void }, "scheduleModel"), { backend } = t.engine();
    await act(async () => { await backend.saveSequence({ id: s.id }); });
    expect(again).not.toHaveBeenCalledWith(0);
    await act(async () => { await backend.saveSequence({ id: s.id, name: "Another name" }); });
    expect(again).toHaveBeenCalledWith(0);
  });
  it("bringing back a deleted email leaves what a teammate has changed since", async () => {
    const { t, s } = await given(false);
    page(t, s.id); await ready(t, s);
    await user.click(screen.getByRole("button", { name: "More for email 2" }));
    await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
    await waitFor(() => expect(now(t, s).steps).toHaveLength(1), { timeout: 3000 });
    await act(async () => { await t.backend.saveSequence({ id: s.id, steps: [{ ...STEPS[0], subject: "Dana's subject" }] }); });
    await waitFor(() => expect(screen.getByLabelText("Subject of email 1")).toHaveValue("Dana's subject"), { timeout: 3000 });
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(now(t, s).steps.map((x) => x.subject + x.body)).toEqual([`Dana's subject${STEPS[0].body}`, STEPS[1].body]), { timeout: 3000 });
  });
});

describe("the editor", () => {
  it("saves as you type, tells what changed since publishing, and publishes the last word", async () => {
    const { t, s } = await given(true), save = vi.spyOn(t.backend, "saveSequence");
    page(t, s.id); await ready(t, s);
    expect(screen.queryByRole("button", { name: "Publish changes" })).toBeNull();
    user.write(screen.getByLabelText("Text of email 2"), "Shall we talk?");
    // published before the autosave has had its turn: it still goes out as typed
    await user.click(screen.getByRole("button", { name: "Publish changes" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Email 2: new wording")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Publish" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Publish changes" })).toBeNull());
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ id: s.id, steps: expect.arrayContaining([expect.objectContaining({ body: "Shall we talk?" })]) }));
    expect(t.backend.bootSync(t.workspaceId).sequences.find((x) => x.id === s.id)!.published!.steps[1].body).toBe("Shall we talk?");
  });
  it("keeps what's typed when saving fails", async () => {
    const { t, s } = await given(false);
    page(t, s.id); await ready(t, s);
    t.backend.failNext("saveSequence", new CrmError("OFFLINE", "You're offline."));
    user.write(screen.getByLabelText("Text of email 1"), "Not lost");
    await screen.findByText(/You're offline/, {}, { timeout: 3000 });
    expect(wordsIn(screen.getByLabelText("Text of email 1"))).toBe("Not lost");
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByText("Saved");
  });
  it("won't publish an email with no text, and says which", async () => {
    const { t, s } = await given(false), publish = vi.spyOn(t.backend, "publishSequence");
    page(t, s.id); await ready(t, s);
    user.write(screen.getByLabelText("Text of email 2"), "");
    await user.click(screen.getByRole("button", { name: "Publish" }));
    expect((await screen.findAllByText("Email 2 has no text.")).length).toBeGreaterThan(0);
    expect(publish).not.toHaveBeenCalled();
  });
  it("deleting an email can be undone, and the first one always starts the conversation", async () => {
    const { t, s } = await given(false);
    page(t, s.id); await ready(t, s);
    await user.click(screen.getByRole("button", { name: "More for email 1" }));
    await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
    expect(screen.queryByLabelText("Text of email 2")).toBeNull();
    expect(screen.getByLabelText("Subject of email 1")).toBeInTheDocument(); // was a reply: now needs its own subject
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(wordsIn(screen.getByLabelText("Text of email 2"))).toBe("Any thoughts?");
  });
});

describe("adding people", () => {
  it("leaves out who can't be written to, says why, and adds the rest", async () => {
    const { t, s } = await given(true), all = await people(t);
    const can = all.filter((r) => mail(t, r)).slice(0, 2);
    const nameId = t.backend.bootSync(t.workspaceId).attributes.find((a) => a.objectId === t.object("people").id && a.type === "name")!.id;
    const noMail = (await t.backend.saveRecords(t.object("people").id, [{ values: { [nameId]: { first: "Nomail", last: "Smith", full: "Nomail Smith" } } }])).saved[0];
    const enroll = vi.spyOn(t.backend, "enroll");
    render(<OverlaysProvider idle={false}><EnrollDialog recordIds={[...can.map((r) => r.id), noMail.id]} sequenceId={s.id} onClose={() => undefined} /></OverlaysProvider>, { wrapper: t.Wrapper });
    await act(async () => { await t.engine().reloadModel(); });
    expect(await screen.findByText("No email address")).toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: "Add 2 people" }));
    await waitFor(() => expect(enroll).toHaveBeenCalledWith(s.id, can.map((r) => r.id), expect.any(String)));
    const result = await screen.findByRole("dialog", { name: "Added" });
    expect(within(result).getByText("2 people added")).toBeInTheDocument();
    expect(within(result).getByText("No email address")).toBeInTheDocument();
  });
});

describe("⌘↵ in Add to a sequence", () => {
  it("adds them, from a field or a button, and only once there's someone to add", async () => {
    const { t, s } = await given(true), who = (await people(t)).filter((r) => mail(t, r))[0], enroll = vi.spyOn(t.backend, "enroll"), closed = vi.fn();
    render(<OverlaysProvider idle={false}><EnrollDialog recordIds={[who.id]} onClose={closed} /></OverlaysProvider>, { wrapper: t.Wrapper });
    await act(async () => { await t.engine().reloadModel(); });
    const which = await screen.findByRole("combobox", { name: "Sequence" });
    fireEvent.change(which, { target: { value: "" } });
    fireEvent.change(which, { target: { value: s.id } });
    const add = await screen.findByRole("button", { name: "Add 1 person" });
    act(() => screen.getByRole("button", { name: "Cancel" }).focus());
    fireEvent.keyDown(screen.getByRole("button", { name: "Cancel" }), { key: "Enter" }); expect(enroll).not.toHaveBeenCalled(); // that's Cancel's own
    fireEvent.keyDown(which, { key: "Enter", metaKey: true });
    expect(add).toBeInTheDocument();
    await waitFor(() => expect(enroll).toHaveBeenCalledTimes(1)); expect(enroll.mock.calls[0].slice(0, 2)).toEqual([s.id, [who.id]]);
    await waitFor(() => expect(closed).toHaveBeenCalled());
  });
  it("does nothing while nobody can be added", async () => {
    const { t, s } = await given(true), enroll = vi.spyOn(t.backend, "enroll"), none = (await t.backend.saveRecords(t.object("people").id, [{ values: { [t.attr("people", "name").id]: { first: "Nomail", last: "Smith", full: "Nomail Smith" } } }])).saved[0];
    render(<OverlaysProvider idle={false}><EnrollDialog recordIds={[none.id]} sequenceId={s.id} onClose={() => undefined} /></OverlaysProvider>, { wrapper: t.Wrapper });
    await act(async () => { await t.engine().reloadModel(); });
    await screen.findByText("No email address");
    fireEvent.keyDown(screen.getByRole("button", { name: "Cancel" }), { key: "Enter", ctrlKey: true });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(enroll).not.toHaveBeenCalled();
  });
});

describe("the people in it", () => {
  it("pauses one, and puts them back if that didn't save", async () => {
    const { t, s } = await given(true), who = (await people(t)).filter((r) => mail(t, r))[0], box = t.backend.bootSync(t.workspaceId).mailboxes.find((m) => m.enabled)!;
    await t.backend.enroll(s.id, [who.id], box.id);
    page(t, s.id, "people"); await ready(t, s);
    t.backend.failNext("updateEnrollment", new CrmError("OFFLINE", "You're offline."));
    await user.click(await screen.findByRole("button", { name: `More for ${who.name}` }));
    await user.click(await screen.findByRole("menuitem", { name: "Pause" }));
    await screen.findByText("You're offline.");
    await user.click(screen.getByRole("button", { name: `More for ${who.name}` }));
    await user.click(await screen.findByRole("menuitem", { name: "Pause" }));
    const row = screen.getByRole("button", { name: `More for ${who.name}` }).closest("tr")!;
    await waitFor(() => expect(within(row).getByText("Paused")).toBeInTheDocument());
  });
});

describe("the list", () => {
  it("starts from a starter, and shows results for the ones there are", async () => {
    const t = makeTestCrm(), save = vi.spyOn(t.backend, "saveSequence");
    page(t);
    await user.click(screen.getByRole("button", { name: "New sequence" }));
    const sheet = await screen.findByRole("dialog", { name: "New sequence" });
    await user.click(within(sheet).getByText("Gone quiet"));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ name: "Gone quiet", enabled: false, steps: [expect.objectContaining({ reply: false }), expect.objectContaining({ reply: true })] })));
    await waitFor(() => expect(window.location.pathname).toMatch(/\/crm\/sequences\/.+/));
  });
});

describe("before anything goes out", () => {
  it("offers to fill in a starter's gaps first, and takes you to the words", async () => {
    const { t, s } = await given(false);
    page(t, s.id); await ready(t, s);
    user.write(screen.getByLabelText("Text of email 2"), "Look at [the link] today");
    await user.click(screen.getByRole("button", { name: "Publish" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("button", { name: "Publish anyway" })).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Fill it in" }));
    await waitFor(() => expect(window.getSelection()?.toString()).toBe("[the link]"));
  });
  it("can go back to what's live, and undo that", async () => {
    const { t, s } = await given(true);
    page(t, s.id); await ready(t, s);
    user.write(screen.getByLabelText("Text of email 2"), "Worse words");
    await user.click(screen.getByRole("button", { name: "Publish changes" }));
    await user.click(await screen.findByRole("button", { name: "Go back to what's live" }));
    expect(wordsIn(screen.getByLabelText("Text of email 2"))).toBe("Any thoughts?");
    await user.click(await screen.findByRole("button", { name: "Undo" }));
    expect(wordsIn(screen.getByLabelText("Text of email 2"))).toBe("Worse words");
  });
  it("says a mailbox is needed on the first screen, not at the last step", async () => {
    const { t } = await given(false), boot = t.backend.boot.bind(t.backend);
    vi.spyOn(t.backend, "boot").mockImplementation(async (w) => ({ ...(await boot(w)), mailboxes: [] }));
    page(t);
    await act(async () => { await t.engine().reloadModel(); });
    await user.click(await screen.findByRole("button", { name: "Connect" }));
    expect(await screen.findByRole("dialog", { name: "Connect a mailbox" })).toBeInTheDocument();
  });
});

describe("someone who's away", () => {
  it("says until when, and can be sent to anyway", async () => {
    const { t, s } = await given(true), who = (await people(t)).filter((r) => mail(t, r))[0], box = t.backend.bootSync(t.workspaceId).mailboxes.find((m) => m.enabled)!;
    const [e] = (await t.backend.enroll(s.id, [who.id], box.id)).enrolled, until = new Date(Date.now() + 9 * 86_400_000);
    let now = { ...e, awayUntil: until.toISOString().slice(0, 10) as string | null };
    vi.spyOn(t.backend, "enrollments").mockImplementation(async () => [now]);
    const update = vi.spyOn(t.backend, "updateEnrollment").mockImplementation(async () => (now = { ...now, awayUntil: null }));
    page(t, s.id, "people"); await ready(t, s);
    expect(await screen.findByText(new RegExp(`Away until ${until.getUTCDate()} `))).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: `Send to ${who.name} anyway` }));
    expect(update).toHaveBeenCalledWith(e.id, "active");
    await waitFor(() => expect(screen.queryByText(/Away until/)).toBeNull());
  });
  it("the switch is on unless it's turned off, and turning it off is a change to publish", async () => {
    const { t, s } = await given(true);
    page(t, s.id, "settings"); await ready(t, s);
    const toggle = screen.getByRole("switch", { name: /Wait while someone's away/ });
    expect(toggle).toBeChecked();
    await user.click(toggle);
    await user.click(await screen.findByRole("button", { name: "Publish changes" }));
    expect(await screen.findByText("Carries on while someone's away")).toBeInTheDocument();
  });
});

describe("sending for a teammate", () => {
  const lend = async (t: TestCrm) => {
    const b = t.backend.bootSync(t.workspaceId), mate = b.members.find((m) => m.id !== b.me.id && m.role !== "guest")!, mine = b.mailboxes.find((m) => m.enabled && m.userId === b.me.id)!;
    const theirs = { ...mine, id: "lent", userId: mate.id, address: "mate@us.test", senders: [b.me.id], signature: "Their sign-off", signatures: [], defaultSignature: null, sendAs: [] }, boot = t.backend.boot.bind(t.backend);
    vi.spyOn(t.backend, "boot").mockImplementation(async (w) => { const x = await boot(w); return { ...x, mailboxes: [mine, theirs] }; });
    return { mate, theirs };
  };
  it("offers their mailbox beside mine, and signs with their name", async () => {
    const { t, s } = await given(true), { mate } = await lend(t), who = (await people(t)).filter((r) => mail(t, r))[0], enroll = vi.spyOn(t.backend, "enroll").mockResolvedValue({ enrolled: [], skipped: [] });
    render(<OverlaysProvider idle={false}><EnrollDialog recordIds={[who.id]} sequenceId={s.id} onClose={() => undefined} /></OverlaysProvider>, { wrapper: t.Wrapper });
    await act(async () => { await t.engine().reloadModel(); });
    const from = await screen.findByRole("combobox", { name: "Send from" });
    expect(within(from).getByRole("group", { name: "Send as a teammate" })).toBeInTheDocument();
    fireEvent.change(from, { target: { value: "lent" } });
    expect(screen.getByText(new RegExp(`from ${mate.name.split(" ")[0]}'s mailbox`))).toBeInTheDocument();
    expect(screen.getAllByText("Their sign-off").length).toBeGreaterThan(0);
    await user.click(screen.getByRole("button", { name: "Add 1 person" }));
    await waitFor(() => expect(enroll).toHaveBeenCalledWith(s.id, [who.id], "lent"));
  });
  it("says why it stopped when the mailbox isn't shared any more", async () => {
    const { t, s } = await given(true), who = (await people(t)).filter((r) => mail(t, r))[0], box = t.backend.bootSync(t.workspaceId).mailboxes.find((m) => m.enabled)!;
    const [e] = (await t.backend.enroll(s.id, [who.id], box.id)).enrolled;
    vi.spyOn(t.backend, "enrollments").mockResolvedValue([{ ...e, status: "paused", nextAt: null, error: "Ana's mailbox isn't shared with you any more." }]);
    page(t, s.id, "people"); await ready(t, s);
    expect(await screen.findByText("Ana's mailbox isn't shared with you any more.")).toBeInTheDocument();
  });
});

describe("templates and publishing", () => {
  it("puts one of your email templates in an email, formatting and all, and can take it back", async () => {
    const { t, s } = await given(false), tpl = await t.backend.saveEmailTemplate({ name: "Nudge", subject: "Any news?", body: "Hi there", html: "<p>Hi <b>there</b></p>", shared: true });
    vi.spyOn(t.backend, "emailTemplates").mockResolvedValue([tpl]);
    page(t, s.id); await ready(t, s);
    await user.click(screen.getByRole("button", { name: "Use a template in email 1" }));
    await user.click(await screen.findByRole("menuitem", { name: /Nudge/ }));
    expect(screen.getByLabelText("Text of email 1").innerHTML).toMatch(/<(b|strong)>there/);
    expect(screen.getByLabelText("Subject of email 1")).toHaveValue("Any news?");
    await user.click(await screen.findByRole("button", { name: "Undo" }));
    expect(wordsIn(screen.getByLabelText("Text of email 1"))).toBe("Hi {{first_name|there}}");
    expect(screen.getByLabelText("Subject of email 1")).toHaveValue("Hello");
  });
  it("says that people a teammate added wait until that teammate has looked", async () => {
    const { t, s } = await given(true), who = (await people(t)).filter((r) => mail(t, r)).slice(0, 2), b = t.backend.bootSync(t.workspaceId), box = b.mailboxes.find((m) => m.enabled)!;
    const { enrolled } = await t.backend.enroll(s.id, who.map((r) => r.id), box.id);
    vi.spyOn(t.backend, "enrollments").mockResolvedValue([enrolled[0], { ...enrolled[1], userId: b.members.find((m) => m.id !== b.me.id)!.id }]);
    page(t, s.id); await ready(t, s);
    user.write(screen.getByLabelText("Text of email 2"), "New words");
    await user.click(screen.getByRole("button", { name: "Publish changes" }));
    expect(await screen.findByText(/1 person you added is part way through\. They get the new version/)).toHaveTextContent(/1 person Maya added waits until Maya agrees to the new version\./);
  });
});
