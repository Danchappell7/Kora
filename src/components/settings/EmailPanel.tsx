/* ============================================================
   KANBO — Settings › Email (0060, Email in Kanbo).                [email]
   Your private Kanbo address (copy; get a new one), where forwarded
   emails land, the extra addresses you send from (verified by a link),
   replying to Kanbo's emails, and — for a business's owner — the
   switch that lets its people email others from tasks.
   Shown only while the gate is on (lib/emailInKanbo). A platform admin
   sees "waiting for its first test email" when 0060 is in and switched
   on but the owner's hello@ test hasn't arrived. Otherwise nothing.
   ============================================================ */
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Button, Icon, Pill, Toggle } from "../primitives";
import { copyText, useOptionalToast } from "../rituals/shared";
import { SetGroup, SetNote, SetRow } from "../integrations/settingsBits";
import {
  EmailError, emailOn, emailWaiting, getBusinessEmailSettings, getEmailSettings, regenerateEmailAddress, removeEmailSender,
  setBusinessOutbound, setEmailPlace, setEmailReplies, useEmailGate, verifyEmailSender, EMAIL_COPY,
} from "../../lib/emailInKanbo";
import { EMAIL_LIMITS, validAddress, type BusinessEmailSettings, type EmailSettings } from "../../lib/emailContract";
import "./email.css";

export interface EmailPlaceGroup {
  workspaceId: string;
  workspaceName: string;
  /** the business's projects you can add tasks to (the server checks again) */
  projects: { id: string; name: string }[];
}

export interface EmailPanelProps {
  /** a platform admin (profile.isAdmin): sees "waiting" before the first test email */
  isAdmin?: boolean;
  /** Personal is always offered; then these, grouped by business */
  places?: EmailPlaceGroup[];
  /** the businesses you own (their switch for emailing outsiders) */
  ownedBusinesses?: { id: string; name: string }[];
}

const PERSONAL_VALUE = "personal";
const placeValue = (ws: string | null, project: string) => (ws ? `${ws}|${project}` : PERSONAL_VALUE);
const msgOf = (e: unknown) => (e instanceof EmailError ? e.message : EMAIL_COPY.failed);

export function EmailPanel({ isAdmin, places = [], ownedBusinesses = [] }: EmailPanelProps) {
  const gate = useEmailGate();
  if (!emailOn(gate)) {
    if (isAdmin && emailWaiting(gate)) {
      return (
        <div className="kem" data-state="waiting">
          <SetGroup title="Email in Kanbo">
            <SetRow icon={<Icon name="hourglass" size={16} sw={1.75} />} label="Waiting for the first test email"
              desc="Email in Kanbo is installed and waiting for its first test email (DEPLOYMENT.md Step 21.7). Nobody else sees anything yet." />
          </SetGroup>
        </div>
      );
    }
    return null;
  }
  return <EmailPanelOn places={places} ownedBusinesses={ownedBusinesses} />;
}

