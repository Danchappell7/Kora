/* ============================================================
   KANBO — the public pages: Privacy Policy, Terms, help and support, and
   how to delete an account. Standalone, signed-out accessible (loaded at
   their addresses, lib/publicPages.ts, from main.tsx) so the URLs are
   stable for Google, the app stores and footer links.
   ============================================================ */
import { KanboLogo, AppBg } from "./primitives";
import { FULL_HEIGHT } from "../lib/viewport";
import type { PublicPage } from "../lib/publicPages";
import { googleSignInEnabled } from "../auth/googleSignIn";
import { useCalendarWrites } from "../lib/calendarWrites";
import { ALSO_MINE, useNamesGo } from "../lib/leaving";

const UPDATED = "2 January 2027";
const CONTACT = "hello@kanbo.co.uk";

// its own scroll container: body is overflow:hidden for the app shell
const wrap: React.CSSProperties = { position: "relative", height: FULL_HEIGHT, overflowY: "auto", overflowX: "hidden" };
const inner: React.CSSProperties = { position: "relative", zIndex: 1, maxWidth: 760, margin: "0 auto", padding: "0 24px 80px" };

function H({ children }: { children: React.ReactNode }) {
  return <h2 style={{ fontSize: 18, fontWeight: 600, letterSpacing: "-0.01em", margin: "30px 0 10px" }}>{children}</h2>;
}
function P({ children }: { children: React.ReactNode }) {
  return <p style={{ fontSize: 14.5, lineHeight: 1.7, color: "var(--ink-2)", margin: "0 0 12px" }}>{children}</p>;
}
function A({ href, children }: { href: string; children: React.ReactNode }) {
  return <a href={href} style={{ color: "var(--accent-text)" }}>{children}</a>;
}
function LI({ children }: { children: React.ReactNode }) {
  return <li style={{ fontSize: 14.5, lineHeight: 1.7, color: "var(--ink-2)", marginBottom: 6 }}>{children}</li>;
}

/** `dated`: the words somebody agreed to, so they say when they last changed. */
function Shell({ title, dated, children }: { title: string; dated?: boolean; children: React.ReactNode }) {
  return (
    <div style={wrap}>
      <AppBg grid />
      <div style={{ position: "relative", zIndex: 1 }}>
        <nav style={{ maxWidth: 760, margin: "0 auto", display: "flex", alignItems: "center", gap: 12, padding: "20px 24px" }}>
          <a href="/" style={{ display: "inline-flex", alignItems: "center", gap: 11, textDecoration: "none", color: "inherit" }}>
            <KanboLogo size={28} />
            <span style={{ fontFamily: "var(--font-head)", fontSize: 18, fontWeight: 600, letterSpacing: "-0.02em" }}>Kanbo</span>
          </a>
          <a href="/" style={{ marginLeft: "auto", fontSize: 13.5, fontWeight: 600, color: "var(--accent)", textDecoration: "none" }}>← Back to home</a>
        </nav>
        <div style={inner}>
          <h1 style={{ fontSize: "clamp(28px, 4vw, 38px)", fontWeight: 600, letterSpacing: "-0.024em", margin: "20px 0 6px" }}>{title}</h1>
          {dated && <p style={{ fontSize: 13, color: "var(--ink-4)", marginBottom: 8 }}>Last updated {UPDATED}</p>}
          {children}
          <p style={{ fontSize: 13.5, color: "var(--ink-4)", marginTop: 36, borderTop: "1px solid var(--hairline)", paddingTop: 18 }}>
            Questions? Email <a href={`mailto:${CONTACT}`} style={{ color: "var(--accent)" }}>{CONTACT}</a>.
          </p>
        </div>
      </div>
    </div>
  );
}

