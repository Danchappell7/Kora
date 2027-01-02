/* KANBO — Calendar: whether booking links are offered at all, for the command menu: it asks as the page does, and draws nothing. */
import { useEffect } from "react";
import { useDesk } from "./desk";
export default function DeskAsk({ me, onReady }: { me: string; onReady(ready: boolean): void }) {
  const ready = useDesk(me).ready === true;
  useEffect(() => onReady(ready), [ready]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}
