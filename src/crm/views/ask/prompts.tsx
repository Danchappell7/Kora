/* ============================================================
   KANBO CRM — saved prompts: questions worth keeping. "/" in the box (or
   the button beside it) lists them; {{name}} in one becomes whatever is on
   screen. Your own are yours until you share them with the team.
   ============================================================ */
import { useEffect, useMemo, useRef, useState } from "react";
import type { CrmPrompt, Id } from "../../../../supabase/functions/_shared/crm/types";
import { Button, IconButton, Sheet, Toggle } from "../../../components/primitives";
import { Icon } from "../../../components/primitives/Icon";
import { useToast } from "../../../components/Toast";
import { useCrm, useSide } from "../../data/store";
import { Skeleton, useConfirm } from "../../kit";
import { fold } from "../../kit/base";
import { fillPrompt } from "./context";
import { deleteSettled, deleteWaits, finishDeletes, isWaiting } from "./later";

export type PromptPick = Pick<CrmPrompt, "title" | "text">;
/** Something to press "/" for on the first day. */
export const EXAMPLES: PromptPick[] = [
  { title: "Prepare me for a call", text: "I’m about to speak to {{name}}. Who are they, what did we last talk about, and what should I ask?" },
  { title: "Catch me up", text: "What has happened with {{name}} in the last month?" },
  { title: "Write a follow-up", text: "Write a short, friendly follow-up email to {{name}} about our last conversation." },
  { title: "Plan my day", text: "What needs my attention today? Look at my open tasks, today’s meetings and deals that have gone quiet." },
];

export function usePrompts() {
  const crm = useCrm(), toast = useToast();
  const side = useSide<CrmPrompt[]>("ask-prompts", (b) => b.prompts());
  const gone = useRef(new Set<Id>()), [, tick] = useState(0), key = `prompts:${crm.workspaceId}:${crm.me.id}`;
  useEffect(() => { void finishDeletes(key, (id) => crm.backend.deletePrompt(id), { hide: (id) => { gone.current.add(id); tick((n) => n + 1); }, back: (id) => { gone.current.delete(id); tick((n) => n + 1); } }); }, [key, crm.backend]);
  const all = useMemo(() => [...(side.data ?? [])].sort((a, b) => a.title.localeCompare(b.title)), [side.data]).filter((p) => !gone.current.has(p.id) && !isWaiting(key, p.id));
  const { set, reload } = side;
  return {
    all, state: side.state, error: side.error, reload, loaded: !!side.data,
    mayChange: (p: CrmPrompt) => p.createdBy === crm.me.id || (p.shared && crm.isAdmin),
    save: async (p: Partial<CrmPrompt> & { id?: Id }) => { const saved = await crm.backend.savePrompt(p); set((d) => [...(d ?? []).filter((x) => x.id !== saved.id), saved]); return saved; },
    remove: (p: CrmPrompt) => {
      gone.current.add(p.id); deleteWaits(key, p.id); tick((n) => n + 1);
      const back = () => { gone.current.delete(p.id); deleteSettled(key, p.id); tick((n) => n + 1); };
      toast.action(`Deleted “${p.title}”.`, "Undo", back, { onExpire: () => {
        crm.backend.deletePrompt(p.id).then(() => { set((d) => d?.filter((x) => x.id !== p.id)); gone.current.delete(p.id); deleteSettled(key, p.id); }, (e) => { back(); toast.error(e instanceof Error && e.message ? e.message : "The prompt wasn’t deleted. Try again."); });
      } });
    },
  };
}
export type Prompts = ReturnType<typeof usePrompts>;

/* ---------------- the list over the box ---------------- */
export type PromptItem = { id: string; kind: "prompt" | "example"; prompt: PromptPick; shared?: boolean } | { id: string; kind: "do"; label: string; icon: "plus" | "settings" };
export function promptItems(prompts: Pick<Prompts, "all" | "loaded">, query: string, typed: string): PromptItem[] {
  const words = fold(query).split(/\s+/).filter(Boolean), hit = (p: PromptPick) => { const t = fold(`${p.title} ${p.text}`); return words.every((w) => t.includes(w)); };
  const own: PromptItem[] = prompts.all.filter(hit).map((p) => ({ id: p.id, kind: "prompt", prompt: p, shared: p.shared }));
  const egs: PromptItem[] = prompts.loaded && prompts.all.length ? [] : EXAMPLES.filter(hit).map((p, i) => ({ id: `eg${i}`, kind: "example", prompt: p }));
  // "/manage" is on its way to Manage, not to a new prompt called that
  const manage: PromptItem[] = prompts.all.length ? [{ id: "manage", kind: "do", icon: "settings", label: "Manage prompts" }] : [], first = !own.length && !egs.length && !!query && fold("Manage prompts").startsWith(fold(query));
  return [...own, ...egs, ...(first ? manage : []), { id: "new", kind: "do", icon: "plus", label: typed ? "Save what’s in the box as a prompt" : "New prompt" }, ...(first ? [] : manage)];
}
export function PromptList({ id, items, at, prompts, name, query, onPick, onHover }: { id: string; items: PromptItem[]; at: number; prompts: Prompts; /** what {{name}} will become */ name?: string | null; query: string; onPick(i: PromptItem): void; onHover(i: number): void }) {
  const found = items.filter((x) => x.kind !== "do").length;
  useEffect(() => { document.getElementById(`${id}-${at}`)?.scrollIntoView?.({ block: "nearest" }); }, [id, at]);
  return (
    <div className="kcg-ask-prompts">
      <div id={id} role="listbox" aria-label="Saved prompts">
        {items.map((x, i) => (
          <div key={x.id} id={`${id}-${i}`} role="option" aria-selected={i === at} className="kcg-ask-prompt" data-do={x.kind === "do" || undefined}
            onMouseMove={() => { if (i !== at) onHover(i); }} onMouseDown={(e) => e.preventDefault()} onClick={() => onPick(x)}>
            {x.kind === "do" ? <><Icon name={x.icon} size={14} sw={1.75} /><b>{x.label}</b></>
              : <><b>{x.prompt.title}</b>{x.shared && <i>Shared</i>}{x.kind === "example" && <i>Example</i>}<span>{fillPrompt(x.prompt.text, name ?? "[name]")}</span></>}
          </div>
        ))}
      </div>
      {prompts.state === "loading" && !prompts.loaded && <p>Loading your prompts</p>}
      {prompts.state === "error" && !prompts.loaded && <p>{prompts.error} <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={prompts.reload}>Try again</button></p>}
      {!!query && !found && prompts.loaded && <p>No prompt matches “{query}”.</p>}
      <span className="kcg-ask-sr" role="status">{found} {found === 1 ? "prompt" : "prompts"}</span>
    </div>
  );
}

