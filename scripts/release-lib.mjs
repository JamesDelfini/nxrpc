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
  if (normalized.includes('/win32/') || base.includes('win32') || base.includes('windows')) {
    return 'windows';
  }
  if (normalized.includes('/darwin/') || base.includes('darwin') || base.includes('macos')) {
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

function formatArtifactBullet(item) {
  let kindSuffix = '';
  if (item.filename.toLowerCase().endsWith('-setup.exe')) {
    kindSuffix = ' *(Windows 11 Inno Setup wizard — per-user, no UAC)*';
  } else if (item.platform === 'windows' && item.filename.toLowerCase().endsWith('.zip')) {
    kindSuffix = ' *(Windows portable archive)*';
  }
  return `- \`${item.filename}\`${kindSuffix} (${formatSizeMb(item.sizeBytes)}) — SHA-256: \`${item.sha256}\``;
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
    '> **macOS (Gatekeeper):** Unsigned or ad-hoc builds may require right-click → **Open** (or **System Settings → Privacy & Security → Open Anyway**) on macOS Gatekeeper.',
    '',
    '> **Windows 11 (SmartScreen):** Unsigned Windows installers (`-setup.exe`) and portable builds may trigger Windows Defender SmartScreen ("Windows protected your PC"). Click **More info → Run anyway** to proceed.',
    '',
    '## Quick Setup',
    '',
    '1. Launch **nxrpc** and accept the `nxapi-znca-api` disclosure (or configure your own self-hosted **Attestation Provider** URL).',
    '2. Paste your free **`nxapi-auth` Public Client ID** (from `https://nxapi-auth.fancy.org.uk`) and sign in with your secondary **Watcher Account**.',
    "3. Pick your **Target Profile** from the Watcher Account's friend list.",
    '4. In **Settings**, enter your optional Discord Application IDs for **Nintendo Switch** and **Nintendo Switch 2** so Discord displays the matching console name.',
    '',
    `See [README.md](https://github.com/JamesDelfini/nxrpc/blob/${tag}/README.md) and [docs/authentication.md](https://github.com/JamesDelfini/nxrpc/blob/${tag}/docs/authentication.md) for full details.`,
    '',
  );

  return sections.join('\n');
}

export function writeReleaseSummary({ version, tag, artifacts, outDir }) {
  fs.mkdirSync(outDir, { recursive: true });

  const checksumLines = artifacts.map((item) => `${item.sha256}  ${item.filename}`);
  const checksumsPath = path.join(outDir, 'SHA256SUMS.txt');
  fs.writeFileSync(checksumsPath, `${checksumLines.join('\n')}\n`, 'utf8');

  const releaseNotesPath = path.join(outDir, 'RELEASE_NOTES.md');
  fs.writeFileSync(releaseNotesPath, buildReleaseNotes({ version, tag, artifacts }), 'utf8');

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
