/* ============================================================
   KANBO CRM — Ask beside the page. The same chat as the Ask page, in a
   column that leaves the page usable: open a record, tick rows or go
   somewhere else and the panel stays, and "About" follows what's on
   screen. On a phone it covers the page. There's only ever one: opening
   it again hands the new question to the one that's there.
   ============================================================ */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MutableRefObject } from "react";
import { createPortal } from "react-dom";
import type { AskContext, Id } from "../../../../supabase/functions/_shared/crm/types";
import { IconButton } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import { useFocusTrap } from "../../../hooks/useFocusTrap";
import { useMediaQuery } from "../../../hooks/useMediaQuery";
import { PHONE } from "../../../lib/breakpoints";
import { useCrm } from "../../data/store";
import { currentRoute, go, useCrmRoute } from "../../router";
import { useOverlays } from "../../shell/overlays";
import { askNext } from "../../shell/prefs";
import { ChatList } from "./ChatList";
import { contextOf, knows, sameContext } from "./context";
import { Conversation } from "./Conversation";
import { useAskList, useAskStore, useChat } from "./session";
import "./ask.css";

export interface AskPanelProps { context?: AskContext | null; question?: string; chatId?: Id; onClose(): void }
type Ask = Omit<AskPanelProps, "onClose">;
/** The panel that's open, if one is: takes over what the next one was opened for. */
let taken: ((q: Ask) => void) | null = null;

export function AskPanel(props: AskPanelProps): JSX.Element | null {
  const [mine, setMine] = useState(false);
  const first = useRef(props);
  useLayoutEffect(() => {
    const { question, chatId, onClose } = first.current;
    // the page itself is Ask: nothing to put beside it
    if (currentRoute().page === "ask") { if (chatId) go({ page: "ask", id: chatId }); if (question) askNext(question); else document.querySelector<HTMLElement>(".kcg-ask-field textarea")?.focus(); onClose(); return; }
    if (taken) { taken(first.current); onClose(); return; }
    setMine(true);
  }, []);
  return mine ? <Panel {...props} /> : null;
}

