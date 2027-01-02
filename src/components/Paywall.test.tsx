import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { Paywall, BillingPanel, shortDate } from "./Billing";
import type { Subscription } from "../data/types";

const past = new Date(Date.now() - 86400000).toISOString();
const sub = (o: Partial<Subscription>): Subscription => ({ plan: "team", status: "past_due", trialEndsAt: past, seats: 3, ...o });

describe("Paywall", () => {
  it("sends a past-due customer to update their card instead of buying a second plan", () => {
    const onManageBilling = vi.fn();
    const onChoose = vi.fn();
    render(<Paywall sub={sub({})} seats={3} busyPlan={null} onChoose={onChoose} onManageBilling={onManageBilling} />);
    expect(screen.getByRole("heading", { name: /last payment didn't go through/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /choose team/i })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /update payment method/i }));
    expect(onManageBilling).toHaveBeenCalledTimes(1);
    expect(onChoose).not.toHaveBeenCalled();
  });

  it("offers plans after a trial ends or a subscription is cancelled", () => {
    const { unmount } = render(<Paywall sub={sub({ status: "trialing", plan: null })} seats={2} busyPlan={null} onChoose={vi.fn()} onManageBilling={vi.fn()} />);
    expect(screen.getByRole("heading", { name: /free trial has ended/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /choose team · 2 seats/i })).toBeInTheDocument();
    unmount();
    render(<Paywall sub={sub({ status: "canceled" })} seats={1} busyPlan={null} onChoose={vi.fn()} />);
    expect(screen.getByRole("heading", { name: /subscription is inactive/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /choose personal/i })).toBeInTheDocument();
  });

  it("still shows plans for past-due when no billing portal is wired up", () => {
    render(<Paywall sub={sub({})} seats={1} busyPlan={null} onChoose={vi.fn()} />);
    expect(screen.getByRole("button", { name: /choose personal/i })).toBeInTheDocument();
    // plan cards must not sit under a heading that implies they fix the payment
    expect(screen.getByRole("heading", { name: /subscription is inactive/i })).toBeInTheDocument();
    expect(screen.queryByText(/last payment didn't go through/i)).not.toBeInTheDocument();
  });
});

describe("Settings › Billing panel", () => {
  const inDays = (n: number) => new Date(Date.now() + n * 86400000).toISOString();

  it("shows the trial's days left and offers the plans", () => {
    const onUpgrade = vi.fn();
    render(<BillingPanel enabled subscription={sub({ status: "trialing", plan: null, trialEndsAt: inDays(5) })} onUpgrade={onUpgrade} onManageBilling={vi.fn()} />);
    expect(screen.getByRole("heading", { name: "Free trial" })).toBeInTheDocument();
    expect(screen.getByText("5 days left")).toBeInTheDocument();
    expect(screen.getByText(/Personal is £8 per month; Team is £12 per person per month/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Choose a plan" }));
    expect(onUpgrade).toHaveBeenCalledTimes(1);
  });

  it("shows an active plan with its seats and renewal, and opens billing", () => {
    const onManageBilling = vi.fn();
    render(<BillingPanel enabled subscription={sub({ status: "active", plan: "team", seats: 4, currentPeriodEnd: "2026-10-30T12:00:00Z" })} onManageBilling={onManageBilling} />);
    expect(screen.getByRole("heading", { name: "Team plan" })).toBeInTheDocument();
    expect(screen.getByText(/£12 per person per month · 4 seats · Renews on Fri 30 Oct/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Manage billing/ }));
    expect(onManageBilling).toHaveBeenCalledTimes(1);
  });

  it("sends a failed payment to update the card", () => {
    const onManageBilling = vi.fn();
    render(<BillingPanel enabled subscription={sub({})} onUpgrade={vi.fn()} onManageBilling={onManageBilling} />);
    expect(screen.getByText("Payment failed")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Update payment method/ }));
    expect(onManageBilling).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Choose a plan" })).toBeNull();
  });

  it("0069: Kanbo is free and the CRM is the paid part: how it stands for this team, and no price anywhere", () => {
    vi.useFakeTimers({ now: new Date("2027-01-03T12:00:00Z"), toFake: ["Date"] });
    const onAsk = vi.fn(), says = (crm: object) => {
      const { container, unmount } = render(<BillingPanel enabled={false} subscription={null} crm={{ team: "Northwind Studio", open: false, until: null, asked: null, mayAsk: true, onAsk, ...crm }} />);
      expect(screen.getByRole("heading", { name: "Kanbo is free" })).toBeInTheDocument(); expect(container.textContent!.replace(/<style>.*/s, "")).not.toContain("£");
      const text = container.textContent!, ask = screen.queryByRole("button"); if (ask) fireEvent.click(ask); unmount(); return [text, ask?.textContent ?? null] as const;
    };
    const [closed, ask] = says({}); expect(closed).toContain("Northwind Studio doesn’t have it. You can ask for it, and we agree the price with you"); expect(ask).toBe("Ask for the CRM"); expect(onAsk).toHaveBeenCalledTimes(1);
    expect(says({ asked: "2027-01-02" })).toEqual([expect.stringContaining("asked for it on 2 January"), "See your request"]);
    expect(says({ mayAsk: false })).toEqual([expect.stringContaining("An owner or admin of your team can ask for it."), null]);
    expect(says({ open: null })).toEqual([expect.stringContaining("We couldn’t check just now whether Northwind Studio has it. Open the CRM to see."), "Open the CRM"]); expect(says({ open: null })[0]).not.toContain("doesn’t have it");
    expect(says({ until: "2027-01-14" })[0]).toContain("Northwind Studio’s trial ended on 14 January.");
    expect(says({ open: true })).toEqual([expect.stringContaining("Northwind Studio has the CRM."), null]);
    expect(says({ open: true, until: "2027-01-14" })).toEqual([expect.stringContaining("on trial until 14 January. After that it closes, and everything in it is kept."), null]);
    expect(says({ team: null })).toEqual([expect.stringContaining("It’s for teams."), null]); vi.useRealTimers();
  });

  it("is free while billing is off, and guests are sent to their admin", () => {
    const { unmount } = render(<BillingPanel enabled={false} subscription={null} />);
    expect(screen.getByText("Kanbo is free during early access.")).toBeInTheDocument();
    unmount();
    render(<BillingPanel enabled guest subscription={sub({ status: "active" })} onManageBilling={vi.fn()} />);
    expect(screen.getByText("Your workspace admin manages billing.")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("writes dates the en-GB way on every engine", () => {
    const now = new Date("2026-09-30T12:00:00Z");
    expect(shortDate("2026-10-07T12:00:00Z", now)).toBe("Wed 7 Oct");
    expect(shortDate("2027-01-04T12:00:00Z", now)).toBe("Mon 4 Jan 2027");
    expect(shortDate("not a date", now)).toBeNull();
    expect(shortDate(null, now)).toBeNull();
  });
});
