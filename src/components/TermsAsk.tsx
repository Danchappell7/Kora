/* ============================================================
   KANBO — "Before you go on": the Terms and the Privacy Policy, agreed
   to once by everybody, before anything else after signing in (an
   invitation too). When, and where it's kept: lib/agreements.ts.
   It never keeps anybody out of their work for a reason of ours:
   without a connection, or when it can't be saved, Kanbo opens and
   asks another time.
   ============================================================ */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useAuth } from "../auth/AuthProvider";
import { agreeTerms, termsDone, termsWanted } from "../lib/agreements";
import { FullLoader } from "./FullLoader";
import { PrivacyLink, TermsLink } from "./LegalLinks";
import { Button, Sheet } from "./primitives";

export function TermsFirst({ children }: { children: ReactNode }) {
  const { configured, user, recovery, loading } = useAuth();
  const [through, setThrough] = useState<string | null>(null);
  const uid = configured && user && !recovery && !loading ? user.id : null;
  if (!uid || through === uid || termsDone(uid)) return <>{children}</>;
  return <Ask key={uid} uid={uid} onDone={() => setThrough(uid)} />;
}

function Ask({ uid, onDone }: { uid: string; onDone: () => void }) {
  const { signOut } = useAuth();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const words = useRef<HTMLParagraphElement>(null), done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    let alive = true;
    void termsWanted(uid).then((yes) => { if (alive) { if (yes) setOpen(true); else done.current(); } });
    const gone = () => done.current();
    window.addEventListener("offline", gone);
    return () => { alive = false; window.removeEventListener("offline", gone); };
  }, [uid]);
  const agree = async () => {
    setBusy(true);
    const a = await agreeTerms(uid);
    setBusy(false);
    if (a === "failed" && !failed) setFailed(true); else onDone();
  };
  return (
    <>
      <FullLoader />
      {/* (no title bar: its close button would do nothing. And it opens by itself: the words come first, an Enter meant for something else answers nothing) */}
      <Sheet open={open} onClose={() => {}} label="Before you go on" width={440} initialFocus={words}
        footer={<><Button variant="ghost" disabled={busy} onClick={() => { void signOut(); }}>Sign out</Button><Button variant="primary" loading={busy} onClick={() => { void agree(); }}>Agree</Button></>}>
        <h2 className="ksheet-title" style={{ margin: "0 0 8px" }}>Before you go on</h2>
        <div style={{ display: "grid", gap: 12, fontSize: 14, lineHeight: "21px", color: "var(--ink-2)", textWrap: "pretty" }}>
          <p ref={words} tabIndex={-1} data-focus-ring="none" style={{ margin: 0 }}>Please read our <TermsLink /> and <PrivacyLink />. The Terms say how Kanbo may be used. The Privacy Policy says what it keeps about you, and why.</p>
          <p style={{ margin: 0 }}>Press Agree to accept both. We’ll only ask again if they change.</p>
          {failed && <p role="alert" style={{ margin: 0, color: "var(--ink)" }}>That couldn’t be saved. Check your connection and press Agree again.</p>}
        </div>
      </Sheet>
    </>
  );
}
