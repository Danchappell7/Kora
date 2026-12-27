/* A link in an answer to something in the CRM: it opens the very thing, not the page it's on. */
import type { ReactNode } from "react";
import type { IconName } from "../../../data/types";
import { Icon } from "../../../components/primitives/Icon";
import type { CrmRoute } from "../../contracts";
import { CrmLink, isCrmAddress, parseCrmPath, plainClick } from "../../router";
import { useOverlays } from "../../shell/overlays";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export type CrmTarget = { route: CrmRoute; meeting?: undefined } | { meeting: string; route: CrmRoute };
/** Where an address in an answer goes, when it's one of ours: /crm/… or the same on this very site. */
export function crmTarget(href: string): CrmTarget | null {
  let u: URL;
  try { u = new URL(href, window.location.origin); } catch { return null; }
  if (u.origin !== window.location.origin || !/^(\/|https?:)/i.test(href) || href.startsWith("//") || !isCrmAddress(u.pathname)) return null;
  const [, , page, id] = u.pathname.split("/");
  // a meeting (or anything logged) has no page of its own: it opens over this one
  if (/^(meetings?|activity|interactions?)$/.test(page ?? "") && UUID.test(id ?? "")) return { meeting: id, route: { page: "home" } };
  return { route: parseCrmPath(u.pathname, u.search) };
}
const ICON: Partial<Record<CrmRoute["page"], IconName>> = { notes: "notes", calls: "message", emails: "mail", tasks: "tasks", reports: "chart", workflows: "zap", sequences: "send", list: "list", ask: "sparkles", settings: "settings" };

export function ThingLink({ to, children, onGo }: { to: CrmTarget; children: ReactNode; onGo?(): void }) {
  const overlays = useOverlays();
  if (to.meeting) return <button type="button" className="kcg-ask-link" onClick={() => overlays.openMeeting(to.meeting)}><Icon name="calendar" size={14} sw={1.75} />{children}</button>;
  const icon = ICON[to.route.page];
  return <CrmLink className="kcg-ask-link" to={to.route} onClick={(e) => { if (plainClick(e)) window.setTimeout(() => onGo?.(), 0); }}>{icon && <Icon name={icon} size={14} sw={1.75} />}{children}</CrmLink>;
}
