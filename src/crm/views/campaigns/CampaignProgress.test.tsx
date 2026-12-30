/* One that has been let go: what it says has happened to whom, the way to stop it, and who may do what when it stopped itself. */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Campaign } from "../../../../supabase/functions/_shared/campaigns/types";
import { loadAllChunks } from "../../../lib/lazyLoad";
import { CrmError } from "../../data/backend";
import type { TestCrmOptions } from "../../data/testkit";
import { user } from "../email/testUser";
import { openPage, wait, type TestPage } from "./testPage";

const { admin, left } = vi.hoisted(() => ({ admin: { is: false }, left: vi.fn() }));
vi.mock("../../access", async (real) => ({ ...(await real<object>()), isKanboAdmin: () => admin.is }));
vi.mock("../../shell/leave", async (real) => ({ ...(await real<object>()), leaveForKanbo: left }));
vi.mock("./Designer", () => ({ Designer: ({ aside }: { aside?: React.ReactNode }) => <div data-testid="designer">{aside}</div> }));
vi.mock("./Preview", async (real) => ({ ...(await real<object>()), EmailThumb: () => null, EmailPreview: () => <i data-testid="preview" />, PreviewSheet: () => <div role="dialog" aria-label="Preview" /> }));
vi.mock("./CampaignReport", () => ({ CampaignReport: ({ id }: { id: number }) => <p>Report of {id}</p> }));

beforeAll(loadAllChunks, 60_000);
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); admin.is = false; left.mockClear(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); window.history.replaceState({}, "", "/"); });
const at = () => window.location.pathname, iso = (ms: number) => new Date(Date.now() + ms).toISOString(), MIN = 60_000, DAY = 86_400_000;
const now = () => screen.findByRole("region", { name: "Where it is" });
const title = async () => within(await now()).getByRole("heading").textContent;
const button = (name: string | RegExp) => screen.queryByRole("button", { name });
const later = (ms: number) => { const to = Date.now() + ms; vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(to); };
const ask = async () => within(await screen.findByRole("alertdialog").catch(() => screen.findByRole("dialog")));
/** campaign 8 let go: it leaves in `ms` */
const letGo = (ms: number, more: Partial<Campaign> = {}, opts: TestCrmOptions = {}): TestPage => openPage("/campaigns/8", opts, (st) => { Object.assign(st.campaigns.get(8)!.c, { status: "scheduled", sendAt: iso(ms), stopAt: iso(ms + DAY), expected: 330, scheduledBy: null, ...more }); });
/** started for real, and stopped with this reason (everybody still waiting unless `sent`) */
const stopped = (why: string | null, sent: number, opts: TestCrmOptions = {}, more: Partial<Campaign> = {}): TestPage => openPage("/campaigns/8", opts, (st) => {
  const k = st.campaigns.get(8)!, ids = [...st.contacts.values()].filter((c) => c.state === "ok" && c.consents.get(1)?.status === "subscribed").slice(0, 100);
  Object.assign(k.c, { status: "paused", pausedWhy: why, sendAt: iso(-5 * MIN), stopAt: iso(DAY), startedAt: sent ? iso(-5 * MIN) : null, expected: 100, ...more });
  if (sent) ids.forEach((c, i) => k.sends.set(c.id, { contactId: c.id, turn: 0, status: i < sent ? "sent" : "queued", error: null, bounce: null, opens: 0, clicks: 0, sentAt: i < sent ? iso(-4 * MIN) : null, openedAt: null, clickedAt: null, unsubscribedAt: null, bouncedAt: null, complainedAt: null, next: [] }));
});

