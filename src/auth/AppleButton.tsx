/* ============================================================
   KANBO — "Continue with Apple", to Apple's rules (Human Interface
   Guidelines, Sign in with Apple): the logo and the words, black on a
   light page and white on a dark one, and never smaller than the button
   beside it: Google's height, width and shape. Kanbo's own focus ring.
   Plus useAppleReady() and useAppleState(): whether it may be offered (apple.ts).
   ============================================================ */
import { useEffect, useState } from "react";
import { useAuth } from "./AuthProvider";
import { loadAppleReady } from "./apple";
import { pendingClaim } from "./inviteClaim";
import "./appleButton.css";

/** The button on the sign-in page, with what goes wrong said under it. */
export function AppleSignIn() {
  const { signInWithApple } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // back from Apple's page with the browser's Back button: usable again
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => { if (e.persisted) setBusy(false); };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, []);
  // the page leaves for Apple when all is well, so "Opening Apple…" stays until it does
  const press = async () => {
    setBusy(true); setError(null);
    const res = await signInWithApple();
    if (res.error) setError(res.error);
    if (res.error || res.closed) setBusy(false);
  };
  // (somebody who has opened the link in their invitation can choose either)
  const hint = pendingClaim() === null;
  return (
    <div className="kapl-in">
      <button type="button" className="kapl" onClick={press} disabled={busy} aria-busy={busy || undefined} aria-describedby={hint ? "kanbo-apple-hint" : undefined}>
        <svg className="kapl-logo" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path fill="currentColor" d="M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701" />
        </svg>
        <span>{busy ? "Opening Apple…" : "Continue with Apple"}</span>
      </button>
      {error && <p role="alert" className="kapl-note" data-error="">{error}</p>}
      {hint && <p id="kanbo-apple-hint" className="kapl-note">Invited by email? Choose Share My Email, or open the link in your invitation.</p>}
    </div>
  );
}

/** What was answered, for as long as the page stays (null: nobody could say yet). */
let known: boolean | null = null;

/** Whether Apple may be offered: false until that's certain. */
export const useAppleReady = (ask = true): boolean => useAppleState(ask) === true;
/** The same, and null while nobody can say. It's asked again then, sooner once there's a signal. */
export function useAppleState(ask = true): boolean | null {
  const [state, setState] = useState(known);
  useEffect(() => {
    if (!ask || known !== null) { setState(known); return; }
    let alive = true, again: number | undefined, wait = 5000;
    const look = () => {
      window.clearTimeout(again);
      void loadAppleReady().then((v) => {
        if (v !== null) known = v;
        if (!alive) return;
        if (known !== null) { window.removeEventListener("online", look); setState(known); return; }
        window.clearTimeout(again); again = window.setTimeout(look, wait); wait = Math.min(wait * 2, 60_000);
      });
    };
    window.addEventListener("online", look);
    look();
    return () => { alive = false; window.clearTimeout(again); window.removeEventListener("online", look); };
  }, [ask]);
  return state;
}
