/* ============================================================
   KANBO CRM KIT: "are you sure?". const confirm = useConfirm();
   if (await confirm({ title, body, action, danger })) …
   One at a time, over everything; Escape, Cancel and a press outside all say no.
   ============================================================ */
import { useRef, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import { Button } from "../../components/primitives";
import { Sheet } from "../../components/primitives/kit";
import { fold, useEscape } from "./base";
import type { ConfirmQuestion } from "./types";

export function Confirm({ title, body, action, danger, cancel = "Cancel", typed, onAnswer }: ConfirmQuestion & { onAnswer(yes: boolean): void }) {
  const [text, setText] = useState("");
  const yes = useRef<HTMLButtonElement>(null), field = useRef<HTMLInputElement>(null), box = useRef<HTMLFormElement>(null);
  const answered = useRef(false);
  const answer = (v: boolean) => { if (!answered.current) { answered.current = true; onAnswer(v); } };
  useEscape(box, () => answer(false));
  const ready = !typed || fold(text.trim()) === fold(typed.trim());
  const submit = (e: FormEvent) => { e.preventDefault(); if (ready) answer(true); };
  return (
    <Sheet open onClose={() => answer(false)} label={title} width={420} initialFocus={typed ? field : yes}>
      <form ref={box} className="kck-confirm" onSubmit={submit}>
        <h2 className="kck-confirm-title">{title}</h2>
        {body && <div className="kck-confirm-body">{body}</div>}
        {typed && (
          <label className="kck-confirm-typed">
            <span>Type <strong>{typed}</strong> to go ahead</span>
            <input ref={field} className="kfield" value={text} onChange={(e) => setText(e.target.value)} autoComplete="off" spellCheck={false} />
          </label>
        )}
        <div className="kck-confirm-foot">
          <Button type="button" variant="ghost" onClick={() => answer(false)}>{cancel}</Button>
          <Button ref={yes} type="submit" variant={danger ? "danger" : "primary"} disabled={!ready}>{action}</Button>
        </div>
      </form>
    </Sheet>
  );
}

/** Asks from anywhere, with no host to mount. A second question answers the first with no. */
let standing: ((v: boolean) => void) | null = null;
export function askConfirm(q: ConfirmQuestion): Promise<boolean> {
  standing?.(false);
  return new Promise((resolve) => {
    const host = document.createElement("div");
    const root = createRoot(host);
    const back = document.activeElement as HTMLElement | null;
    const done = (v: boolean) => {
      if (standing === done) standing = null;
      // after this event: a root can't be unmounted from inside its own render
      window.setTimeout(() => { root.unmount(); if (back?.isConnected && (!document.activeElement || document.activeElement === document.body)) back.focus({ preventScroll: true }); }, 0);
      resolve(v);
    };
    standing = done;
    root.render(<Confirm {...q} onAnswer={done} />);
  });
}
export function useConfirm(): (q: ConfirmQuestion) => Promise<boolean> { return askConfirm; }
