/* Moving from another CRM: what to bring over, in the order that makes the links work, ticked off as it's done. */
import { useEffect, useState } from "react";
import type { CrmImport } from "../../../../supabase/functions/_shared/crm/types";
import { Icon } from "../../../components/primitives";
import type { CrmRoute } from "../../contracts";
import { useCrm } from "../../data/store";
import { CrmLink } from "../../router";
import { count } from "../settings/bits";

const FROM: { name: string; how: string | string[] }[] = [
  { name: "HubSpot", how: "Look for Export above the table of contacts, companies or deals, and choose every property. Notes and tasks usually come out of a report or their own table." },
  { name: "Pipedrive", how: "Look for Export in the menu above each list, or in the settings, where people, organisations, deals, notes and activities each have a file." },
  { name: "Attio", how: [
    "Open companies, then people, deals and each of your lists, with every column you want to keep on show: only those come out. Press Import / Export at the top right, then “Export view as CSV”.",
    "For notes and tasks, an admin can export everything at once: the workspace's name, Workspace settings, General, “Export Workspace data”, then “Start new export”. That comes as a zip. Open it on your computer, and bring in the files inside it one at a time.",
    "What Attio filled in by itself comes out empty, and emails don't come out at all. Connect your mailbox in the CRM's settings, and Kanbo reads your recent ones from there.",
  ] },
  { name: "a spreadsheet", how: "One sheet for each kind of record, with one row of column names on top. An Excel file works as it is." },
];

export function Guide() {
  const crm = useCrm();
  const [past, setPast] = useState<CrmImport[]>([]);
  // it helps to see what's done, but the steps work without it
  useEffect(() => { let gone = false; crm.backend.imports().then((all) => { if (!gone) setPast(all); }, () => {}); return () => { gone = true; }; }, [crm.backend]);
  const done = (test: (i: CrmImport) => boolean) => past.filter((i) => i.status === "done" && test(i)).reduce((n, i) => n + (i.counts?.created ?? 0) + (i.counts?.updated ?? 0), 0);
  const of = (slug: string) => crm.objects.find((o) => o.slug === slug && o.enabled);
  const objects = [["companies", "First, so people and deals have something to belong to."], ["people", "With a column for their company: its name, or better its website."], ["deals", "With their company, their people, their stage and who owns them."]].flatMap(([slug, why]) => { const o = of(slug); return o ? [{ title: o.plural, why, to: { page: "import", objectSlug: slug } as CrmRoute, n: done((i) => i.kind === "records" && i.objectId === o.id && !i.listId) }] : []; });
  const steps: { title: string; why: string; to?: CrmRoute; n: number }[] = [
    ...objects,
    { title: "Lists", why: "Choose the list under “Import into”. A file that came out of a list somewhere else can make its own. Its records are matched, and the list's own columns go in with them.", n: done((i) => i.kind === "records" && !!i.listId) },
    { title: "Notes", why: "Each finds its record by email, website, name, or the ID it had. The date and who wrote it are kept.", to: { page: "import", tab: "notes" }, n: done((i) => i.kind === "notes") },
    { title: "Tasks", why: "With their due dates, and who they're for. Nobody is sent a notice.", to: { page: "import", tab: "tasks" }, n: done((i) => i.kind === "tasks") },
  ];
  return (
    <section className="kcx-guide" aria-labelledby="kcx-guide-h">
      <h3 id="kcx-guide-h" className="kcx-h2">Moving from another CRM</h3>
      <p className="kcx-body">Export a file for each of these and bring them in from the top. Rows that are here already are matched, so you can import a newer file later. If a file has record IDs they're kept, as “Old ID”: a newer file finds the same records by them, and so do notes and tasks.</p>
      <ol className="kcx-plain kcx-guide-steps">
        {steps.map((s, i) => {
          const inside = <><i aria-hidden="true" data-done={s.n > 0 || undefined}>{s.n > 0 ? <Icon name="check" size={12} sw={2.5} /> : i + 1}</i><span><strong>{s.title}</strong><span>{s.why}</span></span>{s.n > 0 && <em>{count(s.n, "row")} in</em>}</>;
          return <li key={s.title}>{s.to ? <CrmLink to={s.to} className="kcx-guide-step">{inside}<Icon name="chevronRight" size={14} /></CrmLink> : <div className="kcx-guide-step">{inside}</div>}</li>;
        })}
      </ol>

      <div className="kcx-from">{FROM.map((f) => <details key={f.name}><summary>Getting files out of {f.name}</summary>{[f.how].flat().map((p) => <p key={p} className="kcx-body">{p}</p>)}</details>)}</div>
    </section>
  );
}
