// A pretend Supabase for the test phones, so they can really sign in with nobody's data: it answers what Kanbo asks when somebody
// signs in with Google, keeps what it's given in memory, and writes each step down. The app itself never holds any of this.
//   node app/ci/pretend.mjs <port> <log file> [a file: while it's there, nobody answers, as with no signal]
// With LASTS=60 a sign-in lasts a minute instead of an hour, so every time the app is opened it has run out.
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";

const [port = "9977", log = "/dev/stdout", away] = process.argv.slice(2), lasts = +(process.env.LASTS ?? 3600), start = Date.now(), APP = "uk.co.kanbo.app://open";
const say = (what) => appendFileSync(log, `${((Date.now() - start) / 1000).toFixed(1).padStart(6)} s  ${what}\n`);
if (log !== "/dev/stdout") writeFileSync(log, "");

const ada = { id: "0a0a0a0a-0000-4000-8000-000000000001", aud: "authenticated", role: "authenticated", email: "ada@acme.example", email_confirmed_at: "2026-01-05T09:00:00Z", created_at: "2026-01-05T09:00:00Z",
  app_metadata: { provider: "google", providers: ["google"] }, user_metadata: { full_name: "Ada Park" }, identities: [] };
const tables = { profiles: [{ id: ada.id, first_name: "Ada", last_name: "Park", pronouns: "", email: ada.email, avatar_url: null, approved: true, suspended: false, is_admin: false, photo_prompted_at: "2026-01-05T09:00:00Z" }] };
// (as at Supabase: the one before still works until its successor has been used, or an app closed halfway would be signed out)
const codes = new Map(), refresh = new Map();

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
function session(from) {
  const now = Math.floor(Date.now() / 1000), refresh_token = randomUUID();
  refresh.set(refresh_token, from);
  return { access_token: `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub: ada.id, email: ada.email, role: "authenticated", aud: "authenticated", iat: now, exp: now + lasts, session_id: randomUUID() })}.nobody`, token_type: "bearer", expires_in: lasts, expires_at: now + lasts, refresh_token, user: ada };
}

/** A little of PostgREST: rows by "column=eq.value", and what's sent is kept. */
function rest(q, url, body, answer) {
  const name = url.pathname.slice("/rest/v1/".length), one = /vnd\.pgrst\.object/.test(q.headers.accept ?? "");
  // what a new person answered (the tour, the first questions) is remembered, or they'd be asked for ever
  if (name === "rpc/merge_onboarding") return answer(200, tables.profiles[0].onboarding = { ...tables.profiles[0].onboarding, ...body?.p_patch });
  if (name.startsWith("rpc/")) return answer(200, null);
  const all = (tables[name] ??= []), wanted = [...url.searchParams].filter(([, v]) => v.startsWith("eq."));
  let rows = all.filter((r) => wanted.every(([k, v]) => r[k] === undefined || String(r[k]) === v.slice(3)));
  if (q.method === "POST") {
    rows = [].concat(body ?? []).map((r) => ({ id: randomUUID(), created_at: new Date().toISOString(), ...r }));
    if (name === "tasks") say(`kept: ${rows.map((r) => `"${r.title}"`).join(", ")}`);
    for (const r of rows) { const had = all.findIndex((x) => x.id === r.id); if (had < 0) all.push(r); else all[had] = { ...all[had], ...r }; }
  } else if (q.method === "PATCH") rows.forEach((r) => Object.assign(r, body));
  else if (q.method === "DELETE") tables[name] = all.filter((r) => !rows.includes(r));
  if (one && !rows.length) return answer(406, { code: "PGRST116", message: "no rows" });
  answer(q.method === "POST" ? 201 : 200, one ? rows[0] : rows);
}

