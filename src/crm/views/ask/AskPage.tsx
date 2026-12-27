/* ============================================================
   KANBO CRM — Ask Kanbo: questions about the CRM in plain words, with the
   chats you've had beside it. Each saved chat has its own address.
   ============================================================ */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button, IconButton, Sheet } from "../../../components/primitives";
import { Icon } from "../../../components/primitives/Icon";
import { useToast } from "../../../components/Toast";
import { useMediaQuery } from "../../../hooks/useMediaQuery";
import type { CrmRoute } from "../../contracts";
import { useCrm } from "../../data/store";
import { CrmPage } from "../../kit";
import { go } from "../../router";
import { ASK_EVENT, takeAsk } from "../../shell/prefs";
import { ChatList } from "./ChatList";
import { Conversation } from "./Conversation";
import { useAskList, useAskStore, useChat } from "./session";
import "./ask.css";

export interface AskPageProps { route: Extract<CrmRoute, { page: "ask" }> }

export function AskPage({ route }: AskPageProps) {
  const crm = useCrm();
  const toast = useToast();
  const store = useAskStore();
  const { current: chat, rows, state } = useAskList(store);
  const { id, turns, context } = useChat(chat);
  const wide = useMediaQuery("(min-width: 1080px)");
  const [list, setList] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);

  /* the address and the chat on screen keep in step, whichever moves first */
  const asked = useRef<string | undefined | null>(null);
  useLayoutEffect(() => {
    if (asked.current !== route.id) {
      asked.current = route.id;
      if (route.id && route.id !== id) { store.open(route.id); return; }
    }
    if ((id ?? undefined) !== route.id) { asked.current = id ?? undefined; go({ page: "ask", ...(id ? { id } : {}) }, { replace: true }); }
  }, [route.id, id, store]);
  useEffect(() => { void store.load(); }, [store]);

  /* a question sent over from ⌘K: asked at once, or left in the box if that can't be */
  const live = useRef({ chat, ready: crm.ai }); live.current = { chat, ready: crm.ai };
  useEffect(() => {
    const take = () => { const q = takeAsk(), now = live.current; if (q && !(now.ready && now.chat.ask(q, null))) { now.chat.setDraft(q); input.current?.focus(); } };
    take();
    window.addEventListener(ASK_EVENT, take);
    return () => window.removeEventListener(ASK_EVENT, take);
  }, []);
  useEffect(() => { if (window.matchMedia?.("(pointer: fine)")?.matches) input.current?.focus({ preventScroll: true }); }, [chat]);

  const fresh = useCallback(() => {
    store.fresh();
    // a step of its own, so Back goes to the chat you were in
    if (route.id) { asked.current = undefined; go({ page: "ask" }); }
    window.setTimeout(() => input.current?.focus(), 0);
    // one that's saved is in the list; one that isn't would be gone
    if (!chat.get().id && chat.get().turns.length) toast.action("Started a new chat.", "Undo", () => store.back(chat));
  }, [store, chat, toast, route.id]);
  const any = rows.length > 0 || state === "error";

  return (
    <CrmPage title="Ask Kanbo" icon={<Icon name="kanbo" size={16} sw={1.75} />} fill actions={<>
      {any && !wide && <IconButton icon="clock" label="Your chats" aria-haspopup="dialog" onClick={() => setList(true)} />}
      {(turns.length > 0 || id) && <Button icon="plus" onClick={fresh}>New chat</Button>}
    </>}>
      <div className="kcg-askpage">
        {any && wide && <aside className="kcg-askpage-side" aria-label="Your chats"><ChatList store={store} openId={id} /></aside>}
        <Conversation chat={chat} context={context} onContext={chat.setContext} input={input} onNew={fresh} onRetryLoad={() => store.retry(chat)} />
      </div>
      <Sheet open={list && !wide} onClose={() => setList(false)} label="Your chats" title="Your chats" side="right" width={360}>
        <ChatList store={store} openId={id} onOpen={(x) => { setList(false); go({ page: "ask", id: x }); }} />
      </Sheet>
    </CrmPage>
  );
}
export default AskPage;
