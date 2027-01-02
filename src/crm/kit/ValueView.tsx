/* ============================================================
   KANBO CRM KIT: how every kind of value reads. In a table cell (compact) it
   is one line, and chips that don't fit become "+n"; in a panel it takes the
   room it needs. Emails, phones and links act (mail, call, open) and copy;
   a place opens in Maps.
   ============================================================ */
import { useContext, useMemo, useRef, type MouseEvent, type ReactNode } from "react";
import { cellText, columnAttribute, columnInfo, resolve } from "../../../supabase/functions/_shared/crm/filter";
import { ago, formatDuration, isDay, localDay } from "../../../supabase/functions/_shared/crm/time";
import { commsPoint, countryName, flagOf, formatLocation, formatPhone, formatValue, isEmpty, withFormat } from "../../../supabase/functions/_shared/crm/values";
import { sinceOf } from "../../../supabase/functions/_shared/crm/types";
import type { Attribute, ColumnFormat, ColumnRef, CommsPoint, Id, LocationValue, Row, Source, Strength, Value } from "../../../supabase/functions/_shared/crm/types";
import type { ColumnInfo, Crm } from "../contracts";
import { useCrm, useNow, useRecordNames } from "../data/store";
import { CrmLink, plainClick } from "../router";
import { Icon } from "../../components/primitives/Icon";
import { useToast } from "../../components/Toast";
import { LinkStop, stop, useClip } from "./base";
import { MemberChip, OptionPill, RecordAvatar, RecordChip, RelTime, StrengthMeter, dayText, fullTime } from "./atoms";
import { AnyIcon, AttrIcon } from "./glyphs";
import { useOverlaysMaybe } from "./overlay";
import type { ValueViewProps } from "./types";

/* ---------------- copying ---------------- */
export function CopyButton({ text, what }: { text: string; what: string }) {
  const { toast, error } = useToast();
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); toast(`Copied ${text}`, "success"); }
    catch { error("The browser wouldn't let Kanbo copy that. Select it and copy it yourself."); }
  };
  return <button type="button" className="kck-copy" aria-label={`Copy ${what}`} title="Copy" tabIndex={-1} onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); }} onClick={(e) => { e.stopPropagation(); void copy(); }}><Icon name="copy" size={14} sw={1.75} /></button>;
}

/* ---------------- chips in a row ---------------- */
const MOST = 14;    // never more than this in a cell, whatever the width
export function Chips({ ids, compact, render, name }: { ids: string[]; compact?: boolean; render(id: string): ReactNode; name(id: string): string }) {
  return <ChipRow key={compact ? ids.join() : "all"} ids={ids} compact={compact} render={render} name={name} />;
}
function ChipRow({ ids, compact, render, name }: { ids: string[]; compact?: boolean; render(id: string): ReactNode; name(id: string): string }) {
  const drawn = compact ? ids.slice(0, MOST) : ids;
  const { ref, shown } = useClip(drawn.length, !!compact, compact ? drawn.map(name).join("\n") : "");
  const n = compact ? Math.min(shown, drawn.length) : drawn.length;
  const rest = ids.slice(n);
  return (
    <span ref={ref} className="kck-chips" data-compact={compact || undefined} data-one={n === 1 || undefined}>
      {drawn.slice(0, n).map((id) => <span key={id} className="kck-chip-slot">{render(id)}</span>)}
      {rest.length > 0 && <span className="kck-more" data-more="1" title={rest.slice(0, 20).map(name).join(", ")} aria-label={`and ${rest.length} more`}>+{rest.length}</span>}
    </span>
  );
}

/** Linked records: the row hears when a name loads, so what fits is worked out from the names and not from their placeholders. */
function RecordChips({ ids, compact, onOpen }: { ids: Id[]; compact?: boolean; onOpen?(id: Id): void }) {
  const crm = useCrm();
  const near = useMemo(() => (compact ? ids.slice(0, MOST) : ids), [ids, compact]);
  const found = useRecordNames(near);
  return <Chips ids={ids} compact={compact} name={(id) => (found.get(id) ?? crm.peek(id))?.name || "a record"} render={(id) => <RecordChip id={id} record={found.get(id)} onOpen={onOpen} />} />;
}

