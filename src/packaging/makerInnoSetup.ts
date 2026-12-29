import { execFile } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { MakerBase, type MakerOptions } from '@electron-forge/maker-base';
import type { ForgeArch, ForgePlatform } from '@electron-forge/shared-types';

const execFileAsync = promisify(execFile);

const DEFAULT_APP_ID = '{{7B6E8B1A-4D2C-4E53-9F7B-63C1B7B6D119}';
const DEFAULT_PUBLISHER = 'nxrpc';
const DEFAULT_PUBLISHER_URL = 'https://github.com/JamesDelfini/nxrpc';
const DEFAULT_SUPPORT_URL = 'https://github.com/JamesDelfini/nxrpc/issues';
const DEFAULT_PROTOCOL_SCHEME = 'npf71b963c1b7b6d119';
const DEFAULT_PROTOCOL_NAME = 'Nintendo Account OAuth Callback';
const DEFAULT_SIGN_TOOL_NAME = 'nxrpcSign';

export interface InnoSetupMetadataOptions {
  executableName?: string;
  setupIconFile?: string;
  appId?: string;
  appPublisher?: string;
  appPublisherUrl?: string;
  appSupportUrl?: string;
  protocolScheme?: string;
  protocolName?: string;
  signToolName?: string;
}

export interface MakerInnoSetupConfig extends InnoSetupMetadataOptions {
  signToolCommand?: string;
  isccPath?: string;
  execFile?: (file: string, args: string[]) => Promise<unknown>;
}

export interface InnoSetupScriptOptions extends InnoSetupMetadataOptions {
  appName: string;
  version: string;
  targetArch: ForgeArch;
  sourceDir: string;
  outputDir: string;
  outputBaseFilename: string;
}

