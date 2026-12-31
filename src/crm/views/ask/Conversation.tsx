/* ============================================================
   KANBO CRM — a chat with Ask, as the page and the panel both show it:
   the questions and answers, what it suggests doing, and the box. Nothing
   it suggests happens until someone presses the button.
   ============================================================ */
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import type { AskContext, Id } from "../../../../supabase/functions/_shared/crm/types";
import { AiFlag, AiMark, Button, EmptyState, IconButton, Vellum } from "../../../components/primitives";
import { Icon } from "../../../components/primitives/Icon";
import { useToast } from "../../../components/Toast";
import { aiOff } from "../../data/backend";
import { useCrm } from "../../data/store";
import { RecordChip, Skeleton } from "../../kit";
import { useOverlays } from "../../shell/overlays";
import { ActionCard } from "./ActionCard";
import { fillPrompt, NAME_TOKEN, useAbout } from "./context";
import { crmTarget, ThingLink } from "./links";
import { forCopying, linkedIn, Markdown } from "./markdown";
import { promptItems, PromptList, PromptsSheet, usePrompts, type PromptItem, type PromptPick } from "./prompts";
import { useChat, type Chat, type Turn, type WebSource } from "./session";
import { suggestions, suggestionsAbout } from "./suggestions";
import "./ask.css";

const MAX = 4000;

