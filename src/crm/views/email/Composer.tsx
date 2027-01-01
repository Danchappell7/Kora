/* ============================================================
   KANBO CRM — writing an email. Windows docked at the foot of the page,
   several at once, each kept on this device until it's sent.

   One email to a few people, or one each to up to 50 (their own copy,
   {{tokens}} filled for them, a review before anything goes).
   ⌘↵ sends · Esc tucks the window away · nothing typed is ever lost.
   ============================================================ */
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { AiFlag } from "../../../components/primitives";
import { Button, Icon, IconButton, Pill, Popover } from "./ui";
import { useToast } from "../../../components/Toast";
import { useMediaQuery } from "../../../hooks/useMediaQuery";
import { PHONE } from "../../../lib/breakpoints";
import { useBackCloses } from "../../../lib/backCloses";
import type { CrmMailbox, CrmRecord, Id, MailFile } from "../../../../supabase/functions/_shared/crm/types";
import { SEND_LIMITS } from "../../../../supabase/functions/_shared/crm/sequence";
import type { MenuItem } from "../../contracts";
import { aiShown } from "../../data/backend";
import { useCrm, useRecordNames, useSide } from "../../data/store";
import { Menu, RecordAvatar, TokenField } from "../../kit";
import { CrmLink } from "../../router";
import { useOverlays } from "../../shell/overlays";
import type { ThreadMessage } from "../../data/backend";
import { FileList, useDropFiles, useUploads } from "./AttachFiles";
import { dock, draftHasContent, dropDraft, getDraft, saveDraft, staleFiles, useDock, type ComposeQuery, type DockWindow, type Draft } from "./drafts";
import { filesLimit, totalSize } from "./files";
import { emailsOf, errorText, isEmail, MASS_MAX, paceLine, plural, sendPresets, whenLabel, type Recipient } from "./lib";
import { ConnectMailbox } from "./connect";
import { EmailPreview, signatureFor, Fallbacks, MailboxPicker, Notice, PersonStepper, RecipientField, sendingMailboxes, SetupNotice, useTargets } from "./parts";
import { quoteOf, useThread } from "./quote";
import { addWords, fillHtml, htmlToText, isFormatted, paragraphs, RichView, withWords, wordsHtml } from "./rich";
import { sendEach, sendOne } from "./send";
import { listTokens, missingTokens, peopleObjectId, plainTokens, renderTokens, tokenLabel, useTokenScope, withFallback, writingTokens } from "./tokens";
import { focusWords, WordsField } from "./WordsField";

export interface ComposerProps extends ComposeQuery { onClose(): void }

