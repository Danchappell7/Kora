/* KANBO — the iPhone and Android app, as the functions see it. [app/]
   Google, LinkedIn and the rest send people back to a function, and the function sends them on to Kanbo: the website, or the app
   for somebody who set off from there (from=phone). The phone's window for signing in closes on the app's own address. The state
   they set off with carries the mark, so what comes back never chooses where it goes. */
export const PHONE_APP = "uk.co.kanbo.app://open";
const MARK = "phone.";
/** Goes into the state, straight after the function's own beginning. */
export const phoneMark = (from: unknown): string => (from === "phone" ? MARK : "");
/** Where somebody with this state goes back to. */
export const homeOf = (state: string | null, begins: string, web: string): string => ((state ?? "").startsWith(begins + MARK) ? PHONE_APP : web);
