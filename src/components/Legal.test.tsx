/* The privacy page. People decide by it whether to connect something, and Canva reads it before it lets Kanbo in. */
import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LegalPage, PrivacyPolicy } from "./Legal";
import { resetCalendarWrites } from "../lib/calendarWrites";
import { resetLeaving } from "../lib/leaving";
import { PUBLIC_PAGES, publicPageOf } from "../lib/publicPages";

describe("the privacy page", () => {
  beforeEach(() => { render(<PrivacyPolicy />); });
  /** the whole of the line that starts with these words */
  const line = (start: string | RegExp) => screen.getByText(start).closest("li, p")!.textContent!;

  it("says what Kanbo reads and keeps of somebody’s Canva, only if they connect it, and how it ends", () => {
    const canva = line("Canva (only if you connect it):");
    for (const words of ["read-only", "the name on your Canva account, the list of your designs, and the design you choose", "We don’t keep the list", "can’t change anything in your Canva", "disconnect it at any time"]) expect(canva).toContain(words);
    expect(line(/^Your data is stored/)).toContain("Calendar, mailbox and Canva tokens"); expect(line("Delete:")).toContain("disconnect a calendar, a mailbox or Canva");
  });

  it("names everybody who works for us, with who sends campaigns among them", () => {
    const names = [...screen.getByText(/^We use a small set of trusted processors/).querySelectorAll("strong")].map((x) => x.textContent);
    expect(names).toEqual(["Supabase", "Vercel", "Resend", "Google", "Microsoft", "Canva", "Amazon Web Services", "Anthropic", "Stripe"]);
  });
});

// (the app stores ask for both before they take the phone app. What the owner read and said yes to, word for word)
describe("what isn’t allowed, and what becomes of a report", () => {
  afterEach(() => { resetLeaving(true); });
  const RULES = ["hatred, bullying, harassment or threats", "sexual or violent material, and anything that harms or exploits children", "spam, scams, or pretending to be somebody else", "somebody’s private details without a good reason", "anything unlawful, or that belongs to somebody else and you may not share"];
  it.each([["before", false], ["since", true]] as const)("the Terms: the five, and what we do about it; a report is named only where there is one (%s database update 0064)", (_, now) => {
    resetLeaving(now);
    const { container } = render(<LegalPage page="/terms" />), says = container.textContent!;
    expect(screen.getByRole("heading", { name: "What isn’t allowed" })).toBeInTheDocument();
    for (const rule of RULES) expect(screen.getByText(rule).closest("li")).toBeTruthy();
    expect(says.includes("We don’t tolerate it. You can report something, or someone, from inside Kanbo. We look at every report. Whoever runs your workspace can remove what was written. We can remove it too, and suspend or close the account behind it.")).toBe(now);
    expect(says.includes("We don’t tolerate it. Whoever runs your workspace can remove what was written.")).toBe(!now);
  });
  it.each([["before", false], ["since", true]] as const)("the privacy policy: what’s kept of a report, who sees it, and who isn’t told (%s database update 0064)", (_, now) => {
    resetLeaving(now);
    const { container } = render(<LegalPage page="/privacy" />);
    expect(container.textContent!.includes("Reports and blocks: when you report something, we keep what it said at that moment, the reason you chose, anything you added, and your name.")).toBe(now);
    expect(container.textContent!.includes("Only you can see who you’ve blocked.")).toBe(now);
  });
});

// (what the owner read and said yes to on 2 January 2027, word for word)
describe("what Kanbo does with a calendar", () => {
  afterEach(() => { resetCalendarWrites(true); });
  const READS = "Calendar data (only if you connect it): we request read-only access to your Google or Microsoft calendar so Kanbo can plan around your meetings. We never edit or delete calendar events.";
  const WRITES = "Calendar data (only if you connect it): Kanbo reads your Google or Microsoft calendars to show your meetings and plan around them. If you allow it, Kanbo also adds, changes, answers and deletes events when you ask it to, and sees when people you look up are busy, as far as they share it.";
  it.each([["can only read them", false, READS, WRITES], ["can be allowed to change them", true, WRITES, READS]] as const)("says so while the calendar function %s, and not the other", (_, can, says, not) => {
    resetCalendarWrites(can);
    const { container } = render(<LegalPage page="/privacy" />);
    expect(container.textContent).toContain(says); expect(container.textContent).not.toContain(not);
  });
  it("asks the calendar function what it can do, as nobody, and promises what was always so until there’s an answer", async () => {
    vi.stubEnv("VITE_SUPABASE_URL", "https://x.supabase.co/"); resetCalendarWrites(null);
    const f = vi.fn(async (url: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify(String(url).includes("/calendar?") ? { ok: true, writes: true } : {}))); vi.stubGlobal("fetch", f);
    try {
      const { container } = render(<LegalPage page="/privacy" />); expect(container.textContent).toContain(READS);
      await waitFor(() => expect(container.textContent).toContain(WRITES));
      const asked = f.mock.calls.filter(([u]) => String(u).includes("/calendar"));
      expect(asked).toEqual([["https://x.supabase.co/functions/v1/calendar?action=about", { signal: expect.any(AbortSignal), credentials: "omit" }]]);
    } finally { vi.unstubAllGlobals(); vi.unstubAllEnvs(); }
  });
  it.each([["the one that only reads, which wants to know who’s asking", 401, { error: "unauthorized" }], ["one that says it can’t", 200, { ok: true, writes: false }], ["one that’s ill", 500, "oops"]])("stays with reading after the answer of %s", async (_, status, body) => {
    vi.stubEnv("VITE_SUPABASE_URL", "https://x.supabase.co"); resetCalendarWrites(null);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status })));
    try { const { container } = render(<LegalPage page="/privacy" />); await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); expect(container.textContent).toContain(READS); } finally { vi.unstubAllGlobals(); vi.unstubAllEnvs(); }
  });
});

