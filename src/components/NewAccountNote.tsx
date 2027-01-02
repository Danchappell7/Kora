/* KANBO — Settings › Account, for somebody who made their account by themselves (0068): what opens once it's approved, and
   the button to ask. Nothing for anybody else. */
import { useEffect, useState } from "react";
import { reportError } from "../lib/monitoring";
import { myDoor } from "../lib/newPeople";
import { SetGroup, SetRow } from "./integrations/settingsBits";
import { Button, Pill } from "./primitives";

export function NewAccountNote({ name, email }: { name: string; email: string }) {
  const [is, setIs] = useState<"new" | "asked" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => {
    let alive = true;
    void myDoor().then((d) => { if (alive && d.new) setIs(d.asked ? "asked" : "new"); });
    return () => { alive = false; };
  }, []);
  if (!is) return null;
  const ask = async () => {
    setBusy(true); setError(false);
    // (fetched when it's pressed: Settings is drawn without the store)
    try { const { store } = await import("../data/store"); await store.createAccessRequest(name, email, "Asked in Settings"); setIs("asked"); }
    catch (e) { reportError(e, { op: "askApproval" }); setError(true); }
    finally { setBusy(false); }
  };
  return (
    <SetGroup title="Your account is new">
      <SetRow label="Some things open once we’ve approved your account" desc="Kanbo’s AI, connecting Google, Outlook and other apps, sending email, public links to forms, inviting more than a few people a day, and room for more than 200 MB of files. Everything else is yours to use now.">
        {is === "asked" ? <Pill tone="neutral">You’ve asked</Pill> : <Button size="sm" loading={busy} onClick={() => void ask()}>Ask for approval</Button>}
      </SetRow>
      <div role="status">{is === "asked" && <p className="kset-note">We’ll look at it and write to {email}.</p>}</div>
      {error && <p role="alert" className="kset-err">Couldn’t send that. Check your connection and try again.</p>}
    </SetGroup>
  );
}
