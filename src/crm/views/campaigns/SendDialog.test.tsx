/* The last step: a lot of people are one press away. It says the true number, sends once, and never leaves anybody unsure whether it went. */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Content } from "../../../../supabase/functions/_shared/campaigns/types";
import { loadAllChunks } from "../../../lib/lazyLoad";
import { CrmError } from "../../data/backend";
import { user } from "../email/testUser";
import { everybody, openPage, wait, type TestPage } from "./testPage";

vi.mock("./Designer", () => ({
  Designer: ({ content, onChange, aside, focusBlock }: { content: Content; onChange(c: Content, what: string): void; aside?: React.ReactNode; focusBlock?: string | null }) => (
    <div data-testid="designer" data-focus={String(focusBlock)}><button onClick={() => onChange({ ...content, design: { ...content.design, blocks: (content.design?.blocks ?? []).slice(1) } as Content["design"] }, "deleting a block")}>Delete a block</button>{aside}</div>
  ),
}));
vi.mock("./Preview", async (real) => ({ ...(await real<object>()), EmailThumb: () => null, EmailPreview: () => <i data-testid="preview" />, PreviewSheet: () => null }));

let N = 0;      // who gets it, as the sample has it
beforeAll(async () => { await loadAllChunks(); N = await everybody(); }, 60_000);
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); window.history.replaceState({}, "", "/"); });
const OFF = new CrmError("OFFLINE", "You’re offline.");
const box = () => within(screen.getByRole("dialog"));
const row = (id: string) => document.querySelector<HTMLElement>(`[data-row="${id}"]`)!;
const fact = (name: string) => within(screen.getByRole("dialog")).getByText(name, { selector: "dt" }).closest("div")!;
const last = async () => { await screen.findByTestId("designer"); await user.click(screen.getByRole("button", { name: "Send…" })); };
const go = (words: string | RegExp = `Send to ${N} people`) => screen.findByRole("button", { name: words });
const nothing = (p: TestPage) => expect(p.one(8).c).toMatchObject({ status: "draft", sendAt: null, expected: null });
const mark = (p: TestPage) => localStorage.getItem(`kanbo.crm.campaign-sending.${p.me}.8`);
/** only the clock moves: what waits, waits as long as ever */
const later = (ms: number) => { const at = Date.now() + ms; vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(at); };
/** somebody new, who has agreed */
const somebody = (p: TestPage, n = 1) => { for (let i = 0; i < n; i++) { const c = structuredClone([...p.st.contacts.values()].find((x) => x.state === "ok" && x.consents.get(1)?.status === "subscribed" && !p.t.backend.space.unsubscribes.has(x.email))!), id = 9000 + p.st.contacts.size; Object.assign(c, { id, email: `new${id}@acme.example` }); p.st.contacts.set(id, c); p.st.byEmail.set(c.email, id); } };