export function PrivacyPolicy() {
  const namesGo = useNamesGo(), calendarWrites = useCalendarWrites();
  return (
    <Shell title="Privacy Policy" dated>
      <P>Kanbo (“we”, “us”) is a productivity app that turns your tasks into a planned day. This policy explains what we collect, why, and the choices you have. We aim to collect as little as possible.</P>

      <H>Who we are</H>
      <P>Kanbo is operated from the United Kingdom. For any privacy question, contact <a href={`mailto:${CONTACT}`} style={{ color: "var(--accent)" }}>{CONTACT}</a>.</P>

      <H>What we collect</H>
      <ul style={{ paddingLeft: 20, margin: "0 0 12px" }}>
        <LI><strong>Account details:</strong> your name and email address, and a photo if you add one, so your account is more than an anonymous login and teammates can recognise you.</LI>
        <LI><strong>Your content:</strong> the tasks, projects, comments, files and settings you create in Kanbo.</LI>
        {/* (said from the moment Kanbo can: lib/calendarWrites. The second is word for word what the owner said yes to) */}
        <LI><strong>Calendar data (only if you connect it):</strong> {calendarWrites
          ? "Kanbo reads your Google or Microsoft calendars to show your meetings and plan around them. If you allow it, Kanbo also adds, changes, answers and deletes events when you ask it to, and sees when people you look up are busy, as far as they share it."
          : <>we request <strong>read-only</strong> access to your Google or Microsoft calendar so Kanbo can plan around your meetings. We never edit or delete calendar events.</>}</LI>
        <LI><strong>Email (only if you connect Gmail):</strong> Kanbo shows your mail inside the app, sends what you write, and makes the changes you ask for, such as archiving. Messages are read from Google when you open them. We don’t keep a copy of their text.</LI>
        <LI><strong>The CRM (only if your team uses it):</strong> the companies, people, deals, notes, files and calls you and your team add or import. You decide what to keep about other people, and need a good reason to keep it; we store it on your behalf. If you add your mailbox or calendar to the CRM, Kanbo also keeps who you were in touch with, when, and the subject or meeting title, so there’s a history for each contact. It never stores what an email you’ve received says. An email you write to go later, and any files attached to it, wait with us only until it’s sent. You choose whether teammates see only who and when, the subject too, or can open the email itself, and you can take a mailbox and its history out at any time.</LI>
        <LI><strong>Canva (only if you connect it):</strong> we request <strong>read-only</strong> access, so you can bring your own designs into a campaign. Kanbo reads the name on your Canva account, the list of your designs, and the design you choose. We keep which account it is, the permission Canva gives us, and what you bring in. We don’t keep the list, and we can’t change anything in your Canva. You can disconnect it at any time in the settings of Campaigns. We then delete the permission and the name of the account; what you’ve brought in stays in your campaigns.</LI>
        {/* (as with the names: said once it's there. Reporting came with the same update) */}
        {namesGo && <LI><strong>Reports and blocks:</strong> when you report something, we keep what it said at that moment, the reason you chose, anything you added, and your name. The owner and admins of your workspace can see the report, unless it’s about them or you send it to Kanbo only. We don’t tell the person it’s about. (If they look after Kanbo themselves and would see it, we say so before you send it.) The report is kept if the original is deleted or somebody leaves, so that it can still be dealt with. Only you can see who you’ve blocked.</LI>}
        <LI><strong>Basic usage &amp; diagnostics:</strong> limited technical data (e.g. error reports and session activity) to keep Kanbo reliable.</LI>
      </ul>

      <H>How we use it</H>
      <P>To provide and improve Kanbo: to store and sync your work, plan your day around your calendar, prioritise tasks, show and send your email, keep your team’s history with its contacts, send the emails you’d expect (early-access approval, optional reminders), and keep the service secure.</P>
      <P>We do <strong>not</strong> sell your data, and we do not use your content, your email or your contacts for advertising.</P>
      <P>When you use an AI feature (asking a question, a summary, a draft, or sorting records), what it needs to answer is sent to our AI provider and comes back to you. The CRM may also read a company’s public website to fill in its details when you ask it to, or when a new company is added. To show a company’s logo, our server asks a public icon service (Google’s or DuckDuckGo’s) for the one that goes with its web address, and never says who is asking. If an admin turns on web research, asking about a company or person sends their public name, their web address and your question to our AI provider, which searches the public web. Their email, phone number and your notes are never part of it.</P>

      <H>Service providers we rely on</H>
      <P>We use a small set of trusted processors to run Kanbo: <strong>Supabase</strong> (database, authentication and file storage), <strong>Vercel</strong> (hosting), <strong>Resend</strong> (transactional email), and, where you opt in, <strong>Google</strong> (calendar and Gmail), <strong>Microsoft</strong> (calendar), <strong>Canva</strong> (your designs), <strong>Amazon Web Services</strong> (sending your team’s campaigns, and telling us which ones arrived) and <strong>Anthropic</strong> (AI features). Billing, when introduced, will use <strong>Stripe</strong>. Each only processes the data needed for its function.</P>

      <H>Where your data lives &amp; how it’s protected</H>
      <P>Your data is stored on managed cloud infrastructure and protected in transit and at rest. Access between workspaces is isolated by row-level security, so people can only see data in workspaces they’ve been given access to. Calendar, mailbox and Canva tokens are stored server-side and are never exposed to other users.</P>

      <H>Your rights</H>
      <ul style={{ paddingLeft: 20, margin: "0 0 12px" }}>
        <LI><strong>Export:</strong> download your data at any time from your account settings, and the CRM’s from its own settings.</LI>
        <LI><strong>Delete:</strong> <A href="/delete-account">delete your account</A> and its data at any time; you can also disconnect a calendar, a mailbox or Canva to remove its tokens.</LI>
        <LI><strong>Access &amp; correction:</strong> you can view and edit your information in the app, or contact us for help.</LI>
      </ul>

      <H>Data retention</H>
      <P>We keep your data while your account is active. When you delete your account, we delete your associated data, except where we’re required to retain limited records by law. {namesGo
        ? `What you made in a team’s workspace belongs to the team and stays with it, without your name. So do your comments and the files you added there, unless you tick “${ALSO_MINE}”.`
        : "What you made in a team’s workspace belongs to the team and stays with it, and your comments there keep your name."}</P>
      {namesGo && <P>A report about something you wrote or shared stays, with the name you had then, until a year after it has been dealt with. If you connected Google, we also ask Google to end the permission you gave Kanbo.</P>}

      <H>Cookies</H>
      <P>Kanbo uses only the storage needed to keep you signed in and remember your preferences. We don’t use third-party advertising cookies.</P>

      <H>Children</H>
      <P>Kanbo isn’t directed at children under 16, and we don’t knowingly collect their data.</P>

      <H>Changes</H>
      <P>We’ll update this policy as Kanbo evolves and revise the “last updated” date above. Significant changes will be communicated in-app or by email.</P>
    </Shell>
  );
}

