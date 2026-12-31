/* Settings › Templates: emails (the email screens' own editor), notes, and what a call's summary should cover. */
import { useRef, useState } from "react";
import type { CallTemplate, NoteTemplate } from "../../../../supabase/functions/_shared/crm/types";
import type { DocBlock } from "../../../data/types";
import { Button, EmptyState, IconButton, Sheet, Tabs } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import { parseDocBody } from "../../../lib/docs";
import { useCrm, useSide } from "../../data/store";
import { aiShown } from "../../data/backend";
import { MemberChip, Skeleton, useConfirm } from "../../kit";
import { go } from "../../router";
import { Templates as EmailTemplates } from "../email/Templates";
import { toEditor } from "../record/noteBody";
import { NoteEditor, noteText, type NoteEditorHandle } from "../record/NoteEditor";
import "../record/record.css";
import { Block, Field, Note, escapeTo } from "./bits";

export function TemplatesSection({ tab }: { tab?: string }) {
  // (a call's template is for the summary AI writes)
  const calls = aiShown(useCrm()), at = tab === "notes" || (tab === "calls" && calls) ? tab : "email";
  return (
    <>
      <Tabs label="Templates" mode="tabs" value={at} items={[{ id: "email", label: "Emails" }, { id: "notes", label: "Notes" }, ...(calls ? [{ id: "calls", label: "Calls" }] : [])]} onChange={(v) => go({ page: "settings", section: "templates", id: v === "email" ? undefined : v }, { replace: true })} />
      {at === "email" ? <Block body="Write an email once, use it from any record. Names, companies and other details fill themselves in."><EmailTemplates /></Block> : at === "notes" ? <NoteTemplates /> : <CallTemplates />}
    </>
  );
}

/** A few to start from, for the notes people write most. */
export const NOTE_STARTERS: { name: string; title: string; body: DocBlock[] }[] = [
  { name: "First conversation", title: "First conversation", lines: ["h2:Who they are", "todo:Role and what they're responsible for", "h2:What they're trying to do", "bullet:", "h2:What's in the way", "bullet:", "h2:How they decide", "todo:Who else is involved", "todo:When they need it by", "h2:Next step", "p:"] },
  { name: "Account review", title: "Account review", lines: ["h2:How it's going", "p:", "h2:What they've got from it", "bullet:", "h2:Worries", "bullet:", "h2:What we'd like to do next", "bullet:", "h2:Agreed", "todo:"] },
  { name: "Interview", title: "Interview", lines: ["h2:First impression", "p:", "h2:Evidence for the role", "bullet:", "h2:Questions they asked", "bullet:", "h2:Doubts to check", "bullet:", "h2:Would we work with them?", "p:"] },
].map(({ lines, ...t }, n) => ({ ...t, body: lines.map((l, i) => { const [type, text] = [l.slice(0, l.indexOf(":")), l.slice(l.indexOf(":") + 1)]; return { id: `s${n}-${i}`, type: type === "h2" ? "h2" : type === "todo" ? "todo" : type === "bullet" ? "bullet" : "p", spans: text ? [{ text }] : [] } as unknown as DocBlock; }) }));

/** One nobody has written yet: it's made with the first thing that's typed. */
const BLANK = { id: null, name: "New template", title: "", body: [] as DocBlock[] };

