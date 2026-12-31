import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act, within, waitFor } from "@testing-library/react";
import { TeamView, WorkspaceSettingsPanel, transferQuestion } from "./TeamView";
import type { Task, WorkspaceMember } from "../../data/types";
import { WORKSPACES, setReferenceData } from "../../data/data";
import { noteAccessSchema, resetAccessSchema } from "../../lib/projectAccess";

const task = { id: "t1", title: "Q3 budget", projectId: "p-launch", status: "todo", assigneeId: "m-1", aiScore: 1 } as unknown as Task;

beforeEach(() => { localStorage.clear(); });
afterEach(() => { vi.useRealTimers(); });

const WS = "ws-foundrise";
const member = (p: Partial<WorkspaceMember> & { id: string }): WorkspaceMember => ({
  workspaceId: WS, userId: null, email: "x@foundrise.example", name: "", role: "member", status: "active", ...p,
});
function team(members: WorkspaceMember[], extra: Partial<Parameters<typeof TeamView>[0]> = {}) {
  const props = {
    tasks: [task], workspace: WS, currentUserId: "m-self", myRole: "owner" as const,
    workspaces: [{ id: WS, name: "Foundrise", ownerId: "m-self" }],
    members, onInvite: vi.fn(), onRemoveMember: vi.fn(), onNewWorkspace: vi.fn(), ...extra,
  };
  const utils = render(<TeamView {...props} />);
  return { ...utils, props };
}
/** People › Invite people opens the invite dialog; its field is "Emails". */
const openInvite = () => { fireEvent.click(screen.getByRole("button", { name: "Invite people" })); return screen.getByLabelText("Emails"); };

