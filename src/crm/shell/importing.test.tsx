import { afterEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import { makeTestCrm } from "../data/testkit";
import { go } from "../router";
import type { ActiveImport } from "../views/import/job";
import { ImportSign } from "./importing";
import { saying } from "./ImportingSign";

const job = vi.hoisted(() => ({ now: null as unknown }));
vi.mock("../views/import/job", () => ({ useActiveImport: () => job.now }));
const at = (phase: string, done: number, total: number, more: object = {}) => ({ progress: { phase, done, total }, paused: false, result: null, ...more }) as unknown as ActiveImport;
afterEach(() => { window.history.replaceState({}, "", "/"); });

describe("the sign that an import is going", () => {
  it("counts only the rows, so it never goes backwards, and says how it ended", () => {
    expect(saying(at("setup", 3, 4)).text).toBe("Getting ready to import");
    expect(saying(at("links", 90, 100)).text).toBe("Getting ready to import");
    expect(saying(at("rows", 42, 100))).toEqual({ text: "Importing 42%", done: 42 });
    expect(saying(at("rows", 100, 100)).text).toBe("Importing 99%");
    expect(saying(at("done", 100, 100)).text).toBe("Importing 99%");
    expect(saying(at("rows", 42, 100, { paused: true })).text).toBe("Import paused at 42%");
    expect(saying(at("done", 1, 1, { result: { fatal: null, stopped: false } })).text).toBe("Import finished");
    expect(saying(at("rows", 1, 2, { result: { fatal: "No", stopped: false } })).text).toBe("Import stopped");
  });

  it("shows once the import page has been open, away from that page, and leads back to it", async () => {
    window.history.replaceState({}, "", "/crm");
    job.now = at("rows", 42, 100, { kind: "notes" });
    const C = makeTestCrm().Wrapper;
    render(<C><ImportSign as="row" /></C>);
    expect(screen.queryByRole("link")).toBeNull();
    act(() => go({ page: "import" }));
    expect(screen.queryByRole("link")).toBeNull();
    act(() => go({ page: "tasks" }));
    await waitFor(() => expect(screen.getByRole("link", { name: "Importing 42%. Go to the import" })).toHaveAttribute("href", expect.stringMatching(/^\/crm\/import.*notes/)));
  });
});