describe("the two minutes before it leaves", () => {
  it("counts down, and one press stops it: a draft again, and nobody was sent anything", async () => {
    const p = letGo(2 * MIN);
    expect(await title()).toMatch(/^It leaves in [12]:\d\d$/); expect(await now()).toHaveTextContent("Then 330 people get it. Seen something wrong? Stop it now and nobody does.");
    await user.click(button("Stop it")!);
    expect(await screen.findByText("It’s a draft again. Nobody has been sent anything.")).toBeInTheDocument(); expect(p.one(8).c).toMatchObject({ status: "draft", sendAt: null }); expect(screen.getByTestId("designer")).toBeInTheDocument();
    // the two minutes weren't a time anybody chose
    expect(localStorage.getItem(`kanbo.crm.campaign-when.${p.me}.8`)).toBeNull();
  });
  it("starts by itself while somebody watches, and then it's theirs to pause", async () => {
    const p = letGo(2 * MIN); await now(); later(2 * MIN + 1000);
    await waitFor(async () => expect(await title()).toMatch(/^\d+ of \d+ people so far$/), { timeout: 4000 });
    expect(p.one(8).c.status).toBe("sending"); expect(button("Pause")).toBeInTheDocument(); expect(button("Stop it")).toBeNull();
  });
  it("a stop that comes too late isn't said to have worked", async () => {
    const p = letGo(2 * MIN); vi.spyOn(p.t.backend, "mktPump").mockResolvedValue(undefined); await now(); Object.assign(p.one(8).c, { status: "sending", startedAt: iso(0) }); p.one(8).sends.set(1, { contactId: 1, turn: 0, status: "sent", error: null, bounce: null, opens: 0, clicks: 0, sentAt: iso(0), openedAt: null, clickedAt: null, unsubscribedAt: null, bouncedAt: null, complainedAt: null, next: [] });
    await user.click(button("Stop it")!);
    expect(await screen.findByText(/It has started, so it can’t go back to a draft/)).toBeInTheDocument(); expect(screen.queryByText(/Nobody has been sent anything/)).toBeNull(); await waitFor(() => expect(button("Pause")).toBeInTheDocument());
  });
});

describe("\"Stop it\", and no answer", () => {
  const AWAY = new CrmError("OFFLINE", "Kanbo couldn’t be reached."), gone = "It’s a draft again. Nobody has been sent anything.";
  it("tries again by itself: whoever pressed it may have a minute", async () => {
    const p = letGo(2 * MIN), real = p.t.backend.mktStop.bind(p.t.backend); let n = 0; vi.spyOn(p.t.backend, "mktStop").mockImplementation(async (...a) => { if (++n < 3) throw AWAY; return real(...a); });
    await now(); await user.click(button("Stop it")!); expect(await screen.findByText(gone, {}, { timeout: 7000 })).toBeInTheDocument(); expect(n).toBe(3); expect(p.one(8).c.status).toBe("draft");
  });
  it("it had stopped, and only the answer got lost: it looks before it says anything", async () => {
    const p = letGo(2 * MIN), real = p.t.backend.mktStop.bind(p.t.backend), stop = vi.spyOn(p.t.backend, "mktStop").mockImplementation(async (...a) => { await real(...a); throw new CrmError("UNKNOWN", "Half an answer."); });
    await now(); await user.click(button("Stop it")!); expect(await screen.findByText(gone)).toBeInTheDocument(); expect(stop).toHaveBeenCalledTimes(1); expect(screen.queryByText(/Half an answer/)).toBeNull();
  });
  it("a connection that hangs is given up on, and asked again", async () => {
    const p = letGo(2 * MIN), real = p.t.backend.mktStop.bind(p.t.backend), timers = vi.spyOn(window, "setTimeout"); let n = 0; vi.spyOn(p.t.backend, "mktStop").mockImplementation((...a) => (++n === 1 ? new Promise(() => { /* never */ }) : real(...a)));
    await now(); await user.click(button("Stop it")!); await waitFor(() => expect(n).toBe(1)); const enough = timers.mock.calls.filter(([, ms]) => ms === 20_000).slice(-1)[0]![0] as () => void; await act(async () => { enough(); });
    expect(await screen.findByText(gone, {}, { timeout: 5000 })).toBeInTheDocument(); expect(n).toBe(2);
  });
  it("Kanbo can't be reached at all: it never says that it has stopped", async () => {
    const p = letGo(2 * MIN); await now(); vi.spyOn(p.t.backend, "mktStop").mockRejectedValue(AWAY); vi.spyOn(p.t.backend, "mktCampaign").mockRejectedValue(AWAY); await user.click(button("Stop it")!);
    expect(await screen.findByText("We can’t reach Kanbo, so it may not have stopped. Try again in a moment.", {}, { timeout: 8000 })).toBeInTheDocument(); expect(button("Stop it")).toBeEnabled(); expect(screen.queryByText(gone)).toBeNull(); expect(p.one(8).c.status).toBe("scheduled");
  });
});