/** Mount one per compose() call, or keep one and change its props: either way every email gets its own window. */
export function Composer({ onClose, ...query }: ComposerProps): JSX.Element | null {
  const crm = useCrm();
  const host = useRef({}).current;
  const close = useRef(onClose); close.current = onClose;
  const { leader } = useDock();
  const scope = `${crm.workspaceId}:${crm.me.id}`;
  const boxes = sendingMailboxes(crm);
  const key = JSON.stringify(query);
  useEffect(() => { dock.mount(host, { close: () => close.current() }); return () => dock.unmount(host); }, [host]);
  useEffect(() => {
    let last: string | null = null;
    try { last = localStorage.getItem(LAST_BOX); } catch { /* private mode */ }
    dock.open(host, JSON.parse(key) as ComposeQuery, { scope, mailboxId: boxes.find((m) => m.id === last)?.id ?? boxes[0]?.id ?? null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [host, key, scope]);
  return leader === host ? <Dock /> : null;
}
export default Composer;
const LAST_BOX = "kanbo-crm-mailbox";
const NO_FILES: ThreadMessage["attachments"] = [];
const WINDOW_W = 572;

function Dock() {
  const { windows } = useDock();
  const phone = useMediaQuery(PHONE);
  const open = windows.filter((w) => !w.min);
  // only as many open at once as fit side by side; the oldest tuck themselves away
  const count = open.length, newest = windows[windows.length - 1]?.id;
  useEffect(() => {
    const room = phone ? 1 : Math.max(1, Math.floor((window.innerWidth - 24) / WINDOW_W));
    if (count > room) { const extra = open.find((w) => w.id !== newest); if (extra) dock.patch(extra.id, { min: true }); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [count, newest, phone]);
  if (!windows.length || typeof document === "undefined") return null;
  return createPortal(
    <div className="kce-dock" data-big={windows.some((w) => w.big && !w.min) || undefined} data-focus-trap-ignore="">
      {windows.map((w) => <ComposeWindow key={w.id} win={w} />)}
    </div>, document.body);
}

const AI_CHIPS = ["Follow up on our last conversation", "Introduce us and suggest a call", "Say thank you and agree next steps"];
const AI_EDIT_CHIPS = ["Make it shorter", "Make it warmer", "Make the ask clearer"];

function ComposeWindow({ win }: { win: DockWindow }) {
  const crm = useCrm();
  const overlays = useOverlays();
  const toast = useToast();
  const [draft, setDraft] = useState<Draft>(win.draft);
  const [error, setError] = useState<string | null>(() => win.error ?? dock.takeError(win.id) ?? null);
  const [step, setStep] = useState<"write" | "review">("write");
  const [copies, setCopies] = useState({ cc: draft.cc.length > 0, bcc: draft.bcc.length > 0 });
  const [ask, setAsk] = useState<{ text: string; action: string; run(): void } | null>(null);
  const [preview, setPreview] = useState(false);
  const [person, setPerson] = useState(0);
  const [ai, setAi] = useState(false);
  const root = useRef<HTMLElement>(null);
  const live = useRef(draft); live.current = draft;
  const finished = useRef(false);

  const refuse = (text: string) => { checking.current = true; setError(text); };
  const checking = useRef(false); // the error is about something here that can be put right, so putting it right clears it
  const set = useCallback((p: Partial<Draft>) => { setAsk(null); if (checking.current) { checking.current = false; setError(null); } setDraft((d) => ({ ...d, ...p })); }, []);
  // kept on this device a moment after typing stops, and when the window goes
  const touched = useRef(false);
  useEffect(() => {
    dock.keep(win.id, draft);
    if (!touched.current) { touched.current = true; return; }
    const t = window.setTimeout(() => { if (!finished.current && draftHasContent(draft)) saveDraft(draft); }, 350);
    return () => window.clearTimeout(t);
  }, [draft, win.id]);
  useEffect(() => {
    const save = () => { if (!finished.current && draftHasContent(live.current)) saveDraft(live.current); };
    window.addEventListener("pagehide", save);
    return () => { window.removeEventListener("pagehide", save); save(); };
  }, []);
  useEffect(() => { if (win.error) setError(win.error); }, [win.error, win.nudge]);

  const each = draft.mode === "each";
  /* ---------- the earlier email, and the files ---------- */
  const thread = useThread(draft.quote ? draft.quote.interactionId : null);
  const earlier: ThreadMessage | null = (draft.quote && thread.data && "messages" in thread.data && (draft.quote.messageId ? thread.data.messages.find((m) => m.id === draft.quote!.messageId) : thread.data.messages[thread.data.messages.length - 1])) || null;
  const quoteGone = !!draft.quote && !earlier && (thread.state === "error" || (thread.state === "ready" && !!thread.data));
  const quoted = useMemo(() => (earlier && draft.quote ? quoteOf(earlier, draft.quote.kind) : null), [earlier, draft.quote]);
  const uploads = useUploads({ draft, live, each, change: setDraft });
  const attach = (files: File[]) => { setAsk(null); const why = uploads.add(files); if (why) refuse(why); else if (checking.current) { checking.current = false; setError(null); } };
  const drop = useDropFiles(attach, !win.min && step === "write" && crm.functions);
  const picker = useRef<HTMLInputElement>(null);
  const theirFiles = draft.quote?.kind === "forward" ? earlier?.attachments ?? NO_FILES : NO_FILES;
  const take = (a: ThreadMessage["attachments"][number], on: boolean) => {
    const was = live.current.forwarded?.[a.id];
    if (!on) { uploads.stop(`from-${a.id}`); setDraft((d) => ({ ...d, forwarded: { ...d.forwarded, [a.id]: "off" }, attachments: (d.attachments ?? []).filter((f) => f.id !== was) })); return; }
    const why = uploads.copy(draft.quote!, a);
    if (why) { refuse(why); return; }
    setDraft((d) => ({ ...d, forwarded: { ...d.forwarded, [a.id]: "wait" } }));
  };
  // a forwarded email brings its files along, as many as fit
  const { copy } = uploads;
  const brought = useRef(false);
  useEffect(() => {
    if (brought.current || !draft.quote || !theirFiles.length) return;
    brought.current = true;
    const next: Record<string, string> = { ...draft.forwarded };
    for (const a of theirFiles) if (next[a.id] === undefined || next[a.id] === "wait") next[a.id] = copy(draft.quote, a) ? "off" : "wait";
    setDraft((d) => ({ ...d, forwarded: { ...next, ...Object.fromEntries(Object.entries(d.forwarded ?? {}).filter(([, v]) => v !== "wait" && v !== "off")) } }));
  }, [theirFiles, draft.quote, draft.forwarded, copy]);
  // files wait on the server for a week, no longer
  const [cleared, setCleared] = useState<string[]>([]);
  useEffect(() => { const gone = staleFiles(live.current); if (gone.length) { setCleared(gone); setDraft((d) => ({ ...d, attachments: [], filesAt: undefined })); } }, []);

  /* ---------- who it's for ---------- */
  const { targets, state: targetState } = useTargets(draft.recordIds);
  const reachable = targets.filter((t) => t.email);
  const noEmail = targets.filter((t) => !t.email);
  const chosen = useMemo(() => {
    const seen = new Set<string>();
    return reachable.filter((t) => !draft.leftOut.includes(t.record.id) && !seen.has(t.email!) && !!seen.add(t.email!));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targets, draft.leftOut]);
  // opened on a person: their address goes in. On a company or deal with several people: a choice.
  const filled = useRef(draft.to.length > 0 || win.resumed || !!draft.threadId);
  useEffect(() => {
    if (each || filled.current || targetState !== "ready") return;
    filled.current = true;
    if (reachable.length === 1 || (reachable.length > 1 && draft.recordIds.length > 1)) set({ to: reachable.map((t) => ({ email: t.email!, name: t.record.name, recordId: t.record.id })) });
  }, [each, targetState, reachable, draft.recordIds.length, set]);
  const offers = each ? [] : reachable.filter((t) => !draft.to.some((r) => r.email === t.email));

  // an address on its own (a reply, a pasted list): whoever it is in the CRM or on the team, by name
  const asked = useRef(new Set<string>());
  useEffect(() => {
    if (each) return;
    const bare = [...draft.to, ...draft.cc].filter((r) => !r.recordId && isEmail(r.email) && !asked.current.has(r.email)).slice(0, 12);
    if (!bare.length) return;
    bare.forEach((r) => asked.current.add(r.email));
    const objectIds = crm.objects.filter((o) => o.enabled && crm.attrsOf({ objectId: o.id }).some((a) => a.type === "email")).map((o) => o.id);
    void Promise.all(bare.map(async ({ email }): Promise<Recipient | null> => {
      const mate = crm.members.find((m) => m.email.toLowerCase() === email);
      if (mate) return { email, name: mate.name, recordId: null };
      const found = objectIds.length ? await crm.backend.search(email, { objectIds, limit: 5 }).catch(() => []) : [];
      const hit = found.find((r) => emailsOf(crm, r).some((x) => x.toLowerCase() === email));
      return hit ? { email, name: hit.name, recordId: hit.id } : null;
    })).then((known) => {
      const by = new Map(known.filter((r): r is Recipient => !!r).map((r) => [r.email, r]));
      if (!by.size || finished.current) return;
      const fill = (xs: Recipient[]) => xs.map((r) => (r.recordId ? r : by.get(r.email) ?? r));
      setDraft((d) => ({ ...d, to: fill(d.to), cc: fill(d.cc) }));
    });
  }, [each, draft.to, draft.cc, crm]);

  const linkedIds = useMemo(() => [...draft.to, ...draft.cc].map((r) => r.recordId).filter((x): x is Id => !!x), [draft.to, draft.cc]);
  const linked = useRecordNames(linkedIds);
  const readers: CrmRecord[] = useMemo(() => {
    if (each) return chosen.map((t) => t.record);
    const to = draft.to.map((r) => (r.recordId ? linked.get(r.recordId) : undefined) ?? targets.find((t) => t.email === r.email)?.record).filter((r): r is CrmRecord => !!r);
    return to.slice(0, 1);
  }, [each, chosen, draft.to, linked, targets]);

  /* ---------- what it says ---------- */
  const texts = useMemo(() => [draft.subject, draft.body], [draft.subject, draft.body]);
  const { scope } = useTokenScope(readers, texts);
  const hasTokens = texts.some((t) => listTokens(t).length > 0);
  const objectId = readers[0]?.objectId ?? peopleObjectId(crm);
  const tokens = useMemo(() => writingTokens(crm, objectId), [crm, objectId]);
  const gaps = useMemo(() => (hasTokens ? readers.map((r) => ({ record: r, missing: missingTokens(texts, scope(r)) })).filter((g) => g.missing.length) : []), [hasTokens, readers, texts, scope]);
  const box = crm.mailboxes.find((m) => m.id === draft.mailboxId && m.userId === crm.me.id && m.enabled) ?? sendingMailboxes(crm)[0];
  const signature = box ? signatureFor(box, draft.signatureId) : null;
  const gapPaths = [...new Set(gaps.flatMap((g) => g.missing))];
  const plainMissing = (text: string, r: CrmRecord) => missingTokens([text], scope(r)).reduce((t, p) => withFallback(t, p, `[${label(p)}]`), text);
  const at = Math.min(person, Math.max(0, readers.length - 1));
  const label = (path: string) => tokenLabel(path, tokens);

  /* ---------- the window ---------- */
  /** The page has the keyboard again: what they came here from, if it's still there. */
  const cameFrom = useRef<HTMLElement | null>(null);
  const toPage = () => {
    // (Back on a phone has let go of the keyboard before it closes this: nothing has it, and it's ours to give)
    const inside = () => !document.activeElement || document.activeElement === document.body || !!root.current?.contains(document.activeElement);
    if (inside()) cameFrom.current?.focus({ preventScroll: true });
    if (inside()) document.getElementById("main")?.focus({ preventScroll: true }); // it's gone, or hidden now
  };
  const away = () => { toPage(); dock.patch(win.id, { min: true }); };
  const leave = () => {
    finished.current = true; toPage();
    if (draftHasContent(live.current)) { saveDraft(live.current); toast.action("Draft kept. It's in Emails, under Outbox.", "Open it", () => { const d = getDraft(win.id); if (d) dock.reopen(d, overlays.compose); else toast.toast("That draft has been sent or thrown away."); }); }
    else dropDraft(win.id);
    dock.close(win.id);
  };
  // on a phone it covers the page: Back keeps the draft and closes it (from the check before several go out, Back is to the writing)
  useBackCloses(!win.min, leave);
  useBackCloses(!win.min && step === "review", () => setStep("write"));
  const discard = () => {
    finished.current = true; toPage();
    const was = live.current;
    dropDraft(win.id);
    dock.close(win.id);
    if (draftHasContent(was)) toast.action("Draft thrown away", "Undo", () => dock.reopen(was, overlays.compose), {});
  };
  // pulled back to the front: carry on in the text
  useEffect(() => {
    if (win.min) return;
    const el = root.current, was = document.activeElement;
    if (!el || (el.contains(was) && !was!.closest(".kce-win-title"))) return;
    if (was instanceof HTMLElement && was !== document.body && !was.closest(".kce-win, [role='menu'], [role='listbox'], [aria-modal='true']")) cameFrom.current = was;
    const field = (at: string) => el.querySelector<HTMLElement>(`${at} :is(input, textarea, [contenteditable="true"])`);
    const to = el.querySelector<HTMLElement>('input[role="combobox"]'), text = field(".kce-write");
    // nobody yet: start with who it's for. Someone to write to already: with what it's about, and an answer or one that's begun carries on in the text
    const someone = each || live.current.to.length > 0 || (draft.recordIds.length > 0 && (targetState !== "ready" || reachable.length === 1));
    const fresh = !live.current.subject.trim() && !live.current.body.trim() && !live.current.threadId && !live.current.quote;
    (someone || !to ? (fresh ? field(".kce-subject") : null) ?? text ?? to : to)?.focus({ preventScroll: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [win.min, win.nudge]);
  // the check takes the place of the text, and the focus goes with it: ⌘↵ again sends, Escape goes back
  const was = useRef(step);
  useEffect(() => {
    if (was.current === step) return;
    was.current = step;
    if (step === "review") root.current?.querySelector<HTMLElement>(".kce-send button")?.focus();
    else if (!root.current?.contains(document.activeElement)) focusWords(root.current);
  }, [step]);
  const phone = useMediaQuery(PHONE);
  /** Beside the text where there's room; on a phone, under it and brought into view. */
  const showPreview = (on: boolean) => {
    setPreview(on);
    if (!phone) dock.patch(win.id, { big: on });
    else if (on) window.setTimeout(() => root.current?.querySelector(".kce-side")?.scrollIntoView?.({ block: "start", behavior: "smooth" }), 30);
  };
  const say = (path: string, words: string) => set({ subject: withFallback(live.current.subject, path, words), ...withWords(live.current, path, words) });

  /* ---------- sending ---------- */
  const deps = { backend: crm.backend, toast, compose: overlays.compose };
  const gone = (d: Draft) => {
    finished.current = true; toPage();
    try { localStorage.setItem(LAST_BOX, d.mailboxId ?? ""); } catch { /* private mode */ }
    saveDraft(d);
    dock.close(win.id);
  };
  const [waiting, setWaiting] = useState<{ sendAt: string | null; sure: boolean } | null>(null); // Send was pressed while something was still arriving
  const send = (sendAt: string | null = null, sure = false) => {
    setError(null);
    if (!crm.functions) return refuse("Email, AI and automations switch on once setup is finished. Your draft is kept until then.");
    if (!box) return refuse("Connect a mailbox to send this.");
    const d = { ...live.current, mailboxId: box.id };
    const question = (text: string, action: string, run = () => send(sendAt, true)) => setAsk({ text, action, run: () => { setAsk(null); run(); } });
    const size = totalSize([...(d.attachments ?? []), ...uploads.busy]);
    if (size > filesLimit(each)) return refuse(`These files are more than an email${each ? " to several people" : ""} can carry. Take something off, or share a link instead.`);
    if (uploads.failed.length) return question(`${uploads.failed.map((u) => u.name).join(" and ")} didn't upload.`, "Send without", () => { uploads.failed.forEach((u) => uploads.stop(u.key)); setWaiting({ sendAt, sure }); });
    if (each) {
      if (!chosen.length) return refuse("There's nobody to send this to. Add someone with an email address.");
      if (chosen.length > MASS_MAX) return refuse(`Up to ${MASS_MAX} people at a time. Leave out ${chosen.length - MASS_MAX} to carry on.`);
      if (!d.subject.trim()) return refuse("Add a subject. Every one of these emails needs one.");
      if (!d.body.trim()) return refuse("Write something first.");
      if (step !== "review") { setStep("review"); return; }
      if (uploads.busy.length) { setWaiting({ sendAt, sure }); return; }
      gone(d);
      sendEach(deps, d, { mailboxId: box.id, subject: d.subject, body: d.body, ...(isFormatted(d.html) ? { html: d.html } : {}), ...extras(d, box) }, chosen.map((t) => t.record.id), sendAt);
      return;
    }
    const people = [...d.to, ...d.cc, ...d.bcc];
    if (!d.to.length) { root.current?.querySelector<HTMLElement>('input[role="combobox"]')?.focus(); return refuse("Add who this is to."); }
    const bad = people.find((r) => !isEmail(r.email));
    if (bad) return refuse(`${bad.email} isn't an email address.`);
    const sc = scope(readers[0]);
    const missing = missingTokens([d.subject, d.body], sc);
    if (!sure && missing.length) { showPreview(true); return question(`${missing.map(label).join(" and ")} ${missing.length === 1 ? "is" : "are"} empty${readers[0] ? ` for ${readers[0].name}` : ""}, so ${missing.length === 1 ? "that spot" : "those spots"} would be blank.`, "Send anyway"); }
    if (!sure && !d.subject.trim() && !d.threadId) return question("This has no subject.", "Send without one");
    if (!sure && !d.body.trim() && d.quote?.kind !== "forward" && !d.attachments?.length && !uploads.busy.length) return question("There's nothing written yet.", "Send it empty");
    if (d.quote && !quoted) {
      if (!quoteGone) { setWaiting({ sendAt, sure }); return; }
      if (d.quote.kind === "forward") return refuse("The email you're forwarding didn't open, so there's nothing to forward yet. Try it again below.");
      if (!sure) return question("The earlier email didn't open, so your reply would go without it underneath.", "Send without it");
    }
    if (uploads.busy.length) { setWaiting({ sendAt, sure }); return; }
    gone(d);
    // with an earlier email underneath, the signature belongs above it and not after someone else's words
    const sign = quoted ? signatureFor(box, d.signatureId) : null, signed = sign ? sign.html ? htmlToText(sign.html).trim() : sign.text : "";
    const formatted = isFormatted(d.html) || (!!quoted && !!earlier?.html) || isFormatted(sign?.html);
    const first = d.to[0];
    sendOne(deps, d, {
      mailboxId: box.id, to: d.to.map((r) => r.email), cc: d.cc.map((r) => r.email), bcc: d.bcc.map((r) => r.email),
      subject: renderTokens(d.subject, sc).text, body: [renderTokens(d.body, sc).text.trimEnd(), signed, quoted?.text].filter(Boolean).join("\n\n"), threadId: d.threadId,
      ...(formatted ? { html: `${fillHtml(wordsHtml(d), sc)}${sign ? sign.html || paragraphs(sign.text) : ""}${quoted?.html ?? ""}` } : {}), ...extras(d, box), ...(sign ? { signatureId: "" } : {}), recordId: d.recordIds.length === 1 ? d.recordIds[0] : first.recordId ?? null,
    }, sendAt, d.to.length > 1 ? `${first.name || first.email} and ${plural(d.to.length - 1, "other")}` : first.name || first.email);
  };

  const sendRef = useRef(send); sendRef.current = send;
  const settled = !uploads.busy.length && (!draft.quote || !!quoted || quoteGone);
  useEffect(() => { if (!waiting || !settled) return; setWaiting(null); sendRef.current(waiting.sendAt, waiting.sure); }, [waiting, settled]);

  const onKeyDown = (e: KeyboardEvent) => {
    if (win.min) return; // only its name is showing: nothing there to send, and every key is the page's
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") { e.preventDefault(); send(); return; }
    if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); e.stopPropagation(); if (step === "review") setStep("write"); else away(); }
    // a letter typed while a button here has the focus isn't a shortcut for the page behind
    if (e.key.length === 1 && e.key !== "?" && !e.metaKey && !e.ctrlKey && !e.altKey) e.stopPropagation();
  };

  /* ---------- drawing ---------- */
  const title = (!each && readers[0] ? renderTokens(plainMissing(draft.subject, readers[0]), scope(readers[0])).text : plainTokens(draft.subject, tokens)).trim() || (draft.quote?.kind === "forward" ? "Forward" : draft.threadId ? "Reply" : each ? `Email to ${plural(chosen.length, "person", "people")}` : draft.to[0] ? `Email to ${draft.to[0].name || draft.to[0].email}` : "New email");
  const editor = (
    <>
      <MailboxPicker value={box?.id ?? null} address={draft.fromAddress} onChange={(mailboxId, fromAddress) => set({ mailboxId, fromAddress, ...(mailboxId !== box?.id ? { signatureId: undefined, ...(draft.threadId ? { threadId: null } : {}) } : {}) })} />
      {each ? <EachRow targets={targets} chosen={chosen} noEmail={noEmail.length} loading={targetState === "loading"} leftOut={draft.leftOut} onLeftOut={(leftOut) => set({ leftOut })}
        onOne={() => set({ mode: "one", to: chosen.map((t): Recipient => ({ email: t.email!, name: t.record.name, recordId: t.record.id })) })} /> : (
        <>
          <RecipientField label="To" value={draft.to} onChange={(to) => { filled.current = true; set({ to }); }} trailing={(!copies.cc || !copies.bcc) && (
            <span className="kce-to-more">
              {!copies.cc && <button type="button" onClick={() => setCopies((c) => ({ ...c, cc: true }))}>Cc</button>}
              {!copies.bcc && <button type="button" onClick={() => setCopies((c) => ({ ...c, bcc: true }))}>Bcc</button>}
            </span>)} />
          {offers.length > 0 && (
            <div className="kce-offers"><span>{draft.to.length ? "Also linked" : "Who to?"}</span>{offers.slice(0, 6).map((t) => (
              <button key={t.record.id} type="button" className="kce-offer" onClick={() => set({ to: [...draft.to, { email: t.email!, name: t.record.name, recordId: t.record.id }] })}><Icon name="plus" size={11} sw={2} />{t.record.name}</button>
            ))}</div>)}
          {targetState === "ready" && !draft.to.length && noEmail.length > 0 && !reachable.length && <p className="kce-hint">{noEmail.length === 1 ? `${noEmail[0].record.name} has no email address yet. Type one above.` : "None of these records has an email address yet."}</p>}
          {copies.cc && <RecipientField label="Cc" value={draft.cc} onChange={(cc) => set({ cc })} autoFocus={!draft.cc.length} />}
          {copies.bcc && <RecipientField label="Bcc" value={draft.bcc} onChange={(bcc) => set({ bcc })} autoFocus={!draft.bcc.length} />}
          {draft.to.length > 1 && !draft.threadId && draft.to.every((r) => r.recordId) && (
            <p className="kce-hint">Everyone sees who else got this. <button type="button" className="kce-link" onClick={() => set({ mode: "each", recordIds: draft.to.map((r) => r.recordId!), leftOut: [], cc: [], bcc: [] })}>Send one each instead</button></p>)}
        </>)}
      {draft.threadId && (
        <div className="kce-thread-chip"><Icon name="reply" size={12} sw={1.75} /><span>Goes in the same conversation</span><button type="button" className="kce-link" onClick={() => set({ threadId: null })}>Start a new one</button></div>)}
      <div className="kce-subject"><TokenField label="Subject" value={draft.subject} onChange={(subject) => set({ subject })} tokens={tokens} placeholder="Subject" /></div>
      <div className="kce-write"><WordsField label="Message" words={draft} onWords={set} tokens={tokens} rows={win.big ? 16 : 9} placeholder={each ? "Write once. Type { to add their name, company or anything else, and everyone gets their own copy." : "Write your email. Type { to add their details."} /></div>
      {box && <SignatureLine box={box} chosen={draft.signatureId} onChoose={(signatureId) => set({ signatureId })} />}
      <FileList draft={draft} uploads={uploads} each={each} from={theirFiles} onTake={take} onRemove={(f: MailFile) => set({ attachments: (draft.attachments ?? []).filter((x) => x.id !== f.id) })} />
      {draft.quote && <Earlier kind={draft.quote.kind} quoted={quoted} gone={quoteGone} error={thread.error} onRetry={thread.reload} onRemove={() => set({ quote: null, ...(draft.quote!.kind === "forward" ? { attachments: (draft.attachments ?? []).filter((f) => !Object.values(draft.forwarded ?? {}).includes(f.id)), forwarded: undefined } : {}) })} />}
    </>
  );
  const previewPane = (
    <div className="kce-side">
      {readers.length ? <PersonStepper people={readers} index={at} onIndex={setPerson} /> : <p className="kce-hint">{hasTokens ? "Add someone from your CRM and you'll see their details filled in here." : "How it will look when it arrives."}</p>}
      <EmailPreview subject={draft.subject} body={draft.body} html={draft.html} scope={scope(readers[at])} from={draft.fromAddress || box?.address} signature={signature} files={draft.attachments} footer={each ? footerLine(crm.settings) : undefined}
        to={each ? (readers[at] ? emailsOf(crm, readers[at])[0] ?? readers[at].name : "Nobody yet") : draft.to.map((r) => r.name || r.email).join(", ") || "Nobody yet"} />
      {gaps.length > 0 && <Fallbacks paths={gapPaths} label={label} who={gaps.length === 1 ? gaps[0].record.name : plural(gaps.length, "person", "people")} onSet={say} />}
    </div>
  );
  const showSide = preview || (win.big && !phone && (hasTokens || each));
  return (
    <section ref={root} className="kce-win" data-min={win.min || undefined} data-big={(win.big && !win.min) || undefined} data-side={(showSide && step === "write") || undefined}
      role={win.min ? "group" : "dialog"} aria-label={title} onKeyDown={onKeyDown} data-drop={drop.over || undefined} {...drop.props}>
      <header className="kce-win-head">
        <button type="button" className="kce-win-title" aria-expanded={!win.min} onClick={() => (win.min ? dock.patch(win.id, { min: false }) : away())} title={win.min ? "Open" : "Tuck away"}>
          <Icon name={draft.quote?.kind === "forward" ? "arrowUpRight" : draft.threadId ? "reply" : "pen"} size={13} sw={1.75} /><span>{title}</span>
        </button>
        {!win.min && <IconButton size="sm" icon="arrowUpRight" label={win.big ? "Smaller" : "Bigger, with a live preview"} pressed={win.big} onClick={() => { if (win.big) setPreview(false); dock.patch(win.id, { big: !win.big }); }} />}
        <IconButton size="sm" icon="x" label="Close and keep the draft" onClick={leave} />
      </header>
      {!win.min && (
        <>
          <div className="kce-win-body">
            {error && <Notice tone="error">{error}</Notice>}
            {cleared.length > 0 && <Notice tone="warn" action={<button type="button" className="kce-link" onClick={() => setCleared([])}>OK</button>}>This draft's files were cleared after a week: {cleared.join(", ")}. Add them again if you still need them.</Notice>}
            {!crm.functions && <SetupNotice />}
            {win.restored && <Notice action={<button type="button" className="kce-link" onClick={() => { const was = { subject: draft.subject, body: draft.body, html: draft.html }; dock.patch(win.id, { restored: false }); set({ body: "", html: null, ...(draft.threadId || draft.quote ? {} : { subject: "" }) }); toast.action("Cleared, ready to start again", "Undo", () => set(was), {}); }}>Start again</button>}>Your draft from {whenLabel(new Date(win.draft.updatedAt))} is back.</Notice>}
            {crm.functions && !box ? <ConnectMailbox compact onDone={(m) => set({ mailboxId: m.id })} />
              : step === "review" ? <Review readers={chosen.map((t) => ({ record: t.record, email: t.email! }))} gaps={gaps} label={label} footer={footerLine(crm.settings)} hasPostal={!!crm.settings.postalAddress.trim()}
                onLeaveOut={(ids) => set({ leftOut: [...new Set([...draft.leftOut, ...ids])] })} onSay={say} onPreview={(i) => { setPerson(i); showPreview(true); setStep("write"); }} />
                : <div className="kce-cols"><div className="kce-editor">{editor}</div>{showSide && previewPane}</div>}
            {ai && step === "write" && <AiPanel hasText={!!draft.body.trim()} recordId={draft.recordIds.length === 1 ? draft.recordIds[0] : readers[0]?.id} draft={draft} onDraft={set} onClose={() => setAi(false)} />}
          </div>
          {waiting && <div className="kce-ask" role="status"><span className="kspin" aria-hidden="true" /><p>{uploads.busy.length ? `Sending as soon as ${uploads.busy.length === 1 ? uploads.busy[0].name : `${uploads.busy.length} files`} ${uploads.busy.length === 1 ? "is" : "are"} up.` : "Sending as soon as the earlier email has opened."}</p><Button size="sm" variant="ghost" onClick={() => setWaiting(null)}>Don't send yet</Button></div>}
          {ask && !waiting && <div className="kce-ask" role="alertdialog" aria-label={ask.text}><p>{ask.text}</p><Button size="sm" variant="ghost" onClick={() => setAsk(null)}>Go back</Button><Button size="sm" variant="primary" autoFocus onClick={ask.run}>{ask.action}</Button></div>}
          {drop.over && <div className="kce-drop" aria-hidden="true">Drop to attach</div>}
          <footer className="kce-win-foot">
            {step === "review" ? (
              <>
                <SendButton label={`Send ${plural(chosen.length, "email")}`} onSend={send} />
                <Button variant="ghost" icon="arrowLeft" onClick={() => setStep("write")}>Back to writing</Button>
              </>
            ) : (
              <>
                <SendButton label={each ? "Review" : "Send"} onSend={send} plain={each} disabled={crm.functions && !box} />
                {(!!box || !crm.functions) && <>
                <input ref={picker} type="file" multiple hidden tabIndex={-1} aria-hidden="true" onChange={(e) => { attach([...(e.target.files ?? [])]); e.target.value = ""; }} />
                <IconButton icon="paperclip" label={crm.functions ? "Attach files" : "Attach files (switches on once setup is finished)"} disabled={!crm.functions} onClick={() => picker.current?.click()} />
                <TemplateButton draft={draft} onUse={(p) => { set(p); window.setTimeout(() => focusWords(root.current), 0); }} />
                {aiShown(crm) && <IconButton icon="sparkles" label={crm.ai ? "Draft with AI" : `Draft with AI (${crm.functions ? "AI isn't set up yet" : "switches on once setup is finished"})`} pressed={ai} disabled={!crm.ai} onClick={() => setAi(!ai)} />}
                <IconButton icon="eye" label={showSide ? "Hide preview" : "Preview"} pressed={showSide} onClick={() => showPreview(!showSide)} badge={gaps.length || undefined} />
                </>}
                <span className="kce-grow" />
                {gaps.length > 0 && !showSide && <button type="button" className="kce-gapline" onClick={() => showPreview(true)}><Pill tone="warn">{each ? `${plural(gaps.length, "person", "people")} with gaps` : `${label(gaps[0].missing[0])} is empty`}</Pill></button>}
                <IconButton icon="trash" label="Throw away" tone="danger" onClick={discard} />
              </>
            )}
          </footer>
        </>
      )}
    </section>
  );
}

/** What a send takes beyond the words: files, another address, a signature other than the usual one. */
const extras = (d: Draft, box: CrmMailbox) => ({
  ...(d.attachments?.length ? { attachments: d.attachments } : {}),
  ...(d.fromAddress && box.sendAs?.some((a) => a.address === d.fromAddress) ? { fromAddress: d.fromAddress } : {}),
  ...(d.signatureId !== undefined ? { signatureId: d.signatureId } : {}),
});

/** The signature under the message, and a menu when there's more than one to choose from. */
function SignatureLine({ box, chosen, onChoose }: { box: CrmMailbox; chosen?: string; onChoose(id: string | undefined): void }) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const sig = signatureFor(box, chosen), all = box.signatures ?? [];
  if (all.length < 2 && !sig) return <p className="kce-hint kce-sig-none"><CrmLink to={{ page: "settings", section: "email" }} className="kce-link">Add a signature</CrmLink></p>;
  return (
    <div className="kce-sig-row">
      {all.length > 1 && <>
        <button ref={anchor} type="button" className="kce-sig-btn" aria-haspopup="menu" aria-expanded={open} aria-label={`Signature: ${sig?.name || "none"}`} onClick={() => setOpen(!open)}><Icon name="pen" size={11} sw={1.75} />{sig?.name || "No signature"}<Icon name="chevronDown" size={11} sw={2} /></button>
        <Menu anchorRef={anchor} open={open} onClose={() => setOpen(false)} label="Signature" width={240} items={[
          ...all.map((s) => ({ id: s.id, label: s.name || "Untitled", checked: sig?.id === s.id, onSelect: () => onChoose(s.id === box.defaultSignature ? undefined : s.id) })),
          { id: "none", divider: true, label: "No signature", checked: !sig, onSelect: () => onChoose("") },
        ]} />
      </>}
      {sig && <div className="kce-sig" title="Added to the end of your email. Change it in Settings, Email and calendar.">{sig.html ? <RichView html={sig.html} /> : sig.text}</div>}
    </div>
  );
}

/** The earlier email under this one, folded away until it's wanted. */
function Earlier({ kind, quoted, gone, error, onRetry, onRemove }: { kind: "reply" | "forward"; quoted: { head: string; lines: string[]; html: string } | null; gone: boolean; error: string | null; onRetry(): void; onRemove(): void }) {
  const [open, setOpen] = useState(kind === "forward");
  if (gone) return <Notice tone="warn" action={<Button size="sm" onClick={onRetry}>Try again</Button>}>{kind === "forward" ? "The email you're forwarding" : "The earlier email"} didn't open. {error}</Notice>;
  return (
    <div className="kce-earlier">
      <div className="kce-earlier-bar">
        <button type="button" className="kce-quotes" aria-expanded={open} aria-label={open ? "Hide the earlier email" : "Show the earlier email"} disabled={!quoted} onClick={() => setOpen(!open)}><Icon name="more" size={14} />{!quoted ? "Opening the earlier email" : kind === "forward" ? "The email you're forwarding" : ""}</button>
        <button type="button" className="kce-link" onClick={onRemove}>{kind === "forward" ? "Take it out" : "Leave it out"}</button>
      </div>
      {open && quoted && <div className="kce-earlier-text" tabIndex={0} role="region" aria-label="The earlier email"><RichView html={quoted.html} /></div>}
    </div>
  );
}

/** What's added under a mass or sequence email. */
export const footerLine = (s: { unsubscribeText: string; postalAddress: string }): string => [s.unsubscribeText.trim() || "Unsubscribe", s.postalAddress.trim()].filter(Boolean).join("\n");

/* ---------------- one email each: the people line ---------------- */
function EachRow({ targets, chosen, noEmail, loading, leftOut, onLeftOut, onOne }: {
  targets: ReturnType<typeof useTargets>["targets"]; chosen: { record: CrmRecord; email: string | null }[]; noEmail: number; loading: boolean; leftOut: Id[]; onLeftOut(ids: Id[]): void; onOne(): void;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <div className="kce-to">
      <span className="kce-to-label">To</span>
      <div className="kce-to-box kce-each">
        {loading && !targets.length ? <span className="kce-quiet" role="status">Finding their addresses…</span> : (
          <button ref={anchor} type="button" className="kce-each-btn" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)}>
            <span className="kce-each-faces" aria-hidden="true">{chosen.slice(0, 4).map((t) => <RecordAvatar key={t.record.id} record={t.record} size={18} />)}</span>
            <b>{plural(chosen.length, "person", "people")}</b>, one email each<Icon name="chevronDown" size={12} sw={2} />
          </button>
        )}
        {noEmail > 0 && <span className="kce-quiet">{noEmail} with no address</span>}
        {chosen.length > MASS_MAX && <button type="button" className="kce-link" onClick={() => onLeftOut([...leftOut, ...chosen.slice(MASS_MAX).map((t) => t.record.id)])}>Keep the first {MASS_MAX}</button>}
      </div>
      <Popover open={open} anchorRef={anchor} onClose={() => setOpen(false)} role="dialog" label="Who gets this" minWidth={320} maxHeight={360}>
        <ul className="kce-people">
          {targets.map((t) => {
            const on = !!t.email && !leftOut.includes(t.record.id);
            return (
              <li key={t.record.id}><label data-off={!t.email || undefined}>
                <input type="checkbox" checked={on} disabled={!t.email} onChange={() => onLeftOut(on ? [...leftOut, t.record.id] : leftOut.filter((x) => x !== t.record.id))} />
                <span className="kce-people-name">{t.record.name}</span><span className="kce-quiet">{t.email ?? "No email address"}{t.via ? ` · ${t.via.name}` : ""}</span>
              </label></li>
            );
          })}
        </ul>
        {chosen.length > 1 && <div className="kce-people-foot"><Button size="sm" variant="ghost" onClick={() => { setOpen(false); onOne(); }}>Send one email to all of them instead</Button></div>}
      </Popover>
    </div>
  );
}

/* ---------------- the check before a mass send ---------------- */
function Review({ readers, gaps, label, footer, hasPostal, onLeaveOut, onSay, onPreview }: {
  readers: { record: CrmRecord; email: string }[]; gaps: { record: CrmRecord; missing: string[] }[]; label(path: string): string; footer: string; hasPostal: boolean; onLeaveOut(ids: Id[]): void; onSay(path: string, words: string): void; onPreview(i: number): void;
}) {
  const gapOf = new Map(gaps.map((g) => [g.record.id, g.missing]));
  return (
    <div className="kce-review">
      <h3>{plural(readers.length, "person gets", "people get")} their own email</h3>
      <ul className="kce-review-notes">
        <li>Only write to people who've agreed to hear from you, or who you already do business with. In the UK and EU that's the law for marketing.</li>
        <li>They go one at a time, {paceLine(readers.length)}. A mailbox sends up to {SEND_LIMITS.perHour} an hour and {SEND_LIMITS.perDay} a day, with {SEND_LIMITS.autoGapMin} minutes between automatic emails.</li>
        <li>Each one ends with “{footer.split("\n")[0]}”. Anyone who has unsubscribed is left out for you.{!hasPostal && <> <CrmLink to={{ page: "settings", section: "email" }} className="kce-link">Add your postal address</CrmLink> too: some countries ask for it.</>}</li>
      </ul>
      {gaps.length > 0 && (
        <Notice tone="warn" action={gaps.length < readers.length ? <Button size="sm" onClick={() => onLeaveOut(gaps.map((g) => g.record.id))}>Leave {gaps.length === 1 ? "them" : "those"} out</Button> : undefined}>
          {plural(gaps.length, "person has", "people have")} an empty value, so there'd be a blank in their email. Give it words to use instead, or leave {gaps.length === 1 ? "them" : "those"} out.
        </Notice>)}
      <Fallbacks paths={[...new Set(gaps.flatMap((g) => g.missing))]} label={label} onSet={onSay} />
      <ul className="kce-review-list" aria-label="Who gets this">
        {readers.map((r, i) => (
          <li key={r.record.id}>
            <RecordAvatar record={r.record} size={20} />
            <span className="kce-people-name">{r.record.name}</span>
            <span className="kce-quiet kce-review-mail">{r.email}</span>
            {gapOf.has(r.record.id) && <Pill tone="warn">{gapOf.get(r.record.id)!.map(label).join(", ")} empty</Pill>}
            <IconButton size="sm" icon="eye" label={`Preview ${r.record.name}'s email`} onClick={() => onPreview(i)} />
            <IconButton size="sm" icon="x" label={`Leave out ${r.record.name}`} onClick={() => onLeaveOut([r.record.id])} />
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ---------------- send, or send later ---------------- */
const pad = (n: number) => String(n).padStart(2, "0");
export function SendButton({ label, onSend, plain, disabled }: { label: string; onSend(at: string | null): void; plain?: boolean; disabled?: boolean }) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState(() => { const d = sendPresets()[0].at; return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:00`; });
  const [bad, setBad] = useState<string | null>(null);
  const later = (d: Date) => {
    if (Number.isNaN(d.getTime())) return setBad("Choose a day and a time.");
    if (d.getTime() < Date.now() + 60_000) return setBad("That time has passed. Choose a later one.");
    if (d.getTime() > Date.now() + 366 * 86_400_000) return setBad("Choose a time in the next year.");
    setOpen(false); setBad(null); onSend(d.toISOString());
  };
  return (
    <span className="kce-send" data-split={!plain || undefined}>
      <Button variant="primary" disabled={disabled} onClick={() => onSend(null)} title={`${label} (⌘↵)`}>{label}</Button>
      {!plain && <Button ref={anchor} variant="primary" icon="chevronDown" aria-label="Send later" aria-haspopup="dialog" aria-expanded={open} disabled={disabled} onClick={() => setOpen(!open)} />}
      <Popover open={open} anchorRef={anchor} onClose={() => setOpen(false)} side="top" role="dialog" label="Send later" minWidth={264}>
        <div className="kmenu-label">Send later</div>
        {sendPresets().map((p) => <button key={p.id} type="button" className="kmenu-item" onClick={() => later(p.at)}><Icon name="clock" size={14} sw={1.75} />{p.label}<span className="kce-menu-hint">{whenLabel(p.at)}</span></button>)}
        <div className="kmenu-sep" />
        <form className="kce-later" onSubmit={(e) => { e.preventDefault(); later(new Date(custom)); }}>
          <label><span>Another time</span><input type="datetime-local" className="kfield" value={custom} onChange={(e) => { setCustom(e.target.value); setBad(null); }} /></label>
          {bad && <p className="kce-field-error" role="alert">{bad}</p>}
          <Button type="submit" size="sm" variant="primary">Schedule</Button>
        </form>
      </Popover>
    </span>
  );
}

/* ---------------- templates ---------------- */
function TemplateButton({ draft, onUse }: { draft: Draft; onUse(p: Partial<Draft>): void }) {
  const toast = useToast();
  const crm = useCrm();
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const list = useSide("crm-email-templates", (b) => b.emailTemplates());
  const items: MenuItem[] = (list.data ?? []).map((t) => ({
    id: t.id, label: t.name, hint: t.shared ? undefined : "Only you", icon: "notes",
    onSelect: () => {
      const was = { subject: draft.subject, body: draft.body, html: draft.html };
      onUse({ subject: draft.threadId || draft.quote || (draft.subject.trim() && draft.body.trim()) ? draft.subject : t.subject, ...addWords(draft, t) });
      if (was.body.trim()) toast.action("Template added under what you'd written", "Undo", () => onUse(was), {});
    },
  }));
  if (!items.length) items.push({ id: "none", label: list.state === "loading" ? "Loading…" : list.error ?? "No templates yet", disabled: true });
  items.push({ id: "save", divider: true, label: "Save this as a template", icon: "plus", disabled: !draft.body.trim(), onSelect: () => {
    const name = draft.subject.trim() || draft.body.trim().split("\n")[0].slice(0, 60);
    crm.backend.saveEmailTemplate({ name, subject: draft.subject, body: draft.body, ...(isFormatted(draft.html) ? { html: draft.html } : {}), shared: false }).then((t) => { list.set((d) => [...(d ?? []), t]); toast.success(`Saved as “${name}”. Rename or share it in Emails, under Templates.`); }, (e) => toast.error(errorText(e, "The template didn't save.")));
  } });
  return (
    <>
      <IconButton ref={anchor} icon="notes" label="Templates" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)} />
      <Menu anchorRef={anchor} open={open} onClose={() => setOpen(false)} items={items} side="top" label="Templates" width={300} />
    </>
  );
}

/* ---------------- a draft from Kanbo ---------------- */
function AiPanel({ hasText, recordId, draft, onDraft, onClose }: { hasText: boolean; recordId?: Id; draft: Draft; onDraft(p: Partial<Draft>): void; onClose(): void }) {
  const crm = useCrm();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [was, setWas] = useState<{ subject: string; body: string; html?: string | null } | null>(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const run = async (instruction: string) => {
    const q = instruction.trim();
    if (!q || busy) return;
    setBusy(true); setError(null);
    const before = { subject: draft.subject, body: draft.body, html: draft.html };
    try {
      const r = await crm.backend.draftEmail({ recordId, instruction: q, subject: draft.subject || undefined, body: draft.body || undefined });
      if (!alive.current) return;
      onDraft({ body: r.body, html: null, ...(draft.threadId ? {} : { subject: r.subject || draft.subject }) });
      setWas(before); setText("");
    } catch (e) { if (alive.current) setError(errorText(e, "Kanbo couldn't write that. Try again.")); }
    finally { if (alive.current) setBusy(false); }
  };
  return (
    <form className="kce-ai" onSubmit={(e) => { e.preventDefault(); void run(text); }}>
      <div className="kce-ai-row">
        <Icon name="sparkles" size={14} sw={1.75} />
        <input className="kfield" aria-label="What should the email say?" placeholder={hasText ? "How should it change?" : "What should it say?"} value={text} onChange={(e) => setText(e.target.value)} autoFocus maxLength={600}
          onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(); } }} />
        <Button type="submit" size="sm" variant="primary" loading={busy} disabled={!text.trim()}>{hasText ? "Rewrite" : "Write"}</Button>
        <IconButton size="sm" icon="x" label="Close" onClick={onClose} />
      </div>
      <div className="kce-offers">
        {was ? <button type="button" className="kce-offer" onClick={() => { onDraft(was); setWas(null); }}><Icon name="undo" size={11} sw={2} />Put back what I had</button> : null}
        {(hasText ? AI_EDIT_CHIPS : AI_CHIPS).map((c) => <button key={c} type="button" className="kce-offer" disabled={busy} onClick={() => void run(c)}>{c}</button>)}
      </div>
      {error && <p className="kce-field-error" role="alert">{error}</p>}
      <div className="kce-ai-foot"><p className="kce-quiet">Kanbo reads what the CRM knows about them. Check it before you send.</p>{was && <AiFlag text={[draft.subject, draft.body].filter(Boolean).join("\n\n")} />}</div>
    </form>
  );
}
