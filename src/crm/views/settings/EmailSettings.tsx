/* Settings › Email and calendar: your mailboxes and who sees them; and, for admins, what the whole CRM does with email. */
import { useState } from "react";
import type { CrmMailbox, CrmSettings } from "../../../../supabase/functions/_shared/crm/types";
import { Button, Icon, Pill } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import { useCrm } from "../../data/store";
import { MemberChip } from "../../kit";
import { CrmLink } from "../../router";
import { ConnectMailbox } from "../email/connect";
import { AddressList, type AddressListProps } from "./AddressList";
import { AdminsOnly } from "./General";
import { Mailbox, RemoveMailbox, SHARE_SAY } from "./Mailbox";
import { OptOuts } from "./OptOuts";
import { Block, Check, Choices, Field, Note, useSave } from "./bits";

/** /settings/email/<this>: everyone who asked not to be emailed. */
export const OPT_OUTS = "opt-outs";

export function EmailSection({ id }: { id?: string }) { return id === OPT_OUTS ? <OptOuts /> : <Email />; }
function Email() {
  const crm = useCrm();
  const mine = crm.mailboxes.filter((m) => m.userId === crm.me.id), others = crm.mailboxes.filter((m) => m.userId !== crm.me.id);
  const [adding, setAdding] = useState(false), [removing, setRemoving] = useState<CrmMailbox | null>(null);
  return (
    <>
      {!crm.functions && <Note>Email, AI and automations switch on once setup is finished. You can choose the settings below now.</Note>}
      {crm.functions && (
        <Block title="Your mailboxes" body={mine.length > 0 && "Kanbo keeps who you were in touch with and when. What an email says stays in your mailbox, and is read only when someone you allow opens it."} action={mine.length > 0 && !adding && <Button size="sm" icon="plus" onClick={() => setAdding(true)}>Add a mailbox</Button>}>
          {mine.map((m) => <Mailbox key={m.id} mailbox={m} />)}
          {(!mine.length || adding) && <ConnectMailbox compact={mine.length > 0} onDone={() => setAdding(false)} />}
        </Block>
      )}
      {others.length > 0 && (
        <Block title="Teammates' mailboxes" body="Each person decides what they share.">
          <ul className="kcx-plain kcx-table">
            {others.map((m) => {
              const gone = !crm.member(m.userId);
              return <li key={m.id} className="kcx-access-row"><MemberChip id={m.userId} size={20} nameless /><span className="kcx-open">{m.address}</span><span>{gone ? "They've left, so nothing new comes in" : <>{SHARE_SAY[m.share]}{m.shareWith.includes(crm.me.id) ? ", and everything with you" : ""}</>}</span>{gone ? crm.isAdmin && <Button size="sm" variant="ghost" aria-label={`Take out ${m.address}`} onClick={() => setRemoving(m)}>Take it out</Button> : !m.enabled && <Pill tone="neutral">Paused</Pill>}</li>;
            })}
          </ul>
          {removing && <RemoveMailbox mailbox={removing} onClose={() => setRemoving(null)} />}
        </Block>
      )}
      <Capture />
      <Footer />
    </>
  );
}
/* ------------------------------------------------------------ for the whole CRM */

function Capture() {
  const crm = useCrm();
  const [busy, save] = useSave();
  const s = crm.settings;
  const put = (patch: Partial<CrmSettings>) => save((b) => b.saveSettings(patch));
  const off = !crm.isAdmin || busy;
  return (
    <>
      <Block title="New people from email" body="When someone who isn't in the CRM emails you, or you email them.">
        <Choices<CrmSettings["recordCreation"]> label="Make a record for" value={s.recordCreation} disabled={off} onChange={(recordCreation) => { void put({ recordCreation }); }} options={[
          { value: "selective", title: "People you've written to", body: "Only when someone on the team has sent them an email or met them. Newsletters and cold emails stay out." },
          { value: "all", title: "Everyone", body: "Anyone who writes, even once. Addresses that look automatic are always left out." },
          { value: "none", title: "Nobody", body: "Only records you make yourself. Email still shows on people who are already here." },
        ]} />
        {s.recordCreation !== "none" && <Check checked={s.createCompanies} disabled={off} onChange={(createCompanies) => { void put({ createCompanies }); }}>Make their company too, from the address (never for Gmail, Outlook and the like)</Check>}
        <AdminsOnly />
      </Block>
      <Addresses title="Never bring in, for anyone" body="Email with these addresses or websites stays out of the CRM entirely, in everyone's mailbox: your solicitor, a recruiter. Everyone on the team can see this list. For ones that are nobody else's business, use “Keep out of this mailbox” on your own mailbox above. What's already here stays."
        value={s.blockList} disabled={!crm.isAdmin} placeholder="name@example.com or example.com" empty="Nothing is kept out yet." onChange={(blockList) => put({ blockList })} />
      <Addresses title="Never show what it's about" body="Who and when are kept, but subject lines are hidden from everyone except the person whose email it is, whatever they share."
        value={s.protectedList} disabled={!crm.isAdmin} placeholder="name@example.com or example.com" empty="Nothing is on this list yet." onChange={(protectedList) => put({ protectedList })} />
    </>
  );
}

function Addresses({ title, body, ...list }: { title: string; body: string } & Omit<AddressListProps, "label">) {
  return <Block title={title} body={body}><AddressList label={title} {...list} /></Block>;
}

function Footer() {
  const crm = useCrm();
  const toast = useToast();
  const [busy, save] = useSave();
  const [text, setText] = useState(crm.settings.unsubscribeText), [address, setAddress] = useState(crm.settings.postalAddress);
  const dirty = text !== crm.settings.unsubscribeText || address !== crm.settings.postalAddress;
  const put = async () => { if (await save((b) => b.saveSettings({ unsubscribeText: text.trim(), postalAddress: address.trim() }))) toast.success("Saved"); };
  return (
    <Block title="Group emails and sequences" body="Goes under every group email and sequence step. A way to opt out, and where you're based, are the law in many countries.">
      <form className="kcx-form" onSubmit={(e) => { e.preventDefault(); void put(); }}>
        <Field label="Opt-out line" hint="Kanbo adds the link after it. Left empty, it says “Unsubscribe”.">{(p) => <input {...p} className="kfield" disabled={!crm.isAdmin} value={text} maxLength={300} placeholder="Rather not hear from us?" onChange={(e) => setText(e.target.value)} />}</Field>
        <Field label="Your business address">{(p) => <textarea {...p} className="kfield" rows={2} disabled={!crm.isAdmin} value={address} maxLength={500} placeholder={"1 Example Street, London E1 6AN"} onChange={(e) => setAddress(e.target.value)} />}</Field>
        {crm.isAdmin && <div className="kcx-acts"><Button type="submit" variant="primary" loading={busy} disabled={!dirty}>Save</Button></div>}
      </form>
      <CrmLink className="kcx-place kcx-place-line" to={{ page: "settings", section: "email", id: OPT_OUTS }}><Icon name="users" size={16} sw={1.75} /><span><strong>People who opted out</strong><span>See who, add people, or bring a list from another tool.</span></span><Icon name="chevronRight" size={14} /></CrmLink>
    </Block>
  );
}
