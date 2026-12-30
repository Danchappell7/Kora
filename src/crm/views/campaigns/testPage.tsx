/* Tests only: the pages of Campaigns over the demo, at an address, as somebody. */
import { act, render } from "@testing-library/react";
import { campaignsState, type CampaignsState, type DemoCampaign } from "../../data/demoCampaigns";
import { makeTestCrm, type TestCrm, type TestCrmOptions } from "../../data/testkit";
import { useCrmRoute } from "../../router";
import { OverlaysProvider } from "../../shell/overlays";
import { CampaignsPage } from "./CampaignsPage";

function Here() { const r = useCrmRoute(); return r.page === "campaigns" ? <CampaignsPage route={r} /> : <h1>Another page: {r.page}</h1>; }
export interface TestPage { t: TestCrm; st: CampaignsState; me: string; /** one of the sample's: 1, 2 and 4 are sent, 3 is a template, 5 stopped itself, 6 is scheduled, 7 is an empty draft, 8 is ready to go */ one(id: number): DemoCampaign; again(path?: string): void }
export function openPage(path: string, opts: TestCrmOptions = {}, before?: (st: CampaignsState, t: TestCrm) => void): TestPage {
  window.history.replaceState({}, "", `/crm${path}`);
  const t = makeTestCrm(opts), st = campaignsState(t.backend.space);
  before?.(st, t);
  const page = () => render(<OverlaysProvider idle={false}><Here /></OverlaysProvider>, { wrapper: t.Wrapper });
  let on = page();
  return { t, st, me: t.backend.space.me.id, one: (id) => st.campaigns.get(id)!, again: (p) => { on.unmount(); if (p) window.history.replaceState({}, "", `/crm${p}`); on = page(); } };
}
/** How many get campaign 8 as the sample has it. (The sample grows: no test counts on a number of its own.) */
export const everybody = async (): Promise<number> => (await makeTestCrm().backend.mktCheck(8)).count!.get;
/** Lets what's under way get done (real time). */
export const wait = (ms: number) => act(async () => { await new Promise((r) => { setTimeout(r, ms); }); });