function NoteTemplates() {
  const crm = useCrm();
  const toast = useToast();
  const confirm = useConfirm();
  const side = useSide<NoteTemplate[]>("rec:note-templates", (b) => b.noteTemplates());
  const [editing, setEditing] = useState<NoteTemplate | typeof BLANK | null>(null);
  const [busy, setBusy] = useState(false);
  const all = [...(side.data ?? [])].sort((a, b) => a.name.localeCompare(b.name));
  const can = (t: NoteTemplate) => crm.isAdmin || t.createdBy === crm.me.id;
  const make = async (from: Pick<NoteTemplate, "name" | "title" | "body">) => {
    setBusy(true);
    try { const t = await crm.backend.saveNoteTemplate(from); side.set((d) => [...(d ?? []), t]); setEditing(t); }
    catch (e) { toast.error(e instanceof Error ? e.message : "That template wasn't made. Try again."); }
    finally { setBusy(false); }
  };
  const remove = async (t: NoteTemplate) => {
    if (!(await confirm({ title: `Delete “${t.name}”?`, body: "Notes made from it stay as they are.", action: "Delete", danger: true }))) return;
    side.set((d) => d?.filter((x) => x.id !== t.id));
    try { await crm.backend.deleteNoteTemplate(t.id); } catch (e) { side.reload(); toast.error(e instanceof Error ? e.message : "That template wasn't deleted. Try again."); }
  };
  const starters = NOTE_STARTERS.filter((s) => !all.some((t) => t.name === s.name));
  return (
    <Block body="The headings and questions for the notes you write often. Choose one from Templates when you start a note." action={all.length > 0 && <Button size="sm" icon="plus" onClick={() => setEditing(BLANK)}>New template</Button>}>
      {side.state === "loading" && !side.data ? <Skeleton rows={3} /> : side.state === "error" ? <Note tone="error">{side.error} <button type="button" className="kcx-link" onClick={side.reload}>Try again</button></Note>
        : all.length ? <ul className="kcx-plain kcx-table">{all.map((t) => (
            <li key={t.id} className="kcx-access-row"><button type="button" className="kcx-open" disabled={!can(t)} onClick={() => setEditing(t)}>{t.name}</button><span className="kcx-clip">{noteText(parseDocBody(t.body)).split("\n").join(" · ") || "Empty"}</span><MemberChip id={t.createdBy} size={16} nameless />{can(t) && <IconButton size="sm" icon="trash" label={`Delete ${t.name}`} onClick={() => { void remove(t); }} />}</li>))}</ul>
        : <EmptyState size="sm" title="No note templates yet" body="Start with a blank one, or one of these." action={<><Button variant="primary" icon="plus" onClick={() => setEditing(BLANK)}>Blank template</Button>{starters.map((s) => <Button key={s.name} disabled={busy} onClick={() => { void make(s); }}>{s.name}</Button>)}</>} />}
      {side.data && all.length > 0 && starters.length > 0 && <div className="kcx-starters"><span className="kcx-hint">Start from</span>{starters.map((s) => <button key={s.name} type="button" className="kcx-chip" disabled={busy} onClick={() => { void make(s); }}>{s.name}</button>)}</div>}
      {editing && <EditNoteTemplate template={editing} onClose={() => setEditing(null)} onSaved={(t) => side.set((d) => (d?.some((x) => x.id === t.id) ? d.map((x) => (x.id === t.id ? t : x)) : [...(d ?? []), t]))} />}
    </Block>
  );
}

function EditNoteTemplate({ template: t, onClose, onSaved }: { template: NoteTemplate | typeof BLANK; onClose(): void; onSaved(t: NoteTemplate): void }) {
  const crm = useCrm();
  const toast = useToast();
  const editor = useRef<NoteEditorHandle>(null);
  const field = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(t.name);
  const [busy, setBusy] = useState(false);
  const saved = useRef(t.id ? t : null), closing = useRef(false);
  const [id, setId] = useState(t.id); // (a new one has none until something's written in it)
  const put = async (patch: Partial<NoteTemplate>) => { const next = await crm.backend.saveNoteTemplate(saved.current ? { id: saved.current.id, ...patch } : { name: name.trim() || t.name, title: "", body: [], ...patch }); saved.current = next; setId(next.id); onSaved(next); };
  const done = async () => {
    if (closing.current) return;
    closing.current = true; setBusy(true);
    try {
      await editor.current?.flush();
      const called = name.trim();
      if (!called && saved.current) { field.current?.focus(); return; }
      if (called && called !== (saved.current?.name ?? t.name)) await put({ name: called });
      onClose();
    } catch (e) { toast.error(e instanceof Error ? e.message : "That didn't save. Try again."); }
    finally { closing.current = false; setBusy(false); }
  };
  return (
    <Sheet open onClose={() => { void done(); }} label={`Template: ${t.name}`} title="Note template" width={680} initialFocus={field} footer={<Button variant="primary" loading={busy} onClick={() => { void done(); }}>Done</Button>}>
      <div className="kcx-form">
        <Field label="Template name" error={name.trim() ? null : "Give the template a name."}>{(p) => <input {...p} ref={field} className="kfield" value={name} maxLength={120} onFocus={(e) => e.target.select()} onChange={(e) => setName(e.target.value)} />}</Field>
        <div className="kcx-notebox"><NoteEditor ref={editor} slot={`template:${id ?? "new"}`} userId={crm.me.id} title={t.title} body={toEditor(t.body)} updatedAt="template" members={crm.members} onSave={async (n) => { await put({ title: n.title, body: n.body }); return "template"; }} /></div>
        <p className="kcx-hint">Saves as you write. Type “/” for headings, lists and tick boxes.</p>
      </div>
    </Sheet>
  );
}

