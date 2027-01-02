/* KANBO — Calendar: one task: what it is, when, how long and whose, and the way to all of it. */
import { useEffect, useRef, useState } from "react";
import { getProject } from "../../../data/data";
import { dayAt, minuteAt } from "../../../lib/cal/days";
import { taskSpot } from "../../../lib/cal/edit";
import type { TaskBlock } from "../../../lib/cal/types";
import { lengthWords, whenWords } from "../../../lib/cal/words";
import { Button, Check, DateChip, IconButton, PersonFace, projectIdentity } from "../../primitives";
import { durOf } from "../../views/planCanvas";
import type { DetailProps } from "../parts";
import { Item, Pick, TimeField } from "./bits";
import { Row } from "./EventForm";
import { Frame, fromLeft } from "./Frame";
import { Title } from "./Title";

const LENGTHS = [15, 30, 45, 60, 90, 120, 180, 240];
export function LengthPick({ value, onChange }: { value: number; onChange(m: number): void }) {
  return <Pick label="Takes" quiet text={lengthWords(value)} width={144}>{(close) => [...new Set([...LENGTHS, value])].sort((a, b) => a - b).map((m) => <Item key={m} on={m === value} onClick={() => { onChange(m); close(); }}>{lengthWords(m)}</Item>)}</Pick>;
}
export function TaskDetails({ b, ...p }: DetailProps & { b: TaskBlock }) {
  const { task: t } = b, can = !p.readOnly && !b.fixed, /* (its own time, where the days go by its clock) */ at = (p.zones && p.zones.home !== p.zone ? null : taskSpot(t, p.today)) ?? { day: dayAt(b.start, p.zone), minute: b.allDay ? null : minuteAt(b.start, p.zone) }, proj = getProject(t.projectId), who = p.people.find((x) => x.id === t.assigneeId);
  // (kept when somebody goes on to something else, as any field of a task is)
  const [title, setTitle] = useState(t.title), typed = useRef(title); typed.current = title;
  useEffect(() => setTitle(t.title), [t.title]);
  const keep = () => { const v = typed.current.trim(); if (v && v !== t.title) p.onPatchTask(t.id, { title: v }); else setTitle(t.title); }, keepRef = useRef(keep); keepRef.current = keep;
  useEffect(() => () => { if (typed.current.trim() && typed.current !== t.title) keepRef.current(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const put = (day: string | null, minute: number | null) => p.onPlace?.([t.id], day, minute);
  return (
    <Frame place={p.fit?.detail ?? "beside"} about={b.id} label={t.title} onClose={p.onClose} left={fromLeft(at.day, p.days, p.prefs.view)}>
      <div className="kcp-head"><span>Task</span><Button size="sm" variant="ghost" iconRight="arrowRight" onClick={() => p.onOpenTask(t.id)}>Open task</Button><IconButton icon="x" size="sm" label="Close" onClick={p.onClose} /></div>
      <div className="kcp-tasktitle"><Check done={b.done} size={18} name={t.title} celebrateKey={t.id} onToggle={can ? () => p.onToggleTask(t.id) : undefined} />
        <div onBlur={keep}>{can ? <Title value={title} onChange={setTitle} onEnter={keep} /> : <h3 className="kcp-title" dir="auto">{t.title}</h3>}</div></div>
      <div className="kcp-fields">
        <Row icon="clock" label="When" top>{can && !b.done ? <>
          <div className="kcp-when"><DateChip label="Day" value={at.day} tone="plain" onChange={(d) => put(d || null, d ? at.minute : null)} />
            {at.minute != null && <><TimeField label="Time" value={at.minute} twelve={p.prefs.twelve} narrow={p.narrow} onChange={(m) => put(at.day, m)} /><LengthPick value={durOf(t)} onChange={(dur) => p.onPatchTask(t.id, { dur })} /></>}</div>
          <div className="kcp-when">{at.minute == null ? <button type="button" className="kcp-link" onClick={() => put(at.day, 540)}>Give it a time</button> : <button type="button" className="kcp-link" onClick={() => put(at.day, null)}>Any time that day</button>}</div>
        </> : <p className="kcp-still">{whenWords(b, p.zone, { today: p.today, twelve: p.prefs.twelve })}</p>}</Row>
        <Row icon="folder" label="Project"><Pick label="Project" disabled={!can} width={232} text={<>{proj && <span className="kcp-dot" style={{ "--c": projectIdentity(proj).fill } as React.CSSProperties} aria-hidden="true" />}{proj?.name ?? "No project"}</>}>
          {(close) => p.projects.map((x) => <Item key={x.id} on={x.id === t.projectId} onClick={() => { p.onPatchTask(t.id, { projectId: x.id }); close(); }}><span className="kcp-dot" style={{ "--c": projectIdentity(x).fill } as React.CSSProperties} aria-hidden="true" />{x.name}</Item>)}</Pick></Row>
        <Row icon="user" label="Person"><Pick label="Person" disabled={!can} width={220} text={<><PersonFace id={t.assigneeId} name={who?.name} size={18} />{who?.name ?? "Nobody yet"}</>}>
          {(close) => p.people.map((x) => <Item key={x.id} on={x.id === t.assigneeId} onClick={() => { p.onPatchTask(t.id, { assigneeId: x.id }); close(); }}><PersonFace id={x.id} name={x.name} size={18} />{x.name}</Item>)}</Pick></Row>
        {t.description && <Row icon="notes" label="Notes" top><p className="kcp-still kcp-clip">{t.description.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()}</p></Row>}
      </div>
    </Frame>
  );
}
