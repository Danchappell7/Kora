/* ============================================================
   KANBO CRM — the chats with Ask. One store for the page and the panel
   beside it, so both show the same chat as it goes. An answer is saved to
   the person's own chats as soon as it's in; what isn't saved yet (a
   question on its way, words still in the box) stays in this browser tab,
   so a reload loses nothing.
   ============================================================ */
import { useMemo, useSyncExternalStore } from "react";
import type { AskContext, ChatTurn, CrmChat, Id } from "../../../../supabase/functions/_shared/crm/types";
import type { AskAction, CrmBackend } from "../../data/backend";
import { CrmError } from "../../data/backend";
import { useCrm } from "../../data/store";
import { deleteSettled, deleteWaits, finishDeletes } from "./later";

export type ActionState = "waiting" | "done" | "dismissed";
export interface WebSource { title: string; url: string }
export interface Turn {
  id: string; role: "user" | "assistant"; text: string; at?: string;
  records?: Id[]; actions?: { action: AskAction; state: ActionState; /** what it made */ madeId?: Id }[];
  /** pages on the web it read */ sources?: WebSource[];
  /** it didn't work: what to say, and whether trying again could help */
  error?: string; stopped?: boolean;
}
export type ChatRow = Pick<CrmChat, "id" | "title" | "updatedAt">;
export interface ChatSnap {
  /** null until its first answer is saved */ id: Id | null; title: string; turns: Turn[]; busy: boolean; context: AskContext | null; /** in the box, not sent */ draft: string;
  load: "ready" | "loading" | "gone" | "error"; problem: string | null; /** the last save didn't work: what to say */ unsaved: string | null;
}
/** Enough for a question about the last few answers, without sending an afternoon's worth each time. */
const SEND = 20, KEEP = 200, MOST = 480_000, TITLE = 80;
let n = 0;
const newId = () => `t${Date.now().toString(36)}${(n++).toString(36)}`;
const words = (e: unknown, otherwise: string) => (e instanceof Error && e.message ? e.message : otherwise);
export const titleFrom = (turns: Pick<Turn, "role" | "text">[]) => (turns.find((t) => t.role === "user")?.text ?? "").replace(/\s+/g, " ").trim().slice(0, TITLE) || "New chat";

const STATE: Record<ActionState, string> = { waiting: "not done yet", done: "done", dismissed: "turned down" };
/** What was suggested and what came of it, so "do that for Theo too" makes sense next time. */
const happened = (t: Turn) => (t.actions?.length ? `\n\n(Suggested: ${t.actions.map((a) => `${a.action.label}, ${STATE[a.state]}`).join("; ")}.)` : "");

