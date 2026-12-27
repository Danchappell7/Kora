/* Leaving the page with something half typed: Back, Forward and closing the tab finish it, as clicking elsewhere does.
   In Chrome, React draws what one listener changed before the next one hears, which an event sent by a test doesn't do: so here the
   router's own listener draws at once (flushSync), and what comes after it finds the page gone, as it is there. */
import { useState } from "react";
import { flushSync } from "react-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ToastProvider } from "../components/Toast";
import "../lib/beforeLeaving";
import { Pop } from "./kit/base";
import { currentRoute, useCrmRoute } from "./router";

const leave = (to: string) => act(() => { window.history.pushState({}, "", to); window.dispatchEvent(new PopStateEvent("popstate")); });

function Field({ onDone, big }: { onDone(v: string): void; big?: boolean }) {
  const [v, setV] = useState("");
  const [at] = useState(() => ({ current: document.body }));
  const input = <input aria-label="Field" value={v} onChange={(e) => setV(e.target.value)} onBlur={big ? undefined : () => onDone(v)} onKeyDown={(e) => { if (e.key === "Escape") setV(""); }} />;
  return big ? <Pop open anchorRef={at} onClose={() => onDone(v)} label="Editor">{input}</Pop> : input;
}
function Page({ onDone, big }: { onDone(v: string): void; big?: boolean }) {
  const [gone, setGone] = useState(false);
  const route = useCrmRoute();
  useState(() => { window.addEventListener("popstate", () => { if (window.location.pathname !== "/crm/o/people") flushSync(() => setGone(true)); }, { once: true }); });
  return !gone && route.page === "object" ? <Field onDone={onDone} big={big} /> : <p>Elsewhere</p>;
}
const typed = (big?: boolean) => {
  window.history.replaceState({}, "", "/crm/o/people");
  const done = vi.fn();
  render(<ToastProvider><Page onDone={done} big={big} /></ToastProvider>);
  const field = screen.getByLabelText("Field");
  act(() => field.focus());
  fireEvent.change(field, { target: { value: "Partner" } });
  expect(currentRoute().page).toBe("object");
  return done;
};

describe("leaving with something half typed", () => {
  afterEach(() => { cleanup(); window.dispatchEvent(new Event("pageshow")); window.history.replaceState({}, "", "/"); });
  it("Back finishes a field before the page goes, once", () => {
    const done = typed();
    leave("/crm/tasks");
    expect(done.mock.calls).toEqual([["Partner"]]);
    expect(screen.getByText("Elsewhere")).toBeTruthy();
  });
  it("and out of the CRM, into Kanbo", () => { const done = typed(); leave("/today"); expect(done.mock.calls).toEqual([["Partner"]]); });
  it("a panel over the page closes as it does with a click beside it", () => { const done = typed(true); leave("/crm/tasks"); expect(done.mock.calls).toEqual([["Partner"]]); });
  it("closing the tab finishes it too", () => { const done = typed(); act(() => { window.dispatchEvent(new Event("pagehide")); }); expect(done.mock.calls).toEqual([["Partner"]]); });
  it("and in a tab behind another, where Chrome takes the focus away without a word", () => {
    const done = typed(), field = screen.getByLabelText("Field");
    const hush = (e: Event) => e.stopImmediatePropagation();
    field.blur = () => { window.addEventListener("focusout", hush, true); HTMLElement.prototype.blur.call(field); window.removeEventListener("focusout", hush, true); };
    act(() => { window.dispatchEvent(new Event("pagehide")); });
    expect(done.mock.calls).toEqual([["Partner"]]);
  });
  it("a step that stays on the page leaves the field alone", () => {
    const done = typed();
    leave("/crm/o/people#c1");
    expect(done).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByLabelText("Field"));
  });
  it("a field that stays as the page changes keeps the cursor", () => {
    typed();
    const beside = document.body.appendChild(document.createElement("textarea"));
    beside.focus();
    leave("/crm/tasks");
    expect(screen.getByText("Elsewhere")).toBeTruthy();
    expect(document.activeElement).toBe(beside);
    beside.remove();
  });
  it("in the rest of Kanbo nothing is touched", () => {
    typed(); cleanup();
    window.history.replaceState({}, "", "/today");
    render(<input aria-label="Task" />);
    const task = screen.getByLabelText("Task");
    task.focus();
    leave("/inbox");
    expect(document.activeElement).toBe(task);
  });
});
