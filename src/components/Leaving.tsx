/* ============================================================
   KANBO — deleting an account: what stays with the team, and the box to
   take your own words and files along. The same in Settings › Account and
   on the page of somebody who's waiting or suspended (lib/leaving.ts).
   ============================================================ */
import { ALSO_MINE } from "../lib/leaving";

/** `content`: the box is ticked. */
export function KeptForTeam({ content }: { content: boolean }) {
  return <><strong style={{ fontWeight: 600 }}>Kept for your team:</strong> tasks, projects and pages in team workspaces, {content ? "without your comments and the files you added" : "with your comments and files"}. They no longer show your name: {content ? "" : "comments say “Former member”, and "}what you created passes to the workspace’s owner.</>;
}

export function AlsoMine({ checked, onChange, disabled }: { checked: boolean; onChange: (on: boolean) => void; disabled?: boolean }) {
  return (
    <label style={{ display: "flex", alignItems: "center", gap: 10, minHeight: 44, margin: "-6px 0", fontSize: 13, lineHeight: "20px", color: "var(--ink)", cursor: disabled ? "default" : "pointer" }}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} style={{ flexShrink: 0, width: 16, height: 16, margin: 0, accentColor: "var(--accent)" }} />
      <span>{ALSO_MINE}</span>
    </label>
  );
}
