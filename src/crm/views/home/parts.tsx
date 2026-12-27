/* KANBO CRM — a section of Home, and what it shows while it loads or when it can't. */
import { useId, type ReactNode } from "react";
import { Segmented } from "../../../components/primitives";
import { Skeleton } from "../../kit";

export function Part({ title, count, action, children }: { title: string; count?: number; action?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <section className="kcs-part" aria-labelledby={id}>
      <header><h3 id={id}>{title}{count ? <span>{count.toLocaleString("en-GB")}</span> : null}</h3>{action}</header>
      {children}
    </section>
  );
}
/** loading, a failure with Retry, or what there is */
export function Loaded({ state, onRetry, what, children, rows = 3 }: { state: "loading" | "ready" | "error"; onRetry(): void; what: string; children: ReactNode; rows?: number }) {
  if (state === "loading") return <Skeleton rows={rows} label={`Loading ${what}`} />;
  if (state === "error") return <p className="kcs-part-note" role="alert">{`Your ${what} didn't load.`} <button type="button" className="kcs-textbtn" onClick={onRetry}>Try again</button></p>;
  return <>{children}</>;
}

export type Whose = "mine" | "all";
/** Mine or everyone's, offered only when the two differ. */
export function WhoseSwitch({ label, value, onChange }: { label: string; value: Whose; onChange(v: Whose): void }) {
  return <Segmented ariaLabel={label} value={value} onChange={onChange} options={[{ value: "mine", label: "Mine" }, { value: "all", label: "Everyone's" }]} />;
}
