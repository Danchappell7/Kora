/* KANBO CRM — email templates: write once, use from any email. {{tokens}} fill in for whoever it's sent to. */
import { useMemo, useRef, useState } from "react";
import type { CrmRecord, EmailTemplate, Id } from "../../../../supabase/functions/_shared/crm/types";
import { useToast } from "../../../components/Toast";
import { useCrm, useRecord, useRecordNames, useSide } from "../../data/store";
import { MemberChip, Menu, RecordPicker, RelTime, Skeleton, TokenField, useConfirm } from "../../kit";
import { useOverlays } from "../../shell/overlays";
import { emailsOf, errorText } from "./lib";
import { EmailPreview, Fallbacks, Notice, OnSend, sendingMailboxes, signatureFor } from "./parts";
import { withWords } from "./rich";
import { alike, meet } from "./together";
import { missingTokens, peopleObjectId, plainTokens, tokenLabel, useTokenScope, withFallback, writingTokens } from "./tokens";
import { Button, EmptyState, IconButton, Pill, Sheet, Toggle } from "./ui";
import { WordsField } from "./WordsField";

export const TEMPLATES_KEY = "crm-email-templates";
export function Templates() {
  const crm = useCrm();
  const overlays = useOverlays();
  const toast = useToast();
  const confirm = useConfirm();
  const side = useSide<EmailTemplate[]>(TEMPLATES_KEY, (b) => b.emailTemplates());
  const [q, setQ] = useState("");
  const defs = useMemo(() => writingTokens(crm, peopleObjectId(crm)), [crm]);
  const [editing, setEditing] = useState<Partial<EmailTemplate> | null>(null);
  const all = useMemo(() => [...(side.data ?? [])].sort((a, b) => a.name.localeCompare(b.name)), [side.data]);
  const shown = q.trim() ? all.filter((t) => `${t.name} ${t.subject} ${t.body}`.toLowerCase().includes(q.trim().toLowerCase())) : all;
  const canEdit = (t: EmailTemplate) => crm.isAdmin || t.createdBy === crm.me.id;
  const copy = (t: EmailTemplate) => setEditing({ name: `${t.name} (copy)`, subject: t.subject, body: t.body, html: t.html, shared: false });
  const remove = async (t: EmailTemplate) => {
    if (!(await confirm({ title: `Delete “${t.name}”?`, body: t.shared ? "It goes for everyone in the workspace. Emails already sent aren't affected." : "Emails already sent aren't affected.", action: "Delete", danger: true }))) return;
    side.set((d) => d?.filter((x) => x.id !== t.id));
    try { await crm.backend.deleteEmailTemplate(t.id); } catch (e) { side.reload(); toast.error(errorText(e, "That template wasn't deleted. Try again.")); }
  };
  const newOne = () => setEditing({ name: "", subject: "", body: "", shared: true });
  return (
    <div className="kce-templates">
      <div className="kce-bar">
        {all.length > 0 && <input className="kfield" data-variant="search" type="search" placeholder="Find a template" aria-label="Find a template" value={q} onChange={(e) => setQ(e.target.value)} />}
        <span className="kce-grow" />
        <Button size="sm" icon="plus" onClick={newOne}>New template</Button>
      </div>
      {side.state === "loading" && !side.data ? <Skeleton rows={5} label="Loading templates" />
        : side.state === "error" ? <Notice tone="error" action={<Button size="sm" onClick={side.reload}>Try again</Button>}>{side.error}</Notice>
          : !all.length ? <EmptyState size="sm" title="No templates yet" body="Save an email you write often. Names, companies and other details fill themselves in." action={<Button variant="primary" onClick={newOne}>Write the first one</Button>} />
            : !shown.length ? <p className="kce-hint">No template matches “{q.trim()}”.</p>
              : <ul className="kce-outs">{shown.map((t) => (
                <li key={t.id} className="kce-out">
                  <button type="button" className="kce-out-main" onClick={() => (canEdit(t) ? setEditing(t) : copy(t))}><span className="kce-out-to">{t.name}</span><span className="kce-out-subject">{plainTokens(t.subject || t.body.trim().split("\n")[0], defs)}</span></button>
                  {!t.shared && <Pill tone="neutral" icon="lock">Only you</Pill>}
                  <MemberChip id={t.createdBy} size={16} nameless />
                  <span className="kce-out-when"><RelTime iso={t.updatedAt} /></span>
                  <span className="kce-out-acts"><Button size="sm" onClick={() => overlays.compose({ subject: t.subject, body: t.body, ...(t.html ? { html: t.html } : {}) })}>Use</Button><RowMenu t={t} canEdit={canEdit(t)} onEdit={() => setEditing(t)} onCopy={() => copy(t)} onDelete={() => void remove(t)} /></span>
                </li>))}</ul>}
      {editing && <TemplateEditor template={editing} onClose={() => setEditing(null)} onSaved={(t) => { side.set((d) => [...(d ?? []).filter((x) => x.id !== t.id), t]); setEditing(null); }} />}
    </div>
  );
}
function RowMenu({ t, canEdit, onEdit, onCopy, onDelete }: { t: EmailTemplate; canEdit: boolean; onEdit(): void; onCopy(): void; onDelete(): void }) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (<>
    <IconButton ref={anchor} size="sm" icon="more" label={`More for ${t.name}`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)} />
    <Menu anchorRef={anchor} open={open} onClose={() => setOpen(false)} align="end" label={t.name} items={[
      ...(canEdit ? [{ id: "edit", label: "Edit", icon: "pen", onSelect: onEdit }] : []), { id: "copy", label: "Make a copy", icon: "copy", onSelect: onCopy },
      ...(canEdit ? [{ id: "delete", label: "Delete", icon: "trash", danger: true, divider: true, onSelect: onDelete }] : []),
    ]} />
  </>);
}

