// ============================================================
// KANBO — is the sender who they say they are? [O3]
//
// failed: DMARC failed (checked first: a DMARC fail means no aligned DKIM or
// SPF passed, whatever else the verdict says).
// confirmed: DMARC passed (for the From domain itself, when the verdict names
// a domain), or DKIM passed FOR THE FROM DOMAIN. A DKIM pass only says some
// valid signature was found, from any domain, so it confirms only when we
// know whose signature it was: a verdict that names its d= domain, aligned
// with the From domain; or a bare "pass" on a message with exactly one
// DKIM-Signature header, the From domain's (or several, every one the From
// domain's, with one verdict for each), only when the headers came as a
// complete list, so none can be hiding behind another. A signature with no
// d= tag, or more than one, is nobody's.
// Never confirmed: a complete header list with more than one From header.
// Everything else (gray, none, unknown, processing failed, a bare pass we
// can't place, nothing at all) is unconfirmed: "gray" never confirms. Pure.
// ============================================================
export type Trust = "confirmed" | "unconfirmed" | "failed";

type Verdict = { result: string; domain: string | null };
function verdicts(v: unknown): Verdict[] {
  if (v == null) return [];
  if (typeof v === "string") return [{ result: v.trim().toLowerCase(), domain: null }];
  if (Array.isArray(v)) return v.flatMap(verdicts);
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    const r = o.result ?? o.status ?? o.verdict;
    const d = o.domain ?? o.d;
    return typeof r === "string" ? [{ result: r.trim().toLowerCase(), domain: typeof d === "string" && d.trim() ? d.trim().toLowerCase() : null }] : [];
  }
  return [];
}

/** Relaxed alignment: the same domain, or one inside the other. Both must be known. */
function aligned(d: string, from: string): boolean {
  const a = d.replace(/^\.+|\.+$/g, ""), f = from.replace(/^\.+|\.+$/g, "");
  if (!a.includes(".") || !f.includes(".")) return false;
  return a === f || f.endsWith(`.${a}`) || a.endsWith(`.${f}`);
}

/**
 * Every value of one header (name in lower case), or null when we can't be sure we saw them all:
 * only a list of { name, value } (each header its own entry) or an object whose value is an array.
 * A single string under an object key may be one of several that were collapsed, so it doesn't count,
 * and neither does a list with an entry we can't read.
 */
function headerValues(headers: unknown, name: string): string[] | null {
  const values: string[] = [];
  if (Array.isArray(headers)) {
    for (const x of headers) {
      const o = x as { name?: unknown; value?: unknown };
      if (typeof o?.name !== "string") return null;
      if (o.name.trim().toLowerCase() === name) values.push(String(o.value ?? ""));
    }
    return values;
  }
  if (headers && typeof headers === "object") {
    for (const [k, v] of Object.entries(headers as Record<string, unknown>)) {
      if (k.trim().toLowerCase() !== name) continue;
      if (!Array.isArray(v)) return null;
      values.push(...v.map((x) => String(x ?? "")));
    }
    return values;
  }
  return null;
}

/**
 * The d= domain of every DKIM-Signature header ("" for a signature with no d= tag or more than one:
 * it is nobody's), or null when we can't be sure we saw them all (headerValues).
 */
export function dkimSigners(headers: unknown): string[] | null {
  const values = headerValues(headers, "dkim-signature");
  if (!values) return null;
  return values.map((s) => {
    const ds = [...s.matchAll(/(?:^|;)\s*d\s*=\s*([^;\s]*)/gi)].map((m) => m[1].toLowerCase());
    return ds.length === 1 ? ds[0] : "";
  });
}

const bare = (d: string) => d.trim().toLowerCase().replace(/^\.+|\.+$/g, "");

export function senderTrust(auth: unknown, fromDomain: string | null = null, headers: unknown = null): Trust {
  const a = (auth && typeof auth === "object" ? auth : {}) as Record<string, unknown>;
  const from = fromDomain ? bare(fromDomain) || null : null;
  const dkim = verdicts(a.dkim);
  const dmarc = verdicts(a.dmarc);
  if (dmarc.some((x) => x.result === "fail")) return "failed";
  // two From headers: which one was checked? never confirmed
  const froms = headerValues(headers, "from");
  if (froms && froms.length > 1) return "unconfirmed";
  const dmarcPass = dmarc.filter((x) => x.result === "pass");
  if (dmarcPass.length && dmarcPass.every((x) => x.domain === null || (from !== null && bare(x.domain) === from))) return "confirmed";
  if (!from) return "unconfirmed";
  if (dkim.some((x) => x.result === "pass" && x.domain !== null && aligned(x.domain, from))) return "confirmed";
  if (dkim.some((x) => x.result === "pass" && x.domain === null)) {
    const signers = dkimSigners(headers);
    if (signers && signers.length > 0 && signers.every((d) => d !== "" && aligned(d, from))
        && (signers.length === 1 || dkim.length === signers.length)) return "confirmed";
  }
  return "unconfirmed";
}
