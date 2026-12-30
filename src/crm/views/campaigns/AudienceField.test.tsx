/* Who a campaign goes to, as the editor asks it: what's chosen, and a number that's never out of date without saying so. */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AudiencePick, CountAnswer } from "../../../../supabase/functions/_shared/campaigns/types";
import { CrmError } from "../../data/backend";
import { campaignsState } from "../../data/demoCampaigns";
import { makeTestCrm } from "../../data/testkit";
import { user } from "../email/testUser";
import { AudienceField } from "./AudienceField";
import { dialog, screenIs } from "./Contacts.testkit";
import { useSetup } from "./useSetup";

beforeEach(() => { localStorage.clear(); screenIs("wide"); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const NOBODY: AudiencePick = { include: [], exclude: [] }, EVERYONE: AudiencePick = { include: [{ everyone: true }], exclude: [] };
interface Now { value: AudiencePick; most: number | null; counts: (CountAnswer | null)[]; brand(id: number | null): void; put(v: AudiencePick): void; limit(n: number | null): void }
/** The field with whoever holds it, over the demo. `answers`: what each count gets, held until the test lets it go. */
async function field(start: AudiencePick, x: { brandId?: number | null; most?: number | null; readOnly?: boolean } = {}) {
  const t = makeTestCrm(), st = campaignsState(t.backend.space), now = { value: start, most: x.most ?? null, counts: [] } as unknown as Now;
  function Host() {
    const s = useSetup(), [value, setValue] = useState(start), [most, setMost] = useState(x.most ?? null), [brandId, setBrand] = useState(x.brandId === undefined ? 1 : x.brandId);
    now.value = value; now.most = most; now.brand = setBrand; now.put = setValue; now.limit = setMost;
    return s.data ? <><AudienceField value={value} onChange={setValue} most={most} onMost={setMost} brandId={brandId} setup={s.data} readOnly={x.readOnly} onCount={(c) => now.counts.push(c)} /><button type="button" onClick={s.reload}>read again</button></> : null;
  }
  render(<Host />, { wrapper: t.Wrapper }); await screen.findByRole("group", { name: "Who it goes to" });
  return { t, st, now };
}
const box = () => document.querySelector<HTMLElement>(".kcm-p-count")!, says = () => box().textContent, ready = () => waitFor(() => expect(box()).not.toHaveAttribute("aria-busy"));
const answer = (get: number, out: CountAnswer["out"] = {}): CountAnswer => ({ get, out, leftThisMonth: 1000, leftToday: 1000 });
const add = async (button: string, option: string | RegExp) => { await user.click(screen.getByRole("button", { name: button })); await user.click(await screen.findByRole("option", { name: option })); };
const wait = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

describe("the number", () => {
  it("is the one the sending goes by, with who's left out and why, and it's spoken", async () => {
    const { t } = await field(EVERYONE); await ready(); const real = await t.backend.mktCount(1, EVERYONE);
    expect(says()).toContain(`${real.get} people will get it`); expect(box()).toHaveAttribute("role", "status"); expect(box()).toHaveAttribute("aria-atomic", "true");
    expect([...box().querySelectorAll("li")].length).toBe(Object.values(real.out).filter(Boolean).length); expect(says()).toMatch(/Left out:/);
  });
  it("greys the old one while a new one is worked out, and an answer that comes too late is dropped", async () => {
    const { t, now } = await field(EVERYONE); await ready(); const first = says(); let go: ((c: CountAnswer) => void)[] = []; vi.spyOn(t.backend, "mktCount").mockImplementation(() => new Promise((r) => { go.push(r); }));
    act(() => now.put({ include: [{ audience: 1 }], exclude: [] })); expect(box()).toHaveAttribute("aria-busy", "true"); expect(box()).toHaveAttribute("data-old"); expect(says()).toBe(first); expect(now.counts[now.counts.length - 1]).toBeNull();        // nobody may press Send on it
    await waitFor(() => expect(go).toHaveLength(1)); act(() => now.put({ include: [{ audience: 2 }], exclude: [] })); await waitFor(() => expect(go).toHaveLength(2));
    await act(async () => { go[1]!(answer(22)); }); expect(says()).toContain("22 people will get it"); await act(async () => { go[0]!(answer(11)); }); expect(says()).toContain("22 people will get it"); expect(now.counts[now.counts.length - 1]).toEqual(answer(22)); go = [];
  });
  it("isn't asked for on every keystroke, only once somebody has stopped", async () => {
    const { t, now } = await field(EVERYONE); await ready(); const ask = vi.spyOn(t.backend, "mktCount");
    for (const id of [1, 2, 3, 1, 2]) { act(() => now.put({ include: [{ audience: id }], exclude: [] })); await wait(20); }
    await ready(); expect(ask.mock.calls).toEqual([[1, { include: [{ audience: 2 }], exclude: [] }]]);
  });
  it("is said again even when it's the same number", async () => { const { t, now } = await field(EVERYONE); await ready(); vi.spyOn(t.backend, "mktCount").mockResolvedValue(answer(5)); act(() => now.put({ include: [{ audience: 1 }], exclude: [] })); await waitFor(() => expect(says()).toContain("5 people will get it")); const was = box().firstChild; act(() => now.put({ include: [{ audience: 2 }], exclude: [] })); await waitFor(() => expect(box().firstChild).not.toBe(was)); expect(says()).toContain("5 people will get it"); });
  it("is worked out again when somebody comes in while this is open", async () => {
    const { t, st, now } = await field(EVERYONE); await ready(); const before = (await t.backend.mktCount(1, EVERYONE)).get, c = [...st.contacts.values()].find((x) => x.consents.get(1)?.status === "subscribed" && x.state === "ok" && !x.movedTo)!, id = Math.max(...st.contacts.keys()) + 1;
    st.contacts.set(id, { ...c, id, email: "new@acme.example", consents: new Map(c.consents) }); st.byEmail.set("new@acme.example", id); await user.click(screen.getByRole("button", { name: "read again" }));
    await waitFor(() => expect(says()).toContain(`${before + 1} people will get it`)); expect(now.counts[now.counts.length - 1]).toMatchObject({ get: before + 1 });
  });
  it("isn't asked for while a rule is about something that's gone: that's said instead", async () => {
    const { t, now } = await field({ include: [{ rules: { join: "and", items: [{ field: "shoe_size", op: "is", value: "9" }] } }], exclude: [] }), ask = vi.spyOn(t.backend, "mktCount"); await wait(400);
    expect(says()).toMatch(/isn’t here any more/); expect(says()).not.toContain("We couldn’t count them"); expect(ask).not.toHaveBeenCalled(); expect(now.counts.every((c) => c === null)).toBe(true);
  });
  it("that couldn't be worked out says so, isn't passed off as one, and can be tried again", async () => {
    const { t, now } = await field(EVERYONE); await ready(); t.backend.failNext("mktCount", new CrmError("UNKNOWN", "That took too long. Try again in a moment.")); act(() => now.put({ include: [{ audience: 1 }], exclude: [] }));
    await waitFor(() => expect(says()).toContain("We couldn’t count them. That took too long. Try again in a moment.")); expect(says()).not.toMatch(/will get it/); expect(now.counts[now.counts.length - 1]).toBeNull(); await user.click(within(box()).getByRole("button", { name: "Try again" })); await waitFor(() => expect(says()).toMatch(/people will get it/));
  });
  it("is nobody's until somebody's chosen, and a brand", async () => { const { t, now } = await field(NOBODY, { brandId: null }); const ask = vi.spyOn(t.backend, "mktCount"); expect(says()).toBe("Nobody yet. Choose who it’s for."); act(() => now.put(EVERYONE)); expect(says()).toBe("Choose the brand it’s from to see how many will get it."); await wait(400); expect(ask).not.toHaveBeenCalled(); act(() => now.brand(2)); await waitFor(() => expect(says()).toMatch(/will get it/)); expect(ask).toHaveBeenCalledWith(2, EVERYONE); });
});

describe("who it goes to", () => {
  it("everybody takes the place of somebody, and the other way round", async () => {
    const { now } = await field(NOBODY); await add("Choose people", /^Members/); expect(now.value.include).toEqual([{ audience: 1 }]); await user.click(screen.getByRole("option", { name: /^Open weekend guests/ })); expect(now.value.include).toEqual([{ audience: 1 }, { audience: 3 }]);
    await user.click(screen.getByRole("option", { name: /^Everyone/ })); expect(now.value.include).toEqual([{ everyone: true }]); await add("Add more", /^Members/); expect(now.value.include).toEqual([{ audience: 1 }]);
  });
  it("somebody can be left out, but not the same people who are sent to", async () => {
    const { now } = await field({ include: [{ audience: 1 }], exclude: [] }); await user.click(screen.getByRole("button", { name: "Leave somebody out" })); expect(await screen.findByRole("option", { name: /^Members/ })).toHaveAttribute("aria-disabled", "true"); expect(screen.queryByRole("option", { name: /^Everyone/ })).toBeNull();
    await user.click(screen.getByRole("option", { name: /^Members/ })); expect(now.value.exclude).toEqual([]); await user.click(screen.getByRole("option", { name: /^Open weekend guests/ })); expect(now.value.exclude).toEqual([{ audience: 3 }]); expect(screen.getByRole("list", { name: "Leave out" })).toHaveTextContent("Open weekend guests");
  });
  it("one can be taken out with the keyboard, and the focus isn't lost", async () => {
    const { now } = await field({ include: [{ audience: 1 }, { audience: 3 }], exclude: [] }); await user.click(screen.getByRole("button", { name: "Take out Members" })); expect(now.value.include).toEqual([{ audience: 3 }]); await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Take out Open weekend guests" })));
    await user.click(screen.getByRole("button", { name: "Take out Open weekend guests" })); await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Choose people" })));
  });
  it("one that has been deleted since is shown, and nothing is counted until it's out", async () => {
    const { t, now } = await field({ include: [{ audience: 1 }, { audience: 99 }], exclude: [] }); const ask = vi.spyOn(t.backend, "mktCount"); expect(says()).toBe("An audience you chose isn’t here any more. Take it out to see how many will get it."); await wait(400); expect(ask).not.toHaveBeenCalled(); expect(now.counts.every((c) => c === null)).toBe(true);
    await user.click(screen.getByRole("button", { name: "Take out An audience that isn’t here any more" })); await waitFor(() => expect(says()).toMatch(/will get it/));
  });
  it("rules can be made for one campaign, or kept as an audience; and changed where they are", async () => {
    const { now, st } = await field(EVERYONE); const make = async (name?: string) => { await add("Add more", "People who match rules…"); const d = await dialog("Send to people who match"); await user.click(d.getByRole("button", { name: "Add a rule" })); await user.click(await screen.findByRole("option", { name: "Member" })); if (name) { await user.click(d.getByRole("checkbox", { name: "Keep it as an audience, to use again" })); await user.type(d.getByRole("textbox", { name: "Name" }), name); } await user.click(d.getByRole("button", { name: "Use these rules" })); await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull()); };
    await make(); expect(now.value.include).toEqual([{ rules: { join: "and", items: [{ field: "member", op: "is", value: "true" }] } }]);
    await user.click(screen.getByRole("button", { name: "Member is yes. Change the rules" })); const d = await dialog("Send to people who match"); await user.click(d.getByRole("button", { name: "Member is: yes" })); await user.click(await screen.findByRole("option", { name: "no" })); await user.click(d.getByRole("button", { name: "Save the rules" })); await waitFor(() => expect(now.value.include).toEqual([{ rules: { join: "and", items: [{ field: "member", op: "is", value: "false" }] } }]));
    await make("People who joined"); const id = Math.max(...st.audiences.keys()); expect([st.audiences.get(id)!.name, now.value.include[1]]).toEqual(["People who joined", { audience: id }]); expect(screen.getByRole("list", { name: "Send to" })).toHaveTextContent("People who joined"); expect(says()).not.toMatch(/isn’t here any more/);
  });
  it("can only be read where it can't be changed", async () => { await field({ include: [{ audience: 1 }], exclude: [] }, { readOnly: true, most: 50 }); expect(screen.getByRole("group", { name: "Who it goes to" })).toHaveTextContent(/Send toMembersAt most50 people/); expect(within(screen.getByRole("group", { name: "Who it goes to" })).queryAllByRole("button")).toEqual([]); expect(screen.queryByText("Leave out")).toBeNull(); });
});

describe("at most", () => {
  const type = (v: string) => fireEvent.change(screen.getByRole("textbox", { name: "At most" }), { target: { value: v } });
  it("takes a whole number however it's written, and refuses what isn't one", async () => {
    const { now } = await field(EVERYONE); await ready();
    for (const [v, n] of [["500", 500], ["5,000", 5000], ["12 500", 12500], ["1.000.000", 1_000_000], ["", null]] as const) { type(v); expect([v, now.most]).toEqual([v, n]); }
    type("40"); for (const v of ["0", "-3", "5.5", "1.5", "lots", "1e3", "12345678901"]) { type(v); expect([v, now.most, screen.getByRole("textbox", { name: "At most" }).getAttribute("aria-invalid")]).toEqual([v, 40, "true"]); } expect(screen.getByText("Give a whole number, or leave it empty for no limit.")).toBeInTheDocument();
    type("2500"); fireEvent.blur(screen.getByRole("textbox", { name: "At most" })); expect(screen.getByRole("textbox", { name: "At most" })).toHaveValue("2,500");
  });
  it("shows a limit that's been changed somewhere else, and not what was half typed here", async () => {
    const { now } = await field(EVERYONE, { most: 40 }); await ready(); type("lots"); act(() => now.limit(75)); const at = screen.getByRole("textbox", { name: "At most" }); expect([at.getAttribute("aria-invalid"), (at as HTMLInputElement).value]).toEqual([null, "75"]);
    fireEvent.blur(at); expect(now.most).toBe(75); act(() => now.limit(null)); expect(at).toHaveValue("");
  });
  it("is what will go when there are more, and changes nothing when there aren't; and nothing is counted again for it", async () => {
    const { t } = await field(EVERYONE); await ready(); const all = (await t.backend.mktCount(1, EVERYONE)).get, ask = vi.spyOn(t.backend, "mktCount"); type("50"); expect(says()).toContain("50 people will get it"); expect(says()).toContain(`Out of ${all} people who could. The ones who opened or clicked most lately come first.`); type("99999"); expect(says()).toContain(`${all} people will get it`); expect(says()).not.toContain("Out of"); await wait(400); expect(ask).not.toHaveBeenCalled();
  });
});
