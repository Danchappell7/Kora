/* The calendar in the command menu, wired through the whole app in demo mode: an event, a day by its name and a command each open the Calendar
   at that, from Today. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import App from "./App";
import { AuthProvider } from "./auth/AuthProvider";
import { ToastProvider } from "./components/Toast";
import { loadAllChunks } from "./lib/lazyLoad";

beforeAll(loadAllChunks, 60_000);
afterEach(() => { cleanup(); localStorage.clear(); sessionStorage.clear(); window.history.replaceState(null, "", "/"); });

const boot = async () => { render(<ToastProvider><AuthProvider><App /></AuthProvider></ToastProvider>); await waitFor(() => expect(screen.getByRole("navigation", { name: "Main" })).toBeInTheDocument()); };
const menu = async (words: string) => { fireEvent.keyDown(document.body, { key: "/" }); fireEvent.change(await screen.findByRole("combobox", { name: "Search or ask Kanbo" }), { target: { value: words } }); };
const row = async (name: RegExp) => (await screen.findAllByRole("option", { name }, { timeout: 4000 }))[0], pick = async (name: RegExp) => { const r = await row(name); await act(async () => { fireEvent.click(r); }); };
const month = () => document.querySelector(".kcal h2")?.textContent;

describe("App · the calendar in the command menu", () => {
  it("an event by its words: the Calendar, with it open", async () => {
    await boot(); await menu("swimming"); const r = await row(/^Swimming lessons, event/); expect(within(screen.getByRole("listbox")).getByRole("group", { name: "Events" })).toContainElement(r); await act(async () => { fireEvent.click(r); });
    await waitFor(() => expect(window.location.pathname).toBe("/calendar")); await waitFor(() => expect(within(document.querySelector<HTMLElement>(".kcal-detail")!).getByDisplayValue("Swimming lessons")).toBeTruthy(), { timeout: 4000 });
  });
  it("a day by its name: the Calendar at that day", async () => { await boot(); await menu("12 march 2028"); await pick(/^Sunday 12 March 2028 in Calendar/); await waitFor(() => expect(month()).toMatch(/March 2028/), { timeout: 4000 }); });
  it("New event: its form; and there, \"/\" opens the menu with the events first", async () => {
    await boot(); await menu("new event"); await pick(/^New event/); await waitFor(() => expect(screen.getByPlaceholderText(/^What is it/)).toBeTruthy(), { timeout: 4000 }); await act(async () => { fireEvent.keyDown(document.activeElement!, { key: "Escape" }); });
    await menu("review"); const r = await row(/^Design review, event/); const all = screen.getAllByRole("option"); expect(all.indexOf(r)).toBe(1);
  });
});
