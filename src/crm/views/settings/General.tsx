/* Settings › General: the currency, what the AI knows about you, and where everything else is. */
import type { CrmSettings } from "../../../../supabase/functions/_shared/crm/types";
import { Icon } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import type { CrmRoute } from "../../contracts";
import { aiOff, aiShown } from "../../data/backend";
import { useCrm, useSide } from "../../data/store";
import { Skeleton } from "../../kit";
import { CrmLink } from "../../router";
import type { IconName } from "../../../data/types";
import { Currency } from "./AttributeDialog";
import { Block, LongText, Note, count, useSave } from "./bits";

export function AdminsOnly({ children }: { children?: string }) {
  const crm = useCrm();
  const admins = crm.members.filter((m) => m.role === "owner" || m.role === "admin").map((m) => m.name);
  if (crm.isAdmin) return null;
  return <Note>{children ?? "Only workspace admins can change this."}{admins.length ? ` Ask ${admins.slice(0, 3).join(" or ")}.` : ""}</Note>;
}

export function GeneralSection() {
  const crm = useCrm();
  const toast = useToast();
  const [busy, save] = useSave();
  const live = crm.objects.filter((o) => o.enabled), lists = crm.lists.filter((l) => !l.archived);
  const team = crm.members.filter((m) => m.role !== "guest");
  const places: { to: Extract<CrmRoute, { page: "settings" }>["section"]; icon: IconName; title: string; body: string }[] = [
    { to: "objects", icon: "layers", title: "Objects", body: `${live.map((o) => o.plural).slice(0, 3).join(", ")}${live.length > 3 ? ` and ${live.length - 3} more` : ""}. What each one holds and how its page looks.` },
    { to: "lists", icon: "list", title: "Lists", body: lists.length ? `${count(lists.length, "list")}. Their details, stages and who sees them.` : "Pipelines and processes. None yet." },
    { to: "members", icon: "users", title: "People and access", body: `${count(team.length, "person", "people")}, and what each of them can see and change.` },
    { to: "email", icon: "mail", title: "Email and calendar", body: crm.mailboxes.length ? `${count(crm.mailboxes.length, "mailbox", "mailboxes")} in the CRM. What's shared, and what's kept out.` : "Bring your conversations in, and choose what teammates see." },
    { to: "rules", icon: "check", title: "Rules", body: crm.rules.length ? `${count(crm.rules.filter((r) => r.enabled).length, "rule")} on. What must be filled in, and when.` : "Ask for the right details at the right moment." },
    { to: "templates", icon: "notes", title: "Templates", body: "Emails, notes and call summaries the team writes often, ready to start from." },
    { to: "data", icon: "archive", title: "Data", body: "Import, export and backups, and what Kanbo looks up on the web." },
  ];
  return (
    <>
      {!crm.ai && aiShown(crm) && <Note>{aiOff(crm)} Everything else works now.</Note>}
      <Block title="Currency" body="New currency attributes start with this. Ones you already have keep theirs.">
        <div className="kcx-narrow">
          {crm.isAdmin
            ? <Currency label="Default currency" value={crm.settings.currency} onChange={(currency) => { if (!busy) void save((b) => b.saveSettings({ currency })).then((s) => { if (s) toast.success(`New amounts will be in ${currency}`); }); }} />
            : <><p className="kcx-static">{crm.settings.currency}</p><AdminsOnly /></>}
        </div>
      </Block>
      {aiShown(crm) && <AboutUs />}
      <Block title="Everything else">
        <div className="kcx-places">
          {places.map((p) => <CrmLink key={p.to} className="kcx-place" to={{ page: "settings", section: p.to }}><Icon name={p.icon} size={16} sw={1.75} /><span><strong>{p.title}</strong><span>{p.body}</span></span></CrmLink>)}
        </div>
      </Block>
    </>
  );
}

/** What the AI is told before it answers anything: the business, set by admins, and each person's own few lines. */
function AboutUs() {
  const crm = useCrm();
  const toast = useToast();
  const [, save] = useSave();
  const mine = useSide<string>("crm:ai-profile", (b) => b.aiProfile());
  const saved: CrmSettings["aiBackground"] = crm.settings.aiBackground ?? "";
  return (
    <Block title="What Kanbo AI knows" body="Read before every answer: in Ask, AI attributes, emails it drafts, call summaries and workflows. It's background, so it won't act on it by itself, and none of it goes out with a web search.">
      {crm.isAdmin || !saved ? (
        <LongText label="About your business" saved={saved} max={4000} rows={6} disabled={!crm.isAdmin} hint={crm.isAdmin ? "What you sell and who to, what a good customer looks like, words you use and words you avoid. Everyone on the team can read it." : "Nothing yet. An admin can write this."}
          placeholder="We fit out offices across the north of England. A good lead has 50 or more people and a lease ending within a year. We say clients, never customers."
          onSave={async (aiBackground) => { const ok = !!(await save((b) => b.saveSettings({ aiBackground }))); if (ok) toast.success("Saved. It counts from the next answer."); return ok; }} />
      ) : <div className="kcx-field"><span className="kcx-label">About your business</span><p className="kcx-body kcx-said">{saved}</p><AdminsOnly /></div>}
      {mine.data !== undefined ? (
        <LongText label="About you" saved={mine.data} max={2000} rows={4} hint="Your role, who you look after and how you like to write. Only for answers that are yours alone: in Ask, emails it drafts for you, and workflows you describe. Nobody else sees it."
          placeholder="I look after partnerships in the north. Keep emails short and sign off with Best."
          onSave={async (text) => { try { await crm.backend.saveAiProfile(text); mine.set(() => text); toast.success("Saved. It counts from the next answer."); return true; } catch (e) { toast.error(e instanceof Error && e.message ? e.message : "That didn't save. Try again."); return false; } }} />
      ) : mine.state === "error" ? <Note tone="error">{mine.error} <button type="button" className="kcx-link" onClick={mine.reload}>Try again</button></Note> : <Skeleton rows={2} />}
    </Block>
  );
}
