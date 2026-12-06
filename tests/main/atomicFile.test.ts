import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { writeFileAtomic, writeFileAtomicSync } from '../../src/main/atomicFile';

const tempDirsToClean: string[] = [];

function createTempDir(): string {
  const dir = fsSync.mkdtempSync(path.join(os.tmpdir(), 'nxrpc-atomic-test-'));
  tempDirsToClean.push(dir);
  return dir;
}

function makeErrno(code: string, message: string): NodeJS.ErrnoException {
  const err = new Error(message) as NodeJS.ErrnoException;
  err.code = code;
  return err;
}

function listTempFiles(dir: string): string[] {
  return fsSync.readdirSync(dir).filter((entry) => entry.endsWith('.tmp'));
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of tempDirsToClean.splice(0)) {
    fsSync.rmSync(dir, { recursive: true, force: true });
  }
});

describe('atomic file persistence with Windows rename retry', () => {
  it('retries async writeFileAtomic on transient EPERM and EBUSY rename failures and cleans up temp files', async () => {
    const dir = createTempDir();
    const targetPath = path.join(dir, 'settings.json');
    fsSync.writeFileSync(targetPath, '{"version":1}', 'utf8');

    const realRename = fs.rename.bind(fs);
    let attempts = 0;
    const renameSpy = vi.spyOn(fs, 'rename').mockImplementation(async (oldPath, newPath) => {
      attempts += 1;
      if (attempts === 1) {
        throw makeErrno('EPERM', 'operation not permitted, rename');
      }
      if (attempts === 2) {
        throw makeErrno('EBUSY', 'resource busy or locked, rename');
      }
      return realRename(oldPath, newPath);
    });

    await writeFileAtomic(targetPath, '{"version":2}');

    expect(renameSpy).toHaveBeenCalledTimes(3);
    expect(fsSync.readFileSync(targetPath, 'utf8')).toBe('{"version":2}');
    expect(listTempFiles(dir)).toEqual([]);
  });

  it('bounds async writeFileAtomic retries on persistent EBUSY, preserves original file, cleans up temp files, and propagates error', async () => {
    const dir = createTempDir();
    const targetPath = path.join(dir, 'auth-session.vault');
    fsSync.writeFileSync(targetPath, 'existing-encrypted-blob', 'utf8');

    const renameSpy = vi
      .spyOn(fs, 'rename')
      .mockRejectedValue(makeErrno('EBUSY', 'resource busy or locked, rename'));

    await expect(
      writeFileAtomic(targetPath, Buffer.from('new-encrypted-blob'), { mode: 0o600 }),
    ).rejects.toMatchObject({ code: 'EBUSY' });

    expect(renameSpy.mock.calls.length).toBeGreaterThan(1);
    expect(renameSpy.mock.calls.length).toBeLessThanOrEqual(8);
    expect(fsSync.readFileSync(targetPath, 'utf8')).toBe('existing-encrypted-blob');
    expect(listTempFiles(dir)).toEqual([]);
  });

  it('does not retry async writeFileAtomic on non-retryable rename errors and cleans up temp files', async () => {
    const dir = createTempDir();
    const targetPath = path.join(dir, 'settings.json');
    fsSync.writeFileSync(targetPath, '{"keep":true}', 'utf8');

    const renameSpy = vi
      .spyOn(fs, 'rename')
      .mockRejectedValue(makeErrno('EACCES', 'permission denied, rename'));

    await expect(writeFileAtomic(targetPath, '{"keep":false}')).rejects.toMatchObject({
      code: 'EACCES',
    });

    expect(renameSpy).toHaveBeenCalledTimes(1);
    expect(fsSync.readFileSync(targetPath, 'utf8')).toBe('{"keep":true}');
    expect(listTempFiles(dir)).toEqual([]);
  });

  it('retries sync writeFileAtomicSync on transient EPERM and EBUSY renameSync failures and cleans up temp files', () => {
    const dir = createTempDir();
    const targetPath = path.join(dir, 'play-session.json');
    fsSync.writeFileSync(targetPath, '{"titleKey":"old"}', 'utf8');

    const realRenameSync = fsSync.renameSync.bind(fsSync);
    let attempts = 0;
    const renameSpy = vi.spyOn(fsSync, 'renameSync').mockImplementation((oldPath, newPath) => {
      attempts += 1;
      if (attempts === 1) {
        throw makeErrno('EBUSY', 'resource busy or locked, rename');
      }
      if (attempts === 2) {
        throw makeErrno('EPERM', 'operation not permitted, rename');
      }
      return realRenameSync(oldPath, newPath);
    });

    writeFileAtomicSync(targetPath, '{"titleKey":"new"}');

    expect(renameSpy).toHaveBeenCalledTimes(3);
    expect(fsSync.readFileSync(targetPath, 'utf8')).toBe('{"titleKey":"new"}');
    expect(listTempFiles(dir)).toEqual([]);
  });

  it('bounds sync writeFileAtomicSync retries on persistent EPERM, preserves original file, cleans up temp files, and propagates error', () => {
    const dir = createTempDir();
    const targetPath = path.join(dir, 'play-session.json');
    fsSync.writeFileSync(targetPath, '{"titleKey":"original"}', 'utf8');

    const renameSpy = vi.spyOn(fsSync, 'renameSync').mockImplementation(() => {
      throw makeErrno('EPERM', 'operation not permitted, rename');
    });

    expect(() => writeFileAtomicSync(targetPath, '{"titleKey":"updated"}')).toThrow(
      /operation not permitted/i,
    );

    expect(renameSpy.mock.calls.length).toBeGreaterThan(1);
    expect(renameSpy.mock.calls.length).toBeLessThanOrEqual(8);
    expect(fsSync.readFileSync(targetPath, 'utf8')).toBe('{"titleKey":"original"}');
    expect(listTempFiles(dir)).toEqual([]);
  });

  it('does not retry sync writeFileAtomicSync on non-retryable renameSync errors and cleans up temp files', () => {
    const dir = createTempDir();
    const targetPath = path.join(dir, 'play-session.json');
    fsSync.writeFileSync(targetPath, '{"titleKey":"original"}', 'utf8');

    const renameSpy = vi.spyOn(fsSync, 'renameSync').mockImplementation(() => {
      throw makeErrno('EACCES', 'permission denied, rename');
    });

    expect(() => writeFileAtomicSync(targetPath, '{"titleKey":"updated"}')).toThrow(
      /permission denied/i,
    );

    expect(renameSpy).toHaveBeenCalledTimes(1);
    expect(fsSync.readFileSync(targetPath, 'utf8')).toBe('{"titleKey":"original"}');
    expect(listTempFiles(dir)).toEqual([]);
  });
});
