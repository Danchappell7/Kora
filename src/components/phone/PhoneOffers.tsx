/* Today, in the iPhone and Android app: one quiet card, when there's a reason for it. "Know when something needs you" once a task has a time
   or somebody gave them one; another day "Put your day on your Home Screen". Which, when and how often is lib/phoneOffers.ts.
   On an iPhone the question before the phone's own has one button and no way round it (Apple's guidelines on privacy): not pressed, the card
   is gone with the next visit. */
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Button } from "../primitives";
import { useToast } from "../Toast";
import { inHand, platform } from "../../lib/native";
import { phonePush } from "../../lib/phoneNotices";
import { dayIsTheirs, mayOffer, offered, offersOf, putOnHomeScreen, ringsFor, SEEN_MS, SETTLE_MS, type HomeScreen, type OfferId } from "../../lib/phoneOffers";
import { busyHere, inFrontSince, useVisits } from "../../lib/whileAway";
import type { Task } from "../../data/types";

export interface PhoneOffersProps {
  me: string;
  /** theirs, in every workspace */
  tasks: Task[];
  home: HomeScreen | null;
  /** they've answered about the widget, on whichever phone */
  widgetAnswered: boolean;
  /** "Get set up" has the widget in its list on this page already */
  widgetListed: boolean;
  online: boolean;
  /** how to put it there by hand */
  onSteps: () => void;
  /** for their own record */
  onAnswered: (id: OfferId) => void;
}
interface Shown { id: OfferId; visit: number; /** notices: switched off for Kanbo in the phone itself */ off?: boolean }

export function PhoneOffers({ me, tasks, home, widgetAnswered, widgetListed, online, onSteps, onAnswered }: PhoneOffersProps) {
  const visit = useVisits(), toast = useToast(), iphone = platform() === "ios";
  const [shown, setShown] = useState<Shown | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const now = shown?.visit === visit && !offersOf(me)[shown.id]?.answer ? shown : null;      // (or answered in Settings meanwhile)
  const rings = ringsFor(tasks, me), theirs = dayIsTheirs(tasks, me, offersOf(me), visit) && !widgetAnswered && !widgetListed && !!home && !home.there;

  useEffect(() => {
    if (now || !online || !(rings || theirs)) return;
    let over = false, looking = false;
    const pick = async (): Promise<Shown | null> => {
      if (rings && mayOffer("notices", offersOf(me), visit)) {
        if (await phonePush.isOnHere()) offered(me, "notices", { visit: 0, answer: "yes" });       // (switched on in Settings)
        else { const way = phonePush.availability(); if (way === "ready" || way === "denied") return { id: "notices", visit, off: way === "denied" }; }
      }
      return theirs && mayOffer("widget", offersOf(me), visit) ? { id: "widget", visit } : null;
    };
    const look = () => {
      if (looking || document.visibilityState === "hidden" || Date.now() - inFrontSince() < SETTLE_MS || busyHere()) return;
      looking = true;
      pick().then((one) => {
        looking = false;
        if (over || (one && busyHere())) return;              // (they've opened something meanwhile: a moment later, then)
        window.clearInterval(every);
        if (one) setShown(one);
      }, () => { looking = false; window.clearInterval(every); });
    };
    const every = window.setInterval(look, 1000);
    return () => { over = true; window.clearInterval(every); };
  }, [now, online, rings, theirs, me, visit]);

  const id = now?.id;
  useEffect(() => {
    if (!id || offersOf(me)[id]) return;
    const t = window.setTimeout(() => { if (document.visibilityState !== "hidden") offered(me, id, { visit }); }, SEEN_MS);
    return () => window.clearTimeout(t);
  }, [id, me, visit]);

  const answer = (which: OfferId, yes: boolean) => { offered(me, which, { visit, answer: yes ? "yes" : "no" }); setShown(null); setError(""); onAnswered(which); };
  const switchOn = async () => {
    setBusy(true); setError("");
    const r = await phonePush.enable();
    setBusy(false);
    if (r.ok) { answer("notices", true); toast.success(`Notifications are on for this ${inHand()}.`); }
    else if (r.reason === "failed") setError(r.message);      // (not their no: they can press it again)
    else answer("notices", false);
  };
  // off to the phone's own settings, and back: what they did there is their answer
  const away = useRef(false), back = useRef(switchOn);
  back.current = switchOn;
  useEffect(() => {
    const seen = () => { if (away.current && document.visibilityState !== "hidden") { away.current = false; void back.current(); } };
    document.addEventListener("visibilitychange", seen);
    return () => document.removeEventListener("visibilitychange", seen);
  }, []);

  if (!now) return null;
  const notNow = <Button variant="ghost" size="lg" disabled={busy} onClick={() => answer(now.id, false)}>Not now</Button>;
  if (now.id === "widget") return (
    <Card title="Put your day on your Home Screen" text="See what’s due and tick things off without opening Kanbo.">
      <Button variant="secondary" size="lg" onClick={() => { answer("widget", true); void putOnHomeScreen(home).then((asked) => { if (!asked) onSteps(); }); }}>{home?.add ? "Add it" : "Show me how"}</Button>
      {notNow}
    </Card>
  );
  return now.off ? (
    <Card title="Know when something needs you" text={`Notifications are off for Kanbo. Turn them on in your ${inHand()}’s settings.`} error={error}>
      <Button variant="primary" size="lg" loading={busy} onClick={() => { away.current = true; void phonePush.openSettings(); }}>Open settings</Button>
      {notNow}
    </Card>
  ) : (
    <Card title="Know when something needs you" text="Kanbo tells you when someone gives you a task, mentions you or asks for your approval, and when a task is due. You choose which in Settings." error={error}>
      <Button variant="primary" size="lg" loading={busy} onClick={() => void switchOn()}>{iphone ? "Continue" : "Turn on notifications"}</Button>
      {!iphone && notNow}
    </Card>
  );
}

function Card({ title, text, error, children }: { title: string; text: string; error?: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className="koffer" aria-labelledby={id}>
      <style>{OFFER_CSS}</style>
      <h2 id={id}>{title}</h2>
      <p>{text}</p>
      {error && <p className="koffer-err" role="alert">{error}</p>}
      <div className="koffer-acts">{children}</div>
    </section>
  );
}

const OFFER_CSS = `
.koffer { padding: 16px; border-radius: var(--r-lg, 12px); background: var(--surface, var(--surface-raised)); box-shadow: var(--e1, 0 0 0 1px var(--hairline)); }
.koffer h2 { margin: 0; font: 600 16px/24px var(--font-head); letter-spacing: -0.01em; color: var(--ink); text-wrap: balance; }
.koffer p { margin: 4px 0 0; max-width: 560px; font: 400 14px/20px var(--font-ui, var(--font-display)); color: var(--ink-2); text-wrap: pretty; }
.koffer .koffer-err { color: var(--signal, var(--prio-urgent)); }
.koffer-acts { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
`;
