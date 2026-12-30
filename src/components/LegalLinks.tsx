import type { CSSProperties } from "react";

/* The Terms and the Privacy Policy, wherever somebody is about to agree to them. Each opens beside the page
   (in the phone app: over it), so nothing half typed is lost. */
const link: CSSProperties = { color: "inherit", fontWeight: 500, textDecoration: "underline", textUnderlineOffset: 2 };
export const TermsLink = () => <a href="/terms" target="_blank" rel="noopener" style={link}>Terms</a>;
export const PrivacyLink = () => <a href="/privacy" target="_blank" rel="noopener" style={link}>Privacy Policy</a>;

/** Under a form that makes an account, or may. */
export const Agreement = ({ by = "continuing" }: { by?: string }) => (
  <p style={{ margin: "14px 0 0", textAlign: "center", fontSize: 12, lineHeight: 1.5, color: "var(--ink-3)" }}>By {by}, you agree to our <TermsLink /> and <PrivacyLink />.</p>
);
