/* ============================================================
   KANBO CRM — Campaigns: the email as it's sent, in a frame where nothing can
   run. The frame is a place of its own: it has no scripts, no forms, and no
   way to the page around it (so its height can't be asked for, and it scrolls
   by itself). A phone is a frame as wide as one, so the email's own rules for
   small screens are the ones that apply.
   ============================================================ */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { previewEmail } from "../../../../supabase/functions/_shared/campaigns/email";
import type { Brand, ContactField, ContactRow, Content, Person } from "../../../../supabase/functions/_shared/campaigns/types";
import { Button, Icon, IconButton, Segmented, Sheet } from "../../../components/primitives";
import { stripActive } from "../../../lib/mail/mailFrame";
import { shown } from "../../data/campaignPicture";
import { useCrm, useWrong } from "../../data/store";
import { PickList, Pop } from "../../kit";
import { cx, useDebounced } from "../../kit/base";
import { errorText } from "../email/lib";
import { useNarrow } from "../workflows/hooks";
import { lookOf } from "./blocks";
import "./designer.css";

const POLICY = "default-src 'none'; img-src https: http: data:; style-src 'unsafe-inline'; font-src data:; form-action 'none'";
/** Never `allow-scripts`, and never `allow-same-origin`: a pasted email is somebody else's page. */
export const SANDBOX = "allow-popups allow-popups-to-escape-sandbox";