/* ---------------- making, changing and sharing them ---------------- */
type Form = { id?: Id; title: string; text: string; shared: boolean };
export function PromptsSheet({ prompts, start, onUse, onClose }: { prompts: Prompts; /** straight to a form: a new one, with what's in the box */ start?: string | null; onUse(p: PromptPick): void; onClose(): void }) {
  const confirm = useConfirm();
  const empty = (text = ""): Form => ({ title: "", text, shared: false });
  const [form, setForm] = useState<Form | null>(start != null ? empty(start) : null), first = useRef(form);
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const title = useRef<HTMLInputElement>(null), text = useRef<HTMLTextAreaElement>(null);
  const edit = (f: Form) => { first.current = f; setForm(f); setError(null); };
  const changed = !!form && !!first.current && (form.title !== first.current.title || form.text !== first.current.text || form.shared !== first.current.shared);
  const leave = async (then: () => void) => { if (!changed || (await confirm({ title: "Leave without saving?", body: "What you changed in this prompt will be lost.", action: "Leave", cancel: "Keep writing", danger: true }))) then(); };
  useEffect(() => { if (form) title.current?.focus(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [form?.id, !form]);
  const save = async () => {
    if (!form || busy) return;
    if (!form.title.trim()) { setError("Give the prompt a name."); title.current?.focus(); return; }
    if (!form.text.trim()) { setError("Write what to ask."); text.current?.focus(); return; }
    setBusy(true); setError(null);
    try { await prompts.save({ ...(form.id ? { id: form.id } : {}), title: form.title.trim(), text: form.text.trim(), shared: form.shared }); setForm(null); if (start != null) onClose(); }
    catch (e) { setError(e instanceof Error && e.message ? e.message : "That didn’t save. Try again."); }
    finally { setBusy(false); }
  };
  return (
    <Sheet open onClose={() => void leave(onClose)} label={form ? (form.id ? "Edit prompt" : "New prompt") : "Saved prompts"} title={form ? (form.id ? "Edit prompt" : "New prompt") : "Saved prompts"} width={560}
      footer={form ? <><Button variant="ghost" onClick={() => void leave(() => (start != null ? onClose() : setForm(null)))}>Cancel</Button><Button variant="primary" loading={busy} onClick={() => void save()}>Save prompt</Button></>
        : <Button variant="primary" icon="plus" onClick={() => edit(empty())}>New prompt</Button>}>
      {form ? (
        <form className="kcg-ask-form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <label>Name<input ref={title} className="kfield" value={form.title} maxLength={120} placeholder="Prepare me for a call" onChange={(e) => setForm({ ...form, title: e.target.value })} /></label>
          <label>What to ask<textarea ref={text} className="kfield" rows={5} value={form.text} maxLength={4000} onChange={(e) => setForm({ ...form, text: e.target.value })}
            onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void save(); } }} /></label>
          <p className="kcg-ask-hint">Write <code>{"{{name}}"}</code> where the record on screen should go. <button type="button" onClick={() => { const el = text.current, a = el?.selectionStart ?? form.text.length, b = el?.selectionEnd ?? a; setForm({ ...form, text: `${form.text.slice(0, a)}{{name}}${form.text.slice(b)}` }); window.setTimeout(() => { el?.focus(); el?.setSelectionRange(a + 8, a + 8); }, 0); }}>Put it in</button></p>
          <Toggle checked={form.shared} onChange={(shared) => setForm({ ...form, shared })} label="Share with the team" description="Everyone in this workspace can use it. Only you and admins can change it." />
          {error && <p role="alert" className="kcg-ask-bad">{error}</p>}
          <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
        </form>
      ) : !prompts.loaded ? (prompts.state === "error" ? <p className="kcg-ask-hint">{prompts.error} <button type="button" onClick={prompts.reload}>Try again</button></p> : <Skeleton rows={4} label="Loading your prompts" />)
        : !prompts.all.length ? <p className="kcg-ask-hint">No saved prompts yet. Save a question you ask often, and it’s one “/” away.</p>
        : <ul className="kcg-ask-manage">{prompts.all.map((p) => (
            <li key={p.id}>
              <button type="button" className="kcg-ask-use" onClick={() => { onUse(p); onClose(); }}><b>{p.title}</b><span>{p.text}</span></button>
              <span className="kcg-ask-who">{p.shared ? "Shared" : "Only you"}</span>
              {prompts.mayChange(p) && <><IconButton size="sm" icon="pen" label={`Edit ${p.title}`} onClick={() => edit({ id: p.id, title: p.title, text: p.text, shared: p.shared })} /><IconButton size="sm" icon="trash" tone="danger" label={`Delete ${p.title}`} onClick={() => prompts.remove(p)} /></>}
            </li>))}</ul>}
    </Sheet>
  );
}
