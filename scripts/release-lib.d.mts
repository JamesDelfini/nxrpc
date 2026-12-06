export type ArtifactPlatform = 'macos' | 'windows' | 'other';

export interface ReleaseArtifact {
  path: string;
  filename: string;
  platform: ArtifactPlatform;
  sizeBytes: number;
  sha256: string;
}

export function collectFiles(
  dir: string,
  predicate: (filePath: string) => boolean,
  acc?: string[],
): string[];
export function sha256File(filePath: string): string;
export function formatSizeMb(bytes: number): string;
export function isReleaseArtifactPath(filePath: string): boolean;
export function classifyArtifactPlatform(filePath: string): ArtifactPlatform;
export function discoverReleaseArtifacts(searchDir: string): ReleaseArtifact[];
export function buildReleaseNotes(options: {
  version?: string;
  tag: string;
  artifacts: ReleaseArtifact[];
}): string;
export function writeReleaseSummary(options: {
  version: string;
  tag: string;
  artifacts: ReleaseArtifact[];
  outDir: string;
}): { checksumsPath: string; releaseNotesPath: string };
export function verifyWindowsPackagedBundles(
  outDir: string,
  arches: readonly string[],
): Array<{ arch: string; bundleDir: string; exePath: string; iconPath: string }>;
export function assertRequiredPlatforms(
  artifacts: readonly ReleaseArtifact[],
  requiredPlatforms: readonly ArtifactPlatform[],
): void;
