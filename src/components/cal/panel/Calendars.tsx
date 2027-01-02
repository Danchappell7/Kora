/* KANBO — Calendar: your accounts and their calendars: which are shown, in what colour, and where new events go. */
import { useRef, useState } from "react";
import { warningText } from "../../../lib/calendars";
import type { Cal, CalAccount } from "../../../lib/cal/types";
import { Button, Icon, IconButton } from "../../primitives";
import { Popover } from "../../primitives/Popover";
import { useToast } from "../../Toast";
import type { PanelProps } from "../parts";
import { Fold, Item } from "./bits";

/** the names and colours Google has for events and calendars (Outlook gets the nearest it has) */
export const COLOURS: [string, string][] = [["Red", "#d50000"], ["Pink", "#e67c73"], ["Orange", "#f4511e"], ["Yellow", "#f6bf26"], ["Light green", "#33b679"], ["Green", "#0b8043"], ["Light blue", "#039be5"], ["Blue", "#3f51b5"], ["Lavender", "#7986cb"], ["Purple", "#8e24aa"], ["Grey", "#616161"]];
export function Swatches({ value, onPick, none }: { value: string | null; onPick(c: string | null): void; none: string }) {
  return (
    <div className="kcp-swatches" role="group" aria-label="Colour">
      {COLOURS.map(([name, c]) => <button key={c} type="button" role="menuitemradio" aria-checked={value?.toLowerCase() === c} aria-label={name} data-tip={name} className="kcp-swatch" style={{ "--c": c } as React.CSSProperties} onClick={() => onPick(c)}>{value?.toLowerCase() === c && <Icon name="check" size={12} sw={2.5} />}</button>)}
      <button type="button" role="menuitemradio" aria-checked={!value} className="kcp-swatchnone" onClick={() => onPick(null)}>{none}</button>
    </div>
  );
}

function Row({ c, p }: { c: Cal; p: PanelProps }) {
  const { prefs, onPrefs, hidden, onHide } = p, off = hidden.has(c.key), [menu, setMenu] = useState(false), ref = useRef<HTMLButtonElement>(null);
  const all = p.data.accounts.flatMap((a) => a.calendars), others = all.filter((x) => x.key !== c.key);
  const only = !off && others.every((x) => hidden.has(x.key));
  return (
    <li className="kcp-cal" data-off={off || undefined}>
      <button type="button" className="kcp-calname" aria-pressed={!off} aria-label={`${c.name}, ${off ? "hidden" : "shown"}`} onClick={() => onHide(c.key)}>
        <span className="kcp-dot" style={{ "--c": c.color } as React.CSSProperties} aria-hidden="true" /><span className="kcp-itemtext" dir="auto">{c.name}</span>{off && <Icon name="eyeOff" size={14} sw={1.75} />}
      </button>
      {prefs.defaultCal === c.key && c.canWrite && <span className="kcp-caltag">New events</span>}
      <IconButton ref={ref} icon="more" size="sm" className="kcp-calmore" label={`More about ${c.name}`} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(true)} />
      <Popover open={menu} anchorRef={ref} onClose={() => setMenu(false)} label={c.name} align="end" minWidth={232}>
        <Item icon={off ? "eye" : "eyeOff"} onClick={() => { onHide(c.key); setMenu(false); }}>{off ? "Show" : "Hide"}</Item>
        {others.length > 0 && <Item icon="target" onClick={() => { for (const x of all) if (only ? hidden.has(x.key) : hidden.has(x.key) !== (x.key !== c.key)) onHide(x.key); setMenu(false); }}>{only ? "Show all of them" : "Show only this one"}</Item>}
        {c.canWrite && <Item on={prefs.defaultCal === c.key} onClick={() => { onPrefs({ defaultCal: c.key }); setMenu(false); }}>New events go here</Item>}
        <div className="kmenu-sep" /><div className="kmenu-label">Colour in Kanbo, on this device</div>
        <Swatches value={prefs.colors[c.key] ?? null} none="Its own" onPick={(v) => { const { [c.key]: _, ...rest } = prefs.colors; onPrefs({ colors: v ? { ...rest, [c.key]: v } : rest }); setMenu(false); }} />
      </Popover>
    </li>
  );
}

function Account({ a, p }: { a: CalAccount; p: PanelProps }) {
  const toast = useToast(), [going, setGoing] = useState(false), name = a.provider === "microsoft" ? "Outlook" : "Google";
  const allow = async () => { setGoing(true); try { await p.data.allowWriting(a.id); } catch (e) { toast.error(e instanceof Error && e.message ? e.message : `Couldn't open ${name}. Please try again.`); } finally { setGoing(false); } };
  return (
    <Fold name={`account:${a.id}`} title={<span title={a.email}>{a.email || `${name} calendar`}</span>} folded={p.prefs.folded} onFold={(folded) => p.onPrefs({ folded })}>
      {a.warning && <div className="kcp-warn"><p>{warningText({ reason: a.warning } as Parameters<typeof warningText>[0])}</p>{a.warning === "reconnect" && <Button size="sm" onClick={p.onOpenSettings}>Open Settings</Button>}</div>}
      <ul>{a.calendars.map((c) => <Row key={c.key} c={c} p={p} />)}</ul>
      {!a.calendars.length && <p className="kcp-hint">None of its calendars are shown. <button type="button" className="kcp-link" onClick={p.onOpenSettings}>Choose some</button></p>}
      {a.mayAsk && !a.warning && <div className="kcp-may"><p>Kanbo can only read this one.</p><Button size="sm" loading={going} onClick={() => { void allow(); }}>Let Kanbo change this calendar</Button></div>}
    </Fold>
  );
}

export function Calendars(p: PanelProps) {
  if (!p.data.accounts.length) return (
    <div className="kcp-card">
      <h3>See your meetings here</h3><p>Connect a Google or Outlook calendar. Only you see what's in it.</p>
      <Button size="sm" variant="primary" onClick={p.onOpenSettings}>Connect a calendar</Button>
    </div>
  );
  return <>{p.data.accounts.map((a) => <Account key={a.id} a={a} p={p} />)}<button type="button" className="kcp-quiet" onClick={p.onOpenSettings}><Icon name="settings" size={14} sw={1.75} />Accounts and calendars</button></>;
}