describe("what it says first", () => {
  it("saves, asks the server, and shows how many, who, from whom, who's left out and why, and when it's finished", async () => {
    const p = openPage("/campaigns/8"), order: string[] = [];
    for (const m of ["mktSaveCampaign", "mktCheck"] as const) { const real = p.t.backend[m].bind(p.t.backend) as (...a: unknown[]) => Promise<never>; vi.spyOn(p.t.backend, m).mockImplementation((...a: unknown[]) => { order.push(m); return real(...a); }); }
    await screen.findByTestId("designer"); await user.click(row("subject")); fireEvent.change(screen.getByRole("textbox", { name: "Subject" }), { target: { value: "A last word, {{first_name|friend}}" } });
    await user.click(screen.getByRole("button", { name: "Send…" })); await go();
    expect(order).toEqual(["mktSaveCampaign", "mktCheck"]); expect(p.one(8).c.subject).toBe("A last word, {{first_name|friend}}");
    const facts = Object.fromEntries([...document.querySelectorAll(".kcm-facts > div")].map((x) => [x.querySelector("dt")!.textContent, x.querySelector("dd")!.textContent]));
    expect(screen.getByRole("dialog", { name: "Ready to send" })).toHaveTextContent(`${N} people get this email`);
    expect(facts.Subject).toContain("A last word, friend"); expect(facts.From).toContain("hello@news.northwind-studio.example. Replies go to hello@northwind-studio.example"); expect(facts.To).toBe("Everyone");
    expect(facts["Left out"]).toMatch(/\d+ people have unsubscribed/); expect(facts["Left out"]).toMatch(/never agreed/);
    expect(facts.Finished).toMatch(/^(Today|Tomorrow) at \d\d:\d\d/); expect(facts["This month"]).toMatch(/more emails can go this month after this one and the [\d,]+ already waiting to go/);
    nothing(p); expect(mark(p)).toBeNull();
  });
  it("isn't ready: each thing in the way, with the way to it, and no button that sends", async () => {
    openPage("/campaigns/7"); await last();
    expect(await box().findByText(/things are in the way\. Nothing has been sent\./)).toBeInTheDocument();
    expect(box().queryByRole("button", { name: /^(Send to|Schedule)/ })).toBeNull();
    await user.click(box().getByRole("button", { name: "Show me: Write a subject." }));
    expect(screen.queryByRole("dialog")).toBeNull(); await screen.findByRole("textbox", { name: "Subject" });
    await wait(80); expect(row("subject")).toHaveFocus();
  });
  it("nothing in the email yet goes to its line, and nothing there leads nowhere", async () => {
    openPage("/campaigns/7"); await last(); await user.click(await box().findByRole("button", { name: /^Show me: There’s nothing in the email yet/ }));
    await waitFor(() => expect(row("design")).toHaveFocus()); expect(row("design")).toHaveAttribute("aria-expanded", "true"); expect(screen.queryByRole("button", { name: /^Show me/ })).toBeNull();
  });
  it("a problem in one block goes to that block; any other lets go of it, for the list to be there", async () => {
    let block!: { id: string };
    openPage("/campaigns/8", {}, (st) => { const c = st.campaigns.get(8)!.c; c.subject = ""; c.design = structuredClone(c.design); block = Object.assign(c.design!.blocks.find((b) => b.type === "button")!, { url: "" }); }); await last();
    await user.click(await box().findByRole("button", { name: /^Show me: The button/ })); await waitFor(() => expect(screen.getByTestId("designer")).toHaveAttribute("data-focus", block.id));
    await user.click(screen.getByRole("button", { name: "Send…" })); await user.click(await box().findByRole("button", { name: "Show me: Write a subject." }));
    await waitFor(() => expect(row("subject")).toHaveFocus()); expect(screen.getByTestId("designer")).toHaveAttribute("data-focus", "");
  });
  it("in an email made of code it's for “To finish” to take the keys, when that has a box for it; anything else is said in its line", async () => {
    openPage("/campaigns/8", {}, (st) => { Object.assign(st.campaigns.get(8)!.c, { design: null, html: '<p>Come in, all of you, on Friday from ten until late</p><a href="#">Book a class</a><a href="https://northwind.example/unsubscribe">Leave</a>' }); }); await last();
    await user.click(await box().findByRole("button", { name: /^Show me: The link “Book a class” doesn’t go anywhere yet/ })); await waitFor(() => expect(screen.getByTestId("designer")).toHaveAttribute("data-focus", "")); await act(() => wait(80));
    expect(row("design")).toHaveAttribute("aria-expanded", "true"); expect(row("design")).not.toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Send…" })); await user.click(await box().findByRole("button", { name: /^Show me: The link “Leave” isn’t our way/ }));
    await waitFor(() => expect(row("design")).toHaveFocus()); expect(screen.getByTestId("designer")).toHaveAttribute("data-focus", "null");
  });
  it("nobody would get it", async () => {
    const p = openPage("/campaigns/8"); p.one(8).c.audience = { include: [{ rules: { join: "and", items: [{ field: "city", op: "is", value: "Nowhere at all" }] } }], exclude: [] }; p.again(); await last();
    expect(await box().findByText(/in the way\. Nothing has been sent\./)).toBeInTheDocument(); expect(box().getByText(/nobody/i)).toBeInTheDocument();
    expect(box().queryByRole("button", { name: /^Send to/ })).toBeNull(); cleanup();
    // a server that only gives the number is understood too
    const q = openPage("/campaigns/8"), real = q.t.backend.mktCheck.bind(q.t.backend); vi.spyOn(q.t.backend, "mktCheck").mockImplementation(async (id) => { const a = await real(id); return { ...a, problems: [], count: { ...a.count!, get: 0 } }; }); await last();
    expect(await box().findByText("Nobody would get it. Choose who it’s for.")).toBeInTheDocument(); expect(box().queryByRole("button", { name: /^Send to/ })).toBeNull(); nothing(q);
  });
  it("your last changes that didn't save: nothing goes, and it can be tried again", async () => {
    const p = openPage("/campaigns/8"), check = vi.spyOn(p.t.backend, "mktCheck"); await screen.findByTestId("designer");
    await user.click(screen.getByRole("button", { name: "Delete a block" })); p.t.backend.failNext("mktSaveCampaign", OFF); await user.click(screen.getByRole("button", { name: "Send…" }));
    expect(await box().findByText(/Your last changes didn’t save, so nothing has been sent\. You’re offline\./)).toBeInTheDocument(); expect(check).not.toHaveBeenCalled();
    await user.click(box().getByRole("button", { name: "Try again" })); expect(await go()).toBeEnabled();
  });
  it("not switched on yet is a thing to know, not something that broke", async () => {
    openPage("/campaigns/8", { functions: false }); await last();
    expect(await box().findByText(/Nothing has been sent\./)).toBeInTheDocument(); expect(box().queryByRole("alert")).toBeNull();
    expect(box().queryByRole("button", { name: /^Send to/ })).toBeNull();
  });
  it("what's waiting in other campaigns comes out of the same month", async () => {
    let left = 0; const p = openPage("/campaigns/8", {}, (st) => { st.sent.set(new Date().toISOString().slice(0, 7), 0); left = st.stopsAt; }), { waiting } = (await p.t.backend.mktSetup()).month; expect(waiting).toBeGreaterThan(N); await last(); await go();
    const n = (x: number) => x.toLocaleString("en-GB"); expect(box().getByText(`${n(left - waiting - N)} more emails can go this month after this one and the ${n(waiting)} already waiting to go.`)).toBeInTheDocument(); cleanup();
    openPage("/campaigns/8", {}, (st) => { st.sent.set(new Date().toISOString().slice(0, 7), st.stopsAt - 500); }); await last();
    expect(await box().findByText(`${n(waiting)} of this month’s emails are already waiting to go in other campaigns.`)).toBeInTheDocument(); expect(box().queryByRole("button", { name: /^Send to/ })).toBeNull(); nothing(p);
  });
  it("says when no test of it as it is now has gone, leads there and back, and stops saying it", async () => {
    openPage("/campaigns/8"); await last(); await go();
    await user.click(box().getByRole("button", { name: "Send a test" })); expect(screen.getByRole("dialog", { name: "Send a test" })).toBeInTheDocument();
    await user.click(box().getByRole("button", { name: "Send the test" })); await box().findByText(/^Sent to/); await user.click(box().getByRole("button", { name: "Done" }));
    await go(); expect(box().queryByText(/You haven’t sent a test/)).toBeNull();
    await user.click(box().getByRole("button", { name: "Not yet" })); await user.click(screen.getByRole("button", { name: "Delete a block" }));
    await user.click(screen.getByRole("button", { name: "Send…" })); await go(); expect(box().getByText("You haven’t sent a test of it as it is now.")).toBeInTheDocument();
  });
  it("changes from last time that never saved aren't in it, and it says so", async () => {
    openPage("/campaigns/8", {}, (_, t) => sessionStorage.setItem(`kanbo.crm.campaign-draft.${t.backend.space.me.id}.8`, JSON.stringify({ subject: "From last time" }))); await screen.findByTestId("designer");
    // the page asks something first: that's the button that stands out
    expect(screen.getByRole("button", { name: "Bring them back" })).toHaveAttribute("data-variant", "primary"); expect(screen.getByRole("button", { name: "Send…" })).not.toHaveAttribute("data-variant", "primary");
    await last(); await go(); const li = box().getByText("Some changes from last time never saved, so they’re not in this.").closest("li")!;
    await user.click(within(li).getByRole("button", { name: "Show me" })); expect(screen.queryByRole("dialog")).toBeNull(); await user.click(screen.getByRole("button", { name: "Bring them back" }));
    expect(screen.getByRole("button", { name: "Send…" })).toHaveAttribute("data-variant", "primary"); await last(); await go(); expect(box().getByText("From last time")).toBeInTheDocument(); expect(box().queryByText(/never saved/)).toBeNull();
  });
  it("told to stop before its last day has come: it says that not everybody gets it", async () => {
    const p = openPage("/campaigns/8"), real = p.t.backend.mktCheck.bind(p.t.backend); vi.spyOn(p.t.backend, "mktCheck").mockImplementation(async (id) => ({ ...(await real(id)), days: 5 })); await last(); await go();
    const short = "That’s before it’s finished, so not everybody gets it.", until = async (words: string) => { await user.click(within(fact("Finished")).getByRole("button", { name: "Change" })); const f = await screen.findByRole("textbox", { name: "Stop sending at, in words" }); fireEvent.change(f, { target: { value: words } }); fireEvent.keyDown(f, { key: "Enter" }); };
    expect(fact("Finished")).toHaveTextContent(/It takes 5 days/); expect(box().queryByText(short)).toBeNull();
    await until("in 2 days"); expect(await box().findByText(short)).toBeInTheDocument(); await until("in 6 days"); await waitFor(() => expect(box().queryByText(short)).toBeNull());
  });
  it("nothing goes out for a while: it says until when, and that it waits, before it's pressed and after", async () => {
    const p = openPage("/campaigns/8"), real = p.t.backend.mktSetup.bind(p.t.backend); let until: string | null = new Date(Date.now() + 20 * 60_000).toISOString();
    vi.spyOn(p.t.backend, "mktSetup").mockImplementation(async () => ({ ...(await real()), waitUntil: until, waitWhy: "ACCOUNT_THROTTLED" })); p.again(); await last(); const b = await go();
    expect(box().getByText(/^Nothing is going out just now, so this waits\. It leaves by itself after \d\d:\d\d( on [A-Z]\w+)?\.$/)).toBeInTheDocument();
    const min = ((await p.t.backend.mktCheck(8)).minutes ?? 0), done = new Date(Date.parse(until) + min * 60_000).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }); expect(fact("Finished").querySelector("b")).toHaveTextContent(new RegExp(`at ${done},`));
    fireEvent.click(b); expect(await screen.findByText(/^It’s waiting to leave, and goes by itself after \d\d:\d\d.*Until then you can stop it\.$/)).toBeInTheDocument(); expect(screen.getByRole("heading", { name: "It’s waiting to leave" })).toBeInTheDocument(); expect(screen.getByRole("button", { name: "Stop it" })).toBeInTheDocument(); expect(screen.queryByText(/two minutes/)).toBeNull(); cleanup();
    until = null; openPage("/campaigns/8"); await last(); await go(); expect(box().queryByText(/Nothing is going out/)).toBeNull(); expect(box().getByText(/For two minutes you can still stop it\./)).toBeInTheDocument(); cleanup();
    // the job itself has stopped: nobody can say when it's finished, and nobody does
    const q = openPage("/campaigns/8"), its = q.t.backend.mktSetup.bind(q.t.backend); vi.spyOn(q.t.backend, "mktSetup").mockImplementation(async () => ({ ...(await its()), tickedAt: new Date(Date.now() - 20 * 60_000).toISOString() })); q.again(); await last(); await go();
    expect(box().getByText("Nothing is going out just now, so this waits. It leaves by itself once sending starts again.")).toBeInTheDocument(); expect(fact("Finished").querySelector("b")).toBeNull(); expect(fact("Finished")).toHaveTextContent(/^FinishedIt takes .* from when it starts\./); cleanup();
    // the server has noticed too: that's still one thing, said once
    const r = openPage("/campaigns/8"), set = r.t.backend.mktSetup.bind(r.t.backend), look = r.t.backend.mktCheck.bind(r.t.backend), late = "The job that sends every minute has stopped, so this may leave late. Tell Kanbo."; let ticked = 20;
    vi.spyOn(r.t.backend, "mktSetup").mockImplementation(async () => ({ ...(await set()), tickedAt: new Date(Date.now() - ticked * 60_000).toISOString() })); vi.spyOn(r.t.backend, "mktCheck").mockImplementation(async (id) => { const a = await look(id); return { ...a, problems: [...a.problems, { level: "warn", part: "setup", message: late }] }; });
    r.again(); await last(); await go(); expect(box().getByText(/^Nothing is going out just now/)).toBeInTheDocument(); expect(box().queryByText(late)).toBeNull();
    ticked = 0; r.again(); await last(); await go(); expect(box().getByText(late)).toBeInTheDocument();      // only the server knows: then it says so
  });
});

