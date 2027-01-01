/* ============================================================
   KANBO CRM: log something that happened. A call, a meeting that wasn't
   in a calendar, one of the workspace's own kinds (with what it asks), or
   anything else; and change one already logged. A call can have its
   transcript (paste, or a .txt, .vtt or .srt file), which AI can turn into
   a summary and action points afterwards.
   ============================================================ */
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { CrmCall, Id, Interaction, KindAttr, Value } from "../../../../supabase/functions/_shared/crm/types";
import { Button, DateChip, Icon, Sheet } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import { aiOff, aiShown, CrmError } from "../../data/backend";
import { useCrm } from "../../data/store";
import { AnyIcon, MemberChip, MemberPicker, Skeleton, useConfirm } from "../../kit";
import { go } from "../../router";
import { useOverlays } from "../../shell/overlays";
import { onEscape, useActivityKinds } from "./activity";
import { loggedAlready, pageOfCall, poke, sayError } from "./around";
import { isSend, LinkedRecords, MOD_ENTER } from "./bits";
import { OUTCOMES, readTranscript } from "./calls";
import { isoDay, toLocalInput } from "./dates";
import { readLink } from "./files";
import { MAX_TRANSCRIPT, parseTranscript, TRANSCRIPT_TYPES } from "./transcript";

export interface LogCallProps {
  recordIds: Id[];
  kind?: "call" | "meeting" | "other"; /** one of the workspace's own kinds */ kindId?: Id;
  /** change this one, logged by hand */ edit?: Interaction;
  onClose(): void;
}
type Choice = "call" | "meeting" | "other" | `kind:${Id}`;
const MAX_TEAM = 20;
const WORDS: Record<"call" | "meeting" | "other", { title: string; edit: string; done: string; about: string; hint: string; untitled: string; none: string }> = {
  call: { title: "Log a call", edit: "Edit call", done: "Call logged", about: "What was it about?", hint: "Pricing for the spring launch", untitled: "Call", none: "Say who the call was with: link a person, company or deal." },
  meeting: { title: "Log a meeting", edit: "Edit meeting", done: "Meeting logged", about: "What was it about?", hint: "Kick-off at their office", untitled: "Meeting", none: "Say who the meeting was with: link a person, company or deal." },
  other: { title: "Log activity", edit: "Edit activity", done: "Activity logged", about: "What happened?", hint: "Sent the samples", untitled: "Activity", none: "Say who or what this is about: link a person, company or deal." },
};

