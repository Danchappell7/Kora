/* KANBO — Calendar: an event's notes, as they're allowed to look (lib/cal/html). Words to change them in are plain ones. */
import { Fragment, useMemo, useState, type ReactNode } from "react";
import { cleanNotes, hasFormat, hasPictures, notesText, type NoteNode } from "../../../lib/cal/html";
import { Icon } from "../../primitives";

function draw(ns: NoteNode[]): ReactNode {
  return ns.map((n, i) => {
    if (typeof n === "string") return <Fragment key={i}>{n}</Fragment>;
    const kids = draw(n.kids);
    switch (n.tag) {
      case "br": return <br key={i} />;
      case "a": return <a key={i} href={n.href} target="_blank" rel="noopener noreferrer">{kids}</a>;
      case "b": return <strong key={i}>{kids}</strong>;
      case "i": return <em key={i}>{kids}</em>;
      case "u": return <u key={i}>{kids}</u>;
      case "s": return <s key={i}>{kids}</s>;
      case "ul": return <ul key={i}>{kids}</ul>;
      case "ol": return <ol key={i}>{kids}</ol>;
      case "li": return <li key={i}>{kids}</li>;
      case "code": return <code key={i}>{kids}</code>;
      case "quote": return <blockquote key={i}>{kids}</blockquote>;
      default: return <div key={i}>{kids}</div>;
    }
  });
}
export function Notes({ html, max = 320 }: { html: string; max?: number }) {
  const tree = useMemo(() => cleanNotes(html), [html]), [all, setAll] = useState(false), long = useMemo(() => html.length > 700 || (html.match(/<br|<p|<li|\n/gi)?.length ?? 0) > 12, [html]);
  if (!tree.length) return null;
  return <div className="kcp-notes" data-cut={(long && !all) || undefined} style={long && !all ? { maxHeight: max } : undefined}>{draw(tree)}{long && <button type="button" className="kcp-link kcp-notesmore" onClick={() => setAll(!all)}>{all ? "Show less" : "Show all"}</button>}</div>;
}

/** they aren't here yet: nothing can be typed over them */
export const NotesComing = ({ lost, again }: { lost: boolean; again(): void }) => <p className="kcp-still" role="status">{lost ? <>Couldn't fetch the notes. <button type="button" className="kcp-link" onClick={again}>Try again</button></> : "Fetching the notes…"}</p>;

/** html: as they are; text: as they're being changed (null: not yet) */
export function NotesField({ html, text, onText, label = "Notes", begun = false }: { html: string; text: string; onText(t: string): void; label?: string; /** somebody is in the middle of them */ begun?: boolean }) {
  const [on, setOn] = useState(() => begun || text !== notesText(html)), [asked, setAsked] = useState(false), [at, setAt] = useState(false), rich = useMemo(() => hasFormat(html), [html]), empty = useMemo(() => !cleanNotes(html).length, [html]);
  // (a box somebody has been in stays one, also when notes come into it from elsewhere, or these are saved)
  if (!on && !at && !empty) return <div className="kcp-noted"><Notes html={html} /><button type="button" className="kcp-link" onClick={() => { setOn(true); setAsked(true); }}><Icon name="pen" size={12} sw={2} />Change the notes</button></div>;
  return (
    <>
      <textarea className="kfield kcp-bare" aria-label={label} placeholder="Add notes" autoFocus={asked} value={text} rows={Math.min(12, Math.max(on ? 3 : 1, text.split("\n").length))} onFocus={() => setAt(true)} onChange={(e) => onText(e.target.value)} />
      {(on || at) && rich && <p className="kcp-hint">If you change these, the words and links stay and {hasPictures(html) ? "the pictures and the formatting go" : "the formatting goes"}.</p>}
    </>
  );
}
