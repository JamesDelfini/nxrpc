import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function collectFiles(dir, predicate, acc = []) {
  if (!fs.existsSync(dir)) return acc;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectFiles(fullPath, predicate, acc);
    } else if (predicate(fullPath)) {
      acc.push(fullPath);
    }
  }
  return acc;
}

export function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(1024 * 1024);
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

export function formatSizeMb(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function isReleaseArtifactPath(filePath) {
  const lower = path.basename(filePath).toLowerCase();
  return lower.endsWith('.dmg') || lower.endsWith('.zip') || lower.endsWith('-setup.exe');
}

export function classifyArtifactPlatform(filePath) {
  const normalized = filePath.replace(/\\/g, '/').toLowerCase();
  const base = path.basename(normalized);
  if (base.endsWith('.dmg')) return 'macos';
  if (base.endsWith('-setup.exe') || base.endsWith('.exe')) return 'windows';
  if (normalized.includes('/win32/') || base.includes('-windows-') || base.includes('win32') || base.includes('windows')) {
    return 'windows';
  }
  if (normalized.includes('/darwin/') || base.includes('-macos-') || base.includes('darwin') || base.includes('macos')) {
    return 'macos';
  }
  return 'other';
}

const PLATFORM_ORDER = { macos: 0, windows: 1, other: 2 };

export function discoverReleaseArtifacts(searchDir) {
  const paths = collectFiles(searchDir, isReleaseArtifactPath);
  const seenFilenames = new Map();
  const artifacts = [];

  for (const artifactPath of paths) {
    const filename = path.basename(artifactPath);
    if (seenFilenames.has(filename)) {
      throw new Error(
        `Duplicate release artifact filename "${filename}" found at "${seenFilenames.get(filename)}" and "${artifactPath}".`,
      );
    }
    seenFilenames.set(filename, artifactPath);
    const stat = fs.statSync(artifactPath);
    artifacts.push({
      path: artifactPath,
      filename,
      platform: classifyArtifactPlatform(artifactPath),
      sizeBytes: stat.size,
      sha256: sha256File(artifactPath),
    });
  }

  artifacts.sort((a, b) => {
    const orderDiff = (PLATFORM_ORDER[a.platform] ?? 99) - (PLATFORM_ORDER[b.platform] ?? 99);
    if (orderDiff !== 0) return orderDiff;
    return a.filename.localeCompare(b.filename);
  });

  return artifacts;
}

function resolveArtifactLabel(item) {
  const lower = item.filename.toLowerCase();
  if (item.platform === 'macos') {
    const cpuLabel = lower.includes('-arm64')
      ? 'Apple Silicon - arm64'
      : lower.includes('-x64')
        ? 'Intel - x64'
        : null;
    const formatLabel = lower.endsWith('.dmg')
      ? 'DMG installer'
      : lower.endsWith('.zip')
        ? 'ZIP archive'
        : null;
    const parts = [cpuLabel, formatLabel].filter(Boolean);
    const macLabel = parts.length > 0 ? parts.join(' — ') : '';
    return macLabel;
  }
  if (item.platform === 'windows') {
    const archLabel = lower.includes('-arm64')
      ? 'ARM64'
      : lower.includes('-x64')
        ? 'x64'
        : null;
    const formatLabel = lower.endsWith('-setup.exe')
      ? 'Windows 11 Inno Setup wizard — per-user, no UAC'
      : lower.endsWith('.zip')
        ? 'Windows portable archive'
        : null;
    const parts = [archLabel, formatLabel].filter(Boolean);
    const windowsLabel = parts.length > 0 ? parts.join(' — ') : '';
    return windowsLabel;
  }
  return '';
}

function formatArtifactBullet(item) {
  const label = resolveArtifactLabel(item);
  const kindSuffix = label ? ` *(${label})*` : '';
  const bulletLine = `- \`${item.filename}\`${kindSuffix} (${formatSizeMb(item.sizeBytes)}) — SHA-256: \`${item.sha256}\``;
  return bulletLine;
}

export function buildReleaseNotes({ tag, artifacts }) {
  const macArtifacts = artifacts.filter((item) => item.platform === 'macos');
  const winArtifacts = artifacts.filter((item) => item.platform === 'windows');
  const otherArtifacts = artifacts.filter((item) => item.platform === 'other');

  const sections = [
    `# nxrpc ${tag}`,
    '',
    'Nintendo Switch & Nintendo Switch 2 Discord Rich Presence companion for macOS and Windows 11.',
    '',
  ];

  if (macArtifacts.length > 0) {
    sections.push('## macOS Downloads', '');
    for (const item of macArtifacts) {
      sections.push(formatArtifactBullet(item));
    }
    sections.push('');
  }

  if (winArtifacts.length > 0) {
    sections.push('## Windows 11 Downloads', '');
    for (const item of winArtifacts) {
      sections.push(formatArtifactBullet(item));
    }
    sections.push('');
  }

  if (otherArtifacts.length > 0) {
    sections.push('## Downloads', '');
    for (const item of otherArtifacts) {
      sections.push(formatArtifactBullet(item));
    }
    sections.push('');
  }

  sections.push(
    '## First-Launch Notes',
    '',
    '> **macOS (Gatekeeper — "Open Anyway"):** Because community builds are not Apple-notarized, macOS may block the first launch (*"cannot be opened"* / *"Apple could not verify"*). Click **Done**, open **System Settings → Privacy & Security**, scroll to **Security**, and click **Open Anyway** next to `nxrpc` (or right-click `nxrpc.app` → **Open**). You only need to do this once.',
    '',
    '> **Windows 11 (SmartScreen — "Run anyway"):** Unsigned Windows installers (`-setup.exe`) and portable builds may trigger Windows Defender SmartScreen (*"Windows protected your PC"*). Click **More info → Run anyway** to continue. You only need to do this once.',
    '',
    '## Easy Setup Guide (~3 Minutes)',
    '',
    '`nxrpc` includes an interactive **3-step Guided Setup** wizard right inside the app — no terminal commands, no config files, and no Discord bot tokens required.',
    '',
    '1. **Step 1 — `nxapi-auth` API Access (Required):** Accept the `nxapi-znca-api` disclosure, create a free **`Public`** client at `https://nxapi-auth.fancy.org.uk/oauth/clients` (scopes: `f-generation`, `Request encryption`, `Response decryption`), and paste the Client ID (or configure your own self-hosted **Attestation Provider** URL).',
    '2. **Step 2 — Secondary `Watcher Account` Sign-In (Required):** Follow the in-app Switch / Switch 2 friend prep checklist and sign in with your free secondary **Watcher Account** so your main Nintendo Account never touches the app.',
    '3. **Step 3 — Custom Discord Display Name (Optional):** Works out of the box as **`nxrpc`** (click **Skip — Use Default**), or paste an optional **Custom Discord Client ID** to show **`Nintendo Switch`** or **`Nintendo Switch 2`** instead.',
    '4. **Pick your `Target Profile` & play:** Select your main profile from the friend list and your live game cover art, title, and elapsed time appear on Discord automatically.',
    '',
    '<p align="center">',
    `  <img src="https://raw.githubusercontent.com/JamesDelfini/nxrpc/${tag}/docs/images/guided-setup.png" alt="nxrpc Guided Setup Wizard" width="600" />`,
    '</p>',
    '',
    '<p align="center">',
    `  <img src="https://raw.githubusercontent.com/JamesDelfini/nxrpc/${tag}/docs/images/live-dashboard.png" alt="nxrpc Live Discord Preview and Settings" width="460" />`,
    '</p>',
    '',
    `See the full [**Easy Setup Guide**](https://github.com/JamesDelfini/nxrpc/blob/${tag}/README.md#easy-setup-guide) and [**Authentication & Privacy Guide**](https://github.com/JamesDelfini/nxrpc/blob/${tag}/docs/authentication.md) for details.`,
    '',
  );

  return sections.join('\n');
}

export function writeReleaseSummary({ tag, artifacts, outDir }) {
  fs.mkdirSync(outDir, { recursive: true });

  const checksumLines = artifacts.map((item) => `${item.sha256}  ${item.filename}`);
  const checksumsPath = path.join(outDir, 'SHA256SUMS.txt');
  fs.writeFileSync(checksumsPath, `${checksumLines.join('\n')}\n`, 'utf8');

  const releaseNotesPath = path.join(outDir, 'RELEASE_NOTES.md');
  fs.writeFileSync(releaseNotesPath, buildReleaseNotes({ tag, artifacts }), 'utf8');

  return { checksumsPath, releaseNotesPath };
}

export function verifyWindowsPackagedBundles(outDir, arches) {
  const verified = [];
  for (const arch of arches) {
    const bundleDir = path.join(outDir, `nxrpc-win32-${arch}`);
    const exePath = path.join(bundleDir, 'nxrpc.exe');
    const iconPath = path.join(bundleDir, 'resources', 'nxrpc.ico');

    if (!fs.existsSync(exePath) || fs.statSync(exePath).size === 0) {
      throw new Error(
        `Missing packaged Windows executable at ${path.join(`nxrpc-win32-${arch}`, 'nxrpc.exe')}`,
      );
    }
    if (!fs.existsSync(iconPath) || fs.statSync(iconPath).size === 0) {
      throw new Error(
        `Missing packaged Windows icon resource at ${path.join(`nxrpc-win32-${arch}`, 'resources', 'nxrpc.ico')}`,
      );
    }
    verified.push({ arch, bundleDir, exePath, iconPath });
  }
  return verified;
}

export function assertRequiredPlatforms(artifacts, requiredPlatforms) {
  const present = new Set(artifacts.map((item) => item.platform));
  const missing = requiredPlatforms.filter((platform) => !present.has(platform));
  if (missing.length > 0) {
    throw new Error(
      `Missing required release artifacts for platform(s): ${missing.join(', ')}.`,
    );
  }
}

export function getExpectedArtifactFilenames({ version, platform, arches }) {
  const expectedFilenames = [];
  for (const arch of arches) {
    if (platform === 'darwin') {
      expectedFilenames.push(`nxrpc-${version}-macos-${arch}.dmg`);
      expectedFilenames.push(`nxrpc-${version}-macos-${arch}.zip`);
    } else if (platform === 'win32') {
      expectedFilenames.push(`nxrpc-${version}-windows-${arch}-setup.exe`);
      expectedFilenames.push(`nxrpc-${version}-windows-${arch}-portable.zip`);
    } else {
      throw new Error(`Unsupported platform for expected release artifacts: ${platform}`);
    }
  }
  return expectedFilenames;
}

export function verifyPackagingSummary({
  expectedFilenames,
  artifacts,
  checksumsContent,
  releaseNotesContent,
}) {
  const artifactsByFilename = new Map(artifacts.map((artifact) => [artifact.filename, artifact]));
  const missingArtifacts = expectedFilenames.filter((name) => !artifactsByFilename.has(name));
  if (missingArtifacts.length > 0) {
    throw new Error(`Missing expected release artifact(s): ${missingArtifacts.join(', ')}`);
  }

  const checksumByFilename = new Map();
  for (const rawLine of checksumsContent.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = line.match(/^([0-9a-fA-F]{64})\s+(.+)$/);
    if (match) {
      checksumByFilename.set(match[2].trim(), match[1].toLowerCase());
    }
  }

  for (const filename of expectedFilenames) {
    const artifact = artifactsByFilename.get(filename);
    const recordedHash = checksumByFilename.get(filename);
    if (recordedHash !== artifact.sha256.toLowerCase()) {
      throw new Error(`SHA256SUMS.txt entry missing or mismatched for ${filename}`);
    }
    if (!releaseNotesContent.includes(filename)) {
      throw new Error(`RELEASE_NOTES.md is missing expected filename ${filename}`);
    }
  }
}
