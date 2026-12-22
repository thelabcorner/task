import type { ReactNode } from "react";
import { Copy } from "lucide-react";
import { cn } from "../lib/utils";

/** A single inspector field grammar for Overview and native diagnostics.
 * The long-value variant keeps paths legible and the copy affordance separate.
 */
export function DetailField({ label, children, copy, onCopy, secondary, multiline = false }: {
  label: string;
  children: ReactNode;
  copy?: string;
  onCopy?: (value: string) => void;
  secondary?: string;
  multiline?: boolean;
}) {
  return <div className={cn("detail-field", multiline && "detail-field-multiline")}>
    <span className="detail-label">{label}</span>
    <div className="detail-value">
      <span className="detail-reading">
        {children}
        {secondary && <small className="detail-reading-secondary">{secondary}</small>}
      </span>
      {copy != null && onCopy && <button type="button" className="copy-inline"
        aria-label={"Copy " + label} title={"Copy " + label}
        onClick={() => onCopy(copy)}><Copy size={12} aria-hidden="true"/></button>}
    </div>
  </div>;
}