function EmailPanelOn({ places, ownedBusinesses }: { places: EmailPlaceGroup[]; ownedBusinesses: { id: string; name: string }[] }) {
  const toast = useOptionalToast();
  const ids = "kem" + useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const alive = useRef(true);
  const [settings, setSettings] = useState<EmailSettings | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [businesses, setBusinesses] = useState<BusinessEmailSettings[]>([]);
  const [problem, setProblem] = useState<{ where: string; text: string } | null>(null);
  const [said, setSaid] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirmNew, setConfirmNew] = useState(false);
  const [newAddr, setNewAddr] = useState("");
  const [switchOn, setSwitchOn] = useState<string | null>(null);
  const copyTimer = useRef(0);
  const ownedKey = ownedBusinesses.map((b) => b.id).join(",");

  const announce = (msg: string) => { if (toast) toast.success(msg); else setSaid(msg); };

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const s = await getEmailSettings();
      if (alive.current) setSettings(s);
    } catch (e) { if (alive.current) setLoadError(msgOf(e)); }
  }, []);

  useEffect(() => {
    alive.current = true;
    void load();
    return () => { alive.current = false; window.clearTimeout(copyTimer.current); };
  }, [load]);

  // the businesses you own: one switch each (rows the server says you can't change are left out)
  useEffect(() => {
    let live = true;
    const wsIds = ownedKey ? ownedKey.split(",") : [];
    void Promise.all(wsIds.map((id) => getBusinessEmailSettings(id).then((b) => b, () => null))).then((rows) => {
      if (live) setBusinesses(rows.filter((b): b is BusinessEmailSettings => !!b && b.canChange));
    });
    return () => { live = false; };
  }, [ownedKey]);

  const run = async (key: string, where: string, fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(key);
    setProblem(null);
    try { await fn(); } catch (e) { if (alive.current) setProblem({ where, text: msgOf(e) }); }
    finally { if (alive.current) setBusy(null); }
  };

  if (!settings) {
    return (
      <div className="kem" data-state={loadError ? "error" : "loading"}>
        <SetGroup title="Your Kanbo address">
          {loadError ? (
            <SetRow label="Your email settings didn't load" desc={loadError}>
              <Button size="sm" icon="refresh" loading={retrying} onClick={() => { setRetrying(true); void load().finally(() => { if (alive.current) setRetrying(false); }); }}>Try again</Button>
            </SetRow>
          ) : (
            <div className="kset-row"><span className="kskel kem-skel" role="status"><span className="sr-only">Getting your Kanbo address…</span></span></div>
          )}
        </SetGroup>
      </div>
    );
  }

  const copy = async () => {
    const ok = await copyText(settings.address);
    if (!alive.current) return;
    if (ok) {
      setCopied(true);
      window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => { if (alive.current) setCopied(false); }, 2000);
      announce("Kanbo address copied");
    } else setProblem({ where: "address", text: "Couldn't copy automatically. Select the address and copy it." });
  };

  const regenerate = () => run("regenerate", "address", async () => {
    const s = await regenerateEmailAddress();
    if (!alive.current) return;
    setSettings(s); setConfirmNew(false); setCopied(false);
    announce("New Kanbo address ready. The old one no longer works.");
  });

  const pickPlace = (value: string) => run("place", "place", async () => {
    const [ws, project] = value === PERSONAL_VALUE ? [null, "p-personal"] : value.split("|");
    const s = await setEmailPlace(ws, project);
    if (alive.current) { setSettings(s); announce("Saved"); }
  });

  const addSender = (e: FormEvent) => {
    e.preventDefault();
    const address = newAddr.trim().toLowerCase();
    if (!validAddress(address)) { setProblem({ where: "senders", text: "Enter an email address like name@example.com." }); return; }
    if (address === settings.accountEmail.toLowerCase() || settings.senders.some((s) => s.address === address)) {
      setProblem({ where: "senders", text: "That address is already on your list." });
      return;
    }
    void run("add", "senders", async () => {
      const s = await verifyEmailSender(address);
      if (!alive.current) return;
      setSettings(s); setNewAddr("");
      announce(`We sent a link to ${address}. Open it while signed in to Kanbo.`);
    });
  };

  const removeSender = (id: string, address: string) => run(`remove:${id}`, "senders", async () => {
    const s = await removeEmailSender(id);
    if (alive.current) { setSettings(s); announce(`${address} removed`); }
  });

  const toggleReplies = (on: boolean) => run("replies", "replies", async () => {
    const s = await setEmailReplies(on);
    if (alive.current) setSettings(s);
  });

  const setOutbound = (ws: string, on: boolean) => run(`biz:${ws}`, `biz:${ws}`, async () => {
    const b = await setBusinessOutbound(ws, on);
    if (!alive.current) return;
    setBusinesses((xs) => xs.map((x) => (x.workspaceId === ws ? { ...b, canChange: true } : x)));
    setSwitchOn(null);
  });

  const placeOptions = places.filter((g) => g.projects.length > 0);
  const current = placeValue(settings.place.workspaceId, settings.place.projectId);
  const known = current === PERSONAL_VALUE || placeOptions.some((g) => g.projects.some((p) => placeValue(g.workspaceId, p.id) === current));
  const bizName = (ws: string) => ownedBusinesses.find((b) => b.id === ws)?.name || "this business";
  const err = (where: string) => problem?.where === where
    ? <p className="kem-err" role="alert"><Icon name="alert" size={14} sw={2} />{problem.text}</p> : null;

  return (
    <div className="kem" data-state="ready">
      {/* ---------- your private address ---------- */}
      <SetGroup title="Your Kanbo address" action={<Pill tone="neutral" icon="lock">Private</Pill>}>
        <div className="kset-row kem-addr-row">
          <div className="kset-row-text">
            <label className="kset-row-label" htmlFor={`${ids}-addr`}>Forward or BCC emails here</label>
            <span id={`${ids}-addr-d`} className="kset-row-desc">
              Forward or BCC an email here to make it a task. Use Bcc, not Cc, so replies don't come back here.
              The subject becomes the title, the text the description, and attachments are added.
              Only emails from your own addresses are added.
            </span>
          </div>
          <div className="kem-field">
            <input id={`${ids}-addr`} className="kem-input" type="text" readOnly value={settings.address} spellCheck={false}
              aria-describedby={`${ids}-addr-d`} onFocus={(e) => e.currentTarget.select()} />
            <Button size="md" icon={copied ? "check" : "copy"} onClick={() => { void copy(); }} aria-label={copied ? "Kanbo address copied" : "Copy Kanbo address"}>
              {copied ? "Copied" : "Copy"}
            </Button>
          </div>
        </div>
        <SetRow label="Get a new address" desc="Use this if your address has been shared with someone it shouldn't have.">
          <Button size="sm" icon="refresh" aria-expanded={confirmNew} onClick={() => setConfirmNew(true)}>Get a new address</Button>
        </SetRow>
        {confirmNew && (
          <div className="kem-confirm" role="group" aria-labelledby={`${ids}-new-t`} aria-describedby={`${ids}-new-d`}
            onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setConfirmNew(false); } }}>
            <h4 id={`${ids}-new-t`} className="kem-confirm-title">Get a new address?</h4>
            <p id={`${ids}-new-d`} className="kem-confirm-text">Your old address stops working straight away.</p>
            <div className="kem-confirm-acts">
              <Button size="sm" variant="ghost" onClick={() => setConfirmNew(false)} disabled={busy === "regenerate"}>Cancel</Button>
              <Button size="sm" variant="danger" loading={busy === "regenerate"} onClick={() => { void regenerate(); }}>Get a new address</Button>
            </div>
          </div>
        )}
        {err("address")}
      </SetGroup>

      {/* ---------- where forwarded emails land ---------- */}
      <SetGroup title="New tasks go to">
        <div className="kset-row">
          <div className="kset-row-text">
            <label className="kset-row-label" htmlFor={`${ids}-place`}>Emails you forward become tasks in</label>
            <span className="kset-row-desc">Personal, or a team project where you can add tasks.</span>
          </div>
          <div className="kset-row-ctl">
            <select id={`${ids}-place`} className="kem-select" value={known ? current : PERSONAL_VALUE} disabled={busy === "place"}
              onChange={(e) => { void pickPlace(e.target.value); }}>
              <option value={PERSONAL_VALUE}>Personal</option>
              {placeOptions.map((g) => (
                <optgroup key={g.workspaceId} label={g.workspaceName}>
                  {g.projects.map((p) => <option key={p.id} value={placeValue(g.workspaceId, p.id)}>{p.name}</option>)}
                </optgroup>
              ))}
            </select>
          </div>
        </div>
        {!settings.placeOk && (
          <p className="kem-warn" role="status"><Icon name="alert" size={14} sw={2} />
            You can't add tasks to that project any more, so emails go to Personal. Choose another place.</p>
        )}
        {err("place")}
      </SetGroup>

      {/* ---------- addresses you send from ---------- */}
      <SetGroup title="Addresses you send from">
        <SetRow label={<span className="kem-mono">{settings.accountEmail || "Your login email"}</span>} desc="The email you sign in with.">
          <Pill tone="neutral">Your login</Pill>
        </SetRow>
        {settings.senders.map((s) => (
          <SetRow key={s.id} label={<span className="kem-mono">{s.address}</span>}
            desc={s.verified ? undefined : "Check your inbox: we sent a link. Open it while signed in to Kanbo."}>
            <span className="kem-pair">
              {s.verified ? <Pill tone="ok" icon="check">Verified</Pill> : <Pill tone="warn" icon="clock">Not verified yet</Pill>}
              <Button size="sm" variant="ghost" loading={busy === `remove:${s.id}`} onClick={() => { void removeSender(s.id, s.address); }}
                aria-label={`Remove ${s.address}`}>Remove</Button>
            </span>
          </SetRow>
        ))}
        {settings.senders.length < EMAIL_LIMITS.senders && (
          <form className="kset-row kem-add" onSubmit={addSender} noValidate>
            <div className="kset-row-text">
              <label className="kset-row-label" htmlFor={`${ids}-new`}>Add an address</label>
              <span className="kset-row-desc">Another address you forward from, such as a work email. We'll email it a link to check it's yours.</span>
            </div>
            <div className="kem-field">
              <input id={`${ids}-new`} className="kset-input kem-input" type="email" inputMode="email" autoComplete="email" spellCheck={false}
                placeholder="name@example.com" value={newAddr} disabled={busy === "add"}
                aria-invalid={problem?.where === "senders" || undefined}
                onChange={(e) => { setNewAddr(e.target.value); if (problem?.where === "senders") setProblem(null); }} />
              <Button size="md" type="submit" loading={busy === "add"} disabled={!newAddr.trim()}>Add</Button>
            </div>
          </form>
        )}
        {err("senders")}
      </SetGroup>

      {/* ---------- reply by email ---------- */}
      <SetGroup title="Replies">
        <div className="kset-row">
          <Toggle checked={settings.repliesOn} disabled={busy === "replies"} onChange={(v) => { void toggleReplies(v); }}
            label="Reply to Kanbo's emails"
            description="Emails about a task (assigned, mentions, comments, approvals) can be answered by email. Your reply is added as a comment." />
        </div>
        {err("replies")}
      </SetGroup>

      {/* ---------- the business switch (owners) ---------- */}
      {businesses.length > 0 && (
        <SetGroup title="Emailing people outside Kanbo">
          {businesses.map((b) => {
            const name = bizName(b.workspaceId);
            const canTurnOn = !b.blocked && b.oldEnough;
            const desc = b.blocked ? "Switched off by Kanbo."
              : !b.oldEnough && !b.outboundOn ? "Available 7 days after the business was created."
              : `${b.sentToday} of ${b.dailyCap} emails sent today.`;
            return (
              <div key={b.workspaceId}>
                <div className="kset-row">
                  <Toggle checked={b.outboundOn} disabled={busy === `biz:${b.workspaceId}` || (!b.outboundOn && !canTurnOn)}
                    onChange={(v) => { if (v) setSwitchOn(b.workspaceId); else void setOutbound(b.workspaceId, false); }}
                    label={`Let people in ${name} email people outside Kanbo from tasks`} description={desc} />
                </div>
                {switchOn === b.workspaceId && (
                  <div className="kem-confirm" data-tone="calm" role="group" aria-labelledby={`${ids}-on-${b.workspaceId}`}
                    onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setSwitchOn(null); } }}>
                    <p id={`${ids}-on-${b.workspaceId}`} className="kem-confirm-text">
                      People in {name} will be able to email anyone from a task. Each email shows their name and {name}. Switch on?
                    </p>
                    <div className="kem-confirm-acts">
                      <Button size="sm" variant="ghost" onClick={() => setSwitchOn(null)}>Cancel</Button>
                      <Button size="sm" variant="primary" loading={busy === `biz:${b.workspaceId}`} onClick={() => { void setOutbound(b.workspaceId, true); }}>Switch on</Button>
                    </div>
                  </div>
                )}
                {err(`biz:${b.workspaceId}`)}
              </div>
            );
          })}
        </SetGroup>
      )}
      <SetNote>Kanbo shows emails as plain text. Replies to an email sent from a task come back to that task.</SetNote>
      {!toast && <span className="sr-only" role="status" aria-live="polite">{said}</span>}
    </div>
  );
}
