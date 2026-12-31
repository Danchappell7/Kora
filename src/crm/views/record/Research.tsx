/* ============================================================
   KANBO CRM: research on the web about one record. Off until an admin
   turns it on. The answer comes with its sources, and any details it
   suggests wait for a tick: nothing is saved by itself.
   ============================================================ */
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { Attribute, CrmRecord, Id, ResearchReply, Value, Values } from "../../../../supabase/functions/_shared/crm/types";
import { isEmpty } from "../../../../supabase/functions/_shared/crm/values";
import { AiFlag, AiMark, Button, EmptyState, Icon, Sheet, Toggle } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import { markdownToBlocks } from "../../../lib/docs";
import { aiOff } from "../../data/backend";
import { useCrm, useRecord } from "../../data/store";
import { Skeleton } from "../../kit";
import { go } from "../../router";
import { Markdown } from "../ask/markdown";
import { poke, sayError } from "./around";
import { ShownValue } from "./bits";
import { clip, plural } from "./dates";

/** Details the web might know. Not who to ring or write to, not links between records, and nothing worked out. */
const CAN_LOOK: Attribute["type"][] = ["text", "number", "currency", "select", "date", "url", "location"];
export const missingDetails = (attrs: Attribute[], r: CrmRecord): Attribute[] =>
  attrs.filter((a) => !a.archived && CAN_LOOK.includes(a.type) && !a.config.ai && a.slug !== "name" && isEmpty(r.values[a.id])).slice(0, 20);
const isWeb = (u: string) => /^https?:\/\//i.test(u);
const siteOf = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return u; } };

