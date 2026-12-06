import fs from 'node:fs';
import path from 'node:path';

export interface WindowsWindowIconOptions {
  platform: NodeJS.Platform;
  isPackaged: boolean;
  resourcesPath: string;
  appPath: string;
  existsSync?: (candidatePath: string) => boolean;
}

/** Resolves the Windows BrowserWindow `.ico` path for packaged resources or local dev runs. */
export function resolveWindowsWindowIconPath(options: WindowsWindowIconOptions): string | undefined {
  if (options.platform !== 'win32') {
    return undefined;
  }

  const checkExists = options.existsSync ?? fs.existsSync;
  const packagedCandidate = path.join(options.resourcesPath, 'nxrpc.ico');
  const devCandidate = path.join(options.appPath, 'assets', 'icons', 'nxrpc.ico');
  const candidates = options.isPackaged
    ? [packagedCandidate, devCandidate]
    : [devCandidate, packagedCandidate];

  return candidates.find((candidate) => checkExists(candidate));
}