describe("waiting for its day", () => {
  it("says when, to how many, and that it goes whether or not anybody is there", async () => {
    openPage("/campaigns/6"); expect(await title()).toMatch(/^It goes out \w{3} \d+ \w{3}(?: \d{4})? at 09:00$/);
    expect(await now()).toHaveTextContent(/About \d+ people get it, whether or not anybody has Kanbo open/);
  });
  it("nobody has sent it yet, so it says who scheduled it, and its subject as somebody reads it", async () => {
    const p = openPage("/campaigns/6", {}, (st) => { st.campaigns.get(6)!.c.subject = "Come and see, {{first_name|friend}}"; }); await now();
    expect(screen.getByText("Scheduled by")).toBeInTheDocument(); expect(screen.queryByText("Sent by")).toBeNull(); expect(screen.getByText("Come and see, friend")).toBeInTheDocument();
    Object.assign(p.one(6).c, { status: "paused", startedAt: iso(-MIN) }); p.again(); expect(await screen.findByText("Sent by")).toBeInTheDocument(); expect(screen.queryByText("Scheduled by")).toBeNull();
  });
  it("taking it back asks first, and the last step still has the day that was chosen", async () => {
    const p = openPage("/campaigns/6"), was = p.one(6).c.sendAt!; await now(); await user.click(button("Change it")!);
    expect(p.one(6).c.status).toBe("scheduled"); await user.click((await ask()).getByRole("button", { name: "Take it back" }));
    await screen.findByTestId("designer"); expect(p.one(6).c.status).toBe("draft");
    expect(JSON.parse(localStorage.getItem(`kanbo.crm.campaign-when.${p.me}.6`)!)).toBe(was); expect(document.querySelector('[data-row="when"]')).toHaveTextContent(/09:00$/);
  });
  it("a no at the question leaves it as it is", async () => {
    const p = openPage("/campaigns/6"); await now(); await user.click(button("Stop for good")!); const q = await ask(); expect(q.getByText("Stop it for good?")).toBeInTheDocument();
    await user.click(q.getByRole("button", { name: "Leave it" })); expect(p.one(6).c.status).toBe("scheduled");
  });
});