function Panel({ context: given = null, question, chatId, onClose }: AskPanelProps) {
  const crm = useCrm();
  const overlays = useOverlays();
  const toast = useToast();
  const route = useCrmRoute();
  const store = useAskStore();
  const { current: chat } = useAskList(store);
  const { id, turns, title } = useChat(chat);
  const phone = useMediaQuery(PHONE);
  const [list, setList] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null), root = useRef<HTMLElement | null>(null);
  const trap: MutableRefObject<HTMLElement | null> = useFocusTrap<HTMLElement>(phone, onClose, { fieldEscape: "dialog" });
  const hold = useCallback((el: HTMLElement | null) => { root.current = el; trap.current = el; }, [trap]);

  /* ---- what "this" is: what it was opened for, then whatever's on screen as that changes ---- */
  const look = useCallback((): AskContext => {
    const own = (overlays as { askContext?(): AskContext }).askContext?.();
    const seen = contextOf(crm, currentRoute(), overlays.target());
    return own && knows(own) ? own : seen;
  }, [crm, overlays]);
  const seen = useRef<AskContext | null>(null);
  if (!seen.current) seen.current = look();
  const [context, setContext] = useState<AskContext | null>(() => (knows(given) ? given : seen.current));
  const lookRef = useRef(look); lookRef.current = look;
  useEffect(() => {
    let timers: number[] = [];
    const check = () => { const now = lookRef.current(); if (!sameContext(now, seen.current)) { seen.current = now; setContext(now); } };
    // a press or a key may open a record or tick a row: look again once it has
    const soon = () => { timers.forEach((t) => window.clearTimeout(t)); timers = [30, 250].map((ms) => window.setTimeout(check, ms)); };
    soon();
    window.addEventListener("click", soon, true); window.addEventListener("keyup", soon, true);
    return () => { timers.forEach((t) => window.clearTimeout(t)); window.removeEventListener("click", soon, true); window.removeEventListener("keyup", soon, true); };
  }, [route]);
  useEffect(() => { if (route.page === "ask") onClose(); }, [route.page, onClose]);

  const take = useCallback((q: Ask) => {
    setList(false);
    if (q.chatId) store.open(q.chatId);
    const about = knows(q.context) ? q.context! : lookRef.current();
    setContext(about);
    const c = store.get().current;
    if (q.question?.trim() && !(crm.ai && c.ask(q.question, about))) c.setDraft(q.question.trim());
    window.setTimeout(() => input.current?.focus({ preventScroll: true }), 0);
  }, [store, crm.ai]);
  const takeRef = useRef(take); takeRef.current = take;
  // (in the layout phase, so that one panel taking another's place never finds the old one still answering)
  useLayoutEffect(() => {
    const mine = (q: Ask) => { const here = root.current?.contains(document.activeElement); if (here && !q.question && !q.chatId) onCloseRef.current(); else takeRef.current(q); };
    taken = mine;
    return () => { if (taken === mine) taken = null; };
  }, []);
  const start = useRef(false);
  useEffect(() => {
    if (!start.current) { start.current = true; takeRef.current({ context: given ?? undefined, question, chatId }); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  /* the keyboard goes back to where it was */
  const onCloseRef = useRef(onClose); onCloseRef.current = onClose;
  const back = useRef(typeof document === "undefined" ? null : document.activeElement);
  useEffect(() => () => { const el = back.current as HTMLElement | null; window.setTimeout(() => { if (el?.isConnected && (!document.activeElement || document.activeElement === document.body)) el.focus?.({ preventScroll: true }); }, 0); }, []);

  const fresh = () => {
    const was = chat, unsaved = !chat.get().id && chat.get().turns.length > 0;
    setList(false); store.fresh();
    window.setTimeout(() => input.current?.focus(), 0);
    if (unsaved) toast.action("Started a new chat.", "Undo", () => store.back(was));
  };
  const wholePage = () => { chat.setContext(context); go({ page: "ask", ...(id ? { id } : {}) }); onClose(); };
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== "Escape" || e.defaultPrevented || !e.currentTarget.contains(e.target as Node)) return;
    e.preventDefault(); e.stopPropagation();
    if (list) { setList(false); window.setTimeout(() => input.current?.focus(), 0); } else onClose();
  };
  const stage = phone ? null : document.querySelector(".kcs-stage");
  return createPortal(
    <aside ref={hold} className="kcg-ask-panel" data-phone={phone || undefined} data-loose={!stage || undefined} {...(phone ? { role: "dialog", "aria-modal": true } : {})} aria-label="Ask Kanbo" onKeyDown={onKeyDown}>
      <header className="kcg-ask-panel-h">
        <h2 title={list ? undefined : title || undefined}>{list ? "Your chats" : title || "Ask Kanbo"}</h2>
        {(turns.length > 0 || list || !!id) && <IconButton size="sm" icon="plus" label="New chat" onClick={fresh} />}
        <IconButton size="sm" icon="clock" label="Your chats" pressed={list} onClick={() => setList((x) => !x)} />
        <IconButton size="sm" icon="arrowUpRight" label="Open as a page" onClick={wholePage} />
        <IconButton size="sm" icon="x" label="Close" onClick={onClose} />
      </header>
      {list ? <ChatList store={store} openId={id} autoFocus onOpen={(x) => { store.open(x); setList(false); window.setTimeout(() => input.current?.focus({ preventScroll: true }), 0); }} />
        : <Conversation chat={chat} context={context} onContext={setContext} input={input} narrow onEscape={onClose} onGo={phone ? onClose : undefined} onNew={fresh} onRetryLoad={() => store.retry(chat)} />}
    </aside>, stage ?? document.body);
}
export default AskPanel;
