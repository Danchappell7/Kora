/* ============================================================
   KANBO CRM — Campaigns: a draft (or a template). The email big in the
   middle, and beside it what's settled and what isn't. Everything saves by
   itself; nothing goes to anybody until the last step.
   On a phone the list comes first and the email is a page of its own.
   ============================================================ */
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from "react";
import { siteOrigin } from "../../../lib/native";
import { checkCampaign } from "../../../../supabase/functions/_shared/campaigns/checks";
import type { Campaign, CampaignSetup, IsoTime, Problem } from "../../../../supabase/functions/_shared/campaigns/types";
import { useToast } from "../../../components/Toast";
import type { CrmRoute, MenuItem } from "../../contracts";
import { useCrm, useNow } from "../../data/store";
import { CrmPage, Menu } from "../../kit";
import { useDebounced } from "../../kit/base";
import { crmPath, go } from "../../router";
import { errorText } from "../email/lib";
import { Notice } from "../email/parts";
import { Button, IconButton, Pill } from "../email/ui";
import { useNarrow } from "../workflows/hooks";
import { brandOf, contentOf, domainOf, maySend, tooSoon, whenKept, whoSends } from "./campaignModel";
import { Checklist, useCount, type RowId } from "./Checklist";
import { Designer, type DesignerProps } from "./Designer";
import { dropped } from "./mailFile";
import { isPicture } from "./PictureField";
import { PreviewSheet } from "./Preview";
import { LostNotice, SendDialog, useLostPress } from "./SendDialog";
import { TestEmail } from "./TestEmail";
import { useCampaign, type CampaignDraft } from "./useCampaign";
import { useCampaignActions } from "./useCampaignActions";
import { useLetGo } from "./useLetGo";

const typing = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));