/* ---------------- small views ---------------- */
export function CheckView({ on }: { on: boolean }) {
  return <span className="kck-check" data-on={on || undefined} role="img" aria-label={on ? "Yes" : "No"}>{on && <Icon name="check" size={12} sw={2.5} />}</span>;
}
export function Stars({ value }: { value: number }) {
  return (
    <span className="kck-stars" role="img" aria-label={`${value} out of 5`}>
      {[1, 2, 3, 4, 5].map((n) => <svg key={n} width="14" height="14" viewBox="0 0 24 24" aria-hidden="true" data-on={n <= value || undefined}><path d="M12 3l2.8 5.7 6.2.9-4.5 4.4 1.1 6.2L12 17.3l-5.6 2.9 1.1-6.2L3 9.6l6.2-.9z" /></svg>)}
    </span>
  );
}
const SOURCE_LABELS: Record<Source, string> = {
  person: "Someone who left", import: "Import", email: "Email", calendar: "Calendar", workflow: "Workflow", sequence: "Sequence", enrichment: "Enrichment", ai: "Kanbo AI", api: "API", merge: "Merge", system: "Kanbo", form: "Form",
};
/** Moments and days in the attribute's own style, with the full date in the tooltip. */
function When({ value, attr, day }: { value: string; attr: Attribute | null; day: boolean }) {
  const crm = useCrm();
  const { tz } = crm.evalCtx();
  if (!attr) return <RelTime iso={value} />;
  if (attr.config.relative && !day) return <RelTime iso={value} />;
  return <time dateTime={value} className="kck-time" title={day ? dayText(value, tz, { weekday: "long", day: "numeric", month: "long", year: "numeric" }) : fullTime(value, tz)}>{formatValue(attr, value, crm.evalCtx())}</time>;
}
/** The next task: what it is, then its day, near ones in words and red once it has gone by. A narrow cell cuts the title, never
 *  the day (and a day in this year does without it, to leave the title more). Without `title` it's the day alone, or the title of a
 *  task with none. */
function Due({ value, title, brief }: { value: string; title?: string; brief?: boolean }) {
  const { tz, now } = useCrm().evalCtx();
  if (!isDay(value)) return <span className="kck-text" data-compact="" title={value}>{value}</span>;
  if (title) return <span className="kck-next"><span className="kck-next-what" title={title}>{title}</span><Due value={value} brief /></span>;
  const words = ago(value, now, tz), today = localDay(now, tz);
  return <time dateTime={value} className="kck-time" data-late={value < today || undefined} title={dayText(value, tz, { weekday: "long", day: "numeric", month: "long", year: "numeric" })}>{/^(today|tomorrow|yesterday)$/.test(words) ? words[0].toUpperCase() + words.slice(1) : dayText(value, tz, brief && value.slice(0, 4) === today.slice(0, 4) ? { day: "numeric", month: "short" } : undefined)}</time>;
}
const KIND_ICON = { email: "mail", meeting: "calendar", call: "attr:phone", other: "message" } as const;
function CommsView({ point, attr }: { point: CommsPoint; /** the attribute, when the view has a date style of its own */ attr?: Attribute }) {
  return <span className="kck-comms"><AnyIcon name={KIND_ICON[point.kind]} size={14} />{attr ? <When value={point.at} attr={attr} day={false} /> : <RelTime iso={point.at} />}{point.userId && <MemberChip id={point.userId} size={16} nameless />}</span>;
}
/** How long it's been in this stage, against the stage's target when it has one: red once past. */
export function StageAge({ since, target, compact }: { since: string; target?: number | null; compact?: boolean }) {
  const now = useNow();
  const ms = now.getTime() - Date.parse(since);
  if (!Number.isFinite(ms) || ms < 0) return null;
  // whole days, as the Time in stage column has them and as the board and Home judge what's late: day 30 of 30 isn't yet
  const days = ms / 86_400_000, whole = Math.floor(days), late = !!target && whole > target;
  const said = whole >= 1 ? `${whole} ${whole === 1 ? "day" : "days"}` : formatDuration(ms), aim = `${target} ${target === 1 ? "day" : "days"}`;
  if (compact) return late ? <span className="kck-stage" data-late="" title={`${said} in this stage. The target is ${aim}.`}>{whole}d</span> : null;
  return (
    <span className="kck-stage" data-late={late || undefined} title={`${said} in this stage${target ? `. The target is ${aim}` : ""}.`}>
      {!!target && <span className="kck-stage-bar" aria-hidden="true"><span style={{ width: `${Math.min(100, (days / target) * 100)}%` }} /></span>}
      <span>{said}{!target ? " in this stage" : late ? `, target ${target}` : whole >= 1 ? ` of ${target}` : `, target ${aim}`}</span>
    </span>
  );
}