export function Terms() {
  const canReport = useNamesGo();   // (reporting came with the same update)
  return (
    <Shell title="Terms of Service" dated>
      <P>These terms govern your use of Kanbo. By creating an account or using the service, you agree to them.</P>

      <H>Early access</H>
      <P>Kanbo is currently in free early access. Access is granted by approval, features may change, and the service is provided “as is” while we build. We may add paid plans later; if we do, you’ll get clear notice well in advance.</P>

      <H>Your account</H>
      <P>You’re responsible for activity under your account and for keeping your login secure. Provide accurate information and let us know of any unauthorised use.</P>

      <H>Acceptable use</H>
      <ul style={{ paddingLeft: 20, margin: "0 0 12px" }}>
        <LI>Don’t use Kanbo for anything unlawful, or to store or share unlawful, harmful or infringing content.</LI>
        <LI>Don’t attempt to disrupt, reverse-engineer, or gain unauthorised access to the service or other users’ data.</LI>
        <LI>Don’t abuse the service (e.g. excessive automated requests) in a way that degrades it for others.</LI>
      </ul>

      <H>What isn’t allowed</H>
      <P>Don’t write, upload or share any of this in Kanbo:</P>
      <ul style={{ paddingLeft: 20, margin: "0 0 12px" }}>
        <LI>hatred, bullying, harassment or threats</LI>
        <LI>sexual or violent material, and anything that harms or exploits children</LI>
        <LI>spam, scams, or pretending to be somebody else</LI>
        <LI>somebody’s private details without a good reason</LI>
        <LI>anything unlawful, or that belongs to somebody else and you may not share</LI>
      </ul>
      <P>We don’t tolerate it. {canReport && "You can report something, or someone, from inside Kanbo. We look at every report. "}Whoever runs your workspace can remove what was written. We can remove it too, and suspend or close the account behind it.</P>

      <H>Your content</H>
      <P>You own the content you create in Kanbo. You grant us the limited permission needed to host and process it so we can provide the service to you.</P>

      <H>Availability</H>
      <P>We work to keep Kanbo reliable but don’t guarantee uninterrupted or error-free service, especially during early access. We may modify or discontinue features.</P>

      <H>Termination</H>
      <P>You can stop using Kanbo and delete your account at any time. We may suspend or terminate accounts that breach these terms or put the service or other users at risk.</P>

      <H>Liability</H>
      <P>To the extent permitted by law, Kanbo is provided without warranties, and our liability for any claim relating to the service is limited. Nothing in these terms excludes liability that cannot be excluded by law.</P>

      <H>Contact</H>
      <P>Questions about these terms? Email <a href={`mailto:${CONTACT}`} style={{ color: "var(--accent)" }}>{CONTACT}</a>.</P>
    </Shell>
  );
}