/* ---------------- as it's kept ---------------- */
/** Failures aren't worth keeping; the question they were for is. Cut from the front if it's more than a chat can hold. */
export function toSaved(turns: Turn[]): ChatTurn[] {
  let out = turns.filter((t) => t.role === "user" || (!t.error && !t.stopped)).slice(-KEEP).map(({ error: _e, stopped: _s, ...t }) => ({
    ...t, at: t.at ?? new Date().toISOString(),
    ...(t.actions ? { done: t.actions.flatMap((a, i) => (a.state === "done" ? [i] : [])) } : {}),
  }) as ChatTurn);
  while (out.length > 2 && JSON.stringify(out).length > MOST) out = out.slice(2);
  return out;
}
/** A saved chat was written by some version of the app: anything it can't make sense of is left out, never thrown. */
export function fromSaved(turns: unknown): Turn[] {
  if (!Array.isArray(turns)) return [];
  return turns.flatMap((raw): Turn[] => {
    const t = raw as (ChatTurn & Partial<Turn>) | null;
    if (!t || (t.role !== "user" && t.role !== "assistant")) return [];
    const actions = (Array.isArray(t.actions) ? t.actions : []).flatMap((a, i): NonNullable<Turn["actions"]> => {
      const x = a as { action?: AskAction; state?: ActionState; madeId?: Id; kind?: string } | null;
      const action = x?.action ?? (x?.kind ? (x as unknown as AskAction) : null);
      return action?.kind ? [{ action, state: t.done?.includes(i) ? "done" : x?.state && x.state in STATE ? x.state : "waiting", ...(x?.madeId ? { madeId: x.madeId } : {}) }] : [];
    });
    return [{
      id: typeof t.id === "string" ? t.id : newId(), role: t.role, text: String(t.text ?? ""), ...(t.at ? { at: t.at } : {}),
      ...(Array.isArray(t.records) ? { records: t.records } : {}), ...(actions.length ? { actions } : {}), ...(t.sources ? { sources: safeSources(t.sources) } : {}),
      ...(t.error ? { error: String(t.error) } : {}), ...(t.stopped ? { stopped: true } : {}),
    }];
  });
}
/** What's saved, and what this tab has that isn't yet: another tab may have carried the chat on. */
export function joined(saved: Turn[], here: Turn[]): Turn[] {
  const known = new Set(saved.map((t) => t.id)), last = here.map((t) => known.has(t.id)).lastIndexOf(true);
  if (last < 0 && saved.length) return saved;
  const rest = here.slice(last + 1), from = rest.findIndex((t) => t.role === "user");   // (an answer on its own was asked for again elsewhere)
  const kept = last >= 0 && rest[0]?.role === "assistant" && (rest[0].error || rest[0].stopped) && saved[saved.length - 1]?.id === here[last].id ? 0 : from;
  return kept < 0 ? saved : [...saved, ...rest.slice(kept)];
}
/** Only real web addresses: what's here came from pages on the web. */
export const safeSources = (s: unknown): WebSource[] => (Array.isArray(s) ? s : []).flatMap((x: Partial<WebSource> | null) => {
  try { const u = new URL(String(x?.url)); return /^https?:$/.test(u.protocol) ? [{ title: String(x?.title || "").trim() || u.hostname, url: u.href }] : []; } catch { return []; }
}).filter((x, i, all) => all.findIndex((y) => y.url === x.url) === i).slice(0, 20);

/* ---------------- one chat ---------------- */
export class Chat {
  private snap: ChatSnap;
  private subs = new Set<() => void>();
  private run = 0;
  private saving: Promise<void> | null = null;
  private dirty = false;
  private updatedAt = "";
  constructor(private store: AskStore, from: Partial<ChatSnap> = {}) {
    this.snap = { id: null, title: "", turns: [], busy: false, context: null, draft: "", load: "ready", problem: null, unsaved: null, ...from };
  }
  get = () => this.snap;
  subscribe = (f: () => void) => { this.subs.add(f); return () => { this.subs.delete(f); }; };
  private set(p: Partial<ChatSnap>) {
    this.snap = { ...this.snap, ...p };
    this.store.keep(this, "draft" in p && Object.keys(p).length === 1);
    this.subs.forEach((f) => f());
  }
  private turns(next: Turn[]) { this.set({ turns: next.slice(-KEEP) }); }

