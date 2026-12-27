/* KANBO CRM — every notification: mentions, replies, tasks given to you, what your automations and imports did.
   ↓ and ↑ (or J and K) walk through them, Enter opens one, U reads or unreads it, Backspace deletes it. */
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Button, EmptyState, Icon, Segmented } from "../../../components/primitives";
import { localDay } from "../../../../supabase/functions/_shared/crm/time";
import type { CrmNotice } from "../../../../supabase/functions/_shared/crm/types";
import type { CrmRoute } from "../../contracts";
import { useCrm, useNow } from "../../data/store";
import { CrmPage, Skeleton } from "../../kit";
import { dayWord } from "./HomePage";
import { NoticeRow, useNotices, type Notices } from "./notices";
import { isTyping } from "../../shell/keys";
import "./home.css";

type Show = "all" | "unread" | "people";
const FROM_PEOPLE = new Set<CrmNotice["kind"]>(["mention", "reply", "assigned", "shared", "email_request"]);

export function NotificationsPage(_: { route: Extract<CrmRoute, { page: "notifications" }> }) {
  const crm = useCrm();
  const now = useNow();
  const { tz } = crm.evalCtx();
  const [older, setOlder] = useState(false);
  const n = useNotices(older);
  const [show, setShow] = useState<Show>("all");
  const today = localDay(now, tz);
  const days = useMemo(() => {
    const out: { day: string; items: CrmNotice[] }[] = [];
    for (const x of [...(n.items ?? [])].sort((a, b) => b.createdAt.localeCompare(a.createdAt))) {
      if (show === "unread" && x.readAt) continue;
      if (show === "people" && !FROM_PEOPLE.has(x.kind)) continue;
      const day = localDay(x.createdAt, tz);
      if (out[out.length - 1]?.day !== day) out.push({ day, items: [] });
      out[out.length - 1].items.push(x);
    }
    return out;
  }, [n.items, show, tz]);
  // none like that among the newest: they're looked for further back before anyone's told there are none
  const deeper = n.reach === "newest" && days.length === 0, looking = deeper && !n.olderError;
  useEffect(() => { if (deeper) setOlder(true); }, [deeper]);
  const list = useRef<HTMLDivElement>(null);
  useNoticeKeys(list, n);
  const readOnes = (n.items ?? []).filter((x) => x.readAt).map((x) => x.id);
  const unread = (n.items ?? []).some((x) => !x.readAt) || crm.unread > 0;
  return (
    <CrmPage title="Notifications" icon={<Icon name="bell" size={16} sw={1.75} />}
      actions={<>
        {readOnes.length > 0 && <Button className="kcs-clear" variant="ghost" icon="trash" aria-label="Clear read" title="Delete the ones you've read" onClick={() => n.remove(readOnes)}>Clear read</Button>}
        <Button icon="check" disabled={!unread} onClick={() => n.read("all")}>Mark all read</Button>
      </>}
      toolbar={<span className="kcs-show"><Segmented ariaLabel="Show" value={show} onChange={setShow} options={[{ value: "all", label: "All" }, { value: "unread", label: "Unread" }, { value: "people", label: "From people" }]} /></span>}>
      <div ref={list} className="kcs-notices">
        {(!n.items && n.state === "loading") || looking ? <Skeleton rows={8} label="Loading notifications" />
          : !n.items ? <EmptyState art="inbox" title="Your notifications didn't load" body="Check your connection, then try again." action={<Button onClick={n.reload}>Try again</Button>} />
          : days.length === 0 ? (show === "all"
            ? <EmptyState art="inbox" title="Nothing yet" body="When a teammate mentions you, gives you a task or shares something, or an import finishes, it shows here." />
            : <EmptyState art="inbox" title={show === "unread" ? "You're all caught up" : "Nothing from people yet"} body={show === "unread" ? "Everything here has been read." : "Mentions, replies and tasks from teammates show here."} action={<Button onClick={() => setShow("all")}>Show all</Button>} />)
          : days.map((d) => (
            <section key={d.day} aria-label={dayWord(d.day, today)}>
              <h2>{dayWord(d.day, today)}</h2>
              <ul className="kcs-rows">{d.items.map((x) => <li key={x.id}><NoticeRow notice={x} acts={n} /></li>)}</ul>
            </section>
          ))}
        {n.reach === "most" ? <p className="kcs-part-note">These are the newest 1,000. Clear the ones you've read to see older ones.</p>
          : n.olderError ? <p className="kcs-part-note" role="alert">Older notifications didn't load. <button type="button" className="kcs-textbtn" onClick={n.reloadOlder}>Try again</button></p>
          : n.reach === "newest" && !looking && <p className="kcs-part-note"><Button size="sm" loading={older} onClick={() => setOlder(true)}>{older ? "Loading…" : "Show older"}</Button></p>}
      </div>
    </CrmPage>
  );
}
export default NotificationsPage;

/** The page's own keys: they act on the notification the keyboard is on, and the arrows bring it there. */
function useNoticeKeys(list: RefObject<HTMLDivElement>, n: Notices) {
  const at = useRef(n); at.current = n;
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || isTyping(e.target) || document.querySelector('[aria-modal="true"],[role="menu"]')) return;
      const rows = [...(list.current?.querySelectorAll<HTMLElement>("[data-notice]") ?? [])];
      const here = document.activeElement?.closest<HTMLElement>("[data-notice]") ?? null, i = here ? rows.indexOf(here) : -1;
      const el = document.activeElement;
      if (!rows.length || (i < 0 && el && el !== document.body && el.id !== "main")) return;
      const to = (j: number) => rows[j]?.querySelector<HTMLElement>("[data-notice-open]")?.focus();
      const key = e.key.toLowerCase(), by = key === "arrowdown" || key === "j" ? 1 : key === "arrowup" || key === "k" ? -1 : 0;
      if (by) { e.preventDefault(); to(i < 0 ? 0 : Math.min(rows.length - 1, Math.max(0, i + by))); return; }
      const notice = i >= 0 ? at.current.items?.find((x) => x.id === rows[i].dataset.notice) : undefined;
      if (!notice) return;
      if (key === "u") { e.preventDefault(); if (notice.readAt) at.current.unread([notice.id]); else at.current.read([notice.id]); }
      else if (key === "backspace" || key === "delete") { e.preventDefault(); to(i + 1 < rows.length ? i + 1 : i - 1); at.current.remove([notice.id]); }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [list]);
}
