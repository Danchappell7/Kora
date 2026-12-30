/* The privacy page. People decide by it whether to connect something, and Canva reads it before it lets Kanbo in. */
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { PrivacyPolicy } from "./Legal";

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
