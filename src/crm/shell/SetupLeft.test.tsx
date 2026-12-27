/* What's still to do, said to Kanbo's own admin and nobody else. */
import { beforeEach, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import type { CrmLeft } from "../../lib/crmSetup";

const h = vi.hoisted(() => ({ admin: true, left: null as string | null, asked: 0 }));
vi.mock("../access", () => ({ isKanboAdmin: () => h.admin }));
vi.mock("../../lib/crmSetup", async (real) => ({ ...(await real<object>()), crmLeft: async () => { h.asked++; return h.left; } }));
import { SetupLeft } from "./SetupLeft";

beforeEach(() => { h.admin = true; h.left = null; h.asked = 0; });
const show = async (left: CrmLeft | null) => { h.left = left; const r = render(<SetupLeft />); await act(async () => {}); return r; };

it("names the step that's left, with a link to it", async () => {
  for (const [left, step, says] of [["function", "Step 24.1", /the crm function isn't answering/], ["job", "Step 24.2", /every-minute job isn't there/], ["secret", "Step 5c", /turned away/]] as const) {
    const r = await show(left);
    expect(screen.getByRole("status")).toHaveTextContent(says);
    expect(screen.getByRole("link", { name: new RegExp(`^${step} in DEPLOYMENT\\.md`) })).toHaveAttribute("href", expect.stringContaining("/DEPLOYMENT.md#step-"));
    expect(screen.getByRole("button", { name: "Check again" })).toBeInTheDocument();
    r.unmount();
  }
});

it("says nothing when nothing's left, and asks nothing for anybody else", async () => {
  expect((await show(null)).container).toBeEmptyDOMElement();
  expect(h.asked).toBe(1);
  h.admin = false;
  expect((await show("function")).container).toBeEmptyDOMElement();
  expect(h.asked).toBe(1);
});
