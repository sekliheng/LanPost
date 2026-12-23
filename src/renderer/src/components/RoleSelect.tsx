import type { Role } from '../../../shared/lan.ts';
import { inputStyle } from './ui.tsx';

export function RoleSelect({
  label,
  value,
  onChange,
}: {
  label: string;
  value: Role;
  onChange: (role: Role) => void;
}) {
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(event) => onChange(event.target.value as Role)}
      className={`${inputStyle} shrink-0`}
    >
      <option value="viewer">Viewer</option>
      <option value="editor">Editor</option>
    </select>
  );
}

/** What each role may do, for whoever hands it out. */
export function RoleHelp({ isDocument }: { isDocument: boolean }) {
  return (
    <p className="mt-1 text-xs text-muted">
      {isDocument
        ? 'Viewers can read it. Editors can also change it.'
        : 'Viewers can read it and send its requests from their own computer. Editors can also change it, including where a request goes. When you send a request, your own secrets go to the address in it, so only make people you trust editors.'}
    </p>
  );
}
