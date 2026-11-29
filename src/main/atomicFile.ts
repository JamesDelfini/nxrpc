import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

let tempWriteSeq = 0;

function nextTempPath(filePath: string): string {
  tempWriteSeq += 1;
  return `${filePath}.${process.pid}.${Date.now()}.${tempWriteSeq}.tmp`;
}

export interface AtomicWriteOptions {
  mode?: number;
}

function buildWriteOptions(
  data: string | Uint8Array,
  options: AtomicWriteOptions,
): { encoding?: BufferEncoding; mode?: number } | undefined {
  if (typeof data === 'string') {
    return {
      encoding: 'utf8',
      ...(options.mode !== undefined ? { mode: options.mode } : {}),
    };
  }
  return options.mode !== undefined ? { mode: options.mode } : undefined;
}

/** Atomically writes text or binary data synchronously via temp-file + rename. */
export function writeFileAtomicSync(
  filePath: string,
  data: string | Uint8Array,
  options: AtomicWriteOptions = {},
): void {
  fsSync.mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = nextTempPath(filePath);
  try {
    fsSync.writeFileSync(tempPath, data, buildWriteOptions(data, options));
    fsSync.renameSync(tempPath, filePath);
  } catch (error) {
    try {
      fsSync.rmSync(tempPath, { force: true });
    } catch {
      // Best-effort cleanup of temp file on failure.
    }
    throw error;
  }
}

/** Atomically writes text or binary data asynchronously via temp-file + rename. */
export async function writeFileAtomic(
  filePath: string,
  data: string | Uint8Array,
  options: AtomicWriteOptions = {},
): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = nextTempPath(filePath);
  try {
    await fs.writeFile(tempPath, data, buildWriteOptions(data, options));
    await fs.rename(tempPath, filePath);
  } catch (error) {
    await fs.rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
}
