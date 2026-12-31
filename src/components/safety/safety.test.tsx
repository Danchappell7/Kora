/* The windows for Report and Block, what's folded away, and the list for a workspace's owner and admins (the demo's own: no backend). */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { askBlock, askReport, block, report, resetSafety, safety, SafetyError, useSafetyAsk } from "../../lib/safety";
import * as lib from "../../lib/safety";
import { ToastProvider } from "../Toast";
import { Folded } from "./Folded";
import { SafetyWindow } from "./SafetyWindow";
import { TeamReports } from "./TeamReports";
import { UnblockButton } from "./UnblockButton";

function Window() { return <SafetyWindow ask={useSafetyAsk()} />; }
const open = () => render(<ToastProvider><Window /></ToastProvider>);
const COMMENT = { type: "comment", id: "c1", workspaceId: "ws", workspaceName: "Northwind Studio", userId: "tom", name: "Tom Okoro", text: "Nobody asked you." } as const;
const send = () => act(async () => { fireEvent.click(screen.getByRole("button", { name: "Send report" })); });
const choose = (name: string) => fireEvent.click(screen.getByRole("radio", { name }));

beforeEach(() => resetSafety());
const spies: { mockRestore(): void }[] = [];         // (only these: vi.restoreAllMocks() takes the tests' own matchMedia with it)
const spy = <T extends { mockRestore(): void }>(s: T): T => { spies.push(s); return s; };
afterEach(() => { cleanup(); spies.splice(0).forEach((s) => s.mockRestore()); resetSafety(); });

describe("Report", () => {
  it("shows what was written and by whom, and says who'll see the report before it's sent", async () => {
    open();
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => askReport(COMMENT));
    const box = screen.getByRole("dialog", { name: "Report this comment" });
    expect(within(box).getByText("Nobody asked you.")).toBeInTheDocument();
    expect(within(box).getByText("Tom Okoro")).toBeInTheDocument();
    expect(within(box).getByText("Northwind Studio's owner and admins and Kanbo's team see this report, with your name on it. Tom isn't told.")).toBeInTheDocument();
    fireEvent.click(within(box).getByRole("checkbox", { name: /Send it to Kanbo only/ }));
    expect(within(box).getByText("Only Kanbo's team sees this report, with your name on it. Tom isn't told.")).toBeInTheDocument();
  });
  it("needs a reason, and says so where the choices are", async () => {
    open(); act(() => askReport(COMMENT));
    await send();
    expect(screen.getByRole("alert")).toHaveTextContent("Choose what's wrong first.");
    expect(document.activeElement).toBe(screen.getByRole("radio", { name: "Rude, hateful or bullying" }));
    choose("Rude, hateful or bullying");
    expect(screen.queryByRole("alert")).toBeNull();
  });
  it("Something else needs a few words", async () => {
    open(); act(() => askReport(COMMENT));
    choose("Something else"); await send();
    expect(screen.getByRole("alert")).toHaveTextContent("Say in a few words what's wrong.");
    expect(document.activeElement).toBe(screen.getByLabelText("What happened?"));
    fireEvent.change(screen.getByLabelText("What happened?"), { target: { value: "It's about my family" } });
    await send();
    expect(screen.getByRole("dialog", { name: "Report sent" })).toBeInTheDocument();
  });
  it("a threat: help comes first", () => {
    open(); act(() => askReport(COMMENT));
    choose("A threat, or someone could get hurt");
    expect(screen.getByText("If someone is in danger now, call your local emergency number first.")).toBeInTheDocument();
  });
  it("thanks them, says who has it, and offers to block", async () => {
    open(); act(() => askReport(COMMENT));
    choose("Rude, hateful or bullying"); await send();
    const thanks = screen.getByRole("dialog", { name: "Report sent" });
    expect(within(thanks).getByRole("status")).toHaveTextContent("Northwind Studio's owner and admins have your report now, and so does Kanbo's team. Tom isn't told.");
    fireEvent.click(within(thanks).getByRole("button", { name: "Block Tom" }));
    const sure = screen.getByRole("dialog", { name: "Block Tom Okoro" });
    expect(sure).toHaveTextContent("Tasks they assign to you and approvals they ask you for still arrive");
    expect(sure).toHaveTextContent("Tom isn't told.");
    await act(async () => { fireEvent.click(within(sure).getByRole("button", { name: "Block Tom" })); });
    expect(safety().blocked.has("tom")).toBe(true);
    expect(await screen.findByText("Tom is blocked")).toBeInTheDocument();
  });
  it("doesn't offer to block somebody who's blocked already", async () => {
    await block("tom");
    open(); act(() => askReport(COMMENT));
    choose("Spam or a scam"); await send();
    expect(screen.queryByRole("button", { name: "Block Tom" })).toBeNull();
  });
  it("one they keep to Kanbo isn't in the workspace's list", async () => {
    open(); act(() => askReport(COMMENT));
    choose("Spam or a scam"); fireEvent.click(screen.getByRole("checkbox", { name: /Send it to Kanbo only/ })); await send();
    expect(within(screen.getByRole("dialog", { name: "Report sent" })).getByRole("status")).toHaveTextContent("Kanbo's team has your report now. Tom isn't told.");
    expect(await lib.teamReports("ws")).toEqual([]);
  });
  it("what the AI wrote goes to Kanbo only, and the window says the words go with it", async () => {
    open(); act(() => askReport({ type: "ai_answer", text: "The meeting is on Tuesday." }));
    const box = screen.getByRole("dialog", { name: "Report what the AI wrote" });
    expect(box).toHaveTextContent("Only Kanbo's team sees this report and the words above, with your name on it.");
    expect(screen.queryByRole("checkbox")).toBeNull();
  });
  it("stays, with everything in it, when it couldn't be sent", async () => {
    const fail = spy(vi.spyOn(lib, "report")).mockRejectedValue(new SafetyError("You're offline. A report needs a connection."));
    open(); act(() => askReport(COMMENT));
    choose("Rude, hateful or bullying");
    fireEvent.change(screen.getByLabelText("Anything else we should know? (optional)"), { target: { value: "twice now" } });
    await send();
    expect(fail).toHaveBeenCalledWith(COMMENT, { reason: "rude", note: "twice now", onlyKanbo: false });
    expect(screen.getByRole("alert")).toHaveTextContent("You're offline. A report needs a connection.");
    expect(screen.getByRole("radio", { name: "Rude, hateful or bullying" })).toBeChecked();
    expect(screen.getByLabelText("Anything else we should know? (optional)")).toHaveValue("twice now");
  });
  it("by somebody who has gone: nobody to tell, and nobody to block", async () => {
    open(); act(() => askReport({ ...COMMENT, userId: null, name: "Former member" }));
    const box = screen.getByRole("dialog", { name: "Report this comment" });
    expect(within(box).getByText("Former member")).toBeInTheDocument();
    expect(box).toHaveTextContent("Northwind Studio's owner and admins and Kanbo's team see this report, with your name on it.");
    expect(box).not.toHaveTextContent("isn't told");
    choose("Spam or a scam"); await send();
    expect(screen.queryByRole("button", { name: /^Block/ })).toBeNull();
  });
  it("a second one starts empty", async () => {
    open(); act(() => askReport(COMMENT));
    choose("Spam or a scam");
    act(() => askReport({ ...COMMENT, id: "c2", text: "Another one" }));
    expect(screen.getByText("Another one")).toBeInTheDocument();
    for (const r of screen.getAllByRole("radio")) expect(r).not.toBeChecked();
  });
});

