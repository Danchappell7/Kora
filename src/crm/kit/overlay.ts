/* ============================================================
   KANBO CRM KIT: the shell's overlays, for the few pieces of the kit that
   open one (the composer from an email address, the full form from a
   picker). Null where there is no shell, so a value can be drawn anywhere.
   ============================================================ */
import type { Overlays } from "../contracts";
import { useOverlays } from "../shell/overlays";

export function useOverlaysMaybe(): Overlays | null {
  // eslint-disable-next-line react-hooks/rules-of-hooks -- it always reads the context; only its complaint is caught
  try { return useOverlays(); } catch { return null; }
}
