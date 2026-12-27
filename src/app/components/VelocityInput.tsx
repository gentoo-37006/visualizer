import { useState } from "react";
import { velocityConstraint, setVelocityConstraint } from "../velocityConstraint";
import { isNumericDraft } from "../plannerUtils";
import styles from "../page.module.css";

export function VelocityInput({ modifiers, inherited, onChange }: {
  modifiers?: string;
  inherited?: string;
  onChange: (source?: string) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const limit = velocityConstraint(modifiers);
  const fallback = velocityConstraint(inherited);
  return (
    <label className={styles.inputGroup}>
      <span className={styles.inputLabel}>Max vel (in/s)</span>
      <input className={styles.inputField} type="text" inputMode="decimal"
        value={draft ?? (limit === undefined ? "" : Number.isInteger(limit) ? limit.toFixed(1) : String(limit))}
        placeholder={fallback === undefined ? "Auto" : String(fallback)}
        onChange={event => {
          if (isNumericDraft(event.target.value)) setDraft(event.target.value);
        }}
        onKeyDown={event => {
          if (event.key === "Enter") event.currentTarget.blur();
        }}
        onBlur={event => {
          const value = Number(event.target.value);
          if (Number.isFinite(value) && value >= 0 && (value || undefined) !== limit) {
            onChange(setVelocityConstraint(modifiers, value || undefined));
          }
          setDraft(null);
        }}
      />
    </label>
  );
}
