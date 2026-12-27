/* ============================================================
   KANBO CRM: the filters above Tasks and Calls. Each is a button that
   says what it's set to, opens its own picker, and has a cross to clear.
   ============================================================ */
import { useRef, useState, type ReactNode, type RefObject } from "react";
import type { Id } from "../../../../supabase/functions/_shared/crm/types";
import { Icon } from "../../../components/primitives";
import type { IconName } from "../../../data/types";
import { useCrm, useRecordNames } from "../../data/store";
import { MemberPicker, Menu, RecordPicker } from "../../kit";
import { useAnyObjects } from "./bits";

function FilterPill({ icon, name, value, onClear, children }: { icon: IconName; name: string; /** what it's set to, in words */ value: string | null; onClear(): void; children(anchor: RefObject<HTMLButtonElement>, open: boolean, close: () => void): ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  return (
    <span className="kcr-fpill" data-on={value ? true : undefined}>
      <button ref={ref} type="button" aria-haspopup="dialog" aria-expanded={open} aria-label={value ? `${name}: ${value}` : `Filter by ${name.toLowerCase()}`} title={value ?? undefined} onClick={() => setOpen(true)}>
        <Icon name={icon} size={14} sw={1.75} /><span>{value ?? name}</span>{!value && <Icon name="chevronDown" size={12} sw={2} />}
      </button>
      {value && <button type="button" className="kcr-fpill-x" aria-label={`Clear ${name.toLowerCase()}`} onClick={() => { onClear(); ref.current?.focus(); }}><Icon name="x" size={12} sw={2} /></button>}
      {children(ref, open, () => setOpen(false))}
    </span>
  );
}

export function PersonFilter({ value, onChange, name = "Person" }: { value: Id | null; onChange(id: Id | null): void; name?: string }) {
  const crm = useCrm();
  return (
    <FilterPill icon="user" name={name} value={value ? crm.member(value)?.name ?? "Someone who left" : null} onClear={() => onChange(null)}>
      {(ref, open, close) => <MemberPicker value={value ? [value] : []} onChange={(ids) => { onChange(ids[ids.length - 1] ?? null); close(); }} anchorRef={ref} open={open} onClose={close} />}
    </FilterPill>
  );
}
export function RecordFilter({ value, onChange }: { value: Id | null; onChange(id: Id | null): void }) {
  const objects = useAnyObjects();
  const found = useRecordNames(value ? [value] : []);
  return (
    <FilterPill icon="link" name="Record" value={value ? found.get(value)?.name || "A record" : null} onClear={() => onChange(null)}>
      {(ref, open, close) => <RecordPicker objectIds={objects} value={value ? [value] : []} onChange={(ids) => { onChange(ids[ids.length - 1] ?? null); close(); }} anchorRef={ref} open={open} onClose={close} />}
    </FilterPill>
  );
}
export function ChoiceFilter<T extends string>({ value, onChange, name, icon = "calendar", options }: { value: T | null; onChange(v: T | null): void; name: string; icon?: IconName; options: { value: T; label: string }[] }) {
  return (
    <FilterPill icon={icon} name={name} value={options.find((o) => o.value === value)?.label ?? null} onClear={() => onChange(null)}>
      {(ref, open, close) => <Menu anchorRef={ref} open={open} onClose={close} label={name} items={options.map((o) => ({ id: o.value, label: o.label, checked: o.value === value, onSelect: () => onChange(o.value === value ? null : o.value) }))} />}
    </FilterPill>
  );
}
