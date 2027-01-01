/* ============================================================
   KANBO CRM, in the phone app: a business card. The phone's own scanner
   takes it and reads the words, they're sorted here (lib/cardText.ts),
   and the form for a new person opens filled in. Checked and saved by
   the person; until then there's nothing of it anywhere.
   ============================================================ */
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { CrmRecord, Values } from "../../../../supabase/functions/_shared/crm/types";
import { Button, Sheet } from "../../../components/primitives";
import { onReading, openPhoneSettings, scanCard, waitingCard } from "../../../lib/cards";
import { readCard } from "../../../lib/cardText";
import { inHand } from "../../../lib/native";
import { useCrm } from "../../data/store";
import { RecordChip } from "../../kit";
import { go } from "../../router";
import { CreateRecord } from "./CreateRecord";
import { fromCard, mayScan } from "./fromCard";

interface Form { values: Values; card?: string[]; likely?: string[] }
type Now = "scanning" | "no_camera" | "not_readable" | "not_ready" | { same: CrmRecord; form: Form } | { form: Form };

/** The country the phone is set to, when it says one. */
const phonesCountry = (): string | null => /-([A-Z]{2})\b/.exec(navigator.language ?? "")?.[1] ?? null;
/** Less than this, and words would only flash by. */
const SLOW_MS = 400;

export function ScanCard({ left, onClose }: { /** the one the phone has kept, from before it shut Kanbo */ left?: boolean; onClose(): void }): JSX.Element {
  const crm = useCrm(), may = mayScan(crm);
  const [now, setNow] = useState<Now>("scanning"), started = useRef(false);
  // the picture is taken: from here it's Kanbo that takes its time, and they can go back
  const [reading, setReading] = useState(!!left), [slow, setSlow] = useState(false);
  useEffect(() => onReading(() => setReading(true)), []);
  useEffect(() => { setSlow(false); if (!reading) return; const t = window.setTimeout(() => setSlow(true), SLOW_MS); return () => window.clearTimeout(t); }, [reading]);
  const scan = async (kept = false) => {
    setNow("scanning"); setReading(kept);
    const lines = await (kept ? waitingCard() : scanCard());
    setReading(true);
    if (!lines) { onClose(); return; }
    if (typeof lines === "string") { setNow(lines); return; }
    const card = readCard(lines, phonesCountry());
    if (!card.name && !card.email && !card.phones.length && !card.company) { setNow("not_readable"); return; }
    const { values, left, likely, same } = await fromCard(crm, card), form = { values, card: left, likely };
    setNow(same ? { same, form } : { form });
  };
  useEffect(() => { if (!may || started.current) return; started.current = true; void scan(left); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  if (!may) return <Say title="You can't add people to this CRM" onClose={onClose} foot={<Button variant="primary" onClick={onClose}>OK</Button>}>To scan cards into it, ask a workspace admin to let you add people.</Say>;
  if (now === "scanning" && slow) return <Say title="Reading the card…" busy onClose={onClose} foot={<Button variant="ghost" onClick={onClose}>Cancel</Button>}>This takes a few seconds, and longer the first time.</Say>;
  // (behind the phone's scanner)
  if (now === "scanning") return <div className="kcs-arriving" role="status"><span className="kspin" aria-hidden="true" /><span className="sr-only">Reading the card…</span></div>;
  if (now === "no_camera") return <Say title="Kanbo can't use the camera" onClose={onClose} foot={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" onClick={() => { openPhoneSettings(); onClose(); }}>Open settings</Button></>}>Allow it in your {inHand()}'s settings.</Say>;
  const again = <><Button variant="ghost" onClick={() => setNow({ form: { values: {} } })}>Type them</Button><Button variant="primary" onClick={() => void scan()}>Try again</Button></>;
  if (now === "not_readable") return <Say title="Kanbo couldn't read that card" onClose={onClose} foot={again}>Try again in better light, or type the details.</Say>;
  // (an Android phone that has just got Kanbo. No light helps: it needs a connection, and a moment)
  if (now === "not_ready") return <Say title={`Your ${inHand()} can't read cards yet`} onClose={onClose} foot={again}>Google Play adds the card reader after Kanbo is installed, and it isn't here yet. Check your connection and try again in a few minutes, or type the details.</Say>;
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

function Say({ title, foot, busy, onClose, children }: { title: string; foot: ReactNode; busy?: boolean; onClose(): void; children: ReactNode }) {
  return <Sheet open onClose={onClose} label={title} title={title} width={420} footer={<><span className="kcr-grow" />{foot}</>}><p className="kcr-say" role={busy ? "status" : undefined}>{busy && <span className="kspin" aria-hidden="true" />}{children}</p></Sheet>;
}
