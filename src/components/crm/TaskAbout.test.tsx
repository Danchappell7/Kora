/* "About" on a task's panel in Kanbo: each record it's for, as a link to it in the CRM. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AREA_EVENT } from "../../entryChunks";
import type { AboutRecord } from "../../lib/crmInKanbo";

const h = vi.hoisted(() => ({ about: {} as Record<string, unknown>, tell: null as ((id: string) => void) | null }));
vi.mock("../../lib/crmInKanbo", () => ({ taskAbout: async (id: string) => h.about[id] ?? null, onAbout: (f: (id: string) => void) => { h.tell = f; return () => { h.tell = null; }; } }));
import { TaskAbout } from "./TaskAbout";

const rec = (id: string, name: string, more: Partial<AboutRecord> = {}): AboutRecord => ({ id, name, logoUrl: null, slug: "companies", kind: "Company", ...more });
const task = (id: string) => ({ id, workspaceId: "w1" });
const crossed = vi.fn();
beforeEach(() => { h.about = {}; crossed.mockReset(); window.history.replaceState(null, "", "/tasks?task=t1"); window.addEventListener(AREA_EVENT, crossed); });
afterEach(() => { window.removeEventListener(AREA_EVENT, crossed); window.history.replaceState(null, "", "/"); });

describe("TaskAbout", () => {
  it("names each record and links to it, in the workspace the task's in", async () => {
    h.about.t1 = [rec("r1", "Harbour & Vale"), rec("r2", "Priya Shah", { slug: "people", kind: "Person" }), rec("r3", "")];
    render(<dl><TaskAbout task={task("t1")} /></dl>);
    const links = await screen.findAllByRole("link");
    expect(links.map((l) => [l.getAttribute("href"), l.title])).toEqual([
      ["/crm/o/companies/r1?ws=w1", "Company in the CRM"], ["/crm/o/people/r2?ws=w1", "Person in the CRM"], ["/crm/o/companies/r3?ws=w1", "Company in the CRM"],
    ]);
    expect(links[0]).toHaveAccessibleName("Harbour & Vale");
    expect(links[2]).toHaveAccessibleName("No name");
    expect(screen.getByText("About")).toBeInTheDocument();
  });

  it("goes there without a reload; a click for a new tab is the browser's", async () => {
    h.about.t1 = [rec("r1", "Harbour & Vale")];
    render(<dl><TaskAbout task={task("t1")} /></dl>);
    const link = await screen.findByRole("link", { name: "Harbour & Vale" });
    let left: boolean | null = null; // (did Kanbo leave it to the browser? jsdom has no tabs to open)
    const see = (e: Event) => { left = !e.defaultPrevented; e.preventDefault(); };
    window.addEventListener("click", see);
    fireEvent.click(link, { metaKey: true });
    window.removeEventListener("click", see);
    expect(left).toBe(true);
    expect(crossed).not.toHaveBeenCalled();
    expect(fireEvent.click(link)).toBe(false);
    expect(crossed).toHaveBeenCalledTimes(1);
    expect(window.location.pathname + window.location.search).toBe("/crm/o/companies/r1?ws=w1");
  });

  it("isn't there at all for a task about nothing (or nothing this person may open), or when it can't be read", async () => {
    h.about.t1 = [];
    const { container, rerender } = render(<dl><TaskAbout task={task("t1")} likely /></dl>);
    expect(screen.getByText("About")).toBeInTheDocument(); // (its place is kept while it's read: it's in the CRM's own project)
    await waitFor(() => expect(container.querySelector("dt")).toBeNull());
    rerender(<dl><TaskAbout task={task("t2")} /></dl>);
    expect(container.querySelector("dt")).toBeNull();
    await act(async () => {});
    expect(container.querySelector("dt")).toBeNull();
  });

  it("keeps a long list short until asked", async () => {
    h.about.t1 = Array.from({ length: 9 }, (_, i) => rec(`r${i}`, `Company ${i}`));
    render(<dl><TaskAbout task={task("t1")} /></dl>);
    expect(await screen.findAllByRole("link")).toHaveLength(6);
    fireEvent.click(screen.getByRole("button", { name: "+3 more" }));
    expect(screen.getAllByRole("link")).toHaveLength(9);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("the next of a repeating task, open before it knew what it's about, says so once it does", async () => {
    h.about.t1 = [];
    const { container } = render(<dl><TaskAbout task={task("t1")} /></dl>);
    await act(async () => {});
    expect(container.querySelector("dt")).toBeNull();
    h.about.t1 = [rec("r1", "Harbour & Vale")];
    act(() => h.tell!("someone-else"));
    await act(async () => {});
    expect(container.querySelector("dt")).toBeNull();
    act(() => h.tell!("t1"));
    expect(await screen.findByRole("link", { name: "Harbour & Vale" })).toBeInTheDocument();
  });

  it("a picture that won't load gives way to the letter", async () => {
    h.about.t1 = [rec("r1", "Harbour & Vale", { logoUrl: "https://x.example/logo.png" })];
    const { container } = render(<dl><TaskAbout task={task("t1")} /></dl>);
    await screen.findByRole("link");
    fireEvent.error(container.querySelector("img")!);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector(".kta-face")).toHaveTextContent("H");
  });
});
