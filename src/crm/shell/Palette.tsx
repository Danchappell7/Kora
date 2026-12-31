/* ============================================================
   KANBO CRM — ⌘K: find any record by name, email or domain; go
   anywhere; make anything; act on what you're looking at. What's in a
   record's own name comes before what's in an address; of two as good,
   the one you opened last. The highlight never jumps off the row you
   moved it to. When a name isn't
   there as it was typed, the ones a slip away come after everything that is.
   ============================================================ */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Icon, IconButton, Kbd } from "../../components/primitives";
import { useToast } from "../../components/Toast";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import type { IconName } from "../../data/types";
import { useSafety } from "../../lib/safety";
import type { ActivityHit, CrmRecord } from "../../../supabase/functions/_shared/crm/types";
import { nameRank } from "../data/near";
import { aiShown } from "../data/backend";
import { useCrm, useRecordNames } from "../data/store";
import { ObjectIcon, RecordAvatar, RelTime } from "../kit";
import { recordStanding } from "../kit/RecordPicker";
import { NEAR_NAMES, useNearNames } from "../kit/useNearNames";
import { go, useCrmRoute } from "../router";
import { useEnrich } from "../views/record/quickAdd";
import { buildCommands, matchCommands, recordHint, recordWith, score, targetTitle, type Command } from "./commands";
import { useOverlays } from "./overlays";
import { askNext, useRecents } from "./prefs";
import { useShell } from "./ShellContext";

const LIST_ID = "kcs-pal-list";
const WAIT_MS = 120;
/** what was written and said is searched too, from this many letters, a beat later */
const SAID_FROM = 3, SAID_MS = 200;
type Item = { kind: "record"; key: string; record: CrmRecord } | { kind: "command"; key: string; command: Command } | { kind: "said"; key: string; hit: ActivityHit } | { kind: "ask"; key: string; text: string };
interface Group { key: string; heading?: string; items: Item[] }
const asItem = (c: Command): Item => ({ kind: "command", key: `c:${c.id}`, command: c });
const recordItem = (r: CrmRecord): Item => ({ kind: "record", key: `r:${r.id}`, record: r });

const SAID: { heading: string; what: ActivityHit["what"][] }[] = [
  { heading: "Notes", what: ["note", "comment"] }, { heading: "Emails", what: ["email"] }, { heading: "Meetings and calls", what: ["meeting", "call", "activity"] }, { heading: "Tasks", what: ["task"] },
];
const SAID_ICON: Record<ActivityHit["what"], IconName> = { note: "notes", comment: "message", task: "tasks", email: "mail", meeting: "calendar", call: "phone", activity: "zap" };

/** The typed words, marked in a name. */
function Marked({ text, q }: { text: string; q: string }): JSX.Element {
  const i = q.trim() ? text.toLowerCase().indexOf(q.trim().toLowerCase()) : -1;
  if (i < 0) return <>{text}</>;
  const n = q.trim().length;
  return <>{text.slice(0, i)}<mark className="kcs-pal-hit">{text.slice(i, i + n)}</mark>{text.slice(i + n)}</>;
}

/** From the start of a word: "s of plot finders" reads as a mistake. */
const fromAWord = (s: string) => (/^[a-z]/.test(s) && s.includes(" ") ? `…${s.slice(s.indexOf(" ") + 1)}` : s);
/** What somebody wrote or said: its title, the words around the match, whose record it's on and when. */
function Said({ hit: h, q, about }: { hit: ActivityHit; q: string; about?: string }): JSX.Element {
  const hush = useSafety().blocked.has(h.userId ?? "") && h.what === "comment";
  return <>
    <span className="kcs-pal-ico" aria-hidden="true"><Icon name={SAID_ICON[h.what]} size={16} sw={1.75} /></span>
    <span className="kcs-pal-said">
      <span className="kcs-pal-label">{hush ? "Comment from someone you blocked" : <Marked text={h.title || "Untitled"} q={q} />}</span>
      {!hush && h.snippet.trim() && <span className="kcs-pal-snip"><Marked text={fromAWord(h.snippet.trim())} q={q} /></span>}
    </span>
    <span className="kcs-pal-meta">{about}{about ? " · " : ""}<RelTime iso={h.at} /></span>
  </>;
}

