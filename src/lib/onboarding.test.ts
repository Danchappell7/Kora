import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import type { OnboardingState, Project, Task } from "../data/types";
import {
  CHECKLIST_CELEBRATE_MS, SETUP_ITEMS, checklistProgress, TOUR_ANCHORS, __resetOnboardingMemory, __resetTourBus, applyOnboardingPatch, checklistView,
  createTourSample, declineTour, demoOnboardingState, dismissSetupChecklist, onTourDecline, onTourRequest, onboardingFailure,
  onboardingPatch, removeTourSample, resumeIndex, saveOnboarding, saveOnboardingChange, setupItemsFor, shouldAutoStartTour,
  setupSignals, showSetupChecklist, startTour, tickSetupItem, tourSamplePlan, tourState, tourSteps, tourWanted, useShowSetupChecklist,
  useOnboardingState, useTourWanted, withSignalTicks, type TourSampleDeps,
  PERSONAL_SETUP_ITEMS, IMPORTED_AT_TASKS, PILOT_SIZE, parseOnboardingState,
} from "./onboarding";

const NOW = new Date("2026-10-09T10:00:00+01:00");
const inApp = (fn: () => void) => { const w = window as { Capacitor?: unknown }; w.Capacitor = { isNativePlatform: () => true }; try { fn(); } finally { delete w.Capacitor; } };
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); __resetTourBus(); __resetOnboardingMemory(); });
afterEach(() => { vi.useRealTimers(); });

describe("the tour's steps", () => {
  it("owners and admins: the five places, ⌘K, capture Q, Plan my day P, the task panel, Inbox triage, then inviting the team", () => {
    const s = tourSteps("owner");
    expect(s.map((x) => x.id)).toEqual(["places", "search", "capture", "plan-day", "task-panel", "inbox-triage", "invite"]);
    expect(s.map((x) => x.kbd ?? null)).toEqual([null, "⌘K", "Q", "P", null, null, null]);
    expect(s.find((x) => x.id === "plan-day")!.route).toEqual({ view: "plan" });
    expect(s.find((x) => x.id === "inbox-triage")!.route).toEqual({ view: "inbox" });
    expect(s.find((x) => x.id === "task-panel")!.opensTask).toBe(true);
    // every anchor is one of the contract's
    for (const x of s) if (x.anchor) expect(Object.keys(TOUR_ANCHORS)).toContain(x.anchor);
  });
  it("members: the same, without the admin step", () => {
    expect(tourSteps("member").map((x) => x.id)).toEqual(["places", "search", "capture", "plan-day", "task-panel", "inbox-triage"]);
  });
  it("guests: reading-only steps, never one that creates or plans", () => {
    const s = tourSteps("guest");
    expect(s.map((x) => x.id)).toEqual(["places", "search", "task-panel", "inbox-triage"]);
    const words = s.map((x) => `${x.body} ${x.touchBody ?? ""}`).join(" ");
    expect(words).not.toMatch(/Press Q|Plan my day|adds to Today|New task/);
    expect(words).toMatch(/comment/);
  });
  it("every step has words for a phone too, and British spelling", () => {
    for (const role of ["owner", "member", "guest"] as const) {
      for (const x of tourSteps(role)) {
        if (x.id !== "invite") expect(x.touchBody, `${role} ${x.id}`).toBeTruthy();
        expect(`${x.title} ${x.body} ${x.touchBody ?? ""}`).not.toMatch(/\b(color|organize|prioritize|favorite)\b/i);
      }
    }
  });
  it("in a team workspace (0057): Waiting on, Pulse, Goals and project updates too; a guest only reads the updates", () => {
    const team = { team: true, projectId: "p-1" };
    expect(tourSteps("owner", team).map((x) => x.id)).toEqual(["places", "search", "capture", "plan-day", "task-panel", "inbox-triage", "waiting", "pulse", "goals", "updates", "invite"]);
    expect(tourSteps("member", team).map((x) => x.id)).toEqual(["places", "search", "capture", "plan-day", "task-panel", "inbox-triage", "waiting", "pulse", "goals", "updates"]);
    expect(tourSteps("guest", team).map((x) => x.id)).toEqual(["places", "search", "task-panel", "inbox-triage", "updates"]);
    const s = tourSteps("member", team);
    expect(s.find((x) => x.id === "waiting")!.route).toEqual({ view: "tasks", tab: "waiting" });
    expect(s.find((x) => x.id === "pulse")!.route).toEqual({ view: "pulse" });
    expect(s.find((x) => x.id === "goals")!.route).toEqual({ view: "goals" });
    expect(s.find((x) => x.id === "updates")!.route).toEqual({ view: "project", projectId: "p-1", tab: "updates" });
    for (const x of s) if (x.anchor) expect(Object.keys(TOUR_ANCHORS)).toContain(x.anchor);
    for (const role of ["owner", "member", "guest"] as const) for (const x of tourSteps(role, team)) if (x.id !== "invite") expect(x.touchBody, `${role} ${x.id}`).toBeTruthy();
    // in a team workspace you're already in one: the last step is your pilot group, not the switcher
    const last = (steps: ReturnType<typeof tourSteps>) => steps[steps.length - 1].body;
    expect(last(tourSteps("owner", team))).toMatch(/Invite a few people from Team › People/);
    expect(last(tourSteps("owner", team))).not.toMatch(/switcher/);
    expect(last(tourSteps("owner"))).toMatch(/switcher/);
    // a guest's words never ask them to post
    expect(tourSteps("guest", team).find((x) => x.id === "updates")!.body).toMatch(/reply/);
    // no project to open: the updates step is a centred card
    expect(tourSteps("member", { team: true }).find((x) => x.id === "updates")).toMatchObject({ anchor: null });
    expect(tourSteps("member", { team: true }).find((x) => x.id === "updates")!.route).toBeUndefined();
    // resuming counts the team's steps
    expect(resumeIndex("owner", "goals", team)).toBe(8);
    expect(resumeIndex("owner", "goals")).toBe(0);
  });
  it("resumes at the saved step (or the start when the role's tour doesn't have it)", () => {
    expect(resumeIndex("owner", "plan-day")).toBe(3);
    expect(resumeIndex("guest", "inbox-triage")).toBe(3);
    expect(resumeIndex("guest", "capture")).toBe(0);
    expect(resumeIndex("member", "invite")).toBe(0);
    expect(resumeIndex("member", null)).toBe(0);
  });
});

