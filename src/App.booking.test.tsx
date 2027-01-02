/* 0070: a time somebody booked with you is in every Inbox of yours: the list, its count, All businesses, and Archived. (It has no task and
   no workspace, so nothing else lets it through.) */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import App from "./App";
import { AuthProvider } from "./auth/AuthProvider";
import { ToastProvider } from "./components/Toast";
import { store } from "./data/store";
import { loadAllChunks } from "./lib/lazyLoad";

beforeAll(loadAllChunks, 60_000);
const spies: { mockRestore: () => void }[] = [], track = <T extends { mockRestore: () => void }>(s: T): T => { spies.push(s); return s; };
afterEach(() => { spies.splice(0).forEach((s) => s.mockRestore()); localStorage.clear(); sessionStorage.clear(); window.history.replaceState(null, "", "/"); });

it("a booking is in the Inbox with its words, in one workspace and in all, and in Archived when it's put away", async () => {
  const words = "Gus Lee booked Tue 5 Jan, 10:00 (London time)";
  track(vi.spyOn(store, "listActivity")).mockResolvedValue([{ id: "b-1", taskId: null, taskTitle: "Say hello", kind: "booking", detail: words, createdAt: new Date().toISOString() }]);
  track(vi.spyOn(store, "archiveActivity")).mockResolvedValue(); track(vi.spyOn(store, "unarchiveActivity")).mockResolvedValue();
  window.history.replaceState(null, "", "/inbox"); render(<ToastProvider><AuthProvider><App /></AuthProvider></ToastProvider>);
  expect(await screen.findByText(words)).toBeInTheDocument();
  await waitFor(() => expect(within(screen.getByRole("navigation", { name: "Main" })).getByRole("button", { name: /^Inbox.*1/ })).toBeInTheDocument());
  fireEvent.click(screen.getByRole("button", { name: "All businesses" })); await waitFor(() => expect(screen.getByText(words)).toBeInTheDocument());
  fireEvent.click(screen.getByRole("button", { name: "Archive “Say hello”" })); await waitFor(() => expect(screen.queryByText(words)).toBeNull());
  fireEvent.click(within(await screen.findByRole("group", { name: "Show" })).getByRole("button", { name: /Archived/ }));
  expect(await screen.findByRole("button", { name: "Move “Say hello” back to Inbox" })).toBeInTheDocument();
});
