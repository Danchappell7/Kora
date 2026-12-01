// ============================================================
// KANBO — mail no person wrote: bounces, auto-replies and bulk. Pure. [C11][C22]
// ============================================================
export type Automated = "dsn" | "auto_reply" | "bulk" | null;

/** Header name (lower case) → value, from Resend's object or list form. */
export function headerMap(h: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (Array.isArray(h)) {
    for (const x of h) {
      const o = x as { name?: unknown; value?: unknown };
      if (typeof o?.name === "string") out[o.name.toLowerCase()] = String(o.value ?? "");
    }
  } else if (h && typeof h === "object") {
    for (const [k, v] of Object.entries(h as Record<string, unknown>)) out[k.toLowerCase()] = Array.isArray(v) ? v.map(String).join(", ") : String(v ?? "");
  }
  return out;
}

const AUTO_SUBJECT = /^\s*(automatic reply|auto:|out of office|autoreply|abwesenheit|réponse automatique)/i;

export function automatedKind(headers: Record<string, string>, from: string, subject: string, domain: string,
                              opts: { bodyEmpty?: boolean; ourSenders?: string[] } = {}): Automated {
  const h = headers;
  const f = String(from ?? "").toLowerCase();
  const local = f.split("@")[0];
  const fromDomain = f.split("@")[1] ?? "";
  const dom = String(domain ?? "").toLowerCase();
  if (/multipart\/report/i.test(h["content-type"] ?? "")) return "dsn";
  if (local === "mailer-daemon" || local === "postmaster") return "dsn";
  if ("return-path" in h && /^\s*<\s*>\s*$/.test(h["return-path"])) return "dsn";
  if (fromDomain === dom || fromDomain.endsWith(`.${dom}`) || (opts.ourSenders ?? []).map((x) => x.toLowerCase()).includes(f)) return "dsn";
  const auto = (h["auto-submitted"] ?? "").trim().toLowerCase();
  if (auto && auto !== "no") return "auto_reply";
  for (const k of ["x-autoreply", "x-autorespond", "x-autoreply-from", "x-ms-exchange-generated-message-source", "x-auto-response-suppress", "x-loop"]) {
    if (k in h) return "auto_reply";
  }
  const prec = (h["precedence"] ?? "").trim().toLowerCase();
  if (prec === "auto_reply") return "auto_reply";
  if (AUTO_SUBJECT.test(String(subject ?? ""))) return "auto_reply";
  if ("feedback-id" in h && opts.bodyEmpty) return "auto_reply";
  if ("list-id" in h || "list-unsubscribe" in h || ["bulk", "junk", "list"].includes(prec)) return "bulk";
  return null;
}