describe("when the tour starts by itself", () => {
  it("a new person who hasn't started it; one part-way through (any account); never once done or skipped", () => {
    expect(shouldAutoStartTour({}, { isNewAccount: true })).toBe(true);
    expect(shouldAutoStartTour({}, { isNewAccount: false })).toBe(false);
    expect(shouldAutoStartTour({ tour: { step: "search", done: false } }, { isNewAccount: false })).toBe(true);
    expect(shouldAutoStartTour({ tour: { step: null, done: true } }, { isNewAccount: true })).toBe(false);
    expect(shouldAutoStartTour({ tour: { step: null, done: false, skipped: true } }, { isNewAccount: true })).toBe(false);
    expect(shouldAutoStartTour({ tour: { step: "search", done: false, skipped: true } }, { isNewAccount: true })).toBe(false);
    // a tour record with no step that's neither done nor skipped (never got going): only new accounts aren't asked twice
    expect(shouldAutoStartTour({ tour: { step: null, done: false } }, { isNewAccount: true })).toBe(false);
  });
  it("never by itself in the phone app, not even half done; it still can be asked for", () => {
    inApp(() => {
      expect(shouldAutoStartTour({}, { isNewAccount: true })).toBe(false);
      expect(shouldAutoStartTour({ tour: { step: "search", done: false } }, { isNewAccount: false })).toBe(false);
      startTour({ from: "help" }); expect(tourWanted()).toBe(true);
    });
  });
  it("in the app its words are about the app's own bar and menu", () => {
    const places = (ctx: Parameters<typeof tourSteps>[1]) => tourSteps("member", ctx)[0].touchBody;
    expect(places({ app: true, crmInBar: true })).toBe("Today, My tasks, Inbox and your CRM sit in the bar at the bottom. The menu at the top left opens Projects, Team and your workspaces.");
    for (const ctx of [{}, { app: true }]) expect(places(ctx)).toMatch(/More opens Projects/);      // (no CRM: the bar has More, as on the website)
    const last = (ctx: Parameters<typeof tourSteps>[1]) => tourSteps("owner", ctx).slice(-1)[0];
    expect(last({ app: true, crmInBar: true }).touchBody).toMatch(/the switcher at the top of the menu/); expect(last({}).touchBody).toBeUndefined();
    for (const s of tourSteps("owner", { team: true, app: true, crmInBar: true })) expect(s.touchBody ?? s.body, s.id).not.toMatch(/\bMore\b|sidebar|Press |⌘/);
  });
  it("tour states: a move, a finish, a skip", () => {
    expect(tourState("member", { step: "search" })).toEqual({ step: "search", done: false, skipped: false, role: "member", updatedAt: NOW.toISOString() });
    expect(tourState("owner", "done")).toMatchObject({ step: null, done: true, skipped: false });
    expect(tourState("guest", "skipped")).toMatchObject({ step: null, done: false, skipped: true, role: "guest" });
  });
});

