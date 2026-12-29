import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AppPlatform, UpdateAssetKind } from '../shared/types';

export interface GitHubReleaseAsset {
  name: string;
  browser_download_url: string;
  size?: number;
}

export interface GitHubReleasePayload {
  tag_name?: string;
  html_url?: string;
  draft?: boolean;
  prerelease?: boolean;
  assets?: GitHubReleaseAsset[];
}

export interface SelectedUpdateAsset {
  asset: GitHubReleaseAsset;
  kind: UpdateAssetKind;
  checksumsAsset: GitHubReleaseAsset | null;
}

export type WindowsInstallKind = 'inno-setup' | 'portable';

const ALLOWED_GITHUB_HOSTS = new Set(['github.com', 'api.github.com']);
const STABLE_SEMVER_PATTERN = /^v?(\d+)\.(\d+)\.(\d+)$/;

export function parseStableSemver(version: string): [number, number, number] | null {
  const match = version.trim().match(STABLE_SEMVER_PATTERN);
  if (!match) {
    return null;
  }
  const majorMinorPatch: [number, number, number] = [
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
  ];
  return majorMinorPatch;
}

export function normalizeStableVersion(version: string): string | null {
  const parsed = parseStableSemver(version);
  const versionWithoutPrefix = parsed ? `${parsed[0]}.${parsed[1]}.${parsed[2]}` : null;
  return versionWithoutPrefix;
}

export function compareStableSemver(a: string, b: string): number | null {
  const parsedA = parseStableSemver(a);
  const parsedB = parseStableSemver(b);
  if (!parsedA || !parsedB) {
    return null;
  }
  for (let i = 0; i < 3; i += 1) {
    if (parsedA[i]! !== parsedB[i]!) {
      const semverDiff = parsedA[i]! - parsedB[i]!;
      return semverDiff;
    }
  }
  const equalSemver = 0;
  return equalSemver;
}

export function isNewerStableVersion(candidate: string, current: string): boolean {
  const comparison = compareStableSemver(candidate, current);
  const candidateIsNewerStable = comparison !== null && comparison > 0;
  return candidateIsNewerStable;
}

export function isAllowedGitHubHttpsUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  const hasHttpsWithoutCredentials =
    parsed.protocol === 'https:' && !parsed.username && !parsed.password;
  if (!hasHttpsWithoutCredentials) {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  const isGitHubHost =
    ALLOWED_GITHUB_HOSTS.has(host) || host.endsWith('.githubusercontent.com');
  return isGitHubHost;
}

export function isSafeAssetFilename(name: string): boolean {
  if (!name || name === '.' || name === '..') {
    return false;
  }
  const isSinglePathSegment =
    path.posix.basename(name) === name &&
    path.win32.basename(name) === name &&
    !name.includes('\0');
  return isSinglePathSegment;
}

export function parseSha256Sums(content: string): Map<string, string> {
  const checksumsByFilename = new Map<string, string>();
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = line.match(/^([0-9a-fA-F]{64})\s+\*?(.+)$/);
    if (!match) continue;
    const lowercaseHexHash = match[1]!.toLowerCase();
    const filename = match[2]!.trim();
    if (isSafeAssetFilename(filename)) {
      checksumsByFilename.set(filename, lowercaseHexHash);
    }
  }
  return checksumsByFilename;
}

