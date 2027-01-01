/* ============================================================
   KANBO CRM, in the phone app: a business card. The phone's own scanner
   takes it and reads the words, they're sorted here (lib/cardText.ts),
   and the form for a new person opens filled in. Checked and saved by
   the person; until then there's nothing of it anywhere.
   ============================================================ */
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { CrmRecord, Values } from "../../../../supabase/functions/_shared/crm/types";
import { Button, Sheet } from "../../../components/primitives";
import { openPhoneSettings, scanCard } from "../../../lib/cards";
import { readCard } from "../../../lib/cardText";
import { inHand } from "../../../lib/native";
import { useCrm } from "../../data/store";
import { RecordChip } from "../../kit";
import { go } from "../../router";
import { CreateRecord } from "./CreateRecord";
import { fromCard, mayScan } from "./fromCard";

interface Form { values: Values; card?: string[] }
type Now = "scanning" | "no_camera" | "not_readable" | { same: CrmRecord; form: Form } | { form: Form };

export function ScanCard({ onClose }: { onClose(): void }): JSX.Element {
  const crm = useCrm(), may = mayScan(crm);
  const [now, setNow] = useState<Now>("scanning"), started = useRef(false);
  const scan = async () => {
    setNow("scanning");
    const lines = await scanCard();
    if (!lines) { onClose(); return; }
    if (typeof lines === "string") { setNow(lines); return; }
    const card = readCard(lines);
    if (!card.name && !card.email && !card.phones.length && !card.company) { setNow("not_readable"); return; }
    const { values, left, same } = await fromCard(crm, card), form = { values, card: left };
    setNow(same ? { same, form } : { form });
  };
  useEffect(() => { if (!may || started.current) return; started.current = true; void scan(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  if (!may) return <Say title="You can't add people to this CRM" onClose={onClose} foot={<Button variant="primary" onClick={onClose}>OK</Button>}>To scan cards into it, ask a workspace admin to let you add people.</Say>;
  // (behind the phone's scanner, and for the moment it takes to read what it saw)
  if (now === "scanning") return <div className="kcs-arriving" role="status"><span className="kspin" aria-hidden="true" /><span className="sr-only">Reading the card…</span></div>;
  if (now === "no_camera") return <Say title="Kanbo can't use the camera" onClose={onClose} foot={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" onClick={() => { openPhoneSettings(); onClose(); }}>Open settings</Button></>}>Allow it in your {inHand()}'s settings.</Say>;
  if (now === "not_readable") return <Say title="Kanbo couldn't read that card" onClose={onClose} foot={<><Button variant="ghost" onClick={() => setNow({ form: { values: {} } })}>Type them</Button><Button variant="primary" onClick={() => void scan()}>Try again</Button></>}>Try again in better light, or type the details.</Say>;
  if ("same" in now) {
    const { same, form } = now;
    return (
      <Say title="Already in your CRM" onClose={onClose} foot={<><Button variant="ghost" onClick={() => setNow({ form })}>Carry on</Button><Button variant="primary" onClick={() => { onClose(); go({ page: "record", slug: "people", id: same.id }); }}>Open them</Button></>}>
        Someone with this email is already in your CRM. <span className="kcr-inert" {...{ inert: "" }}><RecordChip id={same.id} record={same} /></span>
      </Say>
    );
  }
  return <CreateRecord objectId={crm.object("people")!.id} {...now.form} onClose={onClose} />;
}
export default ScanCard;

function Say({ title, foot, onClose, children }: { title: string; foot: ReactNode; onClose(): void; children: ReactNode }) {
  return <Sheet open onClose={onClose} label={title} title={title} width={420} footer={<><span className="kcr-grow" />{foot}</>}><p className="kcr-say">{children}</p></Sheet>;
}
