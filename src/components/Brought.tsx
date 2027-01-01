/* What was shared into Kanbo from another app on the phone reaches its task while Kanbo is open (lib/brought), over whichever area that is:
   one line when it has. And the question about what can't: nothing that was shared goes without a word. */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { aboutStuck, keepBrought, keepElsewhere, letGo, noSheet, notNow, onBrought, stuckNow, type Stuck } from "../lib/brought";
import { arrive } from "../lib/native";
import { Button, Sheet } from "./primitives";
import { useToast } from "./Toast";

export function Brought({ uid }: { uid: string | null }) {
  const { action, success, toast } = useToast(), stuck = useSyncExternalStore(onBrought, stuckNow, stuckNow);
  const [busy, setBusy] = useState(false), [came, setCame] = useState<boolean | null>(false), [said, setSaid] = useState(false), first = useRef<HTMLParagraphElement>(null);
  // (what's said last stays in the window while it closes)
  const last = useRef<Stuck | null>(null); if (stuck) last.current = stuck;
  useEffect(() => keepBrought(uid, (line, task, waits) => {
    if (waits) return toast(line);
    if (new URLSearchParams(window.location.search).get("task") === task) return success(line);   // (they're looking at it)
    const gone = () => setSaid(false); setSaid(true);
    action(line, "Open", () => { gone(); arrive(`/?task=${task}`); }, { key: `brought:${task}`, onExpire: gone });
  }), [uid, action, success, toast]);
  useEffect(() => setCame(false), [stuck]);
  const about = stuck ?? last.current;
  if (!uid || !about) return null;
  const { title, text } = aboutStuck(about), one = about.item.files.length === 1, them = one ? "it" : "them";
  const keep = async () => { setBusy(true); const now = await keepElsewhere(about); setCame((was) => (now === false ? was : now)); setBusy(false); };
  return (
    // (after the line, which would lie over its words)
    <Sheet open={!!stuck && !said} onClose={() => { if (!busy) notNow(about); }} label={title} title={title} width={440} initialFocus={first}
      footer={<>
        <Button variant="ghost" disabled={busy} onClick={() => { void letGo(about); }}>Delete {them}</Button>
        <Button variant="primary" loading={busy} onClick={() => { void keep(); }}>Keep {them} somewhere else</Button>
      </>}>
      <p ref={first} tabIndex={-1} data-focus-ring="none" style={{ margin: 0, fontSize: 14, lineHeight: 1.55, color: "var(--ink-2)", overflowWrap: "anywhere" }}>{text}</p>
      {/* (the phone doesn't say whether anything was saved. So the window stays, and only Delete deletes) */}
      {came !== false && <p role={came ? "status" : "alert"} style={{ margin: "10px 0 0", fontSize: 14, lineHeight: 1.55, color: "var(--ink)" }}>{came ? `Once you’ve saved ${them}, you can delete ${them} here.` : noSheet(about.item.files.length)}</p>}
    </Sheet>
  );
}