export interface CampaignEditorProps {
  first: Campaign; view: Extract<CrmRoute, { page: "campaigns" }>["view"]; setup: CampaignSetup; reload(): void; notice?: ReactNode; stopped: string | null;
  /** somebody else has sent or scheduled it meanwhile */ onMoved(c: Campaign, unsaved: boolean): void; /** this person has: when it leaves, and its name */ onSent(sendAt: IsoTime, name: string): void;
}
export function CampaignEditor({ first, view, setup, reload, notice, stopped, onMoved, onSent }: CampaignEditorProps): JSX.Element {
  const crm = useCrm(), toast = useToast(), act = useCampaignActions(), { tz } = crm.evalCtx(), now = useNow(30_000), phone = useNarrow();
  const id = first.id, template = first.kind === "template", may = maySend(setup), key = `${crm.me.id}.${id}`, here = { page: "campaigns", id: String(id) } as const;
  const draft = useCampaign(first, { onMoved }), w = draft.work, coded = w.html !== null, lost = useLostPress(key, draft, may && !template);
  const [open, setOpen] = useState<RowId | null>(null), [sheet, setSheet] = useState<"preview" | "test" | "send" | null>(null), [focus, setFocus] = useState<string | null>(null);
  const [when, setWhenOnly] = useState<string | null>(() => { const k = whenKept.get(key); return k && !tooSoon(k) ? k : null; });
  const setWhen = useCallback((v: string | null) => { setWhenOnly(v); whenKept.set(key, v); }, [key]);
  /** a test asked for in the last step leads back to it */
  const [fromLast, setFromLast] = useState(false);

  /* ---------- is it ready? ---------- */
  const email = useMemo(() => contentOf(w), [w.subject, w.preview, w.design, w.html]); // eslint-disable-line react-hooks/exhaustive-deps
  const brand = brandOf(setup, w.brandId), counted = useCount(w.brandId, w.audience, setup, open === "to" && !template), still = useDebounced(w, 250), minute = Math.floor(now.getTime() / 60_000);
  const problems = useMemo<Problem[]>(() => {
    const b = brandOf(setup, still.brandId), n = counted.count, count = n && still.most !== null && still.most < n.get ? { ...n, get: still.most } : n;
    let all: Problem[] = [];
    // (the server asks the same question again before anything goes)
    try { all = checkCampaign({ campaign: still, brand: b, domain: domainOf(setup, b), fields: setup.fields, count, now: new Date() }); } catch (e) { console.error(e); all = [{ level: "stop", part: "design", message: "Kanbo can’t look through this campaign, so it can’t go out as it is. Load the page again to try once more." }]; }
    if (template) return all.filter((p) => p.part === "design" || p.part === "subject").map((p) => ({ ...p, level: p.blockId ? p.level : "warn" }));
    return when && tooSoon(when) ? [...all, { level: "stop", part: "when", message: "That time has gone. Pick a later one." }] : all;
  }, [still, setup, counted.count, when, template, minute]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ---------- getting about ---------- */
  const came = useRef(false);
  const toDesign = () => { came.current = true; go({ ...here, view: "design" }); };
  const back = () => { if (came.current) { came.current = false; window.history.back(); } else go(here, { replace: true }); };
  // (on a phone: a block that was shown once doesn't open by itself the next time they come to the email)
  useEffect(() => { if (view !== "design") { setFocus(null); setGiven(null); } }, [view]);
  // (on a phone's width the list is a page of its own: what's let go of there comes in on the email's)
  const letGo = useRef<((e: DragEvent<HTMLElement>) => void) | null>(null), [given, setGiven] = useState<DesignerProps["given"]>(null);
  const drop = useLetGo((e) => { if (letGo.current) letGo.current(e); else if (![...e.dataTransfer.files].every(isPicture)) { setGiven(dropped(e.dataTransfer)); toDesign(); } });
  /** To where it's put right: its block, its line in the list, or what's to finish beside an email made of code. */
  const jump = (p: Problem) => {
    const row = p.blockId || p.part === "setup" || (phone && p.part === "design") ? null : p.part, todo = coded && (!row || !!p.box);
    setSheet(null); setFocus(null);
    if (phone && p.part === "design" && view !== "design") toDesign();
    // (while a block is chosen its own panel stands where the list does: that's let go of first)
    window.setTimeout(() => setFocus(p.blockId ?? (coded && !todo ? null : "")), 40);
    if (!row) return;
    setOpen(row); if (view === "design") back();
    if (!todo) window.setTimeout(() => document.querySelector<HTMLElement>(`[data-row="${row}"]`)?.focus(), 80);
  };

  /* ---------- keys: this page's undo is its own, not the CRM's ---------- */
  const { undo, redo, flush } = draft;
  useEffect(() => {
    const onDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || !(e.metaKey || e.ctrlKey)) return;
      const k = e.key.toLowerCase();
      if (k === "s" && !e.shiftKey) { e.preventDefault(); void flush(); return; }      // it saves by itself; nobody needs the browser's "save this page"
      if (typing(e.target) || document.querySelector("[aria-modal='true'], [data-kpop-panel]")) return;
      if (k === "z") { e.preventDefault(); e.stopPropagation(); if (e.shiftKey) redo(); else undo(); } else if (k === "y") { e.preventDefault(); e.stopPropagation(); redo(); }
    };
    document.addEventListener("keydown", onDown, true);
    return () => document.removeEventListener("keydown", onDown, true);
  }, [undo, redo, flush]);

  /* ---------- the header ---------- */
  const anchor = useRef<HTMLButtonElement>(null), [menu, setMenu] = useState(false), named = { id, name: w.name, kind: first.kind };
  const saved = async (then: () => Promise<unknown>) => { if (await draft.flush()) await then(); else toast.error("Your last changes didn’t save yet. Try again in a moment."); };
  const link = () => navigator.clipboard?.writeText(siteOrigin() + crmPath(here)).then(() => toast.success("Link copied"), () => toast.error("The link didn’t copy. Copy it from the address bar."));
  const items: MenuItem[] = [
    ...(phone ? [
      { id: "see", label: "Preview", icon: "eye", onSelect: () => setSheet("preview") }, ...(template ? [] : [{ id: "test", label: "Send a test", icon: "mail", onSelect: () => setSheet("test") }]),
      { id: "undo", label: draft.undoLabel ? `Undo ${draft.undoLabel}` : "Undo", icon: "undo", disabled: !draft.undoLabel, onSelect: undo }, { id: "redo", label: draft.redoLabel ? `Redo ${draft.redoLabel}` : "Redo", icon: "refresh", disabled: !draft.redoLabel, onSelect: redo }, { id: "d", label: "", divider: true },
    ] : []),
    { id: "copy", label: "Duplicate", icon: "copy", onSelect: () => void saved(() => (template ? act.template(named) : act.copy(named))) },
    ...(template ? [] : [{ id: "template", label: "Keep as a template", icon: "archive", onSelect: () => void saved(() => act.template(named)) }]),
    { id: "link", label: "Copy its link", icon: "link", onSelect: () => void link() },
    { id: "delete", label: "Delete", icon: "trash", danger: true, divider: true, onSelect: () => void act.remove(named).then((ok) => { if (ok) go({ page: "campaigns" }, { replace: true }); }) },
  ];
  const steps = <span className="kcm-steps"><IconButton size="sm" icon="undo" label={draft.undoLabel ? `Undo ${draft.undoLabel}` : "Nothing to undo"} disabled={!draft.undoLabel} onClick={undo} /><IconButton size="sm" icon="undo" className="kcm-redo" label={draft.redoLabel ? `Redo ${draft.redoLabel}` : "Nothing to redo"} disabled={!draft.redoLabel} onClick={redo} /></span>;
  const who = may ? null : whoSends(crm, setup), lead = draft.gone || draft.clash || draft.rescued ? "secondary" : "primary";      // (a question on the page is answered first)
  const send = template
    ? <Button size="sm" variant={lead} disabled={draft.gone} loading={act.busy === id} onClick={() => void saved(() => act.start(named))}>Use this template</Button>
    : <Button size="sm" variant={lead} icon="send" disabled={!may || draft.gone} title={who ? `Only ${who} can send it` : undefined} aria-describedby={who ? "kcm-maynot" : undefined} onClick={() => setSheet("send")}>Send…</Button>;
  const says = <Saved draft={draft} />;

  const designing = phone && view === "design";
  const list = (
    <>
      <Checklist {...{ draft, setup, template, problems, counted, tz, now, open, when }} onWhen={setWhen} onOpen={setOpen} onJump={jump} onDesign={phone ? toDesign : undefined} />
      {who && <p id="kcm-maynot" className="kcm-maynot">You can write it and send tests. {cap(who)} can send it: <button type="button" className="kcm-link" onClick={() => void link()}>copy its link</button> for them.</p>}
    </>
  );
  const designer = <Designer content={email} brand={brand} setup={setup} problems={problems.filter((p) => p.part === "design")} focusBlock={focus} letGo={letGo} given={given} undo={undo} redo={redo} undoLabel={draft.undoLabel} redoLabel={draft.redoLabel} aside={phone || coded ? undefined : list}
    onChange={(next, what, tag) => draft.put(contentOf(next), what, tag)} />;
  const notes = <Notes {...{ draft, notice, name: w.name }} lost={<LostNotice lost={lost} tz={tz} onAgain={() => { lost.done(); setSheet("send"); }} />} />;
  return (
    <CrmPage fill crumbs={designing ? [{ label: w.name, to: here }] : [{ label: "Campaigns", to: { page: "campaigns" } }]}
      title={designing ? "The email" : <NameField value={w.name} onChange={(name) => draft.put({ name }, "changing its name")} />}
      actions={designing ? <>{says}{steps}<IconButton size="sm" icon="eye" label="Preview" onClick={() => setSheet("preview")} /><Button size="sm" variant="primary" onClick={back}>Done</Button></> : <>
        {says}{template && <Pill tone="neutral">Template</Pill>}
        {!phone && <>{steps}<Button size="sm" onClick={() => setSheet("preview")}>Preview</Button>{!template && <Button size="sm" onClick={() => setSheet("test")}>Send a test</Button>}</>}
        {send}
        <IconButton ref={anchor} size="sm" icon="more" label="More" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)} /><Menu anchorRef={anchor} open={menu} onClose={() => setMenu(false)} align="end" label={template ? "Template" : "Campaign"} items={items} />
      </>}>
      <div className="kcm-ed" data-over={drop.over || undefined} {...drop.on}>
        {notes}
        {phone && !designing ? <div className="kcm-ed-list">{list}</div> : (
          <div className="kcm-ed-work" data-html={coded || undefined}><div className="kcm-ed-mail">{designer}</div>{coded && !phone && <aside className="kcm-ed-side" aria-label="Checklist">{list}</aside>}</div>
        )}
      </div>
      {sheet === "preview" && <PreviewSheet content={email} brand={brand} fields={setup.fields} onClose={() => setSheet(null)} />}
      {sheet === "test" && <TestEmail id={id} draft={draft} setup={setup} onClose={() => { setSheet(fromLast ? "send" : null); setFromLast(false); }} />}
      {sheet === "send" && may && <SendDialog {...{ id, draft, setup, stopped, lost, when }} onWhen={setWhen} onClose={() => { setSheet(null); if (lost.state === "not_sent") lost.done(); }} onJump={jump} onTest={() => { setFromLast(true); setSheet("test"); }} onSent={(at) => { setSheet(null); reload(); onSent(at, w.name); }} />}
    </CrmPage>
  );
}
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function Saved({ draft }: { draft: CampaignDraft }) {
  return <span className="kcm-saved" role="status" data-tone={draft.state === "failed" ? "bad" : "ok"}>{draft.state === "failed" ? "Not saved" : draft.state === "saving" ? "Saving…" : "Saved"}</span>;
}