/** A person to preview as: whoever was picked, else the first one with an email address. */
export function usePreviewPerson() {
  const crm = useCrm();
  const objectId = peopleObjectId(crm);
  const [id, setId] = useState<Id | null>(null);
  // someone you've written to lately makes the best example
  const guess = useSide("email-preview-person", async (b) => {
    const usable = (rs: CrmRecord[]) => rs.find((r) => r.objectId === objectId && emailsOf(crm, r).length > 0)?.id ?? null;
    if (!objectId) return null;
    const recent = [...new Set((await b.interactions({ kinds: ["email"], limit: 20 }).catch(() => [])).flatMap((i) => i.recordIds))].slice(0, 30);
    return (recent.length ? usable(await b.recordsById(recent)) : null) ?? usable(await b.search("a", { objectIds: [objectId], limit: 20 }).catch(() => []));
  });
  const pick = id ?? guess.data ?? null;
  const { record } = useRecord(pick);
  return { record, id: pick, setId, objectId };
}
export function PreviewAs({ id, objectId, onPick }: { id: Id | null; objectId?: Id; onPick(id: Id): void }) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const names = useRecordNames(id ? [id] : []);
  if (!objectId) return null;
  return (
    <div className="kce-stepper"><span className="kce-stepper-label">Previewing as</span>
      <Button ref={anchor} size="sm" iconRight="chevronDown" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)}>{(id && names.get(id)?.name) || "Choose a person"}</Button>
      <RecordPicker objectIds={[objectId]} value={id ? [id] : []} onChange={(ids) => { const n = ids[ids.length - 1]; if (n) onPick(n); setOpen(false); }} anchorRef={anchor} open={open} onClose={() => setOpen(false)} />
    </div>
  );
}

