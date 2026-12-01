// ============================================================
// KANBO — is the sender who they say they are? [O3]
//
// failed: DMARC failed (checked first: a DMARC fail means no aligned DKIM or
// SPF passed, whatever else the verdict says).
// confirmed: DMARC passed, or DKIM passed FOR THE FROM DOMAIN. A DKIM pass
// only says some valid signature was found, from any domain, so it confirms
// only when we know whose signature it was: a verdict that names its d=
// domain, aligned with the From domain; or a bare "pass" on a message whose
// every DKIM-Signature header is the From domain's (only when the headers came
// as a complete list, so none can be hiding behind another).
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
 * The d= domain of every DKIM-Signature header, or null when we can't be sure we saw them all:
 * only a list of { name, value } (each header its own entry) or an object whose value is an array.
 * A single string under an object key may be one of several that were collapsed, so it doesn't count.
 */
export function dkimSigners(headers: unknown): string[] | null {
  const values: string[] = [];
  if (Array.isArray(headers)) {
    for (const x of headers) {
      const o = x as { name?: unknown; value?: unknown };
      if (typeof o?.name === "string" && o.name.trim().toLowerCase() === "dkim-signature") values.push(String(o.value ?? ""));
    }
  } else if (headers && typeof headers === "object") {
    for (const [k, v] of Object.entries(headers as Record<string, unknown>)) {
      if (k.trim().toLowerCase() !== "dkim-signature") continue;
      if (!Array.isArray(v)) return null;
      values.push(...v.map((x) => String(x ?? "")));
    }
  } else {
    return null;
  }
  return values.map((s) => (s.match(/(?:^|;)\s*d\s*=\s*([^;\s]+)/i)?.[1] ?? "").toLowerCase());
}

export function senderTrust(auth: unknown, fromDomain: string | null = null, headers: unknown = null): Trust {
  const a = (auth && typeof auth === "object" ? auth : {}) as Record<string, unknown>;
  const from = fromDomain ? fromDomain.trim().toLowerCase() : null;
  const dkim = verdicts(a.dkim);
  const dmarc = verdicts(a.dmarc);
  if (dmarc.some((x) => x.result === "fail")) return "failed";
  if (dmarc.some((x) => x.result === "pass")) return "confirmed";
  if (!from) return "unconfirmed";
  if (dkim.some((x) => x.result === "pass" && x.domain !== null && aligned(x.domain, from))) return "confirmed";
  if (dkim.some((x) => x.result === "pass" && x.domain === null)) {
    const signers = dkimSigners(headers);
    if (signers && signers.length > 0 && signers.every((d) => d !== "" && aligned(d, from))) return "confirmed";
  }
  return "unconfirmed";
}
