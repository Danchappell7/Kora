/* ============================================================
   GET /api/logo?domain=acme.com: the picture a company's website goes by, for
   beside its name in the CRM (src/crm/kit/atoms.tsx).

   Kanbo's own server asks for it, so that nobody's browser hands the companies
   they deal with to an outside service: that service sees Kanbo ask about a
   website, never who for.

   Only the two fixed hosts below are ever fetched, never the website itself.
   What comes back is a small bitmap or nothing: never a page, never an SVG
   (which can carry script). Kept by the CDN for a month.

   Plain JavaScript on purpose: Vercel runs this file as it stands.
   ============================================================ */
export const config = { maxDuration: 10 };

const google = (site) => `https://t1.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=${site}&size=128`;
const SOURCES = [
  (host) => google(`https://${host}`),
  (host) => google(`http://${host}`), // (it knows some sites by only one of the two)
  (host) => `https://icons.duckduckgo.com/ip3/${host}.ico`,
];
const PICTURES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/x-icon", "image/vnd.microsoft.icon"]);
const MOST_BYTES = 200_000, WAIT_MS = 3000;
const DAY = 86_400;

/** A public website's name, or null: no paths or ports, no IP addresses, no names without a dot. */
function hostOf(raw) {
  if (!raw || raw.length > 253 || /[\s/?#@:\\%]/.test(raw)) return null;
  let host;
  try { host = new URL(`http://${raw}`).hostname; } catch { return null; } // (also spells café.fr the way the web does)
  return /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/.test(host) ? host : null;
}

/** The picture at an address, null if there isn't one there, or a throw when it can't be asked. */
async function pictureAt(address) {
  const res = await fetch(address, { redirect: "error", signal: AbortSignal.timeout(WAIT_MS) });
  const type = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (!res.ok || !PICTURES.has(type)) {
    await res.body?.cancel();
    if (res.status === 429 || res.status >= 500) throw new Error(`answered ${res.status}`);
    return null;
  }
  const body = await res.arrayBuffer();
  return body.byteLength && body.byteLength <= MOST_BYTES ? { type, body } : null;
}

const nothing = (status, keep) => new Response(null, { status, headers: { "Cache-Control": keep } });

export async function GET(request) {
  // for Kanbo's own pages, not other people's websites
  if (request.headers.get("sec-fetch-site") === "cross-site") return nothing(403, "no-store");
  const host = hostOf(new URL(request.url, "http://localhost").searchParams.get("domain"));
  if (!host) return nothing(400, "no-store");

  let trouble = false;
  for (const source of SOURCES) {
    try {
      const found = await pictureAt(source(host));
      if (found) {
        return new Response(found.body, { headers: {
          "Content-Type": found.type,
          "Cache-Control": `public, max-age=${7 * DAY}, s-maxage=${30 * DAY}, stale-while-revalidate=${30 * DAY}`,
          "Cross-Origin-Resource-Policy": "same-origin",
        } });
      }
    } catch { trouble = true; }
  }
  // none: asked again tomorrow. When it couldn't be asked, the next look tries again
  return trouble ? nothing(503, "no-store") : nothing(404, `public, max-age=${DAY}, s-maxage=${DAY}`);
}
