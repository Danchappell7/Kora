/* KANBO — Calendar: its keys, on one sheet ( ? ). */
import { Fragment } from "react";
import { Kbd, Sheet } from "../../primitives";
import { BLOCK_KEYS, CAL_KEYS } from "../keys";
const Row = ({ keys, label }: { keys: string; label: string }) => <div><dt>{label}</dt><dd>{keys.split(" / ").map((x, i) => <Fragment key={x}>{i > 0 && " "}<Kbd>{x}</Kbd></Fragment>)}</dd></div>;
/** only the ones that do something here. make: something new; events: they can be changed */
export function KeysList({ open, onClose, make, events, view }: { open: boolean; onClose(): void; make: boolean; events: boolean; view: "days" | "month" | "list" }) {
  return (
    <Sheet open={open} onClose={onClose} label="Keys in the calendar" title="Keys in the calendar" width={440}>
      <dl className="kcp-keys">{CAL_KEYS.filter((k) => (k.needs === "make" ? make : k.needs !== "events" || events)).map((k) => <Row key={k.keys} keys={k.keys} label={k.keys === "C" && !events ? "New task" : k.label} />)}</dl>
      <h3 className="kcp-keyson">On something in the calendar</h3>
      <dl className="kcp-keys">{BLOCK_KEYS.filter((k) => (!k.needs || make) && !k.not?.includes(view)).map((k) => <Row key={k.keys} {...k} />)}</dl>
      <p className="kcp-hint">Tab goes to what’s in the calendar. G then a letter goes to another page, as everywhere.</p>
    </Sheet>
  );
}
