/* KANBO — Settings › Notifications › Before a meeting, on the website (lib/soon.ts): how long before, on this device for this account. Choosing
   a time is what asks the browser whether it may show Kanbo's notices, and says that they want them; without it's said in Kanbo only. There only
   for somebody with a calendar in Kanbo, and never in the phone app, which has its own row (PushSettingsPanel.tsx). */
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Button } from "../primitives";
import { isNative } from "../../lib/native";
import { MEET } from "../../lib/phoneNotices";
import { deniedMessage, requestPermission } from "../../lib/push";
import { KEPT, SOON_CHANGED, soonOwner } from "../../lib/soon";
import { chooseLead, mayNotify, noticesHere, soonKept, soonLead } from "../../lib/soonClock";
import { SOON_LEADS } from "../../lib/soonRules";
import { SetGroup } from "./settingsBits";

/** `alone`: there's no push panel around it. */
export function SoonRow({ alone }: { alone?: boolean }) {
  const uid = isNative() ? null : soonOwner(), id = "ksoon-r" + useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const read = useCallback(() => ({ has: !!uid && soonKept(uid).has === true, lead: uid ? soonLead(uid) : 0, may: noticesHere(), both: !!uid && mayNotify(uid) }), [uid]);
  const [{ has, lead, may, both }, set] = useState(read), [said, setSaid] = useState(""), time = useRef<HTMLSelectElement>(null);
  useEffect(() => {
    const again = () => set(read()), heard = (e: StorageEvent) => { if (e.key === null || e.key === KEPT + uid || e.key === MEET + uid) again(); };
    again();
    window.addEventListener("storage", heard); window.addEventListener(SOON_CHANGED, again);
    document.addEventListener("visibilitychange", again);   // (back from the browser's own settings)
    let perm: PermissionStatus | null = null, over = false;
    try { navigator.permissions?.query({ name: "notifications" as PermissionName }).then((p) => { if (!over) { perm = p; p.addEventListener?.("change", again); } }, () => {}); } catch { /* they'll be back from there */ }
    return () => { over = true; window.removeEventListener("storage", heard); window.removeEventListener(SOON_CHANGED, again); document.removeEventListener("visibilitychange", again); perm?.removeEventListener?.("change", again); };
  }, [read, uid]);
  if (!uid || !has) return null;

  const ask = () => { if (noticesHere() === "default") void requestPermission().then((a) => { set(read()); setSaid(a === "granted" ? "Your browser shows them too." : "Notifications weren't allowed."); }); };
  const choose = (min: number) => {
    if (min) ask();   // (first, while the browser still counts it as their press)
    chooseLead(uid, { min, own: min > 0 });
    window.dispatchEvent(new Event(SOON_CHANGED));
    set(read());
  };
  const words = !lead ? "Kanbo says nothing before a meeting."
    : both ? "While Kanbo is open in this browser, also in quiet hours: in a corner of the page, and as a notification when you're somewhere else."
    : may === "denied" ? `It's only shown while Kanbo is in front. ${deniedMessage()}`
    : "It's only shown while Kanbo is in front.";
  const row = (
    <SetGroup title="Meetings">
      <div className="kset-row">
        <div className="kset-row-text">
          <label htmlFor={id} className="kset-row-label">Before a meeting</label>
          <span id={`${id}-d`} className="kset-row-desc">{words}</span>
        </div>
        <div className="kset-row-ctl">
          <select ref={time} id={id} className="kset-input kpush-at" aria-describedby={`${id}-d`} value={String(lead)} onChange={(e) => choose(Number(e.target.value))}>
            {SOON_LEADS.map((min) => <option key={min} value={min}>{min ? `${min} minute${min === 1 ? "" : "s"}` : "None"}</option>)}
          </select>
        </div>
      </div>
      {lead > 0 && !both && (may === "default" || may === "granted") && (
        <div className="kset-row kpush-sub">
          <div className="kset-row-text"><span className="kset-row-desc">Your browser can tell you as well when you're somewhere else.</span></div>
          <div className="kset-row-ctl"><Button size="sm" onClick={() => { choose(lead); time.current?.focus(); }}>{may === "default" ? "Allow notifications" : "Turn on"}</Button></div>
        </div>
      )}
      <span className="sr-only" role="status" aria-live="polite">{said}</span>
    </SetGroup>
  );
  return alone ? <div className="kpush-panel">{row}</div> : row;
}
