import { cn } from "../lib/utils";

export function CompactSwitch({ checked, onChange, label, disabled = false }: {
  checked: boolean;
  onChange: (value: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return <button type="button" role="switch" aria-checked={checked} aria-label={label}
    disabled={disabled} className={cn("compact-switch", checked && "checked")}
    onClick={event => { event.stopPropagation(); onChange(!checked); }}>
    <span className="compact-switch-thumb" aria-hidden="true"/>
  </button>;
}
