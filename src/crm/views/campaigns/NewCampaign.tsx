/* ============================================================
   KANBO CRM — Campaigns: what a new one starts from. One press makes a
   draft and opens it: an email that's nearly done, a template of your
   own, an earlier campaign, an empty page, a design from Canva, or HTML
   from elsewhere.
   ============================================================ */
import { useRef, useState, type ReactNode } from "react";
import type { Brand, CampaignPatch, CampaignRow, CampaignSetup, Content } from "../../../../supabase/functions/_shared/campaigns/types";
import { useToast } from "../../../components/Toast";
import { prefetch } from "../../../lib/lazyLoad";
import { useCrm, useSide } from "../../data/store";
import { Choice, Menu, PickList, Pop, RelTime } from "../../kit";
import { go } from "../../router";
import { errorText } from "../email/lib";
import { Button, IconButton, Sheet } from "../email/ui";
import { pictureBlock } from "./blocks";
import { ASK_MS, brandOf, contentOf, everyCampaign, firstBrand, liveBrands, newName, within } from "./campaignModel";
import { EmailThumb } from "./Preview";
import { STARTERS } from "./starters";
import { useCampaignActions } from "./useCampaignActions";
import { ChooseFromCanva, pickerChunk } from "./ChooseFromCanva";
import { useAgain, useTemplates } from "./useSetup";

const FEW = 8;
export function NewCampaign({ setup, onClose }: { setup: CampaignSetup; onClose(): void }): JSX.Element {
  const crm = useCrm(), { backend } = crm, { tz } = crm.evalCtx(), toast = useToast(), act = useCampaignActions();
  const brands = liveBrands(setup), [brandId, setBrandId] = useState<number | null>(() => firstBrand(setup)?.id ?? null), brand = brandOf(setup, brandId);
  const [busy, setBusy] = useState<string | null>(null), [all, setAll] = useState(false), [canva, setCanva] = useState(false);
  const own = useTemplates(), mine = own.data ?? [];
  // (who it's for is left empty: that's for a person to choose, every time)
  const draft = async (name: string, content: Partial<Pick<CampaignPatch, "subject" | "preview" | "design" | "html">>, off?: AbortSignal) => {
    const { id } = await within(ASK_MS, backend.mktSaveCampaign(null, { kind: "once", name: newName(name, tz), brandId, ...content }, null));
    // (they stopped it while this was on its way: nobody wants it, or to be taken to it)
    if (off?.aborted) return void backend.mktDeleteCampaign(id).catch(() => { /* a draft too many in the list, then */ });
    go({ page: "campaigns", id: String(id) }, { replace: true });
  };
  const make = async (what: string, ...as: Parameters<typeof draft>) => {
    if (busy) return;
    setBusy(what);
    try { await draft(...as); }
    catch (e) { toast.error(errorText(e, "That draft wasn’t made. Try again.")); setBusy(null); }
  };
  const begin = async (t: CampaignRow) => { if (busy) return; setBusy(`t${t.id}`); if (!(await act.start(t, brandId))) setBusy(null); };
  return (
    <Sheet open onClose={onClose} label="New campaign" title="New campaign" width={880}>
      <div className="kcm-new">
        <div className="kcm-new-ways">
          <Button icon="plus" loading={busy === "nothing"} disabled={!!busy} onClick={() => void make("nothing", "Campaign", { design: null, html: null })}>Start from scratch</Button>
          <Button disabled={!!busy} aria-haspopup="dialog" onPointerEnter={() => prefetch(pickerChunk)} onFocus={() => prefetch(pickerChunk)} onClick={() => setCanva(true)}>Choose from Canva</Button>
          <Button loading={busy === "html"} disabled={!!busy} onClick={() => void make("html", "Campaign", { design: null, html: "" })}>Paste HTML</Button>
          <Earlier disabled={!!busy} onPick={(c) => { setBusy("copy"); void act.copy(c).then((id) => { if (!id) setBusy(null); }); }} />
          {brands.length > 1 && <span className="kcm-new-brand"><span className="kcm-quiet">From</span><Choice label="Brand" value={String(brandId)} onChange={(v) => setBrandId(Number(v))} options={brands.map((b) => ({ id: String(b.id), label: b.name }))} /></span>}
        </div>
        {mine.length > 0 && (
          <section><h3>Your templates</h3>
            <div className="kcm-cards">{(all ? mine : mine.slice(0, FEW)).map((t) => <Own key={t.id} t={t} setup={setup} brand={brandOf(setup, t.brandId) ?? brand} busy={busy === `t${t.id}`} off={!!busy} onPick={() => void begin(t)} onGone={own.reload} act={act} />)}</div>
            {mine.length > FEW && !all && <Button size="sm" variant="ghost" onClick={() => setAll(true)}>Show all {mine.length}</Button>}
          </section>
        )}
        {own.state === "error" && !own.data && <p className="kcm-hint">Your own templates didn’t load. <button type="button" className="kcm-link" onClick={own.reload}>Try again</button></p>}
        <section><h3>{mine.length ? "Or start from one of these" : "Start from one of these"}</h3>
          <div className="kcm-cards">{STARTERS.map((s) => <Starting key={s.id} name={s.name} about={s.about} content={() => s.content(brand)} mark={`${s.id}.${brandId}`} brand={brand} setup={setup} busy={busy === s.id} off={!!busy} onPick={(c) => void make(s.id, s.name, c)} />)}</div>
        </section>
      </div>
      {canva && <ChooseFromCanva onClose={() => setCanva(false)} onBrought={(b, off) => draft(b.name.slice(0, 180).replace(/\p{Cs}/gu, "") /* (ours may be 200 letters, with the day, and no half of an emoji) */, b.kind === "email" ? { design: null, html: b.html } : { design: { v: 1, blocks: b.pictures.map((p) => pictureBlock(p)) }, html: null }, off)} />}
    </Sheet>
  );
}

