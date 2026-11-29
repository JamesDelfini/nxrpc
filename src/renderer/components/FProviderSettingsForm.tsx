import { useEffect, useState, type FormEvent } from 'react';

interface FProviderSettingsFormProps {
  customUrl: string | null;
  onSaveCustomUrl: (url: string | null) => void;
}

export function FProviderSettingsForm({
  customUrl,
  onSaveCustomUrl,
}: FProviderSettingsFormProps) {
  const [draftUrl, setDraftUrl] = useState(customUrl ?? '');

  useEffect(() => {
    setDraftUrl(customUrl ?? '');
  }, [customUrl]);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = draftUrl.trim();
    onSaveCustomUrl(trimmed.length > 0 ? trimmed : null);
  };

  return (
    <form className="fw-provider-form" onSubmit={handleSubmit}>
      <label htmlFor="custom-f-provider-url" className="fw-field-label">
        Custom f-Provider URL (optional self-hosted nxapi-znca-api)
      </label>
      <div className="fw-input-row">
        <input
          id="custom-f-provider-url"
          type="url"
          className="fw-input"
          value={draftUrl}
          onChange={(event) => setDraftUrl(event.target.value)}
          placeholder="https://your-znca-server.example/api/znca/f"
        />
        <button type="submit" className="footer-btn">
          Save Provider URL
        </button>
        {customUrl ? (
          <button
            type="button"
            className="footer-btn"
            onClick={() => {
              setDraftUrl('');
              onSaveCustomUrl(null);
            }}
          >
            Use Default
          </button>
        ) : null}
      </div>
      <div className="fw-field-hint">
        {customUrl
          ? `Using custom f provider: ${customUrl}`
          : 'Default: imink primary with automatic nxapi-znca-api fallback.'}
      </div>
    </form>
  );
}
