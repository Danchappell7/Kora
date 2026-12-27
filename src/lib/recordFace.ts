/* What stands in for a CRM record's picture: its letters, on a colour of its own. The same in the CRM (crm/kit/atoms.tsx) as
   on Kanbo's own pages (components/crm/TaskAbout.tsx). */
import type { CSSProperties } from "react";
import { stableHash } from "./projectIdentity";

export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
  if (!words.length) return "?";
  const first = (w: string) => Array.from(w.replace(/^[^\p{L}\p{N}]+/u, ""))[0] ?? "";
  return (first(words[0]) + (words.length > 1 ? first(words[words.length - 1]) : "")).toLocaleUpperCase();
}
const hues = [270, 293, 318, 350, 22, 48, 78, 110, 158, 190, 225, 250];
export const hueStyle = (key: string): CSSProperties => { const h = hues[stableHash(key) % hues.length]; return { background: `oklch(var(--av-bg-l) var(--av-bg-c) ${h})`, color: `oklch(var(--av-fg-l) var(--av-fg-c) ${h})` }; };
