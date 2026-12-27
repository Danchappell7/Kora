/* KANBO CRM — when a sequence sends, what stops it, and who can use it. Part of the draft until it's published (access applies at once). */
import { useId, useMemo } from "react";
import type { Level, Sequence, SequenceSettings } from "../../../../supabase/functions/_shared/crm/types";
import type { SequenceProblem } from "../../../../supabase/functions/_shared/crm/sequence";
import { useCrm } from "../../data/store";
import { LevelPicker } from "../../kit";
import { CrmLink } from "../../router";
import { footerLine } from "../email/Composer";
import { Button, Pill, Toggle } from "../email/ui";
import { waitsWhenAway, zoneName } from "./model";

const FEW = ["Europe/London", "Europe/Dublin", "Europe/Paris", "Europe/Berlin", "America/New_York", "America/Chicago", "America/Los_Angeles", "Asia/Dubai", "Asia/Singapore", "Asia/Tokyo", "Australia/Sydney", "UTC"];
export function SettingsTab({ sequence, settings, problems, readOnly, onChange, onAccess, onDelete }: {
  sequence: Sequence; settings: SequenceSettings; problems: SequenceProblem[]; readOnly: boolean; onChange(s: SequenceSettings): void; onAccess(l: Level): void; onDelete(): void;
}) {
  const crm = useCrm();
  const uid = useId();
  const zones = useMemo(() => {
    let all: string[] = [];
    try { all = (Intl as unknown as { supportedValuesOf?(k: string): string[] }).supportedValuesOf?.("timeZone") ?? []; } catch { /* older browser */ }
    return [...new Set([settings.timezone, ...(all.length ? all : FEW)])];
  }, [settings.timezone]);
  const set = (p: Partial<SequenceSettings>) => onChange({ ...settings, ...p });
  const bad = (f: SequenceProblem["field"]) => problems.filter((p) => p.field === f).map((p) => <p key={p.message} className="kce-field-error">{p.message}</p>);
  return (
    <div className="kce-sq-settings">
      <section aria-labelledby={`${uid}-a`}>
        <h3 id={`${uid}-a`}>When emails go</h3>
        <div className="kce-sq-hours">
          <label className="kce-field"><span>From</span><input type="time" className="kfield" value={settings.from} disabled={readOnly} onChange={(e) => set({ from: e.target.value })} /></label>
          <label className="kce-field"><span>Until</span><input type="time" className="kfield" value={settings.to} disabled={readOnly} onChange={(e) => set({ to: e.target.value })} /></label>
          <label className="kce-field"><span>Time zone</span><select className="kfield" value={settings.timezone} disabled={readOnly} onChange={(e) => set({ timezone: e.target.value })}>{zones.map((z) => <option key={z} value={z}>{zoneName(z)} ({z.split("/")[0].replace(/_/g, " ")})</option>)}</select></label>
        </div>
        {bad("window")}{bad("timezone")}
        <Toggle checked={settings.businessDays} disabled={readOnly} onChange={(businessDays) => set({ businessDays })} label="Working days only" description="Nothing goes on a Saturday or Sunday, and waits count Monday to Friday." />
      </section>
      <section aria-labelledby={`${uid}-b`}>
        <h3 id={`${uid}-b`}>What stops it</h3>
        <div className="kce-sq-always"><span><b>When they reply</b><span>The moment someone answers, it's a conversation and yours to carry on.</span></span><Pill tone="ok">Always</Pill></div>
        <Toggle checked={settings.exitOnMeeting} disabled={readOnly} onChange={(exitOnMeeting) => set({ exitOnMeeting })} label="When a meeting is booked" description="A meeting with them in a connected calendar ends the sequence." />
      </section>
      <section aria-labelledby={`${uid}-w`}>
        <h3 id={`${uid}-w`}>What makes it wait</h3>
        <Toggle checked={waitsWhenAway(settings)} disabled={readOnly} onChange={(pauseWhenAway) => set({ pauseWhenAway })} label="Wait while someone's away" description="When their out-of-office answers, the next email waits until they're back: the day it says, or five days if it doesn't say. You can still send to any of them sooner, from People." />
      </section>
      <section aria-labelledby={`${uid}-c`}>
        <h3 id={`${uid}-c`}>At the end of every email</h3>
        <p className="kce-sq-foot">{footerLine(crm.settings)}</p>
        <p className="kce-hint">Anyone who uses it is left out of every sequence and mass email from then on. {crm.isAdmin && <CrmLink to={{ page: "settings", section: "email" }} className="kce-link">Change the wording</CrmLink>}</p>
      </section>
      <section aria-labelledby={`${uid}-d`}>
        <h3 id={`${uid}-d`}>Who can use it</h3>
        <div className="kce-sq-access"><span>Everyone in {crm.members.length > 1 ? "the workspace" : "your workspace"}</span><LevelPicker label="Everyone's access" value={sequence.access.workspace} disabled={readOnly} onChange={onAccess} /></div>
        <p className="kce-hint">Admins and whoever made it always have full access. People who can edit can add others to it.</p>
      </section>
      {!readOnly && <section aria-labelledby={`${uid}-e`}><h3 id={`${uid}-e`}>Delete</h3><p className="kce-hint">Everyone in it stops getting emails, and its results go. This can't be undone.</p><Button variant="ghost" icon="trash" onClick={onDelete}>Delete this sequence</Button></section>}
    </div>
  );
}