export async function computeFileSha256(filePath: string): Promise<string> {
  const fileSha256Hex = await new Promise<string>((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
  return fileSha256Hex;
}

function findAssetByCandidates(
  assets: readonly GitHubReleaseAsset[],
  candidateNames: readonly string[],
): GitHubReleaseAsset | null {
  const allowedAssetsByLowerName = new Map<string, GitHubReleaseAsset>();
  for (const asset of assets) {
    if (isSafeAssetFilename(asset.name) && isAllowedGitHubHttpsUrl(asset.browser_download_url)) {
      allowedAssetsByLowerName.set(asset.name.toLowerCase(), asset);
    }
  }
  for (const candidateName of candidateNames) {
    const matchedAsset = allowedAssetsByLowerName.get(candidateName.toLowerCase());
    if (matchedAsset) {
      return matchedAsset;
    }
  }
  return null;
}

export function selectReleaseAsset(
  assets: readonly GitHubReleaseAsset[],
  options: {
    platform: AppPlatform;
    arch: string;
    version: string;
    windowsInstallKind?: WindowsInstallKind;
    preferDmg?: boolean;
  },
): SelectedUpdateAsset | null {
  const { platform, arch, version, windowsInstallKind = 'inno-setup', preferDmg = false } = options;
  const checksumsAsset = findAssetByCandidates(assets, ['SHA256SUMS.txt']);

  if (platform === 'darwin') {
    const zipAsset = findAssetByCandidates(assets, [
      `nxrpc-${version}-macos-${arch}.zip`,
      `nxrpc-darwin-${arch}-${version}.zip`,
    ]);
    const dmgAsset = findAssetByCandidates(assets, [
      `nxrpc-${version}-macos-${arch}.dmg`,
      `nxrpc-${version}-${arch}.dmg`,
    ]);
    const orderedMacCandidates: Array<SelectedUpdateAsset | null> = preferDmg
      ? [
          dmgAsset ? { asset: dmgAsset, kind: 'dmg', checksumsAsset } : null,
          zipAsset ? { asset: zipAsset, kind: 'zip', checksumsAsset } : null,
        ]
      : [
          zipAsset ? { asset: zipAsset, kind: 'zip', checksumsAsset } : null,
          dmgAsset ? { asset: dmgAsset, kind: 'dmg', checksumsAsset } : null,
        ];
    const selectedMacAsset = orderedMacCandidates.find((entry) => entry !== null) ?? null;
    return selectedMacAsset;
  }

  if (platform === 'win32') {
    if (windowsInstallKind === 'inno-setup') {
      const setupAsset = findAssetByCandidates(assets, [
        `nxrpc-${version}-windows-${arch}-setup.exe`,
        `nxrpc-${version}-${arch}-setup.exe`,
      ]);
      const selectedInnoAsset: SelectedUpdateAsset | null = setupAsset
        ? { asset: setupAsset, kind: 'inno-setup', checksumsAsset }
        : null;
      return selectedInnoAsset;
    }
    const portableZipAsset = findAssetByCandidates(assets, [
      `nxrpc-${version}-windows-${arch}-portable.zip`,
      `nxrpc-win32-${arch}-${version}.zip`,
    ]);
    const selectedPortableAsset: SelectedUpdateAsset | null = portableZipAsset
      ? { asset: portableZipAsset, kind: 'zip', checksumsAsset }
      : null;
    return selectedPortableAsset;
  }

  return null;
}

export function parseLatestRelease(
  payload: unknown,
): { version: string; releaseUrl: string; assets: GitHubReleaseAsset[] } | null {
  if (!payload || typeof payload !== 'object') {
    return null;
  }
  const release = payload as GitHubReleasePayload;
  const isDraftOrPrerelease = release.draft === true || release.prerelease === true;
  if (isDraftOrPrerelease || typeof release.tag_name !== 'string') {
    return null;
  }
  const version = normalizeStableVersion(release.tag_name);
  if (!version) {
    return null;
  }
  const releaseUrl =
    typeof release.html_url === 'string' && isAllowedGitHubHttpsUrl(release.html_url)
      ? release.html_url
      : null;
  if (!releaseUrl) {
    return null;
  }
  const assets: GitHubReleaseAsset[] = [];
  if (Array.isArray(release.assets)) {
    for (const item of release.assets) {
      if (
        item &&
        typeof item === 'object' &&
        typeof item.name === 'string' &&
        typeof item.browser_download_url === 'string'
      ) {
        assets.push({
          name: item.name,
          browser_download_url: item.browser_download_url,
          ...(typeof item.size === 'number' ? { size: item.size } : {}),
        });
      }
    }
  }
  const stableReleaseMetadata = { version, releaseUrl, assets };
  return stableReleaseMetadata;
}
