/* A small on/off switch for a row or a header. */
export function Switch({ on, label, disabled, title, onChange }: { on: boolean; label: string; disabled?: boolean; title?: string; onChange(on: boolean): void }) {
  return <button type="button" role="switch" className="kcw-switch" aria-checked={on} aria-label={label} title={title} disabled={disabled} onClick={() => onChange(!on)}><span aria-hidden="true" /></button>;
}