export interface ConversationProps {
  chat: Chat; /** what a question sent now is about */ context: AskContext | null; onContext(c: AskContext | null): void;
  input: RefObject<HTMLTextAreaElement>; /** beside a page: tighter */ narrow?: boolean;
  /** Escape in an empty moment (the panel closes) */ onEscape?(): void; /** a link in an answer was followed */ onGo?(): void;
  onNew(): void; onRetryLoad(): void;
}
export function Conversation({ chat, context, onContext, input, narrow, onEscape, onGo, onNew, onRetryLoad }: ConversationProps) {
  const crm = useCrm();
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const { turns, busy, draft: text, load, problem, unsaved } = useChat(chat);
  const off = aiOff(crm), ready = !off;
  const end = useRef<HTMLDivElement>(null);
  const about = useAbout(context);
  const ideas = useMemo(() => (about && context ? [...suggestionsAbout(crm, about, context), ...suggestions(crm)].slice(0, narrow ? 4 : 6) : suggestions(crm).slice(0, narrow ? 4 : 6)), [crm, about, context, narrow]);
  const setText = chat.setDraft;

  /* the box grows with what's typed */
  useLayoutEffect(() => { const el = input.current; if (!el) return; el.style.height = "auto"; el.style.height = `${Math.min(200, el.scrollHeight)}px`; }, [text, input, load]);
  /* a question goes to the foot; an answer is read from its top */
  const count = useRef(turns.length), shown = useRef(chat);
  useEffect(() => {
    const last = turns[turns.length - 1], other = shown.current !== chat || count.current === 0, grew = turns.length > count.current;
    shown.current = chat; count.current = turns.length;
    if (!last || (!grew && !other)) return;
    if (last.role === "user" || other) end.current?.scrollIntoView?.({ block: "end" });
    else document.getElementById(`kcg-${last.id}`)?.scrollIntoView?.({ block: "nearest" });
  }, [turns, chat]);
  useEffect(() => { if (count.current) end.current?.scrollIntoView?.({ block: "end" }); }, []);

  /* ---- saved prompts ---- */
  const prompts = usePrompts();
  const [byButton, setByButton] = useState(false), [shut, setShut] = useState(false), [at, setAt] = useState(0), [sheet, setSheet] = useState<{ start?: string | null } | null>(null), [fill, setFill] = useState(false);
  const slash = /^\/[^\n]*$/.test(text), listOpen = ready && load === "ready" && ((slash && !shut) || byButton), query = slash ? text.slice(1).trim() : "";
  const items = useMemo(() => (listOpen ? promptItems(prompts, query, slash ? "" : text.trim()) : []), [listOpen, prompts, query, slash, text]);
  // a teammate may have shared one since
  const { reload } = prompts;
  useEffect(() => { if (listOpen) reload(); }, [listOpen, reload]);
  const on = Math.min(at, Math.max(0, items.length - 1));
  useEffect(() => { setAt(0); }, [query]);
  useEffect(() => { if (!slash) setShut(false); }, [slash]);
  const caret = (from: number, to = from) => window.setTimeout(() => { const el = input.current; el?.focus({ preventScroll: true }); el?.setSelectionRange(from, to); }, 0);
  /** {{name}} with nothing on screen to take it from: the person fills it in, and it's already selected. */
  const askForName = (t: string) => { const m = NAME_TOKEN.exec(t); if (!m) return false; setFill(true); caret(m.index, m.index + m[0].length); return true; };
  const use = (p: PromptPick) => {
    const typed = slash ? "" : text.trim(), next = `${typed ? `${typed}\n` : ""}${fillPrompt(p.text, about?.name)}`.slice(0, MAX);
    setByButton(false); setText(next);
    if (!askForName(next)) caret(next.length);
  };
  const pick = (x: PromptItem | undefined) => {
    if (!x) return;
    if (x.kind !== "do") { use(x.prompt); return; }
    setByButton(false); if (slash) setText("");
    setSheet({ start: x.id === "new" ? (slash ? "" : text.trim()) : null });
  };

  const send = useCallback((q: string) => {
    if (!ready) return;
    const full = fillPrompt(q, about?.name);
    if (askForName(full)) { setText(full); return; }
    if (chat.ask(full, context)) { setFill(false); input.current?.focus({ preventScroll: true }); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat, ready, context, about?.name]);
  const lastQuestion = [...turns].reverse().find((t) => t.role === "user")?.text;
  const last = turns[turns.length - 1], waiting = !busy && last?.role === "user";

  if (load === "gone") return <div className="kcg-ask"><EmptyState title="That chat isn’t there any more" body="It may have been deleted, or it belongs to someone else. Chats can only be seen by the person who had them." action={<Button variant="primary" onClick={onNew}>Start a new chat</Button>} /></div>;
  if (load === "error") return <div className="kcg-ask"><EmptyState title="This chat didn’t open" body={problem ?? "Check your connection and try again."} action={<Button onClick={onRetryLoad}>Try again</Button>} /></div>;
  return (
    <div className="kcg-ask" data-narrow={narrow || undefined}>
      <div className="kcg-ask-scroll">
        <div className="kcg-ask-in">
          {load === "loading" ? <Skeleton rows={5} kind="text" label="Opening the chat" /> : turns.length === 0 ? (
            <div className="kcg-ask-start">
              <AiMark size={16} />
              <h2>{about && narrow ? "Ask about this" : "What do you want to know?"}</h2>
              <p>{ready ? "Ask about your records, notes, emails and tasks. Kanbo only sees what you can see, and never changes anything until you say so." : `${off} Then you can ask things like these.`}</p>
              <ul>{ideas.map((q) => <li key={q}>{ready ? <button type="button" onClick={() => send(q)}><span>{q}</span><Icon name="arrowRight" size={14} /></button> : <span>{q}</span>}</li>)}</ul>
            </div>
          ) : (
            <div role="log" aria-label="Your chat with Kanbo" aria-live="polite" aria-relevant="additions">
              {turns.map((t, i) => <TurnView key={t.id} turn={t} asked={t.role === "user" ? undefined : turns[i - 1]?.text} again={i === turns.length - 1 && !busy && ready} chat={chat} onGo={onGo} />)}
              {waiting && <div className="kcg-ask-a kcg-ask-fail"><p>This wasn’t answered.</p>{ready && <Button size="sm" variant="ghost" icon="refresh" onClick={chat.retry}>Ask it now</Button>}</div>}
            </div>
          )}
          {busy && <Thinking />}
          <div ref={end} />
        </div>
      </div>
      <form className="kcg-ask-box" onSubmit={(e) => { e.preventDefault(); send(text); }}>
        {off && turns.length > 0 && <p className="kcg-ask-off" role="note">{off}</p>}
        {unsaved && <p className="kcg-ask-off" role="status">This chat isn’t saved yet. {unsaved} <button type="button" onClick={chat.save}>Save it now</button></p>}
        {listOpen && <PromptList id={`${uid}p`} items={items} at={on} prompts={prompts} name={about?.name} query={query} onPick={pick} onHover={setAt} />}
        <div className="kcg-ask-field">
          {about && <span className="kcg-ask-about"><Icon name={about.kind === "meeting" ? "calendar" : about.kind === "report" ? "chart" : about.kind === "record" ? "eye" : "layers"} size={12} sw={1.75} /><span>About: <b>{about.label}</b></span>
            <button type="button" aria-label={`Don’t ask about ${about.label}`} onClick={() => { onContext(null); input.current?.focus(); }}><Icon name="x" size={12} sw={2} /></button></span>}
          <textarea ref={input} rows={1} value={text} maxLength={MAX} disabled={!ready || load !== "ready"} aria-label="Ask about your CRM" placeholder={!ready ? "Not switched on yet" : about && narrow ? "Ask about this, or anything else" : "Ask about your CRM"}
            aria-autocomplete="list" aria-controls={listOpen ? `${uid}p` : undefined} aria-activedescendant={listOpen && items.length ? `${uid}p-${on}` : undefined}
            onChange={(e) => { setText(e.target.value); setByButton(false); if (fill) setFill(NAME_TOKEN.test(e.target.value)); }} onBlur={() => setByButton(false)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (listOpen) {
                if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setAt((on + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length); return; }
                if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") { e.preventDefault(); pick(items[on]); return; }
                if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setByButton(false); setShut(true); return; }
              }
              if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(text); }
              else if (e.key === "Escape" && busy) { e.preventDefault(); e.stopPropagation(); chat.stop(); }
              else if (e.key === "Escape" && onEscape) { e.preventDefault(); e.stopPropagation(); onEscape(); }
              else if (e.key === "ArrowUp" && !text && lastQuestion) { e.preventDefault(); setText(lastQuestion); }
            }} />
          <div className="kcg-ask-row">
            <button type="button" className="kcg-ask-slash" aria-label="Saved prompts" data-tip="Saved prompts" disabled={!ready || load !== "ready"} aria-expanded={listOpen} onMouseDown={(e) => e.preventDefault()} onClick={() => { setShut(listOpen); setByButton(!listOpen); setAt(0); input.current?.focus(); }}><kbd aria-hidden="true">/</kbd>Prompts</button>
            <p className="kcg-ask-note" role={fill ? "status" : undefined}>{fill ? "Type a name where it says {{name}}." : text.length > MAX - 300 ? `${(MAX - text.length).toLocaleString("en-GB")} characters left` : narrow ? "Check anything important." : "Kanbo can get things wrong. Check anything important."}</p>
            {busy ? <Button type="button" onClick={() => { chat.stop(); input.current?.focus(); }}>Stop</Button>
              : <IconButton icon="send" label="Ask" type="submit" disabled={!ready || !text.trim() || load !== "ready"} />}
          </div>
        </div>
      </form>
      {sheet && <PromptsSheet prompts={prompts} start={sheet.start} onUse={use} onClose={() => { setSheet(null); }} />}
    </div>
  );
}