/** Made smaller, two blocks of one colour part by half a pixel and a line shows between them: each reaches under the next. So do the pieces of a tall picture: each lies a little over the one before. */
const CLOSER = 'td.k-side[bgcolor]{position:relative}td.k-side[bgcolor]::after{content:"";position:absolute;left:0;right:0;bottom:-3px;height:5px;background:inherit}td.k-more>*{position:relative;top:-3px;margin-bottom:-3px!important}';
/** A link that goes nowhere until the email is sent ("Unsubscribe"). In a frame "#" means the page around it: pressed, it would open a second Kanbo. */
const DEAD = 'a[href^="#"]{pointer-events:none!important}', deaf = (html: string) => html.replace(/<a\b([^>]*)/gi, (tag, rest: string) => (/\shref\s*=\s*["']?#/i.test(rest) ? `<a tabindex="-1"${rest}` : tag));
/** An email as a whole page for the frame. The policy comes first, before anything in the email can. */
export function frameDoc(html: string, small = false): string {
  const safe = deaf(stripActive(shown(html))), type = /^\s*<!doctype[^>]*>/i.exec(safe)?.[0] ?? "<!doctype html>";
  return `${type.trim()}<meta http-equiv="Content-Security-Policy" content="${POLICY}"><meta name="referrer" content="no-referrer"><base target="_blank"><style>${DEAD}${small ? CLOSER : ""}</style>${safe}`;
}
/** The email for one person, or null while it can't be put together. */
function useEmail(content: Content, brand: Brand | null, fields: ContactField[], person: Person | null) {
  return useMemo(() => { try { return previewEmail({ content, look: lookOf(brand), fields }, person); } catch (e) { console.error(e); return null; } }, [content, brand, fields, person]);
}

/** Wider than a phone's rules reach. In less room than this the email is drawn at this width and made smaller, or "on a computer" would show the phone's. */
const SHEET = 648;
/** (`still`: a picture of it, which doesn't scroll. `by`: made smaller, so it needs more of itself to fill the same box) */
function Frame({ html, title, still, by = 1 }: { html: string; title: string; still?: boolean; by?: number }) {
  const small = by < 1, doc = useMemo(() => frameDoc(html, small), [html, small]), [seen, setSeen] = useState(doc);
  // (its pictures can take their time)
  useEffect(() => { if (seen === doc) return; const t = window.setTimeout(() => setSeen(doc), 500); return () => window.clearTimeout(t); }, [seen, doc]);
  // Given another page, a frame leaves a step in the browser's history, and Back would go through every change they made. So each is a new frame, under the one that's there until it's drawn.
  return <>{[...new Set([doc, seen])].map((d) => {
    const off = still || d !== seen;
    return <iframe key={d} className="kcm-d-iframe" title={off ? undefined : title} srcDoc={d} sandbox={SANDBOX} referrerPolicy="no-referrer" scrolling={still ? "no" : undefined} tabIndex={off ? -1 : 0} aria-hidden={off || undefined} onLoad={d === seen ? undefined : () => setSeen(d)}
      style={small ? { position: "absolute", top: 0, left: 0, width: SHEET, height: `${100 / by}%`, transform: `scale(${by})`, transformOrigin: "0 0" } : undefined} />;
  })}</>;
}
/** How wide the box is, or 0 while nobody knows. */
function useWide(box: RefObject<HTMLElement>, fixed?: number): number {
  const [wide, setWide] = useState(fixed ?? 0);
  useLayoutEffect(() => {
    const el = box.current;
    if (fixed) { setWide(fixed); return; }
    if (!el) return;
    setWide(el.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setWide(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, [box, fixed]);
  return wide;
}

export interface EmailPreviewProps { content: Content; brand: Brand | null; fields: ContactField[]; person?: Person | null; device?: "desktop" | "phone"; title?: string; className?: string }
/** The email in a frame where nothing can run, exactly as it's sent. It fills the box it's in, and scrolls inside. */
export function EmailPreview({ content, brand, fields, person = null, device = "desktop", title = "The email", className }: EmailPreviewProps) {
  const email = useEmail(content, brand, fields, person), box = useRef<HTMLDivElement>(null), wide = useWide(box);
  return (
    <div ref={box} className={cx("kcm-d-preview", className)} data-device={device}>
      {email ? <Frame html={email.html} title={device === "phone" ? `${title}, as on a phone` : title} by={device === "desktop" && wide && wide < SHEET ? wide / SHEET : 1} /> : <p className="kcm-d-nothing">This can’t be shown right now.</p>}
    </div>
  );
}

/** A small picture of it, for a list of templates or campaigns (hidden from screen readers: the name is beside it). As wide as `width`, or as the box it's in. */
export function EmailThumb({ content, brand, fields, width }: { content: Content; brand: Brand | null; fields: ContactField[]; width?: number }) {
  const box = useRef<HTMLDivElement>(null), wide = useWide(box, width), [seen, setSeen] = useState(false);
  // a frame for each of fifty templates would be slow: only the ones in sight get theirs
  useEffect(() => {
    const el = box.current;
    if (!el || typeof IntersectionObserver === "undefined") { setSeen(true); return; }
    const io = new IntersectionObserver((all) => { if (all.some((e) => e.isIntersecting)) { setSeen(true); io.disconnect(); } }, { rootMargin: "200px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  const email = useEmail(content, brand, fields, null);
  return (
    <div ref={box} className="kcm-d-thumb" aria-hidden="true" style={width ? { width } : undefined}>
      {seen && email && <Frame html={email.html} title="" still by={Math.min(1, (wide || SHEET) / SHEET)} />}
    </div>
  );
}

const named = (p: Person) => [p.firstName, p.lastName].filter(Boolean).join(" ").trim() || p.email;
/** The email full size with "as on a computer / phone" and "shown as" a real person: what the Preview button opens. */
export function PreviewSheet({ content, brand, fields, onClose }: { content: Content; brand: Brand | null; fields: ContactField[]; onClose(): void }) {
  const narrow = useNarrow(), [device, setDevice] = useState<"desktop" | "phone">(narrow ? "phone" : "desktop"), { person, shown } = useShownAs(brand?.id), email = useEmail(content, brand, fields, person);
  return (
    <Sheet open onClose={onClose} label="Preview" title="Preview" width={1040}>
      <div className="kcm-d-see">
        <div className="kcm-d-see-bar">
          <Segmented ariaLabel="Shown on" value={device} onChange={setDevice} options={[{ value: "desktop", label: "Computer" }, { value: "phone", label: "Phone" }]} />
          {shown}
        </div>
        <div className="kcm-d-inbox">
          <span className="kcm-d-inbox-face" aria-hidden="true">{(brand?.fromName || brand?.name || "?").trim().charAt(0).toUpperCase()}</span>
          <div><b>{brand?.fromName || brand?.name || "Nobody yet"}</b><p><span data-none={email?.subject.trim() ? undefined : ""}>{email?.subject.trim() || "No subject yet"}</span>{email?.preview.trim() && <em>{email.preview}</em>}</p></div>
        </div>
        <EmailPreview content={content} brand={brand} fields={fields} person={person} device={device} title={email?.subject.trim() || "The email"} />
      </div>
    </Sheet>
  );
}

interface People { list: ContactRow[]; state: "loading" | "ready" | "error"; error: string | null; again(): void }
/** People who can get this brand's email, newest first, or the ones a search finds. */
function usePeople(brandId: number | undefined, find = "", wanted = true): People {
  const { backend } = useCrm();
  const [got, setGot] = useWrong<Omit<People, "again">>({ list: [], state: "loading", error: null }, "That didn’t load. Try again."), [n, setN] = useState(0);
  useEffect(() => {
    if (!wanted) return;
    let on = true;
    setGot((g) => ({ ...g, state: "loading", error: null }));
    backend.mktContacts({ show: "can_get", ...(brandId ? { brandId } : {}), ...(find.trim() ? { find: find.trim() } : {}), limit: 20 }).then(
      (page) => { if (on) setGot({ list: page.rows, state: "ready", error: null }); },
      (e) => { if (on) setGot({ list: [], state: "error", error: errorText(e, "Kanbo couldn’t get your people.") }); });
    return () => { on = false; };
  }, [backend, brandId, find, n, wanted]);
  return { ...got, again: useCallback(() => setN((x) => x + 1), []) };
}

/** Whose name and details are in it: the first real person who can get it, until somebody else is chosen. (`on`: there's something of theirs in it) */
export function useShownAs(brandId: number | undefined, on = true): { person: ContactRow | null; finding: boolean; shown: ReactNode } {
  const people = usePeople(brandId, "", on), [who, setWho] = useState<ContactRow | null>(null), l = people.list, person = who ?? l[0] ?? null;
  const step = (by: number) => { if (l.length) setWho(l[(Math.max(0, l.findIndex((p) => p.id === person?.id)) + by + l.length) % l.length]!); };
  return { person, finding: on && !person && people.state === "loading", shown: on && <ShownAs person={person} people={people} brandId={brandId} onPick={setWho} onStep={step} /> };
}
function ShownAs({ person, people, brandId, onPick, onStep }: { person: ContactRow | null; people: People; brandId: number | undefined; onPick(p: ContactRow): void; onStep(by: number): void }) {
  const btn = useRef<HTMLButtonElement>(null), search = useRef<HTMLInputElement>(null), [open, setOpen] = useState(false);
  if (people.state === "error") return <p className="kcm-d-as" role="alert">{people.error} <Button size="sm" variant="ghost" onClick={people.again}>Try again</Button></p>;
  if (!person) return <p className="kcm-d-as">{people.state === "loading" ? "Finding somebody to show it to…" : "Nobody can get this yet, so names are stand-ins."}</p>;
  return (
    <div className="kcm-d-as">
      <span>Shown as</span>
      <button ref={btn} type="button" className="kcm-d-pick" aria-haspopup="dialog" aria-expanded={open} aria-label={`Shown as ${named(person)}. Choose somebody else.`} onClick={() => setOpen(true)}><span className="kcm-d-pick-name">{named(person)}</span><Icon name="chevronDown" size={12} sw={1.75} /></button>
      {people.list.length > 1 && <span className="kcm-d-steps"><IconButton size="sm" icon="chevronLeft" label="The person before" onClick={() => onStep(-1)} /><IconButton size="sm" icon="chevronRight" label="The next person" onClick={() => onStep(1)} /></span>}
      <Pop open={open} anchorRef={btn} onClose={() => setOpen(false)} align="end" label="Shown as" initialFocus={search} width="min(320px, calc(100vw - 16px))">
        {open && <Finder brandId={brandId} on={person.id} inputRef={search} onPick={(p) => { onPick(p); setOpen(false); }} />}
      </Pop>
    </div>
  );
}
function Finder({ brandId, on, inputRef, onPick }: { brandId: number | undefined; on: number; inputRef: React.RefObject<HTMLInputElement>; onPick(p: ContactRow): void }) {
  const [q, setQ] = useState(""), found = usePeople(brandId, useDebounced(q, 200));
  return <PickList label="People" placeholder="Find somebody" query={q} onQuery={setQ} inputRef={inputRef} loading={found.state === "loading"}
    empty={found.state === "error" ? <>{found.error} <Button size="sm" variant="ghost" onClick={found.again}>Try again</Button></> : "Nobody by that name can get this."}
    items={found.list.map((p) => ({ id: String(p.id), label: named(p), meta: named(p) === p.email ? undefined : p.email, on: p.id === on }))}
    onPick={(i) => { const p = found.list.find((x) => String(x.id) === i.id); if (p) onPick(p); }} />;
}