describe("asking the TourHost", () => {
  it("a request made before the (lazy) TourHost listens is delivered when it subscribes", async () => {
    expect(tourWanted()).toBe(false);
    startTour({ from: "help" });
    expect(tourWanted()).toBe(true);
    const cb = vi.fn();
    const off = onTourRequest(cb);
    await Promise.resolve();
    expect(cb).toHaveBeenCalledWith({ from: "help" });
    startTour({ from: "again" });
    expect(cb).toHaveBeenLastCalledWith({ from: "again" });
    off();
    startTour();
    expect(cb).toHaveBeenCalledTimes(2);
  });
  it("a decline goes to decline listeners only", async () => {
    const start = vi.fn(), decline = vi.fn();
    declineTour({ from: "onboarding" });
    onTourRequest(start);
    onTourDecline(decline);
    await Promise.resolve();
    expect(start).not.toHaveBeenCalled();
    expect(decline).toHaveBeenCalledWith({ from: "onboarding" });
  });
  it("useTourWanted turns true once asked (so the host mounts the TourHost)", () => {
    const { result } = renderHook(() => useTourWanted());
    expect(result.current).toBe(false);
    act(() => startTour());
    expect(result.current).toBe(true);
  });
});

describe("the “Get set up” checklist", () => {
  it("items by role; guests only get the ones they can do", () => {
    expect(setupItemsFor("owner")).toEqual([...SETUP_ITEMS.owner]);
    expect(setupItemsFor("member")).toEqual([...SETUP_ITEMS.member]);
    expect(setupItemsFor("guest")).toEqual(["install_app", "set_notifications"]);
  });
  it("a team's owners and admins get the rollout list (0057): no Slack, no company domain", () => {
    expect(SETUP_ITEMS.owner).toEqual(["pick_pack", "import_work", "invite_pilot", "set_update_day", "post_update"]);
    expect(SETUP_ITEMS.owner).not.toContain("connect_slack");
    expect(SETUP_ITEMS.owner).not.toContain("add_domain");
  });
  it("Personal keeps its own short list; the host can leave out what this person can't do there (the domain is a site admin's)", () => {
    expect(setupItemsFor("owner", { personal: true })).toEqual([...PERSONAL_SETUP_ITEMS]);
    expect(setupItemsFor("owner", { personal: true, hidden: ["add_domain"] })).toEqual(["invite_team", "connect_calendar"]);
    const v = checklistView("owner", {}, { invite_team: true, connect_calendar: true }, { personal: true, hidden: ["add_domain"] });
    expect([v.done, v.total, v.complete]).toEqual([2, 2, true]);
    expect(showSetupChecklist("owner", {}, { invite_team: true, connect_calendar: true }, { personal: true, hidden: ["add_domain"] })).toBe(false);
    // a team without update days yet (before 0053): that item's left out
    expect(setupItemsFor("owner", { hidden: ["set_update_day"] })).toEqual(["pick_pack", "import_work", "invite_pilot", "post_update"]);
  });
  it("in the phone app the widget takes the place of installing it, and ticks itself once it's there", () => {
    expect(setupItemsFor("member", { inApp: true })).toEqual(["plan_day", "complete_task", "add_widget", "set_notifications"]);
    expect(setupItemsFor("guest", { inApp: true })).toEqual(["add_widget", "set_notifications"]);
    expect(setupItemsFor("owner", { inApp: true })).toEqual([...SETUP_ITEMS.owner]);
    const item = checklistView("member", {}, setupSignals({ widget: true }), { inApp: true }).items[2];
    expect(item).toMatchObject({ label: "Put your day on your Home Screen", done: true, auto: true });
    expect(checklistView("member", tickSetupItem({}, "add_widget", true, NOW), {}, { inApp: true }).items[2].done).toBe(true);
  });
  it("what the phone app offered and they answered is kept in their record", () => {
    const was: OnboardingState = { phone: { notices: NOW.toISOString() } }, next: OnboardingState = { phone: { ...was.phone, widget: NOW.toISOString() } };
    expect(onboardingPatch(was, next)).toMatchObject({ phone: { notices: NOW.toISOString(), widget: NOW.toISOString() } });
    expect(parseOnboardingState({ phone: { widget: "2027-01-01", notices: 3, other: "x" } })).toEqual({ phone: { widget: "2027-01-01" } }); expect(parseOnboardingState({ phone: "x" })).toEqual({});
  });
  it("signals from the app's own facts", () => {
    expect(setupSignals({ teammates: 2, calendars: 0, slack: true, plannedToday: true, installed: false })).toEqual({
      invite_team: true, connect_calendar: false, add_domain: false, connect_slack: true,
      plan_day: true, complete_task: false, install_app: false, add_widget: false, set_notifications: false,
      pick_pack: false, import_work: false, invite_pilot: false, set_update_day: false, post_update: false,
    });
    // a team's rollout: three projects (what a pack makes), an established backlog, a pilot group of three, the update day, an update
    expect(setupSignals({ projects: 3, tasks: IMPORTED_AT_TASKS, teammates: PILOT_SIZE, updateDaySet: true, postedUpdate: true })).toMatchObject({
      pick_pack: true, import_work: true, invite_pilot: true, set_update_day: true, post_update: true,
    });
    expect(setupSignals({ projects: 2, tasks: IMPORTED_AT_TASKS - 1, teammates: PILOT_SIZE - 1 })).toMatchObject({ pick_pack: false, import_work: false, invite_pilot: false });
  });
  it("counts manual ticks and what the app can see; signal ticks can't be unticked", () => {
    const state: OnboardingState = { checklist: { done: { invite_team: "2026-10-08T09:00:00.000Z" } } };
    const v = checklistView("owner", state, { connect_calendar: true, plan_day: true }, { personal: true });
    expect(v.items.map((i) => [i.id, i.done, !!i.auto])).toEqual([
      ["invite_team", true, false], ["connect_calendar", true, true], ["add_domain", false, false],
    ]);
    expect([v.done, v.total, v.complete]).toEqual([2, 3, false]);
    expect(v.items[0]).toMatchObject({ label: "Invite your team", action: "Invite" });
    expect(showSetupChecklist("owner", state, {}, { personal: true })).toBe(true);
  });
  it("a team's rollout items are ticked per workspace: a second business starts from nothing", () => {
    const one = { workspaceId: "ws-1" }, two = { workspaceId: "ws-2" };
    let s = tickSetupItem({}, "pick_pack", true, NOW, one);
    expect(s.checklist?.teams).toEqual({ "ws-1": { pick_pack: NOW.toISOString() } });
    expect(s.checklist?.done).toBeUndefined();
    expect(checklistView("owner", s, {}, one).items.find((i) => i.id === "pick_pack")?.done).toBe(true);
    expect(checklistView("owner", s, {}, two).items.find((i) => i.id === "pick_pack")?.done).toBe(false);
    // what the app sees in one business is kept for that business
    s = withSignalTicks("owner", s, { invite_pilot: true, set_update_day: true }, NOW, one)!;
    expect(Object.keys(s.checklist?.teams?.["ws-1"] ?? {}).sort()).toEqual(["invite_pilot", "pick_pack", "set_update_day"]);
    expect(checklistProgress("owner", s, {}, two).done).toBe(0);
    expect(checklistProgress("owner", s, {}, one).done).toBe(3);
    // with no workspace to keep them in, team items aren't ticked
    expect(tickSetupItem({}, "pick_pack", true, NOW)).toEqual({});
    expect(withSignalTicks("owner", {}, { pick_pack: true }, NOW)).toBeNull();
    // and they read back through the profile
    expect(parseOnboardingState(JSON.parse(JSON.stringify(s))).checklist?.teams?.["ws-1"]?.pick_pack).toBe(NOW.toISOString());
  });
  it("the shell's word-free count agrees with the card's view, for every role and mix of ticks", () => {
    const state: OnboardingState = { checklist: { done: { plan_day: "a", connect_slack: "b", install_app: "c" } } };
    const signals = { invite_team: true, set_notifications: true, complete_task: true };
    for (const role of ["owner", "member", "guest"] as const) {
      for (const opts of [{}, { hidden: ["add_domain", "plan_day"] as const }]) {
        const { items: _items, ...v } = checklistView(role, state, signals, opts);
        expect(checklistProgress(role, state, signals, opts)).toEqual(v);
      }
    }
  });
  it("complete or dismissed: no card", () => {
    const all = { install_app: true, set_notifications: true };
    expect(checklistView("guest", {}, all).complete).toBe(true);
    expect(showSetupChecklist("guest", {}, all)).toBe(false);
    expect(showSetupChecklist("member", { checklist: { dismissedAt: NOW.toISOString() } }, {})).toBe(false);
    expect(showSetupChecklist("member", dismissSetupChecklist(dismissSetupChecklist({}, true), false), {})).toBe(true);
  });
  it("ticks and unticks by hand, keeping the first tick's time", () => {
    const a = tickSetupItem({}, "plan_day", true);
    expect(a.checklist?.done).toEqual({ plan_day: NOW.toISOString() });
    vi.setSystemTime(new Date(NOW.getTime() + 60_000));
    expect(tickSetupItem(a, "plan_day", true).checklist?.done?.plan_day).toBe(NOW.toISOString());
    expect(tickSetupItem(a, "plan_day", false).checklist?.done).toEqual({});
  });
  it("records what the app can see, once (only the role's items)", () => {
    const s = withSignalTicks("member", { checklist: { done: { plan_day: "x" } } }, { plan_day: true, install_app: true, invite_team: true });
    expect(s?.checklist?.done).toEqual({ plan_day: "x", install_app: NOW.toISOString() });
    expect(withSignalTicks("member", s!, { install_app: true })).toBeNull();
  });
  it("useShowSetupChecklist keeps the card for its celebration, then lets it go (and never answers false in between)", () => {
    let state: OnboardingState = { checklist: { done: { install_app: "a" } } };
    const answers: boolean[] = [];
    const { result, rerender } = renderHook(() => { const v = useShowSetupChecklist("guest", state, {}); answers.push(v); return v; });
    expect(result.current).toBe(true);
    state = tickSetupItem(state, "set_notifications", true);
    rerender();
    expect(result.current).toBe(true);
    // every render answered true, the one where the last item was ticked included: the host never unmounts the card
    expect(answers).not.toContain(false);
    act(() => { vi.advanceTimersByTime(CHECKLIST_CELEBRATE_MS - 10); });
    expect(result.current).toBe(true);
    act(() => { vi.advanceTimersByTime(20); });
    expect(result.current).toBe(false);
  });
  it("…but never celebrates a list that was already complete, or one that was dismissed", () => {
    const { result } = renderHook(() => useShowSetupChecklist("guest", {}, { install_app: true, set_notifications: true }));
    expect(result.current).toBe(false);
    let state: OnboardingState = {};
    const h = renderHook(() => useShowSetupChecklist("guest", state, {}));
    state = dismissSetupChecklist(state, true);
    h.rerender();
    expect(h.result.current).toBe(false);
  });
});

