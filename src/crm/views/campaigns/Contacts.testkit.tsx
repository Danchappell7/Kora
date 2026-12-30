/* Tests only: Contacts, importing them and Audiences over the demo, at an address, as somebody. */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Brand } from "../../../../supabase/functions/_shared/campaigns/types";
import { campaignsState, type CampaignsState } from "../../data/demoCampaigns";
import { zip } from "../../lib/xlsx";
import { makeTestCrm, type TestCrm, type TestCrmOptions } from "../../data/testkit";
import { useCrmRoute } from "../../router";
import { user } from "../email/testUser";
import { Audiences } from "./Audiences";
import { Contacts } from "./Contacts";
import { imports } from "./importJob";
import { useSetup } from "./useSetup";

/** A desktop or a phone. (A plain function: the setup's own stand-in is a mock, and vi.restoreAllMocks() empties it.) */
export const screenIs = (what: "wide" | "phone"): void => { window.matchMedia = ((q: string) => ({ matches: what === "phone" && /max-width: 859px|pointer: coarse/.test(q), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as unknown as typeof window.matchMedia; };

function Here() {
  const r = useCrmRoute(), s = useSetup();
  if (r.page !== "campaigns") return <h1>Another page: {r.page}</h1>;
  if (!s.data) return <p>Reading</p>;
  const id = r.id && /^\d+$/.test(r.id) ? Number(r.id) : undefined;
  return r.tab === "audiences" ? <Audiences setup={s.data} reload={s.reload} openId={id} /> : r.tab === "contacts" ? <Contacts setup={s.data} reload={s.reload} openId={id} /> : <h1>Tab: {r.tab}</h1>;
}
export interface TestPeople { t: TestCrm; st: CampaignsState; /** the page goes, and comes again */ again(path?: string): void }
export function openPeople(path: string, opts: TestCrmOptions = {}, before?: (st: CampaignsState, t: TestCrm) => void): TestPeople {
  window.history.replaceState({}, "", `/crm/campaigns/${path}`);
  const t = makeTestCrm(opts), st = campaignsState(t.backend.space);
  before?.(st, t);
  const page = () => render(<Here />, { wrapper: t.Wrapper });
  let on = page();
  return { t, st, again: (p) => { on.unmount(); if (p) window.history.replaceState({}, "", `/crm/campaigns/${p}`); on = page(); } };
}
/** One brand and nobody, as somebody starting has it. */
export const oneBrand = (st: CampaignsState): void => { st.ids.brand = 1; st.brands.set(1, { id: 1, name: "Northwind Studio", domainId: null, fromName: "Northwind Studio", fromEmail: null, replyTo: null, addUtm: true, openTracking: true, noneSaidNoAt: null, noesIn: false, archivedAt: null, createdAt: "2026-12-01T09:00:00Z", logoUrl: null, theme: {}, company: "", companyNo: "", registeredOffice: "", postalAddress: "", privacyUrl: null } as unknown as Brand); };
export const clearImports = async (): Promise<void> => { for (const j of [...imports.all()]) { if (j.state !== "done" && j.state !== "back") await imports.takeBack(j.id).catch(() => {}); imports.forget(j.id); } };

/** What everybody in it said to a brand: "yes", "no" or null for each address. */
export const saidTo = (st: CampaignsState, brandId: number, emails: string[]): (string | null | undefined)[] => emails.map((e) => { const c = st.contacts.get(st.byEmail.get(e) ?? -1); const k = c?.consents.get(brandId); return !c ? undefined : c.state !== "ok" ? c.state : !k ? null : k.status === "subscribed" ? "yes" : "no"; });

export const choose = async (...files: [name: string, text: string | Uint8Array][]): Promise<void> => { fireEvent.change(await screen.findByLabelText("Files"), { target: { files: files.map(([name, text]) => new File([text as BlobPart], name)) } }); };
export const press = async (name: string | RegExp): Promise<void> => user.click(await screen.findByRole("button", { name }));
/** One of several: by its title. */
export const pick = async (title: string): Promise<void> => user.click((await screen.findByText(title, { selector: ".kcx-choice-title" })).closest("label")!.querySelector("input")!);
export const tick = async (words: string | RegExp): Promise<void> => user.click(screen.getByRole("checkbox", { name: words }));
/** From one of the CRM's own lists: "What “Status” is" → "Leave it out". */
export const select = async (label: string | RegExp, option: string): Promise<void> => { await user.click(screen.getByRole("button", { name: label })); await user.click(await screen.findByRole("option", { name: option })); };
/** From a menu. */
export const fromMenu = async (button: string, item: string | RegExp): Promise<void> => { await press(button); await user.click(await screen.findByRole("menuitem", { name: item })); };
export const step = (name: string | RegExp): Promise<HTMLElement> => screen.findByRole("heading", { name, level: 2 });
export const dialog = async (name?: string | RegExp) => within(await screen.findByRole("dialog", name === undefined ? {} : { name }));
export const wait = waitFor;

/** A workbook as Excel and as LibreOffice write one, with a sheet that's hidden before the one that isn't; and one line of it. */
export const hiding = (rows: string, hidden = 'state="hidden"'): Promise<Uint8Array> => zip([
  { name: "xl/workbook.xml", data: `<?xml version="1.0"?><workbook><sheets><sheet name="Old &amp; gone" sheetId="1" ${hidden} r:id="rId9"/><sheet name="Members" sheetId="2" r:id="rId4"/></sheets></workbook>` },
  { name: "xl/_rels/workbook.xml.rels", data: '<Relationships><Relationship Id="rId9" Type="x" Target="worksheets/sheet1.xml"/><Relationship Id="rId4" Type="x" Target="worksheets/sheet2.xml"/></Relationships>' },
  { name: "xl/worksheets/sheet1.xml", data: '<worksheet><sheetData><row r="1" hidden="1"><c r="A1" t="inlineStr"><is><t>gone@acme.example</t></is></c></row></sheetData></worksheet>' },
  { name: "xl/worksheets/sheet2.xml", data: `<worksheet><sheetData>${rows}</sheetData></worksheet>` },
]);
export const line = (n: number, text: string, more = ""): string => `<row r="${n}"${more}><c r="A${n}" t="inlineStr"><is><t>${text}</t></is></c></row>`;
