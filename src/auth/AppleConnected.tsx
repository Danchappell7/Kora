/* KANBO — back from Apple's page after Settings › Account › Apple › Connect:
   connects it once the same person is known to be signed in, and says how it
   went. Nothing at all on any other page load. */
import { useEffect, useState } from "react";
import { useToast } from "../components/Toast";
import { supabase } from "../lib/supabase";
import { appleBack, settleApple, takeAppleBack } from "./apple";
import { useAuth } from "./AuthProvider";

export function AppleConnected() {
  const [asked] = useState(() => appleBack("connect") !== null);
  return asked ? <Connect /> : null;
}
function Connect() {
  const { user } = useAuth(), { success, error: failed } = useToast(), uid = user?.id;
  useEffect(() => {
    const back = uid && supabase ? takeAppleBack("connect") : null;
    if (!back || !supabase) return;
    // (somebody else is in now: it isn't theirs, and nothing is said)
    void settleApple(supabase.auth, back).then(({ error, closed }) => {
      if (error) failed(error); else if (!closed) success("Apple is connected. You can sign in with it from now on.");
    });
  }, [uid, success, failed]);
  return null;
}
