import { useEffect, useState, type FormEvent, type HTMLAttributes } from 'react';

interface OptionalSettingFormProps {
  inputId: string;
  label: string;
  inputType?: 'text' | 'url';
  inputMode?: HTMLAttributes<HTMLInputElement>['inputMode'];
  placeholder: string;
  submitLabel: string;
  clearLabel?: string;
  value: string | null;
  activeHint: (currentValue: string) => string;
  defaultHint: string;
  onSave: (nextValue: string | null) => void;
}

/** Shared optional-string settings form with Save and reset actions. */
export function OptionalSettingForm({
  inputId,
  label,
  inputType = 'text',
  inputMode,
  placeholder,
  submitLabel,
  clearLabel = 'Use Default',
  value,
  activeHint,
  defaultHint,
  onSave,
}: OptionalSettingFormProps) {
  const [draft, setDraft] = useState(value ?? '');

  useEffect(() => {
    setDraft(value ?? '');
  }, [value]);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = draft.trim();
    onSave(trimmed.length > 0 ? trimmed : null);
  };

  return (
    <form className="fw-provider-form" onSubmit={handleSubmit}>
      <label htmlFor={inputId} className="fw-field-label">
        {label}
      </label>
      <div className="fw-input-row">
        <input
          id={inputId}
          type={inputType}
          inputMode={inputMode}
          className="fw-input"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder={placeholder}
        />
        <button type="submit" className="footer-btn">
          {submitLabel}
        </button>
        {value ? (
          <button
            type="button"
            className="footer-btn"
            onClick={() => {
              setDraft('');
              onSave(null);
            }}
          >
            {clearLabel}
          </button>
        ) : null}
      </div>
      <div className="fw-field-hint">{value ? activeHint(value) : defaultHint}</div>
    </form>
  );
}
