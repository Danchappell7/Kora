/* ============================================================
   KANBO — "Join Northwind Studio with this account?" (0066)
   Somebody signed in who opened the link in an invitation sent to another
   address. It's asked before anything else is drawn, so it comes before
   whatever opens by itself, works where they'd only be waiting for approval,
   and Kanbo then opens knowing the answer. Sent to their own address, or a
   database without the function: nothing is asked, and they join as always.
   Unless they have to say yes first (0068): an invitation from somebody who
   came by themselves, or whom they've blocked.
   ============================================================ */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { FullLoader } from "../components/FullLoader";
import { Button, Sheet } from "../components/primitives";
import { useToast } from "../components/Toast";
import { reportError } from "../lib/monitoring";
import { supabase } from "../lib/supabase";
import { lastWorkspaceKey } from "../lib/taskOps";
import { useAuth } from "./AuthProvider";
import { forgetClaim, pendingClaim } from "./inviteClaim";
import { SNAPSHOT_KEY } from "./localData";

/** What the two functions answer. */
interface Answer { status?: string; workspace?: string; workspace_id?: string; email?: string; mine?: boolean }
type Say = { kind: "ask"; to: string | null; name: string } | { kind: "say"; text: string } | { kind: "failed"; joining: boolean };

/** One rpc's answer. "none": the database hasn't got it (0066 not run). null: couldn't ask. */
async function call(fn: "invite_claim_info" | "claim_invite", token: string): Promise<Answer | "none" | null> {
  const wait = new Promise<null>((r) => setTimeout(() => r(null), 10_000));
  try {
    const res = await Promise.race([supabase!.rpc(fn, { p_token: token }), wait]);
    if (!res) return null;
    if (res.error) {
      if (res.error.code === "PGRST202" || res.error.code === "42883") return "none";
      reportError(res.error, { op: fn });
      return null;
    }
    return (res.data ?? null) as Answer | null;
  } catch { return null; }
}

/** Can a link let somebody in with the account they're in (0066)? For a page that would tell them to open it. */
export async function claimsThere(): Promise<boolean> {
  const a = supabase ? await call("invite_claim_info", "") : null;
  return !!a && a !== "none";
}

/** The app, once an invitation that waits here has been answered. */
export function InviteQuestion({ children }: { children: ReactNode }) {
  const { configured, user, recovery, loading } = useAuth();
  const [done, setDone] = useState(false);
  const token = configured && user && !recovery && !loading && !done ? pendingClaim() : null;
  if (!token || !user || !supabase) return <>{children}</>;
  return <Ask key={user.id + token} token={token} uid={user.id} me={user.email ?? "another address"} onDone={() => setDone(true)} />;
}

function Ask({ token, uid, me, onDone }: { token: string; uid: string; me: string; onDone: () => void }) {
  const { success } = useToast();
  const [say, setSay] = useState<Say | null>(null);
  const [busy, setBusy] = useState(false);
  const words = useRef<HTMLParagraphElement>(null), title = say?.kind === "ask" ? `Join ${say.name}?` : "Your invitation";
  const finish = useCallback(() => { forgetClaim(); onDone(); }, [onDone]);

  /** Open that workspace: Kanbo and the CRM both start in the one used last. */
  const enter = useCallback((id: string | undefined, words: string | null) => {
    try {
      if (id) localStorage.setItem(lastWorkspaceKey(uid), id);
      localStorage.removeItem(SNAPSHOT_KEY); // (the copy kept here doesn't know it yet)
    } catch { /* blocked: it opens where it always does */ }
    if (words) success(words);
    finish();
  }, [uid, success, finish]);

  const answer = useCallback(async (a: Answer | "none" | null, joining: boolean) => {
    if (a === "none") return finish();
    const name = (a && a.workspace) || "the workspace";
    if (a?.status === "joined") return enter(a.workspace_id, `You’ve joined ${name}.`);
    if (a?.mine && a.status === "open") {
      // their own: they join by it here and now, as they would when Kanbo opens. What's open still wants a yes
      const tried = await supabase!.rpc("claim_invites").then((r) => !r.error, () => false);
      const now = tried ? await call("invite_claim_info", token) : null;
      return now && now !== "none" && now.status === "open" ? setSay({ kind: "ask", to: null, name }) : finish();
    }
    if (a?.mine) return finish();
    if (a?.status === "member") return enter(a.workspace_id, `You’re already in ${name}.`);
    if (a?.status === "open") return setSay({ kind: "ask", to: a.email ?? "another address", name });
    if (a?.status === "gone") {
      // an older email of an invitation to their own address: they join by it, as always, and there's nothing to explain
      const own = await supabase!.rpc("claim_invites").then((r) => Number(r.data) > 0, () => false);
      return own ? finish() : setSay({ kind: "say", text: "This invitation can’t be used any more. If you aren’t in the team yet, ask for a new one." });
    }
    if (a?.status === "unconfirmed") return setSay({ kind: "say", text: "Confirm your own email address first, then open the link in your invitation again." });
    if (a?.status === "blocked") return setSay({ kind: "say", text: "Your account is suspended, so it can’t join a workspace. Contact your workspace admin." });
    setSay({ kind: "failed", joining });
  }, [enter, finish, token]);

  const look = useCallback(() => { setSay(null); return call("invite_claim_info", token); }, [token]);
  useEffect(() => {
    let alive = true;
    void look().then((a) => { if (alive) void answer(a, false); });
    return () => { alive = false; };
  }, [look, answer]);

  const join = async () => {
    setBusy(true);
    await answer(await call("claim_invite", token), true);
    setBusy(false);
  };
  // (not answered yet, only not reached: it's asked about again the next time this tab loads)
  const close = say?.kind === "failed" ? onDone : finish;

  return (
    <>
      <FullLoader />
      {/* (it opens by itself: the words are read out first, and an Enter meant for something else answers nothing) */}
      <Sheet open={say !== null} onClose={() => { if (!busy) close(); }} label={title} title={title} width={440} initialFocus={words}
        footer={say?.kind === "ask" ? <>
          <Button variant="ghost" disabled={busy} onClick={close}>Not now</Button>
          <Button variant="primary" loading={busy} onClick={() => { void join(); }}>Join {say.name}</Button>
        </> : say?.kind === "failed" ? <>
          <Button variant="ghost" disabled={busy} onClick={close}>Not now</Button>
          <Button variant="primary" loading={busy} onClick={() => { void (say.joining ? join() : look().then((a) => answer(a, false))); }}>Try again</Button>
        </> : <Button variant="primary" onClick={close}>Open Kanbo</Button>}>
        <p ref={words} tabIndex={-1} data-focus-ring="none" style={{ margin: 0, fontSize: 14, lineHeight: 1.55, color: "var(--ink-2)", overflowWrap: "anywhere" }}>
          {say?.kind === "ask" && say.to === null ? <>You’ve been invited to join {say.name}. You’re signed in as <strong style={{ fontWeight: 600 }}>{me}</strong>. Join it with this account?</>
            : say?.kind === "ask" ? <>This invitation was sent to <strong style={{ fontWeight: 600 }}>{say.to}</strong>. You’re signed in as <strong style={{ fontWeight: 600 }}>{me}</strong>. Join {say.name} with this account?</>
            : say?.kind === "say" ? say.text
              : "Kanbo couldn’t check your invitation. Check your connection and try again."}
        </p>
      </Sheet>
    </>
  );
}