describe("the public pages", () => {
  afterEach(() => { vi.unstubAllEnvs(); resetLeaving(true); });
  it("each has its address, with or without a slash at the end, and nothing else does", () => {
    for (const p of PUBLIC_PAGES) { expect(publicPageOf(p)).toBe(p); expect(publicPageOf(`${p}/`)).toBe(p); }
    for (const p of ["", "/", "/today", "/support/more", "/privacy-policy", "/f/abc"]) expect(publicPageOf(p), p).toBeNull();
  });

  it("shows the page that was asked for, with a way to reach a person on every one", () => {
    const title = { "/privacy": "Privacy Policy", "/terms": "Terms of Service", "/support": "Help and support", "/delete-account": "Delete your Kanbo account" };
    for (const p of PUBLIC_PAGES) {
      const { unmount, container } = render(<LegalPage page={p} />);
      expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(title[p]);
      expect(container.querySelector('a[href^="mailto:"]')).toBeTruthy();
      expect(!!screen.queryByText(/^Last updated/)).toBe(p === "/privacy" || p === "/terms");
      unmount();
    }
  });

  it("speaks of Google only where people can sign in with it", () => {
    for (const [on, shown] of [["", 0], ["true", 1]] as const) { vi.stubEnv("VITE_ENABLE_GOOGLE", on); const { unmount } = render(<LegalPage page="/support" />); expect(screen.queryAllByText("Joined with Google?")).toHaveLength(shown); unmount(); }
  });

  // Google asks for this page by name: the steps, what goes, what stays, and a way for somebody without the app
  it.each([["before", false], ["since", true]] as const)("says how to delete an account, what goes and what stays, and what to do when you can’t sign in: %s database update 0067", (_, now) => {
    resetLeaving(now);
    const { container } = render(<LegalPage page="/delete-account" />), says = container.textContent!;
    for (const words of ["choose Delete account", "ype DELETE, and choose “Delete forever”", "can’t be undone", "within a month", "Your name, email address and photo", "calendars and mailboxes you connected", "They belong to the team", "at the bottom of the page you see when you sign in"]) expect(says).toContain(words);
    const before = ["Read what goes and what stays, type DELETE", "Tasks, projects and files in a team’s workspace", "Comments you wrote there, still with your name."];
    const since = ["and tick “Also delete my comments and the files I added” if you want those gone too", "Tasks, projects and pages in a team’s workspace", "Comments you wrote there and files you added, without your name, unless you tick “Also delete my comments and the files I added”.", "A report about something you wrote or shared, with the name you had then."];
    for (const words of before) expect(says.includes(words), words).toBe(!now);
    for (const words of since) expect(says.includes(words), words).toBe(now);
    expect([...container.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toContain("mailto:hello@kanbo.co.uk?subject=Delete%20my%20account");
  });

  it("is where the privacy policy sends somebody who wants to leave, and it says the same", () => {
    resetLeaving(false);
    const { unmount, container } = render(<PrivacyPolicy />);
    expect(screen.getByRole("link", { name: "delete your account" })).toHaveAttribute("href", "/delete-account");
    expect(screen.getByText(/^We keep your data while your account is active/)).toHaveTextContent("stays with it, and your comments there keep your name.");
    expect(container).not.toHaveTextContent("ask Google"); unmount();
    // since database update 0067: without the name, and what else stays or is given back
    resetLeaving(true);
    render(<PrivacyPolicy />);
    expect(screen.getByText(/^We keep your data while your account is active/)).toHaveTextContent("stays with it, without your name. So do your comments and the files you added there, unless you tick “Also delete my comments and the files I added”.");
    expect(screen.getByText(/^A report about something you wrote/)).toHaveTextContent("until a year after it has been dealt with. If you connected Google, we also ask Google to end the permission you gave Kanbo.");
  });
});