/** Its name, for whoever works here; nobody who gets it sees it. */
export function NameField({ value, onChange, readOnly }: { value: string; onChange(name: string): void; readOnly?: boolean }) {
  const [name, setName] = useState(value);
  useEffect(() => { setName(value); }, [value]);
  const save = () => { const t = name.trim(); if (!t) setName(value); else if (t !== value) onChange(t); };
  return <input className="kcm-name-in" aria-label="Campaign name" title="Only your team sees this name" value={name} size={Math.min(40, Math.max(10, name.length + 1))} maxLength={200} readOnly={readOnly} onChange={(e) => setName(e.target.value)} onBlur={save}
    onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") { e.stopPropagation(); setName(value); const el = e.currentTarget; window.setTimeout(() => el.blur(), 0); } }} />;
}

/** What needs an answer, or knowing, before anything else on the page. */
function Notes({ draft, notice, lost, name }: { draft: CampaignDraft; notice: ReactNode; lost: ReactNode; name: string }) {
  const toast = useToast(), [busy, setBusy] = useState(false);
  const again = async () => { setBusy(true); try { const id = await draft.revive(); go({ page: "campaigns", id: String(id) }, { replace: true }); toast.success(`“${name}” is back, as a new draft.`); } catch (e) { toast.error(errorText(e, "That didn’t work. Try again.")); } finally { setBusy(false); } };
  return (
    <div className="kcm-notes">
      {notice}{lost}
      {draft.gone ? <Notice tone="error" action={<Button size="sm" variant="primary" loading={busy} onClick={() => void again()}>Make it again</Button>}>Somebody deleted this while it was open. What you see is only on this page now.</Notice>
        : draft.clash ? <Notice tone="warn" action={<><Button size="sm" variant="primary" onClick={() => draft.choose("mine")}>Keep mine</Button><Button size="sm" onClick={() => draft.choose("theirs")}>Use theirs</Button></>}>Somebody else changed {draft.clash.words} while you were changing it too. Nothing saves until you’ve chosen, and you can undo it after.</Notice>
          : draft.state === "failed" && <Notice tone="error" action={<Button size="sm" onClick={() => void draft.flush()}>Try again</Button>}>{draft.error} Your changes are safe on this page.</Notice>}
      {draft.rescued && <Notice tone="warn" action={<><Button size="sm" variant="primary" onClick={() => draft.recover(true)}>Bring them back</Button><Button size="sm" variant="ghost" onClick={() => draft.recover(false)}>Leave them</Button></>}>Some changes from last time didn’t save. Bring them back?</Notice>}
    </div>
  );
}