describe("saving (merge_onboarding's rules)", () => {
  it("one level deep; null removes a key; unknown keys dropped", () => {
    const s: OnboardingState = { v: 1, tour: { step: "search", done: false }, momentum: { streakHidden: true } };
    expect(applyOnboardingPatch(s, { tour: { step: null, done: true }, sample: null })).toEqual({ v: 1, tour: { step: null, done: true }, momentum: { streakHidden: true } });
    expect(applyOnboardingPatch(s, { momentum: null })).toEqual({ v: 1, tour: { step: "search", done: false } });
    expect(applyOnboardingPatch({}, { pwned: true } as never)).toEqual({});
  });
  it("the patch from one state to the next: changed keys only, removed ones as null, never someone else's key", () => {
    const prev: OnboardingState = { v: 1, tour: { step: "search", done: false }, momentum: { streakHidden: true }, sample: { projectId: "p", taskIds: [], createdAt: "x" } };
    const next: OnboardingState = { v: 1, tour: { step: "capture", done: false }, momentum: { streakHidden: true } };
    expect(onboardingPatch(prev, next)).toEqual({ tour: { step: "capture", done: false }, sample: null });
    expect(onboardingPatch(next, next)).toEqual({});
    expect(onboardingPatch({}, { checklist: { dismissedAt: "d" } })).toEqual({ checklist: { dismissedAt: "d" }, v: 1 });
  });
  it("All businesses is a choice of its own (businesses.all), kept only as true", () => {
    expect(onboardingPatch({ v: 1 }, { v: 1, businesses: { all: true } })).toEqual({ businesses: { all: true } });
    expect(onboardingPatch({ v: 1, businesses: { all: true } }, { v: 1, businesses: {} })).toEqual({ businesses: {} });
    expect(applyOnboardingPatch({ v: 1 }, { businesses: { all: true } })).toEqual({ v: 1, businesses: { all: true } });
    expect(applyOnboardingPatch({ v: 1 }, { businesses: { all: "yes" } } as never)).toEqual({ v: 1, businesses: {} });
  });
  it("demo mode keeps it in memory, on top of the state the app shows", async () => {
    expect(await saveOnboarding({ tour: { step: "places", done: false } }, { momentum: { recapHidden: true } }))
      .toEqual({ tour: { step: "places", done: false }, momentum: { recapHidden: true } });
    expect(await saveOnboarding({ checklist: { done: { plan_day: "t" } } })).toEqual({
      tour: { step: "places", done: false }, momentum: { recapHidden: true }, checklist: { done: { plan_day: "t" } },
    });
    const prev = { tour: { step: "places", done: false } };
    expect(await saveOnboardingChange(prev, { ...prev, checklist: { dismissedAt: "d" } })).toEqual({ v: 1, tour: { step: "places", done: false }, checklist: { dismissedAt: "d" } });
  });
  it("useOnboardingState: shows a change at once, keeps what was saved, follows a reloaded profile", async () => {
    let profile: OnboardingState | undefined = { momentum: { recapHidden: true } };
    const { result, rerender } = renderHook(() => useOnboardingState(profile));
    expect(result.current[0]).toEqual({ momentum: { recapHidden: true } });
    act(() => result.current[1](tickSetupItem(result.current[0], "plan_day", true)));
    expect(result.current[0].checklist?.done?.plan_day).toBe(NOW.toISOString());
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(result.current[0]).toEqual({ v: 1, momentum: { recapHidden: true }, checklist: { done: { plan_day: NOW.toISOString() } } });
    profile = { tour: { step: null, done: true } };
    rerender();
    expect(result.current[0]).toEqual({ tour: { step: null, done: true } });
    const stored: OnboardingState = { tour: { step: null, done: true }, sample: { projectId: "p", taskIds: [], createdAt: "c" } };
    act(() => result.current[2](stored));
    expect(result.current[0]).toBe(stored);
  });
  it("failures by kind", () => {
    expect(onboardingFailure({ message: "not authorized" })).toBe("not_allowed");
    expect(onboardingFailure({ message: "permission denied for function merge_onboarding", code: "42501" })).toBe("not_allowed");
    expect(onboardingFailure({ message: "invalid patch" })).toBe("invalid");
    expect(onboardingFailure({ message: 'new row violates check constraint "profiles_onboarding_shape"', code: "23514" })).toBe("too_big");
    expect(onboardingFailure({ message: "Could not find the function public.merge_onboarding(p_patch) in the schema cache", code: "PGRST202" })).toBe("unavailable");
    expect(onboardingFailure(new TypeError("Failed to fetch"))).toBe("network");
    expect(onboardingFailure("boom")).toBe("error");
  });
  it("the demo profile's first run: tour done, one item ticked", () => {
    const d = demoOnboardingState(NOW);
    expect(d.tour).toMatchObject({ done: true, step: null });
    expect(checklistView("owner", d, {}, { personal: true }).done).toBe(1);
  });
  it("the welcome cards put away are kept per workspace, and saved as one key", () => {
    const s = parseOnboardingState({ welcomed: { "ws-1": "2026-11-10T09:00:00.000Z", "": "x", "ws-2": 4 } });
    expect(s.welcomed).toEqual({ "ws-1": "2026-11-10T09:00:00.000Z" });
    expect(onboardingPatch({}, { welcomed: { "ws-1": "a" } })).toEqual({ welcomed: { "ws-1": "a" }, v: 1 });
  });
});

