/* KANBO CRM KIT: the marks for attribute types, and the app's icons by name. */
import type { IconName } from "../../data/types";
import { Icon } from "../../components/primitives/Icon";
import type { AttrIconProps } from "./types";

/** 24px grid, round caps, like the app's own set. */
const TYPE_PATHS: Record<AttrIconProps["type"], string> = {
  text: "M5 7V5h14v2M12 5v14M9 19h6",
  number: "M9 4 7 20M17 4l-2 16M4 9h16M3.5 15h16",
  currency: "M17 7.5A4 4 0 0 0 9 8v7c0 2-1 3.5-3 4h12M6.5 13H14",
  checkbox: "M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM8 12l3 3 5-6",
  date: "M4 6h16v14H4zM4 10h16M8 3v4M16 3v4",
  timestamp: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3.5 2",
  rating: "M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.9-5.2-2.8-5.2 2.8 1-5.9L3.5 9.7l5.9-.8z",
  select: "M4 5h7l9 9-6 6-9-9zM8.5 9.5h.01",
  status: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5h5",
  name: "M19 20c0-3.3-3.1-6-7-6s-7 2.7-7 6M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z",
  email: "M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0zm0 0v1.5a2.5 2.5 0 0 0 5 0V12a9 9 0 1 0-3.5 7.1",
  phone: "M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a1 1 0 0 1-1 1A16 16 0 0 1 4 5a1 1 0 0 1 1-1z",
  domain: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z",
  url: "M10 14a4.5 4.5 0 0 0 6.4 0l3-3A4.5 4.5 0 0 0 13 4.6l-1.2 1.2M14 10a4.5 4.5 0 0 0-6.4 0l-3 3A4.5 4.5 0 0 0 11 19.4l1.2-1.2",
  location: "M12 21s7-6 7-11.5a7 7 0 1 0-14 0C5 15 12 21 12 21zM12 12a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z",
  user: "M16 19c0-2.8-2.2-5-5-5s-5 2.2-5 5M11 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7M18 8v6M21 11h-6",
  record: "M9.25 6.5a2.75 2.75 0 1 1-5.5 0 2.75 2.75 0 0 1 5.5 0zM20.25 17.5a2.75 2.75 0 1 1-5.5 0 2.75 2.75 0 0 1 5.5 0zM9.25 6.5h5.25a3 3 0 0 1 3 3v5.25",
  formula: "M17 5h-1.5A3 3 0 0 0 12.6 7.3L9.4 17.7A3 3 0 0 1 6.5 20H5M8 11h7M15 14l5 6M20 14l-5 6",
  interaction: "M20 11.5a7.5 7.5 0 0 1-11 6.6L4 19.5l1.4-4.6A7.5 7.5 0 1 1 20 11.5z",
  strength: "M5 19v-4M10 19v-8M15 19V8M20 19V5",
  id: "M4 6h16v12H4zM8 10v4M12 10v4h1.5a2 2 0 0 0 0-4z",
  tasks: "M9 11l3 3 8-8M20 12v7a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h10",
  lists: "M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01",
};

export function AttrIcon({ type, size = 16 }: AttrIconProps) {
  return (
    <svg className="kck-attr-icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d={TYPE_PATHS[type] ?? TYPE_PATHS.text} />
    </svg>
  );
}

/** What each type is called, for people. */
export const TYPE_LABELS: Record<AttrIconProps["type"], string> = {
  text: "Text", number: "Number", currency: "Currency", checkbox: "Checkbox", date: "Date", timestamp: "Date and time", rating: "Rating", select: "Select", status: "Status",
  name: "Name", email: "Email", phone: "Phone", domain: "Domain", url: "Link", location: "Location", user: "Teammate", record: "Relationship", formula: "Formula",
  interaction: "Interaction", strength: "Connection", id: "ID", tasks: "Tasks", lists: "Lists",
};

