/* KANBO CRM KIT: the frame of a page: where you are, what you can do, then the page. */
import { Fragment } from "react";
import type { CrmPageProps } from "../contracts";
import { CrmLink } from "../router";
import { Icon } from "../../components/primitives/Icon";
import "./kit.css";

export function CrmPage({ title, icon, crumbs, actions, toolbar, children, fill }: CrmPageProps) {
  return (
    <div className="kck-page" data-fill={fill || undefined}>
      <header className="kck-page-head">
        <div className="kck-page-where">
          {!!crumbs?.length && (
            <nav className="kck-crumbs" aria-label="Breadcrumb">
              {crumbs.map((c, i) => <Fragment key={i}>{c.to ? <CrmLink to={c.to}><Icon name="chevronLeft" size={18} sw={1.75} /><span>{c.label}</span></CrmLink> : <span>{c.label}</span>}<Icon name="chevronRight" size={12} sw={1.75} /></Fragment>)}
            </nav>
          )}
          {icon && <span className="kck-page-icon" aria-hidden="true">{icon}</span>}
          <h1 className="kck-page-title">{title}</h1>
        </div>
        {actions && <div className="kck-page-actions">{actions}</div>}
      </header>
      {toolbar && <div className="kck-page-tools">{toolbar}</div>}
      <div className="kck-page-body">{children}</div>
    </div>
  );
}
