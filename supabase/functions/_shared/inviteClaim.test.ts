// @vitest-environment node
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { newClaim, withClaim } from "./inviteClaim.ts";
import { tokenLink } from "./email.ts";

describe("the secret in an invitation's link", () => {
  it("is 43 characters, another one each time, and its digest is the one the database works out", async () => {
    const all = await Promise.all(Array.from({ length: 50 }, newClaim));
    expect(new Set(all.map((c) => c.token)).size).toBe(50);
    for (const c of all) { expect(c.token).toMatch(/^[A-Za-z0-9_-]{43}$/); expect(c.hash).toBe(createHash("sha256").update(c.token).digest("hex")); }
  });
  it("goes on the end of a link, and a link without one is the same link", () => {
    expect(withClaim(tokenLink("https://www.kanbo.example", "h", "invite"), "abc")).toBe("https://www.kanbo.example/?token_hash=h&type=invite&claim=abc");
    expect(withClaim("https://www.kanbo.example", "abc")).toBe("https://www.kanbo.example/?claim=abc");
    expect(withClaim("https://www.kanbo.example", null)).toBe("https://www.kanbo.example");
  });
});