describe("pressing it", () => {
  it("sends once however often it's pressed, over the version that was shown, for the number that was shown", async () => {
    const p = openPage("/campaigns/8"), send = vi.spyOn(p.t.backend, "mktSchedule"), was = p.one(8).c.updatedAt; await last(); const b = await go();
    act(() => { b.click(); b.click(); }); fireEvent.click(b);      // (the first two before the page has had a chance to change)
    expect(await screen.findByText("It’s on its way out. You have two minutes to stop it.")).toBeInTheDocument();
    expect(send.mock.calls).toEqual([[{ id: 8, basedOn: was, sendAt: null, stopAt: null, expected: N }]]);
    expect(p.one(8).c).toMatchObject({ status: "scheduled", expected: N }); expect(screen.queryByRole("dialog")).toBeNull();
    // (and the keyboard is one Tab away from it, not lost with the last step)
    expect(screen.getByRole("heading", { name: /^It leaves in [12]:\d\d$/ })).toHaveFocus(); expect(screen.getByRole("button", { name: "Stop it" })).toBeInTheDocument();
    expect(mark(p)).toBeNull();
  });
  it("at a time that was chosen: the button says when, and the time isn't kept for the next one", async () => {
    const p = openPage("/campaigns/8"); await last(); await go();
    fireEvent.click(box().getByRole("radio", { name: "At a time you choose" }));
    const at = JSON.parse(localStorage.getItem(`kanbo.crm.campaign-when.${p.me}.8`)!) as string;
    await user.click(await go(/^Schedule for \w{3} \d+ \w{3}(?: \d{4})?, \d\d:\d\d$/));
    expect(await screen.findByText(/^Scheduled: it goes out /)).toBeInTheDocument(); expect(p.one(8).c.sendAt).toBe(at);
    expect(localStorage.getItem(`kanbo.crm.campaign-when.${p.me}.8`)).toBeNull();
  });
  it("the number has changed since: it says so, sends nothing, and asks again", async () => {
    const p = openPage("/campaigns/8"), send = vi.spyOn(p.t.backend, "mktSchedule"); await last(); const b = await go();
    somebody(p, 12); later(60_000); await user.click(b);
    expect(await box().findByText(/The number changed while this was open/)).toHaveTextContent(`The number changed while this was open: it was ${N}, and it’s ${N + 12} now. Nothing has been sent. Press again if that’s right.`);
    expect(send).not.toHaveBeenCalled(); nothing(p);
    await user.click(await go(`Send to ${N + 12} people`)); await waitFor(() => expect(p.one(8).c).toMatchObject({ status: "scheduled", expected: N + 12 }));
  });
  it("a number that was asked for a moment ago isn't asked for again", async () => {
    const p = openPage("/campaigns/8"), check = vi.spyOn(p.t.backend, "mktCheck"); await last(); await user.click(await go()); await waitFor(() => expect(p.one(8).c.status).toBe("scheduled")); expect(check).toHaveBeenCalledTimes(1);
  });
  it("somebody changed it just as it was pressed: nothing goes, and it's looked over again as it is now", async () => {
    const p = openPage("/campaigns/8"); await last(); const b = await go();
    await act(async () => { await p.t.backend.mktSaveCampaign(8, { subject: "Maya’s subject" }, p.one(8).c.updatedAt); }); await user.click(b);
    expect(await box().findByText("Somebody changed this just as you pressed, so nothing has been sent. Look it over again.")).toBeInTheDocument(); nothing(p);
    await go(); expect(box().getByText("Maya’s subject")).toBeInTheDocument(); expect(mark(p)).toBeNull();
  });
  it("a colleague's change that turned up on this page meanwhile isn't what was shown: it's looked over again first", async () => {
    const p = openPage("/campaigns/8", {}, (_, t) => { Object.defineProperty(t.backend, "kind", { value: "supabase" }); }), was = p.one(8).c.updatedAt, send = vi.spyOn(p.t.backend, "mktSchedule"); await last(); const b = await go();
    await act(async () => { await p.t.backend.mktSaveCampaign(8, { subject: "Maya’s subject" }, p.one(8).c.updatedAt); window.dispatchEvent(new Event("focus")); }); await waitFor(() => expect(row("subject")).toHaveTextContent("Maya’s subject"));
    await user.click(b); expect(await box().findByText(/Nothing has been sent|nothing has been sent/)).toBeInTheDocument(); expect(send.mock.calls.map(([a]) => a.basedOn)).toEqual([was]); nothing(p);
    await user.click(await go()); await waitFor(() => expect(p.one(8).c.status).toBe("scheduled"));
  });
  it("the server says no: it wasn't sent, and why", async () => {
    const p = openPage("/campaigns/8"); await last(); const b = await go();
    p.t.backend.failNext("mktSchedule", new CrmError("CRM_LIMIT", "That’s more than this month’s emails.")); await user.click(b);
    expect(await box().findByText("That’s more than this month’s emails. Nothing has been sent.")).toBeInTheDocument(); nothing(p); expect(mark(p)).toBeNull();
    await user.click(box().getByRole("button", { name: "Check again" })); expect(await go()).toBeEnabled();
  });
  it("a number that didn't change but something else is in the way now: it doesn't say press again", async () => {
    const p = openPage("/campaigns/8"), send = vi.spyOn(p.t.backend, "mktSchedule"); await last(); const b = await go();
    p.one(8).c.subject = ""; later(60_000); await user.click(b);
    expect(await box().findByText("Something changed while this was open. Nothing has been sent.")).toBeInTheDocument(); expect(box().queryByText(/Press again/)).toBeNull();
    expect(box().queryByRole("button", { name: /^Send to/ })).toBeNull(); expect(send).not.toHaveBeenCalled(); nothing(p);
  });
  it("refused though nobody changed it: it says what the server said, and shows the number as it is now", async () => {
    const p = openPage("/campaigns/8"); await last(); const b = await go(); somebody(p, 3);
    p.t.backend.failNext("mktSchedule", new CrmError("CRM_CONFLICT", "It’s for more people than you were shown.")); await user.click(b);
    expect(await box().findByText("It’s for more people than you were shown. Nothing has been sent.")).toBeInTheDocument();
    expect(await box().findByText(/The number changed while this was open/)).toHaveTextContent(`it was ${N}, and it’s ${N + 3} now`); expect(await go(`Send to ${N + 3} people`)).toBeEnabled(); nothing(p);
  });
  it("somebody else had sent it already: the page moves on to where it is", async () => {
    const p = openPage("/campaigns/8"), maya = p.st.senders[0]!; await last(); const b = await go();
    Object.assign(p.one(8).c, { status: "scheduled", sendAt: new Date(Date.now() + 3_600_000).toISOString(), expected: N, scheduledBy: maya }); await user.click(b);
    expect(await screen.findByText(new RegExp(`^${p.t.backend.space.members.find((m) => m.id === maya)!.name} sent or scheduled this while it was open here`))).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull(); expect(screen.queryByText(/wasn’t sent|Nothing has been sent/)).toBeNull(); expect(mark(p)).toBeNull();
  });
  it("a chosen time that went by while it was open: it says so, and nothing goes", async () => {
    const p = openPage("/campaigns/8"), send = vi.spyOn(p.t.backend, "mktSchedule"); await last(); await go(); fireEvent.click(box().getByRole("radio", { name: "At a time you choose" }));
    const b = await go(/^Schedule for/); later(8 * 86_400_000); fireEvent.click(b);
    expect(await box().findByText("That time has gone, or nearly. Pick a later one.")).toBeInTheDocument(); expect(send).not.toHaveBeenCalled(); expect(await go(/^Schedule for/)).toBeDisabled(); nothing(p);
  });
  it("offline: said at once, and nothing leaves", async () => {
    const p = openPage("/campaigns/8"), send = vi.spyOn(p.t.backend, "mktSchedule"); await last(); const b = await go();
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false); await user.click(b);
    expect(box().getByText("You’re offline, so nothing has been sent. Try again when you’re back.")).toBeInTheDocument(); expect(send).not.toHaveBeenCalled(); expect(mark(p)).toBeNull();
  });
  it("while it's being sent the sheet can't be closed by accident, and the browser asks before leaving", async () => {
    const p = openPage("/campaigns/8"), held = p.t.backend.hold("mktSchedule"); await last(); await user.click(await go()); await act(async () => { await held.reached; });
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" }); expect(screen.getByRole("dialog")).toBeInTheDocument(); expect(box().getByRole("button", { name: "Not yet" })).toBeDisabled();
    const e = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(e); expect(e.defaultPrevented).toBe(true);
    expect(JSON.parse(mark(p)!)).toMatchObject({ expected: N, sendAt: null });
    await act(async () => { held.release(); }); await screen.findByText(/^It’s on its way out/);
  });
});

