/* ============================================================
   KANBO — /unsubscribe?t=<token>: the link at the foot of an email sent
   from someone's CRM. Rendered by main.tsx before auth (no account, no
   app). It asks once, so a mail scanner that opens links can't
   unsubscribe anyone, then says it's done. The address is shown when the
   link carries it, so a forwarded email doesn't surprise the wrong person.
   Talks to the `crm` function only: POST ?action=unsubscribe { token }.
   /unsubscribe?m=<token> is a campaign's link: EmailChoices, at the end here.
   ============================================================ */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { KanboLogo } from "../components/primitives/KanboLogo";
import { Icon } from "../components/primitives/Icon";
import { Button } from "../components/primitives/kit";
import { applyPublicTheme } from "../lib/publicPage";
import { EmailChoices } from "./EmailChoices";
import "./unsubscribe.css";

type State = "ask" | "sending" | "done" | "offline" | "failed" | "bad";
const WAIT_MS = 20_000;

export const unsubscribeToken = (search: string): string => (new URLSearchParams(search).get("t") ?? "").trim();

/** The address inside a signed link ("<base64url of [workspace, address]>.<signature>"), for showing only: the server checks the link itself. */
export function addressIn(token: string): string | null {
  try {
    const raw = atob(token.split(".")[0].replace(/-/g, "+").replace(/_/g, "/"));
    const [, email] = JSON.parse(new TextDecoder().decode(Uint8Array.from(raw, (c) => c.charCodeAt(0)))) as unknown[];
    return typeof email === "string" && email.length <= 254 && /^\S+@\S+\.\S+$/.test(email) ? email : null;
  } catch { return null; }          // cut short, or not one of ours: the page says "this address"
}

async function send(token: string): Promise<{ state: State; email?: string }> {
  const base = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.replace(/\/+$/, "");
  if (!base) return { state: "done" };     // the demo has nobody to unsubscribe from
  const stop = new AbortController();
  const t = window.setTimeout(() => stop.abort(), WAIT_MS);
  try {
    const res = await fetch(`${base}/functions/v1/crm?action=unsubscribe`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }), credentials: "omit", cache: "no-store", signal: stop.signal });
    const body = (await res.json().catch(() => null)) as { ok?: boolean; email?: string; error?: string } | null;
    if (res.ok && body?.ok !== false) return { state: "done", email: typeof body?.email === "string" ? body.email : undefined };
    // the function's own answer about this link; anything else (busy, not there yet) is worth another try
    return body?.error && res.status >= 400 && res.status < 500 && res.status !== 429 ? { state: "bad" } : { state: "failed" };
  } catch {
    return { state: navigator.onLine === false ? "offline" : "failed" };
  } finally { window.clearTimeout(t); }
}

export function UnsubscribePage({ token = unsubscribeToken(window.location.search) }: { token?: string }) {
  const [state, setState] = useState<State>(token ? "ask" : "bad");
  const [email, setEmail] = useState<string | null>(() => addressIn(token));
  const heading = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);

  useLayoutEffect(() => applyPublicTheme(), []);
  useEffect(() => {
    const before = document.title;
    document.title = "Unsubscribe · Kanbo";
    const meta = document.createElement("meta");
    meta.name = "robots"; meta.content = "noindex, nofollow";
    document.head.appendChild(meta);
    return () => { document.title = before; meta.remove(); };
  }, []);
  // what happened is said by the heading: focus goes there once the button has gone
  useEffect(() => { if (moved.current && state !== "sending") heading.current?.focus(); }, [state]);

  const go = useCallback(() => {
    moved.current = true;
    setState("sending");
    void send(token).then((r) => { if (r.email) setEmail(r.email); setState(r.state); });
  }, [token]);

  const who = email ? <strong>{email}</strong> : "this address";
  const asking = state === "ask" || state === "sending";
  return (
    <div className="kunsub">
      <main className="kunsub-card" aria-busy={state === "sending" || undefined}>
        <KanboLogo size={28} />
        <h1 ref={heading} tabIndex={-1}>
          {asking ? "Stop these emails?" : state === "done" ? "You're unsubscribed" : state === "bad" ? "This link doesn't work" : state === "offline" ? "You're offline" : "That didn't go through"}
        </h1>
        {asking ? <>
          <p>We'll stop automatic emails from this sender and their team to {who}.</p>
          <Button variant="primary" size="lg" full onClick={go} disabled={state === "sending"}>{state === "sending" ? "Unsubscribing…" : "Unsubscribe"}</Button>
          <p className="kunsub-quiet">Changed your mind? Close this page and nothing happens.</p>
        </> : state === "done" ? <>
          <p className="kunsub-ok"><Icon name="check" size={16} sw={2} /><span>No more automatic emails will be sent to {who}.</span></p>
          <p className="kunsub-quiet">An email already on its way may still arrive. You can close this page.</p>
        </> : state === "bad" ? (
          <p>It may have been cut short when it was copied. Open the link from the email again, or reply to the sender and ask them to stop.</p>
        ) : <>
          <p>{state === "offline" ? "Check your connection, then try again." : "You haven't been unsubscribed yet. Try again in a moment, or reply to the sender and ask them to stop."}</p>
          <Button variant="primary" size="lg" full onClick={go}>Try again</Button>
        </>}
      </main>
    </div>
  );
}

/** What main.tsx shows at /unsubscribe: the page of whichever link they pressed. */
export default function Unsubscribe() {
  const m = new URLSearchParams(window.location.search).get("m");
  return m === null || unsubscribeToken(window.location.search) ? <UnsubscribePage /> : <EmailChoices token={m.trim()} />;
}
