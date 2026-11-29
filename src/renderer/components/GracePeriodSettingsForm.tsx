import { useEffect, useState, type FormEvent } from 'react';

interface GracePeriodSettingsFormProps {
  gracePeriodSec: number;
  onSaveGracePeriodSec: (seconds: number) => void;
}

/** Form for configuring the local Play Session Grace Period duration in seconds. */
export function GracePeriodSettingsForm({
  gracePeriodSec,
  onSaveGracePeriodSec,
}: GracePeriodSettingsFormProps) {
  const [draftSec, setDraftSec] = useState(String(gracePeriodSec));

  useEffect(() => {
    setDraftSec(String(gracePeriodSec));
  }, [gracePeriodSec]);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const parsed = Number(draftSec.trim());
    if (Number.isFinite(parsed) && parsed >= 0) {
      onSaveGracePeriodSec(Math.round(parsed));
    }
  };

  return (
    <form className="fw-provider-form" onSubmit={handleSubmit}>
      <label htmlFor="grace-period-sec" className="fw-field-label">
        Grace Period (seconds)
      </label>
      <div className="fw-input-row">
        <input
          id="grace-period-sec"
          type="number"
          min={0}
          max={3600}
          step={15}
          className="fw-input"
          value={draftSec}
          onChange={(event) => setDraftSec(event.target.value)}
        />
        <button type="submit" className="footer-btn">
          Save Grace Period
        </button>
      </div>
      <div className="fw-field-hint">
        Default: 180s (3 minutes). Keeps Play Session and timer steady across brief Wi-Fi drops or Switch sleep breaks.
      </div>
    </form>
  );
}
