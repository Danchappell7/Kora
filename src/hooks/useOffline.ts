import { useSyncExternalStore } from "react";

const listen = (tell: () => void) => {
  window.addEventListener("online", tell); window.addEventListener("offline", tell);
  return () => { window.removeEventListener("online", tell); window.removeEventListener("offline", tell); };
};
/** There's no signal: so says the browser, or the phone. (With one, nobody may answer all the same.) */
export const useOffline = (): boolean => useSyncExternalStore(listen, () => navigator.onLine === false, () => false);
