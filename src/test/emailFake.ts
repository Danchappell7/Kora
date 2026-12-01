/* A fake Supabase client for Email in Kanbo tests (lib/emailInKanbo's setEmailClientForTests):
   rpc answers by name (missing = PGRST202, as before 0060), two read-only tables, email-send, realtime. */
import { vi } from "vitest";
import type { TaskEmail } from "../lib/emailContract";

export const EMAIL_ON = { on: true, enabled: true, ready: true, outbound: true, domain: "reply.kanbo.co.uk" };

type RpcAnswer = { data?: unknown; error?: unknown };
export function fakeEmailClient(answers: Record<string, RpcAnswer | ((args: unknown) => RpcAnswer)> = {}, opts: {
  tables?: Record<string, unknown[]>; invoke?: (body: Record<string, unknown>) => { data?: unknown; error?: unknown };
} = {}) {
  const calls: { fn: string; args?: unknown }[] = [];
  const from = vi.fn((table: string) => {
    const q: Record<string, unknown> = {};
    const rows = () => opts.tables?.[table];
    const done = () => Promise.resolve(rows() ? { data: rows(), error: null } : { data: null, error: { code: "42P01", message: `relation "${table}" does not exist` } });
    Object.assign(q, {
      select: () => q, eq: () => q, order: () => done(),
      maybeSingle: () => Promise.resolve(rows() ? { data: rows()![0] ?? null, error: null } : { data: null, error: { code: "42P01", message: "missing" } }),
    });
    calls.push({ fn: `from:${table}` });
    return q;
  });
  const channel = vi.fn(() => { const ch = { on: () => ch, subscribe: () => ch }; return ch; });
  const client = {
    rpc: vi.fn((fn: string, args?: unknown) => {
      calls.push({ fn, args });
      const a = answers[fn];
      const r = typeof a === "function" ? a(args) : a ?? { data: null, error: { code: "PGRST202", message: `Could not find the function public.${fn}` } };
      return Promise.resolve({ data: r.data ?? null, error: r.error ?? null });
    }),
    from,
    functions: { invoke: vi.fn((name: string, o: { body: Record<string, unknown> }) => {
      calls.push({ fn: `invoke:${name}:${String(o.body.action)}`, args: o.body });
      return Promise.resolve(opts.invoke ? { data: null, error: null, ...opts.invoke(o.body) } : { data: { ok: true }, error: null });
    }) },
    channel,
    removeChannel: vi.fn(() => Promise.resolve("ok")),
  };
  return { client, calls };
}


export const emailRow = (p: Partial<TaskEmail>): TaskEmail => ({
  id: "m", task_id: "t1", conversation_id: "c1", kind: "inbound", status: "shown", held_reason: null, from_address: null, from_name: null,
  sender_user_id: null, to_addresses: [], cc_addresses: [], subject: null, body_text: null, body_truncated: false, attachment_ids: [],
  attachments_pending: false, skipped_attachments: [], verified: true, comment_id: null, request_id: null, error: null, held_until: null,
  created_at: "2026-12-01T10:00:00Z", sent_at: null, ...p,
});
