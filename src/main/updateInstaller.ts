import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import type { WindowsInstallKind } from './updateLogic';

export function quotePosixArg(value: string): string {
  const posixSingleQuoted = `'${value.replace(/'/g, `'\\''`)}'`;
  return posixSingleQuoted;
}

export function quotePowerShellArg(value: string): string {
  const powerShellSingleQuoted = `'${value.replace(/'/g, `''`)}'`;
  return powerShellSingleQuoted;
}

export function resolveMacAppBundlePath(execPath: string): string | null {
  const normalized = execPath.replace(/\\/g, '/');
  const marker = '/Contents/MacOS/';
  const index = normalized.indexOf(marker);
  if (index <= 0) {
    return null;
  }
  const candidateBundlePath = normalized.slice(0, index);
  const macAppBundlePath = candidateBundlePath.endsWith('.app') ? candidateBundlePath : null;
  return macAppBundlePath;
}

export function isMacAppNonReplaceablePath(appPath: string): boolean {
  const normalized = appPath.replace(/\\/g, '/');
  const isTranslocatedOrMountedVolume =
    normalized.includes('/AppTranslocation/') || normalized.startsWith('/Volumes/');
  return isTranslocatedOrMountedVolume;
}

export function detectWindowsInstallKind(
  execPath: string,
  existsSync: (candidate: string) => boolean = fs.existsSync,
): WindowsInstallKind {
  const appDir = path.win32.dirname(execPath);
  const uninstallerPath = path.win32.join(appDir, 'unins000.exe');
  const nativePath = path.join(path.dirname(execPath), 'unins000.exe');
  const hasInnoUninstaller =
    existsSync(uninstallerPath) || (nativePath !== uninstallerPath && existsSync(nativePath));
  const installKind: WindowsInstallKind = hasInnoUninstaller ? 'inno-setup' : 'portable';
  return installKind;
}

export async function isDirectoryWritable(dirPath: string): Promise<boolean> {
  const probePath = path.join(dirPath, `.nxrpc-write-probe-${process.pid}-${Date.now()}`);
  try {
    await fsPromises.access(dirPath, fs.constants.W_OK);
    await fsPromises.writeFile(probePath, '', { flag: 'wx' });
    await fsPromises.rm(probePath, { force: true });
    const dirIsWritable = true;
    return dirIsWritable;
  } catch {
    await fsPromises.rm(probePath, { force: true }).catch(() => {});
    const dirIsWritable = false;
    return dirIsWritable;
  }
}

export function buildMacSwapScript(options: {
  pid: number;
  appPath: string;
  archivePath: string;
  stagedMetaPath: string;
  relaunch: boolean;
}): string {
  const parentDir = path.posix.dirname(options.appPath);
  const backupPath = `${options.appPath}.nxrpc-bak-${options.pid}`;
  const extractDir = `${parentDir}/.nxrpc-update-${options.pid}`;

  const macSwapShellScript = [
    '#!/bin/sh',
    'set -u',
    `PID=${options.pid}`,
    `APP_PATH=${quotePosixArg(options.appPath)}`,
    `ARCHIVE_PATH=${quotePosixArg(options.archivePath)}`,
    `STAGED_META=${quotePosixArg(options.stagedMetaPath)}`,
    `BACKUP_PATH=${quotePosixArg(backupPath)}`,
    `EXTRACT_DIR=${quotePosixArg(extractDir)}`,
    `RELAUNCH=${options.relaunch ? '1' : '0'}`,
    '',
    'cleanup() {',
    '  rm -rf "$EXTRACT_DIR"',
    '  rm -f "$0"',
    '}',
    'trap cleanup EXIT',
    '',
    'WAIT_COUNT=0',
    'while kill -0 "$PID" 2>/dev/null; do',
    '  WAIT_COUNT=$((WAIT_COUNT + 1))',
    '  if [ "$WAIT_COUNT" -ge 300 ]; then',
    '    exit 1',
    '  fi',
    '  sleep 0.2',
    'done',
    '',
    'rm -rf "$EXTRACT_DIR" "$BACKUP_PATH"',
    'mkdir -p "$EXTRACT_DIR" || exit 1',
    'if ! /usr/bin/ditto -x -k "$ARCHIVE_PATH" "$EXTRACT_DIR"; then',
    '  exit 1',
    'fi',
    '',
    'STAGED_APP=$(find "$EXTRACT_DIR" -maxdepth 2 -name "*.app" -type d | head -n 1)',
    'if [ -z "$STAGED_APP" ] || [ ! -d "$STAGED_APP" ]; then',
    '  exit 1',
    'fi',
    '',
    'if [ -e "$APP_PATH" ]; then',
    '  mv "$APP_PATH" "$BACKUP_PATH" || exit 1',
    'fi',
    'if ! mv "$STAGED_APP" "$APP_PATH"; then',
    '  if [ -e "$BACKUP_PATH" ]; then',
    '    mv "$BACKUP_PATH" "$APP_PATH" || true',
    '  fi',
    '  exit 1',
    'fi',
    '',
    'rm -rf "$BACKUP_PATH"',
    'rm -f "$ARCHIVE_PATH" "$STAGED_META"',
    'if [ "$RELAUNCH" = "1" ]; then',
    '  /usr/bin/open "$APP_PATH" >/dev/null 2>&1 || true',
    'fi',
    '',
  ].join('\n');
  return macSwapShellScript;
}

