/* ============================================================
   KANBO — "Add your photo". Everyone in Kanbo has a face: it goes on
   tasks, comments and, with teammates, on calendar meetings. Shown to
   anyone signed in without a photo, once nothing else is open:
   • upload one (a picture from this device), or
   • use the photo on the Google account you sign in with, or
   • use your LinkedIn photo (you sign in to LinkedIn once).
   A brand-new account (made in the last two days) can't put it off:
   the sheet has no "Later". Anyone else can, for a day.
   Kanbo never looks anyone up: only your own sign-ins, with your say-so.
   ============================================================ */
import { useEffect, useRef, useState } from "react";
import { Button, Icon, Sheet } from "../primitives";
import { leaveFor } from "../../lib/native";
import { photoApi } from "../../lib/profilePhoto";
import { useTakePhoto } from "../TakePhoto";

export interface PhotoPromptProps {
  open: boolean;
  /** a new account: no "Later" */
  required: boolean;
  firstName: string;
  /** upload a file and set it as your photo; throws with a message */
  onUpload: (file: File) => Promise<void>;
  /** your photo was set elsewhere (Google, LinkedIn): this is its address */
  onSet: (avatarUrl: string) => Promise<void> | void;
  onLater: () => void;
  /** a required prompt's way out */
  onSignOut?: () => void;
}

export function PhotoPrompt({ open, required, firstName, onUpload, onSet, onLater, onSignOut }: PhotoPromptProps) {
  const [options, setOptions] = useState<{ google: boolean; linkedin: boolean } | null>(null);
  const [busy, setBusy] = useState<"upload" | "google" | "linkedin" | null>(null);
  const [error, setError] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open || options) return;
    photoApi.options().then(setOptions, () => setOptions({ google: false, linkedin: false }));
  }, [open, options]);

  const heading = firstName ? `${firstName}, add your photo` : "Add your photo";
  const run = async (kind: "upload" | "google" | "linkedin", fn: () => Promise<void>) => {
    setBusy(kind); setError("");
    try { await fn(); } catch (e) { setError(e instanceof Error ? e.message : "That didn't work. Try another way."); } finally { setBusy(null); }
  };
  const pickFile = (file: File | undefined) => {
    if (!file) return;
    if (!/^image\/(jpeg|png|webp|gif)$/.test(file.type)) { setError("Choose a JPG, PNG, WebP or GIF picture."); return; }
    if (file.size > 5 * 1024 * 1024) { setError("That picture is over 5 MB. Choose a smaller one."); return; }
    void run("upload", () => onUpload(file));
  };

  const photo = useTakePhoto((f) => pickFile(f[0]), true);

  return (
    // required: no title bar (its close button would do nothing); the heading sits in the body
    <Sheet open={open} onClose={required ? () => {} : onLater} label="Add your photo" title={required ? undefined : heading} width={440}
      footer={required ? (onSignOut ? <Button variant="ghost" onClick={onSignOut}>Sign out</Button> : undefined) : <Button variant="ghost" onClick={onLater}>Later</Button>}>
      <div className="kphoto">
        <style>{PHOTO_CSS}</style>
        {required && <h2 className="kphoto-title">{heading}</h2>}
        <p className="kphoto-lead">Your face goes on your tasks, your comments and, with your team, on the meetings you share, so everyone can see who's who at a glance.</p>
        {photo.input}
        <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp,image/gif" hidden onChange={(e) => { pickFile(e.target.files?.[0]); e.target.value = ""; }} />
        <div className="kphoto-opts">
          {photo.take && <Button variant="primary" icon="camera" full disabled={!!busy} onClick={photo.take}>Take a photo</Button>}
          <Button variant={photo.take ? "secondary" : "primary"} icon="user" full loading={busy === "upload"} disabled={!!busy && busy !== "upload"} onClick={() => fileRef.current?.click()}>Upload a photo</Button>
          {options?.google && (
            <Button variant="secondary" full loading={busy === "google"} disabled={!!busy && busy !== "google"}
              onClick={() => run("google", async () => { await onSet(await photoApi.useGoogle()); })}>Use my Google photo</Button>
          )}
          {options?.linkedin && (
            <Button variant="secondary" full loading={busy === "linkedin"} disabled={!!busy && busy !== "linkedin"}
              onClick={() => run("linkedin", async () => { await leaveFor(await photoApi.linkedinUrl()); })}>Use my LinkedIn photo</Button>
          )}
        </div>
        {error && <p className="kphoto-err" role="alert"><Icon name="alert" size={14} />{error}</p>}
        <p className="kphoto-fine">{options?.linkedin ? "LinkedIn asks you to sign in once; Kanbo keeps a copy of your photo and nothing else." : "You can change it any time in Settings › Account."}</p>
      </div>
    </Sheet>
  );
}

const PHOTO_CSS = `
.kphoto { display: grid; gap: 14px; }
.kphoto-title { margin: 0; font: 600 18px/24px var(--font-display, inherit); color: var(--ink); }
.kphoto-lead { margin: 0; font-size: 14px; line-height: 21px; color: var(--ink-2); text-wrap: pretty; }
.kphoto-opts { display: grid; gap: 8px; }
.kphoto-err { display: flex; align-items: flex-start; gap: 6px; margin: 0; font-size: 13px; color: var(--signal, var(--prio-urgent)); }
.kphoto-err svg { flex-shrink: 0; margin-top: 2px; }
.kphoto-fine { margin: 0; font-size: 12px; color: var(--ink-3); }
`;
