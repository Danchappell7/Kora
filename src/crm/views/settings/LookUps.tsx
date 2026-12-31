/* Settings › Data: what Kanbo looks up outside the CRM, and exactly what it sends to do it. */
import { useState } from "react";
import type { CrmSettings } from "../../../../supabase/functions/_shared/crm/types";
import { Toggle } from "../../../components/primitives";
import { aiShown } from "../../data/backend";
import { useCrm } from "../../data/store";
import { AdminsOnly } from "./General";
import { Block, Field, Note, useSave } from "./bits";

export function LookUps() {
  const crm = useCrm();
  const [busy, save] = useSave();
  const s = crm.settings, on = s.lookUps !== false, web = !!s.aiWeb, daily = s.aiWebDaily ?? 50;
  const [most, setMost] = useState<string | null>(null);
  const [bad, setBad] = useState(false);
  const off = !crm.isAdmin || busy, ai = aiShown(crm);
  const put = (patch: Partial<CrmSettings>) => save((b) => b.saveSettings(patch));
  const setDaily = async () => {
    if (most === null) return;
    const n = Number(most);
    if (!Number.isInteger(n) || n < 1 || n > 500) { setBad(true); return; }
    if (n !== daily && !(await put({ aiWebDaily: n }))) return;
    setMost(null);
  };
  return (
    <Block title="What Kanbo looks up" body={ai ? "Two ways to save typing what's already public. Each is yours to switch off." : "It saves typing what's already public. Yours to switch off."}>
      <div className="kcx-form">
        <Toggle label="Look up companies" description="Reads a new company's own website for its description, logo and social pages, and fills in what's empty. Up to 200 a day. It never writes over what someone typed." checked={on} disabled={off} onChange={(lookUps) => { void put({ lookUps }); }} />
        {!crm.functions && on && <p className="kcx-hint">It starts once setup is finished.</p>}
        {ai && <Toggle label="Research on the web" description="Kanbo AI searches the web to answer a question about a person or company: from their page, in Ask, in AI attributes and in workflows. Every answer comes with its sources. Each search uses your workspace's AI allowance." checked={web} disabled={off} onChange={(aiWeb) => { void put({ aiWeb }); }} />}
        {ai && web && (
          <div className="kcx-narrow">
            <Field label="Most in a day" error={bad ? "Choose a whole number from 1 to 500." : null} hint="For the whole workspace. The count starts again each day.">
              {(p) => <input {...p} className="kfield kcx-days" type="number" inputMode="numeric" min={1} max={500} disabled={!crm.isAdmin} value={most ?? String(daily)} onChange={(e) => { setMost(e.target.value); setBad(false); }} onBlur={() => { void setDaily(); }} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void setDaily(); } else if (e.key === "Escape" && most !== null) { e.stopPropagation(); setMost(null); setBad(false); } }} />}
            </Field>
          </div>
        )}
        {ai && <Note><p><strong>What research sends:</strong> the person's or company's name, their website, and the question. Nothing else on the record goes out: no email addresses, phone numbers, notes or amounts.</p></Note>}
        <AdminsOnly />
      </div>
    </Block>
  );
}
