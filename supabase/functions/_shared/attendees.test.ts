// @vitest-environment node
import { describe, it, expect } from "vitest";
import { googleAttendees, microsoftAttendees } from "./attendees";
import { imageKind, photoHostAllowed, sizedGooglePhoto } from "./photoSource";

describe("meeting attendees", () => {
  it("Google: people only (no rooms), organiser first and once, declined marked", () => {
    expect(googleAttendees({
      attendees: [
        { email: "Ann@X.com", displayName: "Ann", responseStatus: "accepted" },
        { email: "room-1@resource.calendar.google.com", resource: true },
        { email: "bo@y.com", responseStatus: "declined" },
        { email: "org@x.com", organizer: true },
        { email: "not an address" },
      ],
      organizer: { email: "org@x.com", displayName: "Olu" },
    })).toEqual([
      { email: "org@x.com", name: "Olu", organizer: true },
      { email: "ann@x.com", name: "Ann" },
      { email: "bo@y.com", name: "", declined: true },
    ]);
  });
  it("Google: a group calendar organiser isn't a person; no attendees is []", () => {
    expect(googleAttendees({ organizer: { email: "abc@group.calendar.google.com" } })).toEqual([]);
    expect(googleAttendees({})).toEqual([]);
  });
  it("Outlook: emailAddress shape, resources out, organiser added", () => {
    expect(microsoftAttendees({
      attendees: [{ type: "required", emailAddress: { address: "Cy@z.io", name: "Cy" }, status: { response: "accepted" } }, { type: "resource", emailAddress: { address: "room@z.io" } }],
      organizer: { emailAddress: { address: "me@z.io", name: "Me" } },
    })).toEqual([{ email: "me@z.io", name: "Me", organizer: true }, { email: "cy@z.io", name: "Cy" }]);
  });
  it("caps at 50", () => {
    expect(googleAttendees({ attendees: Array.from({ length: 80 }, (_, i) => ({ email: `p${i}@x.com` })) })).toHaveLength(50);
  });
});

describe("photo sources", () => {
  it("only Google and LinkedIn photo hosts, over https", () => {
    expect(photoHostAllowed("https://lh3.googleusercontent.com/a/abc=s96-c")).toBe(true);
    expect(photoHostAllowed("https://media.licdn.com/dms/image/x")).toBe(true);
    expect(photoHostAllowed("http://lh3.googleusercontent.com/a")).toBe(false);
    expect(photoHostAllowed("https://evil.com/googleusercontent.com")).toBe(false);
    expect(photoHostAllowed("https://googleusercontent.com.evil.com/a")).toBe(false);
    expect(photoHostAllowed("https://user:pw@media.licdn.com/a")).toBe(false);
    expect(photoHostAllowed("https://169.254.169.254/latest")).toBe(false);
    expect(photoHostAllowed("https://script.googleusercontent.com/macros/x")).toBe(false);
    expect(photoHostAllowed("https://lh5.googleusercontent.com/a")).toBe(true);
  });
  it("asks Google for a sharper photo", () => {
    expect(sizedGooglePhoto("https://lh3.googleusercontent.com/a/abc=s96-c")).toBe("https://lh3.googleusercontent.com/a/abc=s400-c");
    expect(sizedGooglePhoto("https://lh3.googleusercontent.com/a/abc")).toBe("https://lh3.googleusercontent.com/a/abc");
  });
  it("knows an image by its bytes", () => {
    expect(imageKind(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toEqual({ type: "image/jpeg", ext: "jpg" });
    expect(imageKind(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toEqual({ type: "image/png", ext: "png" });
    expect(imageKind(new TextEncoder().encode("<svg onload=alert(1)>"))).toBeNull();
    expect(imageKind(new TextEncoder().encode("<!doctype html>"))).toBeNull();
  });
});
