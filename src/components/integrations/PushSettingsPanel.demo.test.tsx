/* PushSettingsPanel with the real lib/push in demo mode (tests run without
   Supabase): a local stand-in that never touches a server. */
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PushSettingsPanel } from "./PushSettingsPanel";
import { ToastProvider } from "../Toast";
import type { NotifyPrefs } from "../../data/types";

describe("PushSettingsPanel in demo mode", () => {
  it("switches on, sends a test (toasted), switches off", async () => {
    render(<ToastProvider><PushSettingsPanel notifyPrefs={{}} onSaveNotifyPrefs={() => {}} /></ToastProvider>);
    expect(screen.getByText("Demo")).toBeInTheDocument();
    const sw = screen.getByRole("switch", { name: "Push notifications on this device" });
    await waitFor(() => expect(sw).not.toBeDisabled());
    fireEvent.click(sw);
    await waitFor(() => expect(sw).toHaveAttribute("aria-checked", "true"));
    fireEvent.click(screen.getByRole("button", { name: "Send test" }));
    // jsdom has no Notification API: the demo says what would happen
    await waitFor(() => expect(screen.getAllByText("In the demo, your test notification would arrive on this device now.").length).toBeGreaterThan(0));
    fireEvent.click(sw);
    await waitFor(() => expect(sw).toHaveAttribute("aria-checked", "false"));
  });
  it("a task with a time: when to be reminded, there while \"due\" is on", () => {
    function Page() { const [p, set] = useState<NotifyPrefs>({ comment_push: false }); return <><PushSettingsPanel notifyPrefs={p} onSaveNotifyPrefs={set} /><output>{JSON.stringify(p)}</output></>; }
    render(<Page />);
    const when = () => screen.queryByLabelText("Tasks with a time") as HTMLSelectElement | null, saved = () => JSON.parse(document.querySelector("output")!.textContent!);
    expect(when()!.selectedOptions[0].textContent).toBe("At the time");
    for (const [value, label, kept] of [["30", "30 minutes before", 30], ["off", "Don't remind me", false], ["0", "At the time", 0]] as const) {
      fireEvent.change(when()!, { target: { value } });
      expect([when()!.selectedOptions[0].textContent, saved()]).toEqual([label, { comment_push: false, due_at: kept }]);
    }
    fireEvent.click(screen.getByRole("switch", { name: /^Due-date reminders/ }));
    expect(when()).toBeNull();
  });
});