export function Palette({ onClose }: { onClose(): void }) {
  const crm = useCrm();
  const route = useCrmRoute();
  const overlays = useOverlays();
  const shell = useShell();
  const { toast } = useToast();
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const [found, setFound] = useState<{ q: string; rows: CrmRecord[]; failed?: boolean }>({ q: "", rows: [] });
  const trap = useFocusTrap<HTMLDivElement>(true, onClose, { fieldEscape: "dialog" });
  const input = useRef<HTMLInputElement>(null);
  const downOnScrim = useRef(false);
  // what was in front of you when it opened (the palette never changes that)
  const [target] = useState(() => overlays.target());
  useLayoutEffect(() => { input.current?.focus({ preventScroll: true }); }, []);

  const recentIds = useRecents(crm.workspaceId, crm.me.id);
  const recents = useRecordNames(useMemo(() => recentIds.slice(0, 12), [recentIds]));
  useRecordNames(useMemo(() => target?.recordIds.slice(0, 1) ?? [], [target]));   // its name, if it wasn't loaded yet

  /* ---- records: the server's search, a beat after the last key ---- */
  const query = q.trim();
  useEffect(() => {
    if (!query) { setFound({ q: "", rows: [] }); return; }
    let live = true;
    const t = window.setTimeout(() => {
      crm.backend.search(query, { limit: 12 }).then(
        (rows) => { if (live) setFound({ q: query, rows }); },
        () => { if (live) setFound({ q: query, rows: [], failed: true }); },
      );
    }, WAIT_MS);
    return () => { live = false; window.clearTimeout(t); };
  }, [query, crm.backend]);
  const similar = useNearNames(query, found.q === query && !found.failed ? found.rows : null);
  // who a deal is with, for its line
  const partners = useRecordNames(useMemo(() => [...new Set([...recents.values(), ...found.rows, ...similar.near].flatMap((r) => recordWith(crm, r) ?? []))], [recents, found, similar.near, crm]));
  /* ---- notes, emails, meetings, calls and tasks that mention it ---- */
  const [said, setSaid] = useState<{ q: string; hits: ActivityHit[]; failed?: boolean }>({ q: "", hits: [] });
  const asks = query.length >= SAID_FROM;
  useEffect(() => {
    if (!asks) { setSaid((s) => (s.hits.length || s.q ? { q: "", hits: [] } : s)); return; }
    let live = true;
    const t = window.setTimeout(() => {
      // records are what ⌘K is for: if this fails they still show, and a line says the rest wasn't looked at
      crm.backend.searchActivity(query, { limit: 8 }).then((hits) => { if (live) setSaid({ q: query, hits: hits.filter((h, i) => h.what !== "call" || hits.findIndex((x) => x.what === "call" && x.title === h.title && x.at === h.at) === i) }); }, () => { if (live) setSaid({ q: query, hits: [], failed: true }); });
    }, SAID_MS);
    return () => { live = false; window.clearTimeout(t); };
  }, [query, asks, crm.backend]);
  const about = useRecordNames(useMemo(() => [...new Set(said.hits.flatMap((h) => h.recordIds.slice(0, 1)))], [said]));
  const searching = !!query && (found.q !== query || similar.waiting);

  const enrich = useEnrich();
  const commands = useMemo(() => buildCommands({
    crm, overlays, target, route, go, toast: (m) => toast(m, "info"), enrich: (ids) => void enrich(ids),
    flipTheme: shell.flipTheme, chooseTheme: shell.chooseTheme, signOut: shell.signOut, toggleSidebar: shell.toggleSidebar, backToKanbo: shell.leave,
    workspaces: shell.workspaces, switchWorkspace: shell.switchWorkspace,
  }), [crm, overlays, target, route, toast, shell, enrich]);

  const groups = useMemo<Group[]>(() => {
    const recent = [...new Map(recentIds.flatMap((id) => { const r = recents.get(id); return r ? [[r.id, r] as const] : []; })).values()];   // (two that were merged are one)
    if (!query) {
      const by = (g: Command["group"]) => commands.filter((c) => c.group === g);
      const openHere = target?.recordIds.length === 1 ? target.recordIds[0] : null;
      // places, objects and lists: the views, dashboards and settings under them come up when typed
      const places = by("go").filter((c) => !c.crumb || c.crumb === "Lists");
      return [
        { key: "here", heading: target ? targetTitle(crm, target) : undefined, items: by("here").map(asItem) },
        { key: "recent", heading: "Recent", items: recent.filter((r) => r.id !== openHere).slice(0, 6).map(recordItem) },
        { key: "create", heading: "Create", items: by("create").map(asItem) },
        { key: "go", heading: "Go to", items: places.map(asItem) },
        { key: "do", heading: "More", items: by("do").filter((c) => !c.crumb).map(asItem) },
      ];
    }
    // records you know (they're on this device), then the server's, best first
    const local = recent.filter((r) => score(r.name, query) > 0 || recordHint(crm, r, query).toLowerCase().includes(query.toLowerCase()));
    const seen = new Set(local.map((r) => r.id));
    // while the next answer is on its way, last answer's rows that still fit stay put
    const server = (found.q === query ? found.rows : found.rows.filter((r) => score(r.name, query) > 0)).filter((r) => !seen.has(r.id));
    const typed = query.toLowerCase().split(/\s+/), fits = (h: ActivityHit) => { const t = `${h.title} ${h.snippet}`.toLowerCase(); return typed.every((w) => t.includes(w)); };
    const heard = said.q === query ? said.hits : asks ? said.hits.filter(fits) : [];
    const hits = matchCommands(commands, query, 10);
    const exact = hits.filter((c) => score(c.label, query) >= 4);
    const records = [...local.slice(0, 5), ...server].slice(0, 12).sort((a, b) => nameRank(a.name, query) - nameRank(b.name, query)).map(recordItem);
    // a place typed by name ("deals") beats records that merely contain the word
    const placesFirst = exact.length > 0 && !local.some((r) => score(r.name, query) >= 4);
    const recordGroup: Group = { key: "records", heading: "Records", items: records };
    const commandGroup: Group = { key: "commands", heading: "Go to and do", items: hits.map(asItem) };
    return [
      ...(placesFirst ? [commandGroup, recordGroup] : [recordGroup, commandGroup]),
      ...SAID.map((g): Group => ({ key: `said-${g.heading}`, heading: g.heading, items: heard.filter((h) => g.what.includes(h.what)).map((hit) => ({ kind: "said", key: `${hit.what}:${hit.id}`, hit })) })),
      { key: "near", heading: NEAR_NAMES, items: similar.near.filter((r) => !seen.has(r.id)).map(recordItem) },
      { key: "ask", items: aiShown(crm) ? [{ kind: "ask", key: "ask", text: query }] : [] },
    ];
  }, [query, commands, recents, recentIds, found, similar.near, said, asks, target, crm]);

  const items = useMemo(() => groups.flatMap((g) => g.items), [groups]);
  // new words pick the first row; the same words with more rows keep the row you're on
  const last = useRef<{ q: string; items: Item[] }>({ q: "", items });
  if (last.current.items !== items) {
    const before = last.current;
    last.current = { q: query, items };
    if (before.q !== query) { if (sel !== 0) setSel(0); }
    else {
      const j = items.findIndex((x) => x.key === before.items[sel]?.key);
      const want = j >= 0 && sel > 0 ? j : Math.min(sel, Math.max(0, items.length - 1));
      if (want !== sel) setSel(want);
    }
  }
  useEffect(() => { document.getElementById(`${LIST_ID}-${sel}`)?.scrollIntoView?.({ block: "nearest" }); }, [sel]);

  /** The very note, email, meeting, call or task; a comment where it's kept. */
  const openHit = (h: ActivityHit) => {
    const r = h.recordIds.map((id) => about.get(id) ?? crm.peek(id)).find((x) => !!x), slug = r && crm.object(r.objectId)?.slug;
    switch (h.what) {
      case "note": return go({ page: "notes", id: h.id });
      case "email": return go({ page: "emails", open: h.id });
      case "call": return go({ page: "calls", id: h.id });
      // (a call that wasn't written up has no page of its own: it's one of these)
      case "meeting": case "activity": return overlays.openMeeting(h.id);
      case "task": return go({ page: "tasks", id: h.id });
      case "comment":
        if (!r || !slug) return;
        go({ page: "record", slug, id: r.id, tab: "comments" });
        // the router's addresses have no #: added here, for the one comment it points at
        if (window.location.pathname.includes(encodeURIComponent(r.id))) window.history.replaceState(window.history.state, "", `${window.location.pathname}#${h.id}`);
    }
  };
  const run = (it: Item | undefined, beside = false) => {
    if (!it) return;
    if (it.kind === "record") {
      const slug = crm.object(it.record.objectId)?.slug;
      onClose();
      if (beside) overlays.peekRecord(it.record.id); else if (slug) go({ page: "record", slug, id: it.record.id });
      return;
    }
    onClose();
    if (it.kind === "said") { openHit(it.hit); return; }
    if (it.kind === "ask") { askNext(it.text); go({ page: "ask" }); return; }
    it.command.run();
  };
  // Enter with nothing here yet and the search still to answer: it's taken when that comes, for the words it was pressed on. Never by a guess
  const early = useRef<{ q: string; beside: boolean } | null>(null);
  useEffect(() => {
    const was = early.current;
    if (!was || (was.q === query && found.q !== query)) return;
    early.current = null;
    if (was.q === query && !found.failed) run(groups.filter((g) => g.key !== "near").flatMap((g) => g.items)[0], was.beside);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, found, groups]);
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    const n = items.length;
    if (e.key === "ArrowDown" || (e.ctrlKey && e.key === "n")) { e.preventDefault(); if (n) setSel((s) => (s + 1) % n); }
    else if (e.key === "ArrowUp" || (e.ctrlKey && e.key === "p")) { e.preventDefault(); if (n) setSel((s) => (s - 1 + n) % n); }
    else if (e.key === "PageDown") { e.preventDefault(); setSel((s) => Math.min(n - 1, s + 8)); }
    else if (e.key === "PageUp") { e.preventDefault(); setSel((s) => Math.max(0, s - 8)); }
    else if (e.key === "Enter") {
      e.preventDefault();
      if (e.repeat) return;
      const beside = e.metaKey || e.ctrlKey;
      if (sel === 0 && items[0]?.kind === "ask" && found.q !== query) early.current = { q: query, beside }; else run(items[sel], beside);
    }
  };

  /** What tells it from the others of its name: its address, or who it's with and where it stands. Then what it is. */
  const line = (r: CrmRecord) => {
    const address = recordHint(crm, r, query), partner = recordWith(crm, r);
    return [...(address ? [address] : [partner && partners.get(partner)?.name, ...recordStanding(crm, r)]), crm.object(r.objectId)?.singular].filter(Boolean).join(" · ");
  };
  let i = -1;
  const row = (it: Item): ReactNode => {
    i += 1; const at = i, on = at === sel;
    const hint = it.kind === "command" ? it.command.hint : undefined;
    return (
      <div key={it.key} id={`${LIST_ID}-${at}`} role="option" aria-selected={on} className="kcs-pal-opt"
        onMouseMove={() => { if (sel !== at) setSel(at); }} onMouseDown={(e) => e.preventDefault()} onClick={(e) => run(it, e.metaKey || e.ctrlKey)}>
        {it.kind === "record" ? <>
          <span className="kcs-pal-ico" aria-hidden="true"><RecordAvatar record={it.record} size={20} /></span>
          <span className="kcs-pal-label"><Marked text={it.record.name || "Unnamed"} q={query} /></span>
          <span className="kcs-pal-meta">{line(it.record)}</span>
        </> : it.kind === "said" ? <Said hit={it.hit} q={query} about={it.hit.recordIds.map((id) => about.get(id)?.name).find(Boolean)} />
        : it.kind === "ask" ? <>
          <span className="kcs-pal-ico" aria-hidden="true"><Icon name="kanbo" size={16} sw={1.75} /></span>
          <span className="kcs-pal-label"><b>Ask Kanbo</b> “{it.text}”</span>
        </> : <>
          <span className="kcs-pal-ico" aria-hidden="true">{it.command.colour
            ? <ObjectIcon icon={it.command.icon} color={it.command.colour as never} size={18} /> : <Icon name={it.command.icon} size={16} sw={1.75} />}</span>
          <span className="kcs-pal-label">{it.command.crumb && <span className="kcs-pal-crumb">{it.command.crumb} › </span>}<Marked text={it.command.label} q={query} /></span>
        </>}
        {hint ? <span className="kcs-pal-keys" aria-hidden="true">{hint.split(" ").map((k) => <Kbd key={k}>{k}</Kbd>)}</span> : on ? <span className="kcs-pal-keys" aria-hidden="true"><Kbd>⏎</Kbd></span> : null}
      </div>
    );
  };

  const nothing = !!query && items.length <= 1 && !searching && (!asks || said.q === query);
  const onRecord = items[sel]?.kind === "record";
  return (
    <div className="kcs-pal-layer"
      onMouseDown={(e) => { downOnScrim.current = e.target === e.currentTarget; }}
      onClick={(e) => { if (downOnScrim.current && e.target === e.currentTarget) onClose(); downOnScrim.current = false; }}>
      <div ref={trap} className="kcs-pal" role="dialog" aria-modal="true" aria-label="Search the CRM">
        <div className="kcs-pal-bar">
          {searching ? <span className="kspin" aria-hidden="true" /> : <Icon name="search" size={16} sw={1.75} />}
          <input ref={input} data-autofocus="" className="kcs-pal-input" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onKey}
            role="combobox" aria-label="Search records, pages and actions" aria-expanded={items.length > 0} aria-controls={LIST_ID} aria-autocomplete="list"
            aria-activedescendant={items[sel] ? `${LIST_ID}-${sel}` : undefined}
            placeholder="Find anything: people, notes, emails, pages…" autoComplete="off" autoCorrect="off" spellCheck={false} data-focus-ring="none" enterKeyHint="go" />
          <span className="kcs-pal-esc" aria-hidden="true"><Kbd>Esc</Kbd></span>
          <IconButton className="kcs-pal-close" icon="x" label="Close" size="sm" onClick={onClose} />
        </div>
        <div className="sr-only" aria-live="polite">{query && !searching ? (nothing ? "Nothing matches. Press Enter to ask Kanbo." : `${items.length - 1} ${items.length === 2 ? "result" : "results"}.`) : ""}</div>
        <div id={LIST_ID} className="kcs-pal-list" role="listbox" aria-label="Results">
          {found.failed && !!query && <p className="kcs-pal-note" role="status">Records couldn't be searched just now. Pages and actions still work.</p>}
          {said.failed && !found.failed && asks && <p className="kcs-pal-note" role="status">Notes, emails, meetings and tasks couldn't be searched just now.</p>}
          {nothing && !found.failed && !said.failed && <p className="kcs-pal-note" role="presentation">No record, page or action matches “{query}”.</p>}
          {groups.map((g) => g.items.length > 0 && (
            <div key={g.key} role="group" className="kcs-pal-group" aria-label={g.heading ?? "Ask"}>
              {g.heading && <div className="kcs-pal-heading" aria-hidden="true">{g.heading}</div>}
              {g.items.map(row)}
            </div>
          ))}
        </div>
        <div className="kcs-pal-foot" aria-hidden="true">
          <span><Kbd>↑</Kbd><Kbd>↓</Kbd> move</span>
          <span><Kbd>⏎</Kbd> {onRecord ? "open" : "choose"}</span>
          {onRecord && <span><Kbd>⌘⏎</Kbd> open beside</span>}
          <span className="kcs-pal-foot-end"><Kbd>?</Kbd> after closing, for every shortcut</span>
        </div>
      </div>
    </div>
  );
}