export function Research({ record: given, canWrite, onClose }: { record: CrmRecord; canWrite: boolean; onClose(): void }): JSX.Element {
  const crm = useCrm();
  const toast = useToast();
  const record = useRecord(given.id).record ?? given;
  const name = record.name || "this record";
  const attrs = crm.attrsOf({ objectId: record.objectId });
  const missing = useMemo(() => (canWrite ? missingDetails(attrs, record) : []), [attrs, record, canWrite]);
  const [question, setQuestion] = useState("");
  const [fill, setFill] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reply, setReply] = useState<(ResearchReply & { asked: string }) | null>(null);
  const [ticks, setTicks] = useState<Set<Id>>(new Set());
  const [noted, setNoted] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null), answer = useRef<HTMLDivElement>(null);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const id = useId();
  const off = !crm.ai || !crm.settings.aiWeb;

  const look = async () => {
    if (busy) return;
    setBusy(true); setError(null);
    const asked = question.trim();
    try {
      const r = await crm.backend.research({ recordId: record.id, ...(asked ? { question: asked } : {}), ...(fill && missing.length ? { attributeIds: missing.map((a) => a.id) } : {}) });
      if (!live.current) return;
      setReply({ ...r, asked }); setNoted(false);
      setTicks(new Set(Object.keys(r.values).filter((k) => isEmpty(record.values[k]))));     // what's filled in already waits to be chosen
      requestAnimationFrame(() => answer.current?.focus());
    } catch (e) { if (live.current) setError(sayError(e) === "That didn't save. Try again." ? "The search didn't finish. Try again in a moment." : sayError(e)); } finally { if (live.current) setBusy(false); }
  };
  // (no source, no answer: there's nothing to keep either)
  const found = (reply?.sources ?? []).filter((s) => isWeb(s.url));
  const offered = reply && found.length && canWrite ? attrs.filter((a) => !a.archived && !["formula", "interaction", "strength"].includes(a.type) && !isEmpty(reply.values[a.id])) : [];
  const chosen = offered.filter((a) => ticks.has(a.id));
  const save = async () => {
    if (!reply || !chosen.length) return;
    const values: Values = Object.fromEntries(chosen.map((a) => [a.id, reply.values[a.id] as Value]));
    setBusy(true);
    try {
      await crm.act.saveRecords(record.objectId, [{ id: record.id, values }], { undo: true, source: "ai" });
      if (live.current) setReply((r) => (r ? { ...r, values: Object.fromEntries(Object.entries(r.values).filter(([k]) => !(k in values))) } : r));
      toast.success(`${plural(chosen.length, "detail")} saved to ${clip(name)}`);
    } catch { /* the store has said why; the ticks are still here */ } finally { if (live.current) setBusy(false); }
  };
  const note = async () => {
    if (!reply) return;
    setBusy(true);
    const md = `${reply.text.trim()}\n\n### Sources\n${found.map((s) => `- [${s.title.replace(/[[\]]/g, "") || siteOf(s.url)}](${s.url})`).join("\n")}`;
    try {
      const title = reply.asked ? reply.asked.slice(0, 120) : `Research on ${name}`;
      await crm.backend.saveNote({ recordId: record.id, title, body: markdownToBlocks(md), text: `${reply.text}\n${found.map((s) => s.url).join("\n")}` });
      poke("notes", [record.id]);
      if (live.current) setNoted(true);
      toast.success("Saved as a note");
    } catch (e) { toast.error(sayError(e)); } finally { if (live.current) setBusy(false); }
  };

  const turnOn = async () => {
    setBusy(true);
    try { await crm.act.model((b) => b.saveSettings({ aiWeb: true })); requestAnimationFrame(() => field.current?.focus()); } catch { /* the store has said why */ } finally { if (live.current) setBusy(false); }
  };

  if (off) return (
    <Sheet open onClose={onClose} label="Research on the web" title="Research on the web" width={520}>
      {!crm.ai ? <EmptyState size="sm" title="Not switched on yet" body={aiOff(crm)!} />
        : <EmptyState size="sm" art="search" title="Web research is off" body={crm.isAdmin ? `Turn it on and anyone here can ask about a person or company and see where the answer came from. Only their name and website go out, with the question. Up to ${crm.settings.aiWebDaily ?? 50} a day for the team, from your AI allowance.` : "An admin can turn it on in Settings."}
          action={crm.isAdmin ? <span className="kcr-btns"><Button variant="primary" loading={busy} onClick={() => void turnOn()}>Turn it on</Button><Button onClick={() => { onClose(); go({ page: "settings", section: "data" }); }}>Open Settings</Button></span> : <Button onClick={onClose}>Close</Button>} />}
    </Sheet>
  );
  return (
    <Sheet open onClose={onClose} label={`Research ${name} on the web`} title={`Research ${clip(name, 60)}`} width={600} initialFocus={field}
      footer={reply && !busy ? (
        <>{reply.left >= 0 && <span className="kcr-quiet">{reply.left === 0 ? "That was today's last look-up" : `${reply.left.toLocaleString("en-GB")} left today for the team`}</span>}<span className="kcr-grow" />
          {canWrite && found.length > 0 && <Button icon={noted ? "check" : "notes"} disabled={noted} onClick={() => void note()}>{noted ? "Saved as a note" : "Save as a note"}</Button>}
          {offered.length > 0 ? <Button variant="primary" disabled={!chosen.length} onClick={() => void save()}>{chosen.length ? `Save ${plural(chosen.length, "detail")}` : "Save details"}</Button> : <Button onClick={onClose}>Done</Button>}</>
      ) : undefined}>
      <div className="kcr-form">
        <form className="kcr-research" onSubmit={(e) => { e.preventDefault(); void look(); }}>
          <div className="kcr-field">
            <label className="kcr-label" htmlFor={`${id}q`}>What do you want to know?</label>
            <textarea ref={field} id={`${id}q`} className="kfield" rows={2} maxLength={500} value={question} placeholder="Leave it empty for who they are and what's new" onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void look(); } }} />
          </div>
          {missing.length > 0 && <Toggle checked={fill} onChange={setFill} label="Look for missing details too" description={`${missing.slice(0, 3).map((a) => a.title).join(", ")}${missing.length > 3 ? ` and ${missing.length - 3} more` : ""}. You choose what to keep.`} />}
          <div className="kcr-research-go"><p className="kcr-quiet">Only the name and website go out, with your question{fill && missing.length > 0 ? " and what the missing details are called" : ""}. Nothing else you hold is sent.</p><Button type="submit" variant={reply ? "secondary" : "primary"} icon="search" loading={busy && !chosen.length}>{reply ? "Look again" : "Look it up"}</Button></div>
        </form>
        {error && <p className="kcr-alert" role="alert"><Icon name="alert" size={14} sw={1.9} /><span>{error}</span></p>}
        {busy && !reply && <div className="kcr-research-out"><h3 className="kcr-h"><AiMark size={14} thinking /> Reading the web</h3><Skeleton rows={4} kind="text" label="Reading the web. This can take a minute" /></div>}
        {reply && (
          <div ref={answer} tabIndex={-1} className="kcr-research-out" aria-label="What was found">
            {!found.length ? <p className="kcr-quiet">Nothing was found that says where it came from, so there's nothing to show. Try a different question.</p> : (
              <>
                <div className="kcr-sum-h"><h3 className="kcr-h"><AiMark size={14} /> {reply.asked || "What's known"}</h3><span className="kcr-grow" /><AiFlag text={`${reply.asked || record.name}\n\n${reply.text}`} /></div>
                <div className="kcr-research-text"><Markdown text={reply.text} /></div>
                <section aria-label="Sources"><h4 className="kcr-label">Sources</h4>
                  <ol className="kcr-sources">{found.map((s, i) => <li key={`${s.url}${i}`}><a href={s.url} target="_blank" rel="noopener noreferrer nofollow">{s.title || siteOf(s.url)}</a><span className="kcr-when">{siteOf(s.url)}</span></li>)}</ol></section>
                {offered.length > 0 && (
                  <fieldset className="kcr-found"><legend className="kcr-label">Details it suggests</legend>
                    {offered.map((a) => {
                      const now = record.values[a.id];
                      return (
                        <label key={a.id} className="kcr-found-row"><input type="checkbox" checked={ticks.has(a.id)} onChange={(e) => setTicks((t) => { const n = new Set(t); if (e.target.checked) n.add(a.id); else n.delete(a.id); return n; })} aria-label={`${a.title}: keep this`} />
                          <span className="kcr-found-l">{a.title}</span><span className="kcr-inert kcr-found-v"><ShownValue attr={a} value={reply.values[a.id]} record={record} compact={false} />{!isEmpty(now) && <span className="kcr-found-now"><span>instead of</span><ShownValue attr={a} value={now} record={record} /></span>}</span></label>
                      );
                    })}
                  </fieldset>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </Sheet>
  );
}
export default Research;