/** The app's icons that suit an object, list or workflow, with words to find them by. */
export const PICKABLE_ICONS: { name: IconName; words: string }[] = [
  { name: "user", words: "person contact people" }, { name: "users", words: "team people group accounts" }, { name: "briefcase", words: "company business work job" },
  { name: "target", words: "deal goal sales opportunity" }, { name: "trendingUp", words: "growth sales up revenue" }, { name: "chart", words: "report numbers investor" },
  { name: "star", words: "favourite rating vip" }, { name: "flag", words: "milestone important" }, { name: "zap", words: "fast energy automation" },
  { name: "calendar", words: "date event meeting" }, { name: "calendarPlus", words: "booking event" }, { name: "clock", words: "time renewal" },
  { name: "hourglass", words: "waiting trial" }, { name: "inbox", words: "request ticket support" }, { name: "mail", words: "email letter outreach" },
  { name: "message", words: "chat conversation support" }, { name: "bell", words: "alert reminder" }, { name: "send", words: "outreach campaign" }, { name: "megaphone", words: "marketing campaign announcement" },
  { name: "folder", words: "project file" }, { name: "archive", words: "box product stock" }, { name: "layers", words: "product plan stack" },
  { name: "grid", words: "workspace app product" }, { name: "board", words: "pipeline kanban" }, { name: "list", words: "list" },
  { name: "tasks", words: "todo check onboarding" }, { name: "check", words: "done approved" }, { name: "notes", words: "document contract" },
  { name: "paperclip", words: "attachment contract" }, { name: "pen", words: "sign write" }, { name: "link", words: "partner relationship" },
  { name: "lock", words: "private security" }, { name: "eye", words: "watch interest" }, { name: "search", words: "find prospecting" },
  { name: "home", words: "property house office" }, { name: "palette", words: "design brand creative" }, { name: "sparkles", words: "new magic ai" },
  { name: "coffee", words: "hospitality cafe" }, { name: "sun", words: "day summer" }, { name: "moon", words: "night" },
  { name: "sunset", words: "churn end" }, { name: "pulse", words: "health fitness" }, { name: "radar", words: "leads market" },
  { name: "settings", words: "operations gear" }, { name: "sliders", words: "options" }, { name: "refresh", words: "renewal subscription" },
  { name: "timeline", words: "roadmap plan" }, { name: "alert", words: "risk issue incident" }, { name: "play", words: "media video start" },
];
const OTHER_ICONS = ["plus", "logout", "chevronDown", "chevronUp", "chevronRight", "chevronLeft", "pause", "x", "more", "arrowUpRight", "command", "filter", "sort", "dot", "circle", "arrowRight", "arrowLeft", "trash", "menu", "projects", "kanbo", "undo", "keyboard", "copy", "share", "reply", "phone", "branch", "camera", "card", "video", "mapPin", "globe", "repeat", "eyeOff", "panelLeft", "panelRight"];
const KNOWN = new Set<string>([...PICKABLE_ICONS.map((i) => i.name), ...OTHER_ICONS]);
export const isIconName = (s: string | undefined): s is IconName => !!s && KNOWN.has(s);

/** An icon by name: the app's, "attr:email" for a type's mark, or an emoji as it is. */
export function AnyIcon({ name, size = 16 }: { name: string | undefined; size?: number }) {
  if (!name) return null;
  if (name.startsWith("attr:")) return <AttrIcon type={name.slice(5) as AttrIconProps["type"]} size={size} />;
  if (isIconName(name)) return <Icon name={name} size={size} sw={1.75} />;
  if (/^[\w-]+$/.test(name)) return <Icon name="circle" size={size} sw={1.75} />;      // a name this version doesn't have: a quiet mark, never its letters
  return <span aria-hidden="true" style={{ fontSize: size * 0.9, lineHeight: 1, width: size, textAlign: "center", flexShrink: 0 }}>{name}</span>;
}
