/* ============================================================
   KANBO CRM — Campaigns: something here that was made in Canva, a whole email
   or one picture: change it there, and bring in what was changed.
   ============================================================ */
import { useEffect, useRef } from "react";
import { Button } from "../../../components/primitives";
import { useCrm } from "../../data/store";
import { useLooks } from "../email/parts";
import { designAt, useCanva } from "./useCanva";
import { useAgain } from "./useSetup";
import "./designer.css";
import "./canva.css";

/** Has it changed in Canva since it came in? Looked at when they come back to the page; what's here stays until they say. */
function useNewer(id: string | undefined, at: string | undefined): boolean {
  const { data, reload } = useAgain<string | null>(`mkt-canva-at:${at ? id : ""}`, (b) => (at && id ? b.mktCanvaDesign(id).then((d) => d.changedAt) : Promise.resolve(null)));
  const [looks] = useLooks(), last = useRef(0);
  // (coming back is told twice: the window, and what's in it)
  useEffect(() => { if (looks && Date.now() - last.current > 1_000) { last.current = Date.now(); reload(); } }, [looks, reload]);
  return !!data && !!at && Date.parse(data) > Date.parse(at);
}
/** The ways on: change it in Canva, and bring in what was changed. */
export function InCanva({ design: { id, at }, onLatest, onFile }: { design: { /** none: it isn't known which */ id?: string; /** how old it is, when it came through a connection */ at?: string }; onLatest(): void; /** a whole email can come as a file too */ onFile?(): void }): JSX.Element {
  const demo = useCrm().backend.kind === "demo", canva = useCanva(), { connected, waiting } = canva, newer = useNewer(id, connected ? at : undefined);
  const latest = connected && !!id, ask = !!at && !!canva.data?.ready && !connected;
  return (
    <div className="kcm-cv-in">
      <div role="status">{newer ? <p className="kcm-cv-newer">This has changed in Canva. Bring in the latest?</p> : ask && <p>{waiting ? "Canva is open in another tab. Connect it there and this page carries on by itself." : "Connect your Canva to bring in what’s changed there."}</p>}</div>
      {ask && canva.error && <p className="kcm-d-bad" role="alert">{canva.error}</p>}
      <div>
        {id && <a className="kbtn" data-variant={newer ? "ghost" : "secondary"} data-size="sm" href={designAt(id, demo)} target="_blank" rel="noopener noreferrer"><span className="kbtn-label">Edit in Canva</span><span className="sr-only"> (opens in a new tab)</span></a>}
        {/* (one button, so the keys stay on it once it's connected) */}
        {(latest || ask) && <Button size="sm" variant={newer ? "primary" : "secondary"} loading={canva.busy} onClick={latest ? onLatest : () => void canva.connect()}>{latest ? "Bring in the latest" : waiting ? "Open Canva again" : "Connect to Canva"}</Button>}
        {onFile && !latest && (!id || canva.state !== "loading") && <Button size="sm" variant={ask ? "ghost" : "secondary"} onClick={onFile}>Bring in a new file</Button>}
      </div>
    </div>
  );
}
