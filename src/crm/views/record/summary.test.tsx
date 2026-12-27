/* The summary on a record's Overview, when it can't be written. */
import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { CrmError } from "../../data/backend";
import { makeTestCrm } from "../../data/testkit";
import { AiSummary } from "./overview";

it("says why once, with Try again as the button and not in the words too", async () => {
  const t = makeTestCrm(), record = (await t.backend.records(t.object("companies").id)).find((r) => r.comms?.last)!;
  vi.spyOn(t.backend, "summarizeRecord").mockRejectedValue(new CrmError("UNKNOWN" as never, "Something on this record changed while its summary was being written. Try again."));
  render(<t.Wrapper><AiSummary record={record} /></t.Wrapper>);
  const again = await screen.findByRole("button", { name: "Try again" }, { timeout: 4000 });
  expect(again.parentElement!.textContent).toBe("Something on this record changed while its summary was being written. Try again");
});
