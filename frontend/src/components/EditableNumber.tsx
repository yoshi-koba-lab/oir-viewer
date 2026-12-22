import { useRef, useState } from 'react';

interface Props {
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
  /** Decimal places kept. */
  digits?: number;
  label?: string;
  disabled?: boolean;
  /** Narrow and centred, for the strip beside the image. */
  narrow?: boolean;
}

/** A number field that takes effect on Enter or on leaving it; Escape undoes. */
export function EditableNumber({
  value, min, max, onChange, digits = 0, label, disabled = false, narrow = false,
}: Props) {
  // What is being typed, or null while the field simply shows the value. A
  // slider can move the value under an idle field; it must not rewrite a number
  // someone is halfway through.
  const [draft, setDraft] = useState<string | null>(null);
  // Leaving the field commits, and Escape leaves it too — so it has to say so.
  const cancelled = useRef(false);

  const commit = () => {
    // An input method that is on types full-width digits.
    const typed = Number(parseFloat((draft ?? '').normalize('NFKC')).toFixed(digits));
    if (!cancelled.current && !Number.isNaN(typed)) {
      onChange(Math.max(min, Math.min(max, typed)));
    }
    cancelled.current = false;
    setDraft(null);
  };

  return (
    <input
      type="text"
      inputMode={digits ? 'decimal' : 'numeric'}
      aria-label={label}
      disabled={disabled}
      value={draft ?? String(value)}
      onChange={(e) => setDraft(e.target.value)}
      onFocus={(e) => e.target.select()}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === 'Enter') e.currentTarget.blur();
        if (e.key === 'Escape') {
          cancelled.current = true;
          e.stopPropagation();
          e.currentTarget.blur();
        }
      }}
      className={`${
        narrow ? 'w-8 text-xs text-center' : 'w-12 text-[10px] text-right py-0.5'
      } font-mono text-[var(--text-secondary)] bg-[var(--bg-primary)] border border-[var(--border)] rounded px-1 focus:outline-none focus:border-[var(--accent)] focus:text-[var(--text-primary)]`}
    />
  );
}
