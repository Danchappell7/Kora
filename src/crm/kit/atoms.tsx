/* ============================================================
   KANBO CRM KIT: the small marks every screen is built from.
   ============================================================ */
import { useContext, useEffect, useState, type CSSProperties } from "react";
import { STRENGTH_LABELS, type Attribute, type Values } from "../../../supabase/functions/_shared/crm/types";
import { ago } from "../../../supabase/functions/_shared/crm/time";
import { Icon } from "../../components/primitives/Icon";
import { avatarDisc } from "../../components/primitives";
import { getMember } from "../../data/data";
import { hueStyle, initialsOf } from "../../lib/recordFace";
import { useCrm, useNow, useRecordNames } from "../data/store";
import { CrmLink, plainClick } from "../router";
import { AnyIcon, AttrIcon } from "./glyphs";
import type { MemberChipProps, ObjectIconProps, OptionPillProps, RecordAvatarProps, RecordChipProps, RelTimeProps, SkeletonProps, StrengthMeterProps } from "./types";
import { LinkStop, cx, isMac } from "./base";
export { AttrIcon, initialsOf };

/* ---------------- pictures ---------------- */
const broken = new Set<string>();     // pictures that didn't load this session: don't ask again
const loaded = new Set<string>();     // and those that did
/** The first of these pictures that hasn't failed (quietly), or null, and whether it's here to show. */
function usePicture(...urls: (string | null | undefined)[]): { src: string | null; here: boolean; onLoad(): void; onError(): void } {
  const [, again] = useState(0);
  const src = urls.find((u) => u && !broken.has(u)) ?? null;
  const now = (set: Set<string>) => () => { if (src) { set.add(src); again((n) => n + 1); } };
  return { src, here: !!src && loaded.has(src), onLoad: now(loaded), onError: now(broken) };
}

/** The picture a kind of record says stands for it: an address in one of its own link attributes, over https only. */
function chosenPicture(attr: string | null | undefined, values: Values | undefined): string | null {
  const v = attr ? values?.[attr] : undefined, url = Array.isArray(v) ? v[0] : v;
  return typeof url === "string" && /^https:\/\/[^\s]+$/i.test(url) ? url : null;
}
/** Names no public website has: made-up ones, and a private network's own. */
const NOT_PUBLIC = /(?:^|\.)(?:example|test|invalid|localhost|local|internal|lan|home|corp|arpa)$/i;
/** The pictures its websites go by, by way of our own server (api/logo.js): no outside service learns whose companies these are. */
function siteLogos(attrs: Attribute[], values: Values | undefined): string[] {
  const sites = attrs.filter((a) => a.type === "domain").flatMap((a) => values?.[a.id] ?? []);
  return sites.filter((d): d is string => typeof d === "string" && !!d && !NOT_PUBLIC.test(d)).slice(0, 2).map((d) => `/api/logo?domain=${encodeURIComponent(d)}`);
}
/** A person is a disc with initials, a company and anything else a rounded square with a letter; either shows its picture when there is one. */
export function RecordAvatar({ record, size = 20 }: RecordAvatarProps) {
  const crm = useCrm();
  const object = record ? crm.object(record.objectId) : undefined;
  const person = object?.slug === "people" || object?.slug === "users";
  const { src, here, onLoad, onError } = usePicture(record?.logoUrl, chosenPicture(object?.pictureAttribute, record?.values), ...(object && !person ? siteLogos(crm.attrsOf({ objectId: object.id }), record?.values) : []));
  const box: CSSProperties = { width: size, height: size, borderRadius: person ? 999 : Math.max(3, Math.round(size * 0.22)) };
  const name = record?.name ?? "";
  const text = person ? initialsOf(name) : (initialsOf(name)[0] ?? "?");
  const letter: CSSProperties = { ...hueStyle(name || "?"), fontSize: Math.max(9, Math.round(size * (person && text.length > 1 ? 0.4 : 0.5))) };
  // the letter keeps the place until the picture is here (on white, as a logo is drawn for, in the dark too), and stays when there isn't one
  return (
    <span className={cx("kck-av", src && "kck-av-pic")} data-here={here || undefined} data-square={!person || undefined} aria-hidden="true" style={{ ...box, ...letter, ...(here ? { background: person ? "none" : "#fff", color: "transparent" } : {}) }}>
      {text}
      {src && <img src={src} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onLoad={onLoad} onError={onError} />}
    </span>
  );
}

