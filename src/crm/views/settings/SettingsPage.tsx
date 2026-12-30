/* CRM settings: the frame, and which section an address opens. Each section is its own file. */
import { useEffect, useRef } from "react";
import { EmptyState, Icon } from "../../../components/primitives";
import type { CrmRoute } from "../../contracts";
import { useCrm } from "../../data/store";
import { CrmPage } from "../../kit";
import { CrmLink, go } from "../../router";
import { insideSettings, SECTION_NAMES } from "../../shell/nav";
import type { IconName } from "../../../data/types";
import { ListsSection } from "../lists/ListSettings";
import { DataSection } from "./DataSection";
import { emailHere } from "../email/mayConnect";
import { EmailSection } from "./EmailSettings";
import { GeneralSection } from "./General";
import { LookUps } from "./LookUps";
import { MembersSection } from "./Members";
import { ObjectsSection } from "./Objects";
import { RulesSection } from "./Rules";
import { TemplatesSection } from "./TemplatesSection";
import "./settings.css";

type SettingsRoute = Extract<CrmRoute, { page: "settings" }>;
type Section = SettingsRoute["section"];
export const SECTIONS: { id: Section; label: string; icon: IconName }[] = ([
  ["general", "settings"], ["objects", "layers"], ["lists", "list"], ["members", "users"], ["email", "mail"], ["templates", "notes"], ["rules", "check"], ["data", "archive"],
] as [Section, IconName][]).map(([id, icon]) => ({ id, icon, label: SECTION_NAMES[id] }));

export function SettingsPage({ route }: { route: SettingsRoute }) {
  const crm = useCrm();
  const nav = useRef<HTMLElement>(null);
  // on a phone the sections are a strip that scrolls: the one you're in is always in sight
  useEffect(() => {
    const strip = nav.current, here = strip?.querySelector<HTMLElement>("[aria-current=page]");
    if (strip && here && strip.scrollWidth > strip.clientWidth) strip.scrollLeft = here.offsetLeft - strip.offsetLeft - (strip.clientWidth - here.offsetWidth) / 2;
  }, [route.section]);
  const at = SECTIONS.find((s) => s.id === route.section) ?? SECTIONS[0];
  const inside = insideSettings(route, crm);
  return (
    <CrmPage title={inside ?? at.label} crumbs={[{ label: "Settings", to: { page: "settings", section: "general" } }, ...(inside ? [{ label: at.label, to: { page: "settings" as const, section: at.id } }] : [])]}>
      <div className="kcx-settings">
        <nav ref={nav} className="kcx-nav" aria-label="CRM settings">
          {SECTIONS.filter((s) => s.id !== "email" || emailHere(crm)).map((s) => <CrmLink key={s.id} to={{ page: "settings", section: s.id }} className="kcx-nav-link" aria-current={s.id === at.id ? "page" : undefined}><Icon name={s.icon} size={16} sw={1.75} />{s.label}</CrmLink>)}
        </nav>
        <div className="kcx-main" key={route.section === "templates" ? "templates" : `${route.section}:${route.id ?? ""}`}>
          {route.section === "general" && <GeneralSection />}
          {route.section === "objects" && <ObjectsSection id={route.id} sub={route.sub} />}
          {route.section === "lists" && <ListsSection id={route.id} sub={route.sub} />}
          {route.section === "members" && <MembersSection id={route.id} />}
          {route.section === "email" && <EmailSection id={route.id} />}
          {route.section === "templates" && <TemplatesSection tab={route.id} />}
          {route.section === "rules" && <RulesSection />}
          {route.section === "data" && <><DataSection /><LookUps /></>}
        </div>
      </div>
    </CrmPage>
  );
}

/** When an address names something that isn't there any more. */
export function Gone({ what, section }: { what: string; section: Section }) {
  return <EmptyState title={`This ${what} isn't here`} body="It may have been deleted, or you may not have access to it." action={<button type="button" className="kcx-link" onClick={() => go({ page: "settings", section })}>Back to {SECTIONS.find((s) => s.id === section)?.label.toLowerCase()}</button>} />;
}
