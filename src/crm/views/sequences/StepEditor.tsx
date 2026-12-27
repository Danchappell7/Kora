/* ============================================================
   KANBO CRM — a sequence's emails as one flow, top to bottom, with the
   waits between them. Beside it, each email as a real person would get
   it, the day it would go, and a test to yourself.
   ============================================================ */
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import type { EmailTemplate, Enrollment, Sequence, SequenceSettings, SequenceStep } from "../../../../supabase/functions/_shared/crm/types";
import { MAX_DELAY_DAYS, MAX_STEPS, previewSchedule, stepProgress, type SequenceProblem } from "../../../../supabase/functions/_shared/crm/sequence";
import { useToast } from "../../../components/Toast";
import { useCrm, useSide } from "../../data/store";
import { Menu, selectWords, TokenField } from "../../kit";
import { footerLine } from "../email/Composer";
import { mailChanged } from "../email/drafts";
import { go } from "../../router";
import { emailsOf, errorText, SETUP_LINE, whenLabel } from "../email/lib";
import { EmailPreview, Fallbacks, sendingMailboxes, signatureFor } from "../email/parts";
import { fillHtml, isFormatted, paragraphs, withWords } from "../email/rich";
import { PreviewAs, TEMPLATES_KEY, usePreviewPerson } from "../email/Templates";
import { missingTokens, plainTokens, renderTokens, tokenLabel, useTokenScope, withFallback, writingTokens } from "../email/tokens";
import { Button, Icon, IconButton, Toggle } from "../email/ui";
import { WordsField } from "../email/WordsField";
import { endsAt, mergeSteps, percent, stepId, subjectOf, type StepEnds } from "./model";

/** A [gap] in the writing to go to: its words get selected, ready to type over. */
export interface Blank { step: number; text: string; at: number }

