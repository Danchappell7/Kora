/* Activity on a record with a lot booked ahead: what's next, then what has happened, and the rest when it's asked for. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { makeTestCrm } from "../../data/testkit";
import { OverlaysProvider } from "../../shell/overlays";
import { Timeline } from "./timeline";

vi.mock("../../../entryChunks", async (real) => ({ ...(await real<object>()), switchArea: vi.fn() }));
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); });
afterEach(() => { vi.restoreAllMocks(); });

it("shows the next five of 130 meetings, not the furthest, and all of them when asked", async () => {
  const crm = makeTestCrm(), r = crm.record("Castleford Homes"), real = crm.backend.interactions.bind(crm.backend);
  const [one] = await real({ recordIds: [r.id], kinds: ["meeting"] }), day = 86_400_000;
  const past = (await real({ recordIds: [r.id], limit: 500 })).filter((i) => Date.parse(i.at) <= Date.now());
  // newest first and a page at a time, as they're read: the first pages are all still to come
  const all = [...Array.from({ length: 130 }, (_, i) => ({ ...one, id: `ahead-${130 - i}`, title: `Visit ${130 - i}`, at: new Date(Date.now() + (130 - i) * day).toISOString(), endsAt: null })), ...past];
  vi.spyOn(crm.backend, "interactions").mockImplementation(async (q) => all.filter((i) => (!q.before || i.at < q.before) && (!q.kinds || q.kinds.includes(i.kind))).slice(0, q.limit ?? 50));
  const links = { tab: vi.fn(), comment: vi.fn(), record: vi.fn() };
  render(<crm.Wrapper><OverlaysProvider idle={false}><Timeline record={r} canWrite links={links} /></OverlaysProvider></crm.Wrapper>);
  const more = await screen.findByRole("button", { name: "Show all 130 booked ahead" }, { timeout: 5000 });
  const coming = screen.getByRole("region", { name: "Coming up" }), titles = () => within(coming).getAllByText(/^Visit \d+$/).map((x) => x.textContent);
  expect(titles()).toEqual(["Visit 1", "Visit 2", "Visit 3", "Visit 4", "Visit 5"]);
  expect(document.querySelectorAll(".kcr-day").length).toBeGreaterThan(1);
  fireEvent.click(more);
  await waitFor(() => expect(titles()).toHaveLength(130));
  fireEvent.click(screen.getByRole("button", { name: "Show fewer" }));
  expect(titles()).toHaveLength(5);
});
