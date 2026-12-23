import { Monitor, Moon, Sun } from 'lucide-react';
import { RadioGroup } from 'radix-ui';
import { themeSchema } from '../../../shared/settings.ts';
import { updateSettings } from '../lib/actions.ts';
import { useReady } from '../stores/data.ts';

const themes = [
  { value: 'system', label: 'System', icon: Monitor },
  { value: 'light', label: 'Light', icon: Sun },
  { value: 'dark', label: 'Dark', icon: Moon },
] as const;

export function SettingsPage() {
  const theme = useReady((s) => s.settings.theme);
  const info = useReady((s) => s.info);
  return (
    <div className="max-w-xl p-8">
      <h1 className="mb-6 text-lg font-semibold">Settings</h1>

      <h2 id="theme-heading" className="mb-2 font-semibold">
        Theme
      </h2>
      <RadioGroup.Root
        aria-labelledby="theme-heading"
        value={theme}
        onValueChange={(value) => void updateSettings({ theme: themeSchema.parse(value) })}
        className="mb-8 flex gap-2"
      >
        {themes.map(({ value, label, icon: Icon }) => (
          <RadioGroup.Item
            key={value}
            value={value}
            className="flex h-8 items-center gap-2 rounded border border-line px-3 hover:bg-hover data-[state=checked]:border-accent data-[state=checked]:bg-selected"
          >
            <Icon size={15} />
            {label}
          </RadioGroup.Item>
        ))}
      </RadioGroup.Root>

      <h2 className="mb-2 font-semibold">About</h2>
      <dl className="grid grid-cols-[8rem_1fr] gap-y-1.5">
        <dt className="text-muted">Version</dt>
        <dd className="select-text">{info.version}</dd>
        <dt className="text-muted">Profile</dt>
        <dd className="select-text">{info.profile}</dd>
        <dt className="text-muted">Data folder</dt>
        <dd className="break-all select-text">{info.dataFolder}</dd>
      </dl>
    </div>
  );
}
