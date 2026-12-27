import { describe, it, expect, vi, beforeEach } from "vitest";
import { cleanup, render, screen, within, fireEvent, waitFor } from "@testing-library/react";
import { ToastProvider } from "../Toast";
import { MailView } from "./MailView";
import { resetDemoMail } from "../../lib/mail/demoMail";

// demo mode (no backend): two example mailboxes
const renderMail = (props: Partial<Parameters<typeof MailView>[0]> = {}) => {
  const onConnect = vi.fn(), onMakeTask = vi.fn(), onAddCalendar = vi.fn();
  render(<ToastProvider><MailView onConnect={onConnect} onMakeTask={onMakeTask} onAddCalendar={onAddCalendar} {...props} /></ToastProvider>);
  return { onConnect, onMakeTask, onAddCalendar };
};

describe("Mail", () => {
  beforeEach(() => { localStorage.clear(); resetDemoMail(); });

  it("shows the views, the Important threads and their unread counts", async () => {
    renderMail();
    const views = await screen.findByRole("navigation", { name: "Mail views" });
    const names = within(views).getAllByRole("button").map((b) => b.textContent);
    for (const v of ["Important", "News", "Notifications", "All", "Starred", "Sent", "Drafts", "Spam", "Bin"]) expect(names.some((n) => n?.startsWith(v))).toBe(true);
    expect(await screen.findByText("Kick-off next week")).toBeInTheDocument();
    expect(screen.queryByText("Five ideas for calmer Mondays")).not.toBeInTheDocument();
    await waitFor(() => expect(within(views).getByRole("button", { name: /Important/ }).textContent).toMatch(/Important2/));
  });

  it("opens a thread in a locked-down frame, and replies in it", async () => {
    renderMail();
    const views = await screen.findByRole("navigation", { name: "Mail views" });
    await waitFor(() => expect(within(views).getByRole("button", { name: /Important/ }).textContent).toBe("Important2"));
    fireEvent.click(await screen.findByText("Kick-off next week"));
    // reading it counts it read straight away
    await waitFor(() => expect(within(views).getByRole("button", { name: /Important/ }).textContent).toBe("Important1"));
    const frame = await screen.findByTitle("Email from Maya Okafor");
    expect(frame.getAttribute("sandbox")).toBe("allow-same-origin allow-popups allow-popups-to-escape-sandbox");
    expect(frame.getAttribute("srcdoc")).toContain("default-src 'none'");
    fireEvent.click(screen.getByRole("button", { name: /^Reply/ }));
    const box = screen.getByRole("textbox", { name: "Message" });
    expect((screen.getAllByRole("textbox").find((t) => (t as HTMLInputElement).value === "maya@harbourlane.co"))).toBeTruthy();
    fireEvent.change(box, { target: { value: "See you then." } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("Sent")).toBeInTheDocument();
  });

  it("archives with E and moves on; Undo is offered", async () => {
    renderMail();
    await screen.findByText("Kick-off next week");
    fireEvent.keyDown(window, { key: "e" });
    await waitFor(() => expect(screen.queryByText("Kick-off next week")).not.toBeInTheDocument());
    expect(await screen.findByRole("button", { name: "Undo" })).toBeInTheDocument();
  });

  it("C composes (and the app's own C doesn't also fire)", async () => {
    const appC = vi.fn();
    window.addEventListener("keydown", appC);
    renderMail();
    await screen.findByText("Kick-off next week");
    fireEvent.keyDown(window, { key: "c" });
    expect(screen.getByRole("dialog", { name: "New email" })).toBeInTheDocument();
    expect(appC).not.toHaveBeenCalled();
    window.removeEventListener("keydown", appC);
  });

  it("leaves the key after the app's G alone (G E goes to Team, it doesn't archive)", async () => {
    renderMail();
    await screen.findByText("Kick-off next week");
    fireEvent.keyDown(window, { key: "g" });
    fireEvent.keyDown(window, { key: "e" });
    expect(screen.getByText("Kick-off next week")).toBeInTheDocument();
  });

  it("switches views, makes your own view from a search, and makes a task from a thread", async () => {
    const { onMakeTask } = renderMail();
    const views = await screen.findByRole("navigation", { name: "Mail views" });
    fireEvent.click(within(views).getByRole("button", { name: /^News/ }));
    expect(await screen.findByText("Five ideas for calmer Mondays")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "New view" }));
    fireEvent.change(screen.getByRole("textbox", { name: "View name" }), { target: { value: "Investor updates" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Gmail search for this view" }), { target: { value: "quarterly" } });
    fireEvent.click(screen.getByRole("button", { name: "Add view" }));
    fireEvent.click(await screen.findByText("Quarterly update — draft numbers"));
    fireEvent.click(await screen.findByRole("button", { name: "Make a task" }));
    expect(onMakeTask).toHaveBeenCalledWith("Quarterly update — draft numbers", expect.stringContaining("From Leo Brandt <leo@finchcapital.vc>"));
    expect(onMakeTask.mock.calls[0][1]).toContain("https://mail.google.com/mail/u/you%40northwind.studio/#all/e1f2a3b4c5d6");
    expect(JSON.parse(localStorage.getItem("kanbo-mail-splits")!)["demo-mail-work"][0]).toMatchObject({ name: "Investor updates", query: "quarterly" });
  });

  it("offers to add who it's with to the CRM, only where there's one they may add to", async () => {
    const onAddToCrm = vi.fn();
    renderMail({ onAddToCrm });
    fireEvent.click(await screen.findByText("Kick-off next week"));
    fireEvent.click(await screen.findByRole("button", { name: "Add to CRM" }));
    expect(onAddToCrm).toHaveBeenCalledWith({ name: "Maya Okafor", email: "maya@harbourlane.co" });
    cleanup();
    renderMail();
    fireEvent.click(await screen.findByText("Kick-off next week"));
    expect(await screen.findByRole("button", { name: "Make a task" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add to CRM" })).not.toBeInTheDocument();
  });

  it("offers this mailbox's calendar when it isn't in Kanbo, and not when it is", async () => {
    const { onAddCalendar } = renderMail();
    fireEvent.click(await screen.findByRole("button", { name: "Add this calendar" }));
    expect(onAddCalendar).toHaveBeenCalledWith("you@northwind.studio");
  });

  it("doesn't offer the calendar once it's connected", async () => {
    renderMail({ calendarEmails: ["YOU@northwind.studio"] });
    await screen.findByText("Kick-off next week");
    expect(screen.queryByRole("button", { name: "Add this calendar" })).not.toBeInTheDocument();
  });
});