export interface StepEditorProps {
  sequence: Sequence; steps: SequenceStep[]; settings: SequenceSettings; enrollments: Enrollment[]; readOnly: boolean; problems: SequenceProblem[];
  onChange(steps: SequenceStep[]): void; blank?: Blank | null;
}
export function StepEditor({ sequence, steps, settings, enrollments, readOnly, problems, onChange, blank }: StepEditorProps) {
  const crm = useCrm();
  const toast = useToast();
  const [at, setAt] = useState(0);
  const sel = Math.min(at, Math.max(0, steps.length - 1));
  const person = usePreviewPerson();
  const tokens = useMemo(() => writingTokens(crm, person.objectId), [crm, person.objectId]);
  const progress = useMemo(() => new Map(stepProgress(sequence, enrollments).map((p) => [p.stepId, p])), [sequence, enrollments]);
  const root = useRef<HTMLDivElement>(null);
  const focusNew = useRef<string | null>(null);

  const patch = (i: number, p: Partial<SequenceStep>) => onChange(steps.map((s, n) => (n === i ? { ...s, ...p } : s)));
  const insert = (i: number, s?: SequenceStep) => {
    const fresh: SequenceStep = s ?? { id: stepId(), delayDays: i === 0 ? 0 : 3, subject: "", body: "", reply: i > 0 };
    onChange([...steps.slice(0, i), fresh, ...steps.slice(i)]);
    focusNew.current = fresh.id; setAt(i);
  };
  const remove = (i: number) => {
    const gone = steps[i], before = steps, after = steps.filter((_, n) => n !== i).map((s, n) => (n === 0 ? { ...s, reply: false } : s));
    onChange(after);
    setAt(Math.max(0, i - 1));
    // (it goes back among whatever has changed around it since)
    if (gone.body.trim() || gone.subject.trim()) toast.action(`Email ${i + 1} deleted`, "Undo", () => put.current((now) => mergeSteps(after, before, now)), {});
  };
  const useTemplate = (i: number, t: EmailTemplate) => {
    const was = steps[i], own = i === 0 || !was.reply;
    patch(i, { body: t.body, html: t.html ?? null, ...(own && t.subject.trim() ? { subject: t.subject } : {}) });
    if (was.body.trim() || (own && was.subject.trim())) toast.action(`“${t.name}” is in email ${i + 1} now`, "Undo", () => put.current((now) => now.map((x) => (x.id === was.id ? { ...x, subject: was.subject, body: was.body, html: was.html ?? null } : x))), {});
  };
  // an Undo works on the emails as they are by then
  const put = useRef<(f: (now: SequenceStep[]) => SequenceStep[]) => void>(() => {});
  put.current = (f) => onChange(f(steps));
  const move = (i: number, by: number) => {
    const next = [...steps]; const [s] = next.splice(i, 1); next.splice(i + by, 0, s);
    onChange(next.map((x, n) => (n === 0 ? { ...x, reply: false } : x))); setAt(i + by);
  };
  useEffect(() => {
    if (!blank) return;
    setAt(blank.step);
    const card = root.current?.querySelectorAll<HTMLElement>(".kce-sq-step")[blank.step];
    if (selectWords(card, blank.text)) card!.scrollIntoView?.({ block: "nearest" });
  }, [blank]);
  // a new email is ready to write in at once
  useEffect(() => {
    if (!focusNew.current) return;
    const card = root.current?.querySelector<HTMLElement>(`[data-step="${focusNew.current}"]`);
    focusNew.current = null;
    card?.scrollIntoView?.({ block: "nearest" });
    card?.querySelector<HTMLElement>('input:not([type="number"]):not([type="checkbox"]), textarea, [contenteditable="true"]')?.focus();
  }, [steps]);

  return (
    <div className="kce-sq-edit" ref={root}>
      <div className="kce-sq-flow">
        <p className="kce-sq-end"><Icon name="user" size={13} sw={1.75} />Someone is added</p>
        {steps.map((s, i) => (
          <Fragment key={s.id}>
            <Wait step={s} index={i} settings={settings} readOnly={readOnly} canAdd={steps.length < MAX_STEPS} onDays={(delayDays) => patch(i, { delayDays })} onInsert={() => insert(i)} />
            <section className="kce-sq-step" data-step={s.id} data-on={i === sel || undefined} aria-label={`Email ${i + 1}`} onFocusCapture={() => setAt(i)} onClick={() => setAt(i)}>
              <header>
                <span className="kce-sq-n kce-num" aria-hidden="true">{i + 1}</span>
                <h3>Email {i + 1}</h3>
                <StepResults p={progress.get(s.id)} ends={endsAt(enrollments, i)} />
                {!readOnly && <StepMenu index={i} count={steps.length} onMove={(by) => move(i, by)} onCopy={() => insert(i + 1, { ...s, id: stepId() })} onRemove={() => remove(i)} />}
              </header>
              {i > 0 && <Toggle checked={s.reply} disabled={readOnly} onChange={(reply) => patch(i, { reply })} label="Reply in the same conversation" description={s.reply ? `Arrives under “${plainTokens(subjectOf(steps, i), tokens) || "the first email"}”.` : "Arrives as a new email with its own subject."} />}
              {(i === 0 || !s.reply) && <div className="kce-field"><span>Subject</span><TokenField label={`Subject of email ${i + 1}`} value={s.subject} disabled={readOnly} onChange={(subject) => patch(i, { subject })} tokens={tokens} placeholder="What it's about" /></div>}
              <div className="kce-field"><span className="kce-sq-msg">Message{!readOnly && <UseTemplate index={i} onUse={(t) => useTemplate(i, t)} />}</span><WordsField label={`Text of email ${i + 1}`} words={s} disabled={readOnly} onWords={(w) => patch(i, w)} tokens={tokens} rows={Math.min(14, Math.max(6, s.body.split("\n").length + 1))} placeholder="Type { to add their name, company or anything else you keep." /></div>
              {problems.filter((p) => p.stepId === s.id).map((p) => <p key={p.field} className="kce-field-error">{p.message}</p>)}
            </section>
          </Fragment>
        ))}
        {!readOnly && steps.length < MAX_STEPS && <div className="kce-sq-add"><Button icon="plus" onClick={() => insert(steps.length)}>{steps.length ? "Add an email" : "Add the first email"}</Button></div>}
        {steps.length > 0 && <p className="kce-sq-end"><Icon name="flag" size={13} sw={1.75} />Finished. Anyone who replies{settings.exitOnMeeting ? " or books a meeting" : ""} stops before here.</p>}
      </div>
      {steps.length > 0 && <StepPreview steps={steps} index={sel} onIndex={setAt} settings={settings} person={person} tokens={tokens}
        onSay={readOnly ? undefined : (path, words) => { let first = sel; while (first > 0 && steps[first].reply) first--; onChange(steps.map((s, n) => (n === sel || n === first ? { ...s, subject: withFallback(s.subject, path, words), ...(n === sel ? withWords(s, path, words) : {}) } : s))); }} />}
    </div>
  );
}