const partsOf = (t: Partial<EmailTemplate>) => ({ name: t.name ?? "", subject: t.subject ?? "", body: t.body ?? "", html: t.html ?? null, shared: t.shared ?? true });
/** What two people can each have changed. The words and their formatting are one. */
const PARTS: (keyof ReturnType<typeof partsOf>)[][] = [["name"], ["subject"], ["body", "html"], ["shared"]];
function TemplateEditor({ template, onClose, onSaved }: { template: Partial<EmailTemplate>; onClose(): void; onSaved(t: EmailTemplate): void }) {
  const crm = useCrm();
  const confirm = useConfirm();
  const [t, setT] = useState(() => partsOf(template));
  const was = useRef(t);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const start = useRef(JSON.stringify(t));
  const person = usePreviewPerson();
  const texts = [t.subject, t.body];
  const records = useMemo(() => (person.record ? [person.record] : []), [person.record]);
  const { scope } = useTokenScope(records, texts);
  const tokens = useMemo(() => writingTokens(crm, person.objectId), [crm, person.objectId]);
  const box = sendingMailboxes(crm)[0];
  const missing = person.record ? missingTokens(texts, scope(person.record)) : [];
  const close = async () => { if (JSON.stringify(t) === start.current || await confirm({ title: "Leave without saving?", body: "What you changed in this template goes.", action: "Leave", danger: true })) onClose(); };
  const save = async () => {
    if (!t.name.trim()) return setError("Give it a name so your team can find it.");
    if (!t.body.trim()) return setError("Write the email first.");
    setBusy(true); setError(null);
    const mine = { ...t, name: t.name.trim() };
    try {
      // the list may have been open since this morning: only what's been changed here is saved, over what's there now
      const there = template.id ? (await crm.backend.emailTemplates()).find((x) => x.id === template.id) : undefined;
      if (!there) return onSaved(await crm.backend.saveEmailTemplate({ ...(template.id ? { id: template.id } : {}), ...mine }));
      let both = false;
      const now = partsOf(there), one = meet(was.current, mine, now, PARTS, "mine", () => { both = true; });
      if (both) { was.current = now; setT(one); setBusy(false); return setError("Someone else changed this while you had it open. Save again to keep yours, or cancel to keep theirs."); }
      const changed = PARTS.filter((p) => !alike(one, now, p)).flat();
      onSaved(changed.length ? await crm.backend.saveEmailTemplate({ id: there.id, ...Object.fromEntries(changed.map((k) => [k, one[k]])) }) : there);
    } catch (e) { setError(errorText(e, "That didn't save. Your words are still here: try again.")); setBusy(false); }
  };
  return (
    <OnSend run={busy ? undefined : () => void save()}><Sheet open onClose={() => void close()} label={template.id ? "Edit template" : "New template"} title={template.id ? "Edit template" : "New template"} side="right" width={980}
      footer={<>{error && <p className="kce-field-error" role="alert">{error}</p>}<Button variant="ghost" onClick={() => void close()}>Cancel</Button><Button variant="primary" loading={busy} onClick={() => void save()}>Save</Button></>}>
      <div className="kce-form kce-two"><div className="kce-form">
        <label className="kce-field"><span>Name</span><input className="kfield" data-size="lg" value={t.name} maxLength={120} data-autofocus="" placeholder="First hello" onChange={(e) => setT({ ...t, name: e.target.value })} /></label>
        <div className="kce-field"><span>Subject</span><TokenField label="Subject" value={t.subject} onChange={(subject) => setT((x) => ({ ...x, subject }))} tokens={tokens} placeholder="Subject" /></div>
        <div className="kce-field"><span>Message</span><WordsField label="Message" words={t} onWords={(w) => setT((x) => ({ ...x, ...w }))} tokens={tokens} rows={14} placeholder="Type { to add a name, a company or anything else you keep in the CRM." /></div>
        <Toggle checked={t.shared} onChange={(shared) => setT({ ...t, shared })} label="Share with the team" description={t.shared ? "Everyone in this workspace can use it." : "Only you can see it."} /></div>
        <div className="kce-side"><PreviewAs id={person.id} objectId={person.objectId} onPick={person.setId} />
          <EmailPreview subject={t.subject} body={t.body} html={t.html} scope={scope(person.record)} from={box?.address} signature={box ? signatureFor(box) : null} to={person.record ? emailsOf(crm, person.record)[0] ?? person.record.name : "Nobody yet"} />
          <Fallbacks paths={missing} label={(p) => tokenLabel(p, tokens)} who={person.record?.name} onSet={(p, w) => setT((x) => ({ ...x, subject: withFallback(x.subject, p, w), ...withWords(x, p, w) }))} /></div>
      </div>
    </Sheet></OnSend>
  );
}
