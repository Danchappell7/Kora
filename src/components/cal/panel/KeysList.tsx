/* KANBO — Calendar: its keys, on one sheet ( ? ). */
import { Fragment } from "react";
import { Kbd, Sheet } from "../../primitives";
import { CAL_KEYS } from "../keys";
/** only the ones that do something here. make: something new; events: they can be changed */
export function KeysList({ open, onClose, make, events }: { open: boolean; onClose(): void; make: boolean; events: boolean }) {
  return (
    <Sheet open={open} onClose={onClose} label="Keys in the calendar" title="Keys in the calendar" width={440}>
      <dl className="kcp-keys">{CAL_KEYS.filter((k) => (k.needs === "make" ? make : k.needs !== "events" || events)).map((k) => <div key={k.keys}><dt>{k.keys === "C" && !events ? "New task" : k.label}</dt><dd>{k.keys.split(" / ").map((x, i) => <Fragment key={x}>{i > 0 && " "}<Kbd>{x}</Kbd></Fragment>)}</dd></div>)}</dl>
      <p className="kcp-hint">On a block, the arrows go to the next one and Enter opens it. G then a letter goes to another page, and / searches, as everywhere.</p>
    </Sheet>
  );
}
