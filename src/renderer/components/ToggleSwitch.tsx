import type { ActivityToggleSettings, AppPlatform } from '../../shared/types';

interface ToggleSwitchProps {
  label: string;
  checked: boolean;
  onToggle: () => void;
}

export function ToggleSwitch({ label, checked, onToggle }: ToggleSwitchProps) {
  return (
    <div className="vB-toggle-row">
      <span>{label}</span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        className={`switch ${checked ? 'on' : ''}`}
        onClick={onToggle}
      >
        <span className="switch-knob" />
      </button>
    </div>
  );
}

const ACTIVITY_TOGGLE_ITEMS: Array<{ key: keyof ActivityToggleSettings; label: string }> = [
  { key: 'publishRpc', label: 'Publish to Discord' },
  { key: 'showSysDescription', label: 'Show sysDescription' },
  { key: 'showGithubButton', label: 'Show GitHub Button' },
];

const SYSTEM_TOGGLE_ITEMS: Array<{ key: keyof ActivityToggleSettings; label: string }> = [
  { key: 'showInDock', label: 'Show in Dock' },
  { key: 'launchAtLogin', label: 'Launch at Login' },
  { key: 'autoUpdate', label: 'Auto-Update' },
];

interface ActivityToggleListProps {
  settings: ActivityToggleSettings;
  includeSystemToggles?: boolean;
  platform?: AppPlatform;
  onUpdateSettings: (patch: Partial<ActivityToggleSettings>) => void;
}

export function ActivityToggleList({
  settings,
  includeSystemToggles = false,
  platform = 'darwin',
  onUpdateSettings,
}: ActivityToggleListProps) {
  const systemItems =
    platform === 'darwin'
      ? SYSTEM_TOGGLE_ITEMS
      : SYSTEM_TOGGLE_ITEMS.filter((item) => item.key !== 'showInDock');
  const items = includeSystemToggles
    ? [...ACTIVITY_TOGGLE_ITEMS, ...systemItems]
    : ACTIVITY_TOGGLE_ITEMS;

  return (
    <div className="vB-toggles">
      {items.map((item) => (
        <ToggleSwitch
          key={item.key}
          label={item.label}
          checked={settings[item.key]}
          onToggle={() => onUpdateSettings({ [item.key]: !settings[item.key] })}
        />
      ))}
    </div>
  );
}
