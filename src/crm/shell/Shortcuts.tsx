/* KANBO CRM — every key, in one sheet ("?"). */
import { Kbd, Sheet } from "../../components/primitives";
import { useCrm } from "../data/store";
import { keysFor } from "./nav";

const mac = typeof navigator !== "undefined" && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent);
const keyText = (k: string) => (mac ? k : k.replace("⌘", "Ctrl ").trim());

export function Shortcuts({ onClose }: { onClose(): void }) {
  const crm = useCrm();
  return (
    <Sheet open onClose={onClose} label="Keyboard shortcuts" title="Keyboard shortcuts" width={760}>
      <div className="kcs-keys">
        {keysFor(crm).map((g) => (
          <section key={g.group} className="kcs-keys-group" aria-label={g.group}>
            <h3>{g.group}</h3>
            <dl>
              {g.rows.map((r) => (
                <div key={`${r.keys}-${r.label}`}>
                  <dt>{r.label}</dt>
                  <dd>{r.keys.split(" / ").map((alt, i) => (
                    <span key={alt}>{i > 0 && <i>or</i>}{alt.split(" ").map((k) => <Kbd key={k}>{keyText(k)}</Kbd>)}</span>
                  ))}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Sheet>
  );
}
export default Shortcuts;
