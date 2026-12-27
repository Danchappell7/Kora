/* A formula that gives a number or money lines up as any other figure does: the style sheet goes by data-type. */
import { act, render, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import type { CrmRoute } from "../../contracts";
import { makeTestCrm } from "../../data/testkit";
import { go, useCrmRoute } from "../../router";
import { OverlaysProvider } from "../../shell/overlays";
import { CollectionPage } from "./CollectionPage";

function Page() {
  const route = useCrmRoute();
  return route.page === "object" ? <CollectionPage route={route as Extract<CrmRoute, { page: "object" }>} /> : null;
}

it("a formula's cell says what it gives, so figures line up on the right", async () => {
  const t = makeTestCrm();
  go({ page: "object", slug: "deals" }, { replace: true });
  render(<t.Wrapper><OverlaysProvider idle={false}><Page /></OverlaysProvider></t.Wrapper>);
  const deals = t.object("deals"), value = t.attr("deals", "value");
  const made = await t.backend.saveAttribute({ objectId: deals.id, title: "Our share", type: "formula", config: { expr: "{value} * 0.1", output: "currency", currency: "GBP" } });
  const share = made.find((a) => a.title === "Our share")!;
  const v = await t.backend.saveView({ objectId: deals.id, listId: null, name: "Mine", kind: "table", personal: false, position: 0.5, config: { columns: [{ col: { attr: "$name" } }, { col: { attr: value.id } }, { col: { attr: share.id } }], filter: null, sorts: [], groupBy: null } });
  await act(async () => { await t.engine().reloadModel(); });
  act(() => go({ page: "object", slug: "deals", view: v.id }, { replace: true }));
  const types = () => [0, 1, 2].map((c) => document.querySelector(`.kct-cell[data-r="0"][data-c="${c}"]`)?.getAttribute("data-type"));
  await waitFor(() => expect(types().slice(1)).toEqual(["currency", "currency"]));
  act(() => go({ page: "home" }, { replace: true }));
});