function Thinking() {
  const [slow, setSlow] = useState(false);
  useEffect(() => { const t = window.setTimeout(() => setSlow(true), 8000); return () => window.clearTimeout(t); }, []);
  return <p className="kcg-ask-wait" role="status"><AiMark size={14} thinking />{slow ? "Still looking. Bigger questions take a little longer." : "Looking through your CRM"}</p>;
}

function Sources({ from }: { from: WebSource[] }) {
  return (
    <section className="kcg-ask-src" aria-label="Pages on the web behind this answer">
      <h4>From the web</h4>
      <ol>{from.map((s) => <li key={s.url}><a href={s.url} target="_blank" rel="noreferrer noopener" title={s.url}><span>{s.title}</span><i>{new URL(s.url).hostname.replace(/^www\./, "")}</i></a></li>)}</ol>
    </section>
  );
}

const TurnView = memo(function TurnView({ turn: t, asked, again: mayAgain, chat, onGo }: { turn: Turn; /** the question this answers */ asked?: string; /** the last one, and nothing's on its way */ again: boolean; chat: Chat; onGo?(): void }) {
  const crm = useCrm();
  const overlays = useOverlays();
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  const records = useMemo(() => t.records ?? [], [t.records]);
  // a record the answer already links to isn't listed again under it
  const rest = useMemo(() => { const said = linkedIn(t.text); return records.filter((id) => !said.has(id)); }, [t.text, records]);
  const open = useCallback((id: Id) => { overlays.peekRecord(id, records.length > 1 && records.includes(id) ? records : undefined); onGo?.(); }, [overlays, records, onGo]);
  const again = mayAgain && <Button size="sm" variant="ghost" icon="refresh" onClick={chat.retry}>{t.error || t.stopped ? "Try again" : "Ask again"}</Button>;
  if (t.role === "user") return <div className="kcg-ask-q" id={`kcg-${t.id}`}><span className="kcg-ask-sr">You asked: </span><p>{t.text}</p></div>;
  if (t.error || t.stopped) return <div className="kcg-ask-a kcg-ask-fail" id={`kcg-${t.id}`}><p>{t.error ?? "Stopped."}</p>{again}</div>;
  const copy = async () => {
    try { await navigator.clipboard.writeText(forCopying(t.text) + (t.sources?.length ? `\n\n${t.sources.map((s) => `${s.title}: ${s.url}`).join("\n")}` : "")); setCopied(true); window.setTimeout(() => setCopied(false), 2000); }
    catch { toast.error("The browser didn't allow copying. Select the text instead."); }
  };
  const thing = (href: string, text: string): ReactNode => { const to = crmTarget(href); return to ? <ThingLink to={to} onGo={onGo}>{text}</ThingLink> : null; };
  return (
    <div className="kcg-ask-a" id={`kcg-${t.id}`}>
      <span className="kcg-ask-sr">Kanbo answered: </span>
      <Vellum flag={false}>
        <div className="kcg-md"><Markdown text={t.text} record={(id) => (records.includes(id) || crm.peek(id) ? <RecordChip id={id} onOpen={open} /> : null)} thing={thing} /></div>
        {rest.length > 0 && <div className="kcg-ask-chips kcg-ask-recs" role="group" aria-label="Records in this answer">{rest.map((id) => <RecordChip key={id} id={id} onOpen={open} />)}</div>}
        {!!t.sources?.length && <Sources from={t.sources} />}
      </Vellum>
      {t.actions?.map((a, i) => <ActionCard key={i} action={a.action} state={a.state} madeId={a.madeId} onChange={(p) => chat.setAction(t.id, i, p)} />)}
      <div className="kcg-ask-tools"><Button size="sm" variant="ghost" icon={copied ? "check" : "copy"} onClick={() => void copy()}>{copied ? "Copied" : "Copy"}</Button>{again}<AiFlag text={asked ? `Question: ${asked}\n\nAnswer: ${t.text}` : t.text} /></div>
    </div>
  );
});