describe("going out", () => {
  const going = (sent = 40) => { const p = stopped(null, sent); p.one(8).c.status = "sending"; p.again(); return p; };
  it("says how far, keeps up by itself, and hands over to the results when it's done", async () => {
    const p = going(), pump = vi.spyOn(p.t.backend, "mktPump"); expect(await title()).toMatch(/^\d+ of 100 people so far$/);
    await waitFor(() => expect(pump).toHaveBeenCalled()); await act(async () => { await p.t.backend.tick(); });
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(await screen.findByText("Report of 8")).toBeInTheDocument(); expect(screen.getByText(/^“New timetable” has gone to \d+ people\.$/)).toBeInTheDocument();
  });
  it("the day's limit is used up: it says when it goes on, or, if it had to stop before that, how many won't get it", async () => {
    const p = stopped(null, 40, {}, { status: "sending", waitUntil: iso(5 * 60 * MIN), stopAt: iso(DAY) }); vi.spyOn(p.t.backend, "mktPump").mockResolvedValue(undefined); p.again();
    expect(await now()).toHaveTextContent(/Today’s limit is used up, so it goes on by itself \w+ at \d\d:\d\d\. You can close this page\./);
    p.one(8).c.stopAt = iso(4 * 60 * MIN); p.again(); await waitFor(async () => expect(await now()).toHaveTextContent(/Today’s limit is used up, and it was only to go out until \w+ \d+ \w+, \d\d:\d\d, so 60 people won’t get it\. After that you can make a draft for them\./)); expect(await now()).not.toHaveTextContent(/goes on by itself/);
  });
  it("while nobody's go out it doesn't say it's going, and says when it carries on", async () => {
    const held = (p: TestPage, more: object) => { const real = p.t.backend.mktSetup.bind(p.t.backend); vi.spyOn(p.t.backend, "mktSetup").mockImplementation(async () => ({ ...(await real()), ...more })); vi.spyOn(p.t.backend, "mktPump").mockResolvedValue(undefined); p.again(); };
    held(going(), { waitUntil: iso(20 * MIN), waitWhy: "NO_ANSWER 2" }); await waitFor(async () => expect(await now()).toHaveTextContent(/It carries on by itself after \d\d:\d\d( on \w+)?\. You can close this page\./)); expect(await now()).not.toHaveTextContent(/going out now/); cleanup(); vi.restoreAllMocks();
    // the every-minute job has stopped: nobody is told that it's starting
    held(letGo(-MIN), { tickedAt: iso(-20 * MIN) }); await waitFor(async () => expect(await title()).toBe("It’s waiting to leave")); expect(await now()).toHaveTextContent("330 people get it once sending starts again. You can close this page. Seen something wrong? Stop it now and nobody does."); expect(button("Stop it")).toBeInTheDocument();
  });
  it("waits for a file that's half in, and says so on every page of it, until that's in or taken back", async () => {
    const half = (p: TestPage, means: "said_no" | "people", brandId: number | null) => p.t.backend.mktNewSource({ kind: "file", means, brandId, name: "Left.csv", basis: means === "people" ? "consent" : null, told: means === "people" ? "The box on our form" : "", dated: null, audienceId: null, rowsTotal: 9 } as never);
    let p = letGo(-MIN); const id = await half(p, "people", 1); p.again(); await waitFor(async () => expect(await title()).toBe("It’s waiting to leave")); expect(await now()).toHaveTextContent("330 people get it once “Left.csv” is in, or taken back."); expect(p.one(8).c.status).toBe("scheduled"); expect(button("Stop it")).toBeInTheDocument(); expect(screen.queryByText(/mustn’t be written to/)).toBeNull();
    // (it was opened before the file came: that's looked at again as well)
    await act(async () => { await p.t.backend.mktUndoSource(id); }); p.again(); await waitFor(async () => expect(await title()).toMatch(/so far$/), { timeout: 4000 }); cleanup();
    p = going(); await half(p, "said_no", 2); p.again(); await waitFor(async () => expect(await now()).toHaveTextContent("It carries on by itself once “Left.csv” is in, or taken back.")); expect(screen.getByText(/^“Left.csv” says who mustn’t be written to, and it hasn’t finished importing\. Nothing goes out until it’s in, or taken back\./)).toBeInTheDocument();
    await user.click(button("See to it")!); expect(at()).toBe("/crm/campaigns/contacts/import"); await screen.findByText("Left.csv"); expect(screen.queryByText(/mustn’t be written to/)).toBeNull();
  });
  it("one answer that never comes doesn't stop it from keeping up", async () => {
    const timers = vi.spyOn(window, "setTimeout"), p = going(); vi.spyOn(p.t.backend, "mktPump").mockImplementation(() => new Promise(() => { /* never */ })); p.again(); await now(); const read = vi.spyOn(p.t.backend, "mktCampaign"); await wait(100); expect(read).not.toHaveBeenCalled();
    for (const [f] of timers.mock.calls.filter(([, ms]) => ms === 20_000).slice(-2)) await act(async () => { (f as () => void)(); }); await waitFor(() => expect(read).toHaveBeenCalled());
  });
  it("behind another tab it asks nothing", async () => {
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden"); const p = going(), pump = vi.spyOn(p.t.backend, "mktPump"); await now(); await wait(150); expect(pump).not.toHaveBeenCalled();
  });
  it("can be paused and carried on, without a question either time", async () => {
    const p = going(); vi.spyOn(p.t.backend, "mktPump").mockResolvedValue(undefined); await now(); await user.click(button("Pause")!);
    expect(await screen.findByText("Paused. Nobody else gets it until you carry on.")).toBeInTheDocument(); expect(p.one(8).c).toMatchObject({ status: "paused", pausedWhy: null }); expect(screen.getByRole("heading", { name: "Paused" })).toHaveFocus();
    await user.click(await screen.findByRole("button", { name: "Carry on" })); await waitFor(() => expect(p.one(8).c.status).toBe("sending")); expect(screen.queryByRole("alertdialog")).toBeNull();
  });
  it("stopped for good says first how many have had it and how many won't; then there's a draft for the rest", async () => {
    const p = going(40); vi.spyOn(p.t.backend, "mktPump").mockResolvedValue(undefined); p.one(8).c.most = 100; await now(); await user.click(button("Stop for good")!);
    const q = await ask(); expect(q.getByText(/^40 people have had it, and that can’t be undone\. The 60 still waiting never get this one\./)).toBeInTheDocument(); expect(p.one(8).c.status).toBe("sending");
    await user.click(q.getByRole("button", { name: "Stop for good" })); await waitFor(async () => expect(await title()).toBe("Stopped after 40 people")); expect(await now()).toHaveTextContent("60 of 100 people never got it");
    await user.click(button("Make a draft for the rest")!); await waitFor(() => expect(at()).toBe("/crm/campaigns/9"));
    const c = p.one(9).c; expect(c).toMatchObject({ status: "draft", most: 60, subject: p.one(8).c.subject, brandId: 1 });
    expect(c.audience.exclude).toEqual([{ rules: { join: "and", items: [{ field: "$campaign", op: "got", value: "8" }] }, name: "People who’ve had “New timetable”" }]);
    // and it really is everybody but them
    const n = (await p.t.backend.mktCount(1, c.audience)).get, all = (await p.t.backend.mktCount(1, { include: c.audience.include, exclude: [] })).get; expect(all - n).toBeGreaterThan(0); expect(all - n).toBeLessThanOrEqual(40);
  });
  it("with nobody left it doesn't count to nought", async () => {
    const p = stopped(null, 100); expect(await now()).toHaveTextContent("100 people have had it, and nobody is waiting."); vi.spyOn(p.t.backend, "mktPump").mockResolvedValue(undefined); await user.click(button("Stop for good")!);
    const q = await ask(); expect(q.getByText("100 people have had it, and that can’t be undone. Nobody is still waiting.")).toBeInTheDocument(); await user.click(q.getByRole("button", { name: "Stop for good" }));
    await waitFor(async () => expect(await title()).toBe("Stopped after 100 people")); expect(await now()).toHaveTextContent("Everybody it was for has had it."); expect(await now()).not.toHaveTextContent(/never got it/);
  });
  it("when it can't be read again it says that what's here may be old", async () => {
    const p = going(); await now(); vi.spyOn(p.t.backend, "mktCampaign").mockRejectedValue(new CrmError("OFFLINE", "You’re offline.")); await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(await screen.findByText("This may be a little old: You’re offline.")).toBeInTheDocument(); expect(button("Pause")).toBeInTheDocument();
  });
});