describe("what somebody you've blocked wrote", () => {
  it("is folded to a line, opens when asked, and is back when they're unblocked", async () => {
    await block("tom");
    render(<ToastProvider><Folded by="tom"><p>Nobody asked you.</p></Folded><Folded by="ada"><p>Morning!</p></Folded><Folded by={null}><p>A note</p></Folded><UnblockButton id="tom" name="Tom" /></ToastProvider>);
    expect(screen.queryByText("Nobody asked you.")).toBeNull();
    expect(screen.getByText("Comment from someone you blocked")).toBeInTheDocument();
    expect(screen.getByText("Morning!")).toBeInTheDocument();
    expect(screen.getByText("A note")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show" }));
    expect(screen.getByText("Nobody asked you.")).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Unblock Tom" })); });
    expect(safety().blocked.size).toBe(0);
    expect(await screen.findByText("Tom is unblocked")).toBeInTheDocument();
  });
});

describe("Settings › Reports", () => {
  const list = (onOpen = vi.fn()) => { render(<ToastProvider><TeamReports workspaceId="ws" workspaceName="Northwind Studio" onOpen={onOpen} /></ToastProvider>); return onOpen; };
  const ROW: lib.TeamReport = { id: "r1", createdAt: "2026-12-31T04:00:00Z", type: "comment", subjectId: "c1", userId: "tom", name: "Tom Okoro", title: "Order the new sign", link: "/?task=t1",
    excerpt: "Nobody asked you.", reason: "rude", note: "twice now", by: "Ada Park", doneAt: null, doneBy: "", stillThere: true };

  it("says so when there's nothing", async () => {
    list();
    expect(await screen.findByText("Nothing has been reported")).toBeInTheDocument();
  });
  it("shows what was reported and by whom; dealt with, and open again", async () => {
    await report(COMMENT, { reason: "rude", note: "twice now", onlyKanbo: false });
    list();
    const row = await screen.findByRole("listitem");
    expect(row).toHaveTextContent("A comment by Tom Okoro");
    expect(row).toHaveTextContent("Rude, hateful or bullying");
    expect(row).toHaveTextContent("Nobody asked you.");
    expect(row).toHaveTextContent("Their note: twice now");
    await act(async () => { fireEvent.click(within(row).getByRole("button", { name: "Mark as dealt with" })); });
    expect(row).toHaveTextContent("Dealt with by you");
    await act(async () => { fireEvent.click(within(row).getByRole("button", { name: "Open again" })); });
    expect(row).not.toHaveTextContent("Dealt with");
  });
  it("opens it where it was, unless it's gone", async () => {
    spy(vi.spyOn(lib, "teamReports")).mockResolvedValue([ROW, { ...ROW, id: "r2", title: "Call the printer", stillThere: false }]);
    const onOpen = list();
    const [here, gone] = await screen.findAllByRole("listitem");
    expect(here).toHaveTextContent("In Order the new sign");
    fireEvent.click(within(here).getByRole("button", { name: "Open" }));
    expect(onOpen).toHaveBeenCalledWith("/?task=t1");
    expect(gone).toHaveTextContent("It isn't there any more");
    expect(within(gone).queryByRole("button", { name: "Open" })).toBeNull();
  });
  it("can be tried again when it didn't open", async () => {
    const read = spy(vi.spyOn(lib, "teamReports")).mockRejectedValueOnce(new SafetyError("You're offline. Opening the reports needs a connection.")).mockResolvedValueOnce([ROW]);
    list();
    expect(await screen.findByText("You're offline. Opening the reports needs a connection.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Nobody asked you.")).toBeInTheDocument();
    expect(read).toHaveBeenCalledTimes(2);
  });
});
