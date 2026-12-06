import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

const RETRYABLE_RENAME_ERROR_CODES = new Set(['EPERM', 'EBUSY']);
const MAX_RENAME_RETRIES = 4;
const INITIAL_RENAME_RETRY_DELAY_MS = 10;

const syncSleepBuffer =
  typeof SharedArrayBuffer === 'function' ? new Int32Array(new SharedArrayBuffer(4)) : null;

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

function isRetryableRenameError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return typeof code === 'string' && RETRYABLE_RENAME_ERROR_CODES.has(code);
}

function getRetryDelayMs(attempt: number): number {
  return INITIAL_RENAME_RETRY_DELAY_MS * 2 ** attempt;
}

function sleepSync(ms: number): void {
  if (ms <= 0) {
    return;
  }
  if (syncSleepBuffer) {
    Atomics.wait(syncSleepBuffer, 0, 0, ms);
    return;
  }
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    // Fallback when SharedArrayBuffer is unavailable.
  }
}

function sleepAsync(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function renameWithRetrySync(tempPath: string, filePath: string): void {
  for (let attempt = 0; ; attempt += 1) {
    try {
      fsSync.renameSync(tempPath, filePath);
      return;
    } catch (error) {
      if (!isRetryableRenameError(error) || attempt >= MAX_RENAME_RETRIES) {
        throw error;
      }
      sleepSync(getRetryDelayMs(attempt));
    }
  }
}

async function renameWithRetry(tempPath: string, filePath: string): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await fs.rename(tempPath, filePath);
      return;
    } catch (error) {
      if (!isRetryableRenameError(error) || attempt >= MAX_RENAME_RETRIES) {
        throw error;
      }
      await sleepAsync(getRetryDelayMs(attempt));
    }
  }
}

/** Atomically writes text or binary data synchronously via temp-file + bounded-retry rename. */
export function writeFileAtomicSync(
  filePath: string,
  data: string | Uint8Array,
  options: AtomicWriteOptions = {},
): void {
  fsSync.mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = nextTempPath(filePath);
  try {
    fsSync.writeFileSync(tempPath, data, buildWriteOptions(data, options));
    renameWithRetrySync(tempPath, filePath);
  } catch (error) {
    try {
      fsSync.rmSync(tempPath, { force: true });
    } catch {
      // Best-effort cleanup of temp file on failure.
    }
    throw error;
  }
}

/** Atomically writes text or binary data asynchronously via temp-file + bounded-retry rename. */
export async function writeFileAtomic(
  filePath: string,
  data: string | Uint8Array,
  options: AtomicWriteOptions = {},
): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = nextTempPath(filePath);
  try {
    await fs.writeFile(tempPath, data, buildWriteOptions(data, options));
    await renameWithRetry(tempPath, filePath);
  } catch (error) {
    await fs.rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
}
