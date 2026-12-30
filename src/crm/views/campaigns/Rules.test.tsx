/* Rules, written as sentences: what's asked, what's missing, and that nothing unfinished ever gets out. */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect, useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ruleFields } from "../../../../supabase/functions/_shared/campaigns/rules";
import type { ContactField, Rules } from "../../../../supabase/functions/_shared/campaigns/types";
import { CrmError } from "../../data/backend";
import { makeTestCrm } from "../../data/testkit";
import { user } from "../email/testUser";
import { dialog, screenIs, select } from "./Contacts.testkit";
import { NO_RULES, RulesSheet, turned, useStay } from "./Rules";

const FIELDS: ContactField[] = [{ key: "city", label: "City", type: "text" }, { key: "joined", label: "Joined", type: "date" }, { key: "visits", label: "Visits", type: "number" }, { key: "member", label: "Member", type: "checkbox" }];
beforeEach(() => { localStorage.clear(); screenIs("wide"); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
const sheet = async (x: Partial<Parameters<typeof RulesSheet>[0]> = {}) => {
  const t = makeTestCrm(), onDone = vi.fn(), onClose = vi.fn();
  render(<RulesSheet open title="People who match" start={NO_RULES} fields={FIELDS} go="Show them" onDone={onDone} onClose={onClose} {...x} />, { wrapper: t.Wrapper });
  const d = await dialog("People who match"); return { t, d, onDone: (x.onDone as ReturnType<typeof vi.fn>) ?? onDone, onClose, add: async (what: string) => { await user.click(d.getByRole("button", { name: /^Add a(nother)? rule$/ })); await user.click(await screen.findByRole("option", { name: what })); } };
};

describe("a rule", () => {
  it("reads as a sentence, starts from what's usual, and goes out exactly as it's read", async () => {
    const { d, onDone, add } = await sheet(); await add("Joined"); await select(/^How: /, "in the last"); expect(d.getByRole("textbox", { name: "How many days" })).toHaveValue("30"); fireEvent.change(d.getByRole("textbox", { name: "How many days" }), { target: { value: "045 days" } });
    await add("Visits"); fireEvent.change(d.getByRole("textbox", { name: /^Visits/ }), { target: { value: "20" } }); await select("How the rules join: And", "Or"); await user.click(d.getByRole("button", { name: "Show them" }));
    expect(onDone).toHaveBeenCalledWith({ join: "or", items: [{ field: "joined", op: "within", value: "45" }, { field: "visits", op: expect.any(String), value: "20" }] } satisfies Record<keyof Rules, unknown>, null);
  });
  it("keeps what was typed when it's asked another way, and lets it go when it would mean something else", () => {
    const all = ruleFields(FIELDS), f = (k: string) => all.find((x) => x.key === k)!;
    expect([turned({ field: "city", op: "is", value: "Leeds" }, "text", f("first_name")), turned({ field: "city", op: "contains", value: "Leeds" }, "text", f("city"), "not_contains"), turned({ field: "city", op: "is", value: "Leeds" }, "text", f("visits")), turned({ field: "city", op: "is", value: "Leeds" }, "text", f("city"), "empty"), turned({ field: "joined", op: "within", value: "7" }, "date", f("$clicked"))]).toEqual([
      { field: "first_name", op: "is", value: "Leeds" }, { field: "city", op: "not_contains", value: "Leeds" }, { field: "visits", op: "is" }, { field: "city", op: "empty" }, { field: "$clicked", op: "within", value: "7" }]);
  });
  it("that isn't finished never gets out: it says what's missing on its own line, and the keyboard goes there", async () => {
    const { d, onDone, add } = await sheet(); await user.click(d.getByRole("button", { name: "Show them" })); expect(d.getByRole("alert")).toHaveTextContent("Add at least one rule: with none, it’s nobody.");
    await add("Member"); await add("City"); await user.click(d.getByRole("button", { name: "Show them" })); expect(onDone).not.toHaveBeenCalled();
    const line = d.getByRole("group", { name: "Rule 2" }); expect(line).toHaveAttribute("data-bad"); expect(line).toHaveAccessibleDescription(/\w/); expect(d.getByRole("group", { name: "Rule 1" })).not.toHaveAttribute("data-bad"); await waitFor(() => expect(line.contains(document.activeElement)).toBe(true)); expect(document.activeElement).toBe(d.getByRole("textbox", { name: /^City/ }));
    fireEvent.change(d.getByRole("textbox", { name: /^City/ }), { target: { value: "Leeds" } }); await user.click(d.getByRole("button", { name: "Show them" })); expect(onDone).toHaveBeenCalledTimes(1);
  });
  it("about a field somebody deleted is shown as gone, and has to be put right", async () => {
    const { d, onDone } = await sheet({ start: { join: "and", items: [{ field: "shoe", op: "is", value: "9" }] } }); expect(d.getByRole("group", { name: "Rule 1" })).toHaveTextContent("Something that isn’t here any more"); await user.click(d.getByRole("button", { name: "Show them" })); expect(onDone).not.toHaveBeenCalled(); await user.click(d.getByRole("button", { name: "Take rule 1 out" })); expect(d.queryByRole("group", { name: "Rule 1" })).toBeNull();
  });
  it("can be about a campaign that went out, and not about one that never did", async () => {
    const { d, onDone, add } = await sheet(); await add("One campaign"); await waitFor(() => expect(screen.getAllByRole("option").length).toBeGreaterThan(1)); const names = screen.getAllByRole("option").map((o) => o.textContent!); expect(names.some((n) => /Draft/i.test(n))).toBe(false); await user.click(screen.getAllByRole("option")[0]!); await user.click(d.getByRole("button", { name: "Show them" })); expect(onDone.mock.calls[0]![0].items[0]).toMatchObject({ field: "$campaign", value: expect.stringMatching(/^\d+$/) });
  });
  it("finds a campaign however long ago it went out, fifty at a time", async () => {
    const { t, d, add } = await sheet(), one = (id: number) => ({ id, name: `News ${id}`, startedAt: "2026-01-01T09:00:00Z" }), ask = vi.spyOn(t.backend, "mktCampaigns").mockImplementation((async ({ before = 121 }: { before?: number } = {}) => Array.from({ length: Math.min(50, before - 1) }, (_, i) => one(before - 1 - i))) as unknown as typeof t.backend.mktCampaigns);
    await add("One campaign"); fireEvent.change(await screen.findByRole("combobox", { name: "Which campaign" }), { target: { value: "News 1" } }); await user.click(await screen.findByRole("option", { name: "News 1" })); expect(d.getByRole("button", { name: "Which campaign: News 1" })).toBeInTheDocument(); expect(ask.mock.calls.map(([a]) => a?.before)).toEqual([undefined, 71, 21]);
  });
  it("about a campaign that isn't one that went out says so once they've been to it", async () => {
    const { d } = await sheet({ start: { join: "and", items: [{ field: "$campaign", op: "opened", value: "999" } as unknown as Rules["items"][number]] } }); const what = await d.findByRole("button", { name: "Which campaign: One that isn’t here any more" });
    fireEvent.focus(what); fireEvent.blur(what); await waitFor(() => expect(d.getByRole("group", { name: "Rule 1" })).toHaveAccessibleDescription("That campaign isn’t here any more. Choose another, or take this rule out."));
  });
  it("what's missing isn't said while something's being pressed: the sheet would grow, and the button move from under the finger", async () => {
    const { d, add } = await sheet(); await add("City"); const show = d.getByRole("button", { name: "Show them" }), rule = d.getByRole("group", { name: "Rule 1" });
    fireEvent.pointerDown(show); fireEvent.blur(d.getByRole("textbox", { name: /^City/ })); await new Promise((r) => setTimeout(r, 500)); expect(rule).not.toHaveAccessibleDescription();
    fireEvent.pointerUp(show); expect(rule).not.toHaveAccessibleDescription(); await waitFor(() => expect(rule).toHaveAccessibleDescription("Say what to look for."));
  });
  it("twenty at most", async () => { const { d } = await sheet({ start: { join: "and", items: Array.from({ length: 20 }, () => ({ field: "member", op: "is", value: "true" }) as const) } }); expect(d.getByRole("button", { name: "Add another rule" })).toBeDisabled(); expect(d.getByText("That’s as many as there can be.")).toBeInTheDocument(); });
});

describe("the sheet", () => {
  it("says how many match, only when every rule is finished", async () => {
    const { d, t, add } = await sheet(), ask = vi.spyOn(t.backend, "mktContacts"); await add("City"); await new Promise((r) => setTimeout(r, 350)); expect(ask).not.toHaveBeenCalled(); fireEvent.change(d.getByRole("textbox", { name: /^City/ }), { target: { value: "Leeds" } }); expect(await d.findByText(/^\d+ people match$|^1 person matches$/)).toBeInTheDocument(); expect(ask).toHaveBeenCalledTimes(1);
  });
  it("asks before what's been changed is thrown away, and not when nothing has", async () => {
    const a = await sheet(); fireEvent.keyDown(document.activeElement!, { key: "Escape" }); await waitFor(() => expect(a.onClose).toHaveBeenCalled()); cleanup();
    const { d, onClose, add } = await sheet(); await add("Member"); await user.click(d.getByRole("button", { name: "Cancel" })); await user.click((await dialog("Leave these rules?")).getByRole("button", { name: "Go on with them" })); expect(onClose).not.toHaveBeenCalled(); await user.click(d.getByRole("button", { name: "Cancel" })); await user.click((await dialog("Leave these rules?")).getByRole("button", { name: "Leave them" })); await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });
  it("an audience needs a name; and what couldn't be saved is still here", async () => {
    const onDone = vi.fn().mockRejectedValueOnce(new CrmError("OFFLINE", "You’re offline.")).mockResolvedValue(undefined), { d, add } = await sheet({ name: "", onDone }); await add("Member"); await user.click(d.getByRole("button", { name: "Show them" })); expect(d.getByText("Give it a name.")).toBeInTheDocument(); expect(document.activeElement).toBe(d.getByRole("textbox", { name: "Name" })); expect(onDone).not.toHaveBeenCalled();
    await user.type(d.getByRole("textbox", { name: "Name" }), " Members "); await user.click(d.getByRole("button", { name: "Show them" })); expect(await d.findByRole("alert")).toHaveTextContent("You’re offline."); expect(d.getByRole("group", { name: "Rule 1" })).toBeInTheDocument(); await user.click(d.getByRole("button", { name: "Show them" })); await waitFor(() => expect(onDone).toHaveBeenCalledTimes(2)); expect(onDone.mock.calls[1]![1]).toBe("Members");
  });
});

describe("a press that takes its own button away", () => {
  const Part = ({ name, children }: { name: string; children: ReactNode }) => <section {...useStay<HTMLElement>()} tabIndex={-1} aria-label={name}>{children}</section>;
  function Page() {
    // the line comes after the page it's in, as people do once they've been read
    const [gone, setGone] = useState<string[]>(["line"]), drop = (...x: string[]) => setGone((g) => [...g, ...x]), button = (name: string, ...x: string[]) => !gone.includes(name) && <button onClick={() => (x.length ? drop(...x) : undefined)}>{name}</button>;
    useEffect(() => setGone([]), []);
    return <><button>Elsewhere</button><Part name="page">{button("First of all", "First of all")}<button disabled>Can’t</button>
      {!gone.includes("line") && <Part name="line"><button disabled>Can’t yet</button>{button("Stop", "Stop")}{button("Carry on", "Carry on")}{button("Close", "line")}</Part>}</Part></>;
  }
  const on = () => document.activeElement!, press = (name: string) => user.click(screen.getByRole("button", { name })), after = () => act(async () => { await new Promise((r) => setTimeout(r, 120)); });
  beforeEach(() => { render(<Page />); });
  it("leaves the keyboard near it: on what can take it in that line, else on the line, else on the page around it", async () => {
    await press("Stop"); await after(); expect(on()).toHaveAccessibleName("Carry on");
    await press("Carry on"); await after(); expect(on()).toHaveAccessibleName("Close");
    await press("Close"); await after(); expect(on()).toHaveAccessibleName("First of all");
    await press("First of all"); await after(); expect(on()).toBe(screen.getByRole("region", { name: "page" }));
  });
  it("moves nobody who isn't there: they've gone on, they pressed nothing, or it was the mouse", async () => {
    act(() => screen.getByRole("button", { name: "Stop" }).focus()); act(() => screen.getByRole("button", { name: "Elsewhere" }).focus()); fireEvent.click(screen.getByRole("button", { name: "Stop" })); await after(); expect(on()).toHaveAccessibleName("Elsewhere");
    act(() => screen.getByRole("button", { name: "Carry on" }).focus()); act(() => (on() as HTMLElement).blur()); fireEvent.click(screen.getByRole("button", { name: "Carry on" })); await after(); expect(on()).toBe(document.body);
    const real = Element.prototype.matches; vi.spyOn(Element.prototype, "matches").mockImplementation(function (this: Element, what: string) { return what === ":focus-visible" ? false : real.call(this, what); });
    await press("Close"); await after(); expect(on()).toBe(document.body);
  });
});