const HREF = { email: (v: string) => `mailto:${v}`, phone: (v: string) => `tel:${v}`, domain: (v: string) => `https://${v}`, url: (v: string) => (/^https?:\/\//i.test(v) ? v : `https://${v}`) } as const;
type Linkish = keyof typeof HREF;
const WHAT: Record<Linkish, string> = { email: "email address", phone: "phone number", domain: "website", url: "link" };
const linkText = (type: Linkish, v: string) => type === "phone" ? formatPhone(v) : type === "url" ? v.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "") : v;
/** What an email address opens: the composer, once a mailbox of mine is connected; else the computer's own mail app. */
function useCompose(recordId?: Id): ((to: string) => void) | null {
  const crm = useCrm(), overlays = useOverlaysMaybe();
  if (!overlays || !crm.mailboxes.some((m) => m.enabled && m.userId === crm.me.id)) return null;
  return (to) => overlays.compose({ to: [to], ...(recordId ? { recordIds: [recordId] } : {}) });
}
function EmailLink({ value, recordId }: { value: string; recordId?: Id }) {
  const compose = useCompose(recordId), linkStop = useContext(LinkStop);
  // in a table the first press on a cell only selects it, so nobody opens an email by pointing at a row
  const choosing = useRef(false);
  const press = (e: MouseEvent<HTMLElement>) => { const cell = e.currentTarget.closest("[data-r][data-c]"); choosing.current = !!cell && !cell.hasAttribute("data-active"); };
  return (
    <a className="kck-a" href={HREF.email(value)} title={compose ? `Write to ${value}` : value} tabIndex={linkStop} onPointerDown={press}
      onClick={(e) => { e.stopPropagation(); if (!compose || !plainClick(e)) return; e.preventDefault(); if (choosing.current) choosing.current = false; else compose(value); }}>{value}</a>
  );
}
function LinkValue({ type, value, chip, compact, recordId }: { type: Linkish; value: string; chip?: boolean; compact?: boolean; recordId?: Id }) {
  const away = type === "domain" || type === "url", linkStop = useContext(LinkStop);
  return (
    <span className="kck-linkv" data-link="" data-chip={chip || undefined} data-compact={compact || undefined}>
      {type === "email" ? <EmailLink value={value} recordId={recordId} /> : <a className="kck-a" href={HREF[type](value)} title={linkText(type, value)} tabIndex={linkStop} {...(away ? { target: "_blank", rel: "noopener noreferrer" } : {})} onClick={stop}>{linkText(type, value)}</a>}
      <CopyButton text={type === "phone" ? formatPhone(value) : value} what={WHAT[type]} />
    </span>
  );
}

/** A place in the maps of whatever they're holding: Apple's on an iPhone or iPad, Google's elsewhere. A country alone is nowhere to go. */
const mapOf = (l: LocationValue): string | null => {
  if (!l.line1 && !l.city && !l.postcode) return null;
  const words = encodeURIComponent(formatLocation(l));
  return /iPhone|iPad/.test(navigator.userAgent) ? `https://maps.apple.com/?q=${words}` : `https://www.google.com/maps/search/?api=1&query=${words}`;
};

const strings = (v: Value): string[] => Array.isArray(v) ? v : typeof v === "string" ? [v] : [];

/* ---------------- one value of one type ---------------- */
export interface AttrValueProps { type: ColumnInfo["type"]; attr: Attribute | null; value: Value | null | undefined; compact?: boolean; onOpenRecord?(id: Id): void; since?: string | null; /** the record it belongs to, for what an address opens */ recordId?: Id }
/** The value itself, without a row: what editors, history and previews show. */
export function AttrValue({ type, attr, value, compact, onOpenRecord, since, recordId }: AttrValueProps) {
  const crm = useCrm();
  const ctx = crm.evalCtx();
  if (type === "checkbox") return <CheckView on={value === true} />;
  if (value === null || value === undefined || isEmpty(value)) return null;
  switch (type) {
    case "formula": {
      const out = attr?.config.output;
      if (typeof value === "boolean") return <CheckView on={value} />;
      if ((out === "date" || out === "timestamp") && typeof value === "string") return <When value={value} attr={attr} day={value.length === 10} />;
      return <span className={typeof value === "number" ? "kck-num" : "kck-text"} data-compact={compact || undefined}>{attr ? formatValue(attr, value, ctx) : String(value)}</span>;
    }
    case "number": case "currency": return <span className="kck-num">{attr ? formatValue(attr, value, ctx) : String(value)}</span>;
    case "rating": return <Stars value={Number(value)} />;
    case "date": return typeof value === "string" ? <When value={value} attr={attr} day /> : null;
    case "timestamp": return typeof value === "string" ? <When value={value} attr={attr} day={false} /> : null;
    case "interaction": return typeof value === "string" ? styled(attr) ? <When value={value} attr={attr} day={false} /> : <RelTime iso={value} /> : null;
    case "tasks": return typeof value === "string" ? <Due value={value} /> : null;
    case "strength": return typeof value === "number" ? <StrengthMeter value={value as Strength} /> : <MemberChip id={String(value)} />;
    case "select": case "status": {
      const options = attr?.config.options ?? [];
      const of = (id: string) => options.find((o) => o.id === id) ?? { id, title: "Deleted option", color: "grey" as const };
      const ids = strings(value);
      const dot = type === "status";
      if (ids.length === 1) return <span className="kck-status" data-compact={compact || undefined}><OptionPill option={of(ids[0])} dot={dot} />{dot && since && <StageAge since={since} target={options.find((o) => o.id === ids[0])?.targetDays} compact={compact} />}</span>;
      return <Chips ids={ids} compact={compact} name={(id) => of(id).title} render={(id) => <OptionPill option={of(id)} dot={dot} />} />;
    }
    case "user": {
      const ids = strings(value);
      return ids.length === 1 ? <MemberChip id={ids[0]} /> : <Chips ids={ids} compact={compact} name={(id) => crm.member(id)?.name ?? "Someone who left"} render={(id) => <MemberChip id={id} />} />;
    }
    case "record": return <RecordChips ids={strings(value)} compact={compact} onOpen={onOpenRecord} />;
    case "lists": return <Chips ids={strings(value)} compact={compact} name={(id) => crm.list(id)?.name ?? "a list"} render={(id) => <ListChip id={id} />} />;
    case "email": case "phone": case "domain": case "url": {
      const all = strings(value);
      if (all.length === 1) return <LinkValue type={type} value={all[0]} compact={compact} recordId={recordId} />;
      return <Chips ids={all} compact={compact} name={(v) => linkText(type, v)} render={(v) => <LinkValue type={type} value={v} chip compact={compact} recordId={recordId} />} />;
    }
    case "location": {
      const l = value as LocationValue, flag = flagOf(l.country);
      const text = compact ? [l.city ?? l.region ?? l.line1 ?? l.postcode, countryName(l.country)].filter(Boolean).join(", ") : formatLocation(l);
      const map = compact ? null : mapOf(l);
      return (
        <span className="kck-text" data-compact={compact || undefined} title={compact ? formatLocation(l) : undefined}>
          {flag && <span className="kck-flag" aria-hidden="true">{flag}</span>}{text}
          {map && <a className="kck-way" href={map} target="_blank" rel="noopener noreferrer" aria-label="Open in Maps" title="Open in Maps" onClick={stop}><AttrIcon type="location" size={14} /></a>}
        </span>
      );
    }
    case "id": return <span className="kck-linkv"><span className="kck-mono">{String(value)}</span><CopyButton text={String(value)} what="ID" /></span>;
    default: {
      const text = attr ? formatValue(attr, value, ctx) : Array.isArray(value) ? value.join(", ") : typeof value === "object" ? "" : String(value);
      return <span className="kck-text" data-compact={compact || undefined} title={compact && text.length > 24 ? text.slice(0, 600) : undefined}>{text}</span>;
    }
  }
}
function ListChip({ id }: { id: Id }) {
  const l = useCrm().list(id), linkStop = useContext(LinkStop);
  return l ? <span className="kck-chip"><CrmLink className="kck-chip-main" to={{ page: "list", id }} tabIndex={linkStop} onClick={stop}><span className="kck-tint" data-c={l.color}><AnyIcon name={l.icon} size={14} /></span><span className="kck-chip-text">{l.name}</span></CrmLink></span> : null;
}
/** The record's own name, with its picture: the way in. */
function NameLink({ row, onOpen, compact }: { row: Row; onOpen?(id: Id): void; compact?: boolean }) {
  const crm = useCrm(), linkStop = useContext(LinkStop);
  const r = row.record, slug = crm.object(r.objectId)?.slug;
  return (
    <CrmLink className="kck-name" data-compact={compact || undefined} tabIndex={linkStop} to={slug ? { page: "record", slug, id: r.id } : { page: "home" }} title={r.name || undefined}
      onClick={(e) => { e.stopPropagation(); if (onOpen && plainClick(e)) { e.preventDefault(); onOpen(r.id); } }}>
      <RecordAvatar record={r} size={20} /><span className="kck-name-text" data-quiet={!r.name || undefined}>{r.name || "No name"}</span>
    </CrmLink>
  );
}

/* ---------------- a column of a row ---------------- */
const NONE: Id[] = [];
/** Every record a "Company › Domains" column passes through, so they're fetched and the cell redraws as they arrive. */
export function recordsAlong(crm: Crm, row: Row, via: Id[] | undefined): Id[] {
  if (!via?.length) return NONE;
  const all: Id[] = [];
  let from: Record<string, unknown>[] = [{ ...row.record.values, ...(row.entry?.values ?? {}) }];
  for (const hop of via) {
    const ids = [...new Set(from.flatMap((v) => { const x = v[hop]; return Array.isArray(x) ? x as Id[] : []; }))].slice(0, 50);
    all.push(...ids);
    from = ids.flatMap((id) => { const r = crm.peek(id); return r ? [r.values] : []; });
  }
  return all;
}
/** A column's value on a row, live through relationships. */
export function useColumnValue(col: ColumnRef, row: Row): { info: ColumnInfo | null; value: Value | null } {
  const crm = useCrm();
  useRecordNames(recordsAlong(crm, row, col.via));
  const ctx = crm.evalCtx();
  return { info: columnInfo(col, ctx), value: resolve(row, col, ctx) };
}
/** Has the view given this column a date style of its own? */
const styled = (a: Attribute | null | undefined): a is Attribute => !!(a?.config as ColumnFormat | undefined)?.date || (a?.type === "interaction" && a.config.relative === false);
/** Not memoised: tasks, lists and stage history arrive after the row does and change what's shown without changing the row.
 *  The table and the board hold their cells still themselves, and say when to look again. */
export function ValueView({ col, row, compact, onOpenRecord, format }: ValueViewProps) {
  const crm = useCrm(), ctx = crm.evalCtx();
  const { info, value } = useColumnValue(col, row);
  const direct = !col.via?.length;
  const since = useMemo(() => direct && info?.type === "status" ? ctx.stageSince?.(row, col.attr) ?? null : null, [direct, info?.type, ctx, row, col.attr]);
  // Kanbo's own columns (Created, Updated) have no attribute to carry a style, so they borrow one when the view asks
  const own = info?.attr ?? (format ? columnAttribute(col, ctx) : null);
  const attr = useMemo(() => (own ? withFormat(own, format) : null), [own, format]);
  if (!info) return null;
  if (sinceOf(col.attr)) return value === null ? null : <span className="kck-num">{cellText(row, col, ctx)}</span>;
  if (direct && col.attr === "$name") return <NameLink row={row} onOpen={onOpenRecord} compact={compact} />;
  if (direct && (col.attr === "$created_by" || col.attr === "$entry_created_by")) {
    const by = col.attr === "$created_by" ? row.record.createdBy : row.entry?.createdBy;
    if (by) return <MemberChip id={by} />;
    return row.record && col.attr === "$created_by" ? <span className="kck-text" data-quiet="">{SOURCE_LABELS[row.record.createdSource]}</span> : null;
  }
  if (direct && info.type === "interaction" && info.attr?.config.comms) {
    const point = commsPoint(row.record.comms, info.attr.config.comms, ctx.now);
    if (point) return <CommsView point={point} attr={styled(attr) ? attr : undefined} />;
  }
  // through a link it's the soonest of several records' tasks, and which one that is isn't known here
  if (direct && info.type === "tasks" && typeof value === "string") return <Due value={value} title={ctx.nextTaskOf?.(row.record.id)?.title} />;
  return <AttrValue type={info.type} attr={attr} value={value} compact={compact} onOpenRecord={onOpenRecord} since={since} recordId={row.record.id} />;
}
