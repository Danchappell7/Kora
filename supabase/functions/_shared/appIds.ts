/** What the iPhone and Android app is called by Apple and Google. Public anyway (it's in the app and in /.well-known): no secrets here.
 *  An empty one switches that part off: without the team, no notice goes to an iPhone (phonepush.ts), and nobody signs in with Apple (appleSignIn.ts).
 *  Links to the website open the app only on phones whose company knows us: an iPhone with the team, an Android phone with `android` (src/lib/appLinks.ts). */
export interface AppIds { /** Apple's id for our company's account: 10 letters and digits */ team: string; bundle: string;
  /** what Sign in with Apple calls the website (the Services ID) */ services: string; /** the address that opens the app */ front: string;
  /** what Google signs the app with: Play Console, App signing, "SHA-256 certificate fingerprint", 32 pairs with colons. Several while a key is being changed. */ android: string[] }
export const APP_IDS: AppIds = { team: "", bundle: "uk.co.kanbo.app", services: "uk.co.kanbo.web", front: "uk.co.kanbo.app://open", android: [] };
