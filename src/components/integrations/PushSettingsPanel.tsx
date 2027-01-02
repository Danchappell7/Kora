/* ============================================================
   KANBO — Settings › Notifications › Push on this device.         [f8-push-pwa]
   "On this device" switch (asks permission from the click), "Send a test
   notification", and per-kind toggles (notify_prefs "<kind>_push", unset
   = on; they follow the person to every device). Hidden entirely when
   lib/push says "unconfigured" (no VAPID key, or the app isn't running the
   sign-out guard, watchPushSession, yet); explains "unsupported"
   (iPhone: add to Home Screen first) and "denied" (how to allow it again)
   instead of hiding. Demo mode: a local stand-in (the test notification
   is shown right here; nothing leaves the browser).
   In the phone app the focus timer's notice can be on by itself (lib/ring.ts):
   then it has a row here, also where the rest has nothing to offer yet. So
   has the phone's word before a meeting (lib/beforeMeeting.ts), for who has
   a calendar in Kanbo. On the website that one is a group of its own
   (SoonRow.tsx), there with or without push.
   Mount (integrator): in SettingsModal's notifications section, under the
   In-app / Email table, with the same notifyPrefs / onSaveNotifyPrefs.
   ============================================================ */
import { Fragment, useCallback, useEffect, useId, useRef, useState } from "react";
import { Button, Icon, Pill, Toggle } from "../primitives";
import { SetGroup, SetNote, SetRow } from "./settingsBits";
import { useOptionalToast } from "../rituals/shared";
import {
  deniedMessage, disablePush, enablePush, isPushDemo, isPushOnHere, onPushChange, pushAvailability, pushPrefKey,
  PUSH_KINDS, sendTestPush, unsupportedMessage,
} from "../../lib/push";
import { leadOf, LEADS, meetRow, onTime, setMeet, type MeetRow } from "../../lib/beforeMeeting";
import { inHand, isNative } from "../../lib/native";
import { phonePush } from "../../lib/phoneNotices";
import { timedReminders } from "../../lib/deviceZone";
import { dueLeadOf } from "../../../supabase/functions/_shared/notifyTiming.ts";
import type { NotifyPrefs, PushAvailability } from "../../data/types";
import { SoonRow } from "./SoonRow";
import "./push.css";

export interface PushSettingsPanelProps {
  notifyPrefs: NotifyPrefs;
  /** saves the whole prefs object (SettingsModal's onSaveNotifyPrefs) */
  onSaveNotifyPrefs?: (prefs: NotifyPrefs) => void;
}

/** how long before a task's own time (0065): notify_prefs.due_at, in minutes; false is never */
const DUE_AT: { value: string; label: string }[] = [
  { value: "0", label: "At the time" }, { value: "10", label: "10 minutes before" }, { value: "30", label: "30 minutes before" }, { value: "60", label: "1 hour before" }, { value: "off", label: "Don't remind me" },
];

/** A browser's notifications (lib/push), or in the phone app the phone's own (lib/phoneNotices). */
const web = { availability: pushAvailability, isOnHere: isPushOnHere, onChange: onPushChange, enable: enablePush, disable: disablePush, test: sendTestPush, denied: deniedMessage, unsupported: unsupportedMessage };

type Busy = "check" | "enable" | "disable" | "test" | null;
interface Msg { tone: "signal" | "ok" | "neutral"; text: string }