function formatInnoSignToolArg(signToolName: string, signToolCommand: string): string {
  const normalizedCommand = signToolCommand.trim().replace(/"/g, '$q');
  return `/S${signToolName}=${normalizedCommand}`;
}

function resolveInnoArchitecture(targetArch: ForgeArch): 'x64compatible' | 'arm64' {
  if (targetArch === 'x64') {
    return 'x64compatible';
  }
  if (targetArch === 'arm64') {
    return 'arm64';
  }
  throw new Error(`Unsupported Windows Inno Setup target architecture: ${targetArch}`);
}

/**
 * Generates an Inno Setup `.iss` script configuring a modern per-user Windows 11 wizard
 * with architecture guards, Start Menu & Desktop shortcut checkboxes, finish-page launch,
 * custom OAuth URL protocol registration, and uninstall cleanup.
 */
export function buildInnoSetupScript(options: InnoSetupScriptOptions): string {
  const exeName = `${options.executableName ?? options.appName}.exe`;
  const archGuard = resolveInnoArchitecture(options.targetArch);
  const appId = options.appId ?? DEFAULT_APP_ID;
  const appPublisher = options.appPublisher ?? DEFAULT_PUBLISHER;
  const appPublisherUrl = options.appPublisherUrl ?? DEFAULT_PUBLISHER_URL;
  const appSupportUrl = options.appSupportUrl ?? DEFAULT_SUPPORT_URL;
  const protocolScheme = options.protocolScheme ?? DEFAULT_PROTOCOL_SCHEME;
  const protocolName = options.protocolName ?? DEFAULT_PROTOCOL_NAME;

  const setupLines = [
    '[Setup]',
    `AppId=${appId}`,
    `AppName=${options.appName}`,
    `AppVersion=${options.version}`,
    `AppPublisher=${appPublisher}`,
    `AppPublisherURL=${appPublisherUrl}`,
    `AppSupportURL=${appSupportUrl}`,
    `DefaultDirName={localappdata}\\Programs\\${options.appName}`,
    `DefaultGroupName=${options.appName}`,
    'DisableProgramGroupPage=yes',
    'PrivilegesRequired=lowest',
    `ArchitecturesAllowed=${archGuard}`,
    `ArchitecturesInstallIn64BitMode=${archGuard}`,
    'WizardStyle=modern',
    'Compression=lzma2',
    'SolidCompression=yes',
    'CloseApplications=yes',
    'RestartApplications=no',
    `OutputDir=${options.outputDir}`,
    `OutputBaseFilename=${options.outputBaseFilename}`,
    `UninstallDisplayName=${options.appName}`,
    `UninstallDisplayIcon={app}\\${exeName}`,
  ];

  if (options.setupIconFile) {
    setupLines.push(`SetupIconFile=${options.setupIconFile}`);
  }

  if (options.signToolName) {
    setupLines.push(`SignTool=${options.signToolName}`);
    setupLines.push('SignedUninstaller=yes');
  }

  return [
    ...setupLines,
    '',
    '[Languages]',
    'Name: "english"; MessagesFile: "compiler:Default.isl"',
    '',
    '[Tasks]',
    'Name: "startmenuicon"; Description: "Create a &Start Menu shortcut"; GroupDescription: "Additional shortcuts:"',
    'Name: "desktopicon"; Description: "Create a &Desktop shortcut"; GroupDescription: "Additional shortcuts:"',
    '',
    '[Files]',
    `Source: "${options.sourceDir}\\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs`,
    '',
    '[Icons]',
    `Name: "{userprograms}\\${options.appName}"; Filename: "{app}\\${exeName}"; Tasks: startmenuicon`,
    `Name: "{userdesktop}\\${options.appName}"; Filename: "{app}\\${exeName}"; Tasks: desktopicon`,
    '',
    '[Registry]',
    `Root: HKCU; Subkey: "Software\\Classes\\${protocolScheme}"; ValueType: string; ValueName: ""; ValueData: "URL:${protocolName}"; Flags: uninsdeletekey`,
    `Root: HKCU; Subkey: "Software\\Classes\\${protocolScheme}"; ValueType: string; ValueName: "URL Protocol"; ValueData: ""`,
    `Root: HKCU; Subkey: "Software\\Classes\\${protocolScheme}\\DefaultIcon"; ValueType: string; ValueName: ""; ValueData: """{app}\\${exeName}"",0"`,
    `Root: HKCU; Subkey: "Software\\Classes\\${protocolScheme}\\shell\\open\\command"; ValueType: string; ValueName: ""; ValueData: """{app}\\${exeName}"" ""%1"""`,
    `Root: HKCU; Subkey: "Software\\Microsoft\\Windows\\CurrentVersion\\Run"; ValueType: none; ValueName: "electron.app.${options.appName}"; Flags: uninsdeletevalue dontcreatekey`,
    `Root: HKCU; Subkey: "Software\\Microsoft\\Windows\\CurrentVersion\\Run"; ValueType: none; ValueName: "${options.appName}"; Flags: uninsdeletevalue dontcreatekey`,
    '',
    '[Run]',
    `Filename: "{app}\\${exeName}"; Description: "Launch ${options.appName}"; Flags: nowait postinstall skipifsilent`,
    '',
  ].join('\n');
}

export function resolveIsccExecutable(
  explicitPath?: string,
  env: Record<string, string | undefined> = process.env,
  existsSync: (candidate: string) => boolean = fsSync.existsSync,
): string {
  const configured = explicitPath?.trim() || env.INNO_SETUP_ISCC?.trim() || env.ISCC_PATH?.trim();
  if (configured) {
    return configured;
  }

  const standardCandidates = [
    env['ProgramFiles(x86)'] ? path.win32.join(env['ProgramFiles(x86)'], 'Inno Setup 6', 'ISCC.exe') : null,
    env.ProgramFiles ? path.win32.join(env.ProgramFiles, 'Inno Setup 6', 'ISCC.exe') : null,
    env.LOCALAPPDATA ? path.win32.join(env.LOCALAPPDATA, 'Programs', 'Inno Setup 6', 'ISCC.exe') : null,
    'C:\\Program Files (x86)\\Inno Setup 6\\ISCC.exe',
    'C:\\Program Files\\Inno Setup 6\\ISCC.exe',
  ].filter((candidate): candidate is string => Boolean(candidate));

  const found = standardCandidates.find((candidate) => existsSync(candidate));
  return found ?? 'ISCC.exe';
}

export function resolveInnoOutputBaseFilename(
  appName: string,
  version: string,
  targetArch: ForgeArch,
): string {
  const windowsInstallerBaseName = `${appName}-${version}-windows-${targetArch}-setup`;
  return windowsInstallerBaseName;
}

/**
 * Custom Electron Forge Maker that compiles a modern per-user Windows 11 Inno Setup wizard
 * (`nxrpc-<version>-windows-<arch>-setup.exe`) for both `x64` and `arm64` packaged directories.
 */
export class MakerInnoSetup extends MakerBase<MakerInnoSetupConfig> {
  name = 'inno-setup';

  defaultPlatforms: ForgePlatform[] = ['win32'];

  override isSupportedOnCurrentPlatform(): boolean {
    return process.platform === 'win32';
  }

  override async make(opts: MakerOptions): Promise<string[]> {
    const { dir, makeDir, appName, packageJSON, targetArch } = opts;
    const version = String(packageJSON.version);
    const outputDir = path.resolve(makeDir, 'inno-setup', targetArch);
    const outputBaseFilename = resolveInnoOutputBaseFilename(appName, version, targetArch);
    const outPath = path.join(outputDir, `${outputBaseFilename}.exe`);

    await this.ensureFile(outPath);

    const signToolCommand = this.config.signToolCommand?.trim();
    const signToolName = signToolCommand
      ? this.config.signToolName?.trim() || DEFAULT_SIGN_TOOL_NAME
      : undefined;
    const executableName =
      this.config.executableName?.trim() ||
      opts.forgeConfig?.packagerConfig?.executableName ||
      appName;

    const scriptContent = buildInnoSetupScript({
      appName,
      executableName,
      version,
      targetArch,
      sourceDir: path.resolve(dir),
      outputDir,
      outputBaseFilename,
      setupIconFile: this.config.setupIconFile,
      appId: this.config.appId,
      appPublisher: this.config.appPublisher,
      appPublisherUrl: this.config.appPublisherUrl,
      appSupportUrl: this.config.appSupportUrl,
      protocolScheme: this.config.protocolScheme,
      protocolName: this.config.protocolName,
      signToolName,
    });

    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'nxrpc-inno-'));
    const scriptPath = path.join(tempDir, `${outputBaseFilename}.iss`);
    const isccExecutable = resolveIsccExecutable(this.config.isccPath);
    const isccArgs = signToolName && signToolCommand
      ? [formatInnoSignToolArg(signToolName, signToolCommand), scriptPath]
      : [scriptPath];
    const runExecFile =
      this.config.execFile ??
      ((file: string, args: string[]) => execFileAsync(file, args));

    try {
      await fs.writeFile(scriptPath, scriptContent, 'utf8');
      await runExecFile(isccExecutable, isccArgs);
    } catch (err) {
      const nodeErr = err as NodeJS.ErrnoException;
      if (nodeErr.code === 'ENOENT') {
        throw new Error(
          `Inno Setup compiler (ISCC.exe) was not found at "${isccExecutable}". ` +
            'Install Inno Setup (`winget install JRSoftware.InnoSetup`) or set INNO_SETUP_ISCC.',
        );
      }
      throw err;
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }

    return [outPath];
  }
}