/* ------------------------------------------------------------ calls: what the summary should cover */

/** Every screen that offers call templates reads them under this key. */
export const CALL_TEMPLATES_KEY = "call-templates";
const PROMPT_MOST = 4000;
export const CALL_STARTERS: { name: string; prompt: string }[] = [
  { name: "First call", prompt: "Who they are and what they're responsible for.\nThe problem they described, in their words.\nWhat they use now and what it costs them.\nWho else decides, and when they need it by.\nWhat we agreed to do next, and who does it." },
  { name: "Demo", prompt: "What they wanted to see and why.\nWhat they liked, and what they asked twice about.\nAnything missing for them.\nHow they'd decide between us and someone else.\nWhat we agreed to do next, and who does it." },
  { name: "Check-in", prompt: "How it's going, in their words.\nWhat's working and what isn't.\nAnything that could make them leave.\nWhat they'd like next.\nWhat we promised, and by when." },
];
const said = (e: unknown, or: string) => (e instanceof Error && e.message ? e.message : or);

function CallTemplates() {
  const crm = useCrm();
  const toast = useToast();
  const confirm = useConfirm();
  const side = useSide<CallTemplate[]>(CALL_TEMPLATES_KEY, (b) => b.callTemplates());
  const [open, setOpen] = useState<Partial<CallTemplate> | null>(null);
  const all = [...(side.data ?? [])].sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
  const can = (t: CallTemplate) => crm.isAdmin || t.createdBy === crm.me.id;
  const remove = async (t: CallTemplate) => {
    if (!(await confirm({ title: `Delete “${t.name}”?`, body: "Summaries already written with it stay as they are.", action: "Delete", danger: true }))) return;
    side.set((d) => d?.filter((x) => x.id !== t.id));
    try { await crm.backend.deleteCallTemplate(t.id); } catch (e) { side.reload(); toast.error(said(e, "That template wasn't deleted. Try again.")); }
  };
  const starters = CALL_STARTERS.filter((s) => !all.some((t) => t.name === s.name));
  return (
    <Block body="What a call's summary should cover. Choose one when you log a call or add its recording, and Kanbo AI answers each line from what was said." action={all.length > 0 && <Button size="sm" icon="plus" onClick={() => setOpen({})}>New template</Button>}>
      {side.state === "loading" && !side.data ? <Skeleton rows={3} /> : side.state === "error" && !side.data ? <Note tone="error">{side.error} <button type="button" className="kcx-link" onClick={side.reload}>Try again</button></Note>
        : all.length ? <ul className="kcx-plain kcx-table">{all.map((t) => (
            <li key={t.id} className="kcx-access-row"><button type="button" className="kcx-open" disabled={!can(t)} onClick={() => setOpen(t)}>{t.name}</button><span className="kcx-clip">{t.prompt.split("\n").filter(Boolean).join(" · ")}</span>{t.createdBy && <MemberChip id={t.createdBy} size={16} nameless />}{can(t) && <IconButton size="sm" icon="trash" label={`Delete ${t.name}`} onClick={() => { void remove(t); }} />}</li>))}</ul>
        : <EmptyState size="sm" title="No call templates yet" body="Without one, a summary covers the main points and next steps. Start with a blank one, or one of these." action={<><Button variant="primary" icon="plus" onClick={() => setOpen({})}>New template</Button>{starters.map((s) => <Button key={s.name} onClick={() => setOpen(s)}>{s.name}</Button>)}</>} />}
      {side.data && all.length > 0 && starters.length > 0 && <div className="kcx-starters"><span className="kcx-hint">Start from</span>{starters.map((s) => <button key={s.name} type="button" className="kcx-chip" onClick={() => setOpen(s)}>{s.name}</button>)}</div>}
      {open && <EditCallTemplate template={open} taken={all} onClose={() => setOpen(null)} onSaved={(t) => side.set((d) => (d?.some((x) => x.id === t.id) ? d.map((x) => (x.id === t.id ? t : x)) : [...(d ?? []), t]))} />}
    </Block>
  );
}

