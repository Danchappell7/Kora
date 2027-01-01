/* What was shared into Kanbo from another app on the phone reaches its task while Kanbo is open (lib/brought), over whichever area that is:
   one line when it has. And the question about what can't: nothing that was shared goes without a word. */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { called, keepBrought, keepElsewhere, letGo, notNow, onBrought, stuckNow, type Stuck } from "../lib/brought";
import { arrive, inHand } from "../lib/native";
import { Button, Sheet } from "./primitives";
import { useToast } from "./Toast";

/** What happened, and where they are now. */
function words({ item, why }: Stuck): { title: string; text: string } {
  const n = item.files.length, it = n === 1 ? "it’s" : "they’re", still = `still on this ${inHand()}.`, its = `Its ${n === 1 ? "" : `${n} `}${called(item.files)} ${n === 1 ? "is" : "are"} ${still}`;
  if (why === "refused") return { title: `“${item.title}” wasn’t added`, text: `Kanbo couldn’t add the task you shared. ${its}` };
  if (why === "gone") return { title: `Your ${called(item.files)} couldn’t be added`, text: `“${item.title}” isn’t there any more, or you can’t change it. ${its}` };
  return { title: `Your ${called(item.files)} couldn’t be added`, text: `Kanbo couldn’t take ${n === 1 ? `“${item.files[0].name}”` : `${n} ${called(item.files)}`} for “${item.title}”, so ${it} ${still}` };
}

export function Brought({ uid }: { uid: string | null }) {
  const { action, success } = useToast(), stuck = useSyncExternalStore(onBrought, stuckNow, stuckNow);
  const [busy, setBusy] = useState(false), [couldnt, setCouldnt] = useState(false), [said, setSaid] = useState(false), first = useRef<HTMLParagraphElement>(null);
  // (what's said last stays in the window while it closes)
  const last = useRef<Stuck | null>(null); if (stuck) last.current = stuck;
  useEffect(() => keepBrought(uid, (line, task) => {
    if (new URLSearchParams(window.location.search).get("task") === task) return success(line);   // (they're looking at it)
    const gone = () => setSaid(false); setSaid(true);
    action(line, "Open", () => { gone(); arrive(`/?task=${task}`); }, { key: `brought:${task}`, onExpire: gone });
  }), [uid, action, success]);
  useEffect(() => setCouldnt(false), [stuck]);
  const about = stuck ?? last.current;
  if (!uid || !about) return null;
  const { title, text } = words(about), one = about.item.files.length === 1, them = one ? "it" : "them";
  const keep = async () => { setBusy(true); setCouldnt((await keepElsewhere(about)) === null); setBusy(false); };
  return (
    // (after the line, which would lie over its words)
    <Sheet open={!!stuck && !said} onClose={() => { if (!busy) notNow(about); }} label={title} title={title} width={440} initialFocus={first}
      footer={<>
        <Button variant="ghost" disabled={busy} onClick={() => { void letGo(about); }}>Delete {them}</Button>
        <Button variant="primary" loading={busy} onClick={() => { void keep(); }}>Keep {them} somewhere else</Button>
      </>}>
      <p ref={first} tabIndex={-1} data-focus-ring="none" style={{ margin: 0, fontSize: 14, lineHeight: 1.55, color: "var(--ink-2)", overflowWrap: "anywhere" }}>{text}</p>
      {couldnt && <p role="alert" style={{ margin: "10px 0 0", fontSize: 14, lineHeight: 1.55, color: "var(--ink)" }}>This {inHand()} couldn’t open {them} elsewhere. Make some room on it, and try again.</p>}
    </Sheet>
  );
}
