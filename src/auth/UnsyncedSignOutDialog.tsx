/* ============================================================
   KANBO — "you have unsynced changes" guard on sign-out.
   What hasn't synced is thrown away as they sign out only when they
   say so here, so we never do it silently: if edits
   are still waiting and we're online, sync them now and carry on
   signing out once they're saved. If they can't go through, say so
   honestly and let the person try again, stay, or discard them.
   In the phone app the same goes for pictures and files that were shared
   into Kanbo and aren't on their task yet (lib/brought). Those that can't
   go there any more (the task has gone, say) get no promise of a later:
   they can be kept somewhere else from here. Tasks written on the phone
   that aren't in Kanbo stay on it whatever is pressed, and that's said.
   ============================================================ */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Icon } from "../components/primitives";
import { useFocusTrap } from "../hooks/useFocusTrap";
import { aboutKept, aboutStuck, called, holdStuck, keepElsewhere, keptTasks, lostFiles, noSheet, onBrought, waitingFiles, type Stuck } from "../lib/brought";
import { offlineQueue } from "../lib/offlineQueue";

/** keep "Syncing…" up at least this long so a quick sync doesn't flash */
const MIN_SYNC_MS = 700;
/** everything that isn't in Kanbo yet */
const waiting = () => offlineQueue.size() + waitingFiles().length + keptTasks().wait;
/** …and of that, what can't get there any more */
const inVain = () => lostFiles().reduce((n, l) => n + l.item.files.length, 0);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One task's that can't go: what happened, and the phone's own Share sheet for them. They stay here until they sign out. */
function Lost({ what }: { what: Stuck }) {
  const [busy, setBusy] = useState(false), [came, setCame] = useState<boolean | null>(false), them = what.item.files.length === 1 ? "it" : "them";
  const keep = async () => { setBusy(true); const now = await keepElsewhere(what); setCame((was) => (now === false ? was : now)); setBusy(false); };
  return (
    <div style={{ marginBottom: 20 }}>
      {aboutStuck(what).text} Signing out deletes {them}{what.why === "refused" ? "; what you wrote stays" : ""}.
      <button onClick={() => { void keep(); }} disabled={busy} className="btn btn-ghost" style={{ width: "100%", justifyContent: "center", padding: "11px 15px", marginTop: 10 }}>Keep {them} somewhere else</button>
      {came !== false && <p role={came ? "status" : "alert"} style={{ margin: "10px 0 0", color: "var(--ink)" }}>{came ? `Once you’ve saved ${them}, you can sign out.` : noSheet(what.item.files.length)}</p>}
    </div>
  );
}

