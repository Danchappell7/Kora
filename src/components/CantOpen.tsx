/* ============================================================
   KANBO — nothing to show yet: the first load didn't come, and this
   device has no copy of theirs. (With a copy, Kanbo opens with that.)
   It's asked again behind this page, which goes when the answer comes.
   ============================================================ */
import { AppBg, Button, EmptyState } from "./primitives";

export function CantOpen({ offline, onRetry, onSignOut }: { offline: boolean; onRetry(): void; onSignOut(): void }) {
  const title = offline ? "You're offline" : "Kanbo can't be reached";
  return (
    <div style={{ position: "relative", height: "100vh", overflow: "auto", display: "grid", placeItems: "center", background: "var(--bg)" }}>
      <AppBg />
      <main id="main" style={{ position: "relative", zIndex: 1, width: "100%", maxWidth: 460, padding: 24, boxSizing: "border-box" }}>
        <h1 className="sr-only">{title}</h1>
        <EmptyState art="tasks" size="lg" title={title}
          body={offline ? "Kanbo needs the internet the first time it opens on a device. It opens by itself when you're back." : "Check your connection. Kanbo keeps trying, and opens by itself when it gets through."}
          action={<div style={{ display: "flex", flexWrap: "wrap", justifyContent: "center", gap: 8 }}>
            <Button variant="primary" onClick={onRetry}>Try again</Button>
            <Button variant="ghost" onClick={onSignOut}>Sign out</Button>
          </div>} />
      </main>
    </div>
  );
}
