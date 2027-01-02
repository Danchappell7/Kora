/* ============================================================
   KANBO CRM — for a team that hasn't got it (0069): one page in the
   CRM's own frame, where another team can be picked. On the website an
   owner or admin can ask for it, and everybody reads that it's the paid
   part of Kanbo. The phone app says nothing of paying, asking or the
   website (App Store rules 3.1.1 and 3.1.3): only that the team doesn't
   have it, and whom to ask.
   ============================================================ */
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode, type RefObject } from "react";
import { useAuth } from "../../auth/AuthProvider";
import { AppBg, Button, GlobalTipStyles, Icon } from "../../components/primitives";
import { store } from "../../data/store";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { PHONE } from "../../lib/breakpoints";
import { askForCrm, dayWords, useAskAgain, useAskOnReturn } from "../../lib/crmPlan";
import { isNative } from "../../lib/native";
import { supabase } from "../../lib/supabase";
import type { Access, CrmWorkspace } from "../access";
import type { MenuItem } from "../contracts";
import { Menu } from "../kit";
import { go, plainClick } from "../router";
import { leaveForKanbo, openKanboSettings } from "./leave";
import { kanboHref } from "./prefs";
import { WorkspaceMark } from "./Sidebar";
import "./closed.css";

const MOST = 500;
const FOR: string[] = [
  "Every company, person and deal on a page of its own, with its notes and files",
  "Your emails and meetings beside the people they’re with, once you connect your mailbox",
  "Lists and boards for sales, hiring, or anything else you follow step by step",
  "Reports on how it’s going, and tasks in the same place as all your others",
];

/** What was under the finger or the keyboard has gone with what was here. */
const lostFocus = (): boolean => !document.activeElement || document.activeElement === document.body;
const askKey = (uid: string, ws: string) => `kanbo-crm-ask:${uid}:${ws}`;
/** What they've written for this team and not sent yet, for as long as the tab lives (signing out forgets it: lib/crmLocal.ts). */
function useUnsent(key: string): [string, (w: string) => void] {
  const [words, setWords] = useState(() => { try { return sessionStorage.getItem(key) ?? ""; } catch { return ""; } });
  // (also when it's sent after they've left this page)
  return [words, useCallback((w: string) => {
    setWords(w);
    try { if (w) sessionStorage.setItem(key, w); else sessionStorage.removeItem(key); } catch { /* storage full or blocked */ }
  }, [key])];
}

/** `onOpen`: it has been opened since, while they were writing here. `offline`: nobody can be asked, so it's only what was heard last. */
export function Closed({ access, workspace, offline, onOpen }: { access: Access; workspace: CrmWorkspace; offline?: boolean; onOpen?(): void }) {
  const { uid } = access, phone = useMediaQuery(PHONE), main = useRef<HTMLElement>(null);
  const title = onOpen ? `${workspace.name} has the CRM now` : offline ? `${workspace.name} didn’t have the CRM when Kanbo last looked` : `${workspace.name} doesn’t have the CRM`;
  // a screen reader hears where it is, as in the CRM itself (Shell.tsx), and the keyboard carries on from here
  const [heard, setHeard] = useState("");
  useEffect(() => { setHeard(title); }, [title]);
  useEffect(() => { if (lostFocus()) main.current?.focus({ preventScroll: true }); }, [workspace.id]);
  useAskAgain(uid);
  useAskOnReturn(uid);
  const teams = <Teams access={access} workspace={workspace} />;
  const back = (
    <a className="kcs-link" href={kanboHref()} onClick={(e) => { if (!plainClick(e)) return; e.preventDefault(); leaveForKanbo(); }}>
      <span className="kcs-link-ico" aria-hidden="true"><Icon name="arrowLeft" size={16} sw={1.75} /></span><span className="kcs-link-label">Back to Kanbo</span>
    </a>
  );
  return (
    <div className="kcs" data-phone={phone || undefined}>
      <AppBg />
      <GlobalTipStyles />
      <span className="sr-only" role="status">{heard}</span>
      {!phone && <aside className="kcs-side kcs-closed-side" aria-label="Sidebar"><div className="kcs-sb">{teams}<div className="kcs-scroll" /><div className="kcs-foot">{back}</div></div></aside>}
      <div className="kcs-body">
        {phone && <header className="kcs-closed-top">{teams}</header>}
        <main id="main" ref={main} className="kcs-main" tabIndex={-1} data-focus-ring="none">
          <div className="kcs-closed" key={workspace.id}>
            <h1>{title}</h1>
            {offline && !onOpen && <p>You’re offline, so it can’t be checked now. Kanbo looks again by itself when you’re back.</p>}
            {isNative() ? <InApp uid={uid} workspace={workspace} offline={offline && !onOpen} /> : offline && !onOpen ? null : <OnTheWeb uid={uid} workspace={workspace} onOpen={onOpen} say={setHeard} />}
            {phone && !isNative() && <div className="kcs-closed-back">{back}</div>}
          </div>
        </main>
      </div>
    </div>
  );
}

