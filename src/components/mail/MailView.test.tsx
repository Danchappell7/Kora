import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, render, screen, within, fireEvent, waitFor } from "@testing-library/react";
import { ToastProvider } from "../Toast";
import { MailView } from "./MailView";
import { resetDemoMail } from "../../lib/mail/demoMail";
import { mailApi, MailError, type MailPage, type MailThreadRow } from "../../lib/mail/mailApi";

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
    expect((screen.getAllByRole("textbox").find((t) => (t as HTMLInputElement).value === "maya@harbourlane.example"))).toBeTruthy();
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

  it("Undo after moving to another view refreshes that one, not the one you left", async () => {
    renderMail();
    await screen.findByText("Kick-off next week");
    fireEvent.keyDown(window, { key: "e" });
    const undo = await screen.findByRole("button", { name: "Undo" });
    fireEvent.click(within(screen.getByRole("navigation", { name: "Mail views" })).getByRole("button", { name: /^News/ }));
    await screen.findByText("Five ideas for calmer Mondays");
    const asked = vi.spyOn(mailApi, "threads");
    fireEvent.click(undo);
    await waitFor(() => expect(asked).toHaveBeenCalledWith("demo-mail-work", "news", ""));
    expect(await screen.findByText("Five ideas for calmer Mondays")).toBeInTheDocument();
    expect(screen.queryByText("Kick-off next week")).not.toBeInTheDocument();
    asked.mockRestore();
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
    expect(onMakeTask.mock.calls[0][1]).toContain("https://mail.google.com/mail/u/you%40northwind.example/#all/e1f2a3b4c5d6");
    expect(JSON.parse(localStorage.getItem("kanbo-mail-splits")!)["demo-mail-work"][0]).toMatchObject({ name: "Investor updates", query: "quarterly" });
  });

  it("offers to add who it's with to the CRM, only where there's one they may add to", async () => {
    const onAddToCrm = vi.fn();
    renderMail({ onAddToCrm });
    fireEvent.click(await screen.findByText("Kick-off next week"));
    fireEvent.click(await screen.findByRole("button", { name: "Add to CRM" }));
    expect(onAddToCrm).toHaveBeenCalledWith({ name: "Maya Okafor", email: "maya@harbourlane.example" });
    cleanup();
    renderMail();
    fireEvent.click(await screen.findByText("Kick-off next week"));
    expect(await screen.findByRole("button", { name: "Make a task" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add to CRM" })).not.toBeInTheDocument();
  });

  it("offers this mailbox's calendar when it isn't in Kanbo, and not when it is", async () => {
    const { onAddCalendar } = renderMail();
    fireEvent.click(await screen.findByRole("button", { name: "Add this calendar" }));
    expect(onAddCalendar).toHaveBeenCalledWith("you@northwind.example");
  });

  it("doesn't offer the calendar once it's connected", async () => {
    renderMail({ calendarEmails: ["YOU@northwind.example"] });
    await screen.findByText("Kick-off next week");
    expect(screen.queryByRole("button", { name: "Add this calendar" })).not.toBeInTheDocument();
  });
});

describe("Mail, when Google gives only some of it", () => {
  const now = Date.now();
  /** Email n, a minute older than the one before it unless told otherwise */
  const row = (n: number, date = now - n * 60_000): MailThreadRow => ({ id: `e${n}`, subject: `Email ${n}`, snippet: "", date, count: 1, participants: [{ name: "Bo", email: "bo@co.example" }], unread: false, starred: false, attachment: false, inInbox: true, draft: false });
  /** a page as Gmail lists it: in "1 (2) 3", Google wouldn't give the second */
  const page = (emails: string, nextPage: string | null = null, dates: Record<number, number> = {}): MailPage => {
    const all = emails.match(/\(?\d+/g) ?? [], n = (x: string) => Number(x.replace("(", ""));
    return { threads: all.filter((x) => x[0] !== "(").map((x) => row(n(x), dates[n(x)])), nextPage, ids: all.map((x) => `e${n(x)}`) };
  };
  /** the same from a mail function from before `ids` */
  const older = (emails: string, nextPage: string | null = null): MailPage => ({ ...page(emails, nextPage), ids: undefined });
  /** what comes back each time emails are asked for, in turn (an error is thrown) */
  const answers = (...list: (MailPage | Error | Promise<MailPage>)[]) => vi.spyOn(mailApi, "threads").mockImplementation(async () => {
    const a = await list.shift();
    if (!a || a instanceof Error) throw a ?? new Error("asked once too often");
    return a;
  });
  /** an answer that comes when the test says */
  const later = <T,>() => { let give!: (v: T) => void, fail!: (e: Error) => void; const promise = new Promise<T>((r, x) => { give = r; fail = x; }); return { promise, give, fail }; };
  const list = () => screen.queryAllByRole("listitem").map((r) => /Email (\d+)/.exec(r.textContent!)![1]).join(" ");
  const shows = (ns: string) => waitFor(() => expect(list()).toBe(ns));
  const note = () => screen.queryByText("Some emails couldn't be loaded.", { exact: false });
  const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  const key = async (...keys: string[]) => { for (const k of keys) await act(async () => { fireEvent.keyDown(window, { key: k }); }); };
  const pick = async (name: RegExp) => {
    const v = within(await screen.findByRole("navigation", { name: "Mail views" })).getByRole("button", { name });
    await act(async () => { fireEvent.click(v); });
  };
  const QUIET = "Nothing here. Enjoy the quiet.";
  const BUSY = new MailError("Couldn't reach you@northwind.example just now. Try again in a moment.", 502, "unavailable");
  /** what each key press changed, in turn */
  const changed = (modify: { mock: { calls: unknown[][] } }) => modify.mock.calls.map((c) => `${c[2]} ${c[1]}`);

  beforeEach(() => { localStorage.clear(); resetDemoMail(); });
  afterEach(() => { for (const f of [mailApi.threads, mailApi.counts, mailApi.thread, mailApi.modify]) if (vi.isMockFunction(f)) f.mockRestore(); });

  it("says so above the list, and Try again asks for just those, putting each in its place", async () => {
    const asked = answers(page("1 2 (3) 4 (5)", "p2"), page("3 5"));
    renderMail();
    await shows("1 2 4");
    expect(note()).toBeInTheDocument();
    press("Try again");
    expect(screen.getByRole("button", { name: "Trying again…" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Load more" })).toBeDisabled(); // one at a time, and it shows
    expect(list()).toBe("1 2 4"); // nothing blanks while it asks
    await shows("1 2 3 4 5");
    expect(note()).toBeNull();
    expect(asked.mock.calls).toEqual([["demo-mail-work", "important", ""], ["demo-mail-work", "important", "", undefined, ["e3", "e5"]]]);
  });

  it("still short, the line stays for the rest, until each has come or has left the view; refused outright, it says why", async () => {
    const asked = answers(page("1 (2) (3) (4) 5"), page("(2) 3 (4)"), BUSY, page("4"));
    renderMail();
    await shows("1 5");
    press("Try again");
    await shows("1 3 5");
    expect(note()).toBeInTheDocument();
    press("Try again");
    expect(await screen.findByText(BUSY.message)).toBeInTheDocument();
    expect(list()).toBe("1 3 5");
    press("Try again");
    await shows("1 3 4 5"); // (2 was archived on a phone meanwhile)
    expect(note()).toBeNull();
    expect(asked.mock.calls.slice(1).map((c) => c[4])).toEqual([["e2", "e3", "e4"], ["e2", "e4"], ["e2", "e4"]]);
  });

  it("a mailbox whose sign-in has run out offers it there and then, straight to that account, and nothing to try again", async () => {
    const OUT = new MailError("Google wants you to sign in to you@northwind.example again.", 409, "reconnect");
    answers(OUT, page("1 2"), BUSY);
    const { onConnect } = renderMail();
    expect(await screen.findByRole("alert")).toHaveTextContent(OUT.message);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    press("Sign in again");
    expect(onConnect.mock.calls).toEqual([["you@northwind.example"]]);
    // another view that does load, and then one that's only slow: no more talk of signing in
    await pick(/^News/); await shows("1 2");
    expect(screen.queryByRole("button", { name: "Sign in again" })).toBeNull();
    await pick(/^Starred/);
    expect(await screen.findByText(BUSY.message, { exact: false })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Sign in again" })).toBeNull();
  });

  it("Load more goes on past a short page, and Try again leaves the next page alone", async () => {
    const asked = answers(page("1 (2)", "p2"), BUSY, page("3 (4)", "p3"), page("2 4"), page("5"));
    renderMail();
    await shows("1");
    press("Load more"); // refused outright: the same page is next
    expect(await screen.findByText(BUSY.message)).toBeInTheDocument();
    press("Load more");
    expect(screen.getByRole("button", { name: "Try again" })).toBeDisabled();
    await shows("1 3");
    expect(note()).toBeInTheDocument();
    press("Try again");
    await shows("1 2 3 4");
    expect(note()).toBeNull();
    press("Load more");
    await shows("1 2 3 4 5");
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
    expect(asked.mock.calls.map((c) => c[3] ?? c[4])).toEqual([undefined, "p2", "p2", ["e2", "e4"], "p3"]);
  });

  it("new mail since pushes some on to the next page: a missing one that comes with it is missing no more, and none is there twice", async () => {
    answers(page("1 2 (3)", "p2"), page("2 3 4"));
    renderMail();
    await shows("1 2");
    press("Load more");
    await shows("1 2 3 4");
    expect(note()).toBeNull();
  });

  it("Load more adds below, in Gmail's order: an email you've answered keeps its place, though its date is newer", async () => {
    answers(page("1 2 3", "p2"), page("4 5 6", null, { 5: now }));
    renderMail();
    await shows("1 2 3");
    press("Load more");
    await shows("1 2 3 4 5 6");
  });

  it("asks for as many at a time as the mail function reads, and then for the rest", async () => {
    const some = (from: number, to: number, f = (n: number) => `${n}`) => Array.from({ length: to - from }, (_, i) => f(from + i)).join(" ");
    const asked = answers(page(`1 ${some(2, 62, (n) => `(${n})`)}`), page(some(2, 52)), page(some(52, 62)));
    renderMail();
    await shows("1");
    press("Try again");
    await shows(some(1, 52));
    expect(note()).toBeInTheDocument();
    press("Try again");
    await shows(some(1, 62));
    expect(note()).toBeNull();
    expect(asked.mock.calls.slice(1).map((c) => c[4]!.length)).toEqual([50, 10]);
  });

  it("never says a view is empty when it may not be", async () => {
    vi.spyOn(mailApi, "modify").mockResolvedValue();
    answers(page("(1) 2", "p2"), page("1"), page("", "p2"));
    renderMail();
    await shows("2");
    await key("e"); // the only one that came is archived: the other's still there
    expect(list()).toBe("");
    expect(note()).toBeInTheDocument();
    expect(screen.queryByText(QUIET)).toBeNull();
    press("Try again");
    await shows("1");
    await key("e"); // the last one here, with more to come
    expect(list()).toBe("");
    expect(note()).toBeNull();
    expect(screen.queryByText(QUIET)).toBeNull();
    expect(screen.getByRole("button", { name: "Load more" })).toBeInTheDocument();
    await pick(/^News/); // a page with nothing left on it, and more to come
    expect(await screen.findByRole("button", { name: "Load more" })).toBeInTheDocument();
    expect(screen.queryByText(QUIET)).toBeNull();
  });

  it("an older mail function can't say whether any were refused, so an empty list only has nothing to show", async () => {
    vi.spyOn(mailApi, "modify").mockResolvedValue();
    answers(older(""), older("1", "p2"), older("2"));
    renderMail();
    const none = () => screen.findByText("No emails to show.", { exact: false });
    expect(await none()).toBeInTheDocument();
    press("Try again");
    await shows("1");
    press("Load more");
    await shows("1 2");
    expect(note()).toBeNull();
    await key("e", "e");
    expect(await none()).toBeInTheDocument();
    expect(screen.queryByText(QUIET)).toBeNull();
  });

  it("sent the first page by an older function instead of the ones it asked for, it goes on saying they're missing", async () => {
    answers(page("1 (2) 3"), older("1 3"), page("2"));
    renderMail();
    await shows("1 3");
    press("Try again");
    await waitFor(() => expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled());
    expect(note()).toBeInTheDocument();
    press("Try again");
    await shows("1 2 3");
    expect(note()).toBeNull();
  });

  it("says so when a view really is empty, and when nothing matches a search", async () => {
    renderMail(); // (the demo's Drafts are empty)
    await pick(/^Drafts/);
    expect(await screen.findByText(QUIET)).toBeInTheDocument();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search mail" }), { target: { value: "zebra" } });
    fireEvent.submit(screen.getByRole("search"));
    expect(await screen.findByText("Nothing matches that search.")).toBeInTheDocument();
  });

  it("a search that came short tries the same search again; another view forgets it", async () => {
    const slow = later<MailPage>();
    const asked = answers(page("1"), page("2 (3) 4"), slow.promise, page("8"));
    renderMail();
    await shows("1");
    fireEvent.change(screen.getByRole("searchbox", { name: "Search mail" }), { target: { value: "bo" } });
    fireEvent.submit(screen.getByRole("search"));
    await shows("2 4");
    expect(note()).toBeInTheDocument();
    press("Try again");
    expect(asked.mock.calls[2]).toEqual(["demo-mail-work", "important", "bo", undefined, ["e3"]]);
    await pick(/^News/);
    await shows("8");
    expect(note()).toBeNull();
    await act(async () => slow.give(page("(3)"))); // too late to matter
    expect(list()).toBe("8");
    expect(note()).toBeNull();
  });

  it("keeps the keys on the email they were on, and doesn't put back one archived meanwhile", async () => {
    const slow = later<MailPage>(), modify = vi.spyOn(mailApi, "modify").mockResolvedValue();
    answers(page("(1) 2 (3) 4 5", "p2"), slow.promise, page("2 4 6"));
    renderMail();
    await shows("2 4 5");
    press("Try again");
    await key("e"); // 2 goes; on 4
    await act(async () => slow.give(page("1 3"))); // one comes above, and one just above the keys
    expect(list()).toBe("1 3 4 5");
    await key("e");
    expect(list()).toBe("1 3 5");
    press("Load more"); // a page from before Gmail had caught up
    await shows("1 3 5 6");
    await key("e");
    expect(changed(modify)).toEqual(["archive e2", "archive e4", "archive e5"]);
  });

  it("having archived the last email here, the keys carry on with the first that Load more brings", async () => {
    const modify = vi.spyOn(mailApi, "modify").mockResolvedValue();
    answers(page("1 2", "p2"), page("3 4"));
    renderMail();
    await shows("1 2");
    await key("j", "e");
    press("Load more");
    await shows("1 3 4");
    await key("e");
    expect(changed(modify)).toEqual(["archive e2", "archive e3"]);
  });

  it("an email Google won't archive, bin or unstar goes back where it was, and the same key again means the same email", async () => {
    const modify = vi.spyOn(mailApi, "modify").mockRejectedValue(BUSY);
    // (3 has been answered since, so its date is newer than its place; 4 and 5 came the same second)
    const p = () => page("1 2 3 4 5", null, { 3: now, 4: now - 5 * 60_000 }), starred = p();
    starred.threads.forEach((t) => { t.starred = true; });
    answers(p(), starred);
    renderMail();
    await shows("1 2 3 4 5");
    await key("j", "j");
    for (const k of ["e", "e", "#", "j", "e", "#"]) { await key(k); expect(list()).toBe("1 2 3 4 5"); }
    await pick(/^Starred/);
    await shows("1 2 3 4 5");
    await key("j", "j");
    for (const k of ["s", "s", "j", "s"]) { await key(k); expect(list()).toBe("1 2 3 4 5"); }
    expect(changed(modify)).toEqual(["archive e3", "archive e3", "trash e3", "archive e4", "trash e4", "unstar e3", "unstar e3", "unstar e4"]);
  });

  it("refused only after you've moved on, each goes back, what came meanwhile stays, and the keys stay where you are", async () => {
    const slow = later<MailPage>(), first = later<void>(), second = later<void>();
    const modify = vi.spyOn(mailApi, "modify").mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise).mockResolvedValue();
    answers(page("1 2 3 4", "p2"), slow.promise);
    renderMail();
    await shows("1 2 3 4");
    press("Load more");
    await key("e", "e", "j"); // 1 and 2 go; on 4
    expect(list()).toBe("3 4");
    await act(async () => slow.give(page("5 6")));
    expect(list()).toBe("3 4 5 6");
    await act(async () => { second.fail(BUSY); first.fail(BUSY); });
    expect(list()).toBe("1 2 3 4 5 6");
    expect(screen.getAllByText(BUSY.message)).toHaveLength(2);
    await key("e");
    expect(changed(modify)).toEqual(["archive e1", "archive e2", "archive e4"]);
  });

  it("with an email open, archiving it opens the next, and J the one after that", async () => {
    vi.spyOn(mailApi, "modify").mockResolvedValue();
    const opened = vi.spyOn(mailApi, "thread");
    answers(page("1 2 3 4 5"));
    renderMail();
    await shows("1 2 3 4 5");
    await key("j", "Enter", "e", "j");
    expect(opened.mock.calls.map((c) => c[1])).toEqual(["e2", "e3", "e4"]);
    expect(list()).toBe("1 3 4 5");
  });

  it("a day that comes up twice in Gmail's order leaves nothing behind when an email goes", async () => {
    vi.spyOn(mailApi, "modify").mockResolvedValue();
    const day = (n: number) => now - n * 86_400_000;
    answers(page("1 2 3 4", null, { 1: now, 2: day(1), 3: now, 4: day(1) })); // (3 has been answered today)
    renderMail();
    await shows("1 2 3 4");
    await key("e");
    expect(list()).toBe("2 3 4");
    expect([...document.querySelectorAll(".kmail-day")].map((d) => d.textContent)).toEqual(["Yesterday", "Today", "Yesterday"]);
  });

  it("Enter on Try again presses it, and doesn't open an email", async () => {
    answers(page("1 2 (3)"));
    const opened = vi.spyOn(mailApi, "thread");
    renderMail();
    await shows("1 2");
    expect(fireEvent.keyDown(screen.getByRole("button", { name: "Try again" }), { key: "Enter" })).toBe(true); // (left to the button)
    expect(opened).not.toHaveBeenCalled();
    await key("Enter");
    expect(opened).toHaveBeenCalledWith("demo-mail-work", "e1");
  });

  it("Enter goes back to the emails once J or K is pressed, and stays with them when Try again is clicked", async () => {
    answers(page("1 2 3 4 (5)"), page("(5)"), BUSY);
    const opened = vi.spyOn(mailApi, "thread"), again = () => screen.getByRole("button", { name: "Try again" });
    /** a key goes to whatever has the focus, as in a browser: was it left to that? */
    const left = async (k: string) => { let l = false; await act(async () => { l = fireEvent.keyDown(document.activeElement!, { key: k }); }); return l; };
    renderMail();
    await shows("1 2 3 4");
    again().focus(); // (tabbed to)
    expect(await left("Enter")).toBe(true);
    await act(async () => { fireEvent.click(again()); }); // (what the browser does with it)
    expect(again()).toHaveFocus(); // to press again
    await left("j");
    expect(await left("Enter")).toBe(false);
    expect(opened).toHaveBeenLastCalledWith("demo-mail-work", "e2");
    await left("Escape"); await left("j");
    await act(async () => { again().focus(); fireEvent.click(again(), { detail: 1 }); }); // (most browsers give a button that's clicked the focus)
    expect(await screen.findByText(BUSY.message)).toBeInTheDocument();
    expect(await left("Enter")).toBe(false);
    expect(opened).toHaveBeenLastCalledWith("demo-mail-work", "e3");
  });

  it("an unread count Google wouldn't give keeps the number it had, in that mailbox only", async () => {
    const counts = vi.spyOn(mailApi, "counts").mockResolvedValueOnce({ important: 12, all: 20 }).mockResolvedValueOnce({ all: 21 }).mockResolvedValue({ all: 3 });
    renderMail();
    const views = await screen.findByRole("navigation", { name: "Mail views" });
    const badge = (v: string) => within(views).getAllByRole("button").find((b) => b.textContent!.startsWith(v))!.textContent;
    await waitFor(() => expect(badge("Important")).toBe("Important12"));
    await pick(/^News/);
    await waitFor(() => expect(badge("All")).toBe("All21"));
    expect(badge("Important")).toBe("Important12");
    fireEvent.change(screen.getByRole("combobox", { name: "Mailbox" }), { target: { value: "demo-mail-home" } });
    await waitFor(() => expect(badge("All")).toBe("All3"));
    expect(badge("Important")).toBe("Important");
    expect(counts).toHaveBeenLastCalledWith("demo-mail-home");
    expect(await screen.findByText(QUIET)).toBeInTheDocument(); // (nothing in that one)
  });
});