function Card({ name, about, look, busy, off, onPick, more }: { name: string; about: ReactNode; look: ReactNode; busy: boolean; off: boolean; onPick(): void; more?: ReactNode }) {
  return (
    <div className="kcm-card" data-busy={busy || undefined}>
      <button type="button" disabled={off} aria-busy={busy || undefined} onClick={onPick}><span className="kcm-card-look">{look}</span><b>{name}</b><span>{busy ? "Making your draft…" : about}</span></button>
      {more}
    </div>
  );
}
function Starting({ name, about, content, mark, brand, setup, busy, off, onPick }: { name: string; about: string; content(): Content; /** what it depends on */ mark: string; brand: Brand | null; setup: CampaignSetup; busy: boolean; off: boolean; onPick(c: Content): void }) {
  const kept = useRef<{ mark: string; c: Content } | null>(null);
  if (kept.current?.mark !== mark) kept.current = { mark, c: content() };
  return <Card name={name} about={about} busy={busy} off={off} look={<EmailThumb content={kept.current.c} brand={brand} fields={setup.fields} />} onPick={() => onPick(content())} />;
}
function Own({ t, setup, brand, busy, off, onPick, onGone, act }: { t: CampaignRow; setup: CampaignSetup; brand: Brand | null; busy: boolean; off: boolean; onPick(): void; onGone(): void; act: ReturnType<typeof useCampaignActions> }) {
  const got = useSide<Content>(`mkt-look:${t.id}:${t.updatedAt}`, (b) => b.mktCampaign(t.id).then(contentOf));
  const anchor = useRef<HTMLButtonElement>(null), [open, setOpen] = useState(false);
  return <Card name={t.name} about={<>Changed <RelTime iso={t.updatedAt} /></>} busy={busy} off={off} onPick={onPick} look={got.data && <EmailThumb content={got.data} brand={brand} fields={setup.fields} />}
    more={<><IconButton ref={anchor} size="sm" icon="more" label={`More for ${t.name}`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)} /><Menu anchorRef={anchor} open={open} onClose={() => setOpen(false)} align="end" label={t.name} items={[
      { id: "edit", label: "Change the template", icon: "pen", onSelect: () => act.open(t.id) },
      { id: "delete", label: "Delete", icon: "trash", danger: true, divider: true, onSelect: () => void act.remove(t).then((ok) => { if (ok) onGone(); }) },
    ]} /></>} />;
}

/** "Copy an earlier one": its words, look and people, as a new draft. */
function Earlier({ disabled, onPick }: { disabled: boolean; onPick(c: CampaignRow): void }) {
  const btn = useRef<HTMLButtonElement>(null), search = useRef<HTMLInputElement>(null), [open, setOpen] = useState(false);
  const got = useAgain<CampaignRow[]>("mkt-earlier", (b) => everyCampaign(b, "once")), rows = got.data ?? [];
  if (got.data && !rows.length) return null;
  return (
    <>
      <Button ref={btn} icon="copy" disabled={disabled} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>Copy an earlier one</Button>
      <Pop open={open} anchorRef={btn} onClose={() => setOpen(false)} label="Copy an earlier one" initialFocus={search} width="min(340px, calc(100vw - 16px))">
        {open && <PickList label="Campaigns" placeholder="Find a campaign" inputRef={search} loading={!got.data && got.state !== "error"} empty={got.state === "error" ? "They didn’t load. Close this and try again." : "Nothing by that name."}
          items={rows.map((c) => ({ id: String(c.id), label: c.name, keywords: c.subject }))} onPick={(i) => { const c = rows.find((x) => String(x.id) === i.id); if (c) { setOpen(false); onPick(c); } }} />}
      </Pop>
    </>
  );
}
