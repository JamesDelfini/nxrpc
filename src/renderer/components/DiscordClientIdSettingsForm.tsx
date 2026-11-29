import { useEffect, useState, type FormEvent } from 'react';
import { DEFAULT_DISCORD_CLIENT_ID } from '../../shared/constants';

interface DiscordClientIdSettingsFormProps {
  discordClientId: string | null;
  onSaveDiscordClientId: (clientId: string | null) => void;
}

/** Form for overriding the bundled default Discord Application Client ID. */
export function DiscordClientIdSettingsForm({
  discordClientId,
  onSaveDiscordClientId,
}: DiscordClientIdSettingsFormProps) {
  const [draftId, setDraftId] = useState(discordClientId ?? '');

  useEffect(() => {
    setDraftId(discordClientId ?? '');
  }, [discordClientId]);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = draftId.trim();
    onSaveDiscordClientId(trimmed.length > 0 ? trimmed : null);
  };

  return (
    <form className="fw-provider-form" onSubmit={handleSubmit}>
      <label htmlFor="discord-client-id" className="fw-field-label">
        Custom Discord Client ID (optional)
      </label>
      <div className="fw-input-row">
        <input
          id="discord-client-id"
          type="text"
          inputMode="numeric"
          className="fw-input"
          value={draftId}
          onChange={(event) => setDraftId(event.target.value)}
          placeholder={DEFAULT_DISCORD_CLIENT_ID}
        />
        <button type="submit" className="footer-btn">
          Save Client ID
        </button>
        {discordClientId ? (
          <button
            type="button"
            className="footer-btn"
            onClick={() => {
              setDraftId('');
              onSaveDiscordClientId(null);
            }}
          >
            Use Default
          </button>
        ) : null}
      </div>
      <div className="fw-field-hint">
        {discordClientId
          ? `Using custom Discord Client ID: ${discordClientId}`
          : `Default: bundled nxrpc Client ID (${DEFAULT_DISCORD_CLIENT_ID}) with Switch / Switch 2 fallback assets.`}
      </div>
    </form>
  );
}