describe("TeamView", () => {
  it("0057: opens on its invite sheet when asked (Get set up's pilot group), once; the health card can open it too", () => {
    const onInviteOpened = vi.fn();
    const healthSlot = vi.fn(({ openInvite: open }: { openInvite: () => void }) => <button type="button" onClick={open}>Health: invite</button>);
    const { unmount, props } = team([], { inviteNow: true, onInviteOpened, healthSlot });
    expect(screen.getByLabelText("Emails")).toBeInTheDocument();
    expect(onInviteOpened).toHaveBeenCalledTimes(1);
    unmount();
    // (said back, so the host stops asking: coming back to People doesn't open it again)
    render(<TeamView {...props} inviteNow={false} onInviteOpened={onInviteOpened} healthSlot={healthSlot} />);
    expect(screen.queryByLabelText("Emails")).toBeNull();
    expect(onInviteOpened).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Health: invite" }));
    expect(screen.getByLabelText("Emails")).toBeInTheDocument();
  });

  it("shows the live profile name before the invite-row name or email", () => {
    team([member({ id: "w1", userId: "m-1", email: "maya@foundrise.example", name: "maya" })]);
    expect(screen.getByText("Maya Lin")).toBeInTheDocument();
  });

  it("0066: somebody who joined with another account: its address, and for whoever invites, the one they were invited at", () => {
    const ada = member({ id: "w1", userId: "u-ada", name: "Ada", email: "ada@people.example", invitedEmail: "ana@acme.example" });
    const { unmount } = team([ada]);
    expect(screen.getByText("ada@people.example · Invited as ana@acme.example")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Ada"));
    expect(within(screen.getByRole("dialog")).getByText("Invited as ana@acme.example")).toBeInTheDocument();
    unmount();
    team([ada], { myRole: "member" });
    expect(screen.getByText("ada@people.example")).toBeInTheDocument();
    expect(screen.queryByText(/ana@acme/)).toBeNull();
  });

  it("0066: a member already by their account's address; the one they were invited at may belong to somebody else, who can be invited", async () => {
    const onInvite = vi.fn(async () => ({ id: "w2" }));
    team([member({ id: "w1", userId: "u-ada", name: "Ada", email: "ada@people.example", invitedEmail: "ana@acme.example" })], { onInvite });
    const field = openInvite();
    fireEvent.change(field, { target: { value: "Ada@people.example" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Send invite" })); });
    expect(screen.getByRole("status")).toHaveTextContent("Ada is already a member");
    expect(onInvite).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: "ana@acme.example" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Send 1 invite" })); });
    expect(onInvite).toHaveBeenCalledWith(WS, "ana@acme.example", "member");
    expect(screen.getByRole("status")).toHaveTextContent("Invited ana@acme.example");
  });

  it("shows the server's reason inline when an invite fails, and keeps the email", async () => {
    const onInvite = vi.fn().mockRejectedValue(new Error("already a member — change their role from the team list"));
    team([], { onInvite });
    const input = openInvite();
    fireEvent.change(input, { target: { value: "Sam@Partner.example" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Send 1 invite" })); });
    expect(onInvite).toHaveBeenCalledWith(WS, "sam@partner.example", "member");
    expect(screen.getByRole("status")).toHaveTextContent("sam@partner.example is already a member");
    expect(input).toHaveValue("Sam@Partner.example");
  });

  it("stops before calling the server when the email is already an active member", async () => {
    const onInvite = vi.fn();
    team([member({ id: "w1", userId: "m-1", email: "maya@foundrise.example" })], { onInvite });
    fireEvent.change(openInvite(), { target: { value: "maya@foundrise.example" } });
    // nobody new to invite: the button doesn't promise one
    expect(screen.queryByRole("button", { name: "Send 1 invite" })).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Send invite" })); });
    expect(onInvite).not.toHaveBeenCalled();
    expect(screen.getByRole("status")).toHaveTextContent("Maya Lin is already a member");
  });

  it("confirms a successful invite inline and clears the field", async () => {
    const onInvite = vi.fn().mockResolvedValue({});
    team([], { onInvite });
    const input = openInvite();
    fireEvent.change(input, { target: { value: "new@foundrise.example" } });
    fireEvent.change(screen.getByLabelText("Invite as role"), { target: { value: "admin" } });
    await act(async () => { fireEvent.submit(input.closest("form")!); });
    expect(screen.getByRole("status")).toHaveTextContent("Invited new@foundrise.example as an admin");
    expect(input).toHaveValue("");
  });

  it("says 'sign up or sign in' — invitees who already have an account join on their next sign-in", async () => {
    const onInvite = vi.fn().mockResolvedValue({});
    team([], { onInvite });
    const input = openInvite();
    fireEvent.change(input, { target: { value: "new@foundrise.example" } });
    await act(async () => { fireEvent.submit(input.closest("form")!); });
    expect(screen.getByRole("status")).toHaveTextContent("They'll join when they sign up or sign in with that email.");
  });

  it("shows the store's rewritten server messages as plain sentences", async () => {
    const onInvite = vi.fn()
      .mockRejectedValueOnce(new Error("Only the workspace owner can add admins."))
      .mockRejectedValueOnce(new Error("Only workspace owners and admins can invite people."))
      .mockRejectedValueOnce(new Error("Couldn't create the invite. Please try again."));
    team([], { onInvite });
    const input = openInvite();
    const send = async () => {
      fireEvent.change(input, { target: { value: "new@foundrise.example" } });
      await act(async () => { fireEvent.submit(input.closest("form")!); });
      return screen.getByRole("status").textContent;
    };
    expect(await send()).toBe("Only the workspace owner can invite admins.");
    expect(await send()).toBe("Only owners and admins can invite people to this workspace.");
    expect(await send()).toBe("Couldn't create the invite. Please try again.");
  });

  it("claims nothing when onInvite doesn't return a promise (the caller reports failures itself)", async () => {
    const toastError = vi.fn();
    // shaped like an App handler that catches its own error and returns nothing
    const onInvite = vi.fn(() => { Promise.reject(new Error("not authorized")).catch((e: Error) => toastError(e.message)); });
    team([member({ id: "p1", email: "guest@partner.example", role: "guest", status: "invited" })], { onInvite });
    const input = openInvite();
    fireEvent.change(input, { target: { value: "new@foundrise.example" } });
    await act(async () => { fireEvent.submit(input.closest("form")!); });
    expect(onInvite).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("status")).toHaveTextContent(/^$/);
    expect(input).toHaveValue("");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Resend invite to guest@partner.example" })); });
    expect(onInvite).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/Invite refreshed|Invite re-sent/)).toBeNull();
    expect(screen.getByRole("button", { name: "Resend invite to guest@partner.example" })).not.toBeDisabled();
    expect(toastError).toHaveBeenCalled();
  });

  it("pending invites can be re-sent (then wait a minute) and their sign-up link copied", async () => {
    const onInvite = vi.fn().mockResolvedValue({});
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    team([member({ id: "p1", email: "guest@partner.example", role: "guest", status: "invited" })], { onInvite });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Resend invite to guest@partner.example" })); });
    expect(onInvite).toHaveBeenCalledWith(WS, "guest@partner.example", "guest");
    // no promise that an email went out: the send may be skipped or not set up
    expect(screen.getByText("Invite refreshed")).toBeInTheDocument();
    expect(screen.getByText(/If the email doesn't reach them, copy the sign-up link/)).toBeInTheDocument();
    const cooling = screen.getByRole("button", { name: /Invite refreshed \(guest@partner\.example\) — you can resend in a minute/ });
    expect(cooling).toBeDisabled();
    fireEvent.click(cooling);
    expect(onInvite).toHaveBeenCalledTimes(1);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Copy sign-up link for guest@partner.example" })); });
    expect(writeText).toHaveBeenCalledWith(window.location.origin + "/");
    expect(screen.getByText("Link copied")).toBeInTheDocument();
    // the link is the sign-up page; the invite is the address, so it has to be that exact one
    expect(screen.getByText("Link copied. Send it to them: they join by signing up or signing in with exactly guest@partner.example. A different address won't see this workspace.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy sign-up link for guest@partner.example" })).toHaveAttribute("title", expect.stringMatching(/that exact address/));
  });

  it("a failed resend shows the reason and can be retried", async () => {
    const onInvite = vi.fn().mockRejectedValueOnce(new Error("Failed to fetch")).mockResolvedValueOnce({});
    team([member({ id: "p1", email: "guest@partner.example", role: "guest", status: "invited" })], { onInvite });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Resend invite to guest@partner.example" })); });
    expect(screen.getByText(/You seem to be offline/)).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Resend invite to guest@partner.example" })); });
    expect(screen.getByText("Invite refreshed")).toBeInTheDocument();
  });

  it("with onResendInvite, Resend only re-sends the email and says how it went", async () => {
    const onInvite = vi.fn();
    const onResendInvite = vi.fn()
      .mockResolvedValueOnce({ sent: false, reason: "not_sent" })
      .mockResolvedValueOnce({ sent: true });
    team([member({ id: "p1", email: "guest@partner.example", role: "guest", status: "invited" })], { onInvite, onResendInvite });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Resend invite to guest@partner.example" })); });
    expect(onResendInvite).toHaveBeenCalledWith("p1");
    expect(onInvite).not.toHaveBeenCalled();
    expect(screen.getByText(/the email couldn't be sent\. Share the sign-up link or resend it later/)).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Resend invite to guest@partner.example" })); });
    expect(screen.getByText("Invite sent")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Invite sent \(guest@partner\.example\) — you can resend in a minute/ })).toBeDisabled();
  });

  it("a resend the server throttled waits out the minute and says why", async () => {
    const onResendInvite = vi.fn().mockResolvedValue({ sent: false, reason: "throttled", retryAfter: 40 });
    team([member({ id: "p1", email: "guest@partner.example", role: "guest", status: "invited" })], { onResendInvite });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Resend invite to guest@partner.example" })); });
    expect(screen.getByText(/An invite email went to them less than a minute ago/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Recently sent \(guest@partner\.example\)/ })).toBeDisabled();
  });

  it("a new invite whose email couldn't go says so next to the field (the invite still stands)", async () => {
    const onInvite = vi.fn().mockResolvedValue({ id: "p9", email: "sam@partner.example", inviteEmail: { sent: false, reason: "email_not_configured" } });
    team([], { onInvite });
    const input = openInvite();
    fireEvent.change(input, { target: { value: "sam@partner.example" } });
    await act(async () => { fireEvent.submit(input.closest("form")!); });
    expect(screen.getByText(/^Invite saved, but invite emails aren't set up yet/)).toBeInTheDocument();
    expect(input).toHaveValue("");
  });

  it("a fresh invite's card holds Resend off for a minute", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const onInvite = vi.fn().mockResolvedValue({});
    const { props, rerender } = team([], { onInvite });
    const input = openInvite();
    fireEvent.change(input, { target: { value: "New@Foundrise.example" } });
    await act(async () => { fireEvent.submit(input.closest("form")!); });
    rerender(<TeamView {...props} members={[member({ id: "p1", email: "new@foundrise.example", status: "invited" })]} />);
    expect(screen.getByRole("button", { name: /Just invited \(new@foundrise\.example\)/ })).toBeDisabled();
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(screen.getByRole("button", { name: "Resend invite to new@foundrise.example" })).not.toBeDisabled();
  });

  it("members who can't manage people don't get invite actions", () => {
    team([member({ id: "p1", email: "guest@partner.example", status: "invited" })], { myRole: "member", workspaces: [{ id: WS, name: "Foundrise", ownerId: "someone-else" }] });
    expect(screen.queryByRole("button", { name: /Resend invite/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Invite people" })).toBeNull();
    expect(screen.queryByLabelText("Emails")).toBeNull();
  });

  it("describes the guest role honestly: every project in the workspace, comment only", () => {
    // (project access off here, as every workspace is until its owner turns it on)
    const before = WORKSPACES;
    setReferenceData({ workspaces: before.map((w) => (w.id === WS ? { ...w, projectAccess: { on: false, defaultVisibility: "workspace" as const, membersMayMakePrivate: false } } : w)) });
    try {
      team([]);
      openInvite();
      fireEvent.change(screen.getByLabelText("Invite as role"), { target: { value: "guest" } });
      expect(screen.getByText("Can see every project in this workspace and comment on its tasks, but can't change anything.", { exact: false })).toBeInTheDocument();
    } finally { setReferenceData({ workspaces: before }); }
  });

  it("with project access on (0058), a guest sees only the projects they're added to", () => {
    team([]);   // (the demo's Foundrise has it on)
    openInvite();
    fireEvent.change(screen.getByLabelText("Invite as role"), { target: { value: "guest" } });
    expect(screen.getByText("Sees only the projects they're added to, and reads or comments on their tasks as each one allows, but can't change anything.", { exact: false })).toBeInTheDocument();
  });

  it("0058: a guest's invite brings the projects they'll see, chosen in the sheet (or arriving from a project)", async () => {
    const onSet = vi.fn(async () => undefined);
    const onInvite = vi.fn(async () => ({ id: "wm-new", workspaceId: WS, userId: null, email: "ana@studioruiz.example", name: "", role: "guest" as const, status: "invited" as const }));
    team([], { onInvite, inviteNow: true, inviteProjects: { projects: [{ id: "p-brand", name: "Brand Refresh" }, { id: "p-seed", name: "Seed round" }], preset: ["p-brand"], onSet } });
    expect(screen.getByLabelText("Invite as role")).toHaveValue("guest");
    const group = screen.getByRole("group", { name: "Projects they can see" });
    expect(within(group).getByRole("checkbox", { name: "Brand Refresh" })).toBeChecked();
    fireEvent.click(within(group).getByRole("checkbox", { name: "Seed round" }));
    fireEvent.change(screen.getByLabelText("Emails"), { target: { value: "ana@studioruiz.example" } });
    fireEvent.click(screen.getByRole("button", { name: "Send 1 invite" }));
    await waitFor(() => expect(onSet).toHaveBeenCalledWith("wm-new", ["p-brand", "p-seed"]));
    // (it says what they'll see, so it can be checked)
    expect(await screen.findByText(/They'll see Brand Refresh and Seed round once they join\./)).toBeInTheDocument();
    // a member's invite isn't asked
    fireEvent.change(screen.getByLabelText("Invite as role"), { target: { value: "member" } });
    expect(screen.queryByRole("group", { name: "Projects they can see" })).toBeNull();
  });

  it("0058: invited from a project, the invite's success offers the way back to it", async () => {
    const onInvite = vi.fn(async () => ({ id: "wm-new", email: "jo@acme.co", inviteEmail: { sent: true } }));
    const go = vi.fn();
    team([], { onInvite, inviteNow: true, inviteProjects: { projects: [{ id: "p-seed", name: "Seed round" }], preset: ["p-seed"], onSet: vi.fn(async () => undefined), back: { label: "Back to Seed round", go } } });
    fireEvent.change(screen.getByLabelText("Emails"), { target: { value: "jo@acme.co" } });
    fireEvent.click(screen.getByRole("button", { name: "Send 1 invite" }));
    fireEvent.click(await screen.findByRole("button", { name: "Back to Seed round" }));
    expect(go).toHaveBeenCalled();
  });

  it("0058: a person's profile carries the projects slot it's given (owners and admins, project access on)", () => {
    team([member({ id: "w1", userId: "m-1", email: "maya@foundrise.example" })], { memberProjects: (m) => <p>Projects of {m.email}</p> });
    fireEvent.click(screen.getByRole("button", { name: /Maya Lin/ }));
    expect(screen.getByText("Projects of maya@foundrise.example")).toBeInTheDocument();
  });

  it("warns what someone leaves behind before removing them, and that they come off tasks they follow", () => {
    const confirm = vi.spyOn(window, "confirm");
    const { props } = team([member({ id: "w1", userId: "m-1", email: "maya@foundrise.example" })]);
    fireEvent.click(screen.getByRole("button", { name: /Maya Lin/ }));
    fireEvent.click(screen.getByRole("button", { name: /Remove from workspace/ }));
    // a step in the profile, not a browser dialog
    expect(confirm).not.toHaveBeenCalled();
    const step = screen.getByRole("group", { name: "Remove Maya Lin" });
    expect(step).toHaveTextContent("Remove Maya Lin from this workspace? Maya has 1 open task. It'll stay assigned to Maya until you hand it on. Maya will also be taken off tasks they collaborate on or follow.");
    fireEvent.click(within(step).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("group", { name: "Remove Maya Lin" })).toBeNull();
    expect(props.onRemoveMember).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /Remove from workspace/ }));
    fireEvent.click(screen.getByRole("button", { name: "Remove Maya" }));
    expect(props.onRemoveMember).toHaveBeenCalledWith("w1");
    confirm.mockRestore();
  });

  it("counts the projects someone owns in this workspace (Theo owns Platform Infra), and says where to hand them on", () => {
    const theirs = [1, 2, 3].map((i) => ({ ...task, id: `th${i}`, assigneeId: "m-2" })) as Task[];
    team([member({ id: "w2", userId: "m-2", email: "theo@foundrise.example" })], { tasks: [...theirs, { ...task, id: "th-done", assigneeId: "m-2", status: "done" } as Task] });
    fireEvent.click(screen.getByRole("button", { name: /Theo Vance/ }));
    fireEvent.click(screen.getByRole("button", { name: /Remove from workspace/ }));
    const step = screen.getByRole("group", { name: "Remove Theo Vance" });
    // (0058 in: the project goes to the workspace's owner when he leaves, so a re-invite never gives it back)
    expect(step).toHaveTextContent("Remove Theo Vance from this workspace? Theo has 3 open tasks and owns 1 project. The tasks stay assigned to Theo until you hand them on; the project goes to Daniel unless you hand it on first. Theo will also be taken off tasks they collaborate on or follow.");
    expect(step).toHaveTextContent("Change the owner of Platform Infra in its About tab.");
  });

  it("before 0058, the projects someone owns stay in their name", () => {
    noteAccessSchema(false);
    try {
      const theirs = [1, 2, 3].map((i) => ({ ...task, id: `th${i}`, assigneeId: "m-2" })) as Task[];
      team([member({ id: "w2", userId: "m-2", email: "theo@foundrise.example" })], { tasks: theirs });
      fireEvent.click(screen.getByRole("button", { name: /Theo Vance/ }));
      fireEvent.click(screen.getByRole("button", { name: /Remove from workspace/ }));
      expect(screen.getByRole("group", { name: "Remove Theo Vance" })).toHaveTextContent("Theo has 3 open tasks and owns 1 project. They'll stay with Theo until you hand them on.");
    } finally {
      resetAccessSchema();
    }
  });

  it("hands someone's open tasks on before removing them (members and admins only, never to a guest)", () => {
    const onDropTasksOnPerson = vi.fn();
    const theirs = [1, 2].map((i) => ({ ...task, id: `th${i}`, assigneeId: "m-2" })) as Task[];
    team([
      member({ id: "w1", userId: "m-1", email: "maya@foundrise.example" }),
      member({ id: "w2", userId: "m-2", email: "theo@foundrise.example" }),
      member({ id: "w3", userId: "m-3", email: "sana@foundrise.example" }),
      member({ id: "w4", userId: "m-4", email: "idris@foundrise.example", role: "guest" }),
    ], { tasks: [...theirs, { ...task, id: "th-done", assigneeId: "m-2", status: "done" } as Task], onDropTasksOnPerson });
    fireEvent.click(screen.getByRole("button", { name: /Theo Vance/ }));
    fireEvent.click(screen.getByRole("button", { name: /Remove from workspace/ }));
    const to = screen.getByRole("combobox", { name: "Hand Theo's open tasks to" }) as HTMLSelectElement;
    expect([...to.options].map((o) => o.textContent)).toEqual(["Maya Lin", "Sana Rao"]);
    fireEvent.change(to, { target: { value: "m-3" } });
    fireEvent.click(screen.getByRole("button", { name: "Hand on 2 tasks" }));
    expect(onDropTasksOnPerson).toHaveBeenCalledWith(["th1", "th2"], "m-3");
  });

  it("anyone here can see a teammate's tasks: there's no admins-only lock (Pulse and Workload show them too)", () => {
    team([member({ id: "w1", userId: "m-1", email: "maya@foundrise.example" })], { myRole: "member" });
    fireEvent.click(screen.getByRole("button", { name: /Maya Lin/ }));
    expect(screen.getByRole("button", { name: /Q3 budget/ })).toBeInTheDocument();
    expect(screen.queryByText(/Only admins can view/)).toBeNull();
  });

  it("a guest isn't shown each person's hours (they don't get Workload either)", () => {
    const people = [member({ id: "w1", userId: "m-1", email: "maya@foundrise.example" }), member({ id: "w0", userId: "m-self", email: "daniel@foundrise.example", role: "guest" })];
    const { unmount } = team(people);
    expect(screen.getAllByText(/h \/ 40h/).length).toBeGreaterThan(0);     // an owner sees them
    unmount();
    team(people, { myRole: "guest" });
    expect(screen.queryByText(/h \/ 40h/)).toBeNull();
  });

  it("no longer shows the workspace settings (they live in Settings › Workspace)", () => {
    team([member({ id: "w1", userId: "m-self", email: "daniel@foundrise.example", role: "owner" })], { onUploadLogo: vi.fn(), onDeleteWorkspace: vi.fn(), onUpdateWorkspace: vi.fn() });
    expect(screen.queryByLabelText("Workspace logo image")).toBeNull();
    expect(screen.queryByRole("button", { name: /Close workspace/ })).toBeNull();
    expect(screen.queryByDisplayValue("Foundrise")).toBeNull();
  });

  it("links admins to Workspace settings when the host can open them", () => {
    const onOpenWorkspaceSettings = vi.fn();
    const { unmount } = team([], { onOpenWorkspaceSettings });
    fireEvent.click(screen.getByRole("button", { name: "Workspace settings" }));
    expect(onOpenWorkspaceSettings).toHaveBeenCalled();
    unmount();
    team([], { onOpenWorkspaceSettings, myRole: "member", workspaces: [{ id: WS, name: "Foundrise", ownerId: "someone-else" }] });
    expect(screen.queryByRole("button", { name: "Workspace settings" })).toBeNull();
  });

  it("invites several people at once, one by one, and lists how each went", async () => {
    const onInvite = vi.fn((_ws: string, email: string) => (email === "b@partner.example"
      ? Promise.reject(new Error("Only the workspace owner can add admins."))
      : Promise.resolve({ id: "i-" + email, email })));
    team([member({ id: "w1", userId: "m-1", email: "maya@foundrise.example" })], { onInvite });
    const field = openInvite();
    fireEvent.change(field, { target: { value: "A@partner.example, b@partner.example\nc@partner.example maya@foundrise.example oops@" } });
    expect(screen.getByText(/doesn't look like an email address/)).toBeInTheDocument();
    // Maya is already here, so three go out — and the dialog says three
    expect(screen.getByText("3 people")).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Send 3 invites" })); });
    expect(onInvite.mock.calls.map((c) => c[1])).toEqual(["a@partner.example", "b@partner.example", "c@partner.example"]);
    expect(onInvite).toHaveBeenCalledWith(WS, "a@partner.example", "member");
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("Invited 2 of 5. What's left is still in the box above, to fix and send again.");
    expect(status).toHaveTextContent("a@partner.example — Invited");
    expect(status).toHaveTextContent("b@partner.example — Only the workspace owner can invite admins.");
    expect(status).toHaveTextContent("maya@foundrise.example — Maya Lin is already a member");
    expect(status).toHaveTextContent("oops@ — Doesn't look like an email address");
    // what didn't go stays in the field to fix and send again
    expect(field).toHaveValue("b@partner.example\noops@");
  });

  it("each row shows what they're working on and their week against capacity", () => {
    const tasks = [
      { ...task, id: "w", title: "Migrate auth", status: "progress", assigneeId: "m-1", effortHours: 30, dueDate: new Date().toISOString().slice(0, 10) } as Task,
      { ...task, id: "x", title: "Later thing", status: "todo", assigneeId: "m-1" } as Task,
    ];
    team([member({ id: "w1", userId: "m-1", email: "maya@foundrise.example" }), member({ id: "w2", userId: "m-2", email: "theo@foundrise.example" })], { tasks });
    const maya = screen.getByRole("button", { name: /Maya Lin/ });
    expect(maya).toHaveTextContent("Working on: Migrate auth");
    expect(maya).toHaveTextContent("2 open");
    // the load reads as words to a screen reader (the meter beside it is decoration)
    expect(maya).toHaveTextContent("30h / 40h");
    expect(maya).toHaveTextContent("30 of 40 hours this week");
    expect(screen.queryAllByRole("progressbar")).toHaveLength(0);
    expect(screen.getByRole("button", { name: /Theo Vance/ })).toHaveTextContent("Nothing in progress");
  });

  it("finds people by name, email or role, and filters to one kind of role", () => {
    team([
      member({ id: "w1", userId: "m-1", email: "maya@foundrise.example" }),
      member({ id: "w2", userId: "m-2", email: "theo@foundrise.example" }),
      member({ id: "w4", userId: "m-4", email: "idris@partner.example", role: "guest" }),
    ]);
    fireEvent.change(screen.getByRole("searchbox", { name: "Find people" }), { target: { value: "theo" } });
    expect(screen.queryByRole("button", { name: /Maya Lin/ })).toBeNull();
    expect(screen.getByRole("button", { name: /Theo Vance/ })).toBeInTheDocument();
    fireEvent.change(screen.getByRole("searchbox", { name: "Find people" }), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Guests 1" }));
    expect(screen.getByRole("button", { name: /Idris Bell/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Maya Lin/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Everyone 3" }));
    expect(screen.getByRole("button", { name: /Maya Lin/ })).toBeInTheDocument();
  });

  it("guests say Guest once (their pill), pending invites read Invited, and the list is headed People", () => {
    team([
      member({ id: "w1", userId: "m-1", email: "maya@foundrise.example" }),
      member({ id: "w4", userId: "m-4", email: "idris@partner.example", role: "guest" }),
      member({ id: "p1", email: "sam@partner.example", status: "invited" }),
    ]);
    const idris = screen.getByRole("button", { name: /Idris Bell/ });
    expect(idris.textContent?.match(/Guest/g)).toHaveLength(1);
    expect(screen.getByRole("heading", { name: /^People/ })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /sam@partner\.example/ })[0]).toHaveTextContent("Invited");
  });

  it("the invite dialog names the approved company domains when the host knows them", () => {
    const { unmount } = team([]);
    openInvite();
    expect(screen.getByText(/An invite lets them skip the waitlist: they join Foundrise as soon as they sign up or sign in with the invited email\.$/)).toBeInTheDocument();
    unmount();
    team([], { approvedDomains: ["foundrise.com", "@Rillbrook.example"] });
    openInvite();
    expect(screen.getByText(/Anyone with an @foundrise\.com or @rillbrook\.example address can sign up without waiting, but still needs an invite to join\./)).toBeInTheDocument();
  });

  it("opens the profile drawer, and Escape closes it", () => {
    team([member({ id: "w1", userId: "m-1", email: "maya@foundrise.example" })]);
    fireEvent.click(screen.getByRole("button", { name: /Maya Lin/ }));
    const dialog = screen.getByRole("dialog", { name: "Maya Lin profile" });
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("WorkspaceSettingsPanel", () => {
  const workspaces = [{ id: WS, name: "Foundrise", ownerId: "m-self" }];
  it("shows only to people who can manage the workspace", () => {
    const { container, unmount } = render(<WorkspaceSettingsPanel workspace={WS} workspaces={workspaces} myRole="member" />);
    expect(container).toBeEmptyDOMElement();
    unmount();
    render(<WorkspaceSettingsPanel workspace={WS} workspaces={workspaces} myRole="admin" />);
    expect(screen.getByLabelText("Workspace name")).toHaveValue("Foundrise");
    // closing the workspace is the owner's alone
    expect(screen.queryByRole("button", { name: /Close workspace/ })).toBeNull();
  });

  it("lets the owner rename the workspace, and offers Close workspace", () => {
    const onUpdateWorkspace = vi.fn();
    render(<WorkspaceSettingsPanel workspace={WS} workspaces={workspaces} myRole="owner" onUpdateWorkspace={onUpdateWorkspace} />);
    expect(screen.getByRole("button", { name: /Close workspace/ })).toBeInTheDocument();
    fireEvent.change(screen.getByDisplayValue("Foundrise"), { target: { value: "Foundrise Labs" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(onUpdateWorkspace).toHaveBeenCalledWith(WS, "Foundrise Labs", null);
  });

  it("closing one with a CRM says the CRM goes too, before and while it asks", () => {
    const asked = vi.spyOn(window, "prompt").mockReturnValue(null);
    const { rerender } = render(<WorkspaceSettingsPanel workspace={WS} workspaces={workspaces} myRole="owner" onDeleteWorkspace={vi.fn()} />);
    expect(document.body.textContent).toContain("Permanently deletes the workspace and all its projects, tasks and members. This cannot be undone.");
    fireEvent.click(screen.getByRole("button", { name: /Close workspace/ }));
    expect(asked.mock.calls[0][0]).toContain('This permanently deletes "Foundrise" and everything in it.');
    rerender(<WorkspaceSettingsPanel workspace={WS} workspaces={workspaces} myRole="owner" crm onDeleteWorkspace={vi.fn()} />);
    expect(document.body.textContent).toContain("tasks and members, and its whole CRM: every company, person and deal, with their notes and files. This cannot be undone.");
    fireEvent.click(screen.getByRole("button", { name: /Close workspace/ }));
    expect(asked.mock.calls[1][0]).toContain('This permanently deletes "Foundrise" and everything in it, including its whole CRM.');
    asked.mockRestore();
  });

  it("the logo picker only offers types the avatars bucket takes, and refuses an SVG with a clear message", () => {
    const onUploadLogo = vi.fn();
    render(<WorkspaceSettingsPanel workspace={WS} workspaces={workspaces} myRole="owner" onUploadLogo={onUploadLogo} />);
    const input = screen.getByLabelText("Workspace logo image");
    expect(input).toHaveAttribute("accept", "image/png,image/jpeg,image/gif,image/webp");
    const svg = new File(["<svg/>"], "logo.svg", { type: "image/svg+xml" });
    fireEvent.change(input, { target: { files: [svg] } });
    expect(screen.getByRole("alert")).toHaveTextContent("Choose a PNG, JPG, GIF or WebP image for the logo.");
    expect(screen.queryByRole("dialog", { name: "Adjust logo" })).toBeNull();
    // a PNG goes on to the cropper and clears the message
    fireEvent.change(input, { target: { files: [new File(["x"], "logo.png", { type: "image/png" })] } });
    expect(screen.getByRole("dialog", { name: "Adjust logo" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(onUploadLogo).not.toHaveBeenCalled();
  });

  it("shows nothing in Personal, or for a workspace it doesn't know", () => {
    const { container, unmount } = render(<WorkspaceSettingsPanel workspace={null} workspaces={[{ id: null, name: "Personal" }]} myRole="owner" />);
    expect(container).toBeEmptyDOMElement();
    unmount();
    const other = render(<WorkspaceSettingsPanel workspace="ws-elsewhere" workspaces={workspaces} myRole="owner" />);
    expect(other.container).toBeEmptyDOMElement();
  });
});

describe("Make owner's question (0058)", () => {
  it("says which Private projects the old owner, made an admin, stops seeing, and who can add them back", () => {
    expect(transferQuestion("Maya Lin")).toBe("Make Maya Lin the owner? You'll become an admin.");
    expect(transferQuestion("Maya Lin", ["Payroll"])).toBe("Make Maya Lin the owner? You'll become an admin. You'll stop seeing the Private project you're not on (“Payroll”), and only Maya Lin can add you back.");
    expect(transferQuestion("Maya Lin", ["A", "B", "C", "D"])).toBe("Make Maya Lin the owner? You'll become an admin. You'll stop seeing 4 Private projects you're not on (“A”, “B” and 2 more), and only Maya Lin can add you back.");
  });
});