function EditCallTemplate({ template: t, taken, onClose, onSaved }: { template: Partial<CallTemplate>; taken: CallTemplate[]; onClose(): void; onSaved(t: CallTemplate): void }) {
  const crm = useCrm();
  const field = useRef<HTMLInputElement>(null), lines = useRef<HTMLTextAreaElement>(null);
  const [name, setName] = useState(t.name ?? ""), [prompt, setPrompt] = useState(t.prompt ?? "");
  const [busy, setBusy] = useState(false), [tried, setTried] = useState(false), [error, setError] = useState<string | null>(null);
  const twin = taken.some((x) => x.id !== t.id && x.name.trim().toLowerCase() === name.trim().toLowerCase());
  const nameBad = !name.trim() ? "Give the template a name." : twin ? "There's already one with this name." : null, promptBad = prompt.trim() ? null : "Say what the summary should cover.";
  const save = async () => {
    setTried(true); setError(null);
    if (nameBad) { field.current?.focus(); return; }
    if (promptBad) { lines.current?.focus(); return; }
    setBusy(true);
    try { onSaved(await crm.backend.saveCallTemplate({ ...(t.id ? { id: t.id } : { position: Math.max(-1, ...taken.map((x) => x.position)) + 1 }), name: name.trim(), prompt: prompt.trim() })); onClose(); }
    catch (e) { setError(said(e, "That didn't save. Try again.")); setBusy(false); }
  };
  const clean = name === (t.name ?? "") && prompt === (t.prompt ?? "");
  return (
    <Sheet open onClose={() => { if (!busy) onClose(); }} label={t.id ? `Call template: ${t.name}` : "New call template"} title={t.id ? "Call template" : "New call template"} width={560} initialFocus={field}
      footer={<><Button onClick={onClose} disabled={busy}>Cancel</Button><Button variant="primary" loading={busy} onClick={() => { void save(); }}>Save</Button></>}>
      <form className="kcx-form" onSubmit={(e) => { e.preventDefault(); void save(); }} onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !busy) { e.preventDefault(); void save(); } else escapeTo(onClose, clean)(e); }}>
        {error && <Note tone="error">{error}</Note>}
        <Field label="Name" error={tried || twin ? nameBad : null}>{(p) => <input {...p} ref={field} className="kfield" value={name} maxLength={120} placeholder="First call" onChange={(e) => setName(e.target.value)} />}</Field>
        <Field label="What the summary should cover" error={tried ? promptBad : null} hint="One thing on each line works best. Anything that wasn't talked about is left out.">{(p) => <textarea {...p} ref={lines} className="kfield" rows={9} maxLength={PROMPT_MOST} value={prompt} placeholder={"The problem they described, in their words.\nWho decides, and when.\nWhat we agreed to do next."} onChange={(e) => setPrompt(e.target.value)} />}</Field>
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Sheet>
  );
}
