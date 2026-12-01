/* 0060 (email in Kanbo): the contract between the migration and the app. Every RPC the app calls
   (lib/emailInKanbo, through emailContract's EMAIL_RPCS) is a definer function in 0060 with exactly
   those arguments, granted to signed-in people and never to anon; the columns the app reads are
   0060's and clients can only read them; the texts and codes the app words are the ones 0060 raises
   (directly, or through email-send's "email: <code>" mapping); the Inbox kinds, failures, reasons
   and limits are 0060's own. The SQL itself is attacked in the PGlite suite
   (supabase/tests/pglite/email.ts and emailFunctions.ts). */
import { describe, it, expect } from "vitest";
import {
  ADDR_RE, EMAIL_ACTIVITY_KINDS, EMAIL_CONVERSATION_COLUMNS, EMAIL_FAILURES, EMAIL_LIMITS, EMAIL_RPC_ERRORS, EMAIL_RPCS,
  EMAIL_SEND_ERRORS, TASK_EMAIL_COLUMNS,
} from "./emailContract";

const nodeFs = "node:fs";
const { readFileSync } = (await import(/* @vite-ignore */ nodeFs)) as { readFileSync: (p: string, enc: string) => string };
const { cwd } = (globalThis as unknown as { process: { cwd(): string } }).process;
const read = (p: string) => readFileSync(`${cwd()}/${p}`, "utf8");

const M60 = read("supabase/migrations/0060_email.sql");
const LIB = read("src/lib/emailInKanbo.ts");
const SEND = read("supabase/functions/_shared/emailSend.ts");

/** `create or replace function public.<fn>(<args>) returns … $$ … $$` → its argument list and whole text */
function fnDef(fn: string): { args: string[]; types: string[]; text: string } | null {
  const m = M60.match(new RegExp(`create or replace function public\\.${fn}\\(([^)]*)\\)([\\s\\S]*?)\\$\\$([\\s\\S]*?)\\$\\$;`));
  if (!m) return null;
  const parts = m[1].split(",").map((x) => x.trim()).filter(Boolean);
  return { args: parts.map((p) => p.split(/\s+/)[0]), types: parts.map((p) => p.split(/\s+/).slice(1).join(" ")), text: m[0] };
}
/** The block of the grants loop that a list belongs to: signed-in functions are revoked from anon and granted to authenticated. */
const signedInList = (() => {
  const m = M60.match(/-- signed-in people[\s\S]*?foreach f in array array\[([\s\S]*?)\] loop\s*execute format\('revoke execute on function %s from public, anon', f\);\s*execute format\('grant execute on function %s to authenticated', f\);/);
  return m ? [...m[1].matchAll(/'public\.([a-z_]+)\(([^)]*)\)'/g)].map((x) => `${x[1]}(${x[2]})`) : [];
})();
const TYPE: Record<string, string> = { uuid: "uuid", text: "text", boolean: "boolean", "text[]": "text[]", jsonb: "jsonb", integer: "integer" };

