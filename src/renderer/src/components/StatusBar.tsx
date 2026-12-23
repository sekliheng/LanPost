import { useActiveWorkspace, useReady } from '../stores/data.ts';

export function StatusBar() {
  const { version, profile } = useReady((s) => s.info);
  const workspace = useActiveWorkspace()?.name;
  return (
    <footer className="flex h-6 shrink-0 items-center gap-4 border-t border-line bg-panel px-3 text-xs text-muted">
      <span className="min-w-0 flex-1 truncate">{workspace}</span>
      {profile !== 'default' && <span>Profile: {profile}</span>}
      <span>v{version}</span>
    </footer>
  );
}
