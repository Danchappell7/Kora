/* For Kanbo's own admin, who sets the CRM up: the step that's still to do, in a line above every page. Nobody else sees it,
   and it says nothing unless it's sure (lib/crmSetup.ts). */
import { useEffect, useState } from "react";
import { Icon } from "../../components/primitives";
import { CRM_LEFT, crmLeft, type CrmLeft } from "../../lib/crmSetup";
import { isKanboAdmin } from "../access";

export function SetupLeft() {
  const [left, setLeft] = useState<CrmLeft | null>(null);
  useEffect(() => {
    if (!isKanboAdmin()) return;
    let on = true;
    void crmLeft().then((l) => { if (on) setLeft(l); });
    return () => { on = false; };
  }, []);
  if (!left) return null;
  const { says, step, href, again } = CRM_LEFT[left];
  return (
    <div className="kcs-offline kcs-setup" role="status">
      <Icon name="alert" size={14} sw={1.75} />
      <span>{says} Do <a href={href} target="_blank" rel="noopener noreferrer">{step} in DEPLOYMENT.md<span className="sr-only"> (opens in a new tab)</span></a>{again ? " again" : ""}. Only Kanbo's admin sees this.</span>
      <button type="button" onClick={() => window.location.reload()}>Check again</button>
    </div>
  );
}
