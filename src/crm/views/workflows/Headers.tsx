/* ============================================================
   KANBO CRM — a web request's headers. A value typed here is often a key,
   so once it's saved nobody sees it again: only that there is one. One
   made from an earlier step, and the everyday ones, stay readable.
   ============================================================ */
import { useEffect, useRef, useState } from "react";
import { Icon, IconButton } from "../../../components/primitives";
import { Text } from "./Fields";
import { hides } from "./graph";

export interface Header { key: string; value: string; secret?: boolean }
export function Headers({ value, onChange }: { value: Header[]; onChange(v: Header[]): void }) {
  const [changing, setChanging] = useState<number | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const set = (i: number, r: Header) => onChange(value.map((x, n) => (n === i ? r : x)));
  return (
    <div className="kcw-rows" ref={box}>
      {value.map((r, i) => {
        const name = r.key || `name ${i + 1}`;
        return (
          <div key={i} className="kcw-attr">
            <div className="kcw-val">
              <input className="kcw-in" aria-label={`Name ${i + 1}`} placeholder="Name, like Authorization" value={r.key} readOnly={!!r.secret} title={r.secret ? "To rename it, take it out and add it again." : undefined} onChange={(e) => set(i, { ...r, key: e.target.value })} spellCheck={false} />
              <IconButton icon="x" label={`Remove ${r.key || "this one"}`} onClick={() => { setChanging(null); onChange(value.filter((_, n) => n !== i)); }} />
            </div>
            {r.secret && changing !== i
              ? <div className="kcw-secret"><span className="kcw-secret-dots" aria-hidden="true">••••••••</span><span className="sr-only">Its value is saved and hidden.</span><button type="button" className="kbtn" data-variant="secondary" data-size="sm" aria-label={`Change the value of ${name}`} onClick={() => { setChanging(i); window.setTimeout(() => box.current?.children[i]?.querySelector<HTMLElement>("[contenteditable]")?.focus(), 30); }}><span className="kbtn-label">Change</span></button><button type="button" className="kbtn" data-variant="ghost" data-size="sm" aria-label={`Clear the value of ${name}`} onClick={() => set(i, { key: r.key, value: "" })}><span className="kbtn-label">Clear</span></button></div>
              : <Value value={r.value} label={`Value for ${name}`} hold={hides(r.key)} placeholder={r.secret ? "Type the new value" : "Value"} onDone={() => setChanging(null)} onChange={(x) => { if (r.secret && !x.trim()) return; set(i, { key: r.key, value: x }); setChanging(null); }} />}
          </div>
        );
      })}
      <div><button type="button" className="kbtn" data-variant="secondary" data-size="sm" onClick={() => onChange([...value, { key: "", value: "" }])}><Icon name="plus" size={14} sw={1.75} /><span className="kbtn-label">Add one</span></button></div>
    </div>
  );
}

/** A value that will be hidden is only handed over when it's finished: half a key would be saved, and hidden, mid-word. */
function Value({ value, label, placeholder, hold, onChange, onDone }: { value: string; label: string; placeholder: string; hold: boolean; onChange(v: string): void; onDone(): void }) {
  const [text, setText] = useState(value);
  useEffect(() => { setText(value); }, [value]);
  const last = useRef({ text, value, hold, onChange }); last.current = { text, value, hold, onChange };
  const give = () => { const l = last.current; if (l.text !== l.value) l.onChange(l.text); };
  useEffect(() => () => give(), []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div onBlur={(e) => { const to = e.relatedTarget as HTMLElement | null; if (e.currentTarget.contains(to) || to?.closest("[role=dialog]")) return; give(); onDone(); }}>
      <Text value={text} label={label} placeholder={placeholder} onChange={(x) => { setText(x); if (!hold || x.includes("{{")) onChange(x); }} />
    </div>
  );
}
