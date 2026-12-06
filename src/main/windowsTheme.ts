import { execFileSync } from 'node:child_process';

const WINDOWS_PERSONALIZE_KEY =
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize';
const WINDOWS_SYSTEM_LIGHT_THEME_VALUE = 'SystemUsesLightTheme';
const REG_QUERY_TIMEOUT_MS = 1000;

export interface WindowsTaskbarThemeOptions {
  platform: NodeJS.Platform;
  fallbackDarkTheme: boolean;
  queryRegistry?: (key: string, valueName: string) => string;
}

/**
 * Parses `reg query ... /v SystemUsesLightTheme` output, returning `true` for a dark taskbar
 * (`0x0`), `false` for a light taskbar (`0x1`), or `null` when missing or unparseable.
 */
export function parseWindowsSystemUsesLightTheme(regOutput: string): boolean | null {
  const match = regOutput.match(/SystemUsesLightTheme\s+REG_DWORD\s+(0x[0-9a-f]+|\d+)/i);
  if (!match?.[1]) {
    return null;
  }
  const raw = match[1].toLowerCase();
  const numeric = raw.startsWith('0x') ? Number.parseInt(raw.slice(2), 16) : Number.parseInt(raw, 10);
  if (!Number.isFinite(numeric)) {
    return null;
  }
  return numeric === 0;
}

function defaultQueryWindowsRegistry(key: string, valueName: string): string {
  return execFileSync('reg', ['query', key, '/v', valueName], {
    encoding: 'utf8',
    timeout: REG_QUERY_TIMEOUT_MS,
    windowsHide: true,
  });
}

/**
 * Resolves whether the Windows taskbar uses dark chrome (`SystemUsesLightTheme === 0`) so
 * Windows 11 Custom themes (dark taskbar + light apps) display a legible tray icon, falling
 * back safely to `fallbackDarkTheme` on non-Windows platforms or registry query errors.
 */
export function resolveWindowsTaskbarDarkTheme(options: WindowsTaskbarThemeOptions): boolean {
  if (options.platform !== 'win32') {
    return options.fallbackDarkTheme;
  }
  const query = options.queryRegistry ?? defaultQueryWindowsRegistry;
  try {
    const output = query(WINDOWS_PERSONALIZE_KEY, WINDOWS_SYSTEM_LIGHT_THEME_VALUE);
    const parsed = parseWindowsSystemUsesLightTheme(output);
    return parsed ?? options.fallbackDarkTheme;
  } catch {
    return options.fallbackDarkTheme;
  }
}