const LIST: React.CSSProperties = { paddingLeft: 20, margin: "0 0 12px" };
const Mail = ({ subject }: { subject?: string }) => <A href={`mailto:${CONTACT}${subject ? `?subject=${encodeURIComponent(subject)}` : ""}`}>{CONTACT}</A>;

export function Support() {
  return (
    <Shell title="Help and support">
      <P>Stuck, found something that doesn’t work, or have an idea? Email <Mail />. Tell us what you were doing, what you saw, and which phone or computer you use. A screenshot helps.</P>

      <H>Signing in</H>
      <ul style={LIST}>
        <LI><strong>Forgotten your password?</strong> Choose “Forgot password?” where you sign in, and we’ll email you a link to choose a new one. The link works once.</LI>
        {googleSignInEnabled() && <LI><strong>Joined with Google?</strong> Choose “Continue with Google” and the same Google account as before.</LI>}
        <LI><strong>Invited to a team?</strong> Sign in with the address your invite went to. Each address is its own Kanbo account.</LI>
      </ul>

      <H>Your data</H>
      <ul style={LIST}>
        <LI><strong>Take a copy:</strong> in Kanbo, open Settings, then Data, and choose Export.</LI>
        <LI><strong>Disconnect a calendar:</strong> open Settings, then Calendar &amp; integrations.</LI>
        <LI><strong>Delete your account:</strong> you can do it yourself. <A href="/delete-account">Here’s how, and what happens to your work</A>.</LI>
      </ul>

      <H>Something isn’t right</H>
      <P>To report something that somebody wrote or shared in Kanbo, or a problem with security, email <Mail subject="Report" /> with “Report” as the subject. Say where you saw it, and we’ll look into it.</P>
    </Shell>
  );
}

export function DeleteAccount() {
  const namesGo = useNamesGo();
  return (
    <Shell title="Delete your Kanbo account">
      <P>You can delete your Kanbo account yourself, at any time. It happens straight away and can’t be undone.</P>

      <H>How to do it</H>
      <ol style={LIST}>
        <LI>Sign in to Kanbo and open Settings.</LI>
        <LI>Choose Account. At the bottom, under “Danger zone”, choose Delete account.</LI>
        <LI>Read what goes and what stays{namesGo ? `, and tick “${ALSO_MINE}” if you want those gone too. Type DELETE,` : ", type DELETE,"} and choose “Delete forever”.</LI>
      </ol>
      <P>Still waiting to be let in, or is your account suspended? You’ll find “Delete my account” at the bottom of the page you see when you sign in.</P>

      <H>If you can’t sign in</H>
      <P>Email <Mail subject="Delete my account" /> from the address you use for Kanbo, with “Delete my account” as the subject. We’ll check that it’s you, delete the account within a month, and tell you when it’s done.</P>

      <H>What is deleted</H>
      <ul style={LIST}>
        <LI>Your name, email address and photo, and your way of signing in.</LI>
        <LI>Your personal tasks and projects, and any workspace with nobody else in it.</LI>
        <LI>The calendars and mailboxes you connected, with the permission they gave Kanbo.</LI>
      </ul>

      <H>What stays</H>
      <ul style={LIST}>
        <LI>Tasks, projects and {namesGo ? "pages" : "files"} in a team’s workspace, and what the team’s CRM holds. They belong to the team.</LI>
        <LI>{namesGo ? `Comments you wrote there and files you added, without your name, unless you tick “${ALSO_MINE}”. What you created there passes to the workspace’s owner.` : "Comments you wrote there, still with your name."}</LI>
        {namesGo && <LI>A report about something you wrote or shared, with the name you had then. It goes a year after it has been dealt with.</LI>}
        <LI>What other people wrote, even where they mention you by name.</LI>
        <LI>A team’s workspace that you own: it passes to its next admin or, if there isn’t one, to the longest-standing person in it.</LI>
      </ul>
      <P>Want a copy of your tasks and projects first? In Settings, choose Data, then Export.</P>
    </Shell>
  );
}

const PAGE: Record<PublicPage, () => JSX.Element> = { "/privacy": PrivacyPolicy, "/terms": Terms, "/support": Support, "/delete-account": DeleteAccount };
export function LegalPage({ page }: { page: PublicPage }) { const Page = PAGE[page]; return <Page />; }