describe("the sample project, through the lean module", () => {
  const fakeDeps = () => {
    const tasks: Task[] = [];
    const deps: TourSampleDeps = {
      createProject: vi.fn(async (input) => ({ id: "proj-1", ...input } as Project)),
      createTasks: vi.fn(async (ts: Task[]) => { tasks.push(...ts); return ts; }),
      addDependency: vi.fn(async () => {}),
      createDoc: vi.fn(async () => ({ id: "doc-1" })),
      deleteProject: vi.fn(async () => {}),
    };
    return { deps, tasks };
  };
  it("plan is re-exported and pure", () => {
    const ctx = { today: NOW, currentUserId: "me", workspaceId: null };
    expect(tourSamplePlan(ctx)).toEqual(tourSamplePlan(ctx));
  });
  it("create records it in profiles.onboarding.sample; remove forgets it", async () => {
    const { deps, tasks } = fakeDeps();
    const state = await createTourSample(deps, { today: NOW, currentUserId: "me", workspaceId: null, current: { tour: { step: null, done: true } } });
    expect(state.tour).toEqual({ step: null, done: true });
    expect(state.sample).toMatchObject({ projectId: "proj-1", docId: "doc-1", createdAt: NOW.toISOString() });
    expect(state.sample!.taskIds).toEqual(tasks.map((t) => t.id));
    expect(state.sample!.taskIds[0]).toBe(tasks.find((t) => t.title.startsWith("Start here"))!.id);
    const after = await removeTourSample(deps, state);
    expect(deps.deleteProject).toHaveBeenCalledWith("proj-1");
    expect(after.sample).toBeUndefined();
    expect(after.tour).toEqual({ step: null, done: true });
  });
  it("demo mode: one already recorded is the answer (nothing new is made); a second create after the first adds nothing", async () => {
    const { deps } = fakeDeps();
    const first = await createTourSample(deps, { today: NOW, currentUserId: "me", workspaceId: null, current: {} });
    const again = await createTourSample(deps, { today: NOW, currentUserId: "me", workspaceId: null, current: first });
    expect(again).toBe(first);
    expect(deps.createProject).toHaveBeenCalledTimes(1);
  });
  it("a failed removal keeps it (so “Remove” stays on offer)", async () => {
    const { deps } = fakeDeps();
    deps.deleteProject = vi.fn(async () => { throw new Error("Failed to fetch"); });
    const s: OnboardingState = { sample: { projectId: "p", taskIds: [], createdAt: "c" } };
    await expect(removeTourSample(deps, s)).rejects.toThrow("Failed to fetch");
  });
});

