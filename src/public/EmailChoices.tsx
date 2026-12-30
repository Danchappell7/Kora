/* ============================================================
   KANBO — /unsubscribe?m=<token>: where "Unsubscribe" and "Choose what you
   get" lead from a campaign's emails, and the link a team can hand somebody
   for their own choices. No sign-in and no app behind it; UnsubscribePage
   picks between this and the CRM's own link.
   Stopping comes first and takes one press, which works before we know who
   it's for: nobody waits for a name to say no. Opening the page changes
   nothing, so a scanner that opens every link can't either.
   Talks to the campaign-events function only: POST /e/who and /e/choose.
   ============================================================ */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { KanboLogo } from "../components/primitives/KanboLogo";
import { Icon } from "../components/primitives/Icon";
import { Button, Toggle } from "../components/primitives/kit";
import { applyPublicTheme } from "../lib/publicPage";
import "./unsubscribe.css";

/** Who the link is for, as mkt_svc_who says it. No brand: the person's own link, not one from an email. Stopped: the team's own automatic emails, which only the team can start again. */
export interface Who { test: boolean; email: string | null; company: string; brand: { id: number; name: string; logoUrl: string | null } | null; brands: { id: number; name: string; on: boolean }[]; oneCompany: boolean; stopped: boolean }
type Choice = { do: "brand" | "all" | "back"; brand?: number };
/** nobody: something answered, but not our function, and there's no other address to try. That's the demo. */
type Answer = { who?: Who | null } | { trouble: "bad" | "offline" | "failed" | "nobody" };
type At = "main" | "all" | "back" | "list";

const WAIT_MS = 20_000, SETTLE_MS = 800, AGAIN_MS = [3000, 10_000];
const LINK = /^(\w+)-(\w+)-[\w-]{23,24}$/;       // as readLinkToken takes them
/** The demo has nobody to unsubscribe, so the page shows what it's like. */
const EXAMPLE: Who = { test: false, email: "a•••@acme.example", company: "Northwind Studio", brand: { id: 1, name: "Northwind Studio", logoUrl: null }, brands: [{ id: 1, name: "Northwind Studio", on: true }, { id: 2, name: "Northwind Clay", on: true }], oneCompany: true, stopped: false };

/** At the app's own address first: the link they pressed came that way, so it works where they are. The function's own address when something else answers there. */
async function ask(call: "who" | "choose", body: { m: string } & Partial<Choice>): Promise<Answer> {
  const base = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.replace(/\/+$/, "");
  let nobody = !base;
  for (const at of [`/e/${call}`, ...(base ? [`${base}/functions/v1/campaign-events/${call}`] : [])]) {
    const stop = new AbortController(), t = window.setTimeout(() => stop.abort(), WAIT_MS);
    try {
      // keepalive: a choice still arrives when they close the page straight after pressing. Sent as plain text, so another site's address needs no question first
      const res = await fetch(at, { method: "POST", body: JSON.stringify(body), credentials: "omit", cache: "no-store", keepalive: call === "choose", signal: stop.signal });
      const got = (await res.json().catch(() => null)) as { ok?: boolean; who?: Who | null; error?: string } | null;
      if (got?.ok === true) return { who: got.who };
      if (got?.error === "BAD_LINK") return { trouble: "bad" };
      if (["UNAVAILABLE", "BAD_CHOICE", "METHOD"].includes(got?.error ?? "")) return { trouble: "failed" };
    } catch { if (stop.signal.aborted) return { trouble: "failed" }; nobody = false; } finally { window.clearTimeout(t); }
  }
  return { trouble: nobody ? "nobody" : navigator.onLine === false ? "offline" : "failed" };
}

/** How things stand after a choice: shown at once, and all there is when nothing really changes (a test email, the demo). */
export function after(w: Who, c: Choice): Who {
  const one = c.brand ?? w.brand?.id, every = c.do === "all" || (c.do === "brand" && !c.brand && w.oneCompany);
  return { ...w, stopped: w.stopped || c.do === "all", brands: w.brands.map((b) => (every || b.id === one ? { ...b, on: c.do === "back" } : b)) };
}

