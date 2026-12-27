/* What half-written words do when somebody signs out: here, or in another tab while this one has an email open. */
import { act, render } from "@testing-library/react";
import { useEffect, useRef } from "react";
import { beforeEach, describe, expect, it } from "vitest";
import { dock, getDraft, saveDraft, type Draft } from "../crm/views/email/drafts";
import { clearCrmData, useForgetOnSignOut } from "./crmLocal";

const draft = { id: "d1", key: "new", scope: "ws:una", mailboxId: null, mode: "one", to: [], cc: [], bcc: [], recordIds: [], leftOut: [], subject: "Salary", body: "Between us", threadId: null, updatedAt: 1 } as unknown as Draft;
/** keeps its words when it closes and when the page does, as the email composer and the note editor do */
function Editor() {
  const text = useRef(draft);
  useEffect(() => {
    const keep = () => { saveDraft(text.current); sessionStorage.setItem("kanbo-crm-comment:una:r1", "Don't tell Ben"); };
    window.addEventListener("pagehide", keep);
    return () => { window.removeEventListener("pagehide", keep); keep(); };
  }, []);
  return null;
}
function Crm({ open = true }: { open?: boolean }) { useForgetOnSignOut(); return open ? <Editor /> : null; }
const kept = () => [localStorage.getItem("kanbo-crm-drafts"), sessionStorage.getItem("kanbo-crm-comment:una:r1")];
const settle = () => act(async () => { await Promise.resolve(); });
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); dock.reset(); });

describe("words half-written in the CRM", () => {
  it("stay when the CRM is only closed, or a sign-in ran out", async () => {
    render(<Crm />).unmount();
    await settle();
    expect(kept().every(Boolean)).toBe(true);
  });
  it("don't come back when the editors close because somebody signed out", async () => {
    const page = render(<Crm />);
    saveDraft(draft);
    clearCrmData();               // the sign-out, in this tab or another
    page.unmount();
    await settle();
    expect(kept()).toEqual([null, null]);
    expect(getDraft("d1")).toBeUndefined(); // nor from this page's own copy
  });
  it("nor when the page closes before it hears of it", async () => {
    const page = render(<Crm open={false} />);
    page.rerender(<Crm />);       // an editor opened after the CRM did
    clearCrmData();
    window.dispatchEvent(new Event("pagehide"));
    expect(kept()).toEqual([null, null]);
    page.unmount();
    await settle();
    expect(kept()).toEqual([null, null]);
  });
  it("but what's been deleted stays deleted: a delete the sign-out cut short is kept, as ids alone, to be finished next time", async () => {
    const page = render(<Crm />), at = "kanbo-crm-deleting:note:ws:una", late = () => localStorage.setItem(at, JSON.stringify(["n1"]));
    clearCrmData();
    window.addEventListener("pagehide", late);   // written as the page goes, as crm/views/ask/later.ts does
    window.dispatchEvent(new Event("pagehide"));
    window.removeEventListener("pagehide", late);
    page.unmount(); await settle();
    expect(localStorage.getItem(at)).toBe('["n1"]');
    clearCrmData();                              // somebody else signs in and out before they're back
    expect(localStorage.getItem(at)).toBe('["n1"]');
  });
  it("and leave alone what the next person has written since", async () => {
    const page = render(<Crm />);
    clearCrmData();
    localStorage.setItem("kanbo-crm-drafts", JSON.stringify([{ ...draft, id: "b1", scope: "ws:ben" }]));
    localStorage.setItem("kanbo-crm-theme", "dark");
    dock.reset();
    page.unmount();
    await settle();
    expect((JSON.parse(localStorage.getItem("kanbo-crm-drafts")!) as Draft[]).map((d) => d.id)).toEqual(["b1"]);
    expect(localStorage.getItem("kanbo-crm-theme")).toBe("dark");
  });
  it("an earlier sign-out doesn't count against whoever opened the CRM after it", async () => {
    clearCrmData();
    render(<Crm />).unmount();
    await settle();
    expect(kept().every(Boolean)).toBe(true);
  });
});
