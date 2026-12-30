// The token in every email. It can't be called back once it's sent, so the
// first test holds its exact shape: if that one fails, links already in
// people's mailboxes have stopped working.
import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { choicesUrl, clickUrl, linkToken, openUrl, readLinkToken, unsubscribeUrl } from "./links";

const KEY = "5f1c0b7a9d3e4c2f8a6b1d0e7c9f3a5b2e4d6c8f0a1b3c5d7e9f0a2b4c6d8e0f";

describe("the token", () => {
  it("is what it has always been", async () => {
    // worked out with openssl: printf '1.1' | openssl dgst -sha256 -hmac k -binary | head -c 18 | base64 | tr '+/' '-_'
    expect(await linkToken("k", 1, 1)).toBe("1-1-Zx6xumf7S0l3yct4-XjcQDrK");
    expect(await linkToken(KEY, 42, 123456789)).toBe("16-21i3v9-V5g446wgoMQ64DtmFXgM8kkV");
  });

  it("comes back as the same two numbers, from none to the largest there are", async () => {
    for (const [campaign, contact] of [[0, 1], [1, 0], [0, 0], [42, 123456789], [2_147_483_647, Number.MAX_SAFE_INTEGER]]) {
      const token = await linkToken(KEY, campaign, contact);
      expect(token).toMatch(/^[0-9a-z]+-[0-9a-z]+-[\w-]{24}$/);
      expect(await readLinkToken(KEY, token)).toEqual({ campaign, contact });
    }
  });

  it("means nothing once a single character is different, missing or added", async () => {
    const token = await linkToken(KEY, 42, 123456789);
    for (let i = 0; i < token.length; i++) {
      for (const c of ["a", "Z", "0", "-", "_"]) if (c !== token[i]) expect(await readLinkToken(KEY, token.slice(0, i) + c + token.slice(i + 1)), `${c} at ${i}`).toBeNull();
      expect(await readLinkToken(KEY, token.slice(0, i)), `cut at ${i}`).toBeNull();
      expect(await readLinkToken(KEY, token.slice(0, i) + token.slice(i + 1)), `without ${i}`).toBeNull();
    }
    for (const bad of [`${token}a`, ` ${token}`, `${token}\n`, token.toUpperCase(), token.toLowerCase(), "", "-", "--", "0-0-", "null"]) expect(await readLinkToken(KEY, bad), JSON.stringify(bad)).toBeNull();
  });

  it("is still read when a mail app left its last dash or underscore out of the link", async () => {
    const seen = new Set<string>();
    for (let contact = 1; seen.size < 2; contact++) {
      const token = await linkToken(KEY, 42, contact), end = token.slice(-1);
      if (end !== "-" && end !== "_") continue;
      seen.add(end);
      expect(await readLinkToken(KEY, token.slice(0, -1))).toEqual({ campaign: 42, contact });
      expect(await readLinkToken(KEY, token.slice(0, -2))).toBeNull();
      expect(await readLinkToken(KEY, token.slice(0, -1) + (end === "-" ? "_" : "-"))).toBeNull();
    }
  });

  it("doesn't let somebody put another person's or campaign's number in front of their own signature", async () => {
    const [mine, theirs] = [await linkToken(KEY, 42, 7), await linkToken(KEY, 42, 8)].map((t) => t.split("-"));
    expect(await readLinkToken(KEY, [theirs[0], theirs[1], mine.slice(2).join("-")].join("-"))).toBeNull();
    expect(await readLinkToken(KEY, ["17", mine[1], mine.slice(2).join("-")].join("-"))).toBeNull();
    // "4.27" and "42.7" have the same digits
    expect((await linkToken(KEY, 4, 27)).slice(-24)).not.toBe((await linkToken(KEY, 42, 7)).slice(-24));
  });

  it("has one spelling only: numbers with noughts in front, or too large, aren't ours even when they're signed", async () => {
    const [c, k, ...s] = (await linkToken(KEY, 1, 1)).split("-");
    expect(await readLinkToken(KEY, `0${c}-${k}-${s.join("-")}`)).toBeNull();
    expect(await readLinkToken(KEY, `${c}-0${k}-${s.join("-")}`)).toBeNull();
    for (const [campaign, contact] of [[2_147_483_648, 1], [1, 2 ** 53]]) {
      const mac = createHmac("sha256", KEY).update(`${campaign}.${contact}`).digest().subarray(0, 18).toString("base64url");
      expect(await readLinkToken(KEY, `${campaign.toString(36)}-${contact.toString(36)}-${mac}`)).toBeNull();
    }
  });

  it("isn't ours when another key signed it", async () => {
    expect(await readLinkToken(`${KEY}x`, await linkToken(KEY, 42, 7))).toBeNull();
    expect(await readLinkToken(KEY, await linkToken(`${KEY} `, 42, 7))).toBeNull();
  });

  it("stops everything rather than sign, or judge, without a key", async () => {
    await expect(linkToken("", 42, 7)).rejects.toThrow("no key");
    await expect(readLinkToken("", await linkToken(KEY, 42, 7))).rejects.toThrow("no key");       // "not ours" would tell everybody their link is broken
    for (const [campaign, contact] of [[-1, 1], [1.5, 1], [1, -1], [NaN, 1], [1, 2 ** 53], [2 ** 31, 1]]) await expect(linkToken(KEY, campaign, contact)).rejects.toThrow(RangeError);
  });
});

it("makes the four addresses", () => {
  expect(unsubscribeUrl("links.example", "a-b-c")).toBe("https://links.example/e/u/a-b-c");
  expect(openUrl("links.example", "a-b-c")).toBe("https://links.example/e/o/a-b-c.gif");
  expect(clickUrl("links.example", "a-b-c", 3)).toBe("https://links.example/e/c/a-b-c/3");
  expect(choicesUrl("https://www.kanbo.co.uk", "a-b-c")).toBe("https://www.kanbo.co.uk/unsubscribe?m=a-b-c");
});
