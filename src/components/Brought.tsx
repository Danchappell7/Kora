/* What was shared into Kanbo from another app on the phone reaches its task while Kanbo is open (lib/brought), over whichever area that is:
   one line when it has. And the question about what can't, a reply to a notice as well: nothing of it goes without a word. */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { aboutStuck, keepBrought, keepElsewhere, letGo, noSheet, notNow, onBrought, stuckNow, wrote, type Stuck } from "../lib/brought";
import { arrive } from "../lib/native";
import { Button, Sheet } from "./primitives";
import { useToast } from "./Toast";

export function Brought({ uid }: { uid: string | null }) {
  const { action, success, toast } = useToast(), stuck = useSyncExternalStore(onBrought, stuckNow, stuckNow);
  const [busy, setBusy] = useState(false), [came, setCame] = useState<boolean | null>(false), [copied, setCopied] = useState<boolean | null>(null), [said, setSaid] = useState(false), first = useRef<HTMLParagraphElement>(null);
  // (what's said last stays in the window while it closes)
  const last = useRef<Stuck | null>(null); if (stuck) last.current = stuck;
  useEffect(() => keepBrought(uid, (line, task, waits) => {
    if (waits) return toast(line);
    if (new URLSearchParams(window.location.search).get("task") === task) return success(line);   // (they're looking at it)
    const gone = () => setSaid(false); setSaid(true);
    action(line, "Open", () => { gone(); arrive(`/?task=${task}`); }, { key: `brought:${task}`, onExpire: gone });
  }), [uid, action, success, toast]);
  useEffect(() => { setCame(false); setCopied(null); }, [stuck]);
  const about = stuck ?? last.current;
  if (!uid || !about) return null;
  const { title, text } = aboutStuck(about), n = about.item.files.length, them = n === 1 ? "it" : "them", words = wrote(about);
  const keep = async () => { setBusy(true); const now = await keepElsewhere(about); setCame((was) => (now === false ? was : now)); setBusy(false); };
  const copy = async () => { try { await navigator.clipboard.writeText(words); setCopied(true); } catch { setCopied(false); } };
  return (
    // (after the line, which would lie over its words)
    <Sheet open={!!stuck && !said} onClose={() => { if (!busy) notNow(about); }} label={title} title={title} width={440} initialFocus={first}
      footer={<>
        <Button variant="ghost" disabled={busy} onClick={() => { void letGo(about); }}>Delete {words && n ? "all of it" : n ? them : "it"}</Button>
        {n ? <Button variant="primary" loading={busy} onClick={() => { void keep(); }}>Keep {them} somewhere else</Button> : <Button variant="primary" icon="copy" onClick={() => { void copy(); }}>Copy</Button>}
      </>}>
      <p ref={first} tabIndex={-1} data-focus-ring="none" style={{ margin: 0, fontSize: 14, lineHeight: 1.55, color: "var(--ink-2)", overflowWrap: "anywhere" }}>{text}</p>
      {words && <p tabIndex={0} aria-label="What you wrote" role="group" style={{ margin: "12px 0 0", padding: "10px 12px", maxHeight: "32vh", overflowY: "auto", borderRadius: 10, background: "var(--surface-2)", fontSize: 14, lineHeight: 1.55, color: "var(--ink)", whiteSpace: "pre-wrap", overflowWrap: "anywhere", userSelect: "text", WebkitUserSelect: "text" }}>{words}</p>}
      {words && n > 0 && <Button size="sm" icon="copy" style={{ marginTop: 10 }} onClick={() => { void copy(); }}>Copy the words</Button>}
      {copied !== null && <p role={copied ? "status" : "alert"} style={{ margin: "10px 0 0", fontSize: 14, lineHeight: 1.55, color: "var(--ink)" }}>{copied ? "Copied. Once it’s where you want it, you can delete it here." : "It couldn’t be copied. Press and hold the words to select them."}</p>}
      {/* (the phone doesn't say whether anything was saved. So the window stays, and only Delete deletes) */}
      {came !== false && <p role={came ? "status" : "alert"} style={{ margin: "10px 0 0", fontSize: 14, lineHeight: 1.55, color: "var(--ink)" }}>{came ? `Once you’ve saved ${them}, you can delete ${them} here.` : noSheet(about.item.files.length)}</p>}
    </Sheet>
  );
}