  ask = (text: string, context: AskContext | null = this.snap.context): boolean => {
    const q = text.trim();
    if (!q || this.snap.busy || this.snap.load !== "ready") return false;
    this.set({ context, draft: "" });
    this.turns([...this.snap.turns, { id: newId(), role: "user", text: q, at: new Date().toISOString() }]);
    void this.answer();
    return true;
  };
  private async answer() {
    const mine = ++this.run, { turns, context } = this.snap;
    this.set({ busy: true });
    const said = turns.filter((t) => !t.error && !t.stopped && t.text.trim()).slice(-SEND).map((t) => ({ role: t.role, text: t.text + happened(t) }));
    let turn: Turn;
    try {
      const r = await this.store.backend.ask(said, { context });
      const sources = safeSources(r.sources);
      turn = { id: newId(), role: "assistant", text: r.text?.trim() || "I don't have an answer to that. Try asking another way.", at: new Date().toISOString(), records: r.records ?? [], actions: (r.actions ?? []).map((action) => ({ action, state: "waiting" as const })), ...(sources.length ? { sources } : {}) };
    } catch (e) {
      turn = { id: newId(), role: "assistant", text: "", error: e instanceof CrmError ? e.message : words(e, "Kanbo couldn't answer. Check your connection and try again.") };
    }
    if (mine !== this.run) return;                 // stopped, or asked again, while it was thinking
    this.set({ busy: false, turns: [...this.snap.turns, turn].slice(-KEEP) });
    if (!turn.error) this.save();
  }
  stop = () => {
    if (!this.snap.busy) return;
    this.run++;
    this.set({ busy: false, turns: [...this.snap.turns, { id: newId(), role: "assistant", text: "", stopped: true }] });
  };
  /** Ask the last question again: its answer (or failure) makes way. */
  retry = () => {
    if (this.snap.busy) return;
    const all = this.snap.turns, q = all.map((t) => t.role).lastIndexOf("user");
    if (q < 0) return;
    this.turns(all.slice(0, q + 1));
    void this.answer();
  };
  setAction = (turnId: string, i: number, p: Partial<{ action: AskAction; state: ActionState; madeId?: Id }>) => {
    this.turns(this.snap.turns.map((t) => (t.id === turnId ? { ...t, actions: t.actions?.map((a, j) => (j === i ? { ...a, ...p } : a)) } : t)));
    this.save();
  };
  setDraft = (draft: string) => { if (draft !== this.snap.draft) this.set({ draft }); };
  setContext = (context: AskContext | null) => { if (JSON.stringify(context) !== JSON.stringify(this.snap.context)) this.set({ context }); };
  rename = async (title: string) => {
    const t = title.replace(/\s+/g, " ").trim().slice(0, TITLE), was = this.snap.title;
    if (!t || t === was) return;
    this.set({ title: t });
    if (!this.snap.id) return;
    try { const saved = await this.store.backend.saveChat({ id: this.snap.id, title: t }); this.updatedAt = saved.updatedAt; this.store.listed(saved); }
    catch (e) { this.set({ title: was }); throw e; }
  };

  adopt(id: Id) { this.store.named(this, id); this.set({ id }); }
  /** Behind the scenes, one at a time; what changes meanwhile goes with the next. */
  save = () => {
    this.dirty = true;
    if (!this.saving) this.saving = this.write().finally(() => { this.saving = null; });
  };
  private async write() {
    while (this.dirty) {
      this.dirty = false;
      const { id, turns, context } = this.snap, title = this.snap.title || titleFrom(turns), body = { title, turns: toSaved(turns), context };
      if (!body.turns.some((t) => t.role === "assistant")) return;
      try {
        let saved: CrmChat;
        try { saved = await this.store.backend.saveChat({ ...(id ? { id } : {}), ...body }); }
        // deleted in another tab, or the oldest of very many: what's on screen is still worth keeping
        catch (e) { if (!id || !(e instanceof CrmError) || e.code !== "CRM_NOT_FOUND") throw e; saved = await this.store.backend.saveChat(body); }
        this.updatedAt = saved.updatedAt;
        this.store.named(this, saved.id);
        this.set({ id: saved.id, title: this.snap.title || saved.title, unsaved: null });
        this.store.listed({ ...saved, title: this.snap.title });
      } catch (e) { this.set({ unsaved: words(e, "This chat isn't saved yet.") }); return; }
    }
  }
  /** From the server: the first time with a wait, after that quietly, in case another tab carried it on. */
  async fetch() {
    const { id, load } = this.snap;
    if (!id || this.snap.busy || this.dirty || this.saving) return;
    if (load !== "ready") this.set({ load: "loading", problem: null });
    try {
      const c = await this.store.backend.chat(id);
      if (this.snap.busy || this.dirty || this.saving || c.updatedAt === this.updatedAt) return;
      this.updatedAt = c.updatedAt;
      const saved = fromSaved(c.turns), turns = load === "ready" ? joined(saved, this.snap.turns) : saved;
      this.set({ load: "ready", title: c.title, turns, ...(load === "ready" ? {} : { context: c.context ?? null }) });
    } catch (e) {
      const gone = e instanceof CrmError && (e.code === "CRM_NOT_FOUND" || e.code === "CRM_INVALID");
      if (gone && load === "ready" && this.snap.turns.length) return;   // on screen already: it's saved again with the next answer
      if (load !== "ready" || gone) this.set({ load: gone ? "gone" : "error", problem: words(e, "That chat didn't open. Try again.") });
    }
  }
  /** Not wanted any more: an answer on its way is dropped. */
  drop() { this.run++; this.dirty = false; if (this.snap.busy) this.set({ busy: false }); }
}

