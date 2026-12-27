/* Picking somebody after an @: the cursor is in its place before the next key, so quick typing isn't scrambled ("please" as "easepl"). */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { OverlaysProvider } from "../../shell/overlays";
import { Comments } from "./comments";
import { RecordTasks } from "./tasks";

let crm: TestCrm;
const put = (ui: ReactNode) => { const W = crm.Wrapper; return render(<W><OverlaysProvider idle={false}>{ui}</OverlaysProvider></W>); };
const teammate = () => { const b = crm.backend.bootSync(crm.workspaceId); return b.members.find((m) => m.role === "member" && m.id !== b.me.id)!; };
/** types over the box as a browser does, leaving the cursor after `upTo` */
const write = (box: HTMLInputElement | HTMLTextAreaElement, value: string, upTo = value.length) => { box.focus(); fireEvent.change(box, { target: { value } }); box.setSelectionRange(upTo, upTo); fireEvent.click(box); };

beforeEach(() => {
  localStorage.clear(); sessionStorage.clear(); window.HTMLElement.prototype.scrollIntoView = vi.fn(); crm = makeTestCrm();
  // a busy computer: the next frame hasn't come yet
  vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 0);
});
afterEach(() => { vi.restoreAllMocks(); });

it("in a comment, with words after it too", async () => {
  const who = teammate(), first = who.name.split(" ")[0]!;
  put(<Comments record={crm.record("Castleford Homes")} canWrite />);
  const box = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: /^Comment on/ });
  write(box, `Ask @${first} about it`, `Ask @${first}`.length);
  await screen.findByRole("listbox", { name: "People to mention" });
  fireEvent.keyDown(box, { key: "Enter" });
  expect(box.value).toBe(`Ask @${who.name} about it`);
  expect(box.selectionStart).toBe(`Ask @${who.name} `.length);
  expect(document.activeElement).toBe(box);
});
it("in a comment, from the Mention button", async () => {
  put(<Comments record={crm.record("Castleford Homes")} canWrite />);
  const box = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: /^Comment on/ });
  write(box, "Ask now", 3);
  fireEvent.click(screen.getByRole("button", { name: "Mention someone" }));
  expect(box.value).toBe("Ask @ now");
  expect(box.selectionStart).toBe(5);
  expect(document.activeElement).toBe(box);
});
it("in the line that adds a task", async () => {
  const first = teammate().name.split(" ")[0]!;
  put(<RecordTasks record={crm.record("Castleford Homes")} canWrite />);
  const box = await screen.findByRole<HTMLInputElement>("combobox", { name: "Add a task" });
  write(box, `Ring @${first} tomorrow`, `Ring @${first}`.length);
  await screen.findByRole("listbox", { name: "People and records" });
  fireEvent.keyDown(box, { key: "Enter" });
  expect(box.value).toBe("Ring tomorrow");
  expect(box.selectionStart).toBe(5);
});
