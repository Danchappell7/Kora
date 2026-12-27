import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { addressIn, UnsubscribePage, unsubscribeToken } from "./UnsubscribePage";

/** As the server signs them: base64url of [workspace, address], a dot, the signature. */
const linkTo = (email: string) => `${btoa(JSON.stringify(["3f0e6a52-8a1c-4c55-9b1e-0d6f7a1b2c3d", email])).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}.${"s".repeat(24)}`;
const token = linkTo("ada@example.com");
const answer = (status: number, body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status }));

describe("the unsubscribe page", () => {
  beforeEach(() => { vi.stubEnv("VITE_SUPABASE_URL", "https://db.test"); });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it("asks before it does anything, and names the address", async () => {
    const fetch = answer(200, { ok: true, email: "ada@example.com" });
    vi.stubGlobal("fetch", fetch);
    render(<UnsubscribePage token={token} />);
    expect(screen.getByRole("heading", { name: "Stop these emails?" })).toBeTruthy();
    expect(screen.getByText("ada@example.com")).toBeTruthy();
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Unsubscribe" }));
    const done = await screen.findByRole("heading", { name: "You're unsubscribed" });
    await waitFor(() => expect(document.activeElement).toBe(done));
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://db.test/functions/v1/crm?action=unsubscribe");
    expect(JSON.parse(String(init.body))).toEqual({ token });
  });

  it("offers another try when it didn't go through, and says when the link is no good", async () => {
    vi.stubGlobal("fetch", answer(500, {}));
    const { unmount } = render(<UnsubscribePage token={token} />);
    fireEvent.click(screen.getByRole("button", { name: "Unsubscribe" }));
    await screen.findByRole("heading", { name: "That didn't go through" });
    vi.stubGlobal("fetch", answer(200, { ok: true }));
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByRole("heading", { name: "You're unsubscribed" });
    unmount();
    vi.stubGlobal("fetch", answer(400, { error: "CRM_INVALID" }));
    render(<UnsubscribePage token={token} />);
    fireEvent.click(screen.getByRole("button", { name: "Unsubscribe" }));
    await screen.findByRole("heading", { name: "This link doesn't work" });
  });

  it("has nothing to press without a token", () => {
    render(<UnsubscribePage token="" />);
    expect(screen.getByRole("heading", { name: "This link doesn't work" })).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    expect(unsubscribeToken("?t=abc.def")).toBe("abc.def");
  });

  it("shows the whole address, whatever's in it, or none at all", () => {
    for (const email of ["o'brien@example.com", "ada+news@mail.example.co.uk", "a,b|c@example.com"]) expect(addressIn(linkTo(email))).toBe(email);
    for (const bad of ["nope", "", ".", token.slice(0, 30), linkTo("not an address"), `${btoa("{}")}.x`]) expect(addressIn(bad)).toBeNull();
  });
});
