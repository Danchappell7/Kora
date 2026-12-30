/* The privacy page. People decide by it whether to connect something, and Canva reads it before it lets Kanbo in. */
import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LegalPage, PrivacyPolicy } from "./Legal";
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

describe("the public pages", () => {
  afterEach(() => { vi.unstubAllEnvs(); });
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
  it("says how to delete an account, what goes and what stays, and what to do when you can’t sign in", () => {
    const { container } = render(<LegalPage page="/delete-account" />), says = container.textContent!;
    for (const words of ["choose Delete account", "type DELETE", "can’t be undone", "within a month", "Your name, email address and photo", "calendars and mailboxes you connected", "They belong to the team", "still with your name", "at the bottom of the page you see when you sign in"]) expect(says).toContain(words);
    expect([...container.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toContain("mailto:hello@kanbo.co.uk?subject=Delete%20my%20account");
  });

  it("is where the privacy policy sends somebody who wants to leave, and it says the same", () => {
    render(<PrivacyPolicy />);
    expect(screen.getByRole("link", { name: "delete your account" })).toHaveAttribute("href", "/delete-account");
    expect(screen.getByText(/^We keep your data while your account is active/)).toHaveTextContent("stays with it, and your comments there keep your name");
  });
});
