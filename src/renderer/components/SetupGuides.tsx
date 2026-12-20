import { NXRPC_REPO_URL } from '../../shared/constants';

export const NXAPI_ZNCA_REPO_URL = 'https://github.com/samuelthomas2774/nxapi-znca-api';
export const NXAPI_PUBLIC_API_TERMS_URL =
  'https://github.com/samuelthomas2774/nxapi-znca-api/blob/docs/docs/public-api-terms.md';
export const NXAPI_AUTH_URL = 'https://nxapi-auth.fancy.org.uk/';
export const NXAPI_AUTH_CLIENTS_URL = 'https://nxapi-auth.fancy.org.uk/oauth/clients';
export const DISCORD_DEV_PORTAL_URL = 'https://discord.com/developers/applications';
export const AUTH_DOCS_URL = `${NXRPC_REPO_URL}/blob/main/docs/authentication.md`;
export const UNOFFICIAL_DISCLAIMER_TEXT =
  'nxrpc is an independent, unofficial open-source project and is not affiliated with, endorsed by, or sponsored by Nintendo Co., Ltd. or Discord Inc. All trademarks belong to their respective owners.';

/** Reusable 6-step guide for creating a free nxapi-auth Public OAuth client. */
export function NxapiAuthGuideBox() {
  return (
    <div className="guide-box">
      <div className="guide-box-head">
        <span className="guide-box-title">How to get a free nxapi-auth Public Client ID</span>
      </div>
      <ol className="guide-steps">
        <li>
          Open <strong>nxapi-auth.fancy.org.uk/oauth/clients</strong> and choose{' '}
          <strong>Sign in or register with Discord</strong> if prompted.
        </li>
        <li>
          Review the Discord permissions and click <strong>Authorize</strong> to return to the
          OAuth clients page.
        </li>
        <li>
          Create a new OAuth client (<strong>Settings → API Access</strong> stays hidden on the main
          page until you create your first client).
        </li>
        <li>
          Select <strong>Public</strong> as the client type (no client secret needed).
        </li>
        <li>
          Under <strong>Scope → <code>nxapi-znca-api</code></strong>, check{' '}
          <strong>f-generation</strong> (<code>ca:gf</code>),{' '}
          <strong>Request encryption</strong> (<code>ca:er</code>), and{' '}
          <strong>Response decryption</strong> (<code>ca:dr</code>), then click{' '}
          <strong>Save</strong>.
        </li>
        <li>
          Copy the <strong>Client ID</strong> shown at the top of the page and paste it below.
        </li>
      </ol>
      <div className="guide-box-actions">
        <a className="footer-btn" href={NXAPI_AUTH_CLIENTS_URL} target="_blank" rel="noreferrer">
          Open nxapi-auth.fancy.org.uk/oauth/clients ↗
        </a>
      </div>
    </div>
  );
}

/** Reusable 4-step guide for creating an optional custom Discord Application (no Bot user/token needed). */
export function DiscordAppGuideBox() {
  return (
    <div className="guide-box">
      <div className="guide-box-head">
        <span className="guide-box-title">
          Optional: Show &quot;Nintendo Switch&quot; or &quot;Nintendo Switch 2&quot; instead of
          nxrpc
        </span>
      </div>
      <ol className="guide-steps">
        <li>
          Open the <strong>Discord Developer Portal</strong> and click{' '}
          <strong>New Application</strong>.
        </li>
        <li>
          Name it what you want shown on Discord (for example <strong>Nintendo Switch</strong> or{' '}
          <strong>Nintendo Switch 2</strong>). <em>No Bot user or bot token is needed.</em>
        </li>
        <li>
          In <strong>General Information</strong>, copy the <strong>Application ID</strong>.
        </li>
        <li>
          Paste the Application ID below — or keep the built-in <strong>nxrpc</strong> default and
          change it anytime in Settings.
        </li>
      </ol>
      <div className="guide-box-actions">
        <a className="footer-btn" href={DISCORD_DEV_PORTAL_URL} target="_blank" rel="noreferrer">
          Open Discord Developer Portal ↗
        </a>
      </div>
    </div>
  );
}

interface UnofficialDisclaimerFooterProps {
  className?: string;
}

/** Subtle unofficial project disclaimer rendered in onboarding and signed-in Full Window views. */
export function UnofficialDisclaimerFooter({
  className = 'disclaimer-footer',
}: UnofficialDisclaimerFooterProps) {
  return (
    <footer className={className}>
      <strong>Disclaimer:</strong> {UNOFFICIAL_DISCLAIMER_TEXT}
    </footer>
  );
}