/** A record's name with its picture: a real link to its page (⌘-click opens a tab), or onOpen's when given. */
export function RecordChip({ id, record, onOpen, size = "sm", onRemove, tabIndex }: RecordChipProps) {
  const crm = useCrm(), linkStop = useContext(LinkStop);
  const found = useRecordNames(record ? [] : [id]).get(id) ?? record;
  const [waited, setWaited] = useState(false);
  useEffect(() => { if (found) return; const t = window.setTimeout(() => setWaited(true), 4000); return () => window.clearTimeout(t); }, [found]);
  if (!found) {
    return waited
      ? <span className="kck-chip kck-chip-gone" data-size={size} title="This record was deleted, or you can't see it">Not available{onRemove && <Remove label="Remove this record" onClick={onRemove} />}</span>
      : <span className="kck-chip" data-size={size} aria-label="Loading"><span className="kck-sk" style={{ width: 72, height: 10 }} /></span>;
  }
  const slug = crm.object(found.objectId)?.slug;
  const name = found.name || "No name";
  return (
    <span className="kck-chip" data-size={size} data-removable={onRemove ? true : undefined}>
      <CrmLink className="kck-chip-main" to={slug ? { page: "record", slug, id } : { page: "home" }} title={name} tabIndex={tabIndex ?? linkStop}
        onClick={(e) => { e.stopPropagation(); if (onOpen && plainClick(e)) { e.preventDefault(); onOpen(id); } }}>
        <RecordAvatar record={found} size={size === "md" ? 20 : 16} />
        <span className="kck-chip-text" data-quiet={!found.name || undefined}>{name}</span>
      </CrmLink>
      {onRemove && <Remove label={`Remove ${name}`} onClick={onRemove} />}
    </span>
  );
}
export function Remove({ label, onClick }: { label: string; onClick(): void }) {
  return <button type="button" className="kck-x" aria-label={label} onMouseDown={(e) => e.preventDefault()} onClick={(e) => { e.stopPropagation(); onClick(); }}><Icon name="x" size={12} sw={2} /></button>;
}

export function MemberAvatar({ id, size = 18, title }: { id: string; size?: number; title?: string }) {
  const m = useCrm().member(id);
  const { src, onError } = usePicture(m?.avatarUrl);
  const name = m?.name ?? "";
  const box: CSSProperties = { width: size, height: size, borderRadius: 999 };
  if (src) return <img className="kck-av kck-av-img" src={src} alt="" title={title} loading="lazy" referrerPolicy="no-referrer" onError={onError} style={box} />;
  const colour = getMember(id)?.color;
  return <span className="kck-av" aria-hidden="true" title={title} style={{ ...box, ...(colour ? avatarDisc(colour) : hueStyle(id)), fontSize: Math.max(8, Math.round(size * 0.42)) }}>{initialsOf(name)}</span>;
}
/** A teammate: face and name, or the face alone with the name in its tooltip. */
export function MemberChip({ id, size = 18, nameless, onRemove }: MemberChipProps) {
  const crm = useCrm();
  if (!id) return null;
  const m = crm.member(id);
  const name = m?.name ?? "Someone who left";
  return (
    <span className="kck-member" data-gone={!m || undefined} title={nameless ? name : undefined} aria-label={nameless ? name : undefined} role={nameless ? "img" : undefined}>
      <MemberAvatar id={id} size={size} />
      {!nameless && <span className="kck-chip-text">{name}{id === crm.me.id && <span className="kck-you"> (you)</span>}</span>}
      {onRemove && <Remove label={`Remove ${name}`} onClick={onRemove} />}
    </span>
  );
}