export function buildWindowsInnoInstallScript(options: {
  pid: number;
  installerPath: string;
  exePath: string;
  stagedMetaPath: string;
  relaunch: boolean;
}): string {
  const innoInstallPowerShellScript = [
    '$ErrorActionPreference = "Stop"',
    `$targetPid = ${options.pid}`,
    `$installerPath = ${quotePowerShellArg(options.installerPath)}`,
    `$exePath = ${quotePowerShellArg(options.exePath)}`,
    `$stagedMeta = ${quotePowerShellArg(options.stagedMetaPath)}`,
    `$relaunch = ${options.relaunch ? '$true' : '$false'}`,
    '$scriptPath = $MyInvocation.MyCommand.Path',
    'try {',
    '  for ($i = 0; $i -lt 300; $i++) {',
    '    if (-not (Get-Process -Id $targetPid -ErrorAction SilentlyContinue)) { break }',
    '    Start-Sleep -Milliseconds 200',
    '  }',
    '  $proc = Start-Process -FilePath $installerPath -ArgumentList @("/VERYSILENT", "/SUPPRESSMSGBOXES", "/CLOSEAPPLICATIONS", "/NORESTART") -Wait -PassThru',
    '  if ($proc.ExitCode -eq 0) {',
    '    Remove-Item -LiteralPath $installerPath -Force -ErrorAction SilentlyContinue',
    '    Remove-Item -LiteralPath $stagedMeta -Force -ErrorAction SilentlyContinue',
    '  }',
    '  if ($relaunch -and (Test-Path -LiteralPath $exePath)) {',
    '    Start-Process -FilePath $exePath',
    '  }',
    '} finally {',
    '  Remove-Item -LiteralPath $scriptPath -Force -ErrorAction SilentlyContinue',
    '}',
    '',
  ].join('\n');
  return innoInstallPowerShellScript;
}

export function buildWindowsPortableSwapScript(options: {
  pid: number;
  appDir: string;
  archivePath: string;
  exePath: string;
  stagedMetaPath: string;
  relaunch: boolean;
}): string {
  const parentDir = path.win32.dirname(options.appDir);
  const backupDir = `${options.appDir}.nxrpc-bak-${options.pid}`;
  const extractDir = path.win32.join(parentDir, `.nxrpc-update-${options.pid}`);
  const exeFilename = path.win32.basename(options.exePath);

  const portableSwapPowerShellScript = [
    '$ErrorActionPreference = "Stop"',
    `$targetPid = ${options.pid}`,
    `$appDir = ${quotePowerShellArg(options.appDir)}`,
    `$archivePath = ${quotePowerShellArg(options.archivePath)}`,
    `$exePath = ${quotePowerShellArg(options.exePath)}`,
    `$exeFilename = ${quotePowerShellArg(exeFilename)}`,
    `$stagedMeta = ${quotePowerShellArg(options.stagedMetaPath)}`,
    `$backupDir = ${quotePowerShellArg(backupDir)}`,
    `$extractDir = ${quotePowerShellArg(extractDir)}`,
    `$relaunch = ${options.relaunch ? '$true' : '$false'}`,
    '$scriptPath = $MyInvocation.MyCommand.Path',
    'try {',
    '  for ($i = 0; $i -lt 300; $i++) {',
    '    if (-not (Get-Process -Id $targetPid -ErrorAction SilentlyContinue)) { break }',
    '    Start-Sleep -Milliseconds 200',
    '  }',
    '  if (Test-Path -LiteralPath $extractDir) { Remove-Item -LiteralPath $extractDir -Recurse -Force }',
    '  if (Test-Path -LiteralPath $backupDir) { Remove-Item -LiteralPath $backupDir -Recurse -Force }',
    '  New-Item -ItemType Directory -Path $extractDir -Force | Out-Null',
    '  Expand-Archive -LiteralPath $archivePath -DestinationPath $extractDir -Force',
    '  $sourceDir = $null',
    '  if (Test-Path -LiteralPath (Join-Path $extractDir $exeFilename)) {',
    '    $sourceDir = $extractDir',
    '  } else {',
    '    $nested = Get-ChildItem -LiteralPath $extractDir -Directory | Select-Object -First 1',
    '    if ($nested -and (Test-Path -LiteralPath (Join-Path $nested.FullName $exeFilename))) {',
    '      $sourceDir = $nested.FullName',
    '    }',
    '  }',
    '  if (-not $sourceDir) { throw "Updated executable not found in archive." }',
    '  $movedBackup = $false',
    '  for ($attempt = 0; $attempt -lt 10; $attempt++) {',
    '    try {',
    '      Move-Item -LiteralPath $appDir -Destination $backupDir',
    '      $movedBackup = $true',
    '      break',
    '    } catch {',
    '      Start-Sleep -Milliseconds 300',
    '    }',
    '  }',
    '  if (-not $movedBackup) { throw "Could not move existing application directory." }',
    '  try {',
    '    Move-Item -LiteralPath $sourceDir -Destination $appDir',
    '  } catch {',
    '    Move-Item -LiteralPath $backupDir -Destination $appDir -ErrorAction SilentlyContinue',
    '    throw',
    '  }',
    '  Remove-Item -LiteralPath $backupDir -Recurse -Force -ErrorAction SilentlyContinue',
    '  Remove-Item -LiteralPath $archivePath -Force -ErrorAction SilentlyContinue',
    '  Remove-Item -LiteralPath $stagedMeta -Force -ErrorAction SilentlyContinue',
    '  if ($relaunch -and (Test-Path -LiteralPath $exePath)) {',
    '    Start-Process -FilePath $exePath',
    '  }',
    '} finally {',
    '  if (Test-Path -LiteralPath $extractDir) { Remove-Item -LiteralPath $extractDir -Recurse -Force -ErrorAction SilentlyContinue }',
    '  Remove-Item -LiteralPath $scriptPath -Force -ErrorAction SilentlyContinue',
    '}',
    '',
  ].join('\n');
  return portableSwapPowerShellScript;
}