function Wait({ step, index, settings, readOnly, canAdd, onDays, onInsert }: { step: SequenceStep; index: number; settings: SequenceSettings; readOnly: boolean; canAdd: boolean; onDays(n: number): void; onInsert(): void }) {
  const [text, setText] = useState(String(step.delayDays));
  useEffect(() => setText(String(step.delayDays)), [step.delayDays]);
  const commit = () => { const n = Math.round(Number(text)); const ok = Number.isFinite(n) ? Math.min(MAX_DELAY_DAYS, Math.max(0, n)) : step.delayDays; setText(String(ok)); if (ok !== step.delayDays) onDays(ok); };
  const unit = `${settings.businessDays ? "working " : ""}day${step.delayDays === 1 ? "" : "s"}`;
  return (
    <div className="kce-sq-wait">
      <Icon name="clock" size={13} sw={1.75} />
      <label>{index === 0 ? "Goes" : "Wait"} <input type="number" className="kfield" data-size="sm" min={0} max={MAX_DELAY_DAYS} inputMode="numeric" value={text} disabled={readOnly} aria-label={index === 0 ? "Days before the first email" : `Days to wait before email ${index + 1}`}
        onChange={(e) => { setText(e.target.value); const n = Number(e.target.value); if (e.target.value !== "" && Number.isInteger(n) && n >= 0 && n <= MAX_DELAY_DAYS) onDays(n); }} onBlur={commit} /> {unit}{index === 0 ? " after they're added" : ""}</label>
      {step.delayDays === 0 && <span className="kce-quiet">{index === 0 ? "Straight away, inside sending hours" : "Straight after the one before"}</span>}
      {!readOnly && canAdd && <IconButton size="sm" icon="plus" label={`Add an email before email ${index + 1}`} onClick={onInsert} />}
    </div>
  );
}
function StepResults({ p, ends }: { p: ReturnType<typeof stepProgress>[number] | undefined; ends: StepEnds }) {
  if (!p || (!p.sent && !p.waiting)) return <span className="kce-grow" />;
  return <span className="kce-sq-res kce-grow">{p.sent > 0 && <><b className="kce-num">{p.sent}</b> sent</>}{p.waiting > 0 && <> <b className="kce-num">{p.waiting}</b> waiting</>}{p.sent > 0 && <> <b className="kce-num">{p.replied}</b> replied ({percent(p.replied / p.sent)})</>}
    {ends.meetings > 0 && <> <b className="kce-num">{ends.meetings}</b> {ends.meetings === 1 ? "meeting" : "meetings"}</>}{ends.bounced > 0 && <> <b className="kce-num">{ends.bounced}</b> bounced</>}{ends.unsubscribed > 0 && <> <b className="kce-num">{ends.unsubscribed}</b> unsubscribed</>}</span>;
}
function StepMenu({ index, count, onMove, onCopy, onRemove }: { index: number; count: number; onMove(by: number): void; onCopy(): void; onRemove(): void }) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (<>
    <IconButton ref={anchor} size="sm" icon="more" label={`More for email ${index + 1}`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)} />
    <Menu anchorRef={anchor} open={open} onClose={() => setOpen(false)} align="end" label={`Email ${index + 1}`} items={[
      { id: "up", label: "Move earlier", disabled: index === 0, onSelect: () => onMove(-1) }, { id: "down", label: "Move later", disabled: index === count - 1, onSelect: () => onMove(1) },
      { id: "copy", label: "Make a copy after this", icon: "copy", disabled: count >= MAX_STEPS, onSelect: onCopy }, { id: "delete", label: "Delete", icon: "trash", danger: true, divider: true, onSelect: onRemove },
    ]} />
  </>);
}