export function LogCall({ recordIds, kind: startKind = "call", kindId, edit, onClose }: LogCallProps): JSX.Element {
  const crm = useCrm();
  const toast = useToast();
  const overlays = useOverlays();
  const { kinds, loading } = useActivityKinds();
  const [choice, setChoice] = useState<Choice>(() => (edit?.kindId ? `kind:${edit.kindId}` : kindId ? `kind:${kindId}` : edit ? (edit.kind === "email" ? "other" : edit.kind) : startKind));
  const own = choice.startsWith("kind:") ? kinds.find((k) => k.id === choice.slice(5)) : undefined;
  const kind: "call" | "meeting" | "other" = choice === "call" || choice === "meeting" ? choice : "other";
  const words = WORDS[kind];

  const [title, setTitle] = useState(edit?.title ?? "");
  const [about, setAbout] = useState(recordIds);
  const [at, setAt] = useState(() => { const v = toLocalInput(edit?.at ?? new Date().toISOString()); return { date: v.slice(0, 10), time: v.slice(11, 16) }; });
  const [length, setLength] = useState(() => (edit?.endsAt ? String(Math.max(0, Math.round((Date.parse(edit.endsAt) - Date.parse(edit.at)) / 60000)) || "") : ""));
  const [place, setPlace] = useState(edit?.place ?? "");
  // who it says was there, for one that's being changed (teammates only: that's all a logged one holds)
  const [were] = useState(() => (edit?.participants ?? []).flatMap((p) => crm.members.find((m) => m.email && m.email.toLowerCase() === p.email.toLowerCase())?.id ?? []));
  const [team, setTeam] = useState<Id[]>(were);
  const teamMoved = team.length !== were.length || team.some((id) => !were.includes(id));
  const [outcome, setOutcome] = useState<string | null>(edit ? edit.outcome : OUTCOMES[0]);
  const [values, setValues] = useState<Record<string, Value | null>>(edit?.kindValues ?? {});
  const [body, setBody] = useState(edit?.body ?? "");
  const [transcript, setTranscript] = useState<string | null>(null);
  const [summarise, setSummarise] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const file = useRef<HTMLInputElement>(null), first = useRef<HTMLInputElement>(null);
  const read = (f: File | undefined) => {
    if (!f) return;
    readTranscript(f).then((p) => { setTranscript(p.text); setError(null); if (p.durationMin && !length) setLength(String(p.durationMin)); if (!title) setTitle(f.name.replace(/\.(txt|vtt|srt)$/i, "").replace(/[_-]+/g, " ")); }, (e: Error) => setError(e.message));
  };

  // the call behind it holds its length: the form shows that one
  const row = useRef<CrmCall | null>(null);
  useEffect(() => {
    if (edit?.kind !== "call" || !edit.recordIds[0]) return;
    let live = true;
    crm.backend.calls({ recordId: edit.recordIds[0] }).then((l) => { const c = l.find((x) => x.interactionId === edit.id); if (live && c) { row.current = c; if (c.durationMin) setLength((n) => n || String(c.durationMin)); } }, () => {});
    return () => { live = false; };
  }, [crm, edit]);

  const confirm = useConfirm();
  const wrote = edit ? title !== (edit.title ?? "") || body !== (edit.body ?? "") || place !== (edit.place ?? "") || teamMoved : title.trim() || body.trim() || place.trim() || transcript?.trim() || Object.values(values).some((v) => v !== "" && v !== null && v !== false);
  const close = async () => {
    if (wrote && !busy && !(await confirm({ title: edit ? "Discard your changes?" : kind === "call" ? "Discard this call?" : "Discard this?", body: edit ? "It stays as it was." : kind === "call" && (body.trim() || transcript?.trim()) ? "Your notes and transcript will be lost." : "What you've written will be lost.", action: "Discard", danger: true, cancel: "Keep editing" }))) return;
    onClose();
  };
  // once the activity itself is in (as what, and on which records), a second press only finishes what's left
  const logged = useRef<{ id: Id; as: string; on: Id[] } | null>(null);
  /** what went, when no answer came back: it may have got there */
  const sent = useRef<{ kind: "call" | "meeting" | "other"; kindId: Id | null; at: string; title: string; on: Id[] } | null>(null);
  /** …and its page was asked for, on this record, without an answer; then which one it is */
  const paged = useRef<{ on: Id; id?: Id } | null>(null);
  const linked = useRef(edit?.recordIds ?? []);
  const save = async () => {
    if (busy) return;
    const when = new Date(`${at.date}T${at.time || "12:00"}`), mins = Number(length);
    if (!about.length) { setError(words.none); return; }
    if (kind !== "meeting" && when.getTime() > Date.now() + 5 * 60000) { setError(kind === "call" ? "That's in the future. Log a call once it's happened." : "That's in the future. Log it once it's happened."); return; }
    if (length && (!Number.isFinite(mins) || mins <= 0 || mins > 1440)) { setError("Give the length in minutes, like 25."); return; }
    const attrs = own?.attributes ?? [];
    const gap = attrs.find((a) => a.required && (values[a.id] === undefined || values[a.id] === null || values[a.id] === ""));
    if (gap) { setError(`Fill in ${gap.title}.`); document.getElementById(`kcr-kv-${gap.id}`)?.focus(); return; }
    const kindValues: Record<string, Value> = {};
    for (const a of attrs) {
      const v = values[a.id];
      if (v === undefined || v === null || v === "") continue;
      if (a.type === "url") { const u = readLink(String(v)); if (!u) { setError(`${a.title} needs a web address, like https://example.com.`); document.getElementById(`kcr-kv-${a.id}`)?.focus(); return; } kindValues[a.id] = u; }
      else if (a.type === "number") { const n = Number(String(v).replace(/,/g, "")); if (!Number.isFinite(n)) { setError(`${a.title} needs a number.`); document.getElementById(`kcr-kv-${a.id}`)?.focus(); return; } kindValues[a.id] = n; }
      else kindValues[a.id] = v;
    }
    setBusy(true); setError(null);
    const start = when.toISOString(), endsAt = length ? new Date(when.getTime() + Math.round(mins) * 60000).toISOString() : null;
    try {
      const who = crm.peek(about[0])?.name;
      const name = title.trim() || (own ? own.name : who ? `${words.untitled} with ${who}` : words.untitled);
      if (edit) {
        await crm.backend.updateActivity(edit.id, { title: name, at: start, endsAt, body: body.trim() || null, ...(kind === "call" ? { outcome } : { place: place.trim() || null }), ...(own ? { kindValues } : {}), ...(kind === "meeting" && teamMoved ? { participantIds: team } : {}) });
        const add = about.filter((x) => !linked.current.includes(x)), remove = linked.current.filter((x) => !about.includes(x));
        if (add.length || remove.length) { await crm.backend.linkInteraction(edit.id, { add, remove }); linked.current = about; }
        if (row.current) await crm.backend.saveCall({ id: row.current.id, title: name, at: start, durationMin: length ? Math.round(mins) : null, ...(add.length || remove.length ? { recordIds: [...new Set([...row.current.recordIds.filter((x) => !remove.includes(x)), ...add])] } : {}) });
        poke("interactions", []); if (kind === "call") poke("calls", []);
        toast.success("Saved");
        onClose();
        return;
      }
      if (!logged.current && sent.current) {
        // (to the minute is not exact: another one they logged for then has other words. Found once, it's known by its id: what follows may give it new ones)
        const was = sent.current, before = await loggedAlready(crm, was.on[0]!, was.kind, was.at, (i) => i.title === was.title && (i.kindId ?? null) === was.kindId);
        if (before) logged.current = { id: before.id, as: "", on: before.recordIds.filter((x) => was.on.includes(x)) };
        sent.current = null;
      }
      const is = { title: name, at: start, endsAt, body: body.trim() || null, ...(kind === "call" ? { outcome } : { place: place.trim() || null }), ...(own ? { kindValues } : {}), ...(kind === "meeting" ? { participantIds: team } : {}) }, as = JSON.stringify(is);
      if (!logged.current) {
        sent.current = { kind, kindId: own?.id ?? null, at: start, title: name, on: about };
        try {
          const { id } = await crm.backend.logActivity({
            kind, at: start, endsAt, title: name, body: body.trim(), outcome: kind === "call" ? outcome : null, recordIds: about,
            ...(kind !== "call" && place.trim() ? { place: place.trim() } : {}), ...(kind === "meeting" && team.length ? { participantIds: team } : {}), ...(own ? { kindId: own.id, kindValues } : {}),
          });
          logged.current = { id, as, on: about };
          sent.current = null;
        } catch (e) { if (e instanceof CrmError && e.code !== "OFFLINE" && e.code !== "UNKNOWN") sent.current = null; throw e; }   // (that was a no)
      }
      const { id, on } = logged.current;
      if (logged.current.as !== as) { await crm.backend.updateActivity(id, is); logged.current.as = as; }
      const add = about.filter((x) => !on.includes(x)), remove = on.filter((x) => !about.includes(x));
      if (add.length || remove.length) { await crm.backend.linkInteraction(id, { add, remove }); logged.current.on = about; }
      poke("interactions", about);
      if (kind !== "call") {
        toast.action(own ? `${own.name} logged` : words.done, "Open", () => overlays.openMeeting(id));
        onClose();
        return;
      }
      const text = transcript?.trim() ? parseTranscript("pasted.txt", transcript).text.slice(0, MAX_TRANSCRIPT) : "";
      const asked = paged.current, page = asked ? asked.id ?? (await pageOfCall(crm, asked.on, id)) : undefined;
      paged.current = { on: page ? asked!.on : about[0]!, id: page };
      const call: CrmCall = await crm.backend.saveCall({ ...(page ? { id: page } : {}), title: name, at: start, durationMin: length ? Math.round(mins) : null, recordIds: about, interactionId: id, transcript: text });
      poke("calls", about); poke("interactions", about);
      const open = () => go({ page: "calls", id: call.id });
      if (text && summarise && crm.ai) {
        toast.toast("Call logged. Writing the summary…");
        crm.backend.summarizeCall(call.id).then((c) => { poke("calls", about); toast.action(c.actions.length ? `Summary ready, with ${c.actions.length} action point${c.actions.length === 1 ? "" : "s"}` : "Summary ready", "Open", open); }, (e) => toast.error(sayError(e)));
      } else toast.action("Call logged", "Open", open);
      onClose();
    } catch (e) { setBusy(false); setError(sayError(e)); }
  };

  const chips: { id: Choice; label: string; icon: ReactNode }[] = [
    { id: "call", label: "Call", icon: <Icon name="phone" size={14} sw={1.75} /> }, { id: "meeting", label: "Meeting", icon: <Icon name="calendar" size={14} sw={1.75} /> },
    ...kinds.filter((k) => !k.archived).map((k) => ({ id: `kind:${k.id}` as Choice, label: k.name, icon: <AnyIcon name={k.icon} size={14} /> })),
    { id: "other", label: "Something else", icon: <Icon name="check" size={14} sw={1.75} /> },
  ];
  const heading = edit ? (own ? `Edit ${own.name.toLowerCase()}` : words.edit) : own ? `Log ${own.name.toLowerCase()}` : words.title;
  return (
    <Sheet open onClose={() => void close()} label={heading} title={heading} width={560} initialFocus={first} footer={<><span className="kcr-grow" /><Button variant="ghost" onClick={() => void close()}>Cancel</Button><Button variant="primary" loading={busy} kbd={MOD_ENTER} onClick={() => void save()}>{edit ? "Save" : kind === "call" ? "Log call" : kind === "meeting" ? "Log meeting" : "Log it"}</Button></>}>
      <form className="kcr-form" noValidate onSubmit={(e) => { e.preventDefault(); void save(); }} onKeyDown={(e) => { if (isSend(e)) { e.preventDefault(); void save(); } else onEscape(e, () => void close()); }}>
        {!edit && (
          <div className="kcr-kinds" role="radiogroup" aria-label="What kind"
            onKeyDown={(e) => {
              const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
              if (!step || logged.current || sent.current) return;
              e.preventDefault();
              const i = chips.findIndex((c) => c.id === choice), next = (i + step + chips.length) % chips.length;
              setChoice(chips[next].id); setError(null);
              e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus();
            }}>
            {chips.map((c) => <button key={c.id} type="button" role="radio" aria-checked={choice === c.id} tabIndex={choice === c.id ? 0 : -1} disabled={!!logged.current || !!sent.current} onClick={() => { setChoice(c.id); setError(null); }}>{c.icon}{c.label}</button>)}
          </div>
        )}
        <label className="kcr-field"><span className="kcr-label">{words.about}</span><input ref={first} className="kfield" value={title} maxLength={200} placeholder={own ? own.name : words.hint} onChange={(e) => setTitle(e.target.value)} /></label>
        <div className="kcr-prop"><span className="kcr-prop-l">{kind === "other" ? "About" : "With"}</span><LinkedRecords ids={about} onChange={(ids) => { setAbout(ids); setError(null); }} label={kind === "other" ? "Who or what this is about" : `Who the ${kind} was with`} placeholder="Link a person, company or deal" /></div>
        <div className="kcr-prop"><span className="kcr-prop-l">When</span><span className="kcr-meta"><DateChip value={at.date} time={at.time} withTime label={`When ${kind === "other" ? "it happened" : `the ${kind} was`}`} size="md" tone="plain" onChange={(date, time) => setAt({ date: date ?? isoDay(new Date()), time: time ?? at.time })} />
          <label className="kcr-inline-l"><input className="kfield" data-size="sm" inputMode="numeric" value={length} aria-label="Length in minutes" onChange={(e) => setLength(e.target.value.replace(/[^\d]/g, ""))} /> minutes</label></span></div>
        {kind === "meeting" && <label className="kcr-prop"><span className="kcr-prop-l">Where</span><input className="kfield" value={place} maxLength={300} placeholder="Their office, or a video call" onChange={(e) => setPlace(e.target.value)} /></label>}
        {kind === "meeting" && <div className="kcr-prop"><span className="kcr-prop-l">Teammates</span><Team ids={team} onChange={setTeam} /></div>}
        {choice.startsWith("kind:") && !own && (loading ? <Skeleton rows={2} /> : <p className="kcr-quiet">This kind of activity has been removed. What was logged with it stays.</p>)}
        {own?.attributes.map((a) => <KindField key={a.id} attr={a} value={values[a.id]} onChange={(v) => { setValues((x) => ({ ...x, [a.id]: v })); setError(null); }} />)}
        {kind === "call" && (
          <div className="kcr-prop"><span className="kcr-prop-l" id="kcr-outcome">How it went</span>
            <span className="kcr-chips" role="group" aria-labelledby="kcr-outcome">{OUTCOMES.map((o) => <button key={o} type="button" aria-pressed={outcome === o} onClick={() => setOutcome(outcome === o ? null : o)}>{o}</button>)}</span></div>
        )}
        <label className="kcr-field"><span className="kcr-label">Notes</span><textarea className="kfield" rows={4} value={body} placeholder={kind === "other" ? "Anything worth remembering" : "What was said, what comes next"} onChange={(e) => setBody(e.target.value)} /></label>
        {kind === "call" && !edit && (
          <div className="kcr-field" data-over={over || undefined} onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); setOver(true); } }} onDragLeave={() => setOver(false)} onDrop={(e) => { if (e.dataTransfer.files.length) { e.preventDefault(); setOver(false); read(e.dataTransfer.files[0]); } }}>
            <div className="kcr-tab-head"><span className="kcr-label">Transcript</span><span className="kcr-grow" />{transcript === null ? <><Button size="sm" variant="ghost" onClick={() => setTranscript("")}>Paste</Button><Button size="sm" variant="ghost" icon="paperclip" onClick={() => file.current?.click()}>Upload</Button></> : <Button size="sm" variant="ghost" onClick={() => setTranscript(null)}>Remove</Button>}</div>
            {transcript !== null && <textarea className="kfield" rows={6} autoFocus={!transcript} aria-label="Transcript" value={transcript} placeholder="Paste it here" onChange={(e) => setTranscript(e.target.value)} />}
            {transcript === null && <p className="kcr-quiet">Paste it, or drop a .txt, .vtt or .srt file here.</p>}
            {transcript?.trim() && aiShown(crm) ? (crm.ai ? <label className="kcr-tick"><input type="checkbox" checked={summarise} onChange={(e) => setSummarise(e.target.checked)} />Write a summary and action points</label> : <p className="kcr-quiet">{aiOff(crm)}</p>) : null}
            <input ref={file} type="file" hidden accept={TRANSCRIPT_TYPES.join(",")} aria-label="Upload a transcript" onChange={(e) => { read(e.target.files?.[0]); e.target.value = ""; }} />
          </div>
        )}
        {error && <p className="kcr-err" role="alert"><Icon name="alert" size={14} sw={1.9} />{error}</p>}
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Sheet>
  );
}
export default LogCall;

