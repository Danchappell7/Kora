/** What the iPhone and Android app is called by Apple and Google. Public anyway (it's in the app and in /.well-known): no secrets here.
 *  An empty one switches that part off: without the team, no notice goes to an iPhone (phonepush.ts), and nobody signs in with Apple (appleSignIn.ts). */
export interface AppIds { /** Apple's id for our company's account: 10 letters and digits */ team: string; bundle: string;
  /** what Sign in with Apple calls the website (the Services ID) */ services: string; /** the address that opens the app */ front: string }
export const APP_IDS: AppIds = { team: "", bundle: "uk.co.kanbo.app", services: "uk.co.kanbo.web", front: "uk.co.kanbo.app://open" };
