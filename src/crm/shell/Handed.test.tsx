import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render, waitFor } from "@testing-library/react";
import { handOver } from "../../lib/crmHandover";
import { makeTestCrm, type TestCrm } from "../data/testkit";
import { Handed } from "./Handed";

const h = vi.hoisted(() => ({ made: [] as { objectId: string; values: Record<string, unknown>; onCreated(r: { id: string }): void }[] }));
vi.mock("./overlays", () => ({ useOverlays: () => ({ createRecord: (o: (typeof h.made)[number]) => { h.made.push(o); } }) }));

const at = () => window.location.pathname;
const settle = () => new Promise((r) => setTimeout(r, 30));
function open(crm: TestCrm = makeTestCrm()) { const C = crm.Wrapper; render(<C><Handed /></C>); return crm; }

beforeEach(() => { h.made = []; sessionStorage.clear(); localStorage.clear(); window.history.replaceState({}, "", "/crm/o/people"); });
afterEach(() => { window.history.replaceState({}, "", "/"); });

it("opens a new person filled in with the name and address, and then their page", async () => {
  handOver({ name: "Okafor, Maya", email: "Maya@Nowhere-Yet.example" });
  const crm = open();
  await waitFor(() => expect(h.made).toHaveLength(1));
  expect(h.made[0]!.objectId).toBe(crm.object("people").id);
  expect(h.made[0]!.values).toEqual({ [crm.attr("people", "name").id]: { first: "Maya", last: "Okafor", full: "Maya Okafor" }, [crm.attr("people", "email_addresses").id]: ["maya@nowhere-yet.example"] });
  h.made[0]!.onCreated({ id: "new-one" });
  expect(at()).toBe("/crm/o/people/new-one");
});

it("opens the person who's here already, by their exact address, whatever name the email gave", async () => {
  const crm = makeTestCrm(), mail = crm.attr("people", "email_addresses").id;
  const [found] = (await crm.backend.search("@", { objectIds: [crm.object("people").id], limit: 50 })).filter((r) => (r.values[mail] as string[] | undefined)?.length);
  handOver({ name: "Somebody Else", email: (found!.values[mail] as string[])[0]!.toUpperCase() });
  open(crm);
  await waitFor(() => expect(at()).toBe(`/crm/o/people/${found!.id}`));
  expect(h.made).toHaveLength(0);
});

it("does nothing when nobody was handed over", async () => {
  open();
  await settle();
  expect(h.made).toHaveLength(0);
  expect(at()).toBe("/crm/o/people");
});