describe("the shell's first download stays lean", () => {
  // Rollup puts a module the shell imports in the first download with every export a lazy chunk uses from it,
  // and runs (so keeps) any module with load-time side effects. The words and the sample must stay lazy.
  const read = async (f: string) => {
    const nodeFs = "node:fs";
    const { readFileSync } = (await import(/* @vite-ignore */ nodeFs)) as { readFileSync: (p: string, enc: string) => string };
    const { cwd } = (globalThis as unknown as { process: { cwd(): string } }).process;
    return readFileSync(`${cwd()}/src/lib/${f.replace("./", "")}`, "utf8");
  };
  it("lib/onboarding only re-exports the words and the sample; they never import it back (types aside)", async () => {
    const lean = await read("./onboarding.ts");
    expect(lean).not.toMatch(/^import \{[^}]*\b(tourSteps|resumeIndex|checklistView|SETUP_COPY|tourSamplePlan|buildTourSample)\b[^}]*\} from/m);
    // making and removing the sample load on demand (./tourSample, which loads the sample's own module in turn)
    expect(lean).toMatch(/await import\("\.\/tourSample"\)/);
    expect(lean).not.toMatch(/^import [^\n]* from "\.\/tourSample";/m);
    expect(await read("./tourSample.ts")).toMatch(/await import\("\.\/onboardingSample"\)/);
    for (const f of ["./onboardingCopy.ts", "./onboardingSample.ts", "./onboardingItems.ts"]) {
      expect(await read(f), f).not.toMatch(/^import \{[^}]*\} from "\.\/onboarding";/m);
    }
  });
  it("the words module does nothing at load (no top-level spreads or calls)", async () => {
    const copy = await read("./onboardingCopy.ts");
    expect(copy).not.toMatch(/^const [^\n]*=\s*\{\s*\.\.\./m);
    expect(copy).not.toMatch(/^const [^\n]*=\s*[\w.]+\(/m);
  });
});