export function UnsyncedSignOutDialog({ onSync, onStay, onSignOut }: {
  /** replay the offline queue now */
  onSync: () => Promise<unknown>;
  onStay: () => void;
  /** `discard`: they chose to throw away what's left. Otherwise nothing waits any more: it was all saved, or what's left is kept for the next
   *  time they sign in (tasks on the phone, or the session ended here). */
  onSignOut: (discard: boolean) => void;
}) {
  const trapRef = useFocusTrap<HTMLDivElement>(true, onStay);
  const [changes, setCount] = useState(() => offlineQueue.size());
  const files = useSyncExternalStore(onBrought, waitingFiles, waitingFiles), stays = useSyncExternalStore(onBrought, keptTasks, keptTasks);
  const count = changes + files.length + stays.wait + stays.refused + stays.replies;
  const lost = useSyncExternalStore(onBrought, lostFiles, lostFiles), gone = lost.flatMap((l) => l.item.files), able = files.filter((f) => !gone.some((g) => g.id === f.id)), hope = changes + able.length;
  const online0 = typeof navigator === "undefined" || navigator.onLine !== false;
  const [online, setOnline] = useState(online0);
  // it syncs on mount when online — start in that state so the first frame
  // doesn't flash "couldn't save"
  const [syncing, setSyncing] = useState(online0);
  const finished = useRef(false);
  const busy = useRef(false);
  const alive = useRef(true);
  const syncRef = useRef(onSync);
  syncRef.current = onSync;

  const sync = useCallback(async () => {
    if (busy.current || (typeof navigator !== "undefined" && navigator.onLine === false)) return;
    busy.current = true;
    setSyncing(true);
    const started = Date.now();
    try { await syncRef.current(); } catch { /* what's left stays queued — shown below */ }
    const left = waiting();
    const rest = MIN_SYNC_MS - (Date.now() - started);
    if (rest > 0) await sleep(rest);
    // the app may be replaying the queue itself (e.g. it just came back
    // online) — keep saying "Syncing" while the queue is still shrinking
    for (let last = left, n = waiting(); n > inVain() && n < last && Date.now() - started < 10_000; n = waiting()) {
      last = n;
      await sleep(MIN_SYNC_MS);
    }
    busy.current = false;
    if (alive.current) setSyncing(false);
  }, []);

  useEffect(() => offlineQueue.subscribe(setCount), []);
  useEffect(() => holdStuck(), []);
  useEffect(() => {
    alive.current = true;
    const on = () => { setOnline(true); sync(); };
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    sync(); // online now? save them before signing out
    return () => { alive.current = false; window.removeEventListener("online", on); window.removeEventListener("offline", off); };
  }, [sync]);
  // everything synced — carry on signing out
  useEffect(() => {
    if (count === 0 && !finished.current) { finished.current = true; onSignOut(false); }
  }, [count, onSignOut]);

  // (all of it is in: there's nothing more to say, and they're signed out with this same step)
  if (count === 0) return null;
  const showSyncing = online && syncing && hope + stays.wait > 0;
  const one = hope === 1, tasks = stays.wait || stays.refused || stays.replies, only = !stays.wait && !stays.refused, called1 = tasks === 1 ? only ? "reply" : "task" : only ? "replies" : "tasks";
  const n = [changes && (changes === 1 ? "1 change" : `${changes} changes`), able.length && `${able.length} ${called(able)}`].filter(Boolean).join(" and ");
  const title = showSyncing ? `Syncing your ${changes ? "changes" : able.length ? called(able) : called1}…` : changes ? "You have unsynced changes" : able.length ? `Your ${called(able)} ${one ? "isn’t" : "aren’t"} in Kanbo yet`
    : !lost.length ? `Your ${called1} ${tasks === 1 ? "isn’t" : "aren’t"} in Kanbo${stays.wait ? " yet" : ""}`
    : lost.length === 1 ? aboutStuck(lost[0]).title : `Your ${called(gone)} couldn’t be added`;
  const body = showSyncing
    ? `Saving ${n || (tasks === 1 ? "1 task" : `${tasks} tasks`)} before you sign out.`
    : !hope ? null
    : !online
      ? `You’re offline, so ${n} ${one ? "hasn’t" : "haven’t"} reached Kanbo yet. Reconnect and ${one ? "it’ll" : "they’ll"} sync automatically. If you sign out now, ${one ? "it’ll" : "they’ll"} be lost.`
      : !changes ? `Kanbo couldn’t add ${n} just now. Try again, or stay signed in and Kanbo adds ${one ? "it" : "them"} later. Signing out now discards ${one ? "it" : "them"}.`
      : `Kanbo couldn’t save ${n} just now. Try again, or stay signed in and Kanbo will retry when you reconnect or press Retry now. Signing out now discards ${one ? "it" : "them"}.`;

  return (
    <div className="kbackdrop" style={{ position: "fixed", inset: 0, zIndex: 200, background: "color-mix(in oklch, var(--bg-deep) 62%, transparent)", backdropFilter: "blur(8px)", display: "flex", alignItems: "center", justifyContent: "center", padding: 18, overflowY: "auto" }}>
      <div ref={trapRef} role="alertdialog" aria-modal="true" aria-labelledby="kanbo-unsynced-title" aria-describedby={body ? "kanbo-unsynced-body" : lost.length ? "kanbo-unsynced-lost" : "kanbo-unsynced-tasks"} className="glass anim-scalein"
        style={{ width: 420, maxWidth: "94vw", borderRadius: 20, padding: 26, background: "var(--surface-raised)", boxShadow: "var(--shadow-lg)" }}>
        <span style={{ display: "inline-grid", placeItems: "center", width: 42, height: 42, borderRadius: 13, marginBottom: 14, background: showSyncing ? "var(--accent-dim)" : "color-mix(in oklch, var(--prio-high) 18%, transparent)", color: showSyncing ? "var(--accent)" : "var(--prio-high)" }}>
          <Icon name={showSyncing ? "refresh" : "clock"} size={20} />
        </span>
        <h2 id="kanbo-unsynced-title" style={{ fontSize: 18, fontWeight: 600, margin: "0 0 8px" }}>{title}</h2>
        {body && <p id="kanbo-unsynced-body" aria-live="polite" style={{ fontSize: 14, color: "var(--ink-3)", lineHeight: 1.55, margin: "0 0 20px" }}>{body}</p>}
        {!showSyncing && lost.length > 0 && <div id="kanbo-unsynced-lost" aria-live="polite" style={{ fontSize: 14, color: "var(--ink-3)", lineHeight: 1.55, overflowWrap: "anywhere" }}>{lost.map((l) => <Lost key={l.item.id} what={l} />)}</div>}
        {!showSyncing && tasks > 0 && <p id="kanbo-unsynced-tasks" aria-live="polite" style={{ fontSize: 14, color: "var(--ink-3)", lineHeight: 1.55, margin: "0 0 20px" }}>{aboutKept(stays)}</p>}
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
          {/* eslint-disable-next-line jsx-a11y/no-autofocus */}
          <button autoFocus onClick={onStay} className="btn btn-accent" style={{ flex: 1, minWidth: 150, justifyContent: "center", padding: "11px 15px" }}>Stay signed in</button>
          {online && !syncing && hope + stays.wait > 0 && (
            <button onClick={sync} className="btn btn-ghost" style={{ flex: 1, minWidth: 150, justifyContent: "center", padding: "11px 15px" }}>
              <Icon name="refresh" size={15} /> Try again
            </button>
          )}
          {/* (with nothing but tasks, which stay, there's nothing to discard) */}
          <button onClick={() => { finished.current = true; onSignOut(hope + lost.length > 0); }} className="btn btn-ghost" style={{ flex: "1 1 100%", justifyContent: "center", padding: "11px 15px", color: hope + lost.length > 0 ? "var(--prio-urgent)" : undefined }}>
            {hope + lost.length > 0 ? "Sign out and discard" : "Sign out"}
          </button>
        </div>
      </div>
    </div>
  );
}