describe("migration 0060 and the app", () => {
  it("every RPC in EMAIL_RPCS is a definer function in 0060 with exactly those arguments, for signed-in people only", () => {
    expect(signedInList.length).toBeGreaterThan(0);
    for (const [fn, params] of Object.entries(EMAIL_RPCS)) {
      const def = fnDef(fn);
      expect(def, fn).toBeTruthy();
      expect(def!.args, fn).toEqual([...params]);
      expect(def!.text, fn).toMatch(/security definer/);
      const sig = `${fn}(${def!.types.map((t) => TYPE[t] ?? t).join(",")})`;
      expect(signedInList, sig).toContain(sig);
    }
    // and nothing else is callable signed in
    expect(new Set(signedInList.map((s) => s.split("(")[0]))).toEqual(new Set(Object.keys(EMAIL_RPCS)));
  });

  it("each rpc() the app makes is in EMAIL_RPCS, with the argument names 0060 declares", () => {
    const calls = [...LIB.matchAll(/rpc\("(email_[a-z_]+)"(?:,\s*\{([^}]*)\})?\)/g)];
    expect(calls.length).toBeGreaterThanOrEqual(Object.keys(EMAIL_RPCS).length - 1);
    for (const [, fn, args] of calls) {
      expect(Object.keys(EMAIL_RPCS), fn).toContain(fn);
      const sent = [...(args ?? "").matchAll(/(p_[a-z_]+):/g)].map((m) => m[1]);
      expect(sent, fn).toEqual([...EMAIL_RPCS[fn as keyof typeof EMAIL_RPCS]]);
    }
  });

  it("the columns the app reads are task_emails' and email_conversations' own, and clients only read those two tables", () => {
    const cols = (table: string) => {
      const m = M60.match(new RegExp(`create table if not exists public\\.${table} \\(([\\s\\S]*?)\\n\\);`));
      expect(m, table).toBeTruthy();
      return m![1].split("\n").map((l) => l.trim().match(/^([a-z_]+)\s+(?:uuid|text|boolean|integer|bigint|jsonb|timestamptz)/)?.[1]).filter(Boolean) as string[];
    };
    const te = cols("task_emails");
    for (const c of TASK_EMAIL_COLUMNS) expect(te, c).toContain(c);
    const ec = cols("email_conversations");
    for (const c of EMAIL_CONVERSATION_COLUMNS) expect(ec, c).toContain(c);
    expect(M60).toContain("grant select on public.task_emails, public.email_conversations to authenticated;");
    expect(M60).toMatch(/execute format\('revoke all on table public\.%I from public, anon, authenticated', t\)/);
    expect(LIB).not.toMatch(/from\("(task_emails|email_conversations)"\)\.(insert|update|upsert|delete)/);
  });

  it("the texts the app matches are the ones 0060 raises", () => {
    for (const text of EMAIL_RPC_ERRORS) expect(M60, text).toContain(`raise exception '${text}'`);
    // and every plain text 0060's client functions raise is one the app knows
    const raised = new Set([...M60.matchAll(/raise exception '([a-z ]+)'/g)].map((m) => m[1]));
    for (const t of raised) expect(EMAIL_RPC_ERRORS as readonly string[], t).toContain(t);
  });

  it("every 'email: <code>' 0060 raises is a code email-send answers with, and the app knows", () => {
    const codes = new Set([...M60.matchAll(/raise exception 'email: ([a-z_]+)'/g)].map((m) => m[1]));
    // email_send_block's answers come through 'email: %' (personal is sent as not_allowed)
    const blocks = [...(fnDef("email_send_block")?.text ?? "").matchAll(/return '([a-z_]+)'/g)].map((m) => m[1]).filter((c) => c !== "personal");
    expect(blocks.length).toBeGreaterThan(0);
    for (const c of [...codes, ...blocks]) {
      expect(EMAIL_SEND_ERRORS as readonly string[], c).toContain(c);
      expect(SEND, c).toMatch(new RegExp(`case "${c}"`));
    }
  });

  it("the Inbox kinds and failures are the ones 0060 writes", () => {
    const kinds = new Set([...M60.matchAll(/insert into public\.activity \(user_id, task_id, task_title, kind[^)]*\)\s*(?:values|select)[^;]*?'(email(?:_[a-z_]+)?)',/g)].map((m) => m[1]));
    expect(kinds).toEqual(new Set(EMAIL_ACTIVITY_KINDS));
    const failures = new Set([...M60.matchAll(/email_failed_note\(e, (?:case when complained then )?'([a-z_]+)'(?: else '([a-z_]+)' end)?\)/g)].flatMap((m) => [m[1], m[2]]).filter(Boolean));
    expect(failures).toEqual(new Set(EMAIL_FAILURES));
  });

  it("the address pattern and limits are 0060's", () => {
    const re = fnDef("email_addr_ok")!.text.match(/p ~ '([^\n]*)';/)![1].replace(/''/g, "'");
    expect(re).toBe(ADDR_RE.source);
    const send = fnDef("email_prepare_send")!.text;
    expect(send).toContain(`cardinality(rcpt) > ${EMAIL_LIMITS.recipients}`);
    expect(send).toContain(`length(subj) > ${EMAIL_LIMITS.subject}`);
    expect(send).toContain(`length(body) > ${EMAIL_LIMITS.body}`);
    expect(M60).toMatch(new RegExp(`>= ${EMAIL_LIMITS.senders} then raise exception 'email: too_many'`));
  });
});
