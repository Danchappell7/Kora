/* ============================================================
   KANBO CRM — Campaigns' settings: the brands. Each has a look, somebody
   it's from, what the law wants at the foot of every email, and its own
   list of people who agreed. The email beside the form is made by the
   code that makes the real ones.
   ============================================================ */
import { useMemo, useRef, useState } from "react";
import { contrast, inkOn as sentIn } from "../../../../supabase/functions/_shared/campaigns/render";
import { DEFAULT_THEME, type Brand, type CampaignSetup, type Content, type FontId, type SendingDomain, type Theme } from "../../../../supabase/functions/_shared/campaigns/types";
import { Button, Icon, Pill, Segmented, Sheet, Toggle } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import type { BrandPatch } from "../../data/campaigns";
import { useCrm } from "../../data/store";
import { useConfirm } from "../../kit";
import { go } from "../../router";
import { errorText, isEmail } from "../email/lib";
import { Block, Check, escapeTo, Field, Note } from "../settings/bits";
import { ColourField, inkOn, legible } from "./ColourField";
import { PictureField } from "./PictureField";
import { EmailPreview } from "./Preview";
import { brandNeeds, Failed, liveBrands, needWords, type PartProps } from "./Settings.bits";

const FONTS: [FontId, string][] = [["system", "The reader’s own"], ["arial", "Arial"], ["helvetica", "Helvetica"], ["verdana", "Verdana"], ["trebuchet", "Trebuchet"], ["georgia", "Georgia"], ["times", "Times"]];
const CORNERS = [{ value: "0", label: "Square" }, { value: "6", label: "Rounded" }, { value: "999", label: "Round" }];
/** Phones cut the name off after this much, and the sending service counts it like this. */
const NAME_BYTES = 45;
const NOBODY_READS = /^(no-?reply|do-?not-?reply|donotreply|noanswer)\b/i;
const bytes = (s: string) => new TextEncoder().encode(s).length;
/** A field, as this or another product writes one: nothing fills it in here. */
const FIELD = /\{\{|\}\}|\*\||\|\*|%%|\{%|\$\{/;

/** What a colour that can't be read becomes: the email is never sent like that (_shared/campaigns/render.ts), so it's said, and one press finds a shade that can. */
function faintInk({ ink, paper }: Theme): string | null { return contrast(ink, paper) >= 4.5 ? null : `Too faint to read there, so it’s sent in ${sentIn(paper, ink) === "#ffffff" ? "white" : "black"}.`; }
function faintAccent({ accent, paper }: Theme): string | null { const c = contrast(accent, paper); return c >= 4.5 ? null : c < 1.4 ? "Nobody would see that there, so it’s sent in the colour of the words." : "Too faint for links, so they’re in the colour of the words. Buttons keep it."; }

/* ------------------------------ the list ------------------------------ */
export function Brands({ setup, admin, onOpen }: PartProps & { onOpen(id: number | null): void }) {
  const live = liveBrands(setup), gone = setup.brands.filter((b) => b.archivedAt), [old, setOld] = useState(false);
  const row = (b: Brand) => {
    const needs = brandNeeds(b, setup.domains);
    return (
      <li key={b.id}>
        <button type="button" className="kcm-s-brand" onClick={() => onOpen(b.id)}>
          <Face brand={b} />
          <span className="kcm-s-brand-text">
            <strong>{b.name}</strong>
            <span>{b.archivedAt ? "Archived" : needs.length ? needWords(needs) : b.fromName && b.fromName !== b.name ? `${b.fromName} · ${b.fromEmail}` : b.fromEmail}</span>
          </span>
          {!b.archivedAt && (needs.includes("broken") ? <Pill tone="signal">Can’t send</Pill> : needs.length ? <Pill tone="warn">Not ready</Pill> : <Pill tone="ok" icon="check">Ready</Pill>)}
          <Icon name="chevronRight" size={14} sw={1.75} />
        </button>
      </li>
    );
  };
  return (
    <Block id="brands" title="Brands" body="A name people know you by. Each has its own look, and its own list of people who agreed to hear from it."
      action={admin && live.length > 0 && <Button size="sm" icon="plus" onClick={() => onOpen(null)}>Add a brand</Button>}>
      {live.length ? <ul className="kcx-plain kcm-s-rows">{live.map(row)}</ul>
        : <div className="kcm-s-empty"><p>There’s none yet. The first one is usually just your company’s name.</p>{admin && <Button icon="plus" onClick={() => onOpen(null)}>Add a brand</Button>}</div>}
      {gone.length > 0 && (old ? <ul className="kcx-plain kcm-s-rows">{gone.map(row)}</ul> : <Button size="sm" variant="ghost" onClick={() => setOld(true)}>{gone.length === 1 ? "Show one that’s archived" : `Show ${gone.length} that are archived`}</Button>)}
    </Block>
  );
}
/** Its logo, or its first letter on its own colour. */
function Face({ brand }: { brand: Pick<Brand, "name" | "logoUrl" | "theme"> }) {
  const { theme: t } = brand;
  return brand.logoUrl ? <span className="kcm-s-face" data-logo="" style={{ background: t.paper }}><img src={brand.logoUrl} alt="" /></span>
    : <span className="kcm-s-face" aria-hidden="true" style={{ background: t.accent, color: inkOn(t.accent, "#ffffff", t.ink) }}>{(brand.name.trim() || "?").charAt(0).toUpperCase()}</span>;
}

/* ------------------------------ one brand ------------------------------ */
interface Draft { name: string; logoUrl: string | null; theme: Theme; domainId: number | null; box: string; fromName: string; replyTo: string; company: string; companyNo: string; registeredOffice: string; postalAddress: string; privacyUrl: string; addUtm: boolean; openTracking: boolean; none: boolean }
type Bad = Partial<Record<"name" | "fromName" | "box" | "replyTo" | "privacyUrl", string>>;

function draftOf(b: Brand | null, setup: CampaignSetup, typed: string): Draft {
  if (b) {
    const only = setup.domains.length === 1 ? setup.domains[0]!.id : null;
    return { name: b.name, logoUrl: b.logoUrl, theme: b.theme, domainId: b.domainId ?? only, box: b.fromEmail?.split("@")[0] ?? typed, fromName: b.fromName, replyTo: b.replyTo ?? "", company: b.company, companyNo: b.companyNo, registeredOffice: b.registeredOffice, postalAddress: b.postalAddress, privacyUrl: b.privacyUrl ?? "", addUtm: b.addUtm, openTracking: b.openTracking, none: !!b.noneSaidNoAt };
  }
  // one company has one name and address, whatever its brands are called
  const kin = setup.oneCompany ? liveBrands(setup).find((x) => x.company) : undefined;
  return { name: "", logoUrl: null, theme: DEFAULT_THEME, domainId: setup.domains.length === 1 ? setup.domains[0]!.id : null, box: typed, fromName: "", replyTo: "", company: kin?.company ?? "", companyNo: kin?.companyNo ?? "", registeredOffice: kin?.registeredOffice ?? "", postalAddress: kin?.postalAddress ?? "", privacyUrl: kin?.privacyUrl ?? "", addUtm: true, openTracking: true, none: false };
}
/** "northwind.example/privacy" as an address that works, or null when it can't be one. */
export function webAddress(text: string): string | null {
  const t = text.trim();
  if (!t) return null;
  try { const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(t) ? t : `https://${t}`); return /^https?:$/.test(u.protocol) && u.hostname.includes(".") && !u.username ? u.href : null; } catch { return null; }
}
function valuesOf(d: Draft, domains: readonly SendingDomain[]): Omit<BrandPatch, "archived"> & { name: string } {
  const dom = domains.find((x) => x.id === d.domainId), box = d.box.trim().toLowerCase();
  return {
    name: d.name.trim(), logoUrl: d.logoUrl, theme: d.theme, domainId: dom?.id ?? null, fromName: d.fromName.trim(), fromEmail: dom && box ? `${box}@${dom.domain}` : null, replyTo: d.replyTo.trim() || null,
    company: d.company.trim(), companyNo: d.companyNo.trim(), registeredOffice: d.registeredOffice.trim(), postalAddress: d.postalAddress.trim(), privacyUrl: webAddress(d.privacyUrl), addUtm: d.addUtm, openTracking: d.openTracking, noneSaidNo: d.none,
  };
}
function wrongWith(d: Draft): Bad {
  const bad: Bad = {}, box = d.box.trim();
  if (!d.name.trim()) bad.name = "Give the brand a name.";
  if (bytes(d.fromName.trim() || d.name.trim()) > NAME_BYTES) bad[d.fromName.trim() ? "fromName" : "name"] = d.fromName.trim() ? "That’s too long: phones cut off everything after about 45 letters." : "That’s a long name for an inbox. Add a shorter one under “The name people see”.";
  if (FIELD.test(d.name)) bad.name = "Nothing fills in a field here. Write the name out."; else if (FIELD.test(d.fromName)) bad.fromName = "Nothing fills in a field here. Write the name out.";
  if (box && !/^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/i.test(box)) bad.box = box.includes("@") ? "Only the part before the @ goes here." : "Letters, numbers, dots and dashes only.";
  if (d.replyTo.trim() && !isEmail(d.replyTo.trim())) bad.replyTo = "That isn’t an email address.";
  if (d.privacyUrl.trim() && !webAddress(d.privacyUrl)) bad.privacyUrl = "That isn’t a web address. It looks like northwind.example/privacy.";
  return bad;
}
/** Only what's different from what this was opened with: somebody else may be changing the rest, or have changed it since. A new one says that nobody has ever unsubscribed only when that's ticked: each time it's said, or taken back, is written down. */
function changes(now: ReturnType<typeof valuesOf>, b: Brand | null): BrandPatch {
  if (!b) { const { noneSaidNo, ...rest } = now; return noneSaidNo ? now : rest; }
  const was: Record<string, unknown> = { ...b, noneSaidNo: !!b.noneSaidNoAt };
  return Object.fromEntries(Object.entries(now).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(was[k] ?? null))) as BrandPatch;
}

