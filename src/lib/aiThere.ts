/* Could Kanbo's AI work here at all: has the server a key for it? The phone app asks this before it asks the person for their yes
   (components/AiAsk), and shows no switch for an AI that isn't there. The door is open to anybody and says yes or no
   (supabase/functions/crm, "ping"); nothing about the person goes with the question. */
let asked: Promise<boolean> | null = null;

/** No answer counts as no, and is asked again the next time. */
export function aiThere(): Promise<boolean> {
  const at = import.meta.env.VITE_SUPABASE_URL as string | undefined;
  if (!at) return Promise.resolve(false);
  const late = new AbortController(), timer = setTimeout(() => late.abort(), 8000);
  return (asked ??= fetch(`${at}/functions/v1/crm?action=ping`, { signal: late.signal })
    .then(async (r) => { if (!r.ok) throw new Error(String(r.status)); return ((await r.json()) as { ai?: unknown } | null)?.ai === true; })
    .catch(() => { asked = null; return false; })
    .finally(() => clearTimeout(timer)));
}
export const __resetAiThereForTests = (): void => { asked = null; };
