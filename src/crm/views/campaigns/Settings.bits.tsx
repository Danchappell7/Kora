/* What the parts of Campaigns' settings share: copying, asking and saving, something chosen in place, and what a brand still needs. */
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { Brand, CampaignSetup, SendingDomain } from "../../../../supabase/functions/_shared/campaigns/types";
import { Icon, IconButton } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import type { CrmBackend } from "../../data/backend";
import { useCrm } from "../../data/store";
import { errorText } from "../email/lib";
import { Note } from "../settings/bits";
import "./settings.css";

export interface PartProps { setup: CampaignSetup; reload(): void; /** may change it: everybody else who's in Campaigns can only look */ admin: boolean }

/** Why a form wasn't saved, at its top and brought into view: whoever pressed the button may be at its foot. */
export function Failed({ children }: { children: string }) {
  const at = useRef<HTMLDivElement>(null);
  useEffect(() => { at.current?.scrollIntoView?.({ block: "nearest" }); }, [children]);
  return <div ref={at}><Note tone="error">{children}</Note></div>;
}

/** Copies, and says what: a browser that won't let us is told of too. */
export function useCopy(): (text: string, what: string) => Promise<boolean> {
  const toast = useToast();
  return useCallback(async (text, what) => {
    try { await navigator.clipboard.writeText(text); toast.success(`${what} copied.`); return true; } catch { toast.error("Your browser didn’t allow copying. Select the text and copy it instead."); return false; }
  }, [toast]);
}
/** Runs one change, one at a time, and shows why it couldn't. What it gives back is undefined then. */
export function useRun(): [busy: string | null, run: <T>(what: string, fn: (b: CrmBackend) => Promise<T>, or: string) => Promise<{ ok: T } | undefined>] {
  const crm = useCrm(), toast = useToast(), [busy, setBusy] = useState<string | null>(null), on = useRef(false), backend = useRef(crm.backend);
  backend.current = crm.backend;
  const run = useCallback(async <T,>(what: string, fn: (b: CrmBackend) => Promise<T>, or: string): Promise<{ ok: T } | undefined> => {
    if (on.current) return undefined;
    on.current = true; setBusy(what);
    try { return { ok: await fn(backend.current) }; } catch (e) { toast.error(errorText(e, or)); return undefined; } finally { on.current = false; setBusy(null); }
  }, [toast]);
  return [busy, run];
}

/** Something chosen in place: it shows at once, and until the page's own copy (`stamp`) has been read again, so nothing jumps back for a moment. What's sent is
 *  only what was chosen (`mine`: a change to whatever is there by then), one save after the other. When it can't be saved, what's saved shows again. */
export function useChosen<T>(saved: T, stamp: unknown, send: (mine: (now: T) => T) => Promise<unknown>): [T, (f: (now: T) => T) => void, boolean] {
  const [mine, setMine] = useState<{ v: T; /** saved while the page had this copy */ under?: { stamp: unknown } } | null>(null);
  const line = useRef<{ busy: boolean; next: ((now: T) => T)[] }>({ busy: false, next: [] }), at = useRef(stamp), go = useRef(send), shown = useRef(saved), alive = useRef(true);
  at.current = stamp; go.current = send; shown.current = mine ? mine.v : saved;
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { setMine((m) => (m?.under && m.under.stamp !== stamp ? null : m)); }, [stamp, mine]);
  const choose = useCallback((f: (now: T) => T) => {
    const l = line.current;
    shown.current = f(shown.current); setMine({ v: shown.current }); l.next.push(f);
    if (l.busy) return;
    l.busy = true;
    void (async () => {
      let ok = true;
      while (l.next.length) {
        const all = l.next, under = at.current;
        l.next = [];
        try { await go.current((now) => all.reduce((x, g) => g(x), now)); if (!l.next.length && alive.current) setMine({ v: shown.current, under: { stamp: under } }); } catch { ok = false; l.next = []; }
      }
      l.busy = false;
      if (!ok && alive.current) setMine(null);
    })();
  }, []);
  return [mine ? mine.v : saved, choose, !!mine && !mine.under];
}

/** Something to take somewhere else, exactly as it is: a box that selects itself, and a button that copies it. */
export function CopyLine({ label, value, what, long }: { label: string; value: string; /** "The key" */ what: string; long?: boolean }) {
  const copy = useCopy(), id = useId();
  return (
    <div className="kcm-s-copyline">
      <label htmlFor={id} className="kcx-label">{label}</label>
      <div>
        {long ? <textarea id={id} className="kfield" readOnly rows={3} value={value} spellCheck={false} onFocus={(e) => e.currentTarget.select()} />
          : <input id={id} className="kfield" readOnly value={value} spellCheck={false} onFocus={(e) => e.currentTarget.select()} />}
        <IconButton icon="copy" variant="secondary" label={`Copy ${what.charAt(0).toLowerCase()}${what.slice(1)}`} onClick={() => void copy(value, what)} />
      </div>
    </div>
  );
}

/** Good, waiting or bad, with its words: never the colour alone. */
export function State({ tone, children }: { tone: "ok" | "wait" | "bad" | "off"; children: ReactNode }) {
  return <span className="kcm-s-state" data-tone={tone}><Icon name={tone === "ok" ? "check" : tone === "bad" ? "alert" : tone === "off" ? "x" : "clock"} size={13} sw={2} />{children}</span>;
}

/* ------------------------------ what's still missing ------------------------------ */
export type Need = "domain" | "waiting" | "broken" | "address" | "company" | "noes";
/** What a brand needs before anything can be sent for it, in the order to do it. */
export function brandNeeds(b: Brand, domains: readonly SendingDomain[]): Need[] {
  const d = domains.find((x) => x.id === b.domainId), out: Need[] = [];
  if (!d) out.push("domain"); else if (!b.fromEmail) out.push("address");
  if (d?.state === "waiting") out.push("waiting"); else if (d?.state === "broken") out.push("broken");
  if (!b.company.trim() || !b.postalAddress.trim()) out.push("company");
  if (!b.noesIn) out.push("noes");
  return out;
}
const NEED: Record<Exclude<Need, "broken">, string> = { domain: "an address it’s sent from", address: "an address it’s sent from", waiting: "its domain’s records", company: "your company’s name and postal address", noes: "the people who’ve unsubscribed" };
/** "Still needs its domain’s records and the people who’ve unsubscribed" */
export function needWords(needs: readonly Need[]): string {
  const rest = [...new Set(needs.flatMap((n) => (n === "broken" ? [] : [NEED[n]])))], broken = needs.includes("broken") ? "Its domain has stopped working" : "", still = rest.length ? `${broken ? "still" : "Still"} needs ${listed(rest)}` : "";
  return broken && still ? `${broken}, and it ${still}` : broken || still;
}
/** "a", "a and b", "a, b and c" */
export const listed = (xs: readonly string[]): string => (xs.length < 2 ? xs[0] ?? "" : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
export const liveBrands = (setup: CampaignSetup): Brand[] => setup.brands.filter((b) => !b.archivedAt);