describe("whoever leaves the page as soon as they've pressed", () => {
  const away = () => act(async () => { window.history.pushState({}, "", "/crm/tasks"); window.dispatchEvent(new PopStateEvent("popstate")); });
  it("hears that it's on its way, with the way back", async () => {
    const p = openPage("/campaigns/8"), held = p.t.backend.hold("mktSchedule"); await last(); await user.click(await go()); await act(async () => { await held.reached; });
    await away(); expect(screen.getByRole("heading", { name: /^Another page/ })).toBeInTheDocument(); await act(async () => { held.release(); });
    expect(await screen.findByText("“New timetable” is on its way out. You have two minutes to stop it.")).toBeInTheDocument(); expect(p.one(8).c.status).toBe("scheduled"); expect(mark(p)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Open it" })); expect(await screen.findByRole("button", { name: "Stop it" })).toBeInTheDocument();
  });
  it("hears that it wasn't sent, and why", async () => {
    const p = openPage("/campaigns/8"), held = p.t.backend.hold("mktSchedule"); await last(); await user.click(await go()); await act(async () => { await held.reached; });
    await away(); await act(async () => { held.fail(new CrmError("CRM_LIMIT", "That’s more than this month’s emails.")); });
    expect(await screen.findByText("“New timetable” wasn’t sent. That’s more than this month’s emails.")).toBeInTheDocument(); nothing(p); expect(mark(p)).toBeNull();
  });
  it("hears that the number had changed, so it didn't go", async () => {
    const p = openPage("/campaigns/8"), send = vi.spyOn(p.t.backend, "mktSchedule"); await last(); const b = await go(); somebody(p, 12); later(60_000);
    const held = p.t.backend.hold("mktCheck"); await user.click(b); await act(async () => { await held.reached; }); await away(); await act(async () => { held.release(); });
    expect(await screen.findByText(`“New timetable” wasn’t sent. The number of people changed just as you pressed: it’s ${N + 12} now.`)).toBeInTheDocument(); expect(send).not.toHaveBeenCalled(); nothing(p);
  });
  it("hears that nobody knows yet, and finds out when it's opened", async () => {
    const p = openPage("/campaigns/8"), held = p.t.backend.hold("mktSchedule"); await last(); await user.click(await go()); await act(async () => { await held.reached; });
    await away(); await act(async () => { held.fail(OFF); });
    expect(await screen.findByText("No answer came back about “New timetable”, so we can’t say yet whether it went.")).toBeInTheDocument(); expect(mark(p)).not.toBeNull();
    await user.click(screen.getByRole("button", { name: "Find out" })); expect(await screen.findByText(/no answer came back\. Finding out whether it went…$/)).toBeInTheDocument();
  });
});

describe("no answer came back", () => {
  it("it had gone: the page finds out, and says so", async () => {
    const p = openPage("/campaigns/8"), real = p.t.backend.mktSchedule.bind(p.t.backend);
    vi.spyOn(p.t.backend, "mktSchedule").mockImplementation(async (a) => { await real(a); throw OFF; }); await last(); await user.click(await go());
    expect(await screen.findByText("It did go through. Here’s where it is.")).toBeInTheDocument(); expect(screen.getByRole("button", { name: "Stop it" })).toBeInTheDocument();
    expect(p.one(8).c.status).toBe("scheduled"); expect(mark(p)).toBeNull();
  });
  it("it hadn't: only said once the order that was sent can't arrive any more", async () => {
    const p = openPage("/campaigns/8"), real = p.t.backend.mktSchedule.bind(p.t.backend); let order: Parameters<typeof real>[0] | null = null;
    vi.spyOn(p.t.backend, "mktSchedule").mockImplementation(async (a) => { order = a; throw OFF; }); await last(); await user.click(await go());
    expect(await box().findByText("No clear answer came back. Finding out whether it went…")).toBeInTheDocument();
    expect(box().queryByText(/It didn’t go/)).toBeNull(); expect(mark(p)).not.toBeNull();
    later(11_000); expect(await box().findByText("It didn’t go. Nobody has been sent anything.", {}, { timeout: 5000 })).toBeInTheDocument();
    // it turns up now, after all: refused, because the draft has moved on
    await expect(real(order!)).rejects.toMatchObject({ code: "CRM_CONFLICT" }); nothing(p); expect(mark(p)).toBeNull();
    vi.mocked(p.t.backend.mktSchedule).mockImplementation(real);
    await user.click(box().getByRole("button", { name: "Check it again" })); await user.click(await go()); await waitFor(() => expect(p.one(8).c.status).toBe("scheduled"));
  });
  it("a connection that hangs isn't waited for: after a minute it finds out instead, and the order can't arrive later", async () => {
    const p = openPage("/campaigns/8"), real = p.t.backend.mktSchedule.bind(p.t.backend), timers = vi.spyOn(window, "setTimeout"); let order: Parameters<typeof real>[0] | null = null;
    vi.spyOn(p.t.backend, "mktSchedule").mockImplementation((a) => { order = a; return new Promise(() => { /* never */ }); }); await last(); await user.click(await go()); await waitFor(() => expect(order).not.toBeNull());
    const enough = timers.mock.calls.filter(([, ms]) => ms === 60_000).slice(-1)[0]![0] as () => void; later(61_000); await act(async () => { enough(); });
    expect(await box().findByText("It didn’t go. Nobody has been sent anything.", {}, { timeout: 5000 })).toBeInTheDocument(); await expect(real(order!)).rejects.toMatchObject({ code: "CRM_CONFLICT" }); nothing(p); expect(mark(p)).toBeNull();
  });
  it("the server broke down without saying what became of it: it finds out all the same, and passes on what it said", async () => {
    const p = openPage("/campaigns/8"); await last(); const b = await go(); vi.spyOn(p.t.backend, "mktSchedule").mockRejectedValue(new CrmError("UNKNOWN" as "OFFLINE", "Amazon didn’t answer.")); await user.click(b);
    expect(await box().findByText("No clear answer came back. Finding out whether it went…")).toBeInTheDocument();
    later(11_000); expect(await box().findByText("It didn’t go. Nobody has been sent anything. Amazon didn’t answer.", {}, { timeout: 5000 })).toBeInTheDocument(); nothing(p);
  });
  it("the page was closed: it says so when it's opened again, finds out, and only offers to send once it's sure", async () => {
    const p = openPage("/campaigns/8", {}, (_, t) => localStorage.setItem(`kanbo.crm.campaign-sending.${t.backend.space.me.id}.8`, JSON.stringify({ at: Date.now() - 4_000, expected: N, sendAt: null }))); await screen.findByTestId("designer");
    expect(screen.getByText(/^You pressed Send \w+ at \d\d:\d\d and no answer came back\. Finding out whether it went…$/)).toBeInTheDocument();
    later(12_000); expect(await screen.findByText(/^You pressed Send \w+ at \d\d:\d\d, and it didn’t go\. Nobody has been sent anything\.$/, {}, { timeout: 5000 })).toBeInTheDocument();
    expect(mark(p)).toBeNull(); nothing(p);
    const note = screen.getByText(/it didn’t go/).closest(".kce-notice, [role]")!.parentElement!; await user.click(within(note as HTMLElement).getAllByRole("button", { name: "Send…" })[0]!); expect(await go()).toBeEnabled();
  });
  it("the page was closed and it had gone: that's what it opens on", async () => {
    const p = openPage("/campaigns/8", {}, (st, t) => { localStorage.setItem(`kanbo.crm.campaign-sending.${t.backend.space.me.id}.8`, JSON.stringify({ at: Date.now() - 4_000, expected: N, sendAt: null })); Object.assign(st.campaigns.get(8)!.c, { status: "scheduled", sendAt: new Date(Date.now() + 90_000).toISOString(), expected: N }); });
    expect(await screen.findByRole("button", { name: "Stop it" })).toBeInTheDocument(); expect(screen.queryByText(/no answer came back/)).toBeNull(); await waitFor(() => expect(mark(p)).toBeNull());
  });
  it("Kanbo can't be reached: it doesn't guess", async () => {
    const p = openPage("/campaigns/8"); await screen.findByTestId("designer"); vi.spyOn(p.t.backend, "mktSchedule").mockRejectedValue(OFF); await last(); const b = await go();
    vi.spyOn(p.t.backend, "mktCampaign").mockRejectedValue(OFF); await user.click(b);
    expect(await box().findByText(/we can’t say yet whether it went.*Don’t send it another way meanwhile/)).toBeInTheDocument(); expect(mark(p)).not.toBeNull();
    expect(box().queryByRole("button", { name: /^(Send to|Check)/ })).toBeNull();
    cleanup();
  });
});