/* ---------------- all of this person's chats ---------------- */
interface Kept { v: 2; id: Id | null; title: string; turns: Turn[]; context: AskContext | null; draft: string }
export interface ListSnap { state: "loading" | "ready" | "error"; rows: ChatRow[]; problem: string | null; /** the chat open in this tab */ current: Chat }

export class AskStore {
  private byId = new Map<Id, Chat>();
  private subs = new Set<() => void>();
  private snap: ListSnap;
  private hidden = new Set<Id>();
  private asked = false;
  constructor(readonly backend: CrmBackend, private key: string) {
    const kept = this.read();
    const chat = new Chat(this, kept ?? {});
    if (kept?.id) this.byId.set(kept.id, chat);
    this.snap = { state: "loading", rows: [], problem: null, current: chat };
    window.addEventListener("pagehide", () => this.keep(this.snap.current));
    // back to this window: the same chat may have gone on in another
    const again = () => { if (document.visibilityState === "visible" && Date.now() - this.looked > 5000) this.look(); };
    window.addEventListener("focus", again); document.addEventListener("visibilitychange", again);
    if (kept?.id) this.look();
    // the chat this tab kept before chats were saved becomes the first saved one
    if (kept && !kept.id && kept.turns.some((t) => t.role === "assistant" && t.text)) void this.settle(chat);
  }
  private looked = 0;
  private look() { this.looked = Date.now(); void this.snap.current.fetch(); }
  /** The page went between an answer and its save: it may be in after all. Then it's that one, not a second. */
  private async settle(chat: Chat) {
    const { turns } = chat.get(), title = titleFrom(turns);
    try {
      for (const r of (await this.backend.chats()).filter((x) => x.title === title).slice(0, 3)) {
        if (fromSaved((await this.backend.chat(r.id)).turns)[0]?.id === turns[0].id) { if (!chat.get().id) chat.adopt(r.id); break; }
      }
    } catch { /* it's saved as a new one, or says why it can't be */ }
    chat.save();
  }
  get = () => this.snap;
  subscribe = (f: () => void) => { this.subs.add(f); return () => { this.subs.delete(f); }; };
  private set(p: Partial<ListSnap>) { this.snap = { ...this.snap, ...p }; this.subs.forEach((f) => f()); }

  private read(): Kept | null {
    try {
      const x = JSON.parse(sessionStorage.getItem(this.key) ?? "null") as Turn[] | Kept | null;
      if (!x) return null;
      const k = Array.isArray(x) ? { v: 2 as const, id: null, title: "", turns: x, context: null, draft: "" } : x;
      return { ...k, turns: fromSaved(k.turns), draft: String(k.draft ?? ""), title: String(k.title ?? "") };
    } catch { return null; }
  }
  private soon = 0;
  /** The open chat is remembered by this tab: at once, or a moment after the last key when it's only being written in. */
  keep(c: Chat, typing = false) {
    if (this.snap && c !== this.snap.current) return;
    window.clearTimeout(this.soon);
    if (typing) { this.soon = window.setTimeout(() => this.keep(c), 250); return; }
    const { id, title, turns, context, draft, load } = c.get();
    if (load !== "ready") return;
    try { sessionStorage.setItem(this.key, JSON.stringify({ v: 2, id, title, turns, context, draft } satisfies Kept)); } catch { /* full or blocked: this page still has it */ }
  }
  private show(c: Chat) { if (c === this.snap.current) return c; this.set({ current: c }); this.keep(c); return c; }