let renewed = 0;
const server = createServer(async (q, r) => {
  const url = new URL(q.url, `http://localhost:${port}`), at = url.pathname;
  let raw = ""; for await (const part of q) raw += part;
  let body = null; try { body = raw ? JSON.parse(raw) : null; } catch { /* not JSON */ }
  const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": q.headers["access-control-request-headers"] ?? "*", "access-control-allow-methods": "*", "access-control-expose-headers": "*" };
  const answer = (status, what) => { r.writeHead(status, { ...cors, "content-type": "application/json" }); r.end(status === 204 ? undefined : JSON.stringify(what)); };
  if (q.method === "OPTIONS") return answer(204);

  if (at === "/auth/v1/settings") return answer(200, { external: { google: true, email: true }, disable_signup: false, mailer_autoconfirm: false });
  if (at === "/auth/v1/authorize") {
    const p = url.searchParams, code = randomUUID();
    codes.set(code, p.get("code_challenge"));
    say(`the sign-in window is open: ${p.get("provider")}, secret ${p.get("code_challenge_method")}, back to ${p.get("redirect_to")}`);
    // the whole page is the button, so a test can press anywhere. (Google's own page ends in the same two steps: a press, then an address that sends you on)
    r.writeHead(200, { "content-type": "text/html" });
    return r.end(`<!doctype html><meta name="viewport" content="width=device-width"><title>Pretend Google</title><a href="/auth/v1/callback?code=${code}&to=${encodeURIComponent(p.get("redirect_to") ?? "")}" style="position:fixed;inset:0;display:grid;place-items:center;font:600 24px system-ui;text-decoration:none;color:#232529;background:#fff"><span>Pretend Google<br><small style="font-weight:400">Continue as Ada Park</small></span></a>`);
  }
  if (at === "/auth/v1/callback") {
    const to = url.searchParams.get("to") ?? "";
    say(`pressed; on to ${to}${to.startsWith(APP) ? "" : "  <- NOT the app"}`);
    r.writeHead(302, { location: `${to}${to.includes("?") ? "&" : "?"}code=${url.searchParams.get("code")}` });
    return r.end();
  }
  if (at === "/auth/v1/token") {
    if (url.searchParams.get("grant_type") === "refresh_token") {
      const mine = body?.refresh_token, known = refresh.has(mine);
      if (known) { refresh.delete(refresh.get(mine)); refresh.set(mine, undefined); renewed++; } else say("a sign-in to renew: NOT KNOWN");
      return known ? answer(200, session(mine)) : answer(400, { code: "refresh_token_not_found", msg: "Invalid Refresh Token" });
    }
    const asked = codes.get(body?.auth_code), secret = String(body?.code_verifier ?? "");
    const right = !!asked && (createHash("sha256").update(secret).digest("base64url") === asked || secret === asked);
    codes.delete(body?.auth_code);
    say(`the code came back ${asked ? "once" : "UNKNOWN OR TWICE"}, with ${right ? "the right secret" : "THE WRONG SECRET"}`);
    return right ? answer(200, session()) : answer(400, { code: "bad_code_verifier", msg: "code challenge does not match" });
  }
  if (at === "/auth/v1/user") return answer(200, ada);
  if (at === "/auth/v1/logout") { say("signed out"); refresh.clear(); return answer(204); }
  if (at.startsWith("/rest/v1/")) { if (at.endsWith("/profiles") && q.method === "GET") say(`Ada's profile asked for, ${/nobody$/.test(q.headers.authorization ?? "") ? "signed in" : "NOT signed in"}`); return rest(q, url, body, answer); }
  if (at === "/said") { say(raw); return answer(200, {}); }
  answer(404, { message: "nothing here" });
});
server.listen(+port, () => say(`ready on ${port}`));
// (asked for with a file, because the phones' tests can write one here whatever their own connection is doing)
let gone = false;
if (away) setInterval(() => {
  if (existsSync(away) === gone) return;
  gone = !gone; say(gone ? `nobody answers from here on (sign-ins renewed so far: ${renewed})` : "it answers again");
  if (gone) { server.close(); server.closeAllConnections(); } else server.listen(+port);
}, 200);
