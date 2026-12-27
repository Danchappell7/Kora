import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Interaction } from "../../../../supabase/functions/_shared/crm/types";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { OverlaysProvider } from "../../shell/overlays";
import { ThreadView } from "./ThreadView";
import { user } from "./testUser";

const theirs = (t: TestCrm, p: Partial<Interaction>): Interaction => {
  const ben = t.backend.bootSync(t.workspaceId).members.find((m) => m.id !== t.backend.bootSync(t.workspaceId).me.id)!;
  return { id: "x1", workspaceId: t.workspaceId, kind: "email", at: "2026-03-02T10:00:00.000Z", title: null, direction: "in", participants: [{ email: "ann@acme.test", name: "Ann Lee" }], recordIds: [], userId: ben.id, share: "metadata", mailboxId: "theirs", threadId: "t", messageId: null, endsAt: null, ...p } as Interaction;
};
const show = (t: TestCrm, i: Interaction) => render(<OverlaysProvider idle={false}><ThreadView interaction={i} /></OverlaysProvider>, { wrapper: t.Wrapper });

describe("a teammate's email", () => {
  it("shared as details only: who and when, no subject, nothing fetched, and a way to ask", async () => {
    const t = makeTestCrm(), thread = vi.spyOn(t.backend, "thread"), ask = vi.spyOn(t.backend, "requestAccess").mockResolvedValue(undefined);
    show(t, theirs(t, {}));
    expect(await screen.findByText(/Ann Lee/)).toBeInTheDocument();
    expect(thread).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Ask for access" }));
    await waitFor(() => expect(ask).toHaveBeenCalledWith("x1"));
    expect(screen.queryByRole("button", { name: "Ask for access" })).toBeNull();
  });
  it("shared with its subject: the subject shows, the text still doesn't", async () => {
    const t = makeTestCrm(), thread = vi.spyOn(t.backend, "thread");
    show(t, theirs(t, { share: "subject", title: "Renewal terms" }));
    expect((await screen.findAllByText("Renewal terms")).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Ask for access" })).toBeInTheDocument();
    expect(thread).not.toHaveBeenCalled();
  });
  it("shared in full: read live, and a script in it can't run", async () => {
    const t = makeTestCrm();
    vi.spyOn(t.backend, "thread").mockResolvedValue([{ id: "m1", from: { email: "ann@acme.test", name: "Ann Lee" }, to: [], cc: [], at: "2026-03-02T10:00:00.000Z", subject: "Renewal terms", text: "Hi", html: "<p>Hi</p><script>window.hacked=1</script>", attachments: [] }] as never);
    const { container } = show(t, theirs(t, { share: "full", title: "Renewal terms" }));
    const frame = await waitFor(() => { const f = container.querySelector("iframe"); expect(f).not.toBeNull(); return f!; });
    expect(frame.getAttribute("sandbox")).not.toContain("allow-scripts");
    expect(frame.getAttribute("srcdoc")).not.toContain("window.hacked");
  });
});
