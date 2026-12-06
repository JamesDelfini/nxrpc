export interface PackagedAppLocation {
  platform: 'darwin' | 'win32';
  appPath: string;
  binaryPath: string;
}

export function findPackagedApp(
  outDir: string,
  platform?: NodeJS.Platform,
  arch?: string,
): PackagedAppLocation;

export function validateSmokeReadyReport(
  readyReport: Record<string, unknown>,
  options: { platform: 'darwin' | 'win32'; smokeTempDir: string },
): void;