/** Which team, and the way out: what there is of the CRM's own menu without a CRM. */
function Teams({ access, workspace }: { access: Access; workspace: CrmWorkspace }) {
  const [open, setOpen] = useState(false), at = useRef<HTMLButtonElement>(null), auth = useAuthIfAny();
  const items: MenuItem[] = [
    ...access.workspaces.map((w): MenuItem => ({ id: w.id, label: w.name, checked: w.id === workspace.id, onSelect: () => { if (w.id !== workspace.id) { go({ page: "home" }); access.choose(w.id); } } })),
    { id: "account", label: "Your account", icon: "user", divider: true, onSelect: () => openKanboSettings("profile") },
    ...(auth?.configured ? [{ id: "out", label: "Sign out", icon: "logout", divider: true, onSelect: () => { void auth.signOut(); } } as MenuItem] : []),
  ];
  return (
    <div className="kcs-ws">
      <button ref={at} type="button" className="kcs-ws-btn" aria-haspopup="menu" aria-expanded={open} aria-label={`${workspace.name}: workspaces and your account`} onClick={() => setOpen(true)}>
        <WorkspaceMark name={workspace.name} logoUrl={workspace.logoUrl} />
        <span className="kcs-ws-name"><b>{workspace.name}</b><span>CRM</span></span><Icon name="chevronDown" size={14} sw={2} />
      </button>
      <Menu anchorRef={at} open={open} onClose={() => setOpen(false)} label="Workspaces and your account" items={items} width={240} />
    </div>
  );
}
function useAuthIfAny(): ReturnType<typeof useAuth> | null { try { return useAuth(); } catch { return null; /* the CRM on its own, as its tests draw it */ } }