/* ---------------- options, objects, strength ---------------- */
export function OptionPill({ option, size = "sm", dot, onRemove }: OptionPillProps) {
  return (
    <span className="kck-pill" data-c={option.color} data-size={size} data-archived={option.archived || undefined} title={option.archived ? `${option.title} (archived)` : option.title}>
      {dot && <span className="kck-pill-dot" aria-hidden="true" data-outcome={option.outcome} />}
      <span className="kck-pill-text">{option.title}</span>
      {onRemove && <Remove label={`Remove ${option.title}`} onClick={onRemove} />}
    </span>
  );
}
export function ObjectIcon({ icon, color, size = 20 }: ObjectIconProps) {
  return <span className="kck-obj" data-c={color} aria-hidden="true" style={{ width: size, height: size, borderRadius: Math.round(size * 0.25) }}><AnyIcon name={icon} size={Math.round(size * 0.65)} /></span>;
}
export function StrengthMeter({ value, label = true }: StrengthMeterProps) {
  const v = Math.max(0, Math.min(5, Math.round(value ?? 0))) as 0 | 1 | 2 | 3 | 4 | 5;
  return (
    <span className="kck-strength" data-v={v} role="img" aria-label={`Connection: ${STRENGTH_LABELS[v].toLowerCase()}`} title={label ? undefined : STRENGTH_LABELS[v]}>
      <svg width="20" height="14" viewBox="0 0 20 14" aria-hidden="true">
        {[1, 2, 3, 4, 5].map((n) => <rect key={n} x={(n - 1) * 4} y={12 - n * 2.2} width="2.75" height={n * 2.2 + 1.5} rx="1.2" data-on={n <= v || undefined} />)}
      </svg>
      {label && <span aria-hidden="true">{STRENGTH_LABELS[v]}</span>}
    </span>
  );
}

/* ---------------- time ---------------- */
const fmt = new Map<string, Intl.DateTimeFormat>();
const format = (tz: string, opts: Intl.DateTimeFormatOptions): Intl.DateTimeFormat => {
  const key = tz + JSON.stringify(opts);
  let f = fmt.get(key);
  if (!f) { try { f = new Intl.DateTimeFormat("en-GB", { ...opts, timeZone: tz || undefined }); } catch { f = new Intl.DateTimeFormat("en-GB", opts); } fmt.set(key, f); }
  return f;
};
/** "Sat, 26 Dec 2026, 09:30" */
export function fullTime(iso: string, tz: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : format(tz, { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(d);
}
/** "26 Dec 2026", from a day ("2026-12-26") or a time */
export function dayText(iso: string, tz: string, opts: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", year: "numeric" }): string {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(iso);
  const d = new Date(day ? `${iso}T12:00:00Z` : iso);
  return Number.isNaN(d.getTime()) ? "" : format(day ? "UTC" : tz, opts).format(d);
}
/** A moment, kept up to date: "3 days ago", with the full date in its tooltip. */
export function RelTime({ iso, mode = "ago", className }: RelTimeProps) {
  useNow(); // drawn again every minute, but always by the time it is now: what has only just come in isn't "in 1 minute"
  const now = new Date(), crm = useCrm();
  if (!iso) return null;
  const { tz } = crm.evalCtx();
  const full = fullTime(iso, tz), rel = ago(iso, now, tz);
  return <time dateTime={iso} className={cx("kck-time", className)} title={mode === "ago" ? full : `${rel} (${full})`}>{mode === "ago" ? rel : dayText(iso, tz)}</time>;
}

/* ---------------- waiting ---------------- */
export function Skeleton({ rows = 6, kind = "rows", label = "Loading" }: SkeletonProps) {
  return (
    <div className="kck-skel" data-kind={kind} role="status" aria-label={label}>
      {Array.from({ length: rows }, (_, i) => kind === "cards"
        ? <span key={i} className="kck-skel-card"><span className="kck-sk" style={{ width: "62%" }} /><span className="kck-sk" style={{ width: "40%" }} /></span>
        : kind === "text"
          ? <span key={i} className="kck-sk" style={{ width: `${[96, 88, 92, 60][i % 4]}%` }} />
          : <span key={i} className="kck-skel-row"><span className="kck-sk kck-sk-dot" /><span className="kck-sk" style={{ width: `${[34, 26, 41, 30][i % 4]}%` }} /><span className="kck-sk" style={{ width: `${[18, 24, 14, 20][i % 4]}%` }} /></span>)}
    </div>
  );
}
export const modKey = isMac ? "⌘" : "Ctrl+";
