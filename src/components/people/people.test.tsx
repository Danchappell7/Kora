import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { EventFaces, PeopleFacesProvider, facesFor, type FacePerson } from "./EventFaces";
import { PhotoPrompt } from "./PhotoPrompt";
import { isNewAccount, photoSnoozed, snoozePhoto } from "../../lib/profilePhoto";
import { cleanAttendees } from "../../data/store";

const people: FacePerson[] = [
  { email: "ann@team.co", name: "Ann Lee", avatarUrl: "https://x.supabase.co/storage/v1/object/public/avatars/a.jpg" },
  { email: "bo@team.co", name: "Bo Diaz", avatarUrl: null },
  { email: "cy@team.co", name: "Cy Moss", avatarUrl: null },
  { email: "di@team.co", name: "Di Park", avatarUrl: null },
];
const known = new Map(people.map((p) => [p.email, p]));

describe("faces on a meeting", () => {
  it("shows up to three teammates, organiser first, and counts everyone else", () => {
    const r = facesFor([
      { email: "ANN@team.co", name: "", organizer: true }, { email: "guest@out.io", name: "Guest" },
      { email: "bo@team.co", name: "" }, { email: "cy@team.co", name: "" }, { email: "di@team.co", name: "" },
    ], known);
    expect(r.faces.map((f) => f.email)).toEqual(["ann@team.co", "bo@team.co", "cy@team.co"]);
    expect(r.more).toBe(2);
  });
  it("only you in it (your own gym slot): no faces; you and a teammate: both", () => {
    expect(facesFor([{ email: "ann@team.co", name: "" }, { email: "x@out.io", name: "" }], known, 3, "ann@team.co").faces).toEqual([]);
    expect(facesFor([{ email: "ann@team.co", name: "" }, { email: "bo@team.co", name: "" }], known, 3, "ann@team.co").faces.map((f) => f.email)).toEqual(["ann@team.co", "bo@team.co"]);
  });
  it("no teammates in it: no faces at all; declined guests don't count", () => {
    expect(facesFor([{ email: "x@out.io", name: "" }], known)).toEqual({ faces: [], more: 0, names: [] });
    expect(facesFor([{ email: "ann@team.co", name: "" }, { email: "bo@team.co", name: "", declined: true }], known).faces.map((f) => f.email)).toEqual(["ann@team.co"]);
  });
  it("renders photos, initials for teammates without one, +N, and a spoken list", () => {
    render(<PeopleFacesProvider people={people}><EventFaces attendees={[
      { email: "ann@team.co", name: "" }, { email: "bo@team.co", name: "" }, { email: "g1@out.io", name: "Gil" }, { email: "g2@out.io", name: "" },
    ]} /></PeopleFacesProvider>);
    const faces = screen.getByRole("img", { name: /^With Ann Lee, Bo Diaz, Gil, g2@out\.io$/ });
    expect(faces.querySelector("img")?.getAttribute("src")).toContain("/avatars/a.jpg");
    expect(faces.textContent).toContain("B");
    expect(faces.textContent).toContain("+2");
  });
  it("the server's attendees are reshaped before anything shows them", () => {
    expect(cleanAttendees([{ email: " Ann@Team.co ", name: 5, organizer: true }, { email: "nope" }, null, { email: "bo@team.co", name: "Bo", declined: true }]))
      .toEqual([{ email: "ann@team.co", name: "", organizer: true }, { email: "bo@team.co", name: "Bo", declined: true }]);
  });
});

describe("Add your photo", () => {
  beforeEach(() => { localStorage.clear(); });
  it("a new account can't put it off; anyone else can, for a day", () => {
    const now = Date.parse("2026-12-01T12:00:00Z");
    expect(isNewAccount("2026-11-30T12:00:00Z", now)).toBe(true);
    expect(isNewAccount("2026-11-20T12:00:00Z", now)).toBe(false);
    expect(isNewAccount(undefined, now)).toBe(false);
    expect(photoSnoozed("u1", now)).toBe(false);
    snoozePhoto("u1", now);
    expect(photoSnoozed("u1", now + 3_600_000)).toBe(true);
    expect(photoSnoozed("u1", now + 86_400_001)).toBe(false);
    expect(photoSnoozed("u2", now)).toBe(false);
  });
  it("offers upload (Google and LinkedIn only when on offer), checks the file, and has no Later when required", async () => {
    const onUpload = vi.fn(async () => {});
    const onSignOut = vi.fn();
    const { rerender } = render(<PhotoPrompt open required firstName="Sam" onUpload={onUpload} onSet={vi.fn()} onLater={vi.fn()} onSignOut={onSignOut} />);
    expect(screen.getByRole("heading", { name: "Sam, add your photo" })).toBeInTheDocument();
    // required: no close button that does nothing, but a way out
    expect(screen.queryByRole("button", { name: /^Close/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(onSignOut).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Upload a photo" })).toBeInTheDocument();
    // the demo (no backend) offers neither Google nor LinkedIn
    await waitFor(() => expect(screen.queryByRole("button", { name: /Google/ })).not.toBeInTheDocument());
    expect(screen.queryByRole("button", { name: "Later" })).not.toBeInTheDocument();
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(["<svg/>"], "x.svg", { type: "image/svg+xml" })] } });
    expect(await screen.findByRole("alert")).toHaveTextContent("Choose a JPG, PNG, WebP or GIF picture.");
    fireEvent.change(input, { target: { files: [new File([new Uint8Array([0xff, 0xd8, 0xff])], "me.jpg", { type: "image/jpeg" })] } });
    await waitFor(() => expect(onUpload).toHaveBeenCalledTimes(1));
    const onLater = vi.fn();
    rerender(<PhotoPrompt open required={false} firstName="" onUpload={onUpload} onSet={vi.fn()} onLater={onLater} />);
    fireEvent.click(screen.getByRole("button", { name: "Later" }));
    expect(onLater).toHaveBeenCalled();
  });
});