/** One of your email templates, put into this email. */
function UseTemplate({ index, onUse }: { index: number; onUse(t: EmailTemplate): void }) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const list = useSide<EmailTemplate[]>(TEMPLATES_KEY, (b) => b.emailTemplates());
  const all = useMemo(() => [...(list.data ?? [])].sort((a, b) => a.name.localeCompare(b.name)), [list.data]);
  const items = [
    ...all.map((t) => ({ id: t.id, label: t.name, hint: t.shared ? undefined : "Only you", icon: "notes", onSelect: () => onUse(t) })),
    ...(all.length ? [] : list.state === "loading" ? [{ id: "none", label: "Loading…", disabled: true }] : list.state === "error" ? [{ id: "retry", label: "They didn't load. Try again", icon: "refresh", onSelect: list.reload }] : [{ id: "none", label: "No templates yet", disabled: true }]),
    { id: "all", label: "See your templates", icon: "arrowRight", divider: true, onSelect: () => go({ page: "emails", tab: "templates" }) },
  ];
  return (<>
    <button ref={anchor} type="button" className="kce-link" aria-label={`Use a template in email ${index + 1}`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>Use a template</button>
    <Menu anchorRef={anchor} open={open} onClose={() => setOpen(false)} align="end" label="Templates" items={items} width={280} />
  </>);
}

function StepPreview({ steps, index, onIndex, settings, person, tokens, onSay }: {
  steps: SequenceStep[]; index: number; onIndex(i: number): void; settings: SequenceSettings; person: ReturnType<typeof usePreviewPerson>; tokens: { token: string; label: string }[]; onSay?(path: string, words: string): void;
}) {
  const crm = useCrm();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const step = steps[index];
  const subject = subjectOf(steps, index);
  const records = useMemo(() => (person.record ? [person.record] : []), [person.record]);
  const { scope } = useTokenScope(records, [subject, step.body]);
  const sc = scope(person.record);
  const missing = person.record ? missingTokens([subject, step.body], sc) : [];
  const box = sendingMailboxes(crm)[0];
  const footer = footerLine(crm.settings);
  const day = Math.floor(Date.now() / 60_000);
  const when = useMemo(() => previewSchedule(steps, settings, new Date()), [steps, settings, day]); // eslint-disable-line react-hooks/exhaustive-deps
  const test = async () => {
    if (!box) return;
    setBusy(true);
    try {
      await crm.backend.sendEmail({ mailboxId: box.id, to: [crm.me.email || box.address], subject: `Test: ${renderTokens(subject, sc).text || "no subject"}`, body: [renderTokens(step.body, sc).text, footer].filter(Boolean).join("\n\n"), ...(isFormatted(step.html) ? { html: `${fillHtml(step.html!, sc)}${paragraphs(footer)}` } : {}) });
      toast.success(`Email ${index + 1} is on its way to ${crm.me.email || box.address}`);
      mailChanged();
    } catch (e) { toast.error(errorText(e, "The test didn't send. Try again.")); }
    finally { setBusy(false); }
  };
  return (
    <aside className="kce-sq-preview" aria-label="Preview">
      <div className="kce-sq-pick" role="group" aria-label="Which email">
        {steps.map((s, i) => <button key={s.id} type="button" className="kce-sq-dot kce-num" aria-pressed={i === index} aria-label={`Preview email ${i + 1}`} onClick={() => onIndex(i)}>{i + 1}</button>)}
        <span className="kce-grow" />
        <span className="kce-quiet">{when[index] && <>Added now, it goes {whenLabel(when[index])}</>}</span>
      </div>
      <PreviewAs id={person.id} objectId={person.objectId} onPick={person.setId} />
      <EmailPreview subject={subject} body={step.body} html={step.html} scope={sc} from={box?.address} to={person.record ? emailsOf(crm, person.record)[0] ?? `${person.record.name} (no email address)` : "Nobody yet"} signature={box ? signatureFor(box) : null} footer={footer} />
      {onSay && <Fallbacks paths={missing} label={(p) => tokenLabel(p, tokens)} who={person.record?.name} onSet={onSay} />}
      <Button size="sm" icon="send" loading={busy} disabled={!crm.functions || !box || !step.body.trim()} title={!crm.functions ? SETUP_LINE : !box ? "Connect a mailbox first" : undefined} onClick={() => void test()}>Send me a test</Button>
    </aside>
  );
}