describe("stopped by itself", () => {
  const who = { owner: {}, sender: { campaigns: "send" }, writer: { campaigns: "write" } } as const satisfies Record<string, TestCrmOptions>;
  it.each([
    ["LATE", 0, "owner sender"], ["AUDIENCE", 0, "owner sender"], ["NOBODY", 0, "owner sender"], ["MORE_PEOPLE", 0, "owner sender"], ["MONTHLY_CAP", 40, "owner sender"], ["EVENTS_DOWN", 40, null],
    ["BOUNCES", 40, "owner"], ["REFUSED", 40, "owner"], ["COMPLAINTS", 40, "owner"], ["RENDER", 40, null], ["DOMAIN", 40, "owner"], ["MESSAGE_REJECTED", 40, "owner"], ["SOMETHING NEW", 40, "owner"],
  ])("%s: why, what to do, and only whoever may has the button", async (why, sent, may) => {
    const titles = new Set<string>();
    for (const [name, opts] of Object.entries(who)) {
      stopped(why, sent, opts); const box = await now(), words = box.textContent!; titles.add(within(box).getByRole("heading").textContent!);
      expect(words.length, why).toBeGreaterThan(60); expect(words, "no code is ever shown").not.toMatch(/[A-Z]{3,}_|undefined|null|NaN/);
      expect(box).toHaveTextContent(sent ? /40 people have had it, and 60 are waiting\./ : /Nobody|nobody/);
      const go = within(box).queryAllByRole("button").map((b) => b.textContent!).filter((x) => !/^(Stop for good|Take it back|See the results|Open )/.test(x)), some = may !== null && may.split(" ").includes(name);
      expect(go, `${why} as ${name}: ${go.join()}`).toHaveLength(some ? 1 : 0);
      if (name === "writer") { expect(within(box).queryByRole("button", { name: "Stop for good" })).toBeNull(); expect(words).toMatch(/Only .+ can/); }
      if (name === "sender" && may === "owner") expect(words).toMatch(/Only Daniel Okai can carry on/);
      cleanup();
    }
    expect(titles.size).toBe(1);
  });
  it("carrying on after something went wrong is asked about, and isn't the button the page points at", async () => {
    const p = stopped("BOUNCES", 40); vi.spyOn(p.t.backend, "mktPump").mockResolvedValue(undefined); const go = within(await now()).getAllByRole("button")[0]!; expect(go).not.toHaveAttribute("data-variant", "primary"); await user.click(go);
    expect(p.one(8).c.status).toBe("paused"); const q = await ask(); expect(q.getByText(/^60 people get it, starting within a minute\.$/)).toBeInTheDocument(); await user.click(q.getAllByRole("button").find((b) => b.textContent !== "Cancel")!);
    await waitFor(() => expect(p.one(8).c).toMatchObject({ status: "sending", letGo: 1 }));
  });
  it("nobody has had it: it can go back to being a draft; once somebody has, it can't", async () => {
    const p = stopped("AUDIENCE", 0); await now(); await user.click(button("Take it back to a draft")!); await screen.findByTestId("designer"); expect(p.one(8).c.status).toBe("draft");
    cleanup(); stopped("BOUNCES", 40); await now(); expect(button("Take it back to a draft")).toBeNull();
  });
  it("far more people than they were told: nobody has had it, so it can still go back, and going on says how many", async () => {
    const more = () => { const p = stopped("MORE_PEOPLE", 0, {}, { startedAt: iso(-MIN), expected: 20 }), k = p.one(8); [...p.st.contacts.values()].filter((c) => c.state === "ok").slice(0, 100).forEach((c) => k.sends.set(c.id, { contactId: c.id, turn: 0, status: "queued", error: null, bounce: null, opens: 0, clicks: 0, sentAt: null, openedAt: null, clickedAt: null, unsubscribedAt: null, bouncedAt: null, complainedAt: null, next: [] })); p.again(); return p; };
    let p = more(); await now(); await waitFor(async () => expect(await now()).toHaveTextContent("You were told 20 people and it’s now 100 people.")); expect(button("Take it back to a draft")).toHaveAttribute("data-variant", "primary");
    await user.click(button("Take it back to a draft")!); await screen.findByTestId("designer"); expect(p.one(8).c.status).toBe("draft"); expect(p.one(8).sends.size).toBe(0); cleanup();
    p = more(); vi.spyOn(p.t.backend, "mktPump").mockResolvedValue(undefined); await user.click(await screen.findByRole("button", { name: "Send to 100 people" })); const q = await ask(); expect(q.getByText("100 people get it, starting within a minute.")).toBeInTheDocument();
    await user.click(q.getByRole("button", { name: "Send to 100 people" })); await waitFor(() => expect(p.one(8).c.status).toBe("sending"));
  });
  it("the time it was to go out until has passed: it isn't offered to carry on, only to choose again", async () => {
    stopped("LATE", 0, {}, { stopAt: iso(-MIN) }); expect(await now()).toHaveTextContent(/It was only to go out until .*, \d\d:\d\d, so it can’t carry on\. Nobody has been sent anything\./); expect(button("Send it now")).toBeNull(); expect(button("Take it back to a draft")).toHaveAttribute("data-variant", "primary"); cleanup();
    stopped(null, 40, {}, { stopAt: iso(-MIN) }); await now(); expect(button("Carry on")).toBeNull(); expect(button("Take it back to a draft")).toBeNull(); expect(button("Make a draft for the rest")).toBeInTheDocument();
  });
  it("whoever writes but doesn't send can make the draft for the rest, and is told who can take one back that nobody has had", async () => {
    let p = stopped(null, 40, { campaigns: "write" }, { stopAt: iso(-MIN) }); await now(); expect(screen.queryByText(/^Only .* can/)).toBeNull(); expect(button("Stop for good")).toBeNull(); await user.click(button("Make a draft for the rest")!); await waitFor(() => expect(at()).not.toBe("/crm/campaigns/8"));
    const made = p.one(Number(at().split("/").pop())).c; expect(made).toMatchObject({ status: "draft", brandId: 1 }); expect(made.audience.exclude).toEqual([{ rules: { join: "and", items: [{ field: "$campaign", op: "got", value: "8" }] }, name: expect.stringMatching(/^People who’ve had “/) }]); cleanup();
    p = stopped("LATE", 0, { campaigns: "write" }, { stopAt: iso(-MIN) }); expect(await now()).toHaveTextContent(/Only .+ can take it back to a draft\./); expect(button(/draft/)).toBeNull(); expect(p.one(8).c.status).toBe("paused");
  });
  it("the sending domain has stopped working: whoever can put it right has the way there", async () => {
    stopped("DOMAIN", 40); await now(); await user.click(button("Open Settings")!); expect(at()).toBe("/crm/campaigns/settings"); cleanup();
    stopped("DOMAIN", 40, { campaigns: "send" }); await now(); expect(button("Open Settings")).toBeNull();
  });
  it("Kanbo's own admin has the way to put right what only Kanbo can", async () => {
    admin.is = true; stopped("EVENTS_DOWN", 40); await now(); await user.click(button("Open Kanbo’s admin")!); expect(left).toHaveBeenCalledWith("/admin#campaigns");
  });
});

