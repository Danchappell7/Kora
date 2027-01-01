/* Whether this phone's widget, Share and Siri have somebody to ask for (lib/phoneNotices isKnown). Nothing offers them before that: each of them
   could only say "sign in", to somebody who is. */
import { useEffect, useState } from "react";
import { isNative } from "../lib/native";
import { isKnown, PHONE_KEPT } from "../lib/phoneNotices";

export function useKnown(): boolean {
  const [known, setKnown] = useState(false);
  useEffect(() => {
    if (!isNative()) return;
    let on = true;
    const look = () => { void isKnown().then((yes) => { if (on) setKnown(yes); }); };
    look();
    window.addEventListener(PHONE_KEPT, look);
    return () => { on = false; window.removeEventListener(PHONE_KEPT, look); };
  }, []);
  return known;
}