/** Which teammates were there too. */
function Team({ ids, onChange }: { ids: Id[]; onChange(ids: Id[]): void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  return (
    <span className="kcr-links" role="group" aria-label="Teammates who were there">
      {ids.map((id) => <MemberChip key={id} id={id} size={16} onRemove={() => onChange(ids.filter((x) => x !== id))} />)}
      <button ref={ref} type="button" className="kcr-add" aria-haspopup="dialog" aria-expanded={open} aria-label="Add a teammate" disabled={ids.length >= MAX_TEAM} onClick={() => setOpen(true)}><Icon name="plus" size={12} sw={2} />{!ids.length && <span>Add teammates</span>}</button>
      <MemberPicker multi value={ids} onChange={(l) => onChange(l.slice(0, MAX_TEAM))} anchorRef={ref} open={open} onClose={() => setOpen(false)} />
    </span>
  );
}

/** One thing a custom kind asks. */
function KindField({ attr: a, value, onChange }: { attr: KindAttr; value: Value | null | undefined; onChange(v: Value | null): void }) {
  const id = `kcr-kv-${a.id}`;
  const label = <>{a.title}{a.required && <span className="kcr-req" aria-hidden="true"> *</span>}</>;
  if (a.type === "checkbox") return <label className="kcr-tick"><input id={id} type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked)} />{label}</label>;
  if (a.type === "date") return <div className="kcr-prop"><span className="kcr-prop-l">{label}</span><DateChip value={typeof value === "string" ? value : undefined} label={a.title} size="md" tone="plain" onChange={(d) => onChange(d ?? null)} /></div>;
  if (a.type === "select" && (a.options?.length ?? 0) <= 6) {
    return (
      <div className="kcr-prop"><span className="kcr-prop-l" id={`${id}-l`}>{label}</span>
        <span className="kcr-chips" role="group" aria-labelledby={`${id}-l`}>{(a.options ?? []).map((o, n) => <button key={o.id} id={n === 0 ? id : undefined} type="button" aria-pressed={value === o.id} onClick={() => onChange(value === o.id ? null : o.id)}>{o.title}</button>)}</span></div>
    );
  }
  return (
    <label className="kcr-prop"><span className="kcr-prop-l">{label}</span>
      {a.type === "select"
        ? <select id={id} className="kfield" value={typeof value === "string" ? value : ""} onChange={(e) => onChange(e.target.value || null)}><option value="">Choose</option>{(a.options ?? []).map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}</select>
        : <input id={id} className="kfield" required={a.required} type={a.type === "url" ? "url" : "text"} inputMode={a.type === "number" ? "decimal" : a.type === "url" ? "url" : undefined} value={value === null || value === undefined ? "" : String(value)} maxLength={2000} placeholder={a.type === "url" ? "https://" : undefined} onChange={(e) => onChange(e.target.value)} />}
    </label>
  );
}
