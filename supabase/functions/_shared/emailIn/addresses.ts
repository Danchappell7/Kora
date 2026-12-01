// ============================================================
// KANBO — inbound addresses: which of ours an email was sent to, what kind of
// address each is, and who it's from. Pure.
// ============================================================

/** Strict address (lower case): the same pattern as 0060's email_addr_ok(). */
export const ADDR_RE = /^[a-z0-9_%+'-]+(\.[a-z0-9_%+'-]+)*@[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;
/** A Message-ID worth keeping or sending on (0060's email_msgid_ok()). */
export const MSGID_RE = /^<[!-;=?-~]{1,250}>$/;

export function validAddress(s: unknown): boolean {
  return typeof s === "string" && s.length <= 254 && s.split("@")[0].length <= 64 && ADDR_RE.test(s);
}
export function validMessageId(s: unknown): boolean {
  return typeof s === "string" && MSGID_RE.test(s);
}

/** Format characters that draw nothing (0060's email_safe_name removes the same set). */
export const INVISIBLE_RE = /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff9-\ufffb]|\ud834[\udd73-\udd7a]|\udb40[\udc00-\udfff]/g;
/** Look-alikes of @ : / < > " that NFKC leaves alone (0060's email_safe_name: the same set). */
export const LOOKALIKE_RE = /[\u02c2\u02c3\u2039\u203a\u2044\u2215\u2236\u2329\u232a\u27e8\u27e9\u29f8\u3008\u3009\u201c\u201d\u201e\u201f\u02d0\ua789]/g;

/**
 * 0060's email_safe_name(): NFKC first (so full-width and other compatibility forms of @, :// and
 * brackets become the plain ones), then no controls, invisible format characters, look-alikes,
 * addresses, links or "via"; ≤ 40.
 */
export function safeName(text: unknown, fallback: string): string {
  let s = String(text ?? "").normalize("NFKC");
  s = s.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ");
  s = s.replace(INVISIBLE_RE, "");
  s = s.replace(LOOKALIKE_RE, " ");
  s = s.replace(/:\/\//g, " ").replace(/www\./gi, " ").replace(/\bvia\b/gi, " ").replace(/[@"<>;,]/g, " ");
  s = s.replace(/\s+/g, " ").trim().slice(0, 40).trim();
  return s || fallback;
}

/** The addr-spec of "Name <a@b>" or "a@b", lower case; null when it isn't one. */
export function bareAddress(s: unknown): string | null {
  const t = String(s ?? "").trim();
  const m = t.match(/<([^<>]*)>\s*$/);
  const a = (m ? m[1] : t).trim().toLowerCase();
  return validAddress(a) ? a : null;
}

function list(v: unknown): string[] {
  if (Array.isArray(v)) return v.map((x) => String(x ?? ""));
  if (typeof v === "string" && v) return v.split(",");
  return [];
}

/**
 * Our addresses an email was sent to: lower case, "+suffix" dropped, at our domain only, To, Cc and Bcc
 * first and received_for last (Bcc shows only there), each once, at most 3.
 */
export function ourAddresses(data: { to?: unknown; cc?: unknown; bcc?: unknown; received_for?: unknown } | null | undefined, domain: string): string[] {
  const dom = String(domain ?? "").toLowerCase();
  const out: string[] = [];
  for (const field of [data?.to, data?.cc, data?.bcc, data?.received_for]) {
    for (const raw of list(field)) {
      const a = bareAddress(raw);
      if (!a) continue;
      const at = a.lastIndexOf("@");
      if (a.slice(at + 1) !== dom) continue;
      const local = a.slice(0, at).split("+")[0];
      const addr = `${local}@${dom}`;
      if (!out.includes(addr)) out.push(addr);
    }
  }
  return out.slice(0, 3);
}

/**
 * Someone's private routing addresses (task-… and re-…) at our domain or under it, as they appear
 * in an email's text: replaced before anything is stored where others can read it. conv-
 * addresses are a conversation's shared address and stay.
 */
export function hidePrivateAddresses(text: string, domain: string): string {
  const dom = String(domain ?? "").toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (!dom || !text) return text;
  return text.replace(new RegExp(`\\b(?:task|re)-[0-9a-f]{32}(?:\\+[^@\\s<>"]*)?@(?:[a-z0-9-]+\\.)*${dom}\\b`, "gi"), "[a Kanbo address]");
}

export type Local = { kind: "task" | "re" | "conv"; token: string } | { kind: "hello" };
/** What an address's local part is: a routing token, the switch-on address, or nothing of ours. */
export function parseLocal(local: string): Local | null {
  const l = String(local ?? "").toLowerCase().split("+")[0];
  if (l === "hello") return { kind: "hello" };
  const m = l.match(/^(task|re|conv)-([0-9a-f]{32})$/);
  return m ? { kind: m[1] as "task" | "re" | "conv", token: m[2] } : null;
}

/**
 * From: exactly one mailbox, or null. The address always comes from the angle-addr (or the bare
 * addr-spec), never from the display name; the name is cleaned as email_safe_name does.
 */
export function parseFrom(header: unknown): { address: string; name: string | null } | null {
  const h = String(header ?? "").replace(/[\r\n]+/g, " ").trim();
  if (!h || h.length > 1000) return null;
  // outside quotes and angle brackets: no list separators, no group syntax
  let inQ = false, depth = 0, angleAt = -1, angles = 0;
  for (let i = 0; i < h.length; i++) {
    const c = h[i];
    if (c === "\\" && inQ) { i++; continue; }
    if (c === '"') { inQ = !inQ; continue; }
    if (inQ) continue;
    if (c === "<") { depth++; angles++; angleAt = i; continue; }
    if (c === ">") { depth--; if (depth < 0) return null; continue; }
    if (depth === 0 && (c === "," || c === ";" || c === ":")) return null;
  }
  if (inQ || depth !== 0 || angles > 1) return null;
  if (angleAt >= 0) {
    const close = h.indexOf(">", angleAt);
    if (h.slice(close + 1).trim()) return null;
    const address = h.slice(angleAt + 1, close).trim().toLowerCase();
    if (!validAddress(address)) return null;
    const rawName = h.slice(0, angleAt).trim().replace(/^"(.*)"$/, "$1").replace(/\\(.)/g, "$1");
    const name = rawName ? safeName(rawName, "") || null : null;
    return { address, name };
  }
  const address = h.toLowerCase();
  return validAddress(address) ? { address, name: null } : null;
}
