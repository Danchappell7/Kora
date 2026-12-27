// @vitest-environment node
/* api/logo.js: the picture a company's website goes by, fetched by our own server. */
import { afterEach, describe, expect, it, vi } from "vitest";
// @ts-ignore -- plain JavaScript (no type declarations); Vercel runs it as it is
import { GET } from "../../api/logo.js";

const png = () => new Response(new Uint8Array([137, 80, 78, 71]), { headers: { "Content-Type": "image/png" } });
const ask = (domain: string, headers: Record<string, string> = {}): Promise<Response> =>
  GET(new Request(`https://www.kanbo.co.uk/api/logo?domain=${encodeURIComponent(domain)}`, { headers }));
/** the outside services, answering in turn; the addresses asked */
function services(...answers: (() => Response | Promise<Response>)[]) {
  const asked: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => { expect(init.redirect).toBe("error"); asked.push(url); return answers[asked.length - 1]!(); }));
  return asked;
}
const gone = () => new Response("x", { status: 404, headers: { "Content-Type": "image/png" } });
afterEach(() => vi.unstubAllGlobals());

describe("GET /api/logo", () => {
  it("gives the picture, for the CDN to keep a month and the browser a week", async () => {
    const asked = services(png), res = await ask("Stripe.com");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("cache-control")).toBe("public, max-age=604800, s-maxage=2592000, stale-while-revalidate=2592000");
    expect([...new Uint8Array(await res.arrayBuffer())]).toEqual([137, 80, 78, 71]);
    expect(asked).toHaveLength(1);
    expect(new URL(asked[0]!).host).toBe("t1.gstatic.com");
    expect(new URL(asked[0]!).searchParams.get("url")).toBe("https://stripe.com");
  });
  it("asks the next way when one has none, or can't answer", async () => {
    for (const no of [gone, () => new Response("busy", { status: 429 }), () => Promise.reject(new Error("timed out"))]) {
      const asked = services(no, no, png);
      expect((await ask("acme.co.uk")).status).toBe(200);
      expect(asked.slice(0, 2).map((a) => new URL(a).searchParams.get("url"))).toEqual(["https://acme.co.uk", "http://acme.co.uk"]);
      expect(asked[2]).toBe("https://icons.duckduckgo.com/ip3/acme.co.uk.ico");
    }
  });
  it("says there's none for a day, and never keeps a failure", async () => {
    services(gone, gone, gone);
    const none = await ask("acme.co.uk");
    expect([none.status, none.headers.get("cache-control")]).toEqual([404, "public, max-age=86400, s-maxage=86400"]);
    services(gone, () => new Response("oops", { status: 500 }), gone);
    const failed = await ask("acme.co.uk");
    expect([failed.status, failed.headers.get("cache-control")]).toEqual([503, "no-store"]);
  });
  it("hands on only small bitmaps: no page, no SVG, nothing huge or empty", async () => {
    const as = (type: string, body: BodyInit) => () => new Response(body, { headers: { "Content-Type": type } });
    for (const odd of [as("text/html", "<script>1</script>"), as("image/svg+xml", "<svg/>"), as("image/png", new Uint8Array(200_001)), as("image/png", "")]) {
      services(odd, odd, odd);
      expect((await ask("acme.co.uk")).status).toBe(404);
    }
  });
  it("asks nobody about anything but a public website's name", async () => {
    const asked = services();
    for (const no of ["", "localhost", "127.0.0.1", "0x7f.1", "[::1]", "2130706433", "acme.com/path", "acme.com:8080", "me@acme.com", "acme.com?x=1", "acme.com#x", "acme .com", "acme.com%2f..", "-acme.com", "acme..com", "acme.c", `${"a".repeat(250)}.com`]) {
      expect([no, (await ask(no)).status]).toEqual([no, 400]);
    }
    expect((await GET(new Request("https://www.kanbo.co.uk/api/logo"))).status).toBe(400);
    expect(asked).toEqual([]);
  });
  it("spells an accented name the way the web does", async () => {
    const asked = services(png);
    expect((await ask("café.fr")).status).toBe(200);
    expect(asked[0]).toContain("url=https://xn--caf-dma.fr&");
  });
  it("isn't there for other websites to use", async () => {
    const asked = services(png, png);
    expect((await ask("acme.com", { "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
    expect(asked).toEqual([]);
    expect((await ask("acme.com", { "Sec-Fetch-Site": "same-origin" })).status).toBe(200);
  });
});