const names = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} or ${xs[xs.length - 1]}`);

function Mark({ name, logo }: { name: string; logo: string | null }) {
  const [broken, setBroken] = useState(false);
  return logo && !broken ? <img className="kunsub-logo" src={logo} alt={name} referrerPolicy="no-referrer" onError={() => setBroken(true)} /> : <span className="kunsub-name">{name}</span>;
}

export function EmailChoices({ token }: { token: string }) {
  const link = LINK.exec(token), own = link?.[1] === "0", test = link?.[2] === "0";
  const [bad, setBad] = useState(!link);
  const [sure, setSure] = useState<Who | null>();               // undefined: not known yet; null: there's nobody there any more
  const [waiting, setWaiting] = useState<Choice[]>([]);         // switches moved and not saved yet
  const [busy, setBusy] = useState<At | null>(null);
  const [lost, setLost] = useState<"offline" | "failed" | null>(null);
  const [wrong, setWrong] = useState<{ at: At; why: "offline" | "failed" | "blocked" } | null>(null);
  const [saved, setSaved] = useState("");
  const [moved, setMoved] = useState(false);                    // they've chosen from the list
  const [past, setPast] = useState(false);                      // the question's been answered: it isn't asked again under a moving finger
  const [step, setStep] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null), what = useRef<HTMLParagraphElement>(null), told = useRef(0), demo = useRef(false), still = useRef(0), line = useRef<Promise<void>>(Promise.resolve()), unsent = useRef<Choice[]>([]), load = useRef(() => {});

  const who = sure && waiting.reduce(after, sure);
  // the brand that wrote to them has closed since: it isn't one they can choose, but it can still be told no
  const closed = !!who?.brand && !who.brands.some((b) => b.id === who.brand!.id);
  const several = !!who && who.brands.length > (closed ? 0 : 1) && (who.oneCompany || !who.brand);
  const theirs = !who ? [] : several ? [...who.brands].sort((a, b) => Number(b.id === who.brand?.id) - Number(a.id === who.brand?.id)) : who.brands.filter((b) => !who.brand || b.id === who.brand.id);
  const on = theirs.filter((b) => b.on), choosing = own && (!who || several), theirNames = [...(closed ? [who!.brand!.name] : []), ...on.map((b) => b.name)];
  if (who && !on.length && !closed && !past) setPast(true);
  const asking = !past && !choosing;

  useLayoutEffect(() => applyPublicTheme(), []);
  useEffect(() => {
    const meta = document.createElement("meta");
    meta.name = "robots"; meta.content = "noindex, nofollow";
    document.head.appendChild(meta);
    return () => meta.remove();
  }, []);
  useEffect(() => {
    if (!link) return;
    let here = true, t = 0;
    const get = (n: number) => { window.clearTimeout(t); const then = told.current; void ask("who", { m: token }).then((r) => {
      if ("trouble" in r && r.trouble === "nobody") { demo.current = true; r = { who: own ? { ...EXAMPLE, brand: null } : EXAMPLE }; }
      if (!here || told.current !== then) return;               // a choice has been saved since, and its answer is the newer one
      if (!("trouble" in r)) { setLost(null); setSure(r.who ?? null); return; }
      if (r.trouble === "bad") { setBad(true); return; }
      setLost(r.trouble === "offline" ? "offline" : "failed");
      if (n < AGAIN_MS.length) t = window.setTimeout(() => get(n + 1), AGAIN_MS[n]);
    }); };
    load.current = () => get(0);
    get(0);
    return () => { here = false; window.clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `link` and `own` are read from the token
  }, [token]);

  // closing the page mustn't lose a switch that was waiting for the one before it
  useEffect(() => {
    const send = () => { for (const c of unsent.current.splice(0)) void ask("choose", { m: token, ...c }); };
    window.addEventListener("pagehide", send);
    return () => window.removeEventListener("pagehide", send);
  }, [token]);

  // what's under the finger has just changed: a second tap that was meant for "Stop" mustn't switch something on
  const shape = `${!who}${past}${busy}`;
  useLayoutEffect(() => { still.current = performance.now() + SETTLE_MS; }, [shape]);
  // what they pressed has gone, so the heading, which says what happened, takes the focus
  useEffect(() => { if (step) heading.current?.focus(); }, [step]);

  const choose = (c: Choice, at: At) => {
    if (busy || (at !== "main" && performance.now() < still.current)) return;
    setWrong(null); setSaved("");
    unsent.current.push(c);
    if (at !== "list") setBusy(at);
    else {
      setWaiting((w) => [...w, c]);
      if (what.current) what.current.style.minHeight = `${what.current.offsetHeight}px`;     // fewer words mustn't pull the next switch away from the finger
    }
    // one after the other, as they were pressed: the last word is theirs
    line.current = line.current.then((): Answer | Promise<Answer> => {
      const i = unsent.current.indexOf(c);
      if (i >= 0) unsent.current.splice(i, 1);
      return i < 0 || demo.current ? {} : ask("choose", { m: token, ...c });
    }).then((r) => {
      if (at === "list") setWaiting((w) => w.slice(1)); else setBusy(null);
      if ("trouble" in r && r.trouble !== "bad") { setWrong({ at, why: r.trouble === "offline" ? "offline" : "failed" }); return; }
      // they said yes and it still isn't: Amazon itself won't write to that address, and they can't change that
      const blocked = !test && c.do === "back" && !("trouble" in r) && !!r.who?.brands.some((b) => b.id === c.brand && !b.on);
      if (blocked) setWrong({ at, why: "blocked" }); else if (at !== "list" || "trouble" in r || r.who === null) setStep((n) => n + 1);
      if ("trouble" in r) { setBad(true); return; }
      told.current++;
      setSure((s) => (test || r.who === undefined ? s && after(s, c) : r.who));
      if (blocked) return;
      if (at !== "list") { setPast(true); return; }
      setMoved(true);
      const name = theirs.find((b) => b.id === c.brand)?.name;
      setSaved(c.do === "back" ? `Saved. ${name} will email you again.` : `Saved. ${name} won’t email you any more.`);
    });
  };

  const title = bad ? "This link doesn’t work" : who === null ? "There’s nothing to stop" : asking && !moved ? "Stop these emails?"
    : who && on.length ? (!several ? "You’re back on the list" : own ? "Choose what you get" : "Your choices are saved")
    : who || past ? "You’re unsubscribed" : "Choose what you get";
  const from = who ? who.brand?.name ?? (several ? who.company : theirs[0]?.name ?? who.company) : null;
  useEffect(() => {
    const before = document.title;
    document.title = `${title} · ${from ?? "Kanbo"}`;
    return () => { document.title = before; };
  }, [title, from]);

  const You = who?.email ? <strong>{who.email}</strong> : "You";
  const trouble = (...at: At[]) => wrong && at.includes(wrong.at) && (
    <p role="alert" className="kunsub-wrong"><Icon name="alert" size={16} sw={1.75} /><span>
      {wrong.why === "offline" ? "You’re offline, so nothing has changed yet. Check your connection, then try again."
        : wrong.why === "blocked" ? "This address can’t be sent emails at the moment, so nothing has changed. Reply to one you’ve had and ask the team to look into it."
        : wrong.at === "main" || wrong.at === "all" ? "That didn’t go through, so you’ll still get them for now. Try again in a moment, or reply to the email and ask them to stop."
        : "That didn’t save. Try again in a moment."}
    </span></p>
  );
  const stop = <div className="kunsub-part">
    <Button variant={past || moved ? "secondary" : "primary"} size="lg" full loading={busy === "main"} onClick={() => choose({ do: "brand", ...(own && on[0] ? { brand: on[0].id } : {}) }, "main")}>
      {busy === "main" ? "Stopping…" : several && who.brand && !closed && !theirs[0].on ? "Stop the others too" : "Stop these emails"}
    </Button>
    {trouble("main")}
  </div>;

  return (
    <div className="kunsub kunsub-top">
      <main className="kunsub-card kunsub-choices">
        {test && !bad && <p className="kunsub-note"><Icon name="mail" size={16} sw={1.75} /><span>This link is from a test email. Everything works, and nothing changes.</span></p>}
        <div className="kunsub-brand">{who ? <Mark key={who.brand?.logoUrl ?? ""} name={from!} logo={who.brand?.logoUrl ?? null} /> : bad || who === null || lost ? <KanboLogo size={28} /> : null}</div>
        <div className="kunsub-say">
          <h1 ref={heading} tabIndex={-1} aria-describedby="kunsub-what">{title}</h1>
          <p id="kunsub-what" ref={what} role={choosing && lost && !who ? "alert" : undefined}>
            {bad ? "It may have been cut short when it was copied. Press it in the email again, or reply to the email and ask them to stop."
              : who === null ? "This address isn’t on the list any more, so it won’t get any of these emails."
              : asking && !moved ? (!who ? "You won’t get any more of them." : <>{You} won’t get any more from {theirNames.length > 3 ? `${theirNames[0]}, or from the ${theirNames.length - 1} others below` : names(theirNames)}.</>)
              : !who && !past ? (!lost ? "Just a moment." : lost === "offline" ? "You’re offline. Check your connection, then try again." : "Your choices can’t be shown just now. Try again in a moment.")
              : !on.length ? <>{You} won’t get any more {who?.stopped ? `automatic emails from ${who.company} or its team` : "of these"}. One that’s already on its way may still arrive.</>
              : several ? <>{You} will only get what’s switched on.</>
              : <>{You} will get emails from {on[0].name} again.{who?.stopped && " The team’s own automatic emails stay off."}</>}
          </p>
        </div>

        {bad || who === null ? null : <>
          {asking && stop}
          {choosing && !who && lost && <Button variant="primary" size="lg" full onClick={() => { setLost(null); load.current(); }}>Try again</Button>}

          {who && several && <section className="kunsub-part kunsub-in" aria-label={choosing ? "What you get" : undefined} aria-labelledby={choosing ? undefined : "kunsub-list"}>
            {!choosing && <h2 id="kunsub-list">{asking && !moved ? "Or choose what you get" : on.length ? "What you get" : "Changed your mind?"}</h2>}
            <div className="kunsub-list">
              {theirs.map((b) => <Toggle key={b.id} checked={b.on} label={b.name} description={b.id === who.brand?.id ? "This email came from them" : undefined} onChange={(v) => choose({ do: v ? "back" : "brand", brand: b.id }, "list")} />)}
            </div>
            <p role="status" className="kunsub-quiet">{saved || (wrong?.at === "list" ? "" : "Changes are saved as you make them.")}</p>
            {trouble("list")}
          </section>}

          {who && !several && past && theirs[0] && <section className="kunsub-part kunsub-in" aria-labelledby="kunsub-back">
            <h2 id="kunsub-back">Changed your mind?</h2>
            {on.length ? stop : <Button variant="secondary" size="lg" full loading={busy === "back"} onClick={() => choose({ do: "back", brand: theirs[0].id }, "back")}>Get these emails again</Button>}
            {trouble("back")}
          </section>}

          {who && !who.stopped && <section className="kunsub-part kunsub-in">
            <Button variant="secondary" size="lg" full loading={busy === "all"} aria-describedby="kunsub-all" onClick={() => choose({ do: "all" }, "all")}>Stop everything</Button>
            <p id="kunsub-all" className="kunsub-quiet">{who.oneCompany ? `Also stops the automatic emails the team at ${who.company} sends.` : `Also stops everything else ${who.company} sends.`}</p>
            {trouble("all")}
          </section>}
          {who && <p className="kunsub-foot">Kanbo sends these emails for {who.oneCompany ? who.company : from}.</p>}
        </>}
      </main>
    </div>
  );
}
