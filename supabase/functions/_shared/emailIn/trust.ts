// ============================================================
// KANBO — is the sender who they say they are? [O3]
//
// confirmed: DKIM passed for the From domain, or DMARC passed. failed: DMARC
// failed and nothing confirmed it. Everything else (gray, none, unknown,
// processing failed, nothing at all) is unconfirmed: "gray" alone never
// confirms anything. Pure.
// ============================================================
export type Trust = "confirmed" | "unconfirmed" | "failed";

type Verdict = { result: string; domain: string | null };
function verdicts(v: unknown): Verdict[] {
  if (v == null) return [];
  if (typeof v === "string") return [{ result: v.toLowerCase(), domain: null }];
  if (Array.isArray(v)) return v.flatMap(verdicts);
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    const r = o.result ?? o.status ?? o.verdict;
    const d = o.domain ?? o.d;
    return typeof r === "string" ? [{ result: r.toLowerCase(), domain: typeof d === "string" ? d.toLowerCase() : null }] : [];
  }
  return [];
}
const aligned = (d: string | null, from: string | null) => !d || !from || from === d || from.endsWith(`.${d}`) || d.endsWith(`.${from}`);

export function senderTrust(auth: unknown, fromDomain: string | null = null): Trust {
  const a = (auth && typeof auth === "object" ? auth : {}) as Record<string, unknown>;
  const from = fromDomain ? fromDomain.toLowerCase() : null;
  const dkim = verdicts(a.dkim);
  const dmarc = verdicts(a.dmarc);
  if (dkim.some((x) => x.result === "pass" && aligned(x.domain, from))) return "confirmed";
  if (dmarc.some((x) => x.result === "pass")) return "confirmed";
  if (dmarc.some((x) => x.result === "fail")) return "failed";
  return "unconfirmed";
}