describe("the rest of the page", () => {
  it("stopped before it went: nobody got it", async () => {
    const p = openPage("/campaigns/6"); await now(); await user.click(button("Stop for good")!); await user.click((await ask()).getByRole("button", { name: "Stop for good" }));
    await waitFor(async () => expect(await title()).toBe("Stopped before it went")); expect(await now()).toHaveTextContent("Nobody was sent anything. To use it again, make a copy."); expect(p.one(6).c.status).toBe("cancelled"); expect(button("Make a draft for the rest")).toBeNull();
  });
  it("the results of one that isn't finished are a page of their own, with the way back", async () => {
    openPage("/campaigns/5"); await now(); await user.click(button("See the results so far")!); expect(at()).toBe("/crm/campaigns/5/report"); expect(await screen.findByText("Report of 5")).toBeInTheDocument(); expect(screen.getByRole("heading", { name: "Results so far" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("link", { name: "We’ve missed you" })); await waitFor(() => expect(at()).toBe("/crm/campaigns/5")); await now();
  });
  it("one that was sent is its results, with the email a press away", async () => {
    openPage("/campaigns/2"); expect(await screen.findByText("Report of 2")).toBeInTheDocument(); await user.click(button("See the email")!); expect(screen.getByRole("dialog", { name: "Preview" })).toBeInTheDocument();
  });
  it("its time was up before everybody had had it: the results say how many, and offer them a draft of their own", async () => {
    const p = stopped(null, 40, {}, { stopAt: iso(-MIN) }); await now(); await act(async () => { await p.t.backend.mktPump(); }); p.again(); expect(await screen.findByText("Report of 8")).toBeInTheDocument(); expect(p.one(8).c.status).toBe("sent");
    expect(await screen.findByText(/^It was only to go out until .*\d\d:\d\d, and 60 people hadn’t had it by then\.$/)).toBeInTheDocument(); await user.click(button("Make a draft for them")!); await waitFor(() => expect(at()).not.toBe("/crm/campaigns/8"));
    const made = p.one(Number(at().split("/").pop())).c; expect(made).toMatchObject({ status: "draft", subject: p.one(8).c.subject }); const { get } = await p.t.backend.mktCount(1, made.audience), all = await p.t.backend.mktCount(1, p.one(8).c.audience); expect(all.get - get).toBe(40);
  });
  it("somebody was left out of one that finished, for a reason of their own: there's nothing to offer", async () => {
    const done = (end: number) => { const p = stopped(null, 40, {}, { stopAt: iso(-MIN) }); for (const x of p.one(8).sends.values()) if (x.status === "queued") Object.assign(x, { status: "skipped", error: "unsubscribed" }); Object.assign(p.one(8).c, { status: "sent", finishedAt: iso(end) }); const read = vi.spyOn(p.t.backend, "mktReport"); p.again(); return read; };
    let read = done(-2 * MIN); expect(await screen.findByText("Report of 8")).toBeInTheDocument(); await wait(50); expect(read).not.toHaveBeenCalled(); expect(button(/^Make a draft/)).toBeNull(); cleanup();
    read = done(0); expect(await screen.findByText("Report of 8")).toBeInTheDocument(); await waitFor(() => expect(read).toHaveBeenCalled()); await wait(50); expect(button(/^Make a draft/)).toBeNull();
  });
  it("one that isn't there says so", async () => { openPage("/campaigns/99"); expect(await screen.findByText("That campaign isn’t here")).toBeInTheDocument(); });
  it("one that didn't load can be asked for again", async () => {
    openPage("/campaigns/6", {}, (_, t) => t.backend.failNext("mktCampaign", new CrmError("OFFLINE", "You’re offline."))); expect(await screen.findByText("This campaign didn’t load")).toBeInTheDocument(); await user.click(button("Try again")!); await now();
  });
});
