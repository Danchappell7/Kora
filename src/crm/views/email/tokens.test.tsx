import { renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useCrm } from "../../data/store";
import { makeTestCrm } from "../../data/testkit";
import { fillParts, missingTokens, scopeFor, tokenLabel, useTokenScope, withFallback, writingTokens } from "./tokens";

describe("tokens on screen", () => {
  it("tells what came from the record, what fell back and what's missing", async () => {
    const t = makeTestCrm();
    const a = t.backend.bootSync(t.workspaceId).attributes.find((x) => x.objectId === t.object("people").id && x.type === "name")!;
    const ann = (await t.backend.saveRecords(t.object("people").id, [{ values: { [a.id]: { first: "Ann", last: "Lee", full: "Ann Lee" } } }])).saved[0];
    const { result } = renderHook(() => useCrm(), { wrapper: t.Wrapper });
    const sc = scopeFor(result.current, ann);
    expect(fillParts("Hi {{first_name}}, how is {{company.name|your team}} and {{job_title}}?", sc).filter((p) => p.kind !== "text").map((p) => [p.kind, p.text])).toEqual([["filled", "Ann"], ["fallback", "your team"], ["missing", ""]]);
    expect(missingTokens(["{{job_title}} {{job_title}}", "{{first_name}}"], sc)).toEqual(["job_title"]);
    expect(fillParts("{{sender.first_name}}", sc)[0].kind).toBe("filled");
  });
  it("loads a linked company before calling its name missing", async () => {
    const t = makeTestCrm(), link = t.attr("people", "company");
    const who = (await t.backend.records(t.object("people").id)).find((r) => (r.values[link.id] as string[] | undefined)?.length)!;
    const records = [who], texts = ["{{company.name}}"];
    const { result } = renderHook(() => useTokenScope(records, texts), { wrapper: t.Wrapper });
    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(missingTokens(texts, result.current.scope(who))).toEqual([]);
  });
  it("every token offered while writing is one the server knows how to fill", async () => {
    const t = makeTestCrm(), { result } = renderHook(() => useCrm(), { wrapper: t.Wrapper });
    const defs = writingTokens(result.current, t.object("people").id);
    expect(defs.length).toBeGreaterThan(5);
    expect(new Set(defs.map((d) => d.token)).size).toBe(defs.length);
    expect(tokenLabel("sender.first_name", defs)).toBe("Your first name");
    expect(tokenLabel("company.annual_revenue")).toBe("Company › Annual revenue");
  });
});

describe("words for when something is empty", () => {
  it("go into every bare token for it, and leave ones that have their own", () => {
    expect(withFallback("Hi {{first_name}}, {{ first_name }} or {{first_name|you}} at {{company.name}}", "first_name", " all | of {you} ")).toBe("Hi {{first_name|all of you}}, {{first_name|all of you}} or {{first_name|you}} at {{company.name}}");
    expect(withFallback("Hi {{first_name}}", "first_name", "  ")).toBe("Hi {{first_name}}");
  });
});
