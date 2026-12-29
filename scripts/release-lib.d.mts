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
  tag: string;
  artifacts: ReleaseArtifact[];
}): string;
export function writeReleaseSummary(options: {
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
export function getExpectedArtifactFilenames(options: {
  version: string;
  platform: NodeJS.Platform;
  arches: readonly string[];
}): string[];
export function verifyPackagingSummary(options: {
  expectedFilenames: readonly string[];
  artifacts: readonly ReleaseArtifact[];
  checksumsContent: string;
  releaseNotesContent: string;
}): void;