/* ---------------- the website ---------------- */
function OnTheWeb({ uid, workspace, onOpen, say }: { uid: string; workspace: CrmWorkspace; onOpen?(): void; /** to a screen reader */ say(words: string): void }) {
  const { closed, role } = workspace, mayAsk = role === "owner" || role === "admin", today = new Date().toISOString().slice(0, 10);
  const asked = closed?.asked ?? null, ended = closed?.until ?? null;
  const [again, setAgain] = useState(false);
  // (kept here, and the form with them: a colleague may ask while they're being written)
  const [words, setWords] = useUnsent(askKey(uid, workspace.id));
  // (what takes the place of something here, once the page is open, takes the keyboard too if that was where it was)
  const opened = useRef(false);
  useEffect(() => { opened.current = true; }, []);
  const ask = (since: string | null) => <Ask key="ask" uid={uid} workspace={workspace} words={words} onWords={setWords} since={since} onOpen={onOpen} inPlace={opened} onAsked={() => { setWords(""); setAgain(false); }} />;
  if (onOpen) return <><p>What you were writing is still here, if you want to copy it.</p>{ask(null)}</>;
  return (
    <>
      {ended && <p>Your trial ended on {dayWords(ended)}. Everything your team put in the CRM is kept.</p>}
      <p>The CRM keeps the companies, people and deals you work with beside your team’s work:</p>
      <ul>{FOR.map((f) => <li key={f}><Icon name="check" size={16} sw={1.75} />{f}</li>)}</ul>
      <p>It’s a paid part of Kanbo.{mayAsk ? " We agree the price with you before anything is switched on." : ""} Tasks, projects and your calendar stay free.</p>
      {!mayAsk ? <Member workspace={workspace} asked={asked} />
        : asked && !again && !words.trim() ? <Asked day={asked} inPlace={opened} say={say} action={asked < today && <Button onClick={() => setAgain(true)}>Ask again</Button>} />
          : ask(asked)}
      {!ended && <p className="kcs-closed-dim">If {workspace.name} has had the CRM before, everything in it is kept.</p>}
    </>
  );
}
const GOT = "We’ve got your request";
function Asked({ day, action, inPlace, say }: { day: string; action?: ReactNode; inPlace: RefObject<boolean>; say(words: string): void }) {
  const head = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (!inPlace.current) return; if (lostFocus()) head.current?.focus(); else say(GOT); }, [inPlace, say]);
  return (
    <div className="kcs-closed-box">
      <h2 ref={head} tabIndex={-1} data-focus-ring="none">{GOT}</h2>
      <p>Asked on {dayWords(day)}. You’ll hear from us by email, and nothing is switched on before you’ve said yes to the price.</p>
      {action}
    </div>
  );
}
function Member({ workspace, asked }: { workspace: CrmWorkspace; asked: string | null }) {
  const owner = useOwner(workspace.id);
  if (!owner) return null;
  return <p>{asked ? `Your team asked for it on ${dayWords(asked)}.` : `${owner.name || "An owner or admin of your team"} can ask for it.`}</p>;
}
function Ask({ uid, workspace, words, onWords, since, onAsked, onOpen, inPlace }: { uid: string; workspace: CrmWorkspace; words: string; onWords(w: string): void;
  /** the day somebody asked before */ since: string | null; onAsked(): void; onOpen?(): void; inPlace: RefObject<boolean> }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), field = useRef<HTMLTextAreaElement>(null), button = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (inPlace.current && lostFocus()) field.current?.focus(); }, [inPlace]);
  useEffect(() => { if (error && lostFocus()) button.current?.focus(); }, [error]);
  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (onOpen) { onOpen(); return; }
    if (busy) return;
    setBusy(true); setError(null);
    const wrong = await askForCrm(uid, workspace.id, words);
    setBusy(false); setError(wrong);
    if (!wrong) onAsked();
  };
  return (
    <form className="kcs-closed-box" onSubmit={(e) => void send(e)}>
      <label htmlFor="kcs-closed-words">{onOpen ? "What you wrote" : <>What do you need it for? <span>(you can leave this out)</span></>}</label>
      <textarea ref={field} id="kcs-closed-words" className="kfield" rows={3} maxLength={MOST} value={words} onChange={(e) => onWords(e.target.value)} />
      {since && !busy && !onOpen && <p>Your team asked for it on {dayWords(since)}. What you send now takes the place of what was written then.</p>}
      <Button ref={button} type="submit" variant="primary" size="lg" loading={busy}>{onOpen ? "Open the CRM" : "Ask for the CRM"}</Button>
      {error && !onOpen && <p className="kcs-closed-err" role="alert">{error}</p>}
    </form>
  );
}

/* ---------------- the phone app ---------------- */
function InApp({ uid, workspace, offline }: { uid: string; workspace: CrmWorkspace; offline?: boolean }) {
  const owner = useOwner(workspace.id);
  return (
    <>
      {owner && !offline && <p>{owner.id === uid || workspace.role === "owner" ? "Your tasks, projects and calendar are in Kanbo." : `Ask ${owner.name || "whoever looks after your team"}.`}</p>}
      <Button variant="primary" size="lg" onClick={() => leaveForKanbo()}>Back to Kanbo</Button>
    </>
  );
}

/** Whose team it is. Null until that's known; without a name when it can't be read. */
function useOwner(ws: string): { id: string | null; name: string } | null {
  const [owner, setOwner] = useState<{ ws: string; id: string | null; name: string } | null>(null);
  useEffect(() => {
    let live = true;
    readOwner(ws).catch(() => null).then((o) => { if (live) setOwner({ ws, id: o?.id ?? null, name: o?.name ?? "" }); });
    return () => { live = false; };
  }, [ws]);
  return owner?.ws === ws ? owner : null;
}
async function readOwner(ws: string): Promise<{ id: string | null; name: string } | null> {
  if (!supabase) { const m = (await store.bootstrap(null)).members.find((x) => x.workspaceId === ws && x.role === "owner"); return m ? { id: m.userId ?? null, name: m.name } : null; }
  const { data } = await supabase.from("workspace_members").select("user_id,name").eq("workspace_id", ws).eq("role", "owner").eq("status", "active").order("created_at").limit(1);
  const o = (data as { user_id: string | null; name: string | null }[] | null)?.[0];
  return o ? { id: o.user_id, name: o.name?.trim() ?? "" } : null;
}