const SAMPLE: Content = {
  subject: "", preview: "", html: null,
  design: { v: 1, blocks: [
    { id: "s1", type: "logo" }, { id: "s2", type: "heading", text: "This is a heading", size: "l" },
    { id: "s3", type: "text", html: "<p>And these are the words under it, with <a href=\"https://northwind.example\">a link</a> among them.</p>" }, { id: "s4", type: "button", label: "And a button", url: "https://northwind.example" },
  ] },
};

export function BrandSheet({ brand, setup, admin, typed, onClose, onSaved, onAddDomain }: {
  /** null: a new one */ brand: Brand | null; setup: CampaignSetup; admin: boolean; /** what stood before the @ when the domain was added */ typed: string;
  onClose(): void; onSaved(): void; /** saved, and off to add a domain */ onAddDomain(): void;
}) {
  const crm = useCrm(), toast = useToast(), confirm = useConfirm();
  const [was] = useState(brand), [first] = useState(() => draftOf(brand, setup, typed)), [d, setD] = useState(first), [bad, setBad] = useState<Bad>({}), [failed, setFailed] = useState<string | null>(null), [busy, setBusy] = useState<"save" | "domain" | "archive" | null>(null);
  const nameField = useRef<HTMLInputElement>(null), form = useRef<HTMLFormElement>(null);
  const put = (p: Partial<Draft>) => { setD((x) => ({ ...x, ...p })); setFailed(null); setBad((b) => { const left = { ...b }; for (const k of Object.keys(p)) delete left[k as keyof Bad]; return left; }); };
  const look = (p: Partial<Theme>) => put({ theme: { ...d.theme, ...p } });
  const now = valuesOf(d, setup.domains), patch = changes(now, was), dom = setup.domains.find((x) => x.id === d.domainId);
  // touched: something would be lost. (A new domain filled in for them is worth saving, but nothing to ask about.)
  const touched = JSON.stringify(d) !== JSON.stringify(first), worth = !brand || Object.keys(patch).length > 0;
  const shown = useMemo<Brand>(() => {
    const { noneSaidNo: _n, ...v } = valuesOf(d, setup.domains);
    return { id: brand?.id ?? 0, noneSaidNoAt: null, noesIn: true, archivedAt: null, createdAt: brand?.createdAt ?? "2026-01-01T00:00:00Z", ...v, name: v.name || "Your brand" } as Brand;
  }, [d, setup.domains, brand]);

  const save = async (then: "save" | "domain" = "save") => {
    if (busy) return;
    const wrong = wrongWith(d);
    if (Object.keys(wrong).length) {
      setBad(wrong);
      window.setTimeout(() => form.current?.querySelector<HTMLElement>("[aria-invalid]")?.focus(), 0);
      return;
    }
    setBusy(then); setFailed(null);
    try {
      if (worth) await crm.backend.mktSaveBrand(brand?.id ?? null, patch);
      toast.success(brand ? "Brand saved." : `${now.name} added.`);
      onSaved();
      if (then === "domain") onAddDomain(); else onClose();
    } catch (e) { setFailed(errorText(e, "It wasn’t saved. Try again.")); setBusy(null); }
  };
  const close = async () => {
    if (busy) return;
    if (admin && touched && !(await confirm({ title: "Close without saving?", body: "What you’ve changed here is lost.", action: "Close without saving", cancel: "Go on", danger: true }))) return;
    onClose();
  };
  const archive = async (to: boolean) => {
    if (!brand || busy) return;
    if (to && !(await confirm({ title: `Archive ${brand.name}?`, body: "It can’t be chosen for a new campaign any more. What it has sent stays, and so do the people who’ve agreed to it and unsubscribed from it. You can bring it back.", action: "Archive it" }))) return;
    setBusy("archive"); setFailed(null);
    try { await crm.backend.mktSaveBrand(brand.id, { archived: to }); toast.success(to ? `${brand.name} archived.` : `${brand.name} is back.`); onSaved(); onClose(); } catch (e) { setFailed(errorText(e, "That wasn’t saved. Try again.")); setBusy(null); }
  };
  const t = d.theme, faint = (says: string | null, fix: () => void) => says && (
    <p className="kcm-s-faint"><Icon name="alert" size={12} sw={2} /><span>{says}{admin && <> <button type="button" className="kcx-link" onClick={fix}>Make it readable</button></>}</span></p>
  );
  const title = brand ? brand.name : "New brand";
  return (
    <Sheet open onClose={() => void close()} label={title} title={title} width={1040} initialFocus={brand ? undefined : nameField}
      footer={admin ? (<>
        {brand && <span className="kcx-foot-left"><Button variant="ghost" loading={busy === "archive"} disabled={!!busy && busy !== "archive"} onClick={() => void archive(!brand.archivedAt)}>{brand.archivedAt ? "Bring it back" : "Archive"}</Button></span>}
        <Button onClick={() => void close()} disabled={!!busy}>Cancel</Button>
        <Button variant="primary" loading={busy === "save"} disabled={(!!busy && busy !== "save") || !worth} onClick={() => void save()}>{brand ? "Save" : "Add it"}</Button>
      </>) : <Button onClick={onClose}>Close</Button>}>
      <form ref={form} className="kcm-s-sheet" onSubmit={(e) => { e.preventDefault(); void save(); }} onKeyDown={escapeTo(() => void close())}>
        {!admin && <Note>Only an owner or admin can change a brand.</Note>}
        {failed && <Failed>{failed}</Failed>}
        <fieldset disabled={!admin} className="kcm-s-part">
          <legend>What people see</legend>
          <Field label="Name" error={bad.name} hint="At the foot of every email, and on the page where somebody unsubscribes.">{(p) => <input {...p} ref={nameField} className="kfield" maxLength={100} value={d.name} placeholder="Northwind Studio" onChange={(e) => put({ name: e.target.value })} />}</Field>
          <div className="kcx-field"><span className="kcx-label">Logo</span>
            <PictureField label="The logo" url={d.logoUrl} onPicture={(p) => put({ logoUrl: p?.url ?? null })} wide={640} paper={t.paper} disabled={!admin} hint="PNG or JPG. One with see-through edges looks right on any colour. Without one, the name is written instead." />
          </div>
          <div className="kcm-s-colours">
            <ColourField label="Buttons and links" value={t.accent} kind="behind" disabled={!admin} onChange={(h) => look({ accent: h ?? DEFAULT_THEME.accent })} note={faint(faintAccent(t), () => look({ accent: legible(t.accent, t.paper) }))} />
            <ColourField label="Words" value={t.ink} disabled={!admin} onChange={(h) => look({ ink: h ?? DEFAULT_THEME.ink })} note={faint(faintInk(t), () => look({ ink: legible(t.ink, t.paper) }))} />
            <ColourField label="The email itself" value={t.paper} kind="behind" disabled={!admin} onChange={(h) => look({ paper: h ?? DEFAULT_THEME.paper })} />
            <ColourField label="Behind the email" value={t.back} kind="behind" disabled={!admin} onChange={(h) => look({ back: h ?? DEFAULT_THEME.back })} />
          </div>
          <div className="kcx-row">
            <Field label="Font for headings">{(p) => <Fonts {...p} value={t.headingFont} onChange={(headingFont) => look({ headingFont })} />}</Field>
            <Field label="Font for the rest">{(p) => <Fonts {...p} value={t.font} onChange={(font) => look({ font })} />}</Field>
          </div>
          <div className="kcx-field"><span className="kcx-label">A button’s corners</span><Segmented ariaLabel="A button’s corners" options={CORNERS} value={t.corner >= 40 ? "999" : t.corner <= 1 ? "0" : "6"} onChange={(v) => { if (admin) look({ corner: Number(v) }); }} /></div>
        </fieldset>

        <aside className="kcm-s-see" aria-label="How it looks">
          <p className="kcx-label">How it looks</p>
          <EmailPreview content={SAMPLE} brand={shown} fields={setup.fields} device="phone" title={`${shown.name}: how it looks`} />
        </aside>

        <fieldset disabled={!admin} className="kcm-s-part">
          <legend>Who it’s from</legend>
          <Field label="The name people see" optional error={bad.fromName} hint="In their inbox, before the subject. Empty, it’s the brand’s name.">{(p) => <input {...p} className="kfield" maxLength={100} value={d.fromName} placeholder={d.name.trim() || "Northwind Studio"} onChange={(e) => put({ fromName: e.target.value })} />}</Field>
          {setup.domains.length ? (
            <Field label="The address" error={bad.box} hint={NOBODY_READS.test(d.box) ? <span className="kcm-s-warn">People do write back, often to say they want no more. When nobody reads it, they report you as spam instead.</span> : dom && dom.state !== "ready" ? `${dom.domain} is still waiting for its records, so nothing can be sent from it yet.` : "Use one that somebody reads: people do write back."}>
              {(p) => (
                <span className="kcm-s-from">
                  <input {...p} className="kfield" autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={64} value={d.box} placeholder="hello" onChange={(e) => { const [box, host] = e.target.value.split("@"), known = host ? setup.domains.find((x) => x.domain === host.trim().toLowerCase()) : undefined; put(known ? { box: box!, domainId: known.id } : { box: e.target.value }); }} />
                  <span>@</span>
                  {setup.domains.length === 1 && d.domainId === setup.domains[0]!.id ? <b>{setup.domains[0]!.domain}</b> : (
                    <select className="kfield" aria-label="Its domain" value={d.domainId ?? ""} onChange={(e) => put({ domainId: Number(e.target.value) || null })}>
                      <option value="">Choose its domain</option>{setup.domains.map((x) => <option key={x.id} value={x.id}>{x.domain}</option>)}
                    </select>
                  )}
                </span>
              )}
            </Field>
          ) : (
            <div className="kcx-field"><span className="kcx-label">The address</span>
              <p className="kcx-body">It’s sent from a domain of your own, which has to be set up first.</p>
              {admin && <Button size="sm" loading={busy === "domain"} disabled={!!busy && busy !== "domain"} onClick={() => void save("domain")}>Save this and add a domain</Button>}
            </div>
          )}
          <Field label="Replies go to" optional error={bad.replyTo} hint={NOBODY_READS.test(d.replyTo) ? <span className="kcm-s-warn">Somebody should be able to read what people write back.</span> : d.box.trim() && dom ? `Empty, they go to ${d.box.trim().toLowerCase()}@${dom.domain}, so there has to be a mailbox there that somebody reads.` : "Empty, they go to the address above."}>{(p) => <input {...p} className="kfield" type="text" inputMode="email" autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={254} value={d.replyTo} placeholder="hello@northwind.example" onChange={(e) => put({ replyTo: e.target.value })} />}</Field>
        </fieldset>

        <fieldset disabled={!admin} className="kcm-s-part">
          <legend>What the law wants in every email</legend>
          <p className="kcx-body">Who’s writing, and where they are. It’s small, and at the very end.</p>
          <Field label="Your company’s name" hint="As it’s registered, if it is.">{(p) => <input {...p} className="kfield" maxLength={200} value={d.company} placeholder="Northwind Studio Ltd" onChange={(e) => put({ company: e.target.value })} />}</Field>
          <Field label="Postal address" hint="One where a letter reaches you.">{(p) => <textarea {...p} className="kfield" rows={2} maxLength={300} value={d.postalAddress} placeholder="1 Example Street, Leeds, LS1 1AA" onChange={(e) => put({ postalAddress: e.target.value })} />}</Field>
          <div className="kcx-row">
            <Field label="Company number" optional hint="A limited company has to show it.">{(p) => <input {...p} className="kfield" maxLength={40} value={d.companyNo} placeholder="01234567" onChange={(e) => put({ companyNo: e.target.value })} />}</Field>
            <Field label="Registered office" optional hint="If it isn’t the address above.">{(p) => <input {...p} className="kfield" maxLength={300} value={d.registeredOffice} onChange={(e) => put({ registeredOffice: e.target.value })} />}</Field>
          </div>
          <Field label="Privacy page" optional error={bad.privacyUrl} hint="Where you say what you do with people’s details.">{(p) => <input {...p} className="kfield" type="text" inputMode="url" autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={500} value={d.privacyUrl} placeholder="northwind.example/privacy" onChange={(e) => put({ privacyUrl: e.target.value })} />}</Field>
        </fieldset>

        <fieldset disabled={!admin} className="kcm-s-part">
          <legend>People who’ve unsubscribed</legend>
          {brand?.noesIn && !brand.noneSaidNoAt ? <p className="kcx-body">They’re in, so none of them is ever sent anything for {brand.name}.</p> : (
            <>
              <p className="kcx-body">Nothing can be sent until everybody who unsubscribed somewhere else is in here too, or you’ve said that nobody ever has.</p>
              <Check checked={d.none} disabled={!admin} onChange={(none) => put({ none })}>Nobody has ever unsubscribed from it: it has never sent a newsletter.</Check>
              {brand && !d.none && <Button size="sm" onClick={() => { void (async () => { if (!touched || await confirm({ title: "Leave without saving?", body: "What you’ve changed here is lost.", action: "Leave without saving", cancel: "Go on", danger: true })) go({ page: "campaigns", tab: "contacts", id: "import" }); })(); }}>Import them</Button>}
            </>
          )}
        </fieldset>

        <fieldset disabled={!admin} className="kcm-s-part">
          <legend>What’s counted</legend>
          <Toggle checked={d.openTracking} disabled={!admin} label="Who opens it" description="With a picture nobody sees. It’s only ever an estimate, and your privacy page should mention it." onChange={(openTracking) => put({ openTracking })} />
          <Toggle checked={d.addUtm} disabled={!admin} label="Tell your website where people came from" description="Adds utm_source, utm_medium and utm_campaign to every link, for the tool that counts your visitors." onChange={(addUtm) => put({ addUtm })} />
        </fieldset>
      </form>
    </Sheet>
  );
}
function Fonts({ value, onChange, ...p }: { id: string; value: FontId; onChange(v: FontId): void }) {
  return <select {...p} className="kfield" value={value} onChange={(e) => onChange(e.target.value as FontId)}>{FONTS.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select>;
}