export function PushSettingsPanel({ notifyPrefs, onSaveNotifyPrefs }: PushSettingsPanelProps) {
  const app = isNative(), way = app ? phonePush : web, demo = !app && isPushDemo();
  const toast = useOptionalToast();
  const [avail, setAvail] = useState<PushAvailability>(() => way.availability());
  const [on, setOn] = useState(false);
  const [busy, setBusy] = useState<Busy>("check");
  const [msg, setMsg] = useState<Msg | null>(null);
  const [live, setLive] = useState("");
  const alive = useRef(true);
  const descId = "kpush-d" + useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const busyRef = useRef<Busy>("check");
  // can it remind at a task's own time yet? (the choice shows once it can)
  const [timed, setTimed] = useState(demo);
  const offered = demo || avail !== "unconfigured";
  useEffect(() => { let here = true; if (offered) void timedReminders().then((y) => { if (here) setTimed(y); }); return () => { here = false; }; }, [offered]);
  // the app: do its notices show names and titles, or only that there's something?
  const [names, setNames] = useState(true);
  // the app: the end of a focus block is the one thing it says. null: it isn't, or the rest is on; false: switched off just now, on this page
  const [ring, setRing] = useState<boolean | null>(null);
  // the app: how long before a meeting it says so. null: there's no calendar in Kanbo
  const [meet, setMeetRow] = useState<MeetRow | null>(null);
  const readMeet = useCallback(async () => { const row = await meetRow(); if (alive.current) setMeetRow(row); }, []);
  const setBusyBoth = (b: Busy) => { busyRef.current = b; setBusy(b); };

  /** re-read the browser's state (permission, subscription) */
  const refresh = useCallback(async () => {
    if (app) {
      const alone = await phonePush.ringAlone(), shown = await phonePush.details();
      if (!alive.current) return;
      setRing((was) => alone || (was === null ? null : false));
      setNames(shown);
      await readMeet();
    }
    const isOn = await way.isOnHere();
    if (!alive.current) return;
    setAvail(way.availability());
    setOn(isOn);
    if (busyRef.current === "check") setBusyBoth(null);
  }, [way, app, readMeet]);

  useEffect(() => {
    alive.current = true;
    void refresh();
    const off = way.onChange(() => { void refresh(); });
    // back from the browser's site settings, or a permission changed under us
    const onVis = () => { if (document.visibilityState === "visible") void refresh(); };
    document.addEventListener("visibilitychange", onVis);
    let perm: PermissionStatus | null = null;
    const onPerm = () => { void refresh(); };
    try {
      navigator.permissions?.query({ name: "notifications" as PermissionName })
        .then((p) => { if (!alive.current) return; perm = p; p.addEventListener?.("change", onPerm); }, () => {});
    } catch { /* no Permissions API */ }
    return () => {
      alive.current = false;
      off();
      document.removeEventListener("visibilitychange", onVis);
      perm?.removeEventListener?.("change", onPerm);
    };
  }, [refresh, way]);

  const say = (m: Msg | null) => { setMsg(m); setLive(m?.text ?? ""); };

  const said = msg && (
    <p className="kpush-msg" data-tone={msg.tone}>
      <Icon name={msg.tone === "signal" ? "alert" : msg.tone === "ok" ? "check" : "bell"} size={14} sw={2} />
      <span>{msg.text}</span>
    </p>
  );
  const ringRow = !on && ring !== null && (
    <div className="kset-row">
      <Toggle checked={ring} label="When your focus time is up" description={`Your ${inHand()} tells you, even when Kanbo is closed.`}
        onChange={(yes) => { setRing(yes); void phonePush.setRing(yes); }} />
    </div>
  );
  const lead = meet?.allowed === "on" ? leadOf(meet.choice, on) : 0;
  // what's wrong with it on this phone, and where that's put right
  const meetWrong = !lead || !meet ? null : !meet.on ? { text: `It's switched off in this ${inHand()}'s settings, so nothing is said.`, press: "Open settings", go: () => phonePush.openSettings() }
    : !meet.exact ? { text: `Android may bring it late, or not at all when your ${inHand()} has been lying still.`, press: "Alarms & reminders", go: onTime } : null;
  const meetingRow = meet && (<>
    <div className="kset-row">
      <div className="kset-row-text">
        <label htmlFor={`${descId}-meet`} className="kset-row-label">Before a meeting</label>
        <span id={`${descId}-meet-d`} className="kset-row-desc">
          {meet.allowed === "off" ? phonePush.denied() : "Also in quiet hours and when Kanbo is closed, for a week after you last opened it. A meeting made, moved or cancelled since then isn't known yet."}
        </span>
      </div>
      <div className="kset-row-ctl">
        {meet.allowed === "off" ? <Button size="sm" onClick={() => { void phonePush.openSettings(); }}>Open settings</Button> : (
          <select id={`${descId}-meet`} className="kset-input kpush-at" aria-describedby={`${descId}-meet-d`} value={String(lead)}
            onChange={(e) => { say(null); void setMeet(Number(e.target.value), on).then((a) => { if (alive.current && a === "ask") say({ tone: "neutral", text: "Notifications weren't allowed. Choose this again when you're ready." }); return readMeet(); }); }}>
            {LEADS.map((min) => <option key={min} value={min}>{min ? `${min} minutes` : "None"}</option>)}
          </select>
        )}
      </div>
    </div>
    {meetWrong && (
      <div className="kset-row kpush-sub">
        <div className="kset-row-text"><span className="kset-row-desc">{meetWrong.text}</span></div>
        <div className="kset-row-ctl"><Button size="sm" onClick={() => { void meetWrong.go(); }}>{meetWrong.press}</Button></div>
      </div>
    )}
  </>);
  const namesRow = (on || ring || lead > 0) && (
    <div className="kset-row">
      <Toggle checked={names} label="Show names and titles" description={`Turn this off if other people see your ${inHand()}.`}
        onChange={() => { const to = !names; setNames(to); void phonePush.setDetails(to).then((ok) => { if (alive.current && !ok) { setNames(!to); say({ tone: "signal", text: "That couldn't be saved. Check your connection and try again." }); } }); }} />
    </div>
  );

  if (!demo && avail === "unconfigured") {
    return app && (ringRow || meetingRow) ? <div className="kpush-panel"><SetGroup title="Push notifications">{ringRow}{meetingRow}{said}{namesRow}</SetGroup><span className="sr-only" role="status" aria-live="polite">{live}</span></div> : <SoonRow alone />;
  }

  const toggleDevice = async () => {
    if (busyRef.current) return;
    say(null);
    if (on) {
      setBusyBoth("disable");
      if (app) phonePush.chose(false);
      await way.disable();
      if (!alive.current) return;
      setOn(false);
      setRing((was) => (was === null ? null : false));   // (it went along with the rest)
      void readMeet();
      setBusyBoth(null);
      setLive("Notifications are off for this device.");
      return;
    }
    setBusyBoth("enable");
    const r = await way.enable();
    if (app && (r.ok || r.reason !== "failed")) phonePush.chose(r.ok);   // (a no to the phone's own question is one too)
    if (!alive.current) return;
    setBusyBoth(null);
    const a = way.availability();
    setAvail(a);
    if (app) void readMeet();
    if (r.ok) {
      setOn(true);
      setLive("Notifications are on for this device.");
    } else if (!demo && (a === "denied" || a === "unsupported")) {
      setLive(r.message); // the row itself now explains it
    } else {
      say({ tone: r.reason === "dismissed" ? "neutral" : "signal", text: r.message });
    }
  };

  const test = async () => {
    if (busyRef.current) return;
    setBusyBoth("test");
    say(null);
    const r = await way.test();
    if (!alive.current) return;
    setBusyBoth(null);
    if (r.ok) {
      setLive(r.message);
      if (toast) toast.success(r.message); else say({ tone: "ok", text: r.message });
    } else {
      say({ tone: "signal", text: r.message });
    }
  };

  const prefOn = (k: string) => notifyPrefs[k] !== false;
  const togglePref = (k: string) => onSaveNotifyPrefs?.({ ...notifyPrefs, [k]: !prefOn(k) });

  const blocked = !demo && (avail === "denied" || avail === "unsupported");
  const deviceDesc = blocked
    ? (avail === "denied" ? way.denied() : way.unsupported())
    : busy === "check" ? "Checking this device…"
    : on ? (demo ? "On. In the demo, the test notification is shown right here." : "On. Kanbo can reach this device, even when it's closed.")
    : demo ? "Try it out. The demo shows notifications on this device only."
    : "Get a notification here when something needs you, even when Kanbo is closed.";

  return (
    <div className="kpush-panel">
      <SetGroup title="Push notifications" action={demo ? <Pill tone="neutral">Demo</Pill> : undefined}>
        {/* SetRow's markup, with the description's id so the switch can point at it */}
        <div className="kset-row kpush-device">
          <div className="kset-row-text">
            <span className="kset-row-label">On this device</span>
            <span id={descId} className="kset-row-desc">{deviceDesc}</span>
          </div>
          <div className="kset-row-ctl">
            {blocked && app && avail === "denied" ? <Button size="sm" onClick={() => { void phonePush.openSettings(); }}>Open settings</Button> : blocked ? (
              <span className="kpush-state" style={{ color: avail === "denied" ? "var(--signal, var(--st-blocked))" : "var(--ink-3)" }}>
                <Icon name={avail === "denied" ? "lock" : "alert"} size={14} sw={2} />
                {avail === "denied" ? "Blocked" : "Not available"}
              </span>
            ) : (
              <span className="kpush-ctl">
                {(busy === "enable" || busy === "disable" || busy === "check") && <span className="kspin" aria-hidden="true" />}
                <button type="button" role="switch" className="ktoggle-switch kpush-switch"
                  aria-checked={on} aria-label="Push notifications on this device" aria-describedby={descId}
                  aria-busy={busy === "enable" || busy === "disable" || undefined}
                  disabled={busy === "check"} onClick={() => { void toggleDevice(); }}>
                  <span className="ktoggle-thumb" aria-hidden="true" />
                </button>
              </span>
            )}
          </div>
        </div>
        {said}
        {on && !blocked && (
          <SetRow label="Send a test notification" desc="Check one arrives, and see how it looks on this device.">
            <Button size="sm" icon="send" loading={busy === "test"} onClick={() => { void test(); }}>Send test</Button>
          </SetRow>
        )}
        {app && !blocked && ringRow}
        {app && !blocked && meetingRow}
        {app && !blocked && namesRow}
      </SetGroup>
      <SetGroup title="Push me about">
        {PUSH_KINDS.map((k) => (
          <Fragment key={k.key}>
            <div className="kset-row">
              <Toggle checked={prefOn(pushPrefKey(k.key))} onChange={() => togglePref(pushPrefKey(k.key))}
                label={k.label} description={k.key === "due" && timed ? "What's due, each morning, and a task with a time when it's time." : k.hint} disabled={!onSaveNotifyPrefs} />
            </div>
            {k.key === "due" && timed && prefOn(pushPrefKey("due")) && (
              <div className="kset-row kpush-sub">
                <div className="kset-row-text">
                  <label htmlFor={`${descId}-at`} className="kset-row-label">Tasks with a time</label>
                  <span id={`${descId}-at-d`} className="kset-row-desc">Not during your quiet hours.</span>
                </div>
                <div className="kset-row-ctl">
                  <select id={`${descId}-at`} className="kset-input kpush-at" aria-describedby={`${descId}-at-d`} disabled={!onSaveNotifyPrefs}
                    value={String(dueLeadOf(notifyPrefs) ?? "off")}
                    onChange={(e) => onSaveNotifyPrefs?.({ ...notifyPrefs, due_at: e.target.value === "off" ? false : Number(e.target.value) })}>
                    {DUE_AT.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                </div>
              </div>
            )}
          </Fragment>
        ))}
      </SetGroup>
      <SetNote>
        {demo
          ? "This is the demo: nothing leaves your browser."
          : "These choices apply on every device where push is on. Email has its own settings."}
      </SetNote>
      <SoonRow />
      <span className="sr-only" role="status" aria-live="polite">{live}</span>
    </div>
  );
}
