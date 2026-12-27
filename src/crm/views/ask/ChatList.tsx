/* The chats someone has had with Ask: theirs alone. Find one, open it, rename it, delete it (with Undo). */
import { useEffect, useMemo, useRef, useState } from "react";
import type { Id } from "../../../../supabase/functions/_shared/crm/types";
import { Button, IconButton } from "../../../components/primitives";
import { Icon } from "../../../components/primitives/Icon";
import { useToast } from "../../../components/Toast";
import type { MenuItem } from "../../contracts";
import { Menu, Skeleton } from "../../kit";
import { fold } from "../../kit/base";
import { CrmLink, plainClick } from "../../router";
import { useAskList, type AskStore, type ChatRow } from "./session";

const DAY = 86_400_000;
export function whenGroup(iso: string, now = new Date()): string {
  const midnight = new Date(now); midnight.setHours(0, 0, 0, 0);
  const t = Date.parse(iso), days = Math.ceil((midnight.getTime() - t) / DAY);
  return days <= 0 ? "Today" : days === 1 ? "Yesterday" : days <= 7 ? "Last 7 days" : days <= 30 ? "Last 30 days" : new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric" }).format(t);
}
const say = (e: unknown, otherwise: string) => (e instanceof Error && e.message ? e.message : otherwise);

export function ChatList({ store, openId, onOpen, autoFocus }: { store: AskStore; openId: Id | null; /** what a press does; without it, it's only the link */ onOpen?(id: Id): void; autoFocus?: boolean }) {
  const { state, rows, problem } = useAskList(store);
  const toast = useToast();
  const [q, setQ] = useState(""), [naming, setNaming] = useState<Id | null>(null), [menu, setMenu] = useState<Id | null>(null);
  const anchor = useRef<HTMLElement | null>(null), field = useRef<HTMLInputElement>(null), root = useRef<HTMLDivElement>(null);
  useEffect(() => { void store.load(true); }, [store]);
  useEffect(() => { if (autoFocus) field.current?.focus(); }, [autoFocus]);
  const groups = useMemo(() => {
    const words = fold(q).split(/\s+/).filter(Boolean), out: { label: string; rows: ChatRow[] }[] = [];
    for (const r of rows) {
      if (!words.every((w) => fold(r.title).includes(w))) continue;
      const label = whenGroup(r.updatedAt), last = out[out.length - 1];
      if (last?.label === label) last.rows.push(r); else out.push({ label, rows: [r] });
    }
    return out;
  }, [rows, q]);
  const focusRow = (id: Id | null) => window.setTimeout(() => (root.current?.querySelector<HTMLElement>(id ? `[data-chat="${id}"] a` : "a") ?? field.current)?.focus(), 0);
  const rename = (id: Id, title: string) => { setNaming(null); focusRow(id); store.rename(id, title).catch((e) => toast.error(say(e, "The new name wasn’t saved. Try again."))); };
  const remove = (r: ChatRow) => {
    const all = groups.flatMap((g) => g.rows), i = all.findIndex((x) => x.id === r.id), gone = store.remove(r.id);
    focusRow((all[i + 1] ?? all[i - 1])?.id ?? null);
    toast.action(`Deleted “${r.title}”.`, "Undo", gone.undo, { onExpire: () => { gone.commit().catch((e) => toast.error(say(e, "The chat wasn’t deleted. Try again."))); } });
  };
  const items = (r: ChatRow): MenuItem[] => [
    { id: "rename", label: "Rename", icon: "pen", hint: "F2", onSelect: () => setNaming(r.id) },
    { id: "delete", label: "Delete", icon: "trash", danger: true, divider: true, onSelect: () => remove(r) },
  ];
  const chosen = menu ? rows.find((r) => r.id === menu) : undefined;
  return (
    <div ref={root} className="kcg-chats">
      {rows.length > 0 && <label className="kcg-chats-find"><Icon name="search" size={14} sw={1.75} /><input ref={field} type="search" value={q} placeholder="Find a chat" aria-label="Find a chat" onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Escape" && q) { e.preventDefault(); e.stopPropagation(); setQ(""); } else if (e.key === "ArrowDown") { e.preventDefault(); root.current?.querySelector<HTMLElement>("li a")?.focus(); } }} /></label>}
      <nav className="kcg-chats-in" aria-label="Your chats">
        {!rows.length ? (state === "loading" ? <Skeleton rows={4} label="Loading your chats" />
          : state === "error" ? <p className="kcg-chats-none">{problem} <Button size="sm" onClick={() => void store.load(true)}>Try again</Button></p>
          : <p className="kcg-chats-none">Your chats are kept here, so you can come back to an answer.</p>)
          : !groups.length ? <p className="kcg-chats-none">No chat is called that.</p>
          : groups.map((g, gi) => (
            <section key={`${g.label}${gi}`} aria-label={g.label}>
              <h3>{g.label}</h3>
              <ul>{g.rows.map((r) => (
                <li key={r.id} data-chat={r.id} data-on={r.id === openId || undefined}>
                  {naming === r.id ? <Rename title={r.title} onDone={(t) => (t == null ? (setNaming(null), focusRow(r.id)) : rename(r.id, t))} /> : <>
                    <CrmLink to={{ page: "ask", id: r.id }} aria-current={r.id === openId ? "page" : undefined} title={r.title}
                      onClick={(e) => { if (onOpen && plainClick(e)) { e.preventDefault(); onOpen(r.id); } }}
                      onKeyDown={(e) => {
                        if (e.key === "F2") { e.preventDefault(); setNaming(r.id); }
                        else if (e.key === "Delete" || (e.key === "Backspace" && (e.metaKey || e.ctrlKey))) { e.preventDefault(); remove(r); }
                        else if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); const all = [...(root.current?.querySelectorAll<HTMLElement>("li > a") ?? [])], to = all.indexOf(e.currentTarget) + (e.key === "ArrowDown" ? 1 : -1); (to < 0 ? field.current : all[to])?.focus(); }
                      }}>{r.title}</CrmLink>
                    <IconButton size="sm" icon="more" label={`More for ${r.title}`} aria-haspopup="menu" aria-expanded={menu === r.id} onClick={(e) => { anchor.current = e.currentTarget; setMenu(r.id); }} />
                  </>}
                </li>))}</ul>
            </section>))}
      </nav>
      <p className="kcg-chats-note"><Icon name="lock" size={12} sw={1.75} />Only you can see these.</p>
      <Menu anchorRef={anchor} open={!!chosen} onClose={() => setMenu(null)} align="end" label="This chat" items={chosen ? items(chosen) : []} />
    </div>
  );
}
function Rename({ title, onDone }: { title: string; onDone(t: string | null): void }) {
  const [text, setText] = useState(title), over = useRef(false);
  const done = (t: string | null) => { if (!over.current) { over.current = true; onDone(t); } };
  return <input className="kfield" data-size="sm" autoFocus aria-label="Chat name" maxLength={80} value={text} onChange={(e) => setText(e.target.value)} onFocus={(e) => e.target.select()} onBlur={() => done(text)}
    onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); done(text); } else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); done(null); } }} />;
}
