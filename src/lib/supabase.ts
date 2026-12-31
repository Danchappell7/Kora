/* ============================================================
   KANBO — Supabase client
   If the env vars aren't set, the app runs in in-memory "demo
   mode" (see data/store.ts). Set both to switch to the real
   backend — no code change required.
   ============================================================ */
import "../auth/apple"; // (takes what Apple sent back out of the address: the client below would read it as its own)
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { isSupabaseConfigured } from "./backend";
import { isNative, safe } from "./native";

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

export { isSupabaseConfigured };

export const supabase: SupabaseClient | null = isSupabaseConfigured
  ? createClient(url!, anonKey!, { auth: { persistSession: true, autoRefreshToken: true,
      // in the app: what comes back from Google is a code only this phone can use, and the sign-in is kept in the phone's safe
      ...(isNative() ? { flowType: "pkce" as const, detectSessionInUrl: false, storage: safe } : {}) } })
  : null;
