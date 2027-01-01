/* The phone app, in a version Kanbo's server no longer works with (lib/appVersion): this page, and nothing else of Kanbo. What's waiting
   to be sent stays on the phone, and goes once it's updated. */
import { useEffect, useState } from "react";
import { useAuth } from "../auth/AuthProvider";
import { STORE } from "../lib/appVersion";
import { inHand, openOutside, platform } from "../lib/native";
import { offlineQueue } from "../lib/offlineQueue";
import { AppBg, Button, EmptyState } from "./primitives";

export function UpdateNeeded() {
  const { user, signOut } = useAuth();
  const [waiting, setWaiting] = useState(() => offlineQueue.size());
  useEffect(() => offlineQueue.subscribe(setWaiting), []);
  const ios = platform() === "ios", store = ios ? STORE.ios : STORE.android;
  return (
    <div style={{ position: "relative", height: "100vh", overflow: "auto", display: "grid", placeItems: "center", background: "var(--bg)" }}>
      <AppBg />
      <main id="main" style={{ position: "relative", zIndex: 1, width: "100%", maxWidth: 460, padding: 24, boxSizing: "border-box" }}>
        <h1 className="sr-only">Time to update Kanbo</h1>
        <EmptyState art="layers" size="lg" title="Time to update Kanbo"
          body={<>This version is too old to work with your team’s data.{!store && ` Open ${ios ? "the App Store" : "Google Play"}, look for Kanbo and press Update.`}
            {user && waiting > 0 && ` ${waiting === 1 ? `1 change hasn’t been sent yet. It’s kept on this ${inHand()}, and sent` : `${waiting} changes haven’t been sent yet. They’re kept on this ${inHand()}, and sent`} once Kanbo is updated.`}</>}
          action={<div style={{ display: "flex", flexWrap: "wrap", justifyContent: "center", gap: 8 }}>
            {store && <Button variant="primary" onClick={() => openOutside(store)}>Update</Button>}
            {user && <Button variant="ghost" onClick={() => { void signOut(); }}>Sign out</Button>}
          </div>} />
      </main>
    </div>
  );
}