  /** Start again. The chat before it is in the list. */
  fresh = (context: AskContext | null = null): Chat => {
    const c = this.snap.current.get();
    if (!c.id && !c.turns.length && c.load === "ready") return this.snap.current;
    return this.show(new Chat(this, { context }));
  };
  /** Back to one that was just left (Undo). */
  back = (c: Chat) => { this.show(c); };
  open = (id: Id): Chat => {
    let c = this.byId.get(id);
    if (!c) { c = new Chat(this, { id, load: "loading", title: this.snap.rows.find((r) => r.id === id)?.title ?? "" }); this.byId.set(id, c); void c.fetch(); }
    else if (c !== this.snap.current) void c.fetch();
    return this.show(c);
  };
  retry = (c: Chat) => { void c.fetch(); };
  named(c: Chat, id: Id) { const was = c.get().id; if (was && was !== id) this.byId.delete(was); this.byId.set(id, c); }

  /* ---- the list ---- */
  load = async (again = false) => {
    if (this.asked && !again) return;
    this.asked = true;
    if (this.snap.state === "error") this.set({ state: "loading", problem: null });
    void finishDeletes(this.key, (id) => this.backend.deleteChat(id), { hide: (id) => this.hidden.add(id), back: (id) => { this.hidden.delete(id); void this.load(true); } });
    try { const rows = await this.backend.chats(); this.set({ state: "ready", problem: null, rows: this.sorted([...rows, ...this.snap.rows.filter((r) => !rows.some((x) => x.id === r.id) && this.byId.has(r.id))]) }); }
    catch (e) { this.asked = false; if (!this.snap.rows.length || this.snap.state !== "ready") this.set({ state: "error", problem: words(e, "Your chats didn't load.") }); }
  };
  private sorted = (rows: ChatRow[]) => rows.filter((r) => !this.hidden.has(r.id)).sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  listed(c: ChatRow) { const row = { id: c.id, title: c.title, updatedAt: c.updatedAt }; this.set({ rows: this.sorted([row, ...this.snap.rows.filter((r) => r.id !== c.id)]) }); }
  rename = async (id: Id, title: string) => {
    const t = title.replace(/\s+/g, " ").trim().slice(0, TITLE), was = this.snap.rows.find((r) => r.id === id);
    if (!t || !was || t === was.title) return;
    this.set({ rows: this.snap.rows.map((r) => (r.id === id ? { ...r, title: t } : r)) });
    try {
      const open = this.byId.get(id);
      if (open && open.get().load === "ready") await open.rename(t); else this.listed(await this.backend.saveChat({ id, title: t }));
    } catch (e) { this.set({ rows: this.snap.rows.map((r) => (r.id === id ? was : r)) }); throw e; }
  };
  /** Gone from the list at once; deleted for good when the Undo has passed. */
  remove = (id: Id): { undo(): void; commit(): Promise<void> } => {
    const row = this.snap.rows.find((r) => r.id === id), open = this.byId.get(id), was = this.snap.current;
    this.hidden.add(id); deleteWaits(this.key, id);
    this.set({ rows: this.snap.rows.filter((r) => r.id !== id) });
    if (open && open === was) { open.drop(); this.show(new Chat(this)); }
    const undo = () => { this.hidden.delete(id); deleteSettled(this.key, id); if (row) this.listed(row); if (open && open === was && !this.snap.current.get().turns.length) this.show(open); };
    return {
      undo,
      commit: async () => {
        try { await this.backend.deleteChat(id); this.byId.delete(id); deleteSettled(this.key, id); } catch (e) { undo(); throw e; }
      },
    };
  };
}

const stores = new WeakMap<CrmBackend, Map<string, AskStore>>();
export function askStore(backend: CrmBackend, ws: Id, me: Id): AskStore {
  const key = `kanbo-crm-chat:${ws}:${me}`;
  let all = stores.get(backend);
  if (!all) stores.set(backend, all = new Map());
  let s = all.get(key);
  if (!s) all.set(key, s = new AskStore(backend, key));
  return s;
}
export function useAskStore(): AskStore {
  const crm = useCrm();
  return useMemo(() => askStore(crm.backend, crm.workspaceId, crm.me.id), [crm.backend, crm.workspaceId, crm.me.id]);
}
export const useAskList = (s: AskStore): ListSnap => useSyncExternalStore(s.subscribe, s.get, s.get);
export const useChat = (c: Chat): ChatSnap => useSyncExternalStore(c.subscribe, c.get, c.get);
